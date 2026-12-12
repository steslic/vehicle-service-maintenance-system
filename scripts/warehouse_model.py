"""Versioned DuckDB dimensional snapshot; no ODS or reporting database writes."""

from datetime import datetime, timezone
from decimal import Decimal
import hashlib
import json
from pathlib import Path
import uuid

from refresh_warehouse import initialize_warehouse


SQL_ROOT = Path(__file__).resolve().parents[1] / 'sql/warehouse'
SCHEMA_VERSION = 3
# Source projections are explicit. Monetary/hours values cross JSON as strings.
SOURCES = {
    'region': ('Region', 'RegionID', [('RegionID','INTEGER'), ('RegionCode','VARCHAR'), ('RegionName','VARCHAR')]),
    'appointment': ('ServiceAppointment', 'AppointmentID', [
        ('AppointmentID','BIGINT'), ('VehicleID','BIGINT'), ('AppointmentDateTime','TIMESTAMP'), ('Status','VARCHAR'), ('RegionID','INTEGER')]),
    'vehicle': ('Vehicle', 'VehicleID', [('VehicleID','BIGINT'), ('CustomerID','BIGINT')]),
    'invoice': ('Invoice', 'InvoiceID', [
        ('InvoiceID','BIGINT'), ('AppointmentID','BIGINT'), ('InvoiceDate','DATE'),
        ('Status','VARCHAR'), ('TotalAmount','DECIMAL(18,2)'), ('FinalizationDateTime','TIMESTAMP')]),
    'invoice_line': ('InvoiceLineItem', 'InvoiceLineItemID', [
        ('InvoiceLineItemID','BIGINT'), ('InvoiceID','BIGINT'), ('Quantity','INTEGER'),
        ('UnitPrice','DECIMAL(18,2)'), ('LineTotal','DECIMAL(18,2)')]),
    'repair': ('Repair', 'RepairID', [
        ('RepairID','BIGINT'), ('AppointmentID','BIGINT'), ('RepairDateTime','TIMESTAMP'),
        ('CompletionDateTime','TIMESTAMP'), ('Status','VARCHAR'), ('RepairType','VARCHAR'),
        ('LaborHours','DECIMAL(7,2)'), ('CompletedByTechnicianID','BIGINT'), ('ActualLaborCost','DECIMAL(10,2)')]),
    'usage': ('PartsUsage', 'PartsUsageID', [
        ('PartsUsageID','BIGINT'), ('RepairID','BIGINT'), ('PartID','BIGINT'), ('QuantityUsed','INTEGER'),
        ('UnitCostAtTimeOfUse','DECIMAL(18,2)'), ('UnitSellingPriceAtTimeOfUse','DECIMAL(18,2)'),
        ('RecordedDateTime','TIMESTAMP')]),
    'part': ('Part', 'PartID', [('PartID','BIGINT'), ('PartNumber','VARCHAR'), ('PartName','VARCHAR')]),
}
ALIASES = {'FinalizationDateTime':'FinalizedAt', 'CompletionDateTime':'CompletedAt',
           'CompletedByTechnicianID':'TechnicianID', 'UnitCostAtTimeOfUse':'UnitCost',
           'UnitSellingPriceAtTimeOfUse':'UnitSellingPrice', 'RecordedDateTime':'RecordedAt'}

RECONCILIATION_SQL = """
SELECT JSON_OBJECT(
 'invoice_count',(SELECT COUNT(*) FROM Invoice WHERE Status='Finalized'),
 'invoice_amount',(SELECT CAST(COALESCE(SUM(TotalAmount),0) AS CHAR) FROM Invoice WHERE Status='Finalized'),
 'repair_count',(SELECT COUNT(*) FROM Repair WHERE Status='Completed'),
 'labor_hours',(SELECT CAST(COALESCE(SUM(LaborHours),0) AS CHAR) FROM Repair WHERE Status='Completed'),
 'labor_cost',(SELECT CAST(COALESCE(SUM(ActualLaborCost),0) AS CHAR) FROM Repair WHERE Status='Completed'),
 'missing_labor_cost',(SELECT COUNT(*) FROM Repair WHERE Status='Completed' AND ActualLaborCost IS NULL),
 'missing_labor_hours',(SELECT COUNT(*) FROM Repair WHERE Status='Completed' AND LaborHours IS NULL),
 'usage_count',(SELECT COUNT(*) FROM PartsUsage u JOIN Repair r ON r.RepairID=u.RepairID WHERE r.Status='Completed'),
 'parts_cost',(SELECT CAST(COALESCE(SUM(CAST(u.QuantityUsed AS DECIMAL(12,0))*u.UnitCostAtTimeOfUse),0) AS CHAR)
     FROM PartsUsage u JOIN Repair r ON r.RepairID=u.RepairID WHERE r.Status='Completed'),
 'parts_sales',(SELECT CAST(COALESCE(SUM(CAST(u.QuantityUsed AS DECIMAL(12,0))*u.UnitSellingPriceAtTimeOfUse),0) AS CHAR)
     FROM PartsUsage u JOIN Repair r ON r.RepairID=u.RepairID WHERE r.Status='Completed'));
"""
MONEY_KEYS = {'invoice_amount','labor_hours','parts_cost','parts_sales','labor_cost'}


