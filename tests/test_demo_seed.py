"""Default fresh GUI build, fictional balances, and corrected/idempotent BI.

All integration state belongs to a newly created socket-only private server.
"""
from datetime import date
from decimal import Decimal
import hashlib
import json
import os
import re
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

    def test_estimates_are_additive_to_the_existing_generated_dataset(self):
        sql = generate(date(2026, 12, 9))
        original = re.sub(r'^INSERT INTO `(RepairEstimate|EstimateLineItem)` .*?;\n', '', sql,
                          flags=re.MULTILINE | re.DOTALL)
        # Captured before the estimate extension: protects every preexisting
        # generated value and insertion order, independently of core fixtures.
        self.assertEqual(hashlib.sha256(original.encode()).hexdigest(),
                         'b74142f84bc098c3b6e3c1a54df108be11a39ddc89b376dbf47c18be2fb5e361')
        for anchor in (date(2024, 2, 29), date(2026, 1, 1), date(2026, 12, 31)):
            self.assertEqual(generate(anchor), generate(anchor))


class DemoInstallationTests(DisposableMySQLTestCase):
    install = sweeps.FinancialSweepIntegrationTests.install
    command = sweeps.FinancialSweepIntegrationTests.command

    def value(self, sql):
        return self.scalar(f'USE `{self.database}`; '+sql)

    def build_gui(self):
        service_password = uuid.uuid4().hex
        self.addCleanup(lambda: self.admin_sql("DROP USER IF EXISTS 'shop_service'@'localhost'; DROP ROLE IF EXISTS 'shop_service_calls', 'role_manager', 'role_service_advisor', 'role_technician';"))
        result = subprocess.run([sys.executable, '-B', str(self.fixture/'scripts/setup_gui.py'),
            '--mysql', self.mysql, '--socket', self.socket, '--database', self.database,
            '--seed-date', '2026-12-09'], env=dict(self.build_env(), VSM_SERVICE_PASSWORD=service_password),
            text=True, capture_output=True, timeout=120)
        self.assertEqual(result.returncode, 0, result.stdout+result.stderr)
        self.assertIn('GUI SETUP SUCCESS', result.stdout)
        self.assertIn('PASS\t77', result.stdout)
        self.assertIn('CURRENT SCHEMA: VERIFIED (287 objects)', result.stdout)
        for secret in (service_password, self.developer_password, self.admin_password):
            self.assertNotIn(secret, result.stdout+result.stderr)
        return service_password

    def test_default_gui_build_and_reconciled_corrected_intraday_pipeline(self):
        service_password = self.build_gui()
        expected = {'Customer':40, 'Vehicle':41, 'Technician':7, 'Part':24, 'ServiceAppointment':240,
                    'Repair':138, 'Invoice':84, 'InvoiceLineItem':249, 'PartsUsage':189, 'AuditLog':132,
                    'RepairEstimate':36, 'EstimateLineItem':112}
        for table, count in expected.items():
            self.assertEqual(self.value(f'SELECT COUNT(*) FROM `{table}`;'), str(count), table)
        self.assertEqual(self.value('SELECT COUNT(*) FROM Repair WHERE Status="Completed" AND ActualLaborCost IS NOT NULL;'), '120')
        self.assertEqual(self.value('SELECT COUNT(*) FROM Part WHERE QuantityOnHand<MinimumInventoryLevel;'), '10')
        self.assertEqual(self.value('SELECT COUNT(*) FROM ServiceAppointment WHERE DATE(AppointmentDateTime)="2026-12-09" AND AppointmentID>=1000;'), '10')
        self.assertEqual(self.value('SELECT COUNT(*) FROM RepairHistory WHERE HistoryOrigin="Snapshot" AND HistoryValidFrom IS NULL;'), '138')
        self.assertEqual(self.value("SELECT COUNT(*) FROM TemporalEvent WHERE EntityType IN ('RepairEstimate','EstimateLineItem');"), '0')
        self.assertEqual(self.value('SELECT Status,COUNT(*) FROM RepairEstimate GROUP BY Status ORDER BY Status;'),
                         'Approved\t6\nDraft\t7\nExpired\t2\nFinalized\t10\nPending Approval\t7\nRejected\t4')
        self.assertEqual(self.value('SELECT COUNT(DISTINCT AppointmentID) FROM RepairEstimate;'), '36')
        for table, count in (('RepairEstimate', 36), ('EstimateLineItem', 112)):
            self.assertEqual(self.value(f'SELECT COUNT(*) FROM {table}History WHERE HistoryOrigin="Snapshot" '
                'AND HistoryVersion=1 AND HistoryIsCurrent=1 AND HistoryValidFrom IS NULL AND HistoryValidTo IS NULL '
                'AND HistoryUserID IS NULL AND HistorySessionAccount IS NULL AND HistoryContextID IS NULL '
                'AND HistoryStartEventID IS NULL AND HistoryEndEventID IS NULL;'), str(count))
        records = [json.loads(row) for row in self.value('SELECT JSON_ARRAY(EstimateID,LineNumber,Description,Quantity,UnitPrice,LineTotal) '
            'FROM EstimateLineItem WHERE EstimateID>=1000 ORDER BY EstimateID,LineNumber;').splitlines()]
        totals = {}
        for estimate, number, description, quantity, price, total in records:
            self.assertTrue(description.strip())
            self.assertLessEqual(len(description), 500)
            self.assertIsInstance(quantity, int)
            self.assertGreater(quantity, 0)
            self.assertGreater(Decimal(str(price)), 0)
            amount = Decimal(str(price))*quantity
            self.assertEqual(amount, Decimal(str(total)))
            totals[estimate] = totals.get(estimate, Decimal('0.00'))+amount
        headers = {int(key):Decimal(total) for key, total in (line.split('\t') for line in self.value(
            'SELECT EstimateID,TotalAmount FROM RepairEstimate WHERE EstimateID>=1000;').splitlines())}
        self.assertEqual(totals, headers)
        self.assertTrue(any(row[3] > 1 for row in records))
        self.assertTrue(any('0.75 hr at $95.00/hr' in row[2] for row in records))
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

    def test_generated_quotes_support_real_workflows_and_protect_decided_lines(self):
        password = self.build_gui()

        def service(sql, check=True):
            return self.account_sql('shop_service', password, f'USE `{self.database}`; '+sql, check=check)

        self.assertEqual(self.value("SELECT COUNT(*) FROM TemporalEvent WHERE EntityType IN ('RepairEstimate','EstimateLineItem');"), '0')
        duplicate = service("CALL sp_CreateRepairEstimate(1112,'2026-12-09',0,2);", check=False)
        self.assertNotEqual(duplicate.returncode, 0)
        self.assertIn('1062', duplicate.stderr)
        denied = service('CALL sp_DecideRepairEstimate(1006,\'Approved\',2);', check=False)
        self.assertNotEqual(denied.returncode, 0)
        self.assertIn('52004', denied.stderr)
        # Revise an opening Draft quote, then use the existing public workflow.
        service("CALL sp_UpdateEstimateLineItem(1000,1,'Oil change labor (Demo revised quote)',1,52.25,2);")
        total = self.value('SELECT SUM(LineTotal) FROM EstimateLineItem WHERE EstimateID=1000;')
        service(f"CALL sp_UpdateRepairEstimate(1000,'2026-12-09',{total},2); "
                'CALL sp_SubmitRepairEstimate(1000,2); '
                "CALL sp_DecideRepairEstimate(1000,'Approved',1); "
                'CALL sp_FinalizeRepairEstimate(1000,2); '
                "CALL sp_DecideRepairEstimate(1006,'Approved',1); "
                "CALL sp_DecideRepairEstimate(1007,'Rejected',1); "
                'CALL sp_ExpireRepairEstimate(1008,2); '
                'CALL sp_FinalizeRepairEstimate(1012,2);')
        for estimate, status in ((1000,'Finalized'), (1006,'Approved'), (1007,'Rejected'),
                                 (1008,'Expired'), (1012,'Finalized'), (1024,'Finalized')):
            self.assertEqual(self.value(f'SELECT Status FROM RepairEstimate WHERE EstimateID={estimate};'), status)
            before = self.value(f'SELECT JSON_ARRAY(Description,Quantity,UnitPrice,LineTotal) FROM EstimateLineItem '
                                f'WHERE EstimateID={estimate} AND LineNumber=1;')
            rejected = service(f"CALL sp_UpdateEstimateLineItem({estimate},1,'Forbidden repricing',1,1,2);", check=False)
            self.assertNotEqual(rejected.returncode, 0)
            self.assertIn('54003', rejected.stderr)
            self.assertEqual(self.value(f'SELECT JSON_ARRAY(Description,Quantity,UnitPrice,LineTotal) FROM EstimateLineItem '
                                f'WHERE EstimateID={estimate} AND LineNumber=1;'), before)
        self.assertEqual(self.value('SELECT Status,ApprovedByUserID,HistoryUserID,HistoryOrigin FROM RepairEstimateHistory '
            'WHERE EstimateID=1000 AND HistoryIsCurrent=1;'), 'Finalized\t1\t2\tUpdate')
        self.assertEqual(self.value('SELECT COUNT(*) FROM RepairEstimateHistory WHERE EstimateID>=1000 '
            'AND HistoryVersion=1 AND HistoryOrigin="Snapshot" AND HistoryValidFrom IS NULL AND HistoryUserID IS NULL;'), '32')
        self.assertEqual(self.value('SELECT COUNT(*) FROM OperationContext;'), '0')
        self.assertEqual(self.value('SELECT COUNT(*) FROM TemporalWriteContext;'), '0')
