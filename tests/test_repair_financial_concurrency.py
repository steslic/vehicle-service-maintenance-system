"""Appointment/repair/stock and financial parent/line concurrency regressions."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import os
import re
import select
import threading

from actor_test_support import RegisteredActorMixin
from current_build_support import CurrentBuildTestCase
from database import Session
import test_error_handling as errors


class RepairFinancialConcurrencyTests(RegisteredActorMixin, CurrentBuildTestCase):
    def appointment(self, day=400, vehicle=5, technician=1, status='In Progress'):
        record = int(self.actor('sa_amy', f"CALL sp_CreateServiceAppointment(1,{vehicle},{technician},NULL,"
            f"TIMESTAMP(UTC_DATE()+INTERVAL {day} DAY,'08:00:00'),'Concurrency regression',60);"))
        for target in {'Scheduled': [], 'In Progress': ['Checked In','In Progress'],
                       'Completed': ['Checked In','In Progress','Completed']}[status]:
            self.invoke('sp_SetServiceAppointmentStatus', record, target, None)
        return record

    def repair(self, day=400, vehicle=5, technician=1):
        parent = self.appointment(day, vehicle, technician)
        record = int(self.invoke('sp_CreateRepair', parent, self.value('SELECT UTC_TIMESTAMP();'),
                                 'Diagnostic', 'Concurrency repair', 1))
        self.invoke('sp_SetRepairStatus', record, 'In Progress', user='mgr_mike')
        return parent, record

    def invoice(self, day=400):
        parent = self.appointment(day, status='Completed')
        record = int(self.invoke('sp_CreateInvoice', parent, self.value('SELECT UTC_DATE();'), 10))
        line = int(self.invoke('sp_CreateInvoiceLineItem', record, 'Labor', 1, 10).split('\t')[-1])
        return record, line

    def complete_sql(self, record, technician=1, parts='NULL'):
        return f'CALL sp_CompleteRepair({record},{technician},NULL,{parts});'

    def assert_clean(self):
        self.assertEqual(self.value('SELECT COUNT(*) FROM OperationContext;'), '0')
        self.assertEqual(self.value('SELECT COUNT(*) FROM TemporalWriteContext;'), '0')

    def race(self, calls):
        barrier = threading.Barrier(len(calls))
        def execute(statement):
            barrier.wait(timeout=10)
            return self.account_sql('mgr_mike', 'Manager#2026', f'USE `{self.database}`; '+statement, check=False)
        with ThreadPoolExecutor(max_workers=len(calls)) as pool:
            return list(pool.map(execute, calls))

    def install_pause(self, name, marker, probe=''):
        # Synchronization changes only a disposable test procedure, never source SQL.
        self.value('CREATE TABLE IF NOT EXISTS test_ConcurrencyGate(ID INT PRIMARY KEY); '
                   'INSERT IGNORE INTO test_ConcurrencyGate VALUES(1);')
        source = (self.fixture/'sql/04_procedures.sql').read_text()
        procedure = re.search(r'CREATE PROCEDURE '+name+r'\([\s\S]*?\nEND //', source)[0]
        self.assertEqual(procedure.count(marker), 1)
        procedure = procedure.replace(marker, "    IF @test_concurrency_pause=1 THEN\n"+probe+
            "        SELECT 'concurrency_paused';\n"
            '        SELECT ID INTO @test_gate FROM test_ConcurrencyGate WHERE ID=1 FOR UPDATE;\n'
            '    END IF;\n'+marker)
        self.sql(f'USE `{self.database}`;\nDELIMITER //\nDROP PROCEDURE {name} //\n'+procedure+'\nDELIMITER ;\n')
        self.admin_sql(f"GRANT EXECUTE ON PROCEDURE `{self.database}`.{name} TO 'mgr_mike'@'localhost';")

    @contextmanager
    def paused(self, statement):
        blocker = self.schema_session()
        blocker.run('START TRANSACTION; SELECT ID FROM test_ConcurrencyGate WHERE ID=1 FOR UPDATE;')
        caller = errors.ErrorHandlingTests.process(self, 'mgr_mike', 'Manager#2026')
        try:
            caller.stdin.write('SET @test_concurrency_pause=1; '+statement+'\n')
            caller.stdin.flush()
            self.assertTrue(select.select([caller.stdout], [], [], 10)[0], 'Concurrency pause was not reached')
            self.assertEqual(caller.stdout.readline().strip(), 'concurrency_paused')
            yield blocker, caller
        finally:
            blocker.run('ROLLBACK;')
            errors.ErrorHandlingTests.finish(self, caller)

    def finish(self, blocker, caller, error=None):
        blocker.run('ROLLBACK;')
        caller.stdin.close()
        caller.stdin = None
        out, diagnostic = caller.communicate(timeout=15)
        if error:
            self.assertNotEqual(caller.returncode, 0, out)
            self.assertIn(f'ERROR {error} (45000)', diagnostic)
        else:
            self.assertEqual(caller.returncode, 0, diagnostic)

    def test_completion_locks_the_appointment_before_the_repair(self):
        parent, record = self.repair()
        self.install_pause('sp_CompleteRepair', '    SELECT Status, TechnicianID INTO v_AppointmentStatus, v_AssignedTechnicianID')
        with self.paused(self.complete_sql(record)) as (blocker, caller):
            blocker.run('SET innodb_lock_wait_timeout=1; '
                        f'SELECT AppointmentID FROM ServiceAppointment WHERE AppointmentID={parent} FOR UPDATE;')
            self.assertEqual(blocker.run(f'SELECT RepairID FROM Repair WHERE RepairID={record} FOR UPDATE;'), str(record))
            self.finish(blocker, caller)
        self.assertEqual(self.value(f'SELECT Status FROM Repair WHERE RepairID={record};'), 'Completed')
        self.assert_clean()

    def test_invoice_update_and_delete_lock_the_parent_before_the_line(self):
        for operation in ('sp_UpdateInvoiceLineItem', 'sp_DeleteInvoiceLineItem'):
            invoice, line = self.invoice(400 if operation.startswith('sp_Update') else 401)
            self.install_pause(operation, '    SELECT InvoiceID, Status INTO v_InvoiceID, v_ParentStatus FROM Invoice')
            args = ",'Changed',2,10,NULL" if operation.startswith('sp_Update') else ',NULL'
            with self.paused(f'CALL {operation}({line}{args});') as (blocker, caller):
                blocker.run('SET innodb_lock_wait_timeout=1; '
                            f'SELECT InvoiceID FROM Invoice WHERE InvoiceID={invoice} FOR UPDATE;')
                self.assertEqual(blocker.run(f'SELECT InvoiceLineItemID FROM InvoiceLineItem WHERE InvoiceLineItemID={line} FOR UPDATE;'), str(line))
                self.finish(blocker, caller)
            self.assert_clean()

    def test_closure_sees_a_completed_repair_after_an_older_snapshot(self):
        parent, record = self.repair()
        self.install_pause('sp_SetServiceAppointmentStatus', '    SELECT AppointmentID, Status INTO v_RecordID, v_CurrentStatus',
                           '        SELECT COUNT(*) INTO @test_repairs FROM Repair;\n')
        with self.paused(f"CALL sp_SetServiceAppointmentStatus({parent},'Completed',NULL,NULL);") as (blocker, caller):
            self.actor('mgr_mike', self.complete_sql(record))
            self.finish(blocker, caller)
        self.assertEqual(self.value(f'SELECT Status FROM ServiceAppointment WHERE AppointmentID={parent};'), 'Completed')
        self.assert_clean()

    def test_closure_rejects_a_new_repair_even_with_an_older_snapshot(self):
        parent = self.appointment()
        self.install_pause('sp_SetServiceAppointmentStatus', '    SELECT AppointmentID, Status INTO v_RecordID, v_CurrentStatus',
                           '        SELECT COUNT(*) INTO @test_repairs FROM Repair;\n')
        with self.paused(f"CALL sp_SetServiceAppointmentStatus({parent},'Completed',NULL,NULL);") as (blocker, caller):
            self.invoke('sp_CreateRepair', parent, self.value('SELECT UTC_TIMESTAMP();'), 'Diagnostic', 'New work', 1)
            before = self.application_snapshot()
            self.finish(blocker, caller, error=54005)
            self.assert_only_rejection_added(before)
        self.assert_clean()

    def test_repair_creation_uses_current_parent_state_after_cancellation(self):
        parent = self.appointment(status='Scheduled')
        self.install_pause('sp_CreateRepair', '    SELECT AppointmentID INTO v_LockID FROM ServiceAppointment',
                           '        SELECT COUNT(*) INTO @test_parents FROM ServiceAppointment;\n')
        with self.paused(f"CALL sp_CreateRepair({parent},UTC_TIMESTAMP(),'Diagnostic','Too late',1,NULL);") as (blocker, caller):
            self.invoke('sp_SetServiceAppointmentStatus', parent, 'Cancelled', 'Cancelled while waiting')
            before = self.application_snapshot()
            self.finish(blocker, caller, error=54005)
            self.assert_only_rejection_added(before)
        self.assert_clean()

    def test_completion_rechecks_reassignment_and_a_fresh_manager_retry_succeeds(self):
        parent, record = self.repair()
        self.install_pause('sp_CompleteRepair', '    SELECT VehicleID, TechnicianID INTO v_VehicleID, v_ObservedTechnicianID')
        with self.paused(self.complete_sql(record)) as (blocker, caller):
            when = self.value(f'SELECT AppointmentDateTime FROM ServiceAppointment WHERE AppointmentID={parent};')
            self.invoke('sp_UpdateServiceAppointment', parent, 2, when, 'Reassigned', 60)
            # Establishing the old snapshot precedes the technician probe.
            # The supplied technician must still be rejected against the current parent.
            before = self.application_snapshot()
            self.finish(blocker, caller, error=54005)
            self.assert_only_rejection_added(before)
        self.actor('mgr_mike', self.complete_sql(record, technician=2))
        self.assertEqual(self.value(f'SELECT CompletedByTechnicianID FROM Repair WHERE RepairID={record};'), '2')
        self.assert_clean()

    def test_completions_with_opposite_part_orders_lock_stock_consistently(self):
        _, first = self.repair()
        _, second = self.repair(401, vehicle=1, technician=2)
        before = self.value('SELECT QuantityOnHand FROM Part WHERE PartID IN (1,2) ORDER BY PartID;').splitlines()
        results = self.race([self.complete_sql(first, parts="'[{\"partId\":2,\"qty\":1},{\"partId\":1,\"qty\":1},{\"partId\":1,\"qty\":1}]'"),
                             self.complete_sql(second, technician=2, parts="'[{\"partId\":1,\"qty\":1},{\"partId\":2,\"qty\":1}]'")])
        self.assertTrue(all(r.returncode == 0 for r in results), [r.stdout+r.stderr for r in results])
        after = self.value('SELECT QuantityOnHand FROM Part WHERE PartID IN (1,2) ORDER BY PartID;').splitlines()
        self.assertEqual(list(map(int, after)), [int(before[0])-3, int(before[1])-2])
        self.assertEqual(self.value(f'SELECT COUNT(*) FROM PartsUsage WHERE RepairID IN ({first},{second});'), '4')
        self.assert_clean()

    def test_two_completions_cannot_spend_the_last_unit_twice(self):
        _, first = self.repair()
        _, second = self.repair(401, vehicle=1, technician=2)
        self.invoke('sp_AdjustPartInventory', 1, 1, 'Last-unit race', user='mgr_mike')
        parts = "'[{\"partId\":1,\"qty\":1}]'"
        results = self.race([self.complete_sql(first, parts=parts), self.complete_sql(second, technician=2, parts=parts)])
        self.assertEqual(sum(r.returncode == 0 for r in results), 1, [r.stdout+r.stderr for r in results])
        self.assertIn('ERROR 54004 (45000)', next(r for r in results if r.returncode).stderr)
        self.assertEqual(self.value('SELECT QuantityOnHand FROM Part WHERE PartID=1;'), '0')
        self.assertEqual(self.value(f'SELECT COUNT(*),SUM(QuantityUsed) FROM PartsUsage WHERE RepairID IN ({first},{second});'), '1\t1')
        self.assert_clean()

    def test_stock_and_captured_prices_come_from_current_locked_rows(self):
        _, record = self.repair()
        self.install_pause('sp_CompleteRepair', '        -- Explicit PK-ordered locking')
        with self.paused(self.complete_sql(record, parts="'[{\"partId\":1,\"qty\":1}]'")) as (blocker, caller):
            self.invoke('sp_UpdatePart', 1, 'OF-100', 'Price changed while waiting', 7, 19, 3, 1, user='mgr_mike')
            self.invoke('sp_AdjustPartInventory', 1, 4, 'Current stock', user='mgr_mike')
            self.finish(blocker, caller)
        self.assertEqual(self.value(f'SELECT UnitSellingPriceAtTimeOfUse,UnitCostAtTimeOfUse FROM PartsUsage WHERE RepairID={record};'), '19.00\t7.00')
        self.assertEqual(self.value('SELECT QuantityOnHand FROM Part WHERE PartID=1;'), '3')
        self.assert_clean()

    def test_invoice_line_disappearing_after_parent_probe_does_not_report_success(self):
        invoice, line = self.invoice()
        self.install_pause('sp_UpdateInvoiceLineItem', '    SELECT InvoiceID, Status INTO v_InvoiceID, v_ParentStatus FROM Invoice')
        with self.paused(f"CALL sp_UpdateInvoiceLineItem({line},'Stale',2,10,NULL);") as (blocker, caller):
            self.invoke('sp_DeleteInvoiceLineItem', line)
            before = self.application_snapshot()
            self.finish(blocker, caller, error=53007)
            self.assert_only_rejection_added(before)
        self.assert_clean()

    def test_invoice_finalization_and_line_update_or_delete_cannot_deadlock_each_other(self):
        for offset, operation in enumerate(('update', 'delete')):
            invoice, line = self.invoice(400+offset)
            other = f"CALL sp_UpdateInvoiceLineItem({line},'Changed',2,10,NULL);" if operation == 'update' else f'CALL sp_DeleteInvoiceLineItem({line},NULL);'
            results = self.race([f'CALL sp_FinalizeInvoice({invoice},NULL);', other])
            self.assertEqual(sum(r.returncode == 0 for r in results), 1, [r.stdout+r.stderr for r in results])
            self.assertRegex(next(r for r in results if r.returncode).stderr, r'ERROR (54003|54007) \(45000\)')
            self.assertEqual(self.value(f"SELECT IF(Status='Finalized',TotalAmount=(SELECT COALESCE(SUM(LineTotal),0) "
                f"FROM InvoiceLineItem WHERE InvoiceID={invoice}),Status='Draft') FROM Invoice WHERE InvoiceID={invoice};"), '1')
            self.assert_clean()

    def test_approval_and_finalization_use_current_line_totals_after_an_old_snapshot(self):
        for offset, entity in enumerate(('Invoice', 'RepairEstimate')):
            if entity == 'Invoice':
                record, line = self.invoice(400+offset)
                name, key, table = 'sp_FinalizeInvoice', 'InvoiceID', 'InvoiceLineItem'
                call = f'CALL {name}({record},NULL);'
                mutation = f"CALL sp_UpdateInvoiceLineItem({line},'New total',2,10,NULL);"
            else:
                parent = self.appointment(400+offset, status='Scheduled')
                record = int(self.invoke('sp_CreateRepairEstimate', parent, self.value('SELECT UTC_DATE();'), 10))
                self.invoke('sp_CreateEstimateLineItem', record, 1, 'Labor', 1, 10)
                self.invoke('sp_SubmitRepairEstimate', record)
                name, key, table = 'sp_DecideRepairEstimate', 'EstimateID', 'EstimateLineItem'
                call = f"CALL {name}({record},'Approved',NULL);"
                mutation = f"CALL sp_UpdateEstimateLineItem({record},1,'New total',2,10,NULL);"
            self.install_pause(name, f'    SELECT {key}, Status INTO v_RecordID, v_CurrentStatus',
                               f'        SELECT COUNT(*) INTO @test_lines FROM {table};\n')
            with self.paused(call) as (blocker, caller):
                self.actor('sa_amy', mutation)
                before = self.application_snapshot()
                self.finish(blocker, caller, error=54007)
                self.assert_only_rejection_added(before)
            self.assert_clean()

    def test_raw_invoice_line_writes_cannot_hide_finalization_in_an_old_snapshot(self):
        class Log:
            def write(self, message):
                pass
        command = [self.mysql,'--no-defaults','--protocol=SOCKET',f'--socket={self.socket}',
                   '--user=mgr_mike',f'--database={self.database}','--batch','--raw',
                   '--skip-column-names','--skip-force','--skip-reconnect','--unbuffered']
        for offset, operation in enumerate(('insert','update','delete')):
            invoice, line = self.invoice(400+offset)
            statement = {'insert': f"INSERT INTO InvoiceLineItem(InvoiceID,Description,Quantity,UnitPrice,LineTotal) VALUES({invoice},'Raw',1,0,0);",
                         'update': f"UPDATE InvoiceLineItem SET Description='Changed' WHERE InvoiceLineItemID={line};",
                         'delete': f'DELETE FROM InvoiceLineItem WHERE InvoiceLineItemID={line};'}[operation]
            with self.temporary_grants('mgr_mike','InvoiceLineItem','INSERT','UPDATE','DELETE'), Session(
                command, dict(os.environ, MYSQL_PWD='Manager#2026'), Log()
            ) as stale:
                self.assertEqual(stale.run('START TRANSACTION WITH CONSISTENT SNAPSHOT; '
                    f'SELECT Status FROM Invoice WHERE InvoiceID={invoice};'), 'Draft')
                self.invoke('sp_FinalizeInvoice', invoice)
                before = self.application_snapshot()
                with self.assertRaisesRegex(RuntimeError, r'ERROR 54003 \(45000\)'):
                    stale.run(statement)
                self.assertEqual(self.application_snapshot(), before)
        self.assert_clean()

    def test_concurrent_document_creation_retains_native_unique_errors(self):
        for offset, entity in enumerate(('RepairEstimate','Invoice')):
            parent = self.appointment(400+offset, status='Completed' if entity == 'Invoice' else 'Scheduled')
            statement = f'CALL sp_Create{entity}({parent},UTC_DATE(),0,NULL);'
            results = self.race([statement, statement])
            self.assertEqual(sum(r.returncode == 0 for r in results), 1, [r.stdout+r.stderr for r in results])
            self.assertIn('ERROR 1062 (23000)', next(r for r in results if r.returncode).stderr)
            self.assertEqual(self.value(f'SELECT COUNT(*) FROM {entity} WHERE AppointmentID={parent};'), '1')
            self.assert_clean()

    def test_invoice_creation_rechecks_completion_after_waiting(self):
        parent = self.appointment()
        self.invoke('sp_CreateInvoice', parent, self.value('SELECT UTC_DATE();'), 0, error='VSM_RELATED_STATE_CONFLICT')
        self.install_pause('sp_CreateInvoice', '    SELECT AppointmentID INTO v_LockID FROM ServiceAppointment',
                           '        SELECT COUNT(*) INTO @test_parents FROM ServiceAppointment;\n')
        with self.paused(f'CALL sp_CreateInvoice({parent},UTC_DATE(),0,NULL);') as (blocker, caller):
            self.invoke('sp_SetServiceAppointmentStatus', parent, 'Completed', None)
            self.finish(blocker, caller)
        self.assert_clean()

    def test_fault_grants_cannot_create_uncoordinated_repairs_or_parts_usage(self):
        parent, record = self.repair()
        before = self.application_snapshot()
        with self.temporary_grants('mgr_mike','Repair','INSERT'):
            self.actor('mgr_mike', f"INSERT INTO Repair(AppointmentID,RepairDateTime,RepairType,RepairDescription,Status) "
                       f"VALUES({parent},UTC_TIMESTAMP(),'Diagnostic','Raw','Open');", 'VSM_OPERATION_DENIED')
        with self.temporary_grants('mgr_mike','PartsUsage','INSERT'):
            self.actor('mgr_mike', f'INSERT INTO PartsUsage(RepairID,PartID,RecordedByUserID,QuantityUsed,'
                f'UnitSellingPriceAtTimeOfUse,UnitCostAtTimeOfUse) VALUES({record},1,1,1,1,1);', 'VSM_OPERATION_DENIED')
        self.assertEqual(self.application_snapshot(), before)
