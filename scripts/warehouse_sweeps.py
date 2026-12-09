"""Commit-safe snapshot-diff sweeps and recoverable MySQL financial publication."""

from datetime import datetime, timezone
import hashlib
import json
import uuid

from database import literal
from refresh_warehouse import initialize_warehouse
from warehouse_model import (SQL_ROOT, inspect_model, load_snapshot,
                             model_sql, validate_relationships, warehouse_totals)


TABLE_KEYS = {'DimDate':'DateKey','DimRegion':'RegionKey','DimPart':'PartKey',
              'DimAppointment':'AppointmentKey','FactInvoice':'InvoiceID',
              'FactRepair':'RepairID','FactPartsUsage':'PartsUsageID'}


def serialized(value):
    return json.dumps(value,default=str,ensure_ascii=False,separators=(',',':'))


def source_records(snapshot):
    records={}
    for table,rows in snapshot['rows'].items():
        for row in rows:
            key=(table,str(row[0]))
            if key in records:
                raise ValueError('Duplicate source key in sweep')
            records[key]=serialized(row)
    return records


def digest(records):
    return hashlib.sha256(serialized(sorted((a,b,value) for (a,b),value in records.items())).encode()).hexdigest()


def etl_catalog_hash(warehouse):
    definitions=warehouse.execute("""SELECT 'table',table_name,sql FROM duckdb_tables()
       WHERE database_name=current_database() AND schema_name='etl'
       UNION ALL SELECT 'view',view_name,sql FROM duckdb_views()
       WHERE database_name=current_database() AND schema_name='etl'
       UNION ALL SELECT 'index',index_name,sql FROM duckdb_indexes()
       WHERE database_name=current_database() AND schema_name='etl' ORDER BY 1,2""").fetchall()
    return hashlib.sha256(serialized(definitions).encode()).hexdigest()


def read_checkpoint(warehouse):
    exists=warehouse.execute("SELECT COUNT(*) FROM information_schema.schemata WHERE "
        "catalog_name=current_database() AND schema_name='etl'").fetchone()[0]
    if not exists:
        return None,{}
    try:
        row=warehouse.execute('SELECT Version,DefinitionHash,CatalogHash,InstanceID,Revision,GenerationLoadID,SnapshotDigest '
                              'FROM etl.SweepState WHERE Singleton=1').fetchone()
        expected=hashlib.sha256((SQL_ROOT/'sweep_state.sql').read_bytes()).hexdigest()
        if not row or row[:3]!=(1,expected,etl_catalog_hash(warehouse)):
            raise ValueError()
        records={(table,key):payload for table,key,payload in warehouse.execute('SELECT * FROM etl.SourceRows').fetchall()}
        if digest(records)!=row[6]:
            raise ValueError()
        return {'instance_id':str(row[3]),'revision':row[4],'generation':str(row[5])},records
    except Exception:
        raise ValueError('Unrecognized or modified ETL checkpoint/baseline; preserve it for explicit recovery') from None


def apply_sweep(warehouse,snapshot,*,full=False):
    """Cache, logical row deltas, relationships and checkpoint share one transaction."""
    import duckdb
    warehouse.execute('BEGIN')
    try:
        checkpoint,old_records=read_checkpoint(warehouse)
        managed=inspect_model(warehouse,model_sql()[2])
        initialize_warehouse(warehouse,snapshot['source'])
        generation=str(warehouse.execute('SELECT LoadID FROM analytics.LoadState').fetchone()[0]) if managed else None
        records=source_records(snapshot)
        changed={key:value for key,value in records.items() if old_records.get(key)!=value}
        deleted=set(old_records)-set(records)
        rebase=not checkpoint or checkpoint['generation']!=generation or full
        target_changes={}
        if rebase:
            load_snapshot(warehouse,snapshot,in_transaction=True)
        elif changed or deleted:
            # Reuse the reviewed full transformation as a candidate. Only rows
            # differing from the committed target are written to the real file.
            with duckdb.connect() as candidate:
                load_snapshot(candidate,snapshot)
                for table,key in TABLE_KEYS.items():
                    columns=[row[1] for row in warehouse.execute(f"PRAGMA table_info('analytics.{table}')").fetchall()]
                    old={row[0]:row for row in warehouse.execute(f'SELECT * FROM analytics.{table}').fetchall()}
                    desired={}
                    for raw in candidate.execute(f'SELECT * FROM analytics.{table}').fetchall():
                        row=list(raw)
                        if 'LoadID' in columns:
                            row[columns.index('LoadID')]=uuid.UUID(generation)
                        desired[row[0]]=tuple(row)
                    remove=[(value,) for value in old if value not in desired or old[value]!=desired[value]]
                    insert=[row for value,row in desired.items() if old.get(value)!=row]
                    if remove:
                        warehouse.executemany(f'DELETE FROM analytics.{table} WHERE {key}=?',remove)
                    if insert:
                        warehouse.executemany(f'INSERT INTO analytics.{table} VALUES ('+','.join('?' for _ in columns)+')',insert)
                    target_changes[table]={'removed':len(remove),'written':len(insert)}
            warehouse.execute('UPDATE analytics.LoadState SET SnapshotStartedUTC=?,SnapshotFinishedUTC=?,LoadedUTC=?, '
                'ExtractedCounts=?,Reconciliation=?', [snapshot['started'],snapshot['finished'],
                 datetime.now(timezone.utc).replace(tzinfo=None),serialized({k:len(v) for k,v in snapshot['rows'].items()}),
                 serialized(snapshot['totals'])])
        validate_relationships(warehouse)
        if warehouse_totals(warehouse)!=snapshot['totals']:
            raise ValueError('Sweep reconciliation failed; checkpoint was not advanced')
        revision=checkpoint['revision'] if checkpoint else 0
        instance=checkpoint['instance_id'] if checkpoint else str(uuid.uuid4())
        if rebase or changed or deleted:
            revision+=1
            if not checkpoint:
                warehouse.execute((SQL_ROOT/'sweep_state.sql').read_text())
            generation=str(warehouse.execute('SELECT LoadID FROM analytics.LoadState').fetchone()[0])
            if rebase:
                warehouse.execute('DELETE FROM etl.SourceRows')
                changed=records
            else:
                for table,key in set(changed)|deleted:
                    warehouse.execute('DELETE FROM etl.SourceRows WHERE SourceTable=? AND SourceKey=?',[table,key])
            if changed:
                warehouse.executemany('INSERT INTO etl.SourceRows VALUES (?,?,?)',[(a,b,payload) for (a,b),payload in changed.items()])
            warehouse.execute('DELETE FROM etl.SweepState')
            warehouse.execute('INSERT INTO etl.SweepState VALUES (1,1,?,?,?,?,?,?,?,?)',[
                hashlib.sha256((SQL_ROOT/'sweep_state.sql').read_bytes()).hexdigest(),etl_catalog_hash(warehouse),
                instance,revision,generation,digest(records),snapshot['started'],snapshot['finished']])
        warehouse.execute('COMMIT')
        return {'instance_id':instance,'revision':revision,'generation':generation,
                'mode':'full-baseline' if rebase else 'incremental','source_changed':len(changed),
                'source_deleted':len(deleted),'source_scanned':len(records),'warehouse_delta':target_changes}
    except BaseException:
        warehouse.execute('ROLLBACK')
        raise


