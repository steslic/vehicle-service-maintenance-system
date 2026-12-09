"""Service geography and recorded direct labor expense, using private servers only."""

from copy import deepcopy
from decimal import Decimal
import json
import unittest

from actor_test_support import RegisteredActorMixin
from mysql_test_support import DisposableMySQLTestCase
from test_warehouse_model import fixture_snapshot
from test_warehouse_sweeps import reconcile
import test_warehouse_sweeps as sweep_tests
from warehouse_model import load_snapshot
from warehouse_sweeps import apply_sweep
import duckdb


class RegionalODSTests(RegisteredActorMixin, DisposableMySQLTestCase):
    install = sweep_tests.FinancialSweepIntegrationTests.install
    command = sweep_tests.FinancialSweepIntegrationTests.command

    def setUp(self):
        super().setUp()
        self.value("INSERT INTO Region VALUES (10,'NORTHEAST','Northeast service area'),(20,'WEST','Western service area');")
        self.report='vsm_dev_reporting_regional'
        self.grant_database(self.report)
        self.addCleanup(lambda:self.sql(f'DROP DATABASE IF EXISTS `{self.report}`;'))
        self.secret=self.fixture/'report.password'
        self.secret.touch(mode=0o600)
        self.secret.write_text(self.developer_password)
        self.path=self.fixture/'regional.duckdb'

    def test_region_correction_preserves_closed_workflow_and_captures_history(self):
        before=self.value('SELECT VehicleID,TechnicianID,Status,AppointmentDateTime FROM ServiceAppointment WHERE AppointmentID=1;')
        self.invoke('sp_SetAppointmentRegion',1,10,'Confirmed service location',user='mgr_mike')
        self.assertEqual(self.value('SELECT RegionID FROM ServiceAppointment WHERE AppointmentID=1;'),'10')
        self.assertEqual(self.value('SELECT VehicleID,TechnicianID,Status,AppointmentDateTime FROM ServiceAppointment WHERE AppointmentID=1;'),before)
        history=self.value('SELECT RegionID,HistoryUserID,HistoryReason FROM ServiceAppointmentHistory WHERE AppointmentID=1 AND HistoryIsCurrent=1;')
        self.assertEqual(history,'10\t1\tConfirmed service location')
        self.assertEqual(self.value("SELECT JSON_EXTRACT(NewValue,'$.RegionID'),JSON_UNQUOTE(JSON_EXTRACT(NewValue,'$.Reason')) FROM AuditLog WHERE AffectedEntity='ServiceAppointment' AND AffectedRecordID=1 ORDER BY AuditLogID DESC LIMIT 1;"),'10\tConfirmed service location')
        for invalid in (None,-1,999):
            self.invoke('sp_SetAppointmentRegion',1,invalid,'Invalid reference',user='mgr_mike',error='ERROR 51004')
        self.invoke('sp_SetAppointmentRegion',1,0,'Location evidence withdrawn',user='mgr_mike')
        self.assertEqual(self.value('SELECT RegionID FROM ServiceAppointment WHERE AppointmentID=1;'),'0')
        self.invoke('sp_SetAppointmentRegion',1,20,'',user='mgr_mike',error='ERROR 51004')
        self.invoke('sp_UpdateServiceAppointment',1,1,'2030-01-01 10:00:00','Still sealed',60,user='mgr_mike',error='ERROR 54003')

    def test_region_reference_integrity_and_immutable_definitions(self):
        for statement in ("INSERT INTO Region VALUES (30,'WEST','Duplicate');", "INSERT INTO Region VALUES (-1,'BAD','Bad');", "INSERT INTO Region VALUES (30,'bad code','Bad');", "INSERT INTO Region VALUES (30,'BLANK',' ');", "UPDATE Region SET RegionName='Changed' WHERE RegionID=10;", "DELETE FROM Region WHERE RegionID=0;"):
            self.assertNotEqual(self.sql(f'USE `{self.database}`; '+statement,check=False).returncode,0)
        # Even an owner-authorized procedure context cannot defeat the actual FK.
        invalid=self.sql(f"USE `{self.database}`; START TRANSACTION; INSERT INTO OperationContext (ConnectionID,SessionAccount,UserID,ProcedureName,ContextID,Reason) VALUES(CONNECTION_ID(),USER(),1,'sp_SetAppointmentRegion',UUID(),'FK defense'); UPDATE ServiceAppointment SET RegionID=999 WHERE AppointmentID=1;",check=False)
        self.assertIn('ERROR 1452',invalid.stderr)
        self.assertEqual(self.value('SELECT RegionID FROM ServiceAppointment WHERE AppointmentID=1;'),'0')
        self.assertEqual(self.value('SELECT COUNT(*) FROM OperationContext;'),'0')

    def test_labor_precision_missing_zero_snapshot_and_audit(self):
        original=self.value('SELECT LaborHours,CompletionDateTime,CompletedByTechnicianID,Status FROM Repair WHERE RepairID=1;')
        self.assertEqual(self.value('SELECT ActualLaborCost FROM Repair WHERE RepairID=1;'),'NULL')
        self.invoke('sp_RecordRepairLaborCost',1,'123.45','Approved timecard direct expense',user='mgr_mike')
        self.assertEqual(self.value('SELECT ActualLaborCost FROM Repair WHERE RepairID=1;'),'123.45')
        self.assertEqual(self.value('SELECT ActualLaborCost,HistoryReason,HistoryUserID FROM RepairHistory WHERE RepairID=1 AND HistoryIsCurrent=1;'),'123.45\tApproved timecard direct expense\t1')
        self.assertEqual(self.value("SELECT JSON_UNQUOTE(JSON_EXTRACT(NewValue,'$.Reason')) FROM AuditLog WHERE AffectedEntity='Repair' AND AffectedRecordID=1 ORDER BY AuditLogID DESC LIMIT 1;"),'Approved timecard direct expense')
        # No current technician/catalog value can reprice this recorded snapshot.
        self.invoke('sp_UpdateTechnician',1,'Ben Historical','555-0101','ben@example.invalid',1,user='mgr_mike')
        self.assertEqual(self.value('SELECT ActualLaborCost FROM Repair WHERE RepairID=1;'),'123.45')
        for invalid in ('-0.01','1.001','1.000000001','0.000000001','1e3','100000000.00'):
            self.invoke('sp_RecordRepairLaborCost',1,invalid,'Invalid amount',user='mgr_mike',error='ERROR 51004')
            self.assertEqual(self.value('SELECT ActualLaborCost FROM Repair WHERE RepairID=1;'),'123.45')
        self.invoke('sp_RecordRepairLaborCost',1,'0.00','Approved genuine zero',user='mgr_mike')
        self.assertEqual(self.value('SELECT ActualLaborCost FROM Repair WHERE RepairID=1;'),'0.00')
        self.invoke('sp_RecordRepairLaborCost',1,None,'Expense evidence withdrawn',user='mgr_mike')
        self.assertEqual(self.value('SELECT ActualLaborCost FROM Repair WHERE RepairID=1;'),'NULL')
        self.assertEqual(self.value('SELECT LaborHours,CompletionDateTime,CompletedByTechnicianID,Status FROM Repair WHERE RepairID=1;'),original)
        self.assertEqual(self.value('SELECT ActualLaborCost FROM RepairHistory WHERE RepairID=1 ORDER BY HistoryVersion;').splitlines(),['NULL','123.45','0.00','NULL'])
        self.invoke('sp_UpdateRepair',1,'2030-01-01 10:00:00','Diagnostic','Sealed',99,user='mgr_mike',error='ERROR 54003')

    def test_cost_security_native_and_delegated_actor_gates(self):
        for user in ('sa_amy','tech_ben'):
            self.invoke('sp_RecordRepairLaborCost',1,'1.00','Denied',user=user,error='ERROR 1370')
            self.invoke('sp_SetAppointmentRegion',1,10,'Denied',user=user,error='ERROR 1370')
            self.actor(user,'SELECT ActualLaborCost FROM Repair;',error='ERROR 114')
        self.actor('sa_amy','SELECT RepairID,LaborHours,Status FROM Repair LIMIT 1;')
        self.actor('tech_ben','SELECT RepairID,LaborHours FROM vw_MyRepairs LIMIT 1;')
        self.actor('mgr_mike','SELECT ActualLaborCost FROM Repair LIMIT 1;')
        # Broad EXECUTE alone cannot bypass employee role or service delegation.
        self.admin_sql(f"GRANT EXECUTE ON PROCEDURE `{self.database}`.sp_RecordRepairLaborCost TO 'sa_amy'@'localhost';")
        self.invoke('sp_RecordRepairLaborCost',1,'1.00','Wrong role',user='sa_amy',error='ERROR 52006')
        self.service()
        self.admin_sql(f"GRANT EXECUTE ON PROCEDURE `{self.database}`.sp_RecordRepairLaborCost TO 'svc_test'@'localhost';")
        self.invoke('sp_RecordRepairLaborCost',1,'1.00','Missing delegation',user='svc_test',person=1,error='ERROR 520')
        self.assertEqual(self.value('SELECT COUNT(*) FROM OperationContext;'),'0')

    def test_late_history_failure_rolls_back_cost_region_audit_and_context(self):
        for history,procedure,args,source,field in (
            ('RepairHistory','sp_RecordRepairLaborCost',(1,'12.37','Approved direct expense'),'Repair','ActualLaborCost'),
            ('ServiceAppointmentHistory','sp_SetAppointmentRegion',(1,10,'Confirmed service geography'),'ServiceAppointment','RegionID'),
        ):
            with self.subTest(procedure=procedure):
                before=self.application_snapshot()
                self.value(f"CREATE TRIGGER RejectFinancialHistory BEFORE INSERT ON {history} FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Injected history failure';")
                try:
                    self.invoke(procedure,*args,user='mgr_mike',error='ERROR 1644')
                finally:
                    self.value('DROP TRIGGER RejectFinancialHistory;')
                # A rejected-operation diagnostic is separate from committed business events.
                after=self.application_snapshot(exclude=('AuditLog',))
                self.assertEqual(after,{table:rows for table,rows in before.items() if table!='AuditLog'})
                self.assertEqual(self.value('SELECT COUNT(*) FROM OperationContext;'),'0')
                self.assertEqual(self.value('SELECT COUNT(*) FROM TemporalWriteContext;'),'0')

    def test_normal_completion_retains_recorded_cost_and_unknown_is_allowed(self):
        appointment=self.book()
        repair=self.open_repair(appointment)
        self.invoke('sp_RecordRepairLaborCost',repair,'42.37','Approved before completion',user='mgr_mike')
        self.invoke('sp_SetRepairStatus',repair,'In Progress',user='mgr_mike')
        self.actor('tech_ben',f'CALL sp_CompleteRepair({repair},1,NULL,NULL);')
        self.assertEqual(self.value(f'SELECT ActualLaborCost,LaborHours,Status FROM Repair WHERE RepairID={repair};'),'42.37\t0.50\tCompleted')
        other=int(self.invoke('sp_CreateRepair',appointment,self.value('SELECT UTC_TIMESTAMP();'),'Diagnostic','Unknown cost permitted',1))
        self.invoke('sp_SetRepairStatus',other,'In Progress',user='mgr_mike')
        self.invoke('sp_OverrideRepairCompletion',other,'Verified completion',user='mgr_mike')
        self.assertEqual(self.value(f'SELECT ActualLaborCost,Status FROM Repair WHERE RepairID={other};'),'NULL\tCompleted')

    def test_disposable_end_to_end_initial_incremental_and_safe_publication_retry(self):
        self.install()
        # Existing seed values are fictional. Only controlled test appointments
        # receive these two fictional service-region assignments and expenses.
        self.invoke('sp_SetAppointmentRegion',1,10,'Fictional Northeast service site',user='mgr_mike')
        self.invoke('sp_SetAppointmentRegion',2,20,'Fictional Western service site',user='mgr_mike')
        for line in self.value('SELECT RepairID FROM Repair WHERE Status=\'Completed\' AND AppointmentID IN (1,2);').splitlines():
            self.invoke('sp_RecordRepairLaborCost',int(line),'25.25','Fictional approved timecard',user='mgr_mike')
        # Full offline load followed by initial incremental baseline/publication.
        self.command('load_warehouse.py')
        first=self.command('sweep_warehouse.py')
        def output():
            query=f"SELECT CalendarYear,CalendarQuarter,RegionCode,InvoiceCount,FinalizedInvoiceValue,CapturedPartsCost,CapturedPartsSalesValue,CapturedPartsSpread,ActualLaborCost,MissingLaborCostCount,ActivityContribution FROM `{self.report}`.QuarterlyFinancials ORDER BY QuarterKey,RegionKey;"
            return self.scalar(query)
        initial=output()
        self.assertIn('NORTHEAST',initial);self.assertIn('WEST',initial)
        with duckdb.connect(str(self.path),read_only=True) as w:
            self.assertEqual(w.execute('SELECT SUM(InvoiceRevenue),SUM(CapturedPartsCost) FROM analytics.QuarterlyActivity').fetchone(),(Decimal('491.94'),Decimal('221.50')))
        self.invoke('sp_SetAppointmentRegion',1,20,'Fictional corrected service geography',user='mgr_mike')
        self.invoke('sp_RecordRepairLaborCost',1,'30.50','Fictional timecard correction',user='mgr_mike')
        # Reject writes after the DuckDB revision commits. Reporting retains its
        # prior rows/publication; the next unchanged sweep must retry publication.
        self.sql(f"USE `{self.report}`; CREATE TRIGGER RejectRegionalPublication BEFORE INSERT ON QuarterlyFinancials FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Injected test publication failure';")
        try:
            failed=self.command('sweep_warehouse.py',check=False)
            self.assertNotEqual(failed.returncode,0)
            self.assertEqual(output(),initial)
        finally:
            self.sql(f"USE `{self.report}`; DROP TRIGGER RejectRegionalPublication;")
        retried=self.command('sweep_warehouse.py')
        self.assertEqual(retried['sweep']['source_changed'],0)
        self.assertEqual(retried['sweep']['revision'],first['sweep']['revision']+1)
        updated=output();self.assertNotEqual(initial,updated)
        self.assertNotIn('NORTHEAST',updated)  # Complete replacement removes stale groups.
        repeated=self.command('sweep_warehouse.py')
        self.assertEqual(repeated['sweep']['warehouse_delta'],{})
        self.assertEqual(repeated['publication']['payload_hash'],retried['publication']['payload_hash'])
        self.assertEqual(output(),updated)
        # Retain reproducible demonstration output in the test log, never the ODS.
        print('\nREGIONAL DEMO COLUMNS: Year Quarter Region Invoices Revenue PartsCost PartsSales PartsSpread LaborCost MissingCosts ActivityContribution',flush=True)
        print('REGIONAL DEMO INITIAL:\n'+initial+'\nREGIONAL DEMO INCREMENTAL:\n'+updated,flush=True)


