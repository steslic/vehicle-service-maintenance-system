"""Intraday logical deltas, commit-safe baselines and recoverable financial publication."""

from copy import deepcopy
from decimal import Decimal
import json
import os
import subprocess
import sys
import unittest

from actor_test_support import RegisteredActorMixin
from mysql_test_support import DisposableMySQLTestCase, ROOT
from test_warehouse_model import fixture_snapshot
import duckdb
from warehouse_model import SCHEMA_VERSION, load_snapshot, warehouse_totals
from warehouse_sweeps import apply_sweep, read_checkpoint
from warehouse_sweeps import publish_financials
from refresh_warehouse import QuietLog
from service_provisioning import connect


def reconcile(snapshot):
    rows=snapshot['rows']
    invoices=[r for r in rows['invoice'] if r[3]=='Finalized']
    repairs=[r for r in rows['repair'] if r[4]=='Completed']
    repair_ids={r[0] for r in repairs}
    usage=[r for r in rows['usage'] if r[1] in repair_ids]
    snapshot['totals']={'invoice_count':len(invoices),'invoice_amount':sum((Decimal(r[4]) for r in invoices),Decimal(0)),
        'repair_count':len(repairs),'labor_hours':sum((Decimal(r[6]) for r in repairs if r[6] is not None),Decimal(0)),
        'labor_cost':sum((Decimal(r[8]) for r in repairs if r[8] is not None),Decimal(0)),
        'missing_labor_cost':sum(r[8] is None for r in repairs),
        'missing_labor_hours':sum(r[6] is None for r in repairs),'usage_count':len(usage),
        'parts_cost':sum((r[3]*Decimal(r[4]) for r in usage),Decimal(0)),
        'parts_sales':sum((r[3]*Decimal(r[5]) for r in usage),Decimal(0))}
    return snapshot


