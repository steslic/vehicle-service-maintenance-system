"""Default fresh GUI build, fictional balances, and corrected/idempotent BI.

All integration state belongs to a newly created socket-only private server.
"""
from datetime import date
from decimal import Decimal
import os
import subprocess
import sys
import unittest
import uuid

import duckdb

from mysql_test_support import DisposableMySQLTestCase, ROOT
from demo_seed import generate
import test_warehouse_sweeps as sweeps


class DemoGeneratorTests(unittest.TestCase):
    def test_date_is_the_only_generation_input_and_no_existing_records_are_mutated(self):
        sql = generate(date(2026, 12, 9))
        self.assertEqual(sql, generate(date(2026, 12, 9)))
        self.assertNotEqual(sql, generate(date(2026, 12, 10)))
        for forbidden in ('UPDATE ', 'DELETE ', 'ALTER ', 'DROP ', 'CREATE USER', 'UserAccount', 'TemporalEvent', 'History'):
            self.assertNotIn(forbidden, sql)
        self.assertIn('example.invalid', sql)
        self.assertIn('2026-12-09 08:00:00', sql)


class DemoInstallationTests(DisposableMySQLTestCase):
    install = sweeps.FinancialSweepIntegrationTests.install
    command = sweeps.FinancialSweepIntegrationTests.command

    def value(self, sql):
        return self.scalar(f'USE `{self.database}`; '+sql)

    def test_default_gui_build_and_reconciled_corrected_intraday_pipeline(self):
        service_password = uuid.uuid4().hex
        self.addCleanup(lambda: self.admin_sql("DROP USER IF EXISTS 'shop_service'@'localhost'; DROP ROLE IF EXISTS 'shop_service_calls', 'role_manager', 'role_service_advisor', 'role_technician';"))
        result = subprocess.run([sys.executable, '-B', str(self.fixture/'scripts/setup_gui.py'),
            '--mysql', self.mysql, '--socket', self.socket, '--database', self.database,
            '--seed-date', '2026-12-09'], env=dict(self.build_env(), VSM_SERVICE_PASSWORD=service_password),
            text=True, capture_output=True, timeout=120)
        self.assertEqual(result.returncode, 0, result.stdout+result.stderr)
        self.assertIn('GUI SETUP SUCCESS', result.stdout)
        self.assertIn('PASS\t69', result.stdout)
        self.assertIn('CURRENT SCHEMA: VERIFIED (287 objects)', result.stdout)
        for secret in (service_password, self.developer_password, self.admin_password):
            self.assertNotIn(secret, result.stdout+result.stderr)
        expected = {'Customer':40, 'Vehicle':41, 'Technician':7, 'Part':24, 'ServiceAppointment':240,
                    'Repair':138, 'Invoice':84, 'InvoiceLineItem':249, 'PartsUsage':189, 'AuditLog':132}
        for table, count in expected.items():
            self.assertEqual(self.value(f'SELECT COUNT(*) FROM `{table}`;'), str(count), table)
        self.assertEqual(self.value('SELECT COUNT(*) FROM Repair WHERE Status="Completed" AND ActualLaborCost IS NOT NULL;'), '120')
        self.assertEqual(self.value('SELECT COUNT(*) FROM Part WHERE QuantityOnHand<MinimumInventoryLevel;'), '10')
        self.assertEqual(self.value('SELECT COUNT(*) FROM ServiceAppointment WHERE DATE(AppointmentDateTime)="2026-12-09" AND AppointmentID>=1000;'), '10')
        self.assertEqual(self.value('SELECT COUNT(*) FROM RepairHistory WHERE HistoryOrigin="Snapshot" AND HistoryValidFrom IS NULL;'), '138')
        self.report='vsm_dev_reporting_regional'
        self.grant_database(self.report)
        self.addCleanup(lambda: self.sql(f'DROP DATABASE IF EXISTS `{self.report}`;'))
        self.secret=self.fixture/'owner.password'
        self.secret.touch(mode=0o600)
        self.secret.write_text(self.developer_password)
        self.path=self.fixture/'new-demo.duckdb'
        self.install()
        initial_appointments=self.command('refresh_warehouse.py')
        self.assertEqual(initial_appointments['warehouse_rows'],240)
        initial=self.command('sweep_warehouse.py')
        self.assertGreater(initial['sweep']['source_changed'],0)

        def reconcile():
            with duckdb.connect(str(self.path),read_only=True) as w:
                self.assertEqual(w.execute('SELECT COUNT(*),COUNT(DISTINCT RepairID) FROM analytics.FactRepair').fetchone(), (127,127))
                self.assertEqual(w.execute('SELECT COUNT(*),COUNT(DISTINCT InvoiceID) FROM analytics.FactInvoice').fetchone(), (67,67))
                self.assertEqual(w.execute('SELECT COUNT(*),COUNT(DISTINCT PartsUsageID) FROM analytics.FactPartsUsage').fetchone(), (189,189))
                for region in (0,10,20):
                    # Separate grains prevent multiplication by invoice/usage lines.
                    revenue=Decimal(self.value(f"SELECT COALESCE(SUM(i.TotalAmount),0) FROM Invoice i JOIN ServiceAppointment a USING(AppointmentID) WHERE i.Status='Finalized' AND a.RegionID={region};"))
                    parts=Decimal(self.value(f"SELECT COALESCE(SUM(u.QuantityUsed*u.UnitCostAtTimeOfUse),0) FROM PartsUsage u JOIN Repair r USING(RepairID) JOIN ServiceAppointment a USING(AppointmentID) WHERE r.Status='Completed' AND a.RegionID={region};"))
                    labor=Decimal(self.value(f"SELECT COALESCE(SUM(r.ActualLaborCost),0) FROM Repair r JOIN ServiceAppointment a USING(AppointmentID) WHERE r.Status='Completed' AND a.RegionID={region};"))
                    sums=w.execute('SELECT SUM(InvoiceRevenue),SUM(CapturedPartsCost),COALESCE(SUM(ActualLaborCost),0) FROM analytics.QuarterlyActivity WHERE RegionKey=?',[region]).fetchone()
                    self.assertEqual(sums,(revenue,parts,labor))
                rows=w.execute('SELECT QuarterKey,RegionKey,InvoiceRevenue,CapturedPartsCost,ActualLaborCost,MissingLaborCostCount,ActivityContribution FROM analytics.QuarterlyActivity ORDER BY 1,2').fetchall()
                for _,_,revenue,parts,labor,missing,contribution in rows:
                    self.assertEqual(contribution, None if missing else revenue-parts-labor)
                # Reconcile every quarter and region independently from the ODS,
                # with each financial grain aggregated before combining values.
                expected={}
                def group(quarter,region):
                    return expected.setdefault((int(quarter),int(region)),[Decimal('0'),Decimal('0'),Decimal('0'),0])
                for line in self.value("SELECT YEAR(i.InvoiceDate)*10+QUARTER(i.InvoiceDate),a.RegionID,SUM(i.TotalAmount) FROM Invoice i JOIN ServiceAppointment a USING(AppointmentID) WHERE i.Status='Finalized' GROUP BY 1,2;").splitlines():
                    quarter,region,value=line.split('\t');group(quarter,region)[0]=Decimal(value)
                for line in self.value("SELECT YEAR(r.CompletionDateTime)*10+QUARTER(r.CompletionDateTime),a.RegionID,SUM(u.QuantityUsed*u.UnitCostAtTimeOfUse) FROM PartsUsage u JOIN Repair r USING(RepairID) JOIN ServiceAppointment a USING(AppointmentID) WHERE r.Status='Completed' GROUP BY 1,2;").splitlines():
                    quarter,region,value=line.split('\t');group(quarter,region)[1]=Decimal(value)
                for line in self.value("SELECT YEAR(r.CompletionDateTime)*10+QUARTER(r.CompletionDateTime),a.RegionID,COALESCE(SUM(r.ActualLaborCost),0),SUM(r.ActualLaborCost IS NULL) FROM Repair r JOIN ServiceAppointment a USING(AppointmentID) WHERE r.Status='Completed' GROUP BY 1,2;").splitlines():
                    quarter,region,value,missing=line.split('\t');entry=group(quarter,region);entry[2:]=[Decimal(value),int(missing)]
                actual={(q,r):[revenue,parts,labor,missing] for q,r,revenue,parts,labor,missing,_ in rows}
                self.assertEqual(actual,{key:[revenue,parts,None if missing else labor,missing] for key,(revenue,parts,labor,missing) in expected.items()})
                published=self.scalar(f'SELECT COUNT(*),SUM(FinalizedInvoiceValue),SUM(CapturedPartsCost) FROM `{self.report}`.QuarterlyFinancials;')
                self.assertEqual(published, f'{len(rows)}\t{sum(r[2] for r in rows):.2f}\t{sum(r[3] for r in rows):.2f}')
                return rows
        before=reconcile()
        def service(sql):
            return self.account_sql('shop_service',service_password,f'USE `{self.database}`; '+sql)
        # Restricted service resolves the real Manager actor and exact delegations.
        service("CALL sp_SetAppointmentRegion(1000,20,'Fictional service area correction',1); CALL sp_RecordRepairLaborCost(1000,'27.75','Fictional approved expense correction',1);")
        self.assertEqual(self.value('SELECT RegionID,HistoryUserID,HistoryReason FROM ServiceAppointmentHistory WHERE AppointmentID=1000 AND HistoryIsCurrent=1;'), '20\t1\tFictional service area correction')
        self.assertEqual(self.value('SELECT ActualLaborCost,HistoryUserID,HistoryReason FROM RepairHistory WHERE RepairID=1000 AND HistoryIsCurrent=1;'), '27.75\t1\tFictional approved expense correction')
        for actor in (2,3):
            rejected=self.account_sql('shop_service',service_password,f"USE `{self.database}`; CALL sp_RecordRepairLaborCost(1000,'0','Unauthorized',{actor});",check=False)
            self.assertNotEqual(rejected.returncode,0)
        protected=self.account_sql('shop_service',service_password,f'USE `{self.database}`; SELECT ActualLaborCost FROM Repair;',check=False)
        self.assertNotEqual(protected.returncode,0)
        corrected=self.command('sweep_warehouse.py')
        self.assertEqual(corrected['sweep']['source_changed'],2)
        after=reconcile()
        self.assertNotEqual(before,after)
        unchanged=self.command('sweep_warehouse.py')
        self.assertEqual((unchanged['sweep']['source_changed'],unchanged['sweep']['warehouse_delta'],unchanged['sweep']['revision']), (0,{},corrected['sweep']['revision']))
        self.assertEqual(reconcile(),after)
        repeated_appointments=self.command('refresh_warehouse.py')
        self.assertEqual(repeated_appointments['warehouse_rows'],240)
        self.assertEqual(repeated_appointments['extracted_rows'],0)