class RegionalWarehouseTests(unittest.TestCase):
    def setUp(self):
        self.w=duckdb.connect()
        self.addCleanup(self.w.close)
        self.s=fixture_snapshot()
        self.s['rows']['region'] += [(10,'NORTHEAST','Northeast service area'),(20,'WEST','Western service area')]

    def test_reconciled_mapping_cost_coverage_and_no_fact_fanout(self):
        self.s['rows']['appointment'][0]=(*self.s['rows']['appointment'][0][:4],10)
        self.s['rows']['repair'][0]=(*self.s['rows']['repair'][0][:8],'0.00')
        self.s['rows']['repair'][1]=(*self.s['rows']['repair'][1][:8],'12.37')
        load_snapshot(self.w,reconcile(self.s))
        self.assertEqual(self.w.execute('SELECT DISTINCT RegionKey FROM analytics.FactInvoice UNION SELECT RegionKey FROM analytics.FactRepair UNION SELECT RegionKey FROM analytics.FactPartsUsage').fetchall(),[(10,)])
        self.assertEqual(self.w.execute('SELECT QuarterKey,InvoiceRevenue,CapturedPartsCost,ActualLaborCost,ActivityContribution FROM analytics.QuarterlyActivity ORDER BY QuarterKey').fetchall(),[(20261,Decimal('0.30'),Decimal('0.00'),Decimal('0.00'),Decimal('0.30')),(20263,Decimal('0.00'),Decimal('0.35'),Decimal('12.37'),Decimal('-12.72'))])
        self.assertEqual(self.w.execute('SELECT ActualLaborCost FROM analytics.FactRepair WHERE RepairID=1').fetchone()[0],Decimal('0.00'))
        self.assertEqual(self.w.execute('SELECT SUM(InvoiceRevenue),SUM(CapturedPartsCost),SUM(ActualLaborCost) FROM analytics.QuarterlyActivity').fetchone(),(Decimal('0.30'),Decimal('0.35'),Decimal('12.37')))

    def test_missing_cost_suppresses_contribution_and_labor_only_groups_remain(self):
        self.s['rows']['usage']=[]
        load_snapshot(self.w,reconcile(self.s))
        self.assertEqual(self.w.execute('SELECT CompletedRepairCount,MissingLaborCostCount,ActualLaborCost,ActivityContribution FROM analytics.QuarterlyActivity WHERE QuarterKey=20263').fetchone(),(2,2,None,None))
        self.assertEqual(self.w.execute('SELECT RegionCode FROM analytics.DimRegion WHERE RegionKey=0').fetchone()[0],'UNKNOWN')

    def test_incremental_region_resolution_reassignment_cost_correction_and_noop(self):
        first=apply_sweep(self.w,self.s)
        for region in (10,20,0):
            self.s['rows']['appointment'][0]=(*self.s['rows']['appointment'][0][:4],region)
            self.s['rows']['repair'][0]=(*self.s['rows']['repair'][0][:8],'12.37')
            changed=apply_sweep(self.w,reconcile(self.s))
            self.assertEqual(changed['revision'],first['revision']+1)
            self.assertEqual(self.w.execute('SELECT DISTINCT RegionKey FROM analytics.QuarterlyActivity').fetchall(),[(region,)])
            self.assertEqual(self.w.execute('SELECT RegionKey,ActualLaborCost FROM analytics.FactRepair WHERE RepairID=1').fetchone(),(region,Decimal('12.37')))
            first=changed
        repeated=apply_sweep(self.w,self.s)
        self.assertEqual((repeated['revision'],repeated['source_changed'],repeated['warehouse_delta']),(first['revision'],0,{}))

    def test_bad_region_fails_atomically_and_preserves_revision(self):
        first=apply_sweep(self.w,self.s)
        bad=deepcopy(self.s);bad['rows']['appointment'][0]=(*bad['rows']['appointment'][0][:4],999)
        with self.assertRaisesRegex(ValueError,'undefined service region'):
            apply_sweep(self.w,bad)
        self.assertEqual(apply_sweep(self.w,self.s)['revision'],first['revision'])
        self.w.execute('UPDATE analytics.FactRepair SET RegionKey=20 WHERE RepairID=1')
        from warehouse_model import validate_relationships
        with self.assertRaisesRegex(ValueError,'region differs'):
            validate_relationships(self.w)