class WarehouseSweepTests(unittest.TestCase):
    def setUp(self):
        self.w=duckdb.connect()
        self.addCleanup(self.w.close)
        self.s=fixture_snapshot()

    def test_current_model_initial_baseline_noop_and_full_load_rebaseline(self):
        load_snapshot(self.w,self.s)
        self.assertEqual(self.w.execute('SELECT SchemaVersion FROM analytics.LoadState').fetchone()[0],SCHEMA_VERSION)
        first=apply_sweep(self.w,self.s)
        repeated=apply_sweep(self.w,self.s)
        self.assertEqual((first['revision'],repeated['revision'],repeated['source_changed']),(1,1,0))
        self.assertEqual(repeated['warehouse_delta'],{})
        old_generation=repeated['generation']
        load_snapshot(self.w,self.s)
        self.assertEqual(self.w.execute('SELECT SchemaVersion FROM analytics.LoadState').fetchone()[0],SCHEMA_VERSION)
        rebased=apply_sweep(self.w,self.s)
        self.assertEqual(rebased['revision'],2)
        self.assertNotEqual(rebased['generation'],old_generation)
        full=apply_sweep(self.w,self.s,full=True)
        self.assertEqual(full['revision'],3)
        self.assertEqual(full['mode'],'full-baseline')
        self.assertEqual(warehouse_totals(self.w),self.s['totals'])

    def test_incompatible_versions_refuse_full_load_and_sweep_without_data_loss(self):
        apply_sweep(self.w,self.s)
        facts=self.w.execute('SELECT * FROM analytics.FactInvoice').fetchall()
        baseline=self.w.execute('SELECT * FROM etl.SourceRows ORDER BY 1,2').fetchall()
        checkpoint=self.w.execute('SELECT * FROM etl.SweepState').fetchall()
        for version in (1,999):
            with self.subTest(version=version):
                self.w.execute('UPDATE analytics.LoadState SET SchemaVersion=?',[version])
                state=self.w.execute('SELECT * FROM analytics.LoadState').fetchall()
                for operation in (load_snapshot,apply_sweep):
                    with self.assertRaisesRegex(ValueError,'schema/version differs'):
                        operation(self.w,self.s)
                    self.assertEqual(self.w.execute('SELECT * FROM analytics.LoadState').fetchall(),state)
                    self.assertEqual(self.w.execute('SELECT * FROM analytics.FactInvoice').fetchall(),facts)
                    self.assertEqual(self.w.execute('SELECT * FROM etl.SourceRows ORDER BY 1,2').fetchall(),baseline)
                    self.assertEqual(self.w.execute('SELECT * FROM etl.SweepState').fetchall(),checkpoint)

    def test_eligibility_deletes_and_related_dimension_changes(self):
        apply_sweep(self.w,self.s)
        changed=deepcopy(self.s)
        changed['rows']['invoice'][0]=(1,1,'2026-03-31','Draft','0.30',None)
        changed['rows']['repair'][0]=(1,1,'2026-01-01 10:00:00',None,'Cancelled','Oil Change',None,None,None)
        outcome=apply_sweep(self.w,reconcile(changed))
        self.assertEqual(outcome['mode'],'incremental')
        self.assertEqual(warehouse_totals(self.w)['invoice_count'],0)
        self.assertEqual(warehouse_totals(self.w)['usage_count'],0)
        self.assertEqual(outcome['warehouse_delta']['FactPartsUsage']['removed'],2)
        apply_sweep(self.w,self.s)
        changed=deepcopy(self.s)
        changed['rows']['usage']=changed['rows']['usage'][1:]
        outcome=apply_sweep(self.w,reconcile(changed))
        self.assertEqual(outcome['source_deleted'],1)
        self.assertEqual(warehouse_totals(self.w)['parts_cost'],Decimal('0.05'))
        changed=deepcopy(self.s)
        changed['rows']['part']=[(1,'P-1','Renamed'),(99,'P-99','Newly resolved')]
        changed['rows']['vehicle']=[(1,20)]
        outcome=apply_sweep(self.w,changed)
        self.assertEqual(self.w.execute('SELECT PartKey FROM analytics.FactPartsUsage WHERE PartsUsageID=2').fetchone()[0],99)
        self.assertEqual(self.w.execute('SELECT SourceCustomerID FROM analytics.DimAppointment WHERE AppointmentKey=1').fetchone()[0],20)
        self.assertEqual(warehouse_totals(self.w),self.s['totals'])
        self.assertEqual(outcome['warehouse_delta']['FactInvoice']['written'],0)

    def test_lower_id_arriving_later_and_same_id_updates_are_not_missed(self):
        apply_sweep(self.w,self.s)
        changed=deepcopy(self.s)
        for number in (100,50):
            changed['rows']['appointment'].append((number,1,'2026-04-01 10:00:00','Completed',0))
            changed['rows']['invoice'].append((number,number,'2026-04-01','Finalized','0.10',None))
            changed['rows']['invoice_line'].append((number,number,1,'0.10','0.10'))
            apply_sweep(self.w,reconcile(changed))
        self.assertEqual(warehouse_totals(self.w)['invoice_amount'],Decimal('0.50'))
        changed['rows']['invoice'][0]=(1,1,'2026-04-01','Finalized','0.40',None)
        changed['rows']['invoice_line'][0]=(1,1,4,'0.10','0.40')
        apply_sweep(self.w,reconcile(changed))
        self.assertEqual(warehouse_totals(self.w)['invoice_amount'],Decimal('0.60'))
        self.assertEqual(self.w.execute('SELECT InvoiceDateKey FROM analytics.FactInvoice WHERE InvoiceID=1').fetchone()[0],20260401)

    def test_failure_after_checkpoint_write_rolls_back_facts_baseline_and_revision(self):
        apply_sweep(self.w,self.s)
        before=self.w.execute('SELECT * FROM etl.SweepState').fetchall()
        cached=self.w.execute('SELECT * FROM etl.SourceRows ORDER BY 1,2').fetchall()
        changed=deepcopy(self.s)
        changed['rows']['invoice'][0]=(1,1,'2026-03-31','Finalized','0.40',None)
        changed['rows']['invoice_line'][0]=(1,1,4,'0.10','0.40')
        reconcile(changed)
        inner=self.w
        class FailAfterCheckpoint:
            def execute(self,sql,*args):
                result=inner.execute(sql,*args)
                if sql.startswith('INSERT INTO etl.SweepState'):
                    raise ValueError('Injected checkpoint failure')
                return result
            def executemany(self,*args):
                return inner.executemany(*args)
        with self.assertRaisesRegex(ValueError,'Injected checkpoint'):
            apply_sweep(FailAfterCheckpoint(),changed)
        self.assertEqual(self.w.execute('SELECT * FROM etl.SweepState').fetchall(),before)
        self.assertEqual(self.w.execute('SELECT * FROM etl.SourceRows ORDER BY 1,2').fetchall(),cached)
        self.assertEqual(warehouse_totals(self.w),self.s['totals'])
        self.assertEqual(apply_sweep(self.w,changed)['revision'],2)

    def test_empty_snapshot_removes_all_facts_and_repeated_empty_sweep_is_noop(self):
        apply_sweep(self.w,self.s)
        empty=deepcopy(self.s)
        empty['rows']={key:[] for key in empty['rows']}
        apply_sweep(self.w,reconcile(empty))
        self.assertEqual(warehouse_totals(self.w)['invoice_count'],0)
        repeated=apply_sweep(self.w,empty)
        self.assertEqual((repeated['revision'],repeated['source_changed'],repeated['source_deleted']),(2,0,0))
        self.assertIsNone(self.w.execute('SELECT SUM(ActualLaborCost) FROM analytics.FactRepair').fetchone()[0])


