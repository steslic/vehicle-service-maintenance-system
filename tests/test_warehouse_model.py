"""Current dimensional full loads: exact money, independent grains, MVCC and rollback."""

from contextlib import contextmanager
from copy import deepcopy
from datetime import date
from decimal import Decimal
import json
import os
from pathlib import Path
import subprocess
import sys
import unittest
import uuid

from actor_test_support import RegisteredActorMixin
from mysql_test_support import DisposableMySQLTestCase, ROOT
import duckdb
from refresh_warehouse import QuietLog, initialize_warehouse, load_appointments
from service_provisioning import connect
from warehouse_model import SCHEMA_VERSION, SOURCES, extract_snapshot, load_snapshot, warehouse_totals


def fixture_snapshot():
    rows = {
        'region':[(0,'UNKNOWN','Unknown')],
        'appointment':[(1,1,'2026-01-01 10:00:00','Completed',0),(2,99,'2026-02-01 10:00:00','Scheduled',0)],
        'vehicle':[(1,10)],
        'invoice':[(1,1,'2026-03-31','Finalized','0.30','2026-04-01 10:00:00'),
                   (2,2,'2026-04-01','Draft','100.00',None)],
        'invoice_line':[(1,1,3,'0.10','0.30'),(2,2,1,'100.00','100.00')],
        'repair':[(1,1,'2026-01-01 10:00:00','2026-07-01 10:00:00','Completed','Oil Change',None,1,None),
                  (2,1,'2026-01-01 10:00:00','2026-07-01 11:00:00','Completed','Diagnostic','2.25',1,None),
                  (3,2,'2026-02-01 10:00:00',None,'Open','Diagnostic',None,None,None)],
        'usage':[(1,1,1,3,'0.10','0.20','2026-06-30 23:59:59'),
                 (2,1,99,1,'0.05','0.15','2026-06-30 23:59:59'),
                 (3,3,1,1,'999.00','1000.00','2026-06-30 23:59:59')],
        'part':[(1,'P-1','Part one')],
    }
    return {'source':{'server_uuid':'unit-source','database':'vsm_dev_operational'},
            'started':'2026-12-05 00:00:00.000001','finished':'2026-12-05 00:00:00.000002',
            'rows':rows,'totals':{'invoice_count':1,'invoice_amount':Decimal('0.30'),
            'repair_count':2,'labor_hours':Decimal('2.25'),'missing_labor_hours':1,'labor_cost':Decimal('0.00'),'missing_labor_cost':2,
            'usage_count':2,'parts_cost':Decimal('0.35'),'parts_sales':Decimal('0.75')}}