def financial_rows(warehouse):
    return warehouse.execute('SELECT q.QuarterKey,q.RegionKey,r.RegionCode,r.RegionName,q.InvoiceCount,'
        'q.InvoiceRevenue,q.UsageCount,q.CapturedPartsCost,q.CapturedPartsSalesValue,'
        'q.ActualLaborCost,q.CompletedRepairCount,q.MissingLaborCostCount,q.CapturedPartsSpread,q.ActivityContribution '
        'FROM analytics.QuarterlyActivity q JOIN analytics.DimRegion r USING (RegionKey) '
        'ORDER BY q.QuarterKey,q.RegionKey').fetchall()


def publish_financials(reporting,warehouse,snapshot,checkpoint):
    """Always publish, even on zero-delta retry; no DDL/TRUNCATE in runtime."""
    rows=financial_rows(warehouse)
    payload_hash=hashlib.sha256(serialized(rows).encode()).hexdigest()
    reporting.run('START TRANSACTION;')
    try:
        current=reporting.run('SELECT JSON_ARRAY(WarehouseInstanceID,Revision,PayloadHash,SourceServerUUID,SourceDatabase) '
                              'FROM FinancialPublication WHERE Singleton=1 FOR UPDATE;')
        if current:
            owner,revision,previous_hash,server,database=json.loads(current)
            if (owner,server,database)!=(checkpoint['instance_id'],snapshot['source']['server_uuid'],snapshot['source']['database']):
                raise ValueError('Reporting financial snapshot is bound to another warehouse/source; explicit recovery is required')
            if revision>checkpoint['revision'] or (revision==checkpoint['revision'] and previous_hash!=payload_hash):
                raise ValueError('Refusing a stale or inconsistent warehouse revision')
        stamp=datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M:%S.%f')
        reporting.run('DELETE FROM QuarterlyFinancials;')
        if rows:
            values=[]
            for quarter,region,code,name,invoices,revenue,usage,cost,sales,labor,repairs,missing,spread,contribution in rows:
                year=quarter//10 if quarter else None
                q=quarter%10 if quarter else None
                items=[quarter,region,year,q,code,name,invoices,revenue,usage,cost,sales,labor,repairs,missing,spread,contribution,checkpoint['revision'],stamp]
                values.append('('+','.join('NULL' if value is None else literal(value) for value in items)+')')
            reporting.run('INSERT INTO QuarterlyFinancials VALUES '+','.join(values)+';')
        reporting.run('DELETE FROM FinancialPublication;')
        items=[1,checkpoint['instance_id'],snapshot['source']['server_uuid'],snapshot['source']['database'],
               checkpoint['revision'],checkpoint['generation'],payload_hash,snapshot['started'],snapshot['finished'],stamp]
        reporting.run('INSERT INTO FinancialPublication VALUES ('+','.join(literal(value) for value in items)+');')
        reporting.run('COMMIT;')
        return {'quarterly_rows':len(rows),'revision':checkpoint['revision'],'payload_hash':payload_hash}
    except BaseException:
        try:
            reporting.run('ROLLBACK;')
        except (OSError,RuntimeError,ValueError):
            pass
        raise