def extract_snapshot(ods, database):
    """All source table reads and independent totals share ONE InnoDB read view."""
    ods.run('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY;')
    try:
        source = {'server_uuid': ods.run('SELECT @@server_uuid;'), 'database': database}
        started = ods.run('SELECT UTC_TIMESTAMP(6);')
        tables = ','.join("'" + spec[0] + "'" for spec in SOURCES.values())
        inventory = ods.run('SELECT TABLE_NAME,ENGINE FROM information_schema.TABLES '
                            f'WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN ({tables});')
        if len(inventory.splitlines()) != len(SOURCES) or any(
                row.split('\t')[-1] != 'InnoDB' for row in inventory.splitlines()):
            raise ValueError('Dimensional extraction requires all source tables visible as InnoDB')
        rows = {}
        for name, (table, key, columns) in SOURCES.items():
            projection = ','.join(f'CAST(`{col}` AS CHAR)' if kind.startswith('DECIMAL') else f'`{col}`'
                                  for col, kind in columns)
            payload = ods.run(f'SELECT JSON_ARRAY({projection}) FROM `{table}` ORDER BY `{key}`;')
            rows[name] = [json.loads(line, parse_float=Decimal) for line in payload.splitlines()]
        totals = json.loads(ods.run(RECONCILIATION_SQL), parse_float=Decimal)
        totals = {key: Decimal(value) if key in MONEY_KEYS else int(value) for key,value in totals.items()}
        finished = ods.run('SELECT UTC_TIMESTAMP(6);')
        ods.run('COMMIT;')
        return {'source':source,'started':started,'finished':finished,'rows':rows,'totals':totals}
    except BaseException:
        # Closing a failed mysql client also rolls back its read-only transaction.
        try:
            ods.run('ROLLBACK;')
        except (OSError, RuntimeError):
            pass
        raise


def catalog_hash(warehouse):
    definitions = warehouse.execute("""
        SELECT 'table',table_name,sql FROM duckdb_tables()
        WHERE database_name=current_database() AND schema_name='analytics'
        UNION ALL SELECT 'view',view_name,sql FROM duckdb_views()
        WHERE database_name=current_database() AND schema_name='analytics'
        UNION ALL SELECT 'index',index_name,sql FROM duckdb_indexes()
        WHERE database_name=current_database() AND schema_name='analytics'
        ORDER BY 1,2
    """).fetchall()
    return hashlib.sha256(json.dumps(definitions).encode()).hexdigest()


def inspect_model(warehouse, definition_hash):
    exists = warehouse.execute("SELECT COUNT(*) FROM information_schema.schemata "
                               "WHERE catalog_name=current_database() AND schema_name='analytics'").fetchone()[0]
    if not exists:
        return False
    try:
        state = warehouse.execute('SELECT SchemaVersion,DefinitionHash,CatalogHash FROM analytics.LoadState').fetchall()
    except Exception:
        raise ValueError('Existing analytics schema is not a recognized warehouse; inspect/backup it before migration') from None
    if len(state) != 1 or state[0] != (SCHEMA_VERSION, definition_hash, catalog_hash(warehouse)):
        raise ValueError('Warehouse schema/version differs; preserve this file and perform an explicitly reviewed migration')
    return True


def model_sql():
    schema = (SQL_ROOT / 'schema.sql').read_text()
    load = (SQL_ROOT / 'load.sql').read_text()
    return schema,load,hashlib.sha256((schema+load).encode()).hexdigest()


