"""Appointment closure respects repair states added entirely through metadata."""

from actor_test_support import RegisteredActorMixin
from current_build_support import CurrentBuildTestCase
import test_repair_financial_concurrency as concurrency


class RepairClosureMetadataTests(RegisteredActorMixin, CurrentBuildTestCase):
    appointment = concurrency.RepairFinancialConcurrencyTests.appointment
    assert_clean = concurrency.RepairFinancialConcurrencyTests.assert_clean
    install_pause = concurrency.RepairFinancialConcurrencyTests.install_pause
    paused = concurrency.RepairFinancialConcurrencyTests.paused
    finish = concurrency.RepairFinancialConcurrencyTests.finish

    def setUp(self):
        super().setUp()
        self.value("INSERT INTO IndicatorValue(IndicatorName,ValueCode,Description,DisplayOrder) "
                   "VALUES('repair_status','Waiting for Parts','Waiting for Parts',5); "
                   "INSERT INTO WorkflowState(EntityType,Status) VALUES('Repair','Waiting for Parts');")
        for source, target in [('Open', 'Waiting for Parts'), ('In Progress', 'Waiting for Parts'),
                               ('Waiting for Parts', 'In Progress'), ('Waiting for Parts', 'Cancelled')]:
            self.value("INSERT INTO WorkflowTransition(EntityType,FromStatus,ToStatus,ProcedureName) "
                       f"VALUES('Repair','{source}','{target}','sp_SetRepairStatus'); "
                       "INSERT INTO WorkflowTransitionRole(EntityType,FromStatus,ToStatus,ProcedureName,RoleType) "
                       f"VALUES('Repair','{source}','{target}','sp_SetRepairStatus','Technician'),"
                       f"('Repair','{source}','{target}','sp_SetRepairStatus','Manager');")

    def waiting_repair(self, day=400, status='In Progress'):
        parent = self.appointment(day, status=status)
        repair = int(self.invoke('sp_CreateRepair', parent, self.value('SELECT UTC_TIMESTAMP();'),
                                 'Diagnostic', 'Waiting for parts regression', 1))
        self.invoke('sp_SetRepairStatus', repair, 'Waiting for Parts', user='tech_ben')
        return parent, repair

    def reject_closure(self, parent, target='Completed'):
        before = self.application_snapshot()
        self.invoke('sp_SetServiceAppointmentStatus', parent, target,
                    'Customer request' if target == 'Cancelled' else None,
                    error='VSM_RELATED_STATE_CONFLICT')
        self.assert_only_rejection_added(before)
        self.assert_clean()

    def test_nonterminal_metadata_status_blocks_every_closure_and_rolls_back(self):
        for day, target in enumerate(('Completed', 'Cancelled', 'No Show'), start=400):
            with self.subTest(target=target):
                parent, _ = self.waiting_repair(day, 'In Progress' if target == 'Completed' else 'Scheduled')
                self.reject_closure(parent, target)

    def test_missing_repair_state_metadata_fails_closed(self):
        parent, _ = self.waiting_repair()
        where = "EntityType='Repair' AND (FromStatus='Waiting for Parts' OR ToStatus='Waiting for Parts')"
        self.value(f'DELETE FROM WorkflowTransitionRole WHERE {where}; '
                   f'DELETE FROM WorkflowTransition WHERE {where}; '
                   "DELETE FROM WorkflowState WHERE EntityType='Repair' AND Status='Waiting for Parts';")
        self.reject_closure(parent)

    def test_terminal_flag_controls_closure_without_a_status_name_allowlist(self):
        parent, _ = self.waiting_repair()
        self.reject_closure(parent)
        # A trusted metadata edit reclassifies the same state as terminal.
        self.value("UPDATE WorkflowState SET IsTerminal=1 "
                   "WHERE EntityType='Repair' AND Status='Waiting for Parts';")
        self.invoke('sp_SetServiceAppointmentStatus', parent, 'Completed', None)
        self.assertEqual(self.value(f'SELECT Status FROM ServiceAppointment WHERE AppointmentID={parent};'),
                         'Completed')
        self.assert_clean()

    def test_waiting_noop_and_resolution_preserve_normal_completion_and_cancellation(self):
        for day, target in enumerate(('Completed', 'Cancelled'), start=400):
            with self.subTest(target=target):
                parent, repair = self.waiting_repair(day)
                before = self.application_snapshot()
                self.invoke('sp_SetRepairStatus', repair, 'Waiting for Parts', user='tech_ben')
                self.assertEqual(self.application_snapshot(), before)
                if target == 'Completed':
                    self.invoke('sp_SetRepairStatus', repair, 'Completed', user='tech_ben',
                                error='VSM_COMPLETION_ENTRY_REQUIRED')
                    self.actor('tech_ben', f'CALL sp_CompleteRepair({repair},1,NULL,NULL);',
                               error='VSM_RELATED_STATE_CONFLICT')
                    self.invoke('sp_SetRepairStatus', repair, 'In Progress', user='tech_ben')
                    self.actor('tech_ben', f'CALL sp_CompleteRepair({repair},1,NULL,NULL);')
                else:
                    self.invoke('sp_SetRepairStatus', repair, 'Cancelled', user='mgr_mike')
                self.invoke('sp_SetServiceAppointmentStatus', parent, 'Completed', None)
                self.assertEqual(self.value(f'SELECT Status FROM Repair WHERE RepairID={repair};'), target)
                self.assertEqual(self.value('SELECT h.Status,h.HistoryUserID,a.UserID,'
                    'a.ContextID=e.ContextID FROM ServiceAppointmentHistory h '
                    'JOIN TemporalEvent e ON e.EventID=h.HistoryStartEventID '
                    "JOIN AuditLog a ON a.ContextID=h.HistoryContextID AND a.AffectedEntity='ServiceAppointment' "
                    f'WHERE h.AppointmentID={parent} AND h.HistoryIsCurrent=1;'), 'Completed\t2\t2\t1')
                self.assert_clean()

    def test_old_snapshot_cannot_hide_a_new_waiting_repair(self):
        parent = self.appointment()
        self.install_pause('sp_SetServiceAppointmentStatus',
                           '    SELECT AppointmentID, Status INTO v_RecordID, v_CurrentStatus',
                           '        SELECT COUNT(*) INTO @test_repairs FROM Repair;\n')
        with self.paused(f"CALL sp_SetServiceAppointmentStatus({parent},'Completed',NULL,NULL);") as (blocker, caller):
            repair = int(self.invoke('sp_CreateRepair', parent, self.value('SELECT UTC_TIMESTAMP();'),
                                     'Diagnostic', 'New waiting work', 1))
            self.invoke('sp_SetRepairStatus', repair, 'Waiting for Parts', user='tech_ben')
            before = self.application_snapshot()
            self.finish(blocker, caller, error=54005)
            self.assert_only_rejection_added(before)
        self.assert_clean()