class FinancialSweepIntegrationTests(RegisteredActorMixin,DisposableMySQLTestCase):
    def setUp(self):
        super().setUp()
        self.report='vsm_dev_reporting_dec6'
        self.grant_database(self.report)
        self.addCleanup(lambda:self.sql(f'DROP DATABASE IF EXISTS `{self.report}`;'))
        self.secret=self.fixture/'owner.password'
        self.secret.touch(mode=0o600)
        self.secret.write_text(self.developer_password)
        self.path=self.fixture/'warehouse.duckdb'

    def install(self,*options,check=True):
        result=subprocess.run([sys.executable,'-B',str(ROOT/'scripts/setup_reporting.py'),
            '--mysql',self.mysql,'--socket',self.socket,'--database',self.report,
            '--password-file',str(self.secret),*options],text=True,capture_output=True,timeout=30)
        if check:
            self.assertEqual(result.returncode,0,result.stdout+result.stderr)
        return result

    def command(self,script,*options,check=True):
        env=dict(os.environ,VSM_WAREHOUSE_ODS_PASSWORD=self.developer_password,
                 VSM_WAREHOUSE_REPORTING_PASSWORD=self.developer_password)
        args=[sys.executable,'-B',str(ROOT/'scripts'/script),'--mysql',self.mysql,'--socket',self.socket,
              '--ods-database',self.database,'--warehouse',str(self.path)]
        if script!='load_warehouse.py':
            args+=['--reporting-database',self.report]
        result=subprocess.run(args+list(options),env=env,text=True,capture_output=True,timeout=60)
        self.assertNotIn(self.developer_password,result.stdout+result.stderr)
        if check:
            self.assertEqual(result.returncode,0,result.stdout+result.stderr)
            return json.loads(result.stdout)
        return result

    def report_total(self):
        return self.scalar(f'SELECT SUM(FinalizedInvoiceValue),SUM(CapturedPartsCost),SUM(CapturedPartsSalesValue) '
                           f'FROM `{self.report}`.QuarterlyFinancials;')

    def test_initial_later_transitions_noop_publication_failure_retry_and_appointments(self):
        self.install()
        initial_appointments=self.command('refresh_warehouse.py')
        self.assertEqual(initial_appointments['warehouse_rows'],16)
        appointment=self.book()
        repair=self.open_repair(appointment)
        before=self.application_snapshot()
        first=self.command('sweep_warehouse.py')
        with duckdb.connect(str(self.path),read_only=True) as warehouse:
            self.assertEqual(warehouse.execute('SELECT SchemaVersion FROM analytics.LoadState').fetchone()[0],SCHEMA_VERSION)
        self.assertEqual(self.report_total(),'491.94\t221.50\t526.84')
        self.assertEqual(self.application_snapshot(),before)
        repeated=self.command('sweep_warehouse.py','--ods-password-file',str(self.secret),
                              '--reporting-password-file',str(self.secret))
        self.assertEqual(repeated['sweep']['revision'],first['sweep']['revision'])
        self.assertEqual(repeated['sweep']['source_changed'],0)
        self.invoke('sp_UpdateInvoice',3,'2026-10-15','120.96')
        self.invoke('sp_FinalizeInvoice',3)
        self.invoke('sp_SetRepairStatus',repair,'In Progress',user='tech_ben')
        self.actor('tech_ben',f"CALL sp_CompleteRepair({repair},1,NULL,JSON_ARRAY(JSON_OBJECT('partId',1,'qty',2)));")
        transitioned=self.command('sweep_warehouse.py')
        self.assertEqual(transitioned['sweep']['mode'],'incremental')
        self.assertEqual(self.report_total(),'612.90\t230.50\t546.82')
        self.assertEqual(self.scalar(f'SELECT FinalizedInvoiceValue FROM `{self.report}`.QuarterlyFinancials WHERE QuarterKey=20263;'),'41.99')
        self.assertEqual(self.scalar(f'SELECT FinalizedInvoiceValue FROM `{self.report}`.QuarterlyFinancials WHERE QuarterKey=20264;'),'570.91')
        self.invoke('sp_SetServiceAppointmentStatus',appointment,'Completed',None)
        invoice=int(self.invoke('sp_CreateInvoice',appointment,self.value('SELECT UTC_DATE();'),'1.23'))
        self.invoke('sp_CreateInvoiceLineItem',invoice,'Retry test',1,'1.23')
        self.invoke('sp_FinalizeInvoice',invoice)
        old_rows=self.scalar(f'SELECT * FROM `{self.report}`.QuarterlyFinancials ORDER BY QuarterKey,RegionKey;')
        old_meta=self.scalar(f'SELECT * FROM `{self.report}`.FinancialPublication;')
        self.sql(f"CREATE TRIGGER `{self.report}`.reject_financial BEFORE INSERT ON `{self.report}`.QuarterlyFinancials "
                 "FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Private publication failure';")
        failed=self.command('sweep_warehouse.py',check=False)
        self.assertNotEqual(failed.returncode,0)
        self.assertIn('financial publication',failed.stderr)
        self.assertEqual(self.scalar(f'SELECT * FROM `{self.report}`.QuarterlyFinancials ORDER BY QuarterKey,RegionKey;'),old_rows)
        self.assertEqual(self.scalar(f'SELECT * FROM `{self.report}`.FinancialPublication;'),old_meta)
        with duckdb.connect(str(self.path),read_only=True) as warehouse:
            committed=read_checkpoint(warehouse)[0]['revision']
            self.assertEqual(warehouse_totals(warehouse)['invoice_amount'],Decimal('614.13'))
        self.sql(f'DROP TRIGGER `{self.report}`.reject_financial;')
        retry=self.command('sweep_warehouse.py')
        self.assertEqual((retry['sweep']['source_changed'],retry['sweep']['source_deleted']),(0,0))
        self.assertEqual(retry['sweep']['revision'],committed)
        self.assertEqual(self.report_total(),'614.13\t230.50\t546.82')
        self.assertEqual(self.scalar(f'SELECT Revision FROM `{self.report}`.FinancialPublication;'),str(committed))
        self.assertEqual(self.command('refresh_warehouse.py')['warehouse_rows'],17)
        self.assertEqual(self.command('refresh_warehouse.py')['extracted_rows'],0)
        self.assertEqual(self.scalar(f'SELECT SUM(AppointmentCount) FROM `{self.report}`.AppointmentCounts;'),'17')
        query=(ROOT/'sql/reporting/financial_power_bi_pull.sql').read_text()
        self.sql(query)
        self.validate_current_schema()
        print('\nFINANCIAL PUBLICATION: 491.94/221.50/526.84 -> 612.90/230.50/546.82; '
              'failed publish retained old snapshot; zero-delta retry published 614.13; appointment total 17.',flush=True)

    def test_additive_reporting_install_preserves_appointment_rows_and_grants(self):
        self.sql((ROOT/'sql/reporting/setup.sql').read_text())
        self.sql(f"INSERT INTO `{self.report}`.AppointmentCounts VALUES ('2026-12-06','Scheduled',3,UTC_TIMESTAMP(6));")
        grants=self.scalar('SHOW GRANTS;')
        self.install('--add-financials')
        self.assertEqual(self.scalar(f'SELECT AppointmentCount FROM `{self.report}`.AppointmentCounts;'),'3')
        self.assertEqual(self.scalar('SHOW GRANTS;'),grants)
        self.assertNotEqual(self.install('--add-financials',check=False).returncode,0)
        self.assertEqual(self.scalar(f'SELECT AppointmentCount FROM `{self.report}`.AppointmentCounts;'),'3')

    def test_empty_publication_metadata_and_stale_or_foreign_writer_refusal(self):
        self.install()
        self.command('sweep_warehouse.py')
        base=[self.mysql,'--no-defaults','--protocol=SOCKET','--socket='+self.socket,
              '--user=vsm_developer','--database='+self.report,'--batch','--raw',
              '--skip-column-names','--skip-force','--skip-reconnect','--unbuffered']
        with duckdb.connect(str(self.path)) as warehouse, connect(base,self.developer_password,QuietLog()) as reporting:
            empty=fixture_snapshot()
            empty['source']=json.loads(warehouse.execute('SELECT Identity FROM WarehouseSource').fetchone()[0])
            empty['rows']={key:[] for key in empty['rows']}
            reconcile(empty)
            checkpoint=apply_sweep(warehouse,empty)
            publish_financials(reporting,warehouse,empty,checkpoint)
            self.assertEqual(self.scalar(f'SELECT COUNT(*) FROM `{self.report}`.QuarterlyFinancials;'),'0')
            self.assertEqual(self.scalar(f'SELECT Revision FROM `{self.report}`.FinancialPublication;'),'2')
            for bad in (dict(checkpoint,revision=1),dict(checkpoint,instance_id='another-warehouse')):
                with self.assertRaises(ValueError):
                    publish_financials(reporting,warehouse,empty,bad)
            self.assertEqual(self.scalar(f'SELECT Revision FROM `{self.report}`.FinancialPublication;'),'2')
            publish_financials(reporting,warehouse,empty,checkpoint)


if __name__=='__main__':
    unittest.main()