class WarehouseModelTests(unittest.TestCase):
    def setUp(self):
        self.warehouse = duckdb.connect()
        self.addCleanup(self.warehouse.close)
        self.snapshot = fixture_snapshot()

    def test_current_model_preserves_appointments_reruns_exact_money_and_safe_joins(self):
        initialize_warehouse(self.warehouse,self.snapshot['source'])
        load_appointments(self.warehouse,[(17,'2026-12-05 10:00:00','Scheduled')])
        self.warehouse.execute("CREATE TABLE PersonalNotes AS SELECT 'preserve me' AS note")
        first = load_snapshot(self.warehouse,self.snapshot)
        second = load_snapshot(self.warehouse,self.snapshot)
        self.assertEqual(first['schema_version'],SCHEMA_VERSION)
        self.assertEqual(second['schema_version'],SCHEMA_VERSION)
        self.assertEqual(first['reconciliation'],second['reconciliation'])
        self.assertNotEqual(first['load_id'],second['load_id'])
        self.assertEqual(self.warehouse.execute('SELECT AppointmentID FROM ServiceAppointment').fetchall(),[(17,)])
        self.assertEqual(self.warehouse.execute('SELECT * FROM PersonalNotes').fetchall(),[('preserve me',)])
        self.assertEqual(self.warehouse.execute('SELECT SUM(InvoiceRevenue),SUM(CapturedPartsCost) '
            'FROM analytics.QuarterlyActivity').fetchone(),(Decimal('0.30'),Decimal('0.35')))
        self.assertEqual(self.warehouse.execute('SELECT SUM(f.InvoiceAmount) FROM analytics.FactInvoice f '
            'JOIN analytics.DimDate d ON d.DateKey=f.InvoiceDateKey '
            'JOIN analytics.DimRegion r USING (RegionKey) JOIN analytics.DimAppointment a USING (AppointmentKey)').fetchone()[0],Decimal('0.30'))
        self.assertEqual(self.warehouse.execute('SELECT SUM(f.CapturedPartsCost) FROM analytics.FactPartsUsage f '
            'JOIN analytics.DimPart p USING (PartKey) JOIN analytics.DimRegion r USING (RegionKey) '
            'JOIN analytics.DimDate d ON d.DateKey=f.CompletionDateKey').fetchone()[0],Decimal('0.35'))
        self.assertEqual(self.warehouse.execute('SELECT PartKey,SourcePartID FROM analytics.FactPartsUsage '
            'WHERE PartsUsageID=2').fetchone(),(0,99))
        self.assertIsNone(self.warehouse.execute('SELECT SourceCustomerID FROM analytics.DimAppointment WHERE AppointmentKey=2').fetchone()[0])
        self.assertEqual(self.warehouse.execute('SELECT COUNT(*) FROM analytics.FactRepair WHERE ActualLaborCost IS NULL').fetchone()[0],2)
        self.assertEqual(self.warehouse.execute('SELECT COUNT(*) FROM analytics.DimRegion WHERE RegionKey=0').fetchone()[0],1)
        # Demonstrate why the supplied quarterly view avoids raw fact joins.
        inflated = self.warehouse.execute('SELECT SUM(i.InvoiceAmount) FROM analytics.FactInvoice i '
            'JOIN analytics.FactPartsUsage p USING (AppointmentKey)').fetchone()[0]
        self.assertEqual(inflated,Decimal('0.60'))

    def test_quarter_year_leap_boundaries_and_missing_optional_date(self):
        dates = ['2026-03-31','2026-04-01','2026-06-30','2026-07-01',
                 '2026-09-30','2026-10-01','2026-12-31','2027-01-01','2028-02-29']
        self.snapshot['rows']['appointment'] = [(i,i,day+' 00:00:00','Completed',0) for i,day in enumerate(dates,1)]
        self.snapshot['rows']['invoice'] = [(i,i,day,'Finalized','0.10',None) for i,day in enumerate(dates,1)]
        self.snapshot['rows']['invoice_line'] = [(i,i,1,'0.10','0.10') for i in range(1,10)]
        self.snapshot['totals'].update(invoice_count=9,invoice_amount=Decimal('0.90'))
        load_snapshot(self.warehouse,self.snapshot)
        actual = self.warehouse.execute('SELECT f.InvoiceID,d.QuarterKey,f.FinalizationDateKey '
            'FROM analytics.FactInvoice f JOIN analytics.DimDate d ON d.DateKey=f.InvoiceDateKey ORDER BY f.InvoiceID').fetchall()
        self.assertEqual([row[1] for row in actual],[20261,20262,20262,20263,20263,20264,20264,20271,20281])
        self.assertTrue(all(row[2]==0 for row in actual))
        self.assertEqual(self.warehouse.execute('SELECT FullDate FROM analytics.DimDate WHERE DateKey=20280229').fetchone()[0],date(2028,2,29))

    def test_late_reconciliation_failure_restores_complete_previous_schema_and_load_state(self):
        load_snapshot(self.warehouse,self.snapshot)
        before = self.warehouse.execute('SELECT * FROM analytics.LoadState').fetchall()
        bad = deepcopy(self.snapshot)
        bad['rows']['invoice'][0] = (1,1,'2026-03-31','Finalized','0.40','2026-04-01 10:00:00')
        bad['rows']['invoice_line'][0] = (1,1,4,'0.10','0.40')
        bad['totals']['invoice_amount'] = Decimal('0.40')
        bad['totals']['parts_cost'] += Decimal('0.01')
        with self.assertRaisesRegex(ValueError,'totals differ'):
            load_snapshot(self.warehouse,bad)
        self.assertEqual(self.warehouse.execute('SELECT * FROM analytics.LoadState').fetchall(),before)
        self.assertEqual(warehouse_totals(self.warehouse),self.snapshot['totals'])
        load_snapshot(self.warehouse,self.snapshot)

    def test_unrecognized_or_changed_schema_refuses_without_data_loss(self):
        self.warehouse.execute('CREATE SCHEMA analytics; CREATE TABLE analytics.KeepMe AS SELECT 42 AS value')
        with self.assertRaisesRegex(ValueError,'not a recognized'):
            load_snapshot(self.warehouse,self.snapshot)
        self.assertEqual(self.warehouse.execute('SELECT * FROM analytics.KeepMe').fetchall(),[(42,)])
        self.warehouse.execute('DROP TABLE analytics.KeepMe; DROP SCHEMA analytics')
        load_snapshot(self.warehouse,self.snapshot)
        self.warehouse.execute('ALTER TABLE analytics.FactInvoice ADD COLUMN UserNotes VARCHAR')
        with self.assertRaisesRegex(ValueError,'schema/version differs'):
            load_snapshot(self.warehouse,self.snapshot)
        self.assertEqual(warehouse_totals(self.warehouse),self.snapshot['totals'])

    def test_first_failure_and_wrong_source_roll_back_without_changing_appointment_tables(self):
        bad = deepcopy(self.snapshot)
        bad['rows']['invoice_line'][0] = (1,1,3,'0.10','0.31')
        with self.assertRaisesRegex(ValueError,'line totals'):
            load_snapshot(self.warehouse,bad)
        self.assertEqual(self.warehouse.execute('SHOW TABLES').fetchall(),[])
        initialize_warehouse(self.warehouse,dict(self.snapshot['source'],server_uuid='another-server'))
        load_appointments(self.warehouse,[(17,'2026-12-05 00:00:00','Scheduled')])
        with self.assertRaisesRegex(ValueError,'different ODS'):
            load_snapshot(self.warehouse,self.snapshot)
        self.assertEqual(self.warehouse.execute('SELECT COUNT(*) FROM ServiceAppointment').fetchone()[0],1)

    def test_empty_source_has_unknown_members_and_zero_facts(self):
        self.snapshot['rows'] = {name:[] for name in SOURCES}
        self.snapshot['totals'] = {key:Decimal('0.00') if isinstance(value,Decimal) else 0
                                   for key,value in self.snapshot['totals'].items()}
        load_snapshot(self.warehouse,self.snapshot)
        self.assertEqual(warehouse_totals(self.warehouse),self.snapshot['totals'])
        self.assertEqual(self.warehouse.execute('SELECT DateKey FROM analytics.DimDate').fetchall(),[(0,)])