def validate_relationships(warehouse):
    links = {
        'DimAppointment': [('AppointmentDateKey','DimDate','DateKey'),('RegionKey','DimRegion','RegionKey')],
        'FactInvoice': [('AppointmentKey','DimAppointment','AppointmentKey'),('InvoiceDateKey','DimDate','DateKey'),
                        ('FinalizationDateKey','DimDate','DateKey'),('RegionKey','DimRegion','RegionKey'),('LoadID','LoadState','LoadID')],
        'FactRepair': [('AppointmentKey','DimAppointment','AppointmentKey'),('RepairDateKey','DimDate','DateKey'),
                       ('CompletionDateKey','DimDate','DateKey'),('RegionKey','DimRegion','RegionKey'),('LoadID','LoadState','LoadID')],
        'FactPartsUsage': [('RepairID','FactRepair','RepairID'),('AppointmentKey','DimAppointment','AppointmentKey'),
                           ('PartKey','DimPart','PartKey'),('CompletionDateKey','DimDate','DateKey'),
                           ('RecordedDateKey','DimDate','DateKey'),('RegionKey','DimRegion','RegionKey'),('LoadID','LoadState','LoadID')],
    }
    for child,keys in links.items():
        for column,parent,key in keys:
            if warehouse.execute(f'SELECT COUNT(*) FROM analytics.{child} c LEFT JOIN analytics.{parent} p '
                f'ON c.{column}=p.{key} WHERE p.{key} IS NULL').fetchone()[0]:
                raise ValueError(f'Warehouse relationship violation: {child}.{column}')
    for fact in ('FactInvoice','FactRepair','FactPartsUsage'):
        if warehouse.execute(f'SELECT COUNT(*) FROM analytics.{fact} f JOIN analytics.DimAppointment a USING (AppointmentKey) WHERE f.RegionKey<>a.RegionKey').fetchone()[0]:
            raise ValueError('Fact region differs from service appointment')
    if warehouse.execute('SELECT COUNT(*) FROM analytics.FactPartsUsage u JOIN analytics.FactRepair r USING (RepairID) '
                         'WHERE u.AppointmentKey<>r.AppointmentKey OR u.CompletionDateKey<>r.CompletionDateKey').fetchone()[0]:
        raise ValueError('Parts usage and repair context differ')


def warehouse_totals(warehouse):
    values = warehouse.execute("""SELECT
      (SELECT COUNT(*) FROM analytics.FactInvoice),
      (SELECT COALESCE(SUM(InvoiceAmount),0) FROM analytics.FactInvoice),
      (SELECT COUNT(*) FROM analytics.FactRepair),
      (SELECT COALESCE(SUM(LaborHours),0) FROM analytics.FactRepair),
      (SELECT COUNT(*) FROM analytics.FactRepair WHERE LaborHours IS NULL),
      (SELECT COUNT(*) FROM analytics.FactPartsUsage),
      (SELECT COALESCE(SUM(CapturedPartsCost),0) FROM analytics.FactPartsUsage),
      (SELECT COALESCE(SUM(CapturedPartsSalesValue),0) FROM analytics.FactPartsUsage),
      (SELECT COALESCE(SUM(ActualLaborCost),0) FROM analytics.FactRepair),
      (SELECT COUNT(*) FROM analytics.FactRepair WHERE ActualLaborCost IS NULL)
    """).fetchone()
    return dict(zip(('invoice_count','invoice_amount','repair_count','labor_hours',
                     'missing_labor_hours','usage_count','parts_cost','parts_sales','labor_cost','missing_labor_cost'),values))


