"""Scheduling resource locks, current overlap reads, and protected SQL paths."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import re
import select
import threading

from actor_test_support import RegisteredActorMixin
from current_build_support import CurrentBuildTestCase
import test_error_handling as errors


class SchedulingConcurrencyTests(RegisteredActorMixin, CurrentBuildTestCase):
    def when(self, day, clock='08:00:00'):
        return self.value(f"SELECT TIMESTAMP(UTC_DATE()+INTERVAL {day} DAY,'{clock}');")

    def booking_sql(self, day, vehicle=5, technician=1, clock='08:00:00'):
        return (f"CALL sp_CreateServiceAppointment(1,{vehicle},{technician},NULL,"
                f"'{self.when(day, clock)}','Scheduling regression',60);")

    def book_at(self, day=300, vehicle=5, technician=1, clock='08:00:00'):
        return int(self.actor('sa_amy', self.booking_sql(day, vehicle, technician, clock)))

    def update_sql(self, record, day, technician=1, clock='08:00:00'):
        return (f"CALL sp_UpdateServiceAppointment({record},{technician},'{self.when(day, clock)}',"
                "'Scheduling regression',60,NULL);")

    def assert_clean_schedule(self):
        self.assertEqual(self.value("SELECT COUNT(*) FROM ServiceAppointment a JOIN ServiceAppointment b "
            "ON a.AppointmentID<b.AppointmentID AND (a.VehicleID=b.VehicleID OR a.TechnicianID=b.TechnicianID) "
            "AND a.Status IN ('Scheduled','Checked In','In Progress') "
            "AND b.Status IN ('Scheduled','Checked In','In Progress') "
            "AND a.AppointmentDateTime<DATE_ADD(b.AppointmentDateTime,INTERVAL b.EstimatedDuration MINUTE) "
            "AND b.AppointmentDateTime<DATE_ADD(a.AppointmentDateTime,INTERVAL a.EstimatedDuration MINUTE);"), '0')
        self.assertEqual(self.value('SELECT COUNT(*) FROM OperationContext;'), '0')
        self.assertEqual(self.value('SELECT COUNT(*) FROM TemporalWriteContext;'), '0')

    def race(self, statements):
        barrier = threading.Barrier(len(statements))
        def execute(statement):
            barrier.wait(timeout=10)
            return self.account_sql('sa_amy', 'Advisor#2026',
                                    f'USE `{self.database}`; '+statement, check=False)
        with ThreadPoolExecutor(max_workers=len(statements)) as pool:
            return list(pool.map(execute, statements))

    def install_pause_points(self):
        # Add synchronization only to the disposable database's procedure.
        # No production sleeps, session switches, or test hooks are installed.
        self.value('CREATE TABLE test_SchedulingGate(ID INT PRIMARY KEY); '
                   'INSERT INTO test_SchedulingGate VALUES(1);')
        source = (self.fixture/'sql/04_procedures.sql').read_text()
        procedure = re.search(r'CREATE PROCEDURE sp_UpdateServiceAppointment\([\s\S]*?\nEND //', source)[0]
        markers = {
            'probe': '    SELECT VehicleID INTO v_LockID FROM Vehicle WHERE VehicleID = v_VehicleID FOR UPDATE;',
            'vehicle': '    SELECT TechnicianID INTO v_LockID FROM Technician WHERE TechnicianID = v_FirstTechnicianID FOR UPDATE;',
        }
        for stage, marker in markers.items():
            self.assertEqual(procedure.count(marker), 1)
            procedure = procedure.replace(marker, f"    IF @test_schedule_pause='{stage}' THEN\n"
                "        SELECT 'schedule_paused';\n"
                "        SELECT ID INTO @test_gate_id FROM test_SchedulingGate WHERE ID=1 FOR UPDATE;\n"
                '    END IF;\n'+marker)
        self.sql(f'USE `{self.database}`;\nDELIMITER //\nDROP PROCEDURE sp_UpdateServiceAppointment //\n'
                 +procedure+'\nDELIMITER ;\n')
        self.admin_sql(f"GRANT EXECUTE ON PROCEDURE `{self.database}`.sp_UpdateServiceAppointment TO 'role_service_advisor';")

    @contextmanager
    def paused_update(self, statement, stage='probe'):
        blocker = self.schema_session()
        blocker.run('START TRANSACTION; SELECT ID FROM test_SchedulingGate WHERE ID=1 FOR UPDATE;')
        caller = errors.ErrorHandlingTests.process(self, 'sa_amy', 'Advisor#2026')
        try:
            caller.stdin.write(f"SET @test_schedule_pause='{stage}'; "+statement+'\n')
            caller.stdin.flush()
            self.assertTrue(select.select([caller.stdout], [], [], 10)[0], 'Scheduling pause was not reached')
            self.assertEqual(caller.stdout.readline().strip(), 'schedule_paused')
            yield blocker, caller
        finally:
            blocker.run('ROLLBACK;')
            errors.ErrorHandlingTests.finish(self, caller)

    def finish_call(self, blocker, caller, error=None):
        blocker.run('ROLLBACK;')
        caller.stdin.close()
        caller.stdin = None
        out, diagnostic = caller.communicate(timeout=15)
        if error:
            self.assertNotEqual(caller.returncode, 0, out)
            self.assertIn(f'ERROR {error} (45000)', diagnostic)
        else:
            self.assertEqual(caller.returncode, 0, diagnostic)

    def test_booking_and_rescheduling_cannot_claim_the_same_vehicle_or_technician_slot(self):
        for day, vehicle, technician in [(301, 5, 2), (304, 1, 1)]:
            record = self.book_at(day-1)
            results = self.race([self.update_sql(record, day), self.booking_sql(day, vehicle, technician)])
            self.assertEqual(sum(r.returncode == 0 for r in results), 1, [r.stdout+r.stderr for r in results])
            loser = next(r for r in results if r.returncode)
            self.assertIn('ERROR 54001 (45000)', loser.stderr)
            self.assert_clean_schedule()

    def test_competing_reschedules_cannot_take_one_destination(self):
        first = self.book_at(300)
        second = self.book_at(302, vehicle=1, technician=2)
        results = self.race([self.update_sql(first, 301), self.update_sql(second, 301)])
        self.assertEqual(sum(r.returncode == 0 for r in results), 1, [r.stdout+r.stderr for r in results])
        self.assertIn('ERROR 54001 (45000)', next(r for r in results if r.returncode).stderr)
        self.assert_clean_schedule()

    def test_opposite_technician_moves_at_distinct_times_both_succeed(self):
        first = self.book_at(300)
        second = self.book_at(300, vehicle=1, technician=2, clock='10:00:00')
        results = self.race([self.update_sql(first, 300, technician=2),
                             self.update_sql(second, 300, clock='10:00:00')])
        self.assertTrue(all(r.returncode == 0 for r in results), [r.stdout+r.stderr for r in results])
        self.assertEqual(self.value(f'SELECT TechnicianID FROM ServiceAppointment WHERE AppointmentID={first};'), '2')
        self.assertEqual(self.value(f'SELECT TechnicianID FROM ServiceAppointment WHERE AppointmentID={second};'), '1')
        self.assert_clean_schedule()

    def test_duration_extensions_and_adjacent_reschedules_preserve_existing_rules(self):
        record = self.book_at()
        self.book_at(clock='09:00:00')
        before = self.application_snapshot()
        self.invoke('sp_UpdateServiceAppointment', record, 1, self.when(300),
                    'Scheduling regression', 61, error='VSM_SCHEDULE_CONFLICT')
        self.assert_only_rejection_added(before)
        self.actor('sa_amy', self.update_sql(record, 300, clock='10:00:00'))
        self.invoke('sp_UpdateServiceAppointment', record, 1, self.when(300, '10:00:00'),
                    'Scheduling regression', 1441, error='VSM_INVALID_APPOINTMENT')
        self.invoke('sp_UpdateServiceAppointment', record, 3, self.when(300, '10:00:00'),
                    'Scheduling regression', 60, error='VSM_RELATED_STATE_CONFLICT')
        self.assertEqual(self.value(f'SELECT EstimatedDuration,TechnicianID FROM ServiceAppointment WHERE AppointmentID={record};'), '60\t1')
        self.assert_clean_schedule()

    def test_waiting_reschedule_sees_a_new_booking_despite_its_old_snapshot(self):
        record = self.book_at()
        self.install_pause_points()
        with self.paused_update(self.update_sql(record, 301)) as (blocker, caller):
            self.book_at(301, vehicle=1)
            before = self.application_snapshot()
            self.finish_call(blocker, caller, error=54001)
            self.assert_only_rejection_added(before)
        self.assert_clean_schedule()

    def test_waiting_reschedule_sees_slots_freed_by_a_move_or_cancellation(self):
        self.install_pause_points()
        for day, release in [(301, 'move'), (305, 'cancel')]:
            record = self.book_at(day-1)
            occupant = self.book_at(day, vehicle=1)
            with self.paused_update(self.update_sql(record, day)) as (blocker, caller):
                if release == 'move':
                    self.actor('sa_amy', self.update_sql(occupant, day+1))
                else:
                    self.invoke('sp_SetServiceAppointmentStatus', occupant, 'Cancelled', 'Slot released')
                self.finish_call(blocker, caller)
            self.assertEqual(self.value(f'SELECT AppointmentDateTime FROM ServiceAppointment WHERE AppointmentID={record};'),
                             self.when(day))
            self.assert_clean_schedule()

    def test_stale_assignment_probe_is_rejected_and_a_fresh_retry_succeeds(self):
        record = self.book_at()
        self.install_pause_points()
        with self.paused_update(self.update_sql(record, 301)) as (blocker, caller):
            self.actor('sa_amy', self.update_sql(record, 300, technician=2))
            before = self.application_snapshot()
            self.finish_call(blocker, caller, error=54001)
            self.assert_only_rejection_added(before)
        self.actor('sa_amy', self.update_sql(record, 301))
        self.assert_clean_schedule()

    def test_appointment_is_not_locked_while_technician_resources_are_pending(self):
        record = self.book_at()
        self.install_pause_points()
        with self.paused_update(self.update_sql(record, 301, technician=2), stage='vehicle') as (blocker, caller):
            # The caller owns the vehicle but has not acquired technicians.
            # A prior appointment lock would time out this real competing read.
            self.assertEqual(blocker.run('SET innodb_lock_wait_timeout=1; '
                f'SELECT AppointmentID FROM ServiceAppointment WHERE AppointmentID={record} FOR UPDATE;'), str(record))
            self.finish_call(blocker, caller)
        self.assert_clean_schedule()

    def test_resource_lock_timeout_preserves_native_diagnostics_and_rolls_back(self):
        record = self.book_at()
        before = self.application_snapshot()
        with self.schema_session() as blocker:
            blocker.run('START TRANSACTION; SELECT TechnicianID FROM Technician WHERE TechnicianID=2 FOR UPDATE;')
            self.actor('sa_amy', 'SET innodb_lock_wait_timeout=1; '+self.update_sql(record, 301, technician=2), 'ERROR 1205')
            blocker.run('ROLLBACK;')
        self.assert_only_rejection_added(before)
        self.assertEqual(self.value("SELECT ErrorNumber,ErrorSQLSTATE,TransactionOutcome FROM AuditLog "
                                    "WHERE Action='Rejected' ORDER BY AuditLogID DESC LIMIT 1;"), '1205\tHY000\trolled_back')
        self.assertEqual(self.value("SELECT AffectedRecordID,UserID,SessionAccount FROM AuditLog "
                                    "WHERE Action='Rejected' ORDER BY AuditLogID DESC LIMIT 1;"),
                         f'{record}\t2\tsa_amy@localhost')
        self.actor('sa_amy', self.update_sql(record, 301, technician=2))
        self.assert_clean_schedule()

    def test_fault_grants_and_session_variables_cannot_bypass_controlled_scheduling(self):
        record = self.book_at()
        before = self.application_snapshot()
        with self.temporary_grants('sa_amy', 'ServiceAppointment', 'INSERT', 'UPDATE'):
            for assignment in ['AppointmentDateTime=AppointmentDateTime+INTERVAL 1 DAY',
                               'EstimatedDuration=120', 'TechnicianID=2']:
                self.actor('sa_amy', 'SET @app_user_id=2,@context_id=UUID(); '
                    f'UPDATE ServiceAppointment SET {assignment} WHERE AppointmentID={record};', 'VSM_OPERATION_DENIED')
            self.actor('sa_amy', 'INSERT INTO ServiceAppointment (VehicleID,TechnicianID,CreatedByUserID,'
                'AppointmentDateTime,ServiceRequestDescription,EstimatedDuration) '
                f"VALUES(5,1,2,'{self.when(301)}','Raw booking',60);", 'VSM_OPERATION_DENIED')
        self.assertEqual(self.application_snapshot(), before)

    def test_noops_and_late_history_failure_preserve_audit_and_rollback(self):
        record = self.book_at()
        before = self.application_snapshot()
        self.actor('sa_amy', self.update_sql(record, 300))
        self.assertEqual(self.application_snapshot(), before)
        self.value('CREATE TRIGGER test_ScheduleHistoryFailure AFTER UPDATE ON ServiceAppointment '
            "FOR EACH ROW FOLLOWS trg_ServiceAppointment_History_au SIGNAL SQLSTATE '45000' "
            "SET MYSQL_ERRNO=59001,MESSAGE_TEXT='Injected late scheduling failure';")
        self.actor('sa_amy', self.update_sql(record, 301), 'VSM_HISTORY_INCONSISTENT')
        self.assert_only_rejection_added(before)
        self.value('DROP TRIGGER test_ScheduleHistoryFailure;')
        self.actor('sa_amy', self.update_sql(record, 301))
        self.assertEqual(self.value('SELECT h.HistoryUserID,h.HistorySessionAccount,'
            'h.HistoryContextID=a.ContextID,h.HistoryContextID=e.ContextID '
            'FROM ServiceAppointmentHistory h JOIN TemporalEvent e ON e.EventID=h.HistoryStartEventID '
            "JOIN AuditLog a ON a.ContextID=h.HistoryContextID AND a.Action='Reschedule' "
            f'WHERE h.AppointmentID={record} AND h.HistoryIsCurrent=1;'), '2\tsa_amy@localhost\t1\t1')
        self.assert_clean_schedule()

    def test_unrelated_vehicle_and_technician_do_not_share_a_global_schedule_lock(self):
        with self.schema_session() as blocker:
            blocker.run('START TRANSACTION; SELECT VehicleID FROM Vehicle WHERE VehicleID=5 FOR UPDATE; '
                        'SELECT TechnicianID FROM Technician WHERE TechnicianID=1 FOR UPDATE;')
            self.actor('sa_amy', 'SET innodb_lock_wait_timeout=1; '+self.booking_sql(300, vehicle=1, technician=2))
            blocker.run('ROLLBACK;')
        self.assert_clean_schedule()