class WarehouseODSExtractionTests(RegisteredActorMixin,DisposableMySQLTestCase):
    def setUp(self):
        super().setUp()
        self.password = uuid.uuid4().hex
        self.addCleanup(lambda:self.admin_sql("DROP USER IF EXISTS 'dimensional_reader'@'localhost';"))
        self.admin_sql(f"CREATE USER 'dimensional_reader'@'localhost' IDENTIFIED BY '{self.password}';")
        for table,_,columns in SOURCES.values():
            self.admin_sql('GRANT SELECT ('+','.join('`'+name+'`' for name,_ in columns)+') '
                f"ON `{self.database}`.`{table}` TO 'dimensional_reader'@'localhost';")
        self.warehouse_path = self.fixture/'appointments.duckdb'

    @contextmanager
    def reader(self):
        command=[self.mysql,'--no-defaults','--protocol=SOCKET','--socket='+self.socket,
            '--user=dimensional_reader','--database='+self.database,'--batch','--raw',
            '--skip-column-names','--skip-force','--skip-reconnect','--unbuffered','--default-character-set=utf8mb4']
        with connect(command,self.password,QuietLog()) as session:
            yield session

    def load_cli(self):
        env=dict(os.environ,VSM_WAREHOUSE_ODS_PASSWORD=self.password)
        result=subprocess.run([sys.executable,'-B',str(ROOT/'scripts/load_warehouse.py'),
            '--mysql',self.mysql,'--socket',self.socket,'--ods-database',self.database,
            '--ods-user','dimensional_reader','--warehouse',str(self.warehouse_path)],
            env=env,text=True,capture_output=True,timeout=60)
        self.assertEqual(result.returncode,0,result.stdout+result.stderr)
        self.assertNotIn(self.password,result.stdout+result.stderr)
        return json.loads(result.stdout)

    def test_initial_cli_reconciliation_rerun_source_read_only_and_snapshot_isolation(self):
        before=self.application_snapshot()
        first=self.load_cli()
        self.assertEqual(first['reconciliation'],{
            'invoice_count':3,'invoice_amount':'491.94','repair_count':7,'labor_hours':'7.75',
            'missing_labor_hours':0,'labor_cost':'0.00','missing_labor_cost':7,'usage_count':9,'parts_cost':'221.50','parts_sales':'526.84'})
        self.assertEqual(self.load_cli()['reconciliation'],first['reconciliation'])
        self.assertEqual(self.application_snapshot(),before)
        print('\nDIMENSIONAL RECONCILIATION: '+json.dumps(first['reconciliation'],sort_keys=True),flush=True)
        with self.reader() as reader:
            test=self
            class CommitDuringExtraction:
                committed=False
                def run(self,sql):
                    result=reader.run(sql)
                    if 'FROM `Invoice` ORDER BY' in sql and not self.committed:
                        self.committed=True
                        test.invoke('sp_UpdateInvoice',3,'2026-10-15','120.96')
                        test.invoke('sp_FinalizeInvoice',3)
                        fields=test.value('SELECT PartNumber,PartName,UnitSellingPrice,MinimumInventoryLevel,ActiveStatus FROM Part WHERE PartID=1;').split('\t')
                        test.invoke('sp_UpdatePart',1,fields[0],fields[1],'999.99',fields[2],int(fields[3]),int(fields[4]),user='mgr_mike')
                    return result
            frozen=extract_snapshot(CommitDuringExtraction(),self.database)
        self.assertEqual(frozen['totals']['invoice_amount'],Decimal('491.94'))
        with duckdb.connect(str(self.warehouse_path)) as warehouse:
            load_snapshot(warehouse,frozen)
            self.assertEqual(warehouse_totals(warehouse)['invoice_amount'],Decimal('491.94'))
            for statement in warehouse.extract_statements((ROOT/'sql/warehouse/queries.sql').read_text()):
                warehouse.execute(statement).fetchall()
        after=self.load_cli()['reconciliation']
        self.assertEqual(after['invoice_amount'],'612.90')
        self.assertEqual(after['parts_cost'],'221.50')
        self.assertEqual(after['parts_sales'],'526.84')
        self.validate_current_schema()
        print('DIMENSIONAL MVCC: concurrent invoice finalization hidden until next snapshot; catalog cost change preserved captured costs.',flush=True)

    def test_appointment_publication_continues_before_and_after_dimensional_load(self):
        report='vsm_dev_reporting_dec6'
        self.addCleanup(lambda:self.sql(f'DROP DATABASE IF EXISTS `{report}`;'))
        for script,user,password in [('accounts.py','admin',self.admin_password),
                                     ('setup_reporting.py','developer',self.developer_password)]:
            secret=self.fixture/(user+'.password')
            secret.touch(mode=0o600)
            secret.write_text(password)
            result=subprocess.run([sys.executable,'-B',str(ROOT/'scripts'/script),'--mysql',self.mysql,
                '--socket',self.socket,'--database',report,'--password-file',str(secret)],
                text=True,capture_output=True,timeout=30)
            self.assertEqual(result.returncode,0,result.stdout+result.stderr)
        def refresh_appointments():
            environment=dict(os.environ,VSM_WAREHOUSE_ODS_PASSWORD=self.developer_password,
                             VSM_WAREHOUSE_REPORTING_PASSWORD=self.developer_password)
            result=subprocess.run([sys.executable,'-B',str(ROOT/'scripts/refresh_warehouse.py'),
                '--mysql',self.mysql,'--socket',self.socket,'--ods-database',self.database,
                '--reporting-database',report,'--warehouse',str(self.warehouse_path)],
                env=environment,text=True,capture_output=True,timeout=60)
            self.assertEqual(result.returncode,0,result.stdout+result.stderr)
            return json.loads(result.stdout)
        self.assertEqual(refresh_appointments()['warehouse_rows'],16)
        self.load_cli()
        self.assertEqual(refresh_appointments()['extracted_rows'],0)
        self.assertEqual(self.scalar(f'SELECT SUM(AppointmentCount) FROM `{report}`.AppointmentCounts;'),'16')
        self.book()
        self.load_cli()
        self.assertEqual(refresh_appointments()['extracted_rows'],1)
        self.assertEqual(self.scalar(f'SELECT SUM(AppointmentCount) FROM `{report}`.AppointmentCounts;'),'17')
        self.assertEqual(refresh_appointments()['extracted_rows'],0)
        with duckdb.connect(str(self.warehouse_path)) as warehouse:
            self.assertEqual(warehouse_totals(warehouse)['invoice_amount'],Decimal('491.94'))
        print('APPOINTMENT COMPATIBILITY: same DuckDB file, report totals 16 -> 17 -> 17, dimensional revenue unchanged.',flush=True)


if __name__=='__main__':
    unittest.main()