def load_snapshot(warehouse, snapshot, *, in_transaction=False):
    """Load the current model atomically, preserving appointment/unrelated tables."""
    schema_sql,load_sql,definition_hash=model_sql()
    if not in_transaction:
        warehouse.execute('BEGIN TRANSACTION')
    try:
        managed = inspect_model(warehouse, definition_hash)
        # Reuse the appointment prototype's source identity; this checks an old
        # file before any dimensional replacement and participates in rollback.
        initialize_warehouse(warehouse, snapshot['source'])
        if managed:
            for name in ('QuarterlyActivity','QuarterlyLaborActivity','QuarterlyPartsActivity','QuarterlyInvoiceRevenue'):
                warehouse.execute(f'DROP VIEW analytics.{name}')
            for name in ('FactPartsUsage','FactInvoice','FactRepair','DimAppointment','DimPart','DimRegion','DimDate','LoadState'):
                warehouse.execute(f'DROP TABLE analytics.{name}')
            # No CASCADE: unexpected objects/dependencies must refuse safely.
            warehouse.execute('DROP SCHEMA analytics')
        warehouse.execute(schema_sql)
        load_id = str(uuid.uuid4())
        counts = {name:len(rows) for name,rows in snapshot['rows'].items()}
        warehouse.execute('INSERT INTO analytics.LoadState VALUES (?,?,?,?,?,?,?,?,?,?,?,?)', [
            load_id,1,SCHEMA_VERSION,definition_hash,catalog_hash(warehouse),
            snapshot['source']['server_uuid'],snapshot['source']['database'],
            snapshot['started'],snapshot['finished'],datetime.now(timezone.utc).replace(tzinfo=None),
            json.dumps(counts),json.dumps(snapshot['totals'],default=str)])
        for name, (_, _, columns) in SOURCES.items():
            stage = 'dw_stage_' + name
            definitions = ','.join(f'"{ALIASES.get(col,col)}" {kind}' for col,kind in columns)
            warehouse.execute(f'CREATE TEMP TABLE {stage} ({definitions})')
            if snapshot['rows'][name]:
                placeholders = ','.join('?' for _ in columns)
                warehouse.executemany(f'INSERT INTO {stage} VALUES ({placeholders})',snapshot['rows'][name])
            key = ALIASES.get(columns[0][0],columns[0][0])
            if warehouse.execute(f'SELECT COUNT(*)<>COUNT(DISTINCT "{key}") OR '
                                 f'COUNT(*)<>COUNT("{key}") FROM {stage}').fetchone()[0]:
                raise ValueError('Source keys are missing or duplicated: ' + name)
        if warehouse.execute("""SELECT COUNT(*) FROM dw_stage_invoice i LEFT JOIN
            (SELECT InvoiceID,SUM(LineTotal) AS Amount FROM dw_stage_invoice_line GROUP BY InvoiceID) l
            ON l.InvoiceID=i.InvoiceID WHERE i.Status='Finalized'
            AND i.TotalAmount IS DISTINCT FROM COALESCE(l.Amount,0)""").fetchone()[0]:
            raise ValueError('Finalized invoice headers do not reconcile to their line totals')
        if warehouse.execute('SELECT COUNT(*) FROM dw_stage_invoice_line '
                             'WHERE LineTotal IS DISTINCT FROM Quantity*UnitPrice').fetchone()[0]:
            raise ValueError('Invoice line formula mismatch')
        if warehouse.execute('SELECT COUNT(*) FROM dw_stage_part WHERE PartID<=0').fetchone()[0]:
            raise ValueError('Part source keys must be positive; zero is reserved for Unknown')
        if warehouse.execute('SELECT COUNT(*) FROM dw_stage_appointment a LEFT JOIN dw_stage_region r USING (RegionID) WHERE r.RegionID IS NULL').fetchone()[0]:
            raise ValueError('Appointment has an undefined service region')
        if warehouse.execute("SELECT COUNT(*) FROM dw_stage_region WHERE RegionID<0 OR (RegionID=0 AND (RegionCode<>'UNKNOWN' OR RegionName<>'Unknown')) OR (RegionID>0 AND RegionCode='UNKNOWN')").fetchone()[0]:
            raise ValueError('Invalid source region identity')
        warehouse.execute(load_sql)
        validate_relationships(warehouse)
        actual = warehouse_totals(warehouse)
        if actual != snapshot['totals']:
            raise ValueError('Warehouse/source totals differ; the previous complete warehouse is preserved')
        for name in SOURCES:
            warehouse.execute('DROP TABLE dw_stage_' + name)
        if not in_transaction:
            warehouse.execute('COMMIT')
        return {'load_id':load_id,'schema_version':SCHEMA_VERSION,'extracted_rows':counts,
                'reconciliation':{key:str(value) if isinstance(value,Decimal) else value for key,value in actual.items()}}
    except BaseException:
        if not in_transaction:
            warehouse.execute('ROLLBACK')
        raise
