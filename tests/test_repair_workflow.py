"""Step 4A repair policy enforcement; existing suites cover the baseline flows."""

from concurrent.futures import ThreadPoolExecutor
import json
import threading

from actor_test_support import RegisteredActorMixin
from current_build_support import CurrentBuildTestCase
from database import literal
import test_procedure_operations as operations


class RepairWorkflowTests(RegisteredActorMixin, CurrentBuildTestCase):
    book = operations.ProcedureOperationTests.book

    def repair(self, status='In Progress'):
        self.day = getattr(self, 'day', 149) + 1
        appointment = self.book(day=self.day)
        self.invoke('sp_SetServiceAppointmentStatus', appointment, 'Checked In', None)
        self.invoke('sp_SetServiceAppointmentStatus', appointment, 'In Progress', None)
        repair = int(self.invoke('sp_CreateRepair', appointment, self.value('SELECT UTC_TIMESTAMP();'),
                                 'Diagnostic', 'Repair metadata regression', 1))
        if status in ('In Progress', 'Completed'):
            self.set_status(repair, 'In Progress')
        if status == 'Completed':
            self.complete(repair)
        elif status == 'Cancelled':
            self.set_status(repair, 'Cancelled')
        return repair

    def set_status(self, repair, status, user='tech_ben', error=None):
        return self.invoke('sp_SetRepairStatus', repair, status, user=user, error=error)

    def complete(self, repair, parts=None, user='tech_ben', error=None):
        document = 'NULL' if parts is None else literal(json.dumps(parts))
        return self.actor(user, f'CALL sp_CompleteRepair({repair},1,NULL,{document});', error=error)

    def reject(self, call, identifier):
        before = self.application_snapshot()
        call(identifier)
        self.assert_only_rejection_added(before)
        self.assertEqual(self.value('SELECT COUNT(*) FROM OperationContext;'), '0')
        self.assertEqual(self.value('SELECT COUNT(*) FROM TemporalWriteContext;'), '0')
        self.assertEqual(self.value("SELECT TransactionOutcome FROM AuditLog WHERE Action='Rejected' "
                                    'ORDER BY AuditLogID DESC LIMIT 1;'), 'rolled_back')

    def remove_edge(self, source, target, procedure):
        where = (f"EntityType='Repair' AND FromStatus='{source}' AND ToStatus='{target}' "
                 f"AND ProcedureName='{procedure}'")
        self.value(f'DELETE FROM WorkflowTransitionRole WHERE {where}; '
                   f'DELETE FROM WorkflowTransition WHERE {where};')

    def test_missing_status_edges_fail_closed_with_unchanged_business_and_history(self):
        cases = [('Open', 'In Progress', 'tech_ben'), ('Open', 'Cancelled', 'mgr_mike'),
                 ('In Progress', 'Cancelled', 'tech_ben'), ('In Progress', 'Completed', 'mgr_mike')]
        repairs = [(self.repair(source), source, target, user) for source, target, user in cases]
        for repair, source, target, user in repairs:
            with self.subTest(source=source, target=target, user=user):
                operation = 'sp_OverrideRepairCompletion' if target == 'Completed' else 'sp_SetRepairStatus'
                self.remove_edge(source, target, operation)
                if target == 'Completed':
                    self.reject(lambda error: self.invoke(operation, repair, 'Verified', user=user, error=error), 'VSM_INVALID_TRANSITION')
                else:
                    self.reject(lambda error: self.set_status(repair, target, user, error), 'VSM_INVALID_TRANSITION')

    def test_normal_completion_cannot_fall_back_to_the_manager_override_edge(self):
        repair = self.repair()
        stock = self.value('SELECT SUM(QuantityOnHand) FROM Part;')
        self.remove_edge('In Progress', 'Completed', 'sp_CompleteRepair')
        self.reject(lambda error: self.complete(repair, [{'partId': 1, 'qty': 1}], error=error), 'VSM_INVALID_TRANSITION')
        # The reasoned inventory-free override has its own operation key.
        self.invoke('sp_OverrideRepairCompletion', repair, 'Verified without inventory', user='mgr_mike')
        self.assertEqual(self.value('SELECT SUM(QuantityOnHand) FROM Part;'), stock)
        self.assertEqual(self.value(f'SELECT COUNT(*) FROM PartsUsage WHERE RepairID={repair};'), '0')

    def test_role_permissions_are_checked_for_the_exact_completion_operation(self):
        repair = self.repair('Open')
        self.value("DELETE FROM WorkflowTransitionRole WHERE EntityType='Repair' AND FromStatus='Open' "
                   "AND ToStatus='In Progress' AND RoleType='Manager';")
        self.reject(lambda error: self.set_status(repair, 'In Progress', 'mgr_mike', error), 'VSM_OPERATION_DENIED')
        self.set_status(repair, 'In Progress')
        self.value("DELETE FROM WorkflowTransitionRole WHERE EntityType='Repair' AND ToStatus='Completed' "
                   "AND ProcedureName='sp_CompleteRepair' AND RoleType='Technician';")
        self.reject(lambda error: self.complete(repair, [{'partId': 1, 'qty': 1}], error=error), 'VSM_OPERATION_DENIED')
        self.value("DELETE FROM WorkflowTransitionRole WHERE EntityType='Repair' AND ToStatus='Completed' "
                   "AND ProcedureName='sp_OverrideRepairCompletion' AND RoleType='Manager';")
        self.reject(lambda error: self.invoke('sp_OverrideRepairCompletion', repair, 'Verified', user='mgr_mike', error=error), 'VSM_OPERATION_DENIED')
        stock = int(self.value('SELECT QuantityOnHand FROM Part WHERE PartID=1;'))
        self.complete(repair, [{'partId': 1, 'qty': 1}], user='mgr_mike')
        self.assertEqual(int(self.value('SELECT QuantityOnHand FROM Part WHERE PartID=1;')), stock - 1)
        self.assertEqual(self.value(f'SELECT RecordedByUserID,QuantityUsed FROM PartsUsage WHERE RepairID={repair};'), '1\t1')

    def test_technician_completion_entry_error_survives_overbroad_metadata(self):
        repairs = [self.repair(status) for status in ('Open', 'In Progress', 'Cancelled')]
        self.value("INSERT INTO WorkflowTransition(EntityType,FromStatus,ToStatus,ProcedureName) "
                   "VALUES('Repair','In Progress','Completed','sp_SetRepairStatus'); "
                   "INSERT INTO WorkflowTransitionRole VALUES "
                   "('Repair','In Progress','Completed','sp_SetRepairStatus','Technician');")
        for repair in repairs:
            self.reject(lambda error: self.set_status(repair, 'Completed', error=error), 'VSM_COMPLETION_ENTRY_REQUIRED')
        self.complete(repairs[1], [{'partId': 1, 'qty': 1}])

    def test_policy_can_allow_a_noncompletion_edge_but_cannot_skip_completion_stages(self):
        active = self.repair()
        opened = self.repair('Open')
        self.reject(lambda error: self.set_status(active, 'Open', error=error), 'VSM_INVALID_TRANSITION')
        self.value("INSERT INTO WorkflowTransition(EntityType,FromStatus,ToStatus,ProcedureName) VALUES "
                   "('Repair','In Progress','Open','sp_SetRepairStatus'),"
                   "('Repair','Open','Completed','sp_SetRepairStatus'); "
                   "INSERT INTO WorkflowTransitionRole VALUES "
                   "('Repair','In Progress','Open','sp_SetRepairStatus','Technician'),"
                   "('Repair','Open','Completed','sp_SetRepairStatus','Manager');")
        self.set_status(active, 'Open')
        self.assertEqual(self.value(f'SELECT Status FROM Repair WHERE RepairID={active};'), 'Open')
        self.reject(lambda error: self.set_status(opened, 'Completed', 'mgr_mike', error), 'VSM_COMPLETION_ENTRY_REQUIRED')
        self.reject(lambda error: self.complete(opened, error=error), 'VSM_RELATED_STATE_CONFLICT')

    def test_authorized_noops_need_no_edges_and_other_technicians_remain_denied(self):
        repair = self.repair('Open')
        self.value("DELETE FROM WorkflowTransitionRole WHERE EntityType='Repair' AND FromStatus='Open'; "
                   "DELETE FROM WorkflowTransition WHERE EntityType='Repair' AND FromStatus='Open';")
        before = self.application_snapshot()
        self.set_status(repair, 'Open')
        self.set_status(repair, 'Open', user='mgr_mike')
        self.assertEqual(self.application_snapshot(), before)
        # Reassignment uses the existing appointment API; repair ownership must
        # still be checked before treating an unchanged status as a no-op.
        appointment = int(self.value(f'SELECT AppointmentID FROM Repair WHERE RepairID={repair};'))
        when = self.value(f'SELECT AppointmentDateTime FROM ServiceAppointment WHERE AppointmentID={appointment};')
        self.invoke('sp_UpdateServiceAppointment', appointment, 2, when, 'Reassigned repair', 60)
        self.reject(lambda error: self.set_status(repair, 'Open', error=error), 'VSM_OPERATION_DENIED')

    def test_missing_states_and_terminal_flags_are_enforced_without_reopening_final_repairs(self):
        opened, active, closed = self.repair('Open'), self.repair(), self.repair('Completed')
        self.value("UPDATE WorkflowState SET IsTerminal=1 WHERE EntityType='Repair' AND Status='In Progress';")
        self.reject(lambda error: self.set_status(active, 'In Progress', error=error), 'VSM_FINAL_STATE_IMMUTABLE')
        self.reject(lambda error: self.complete(active, error=error), 'VSM_FINAL_STATE_IMMUTABLE')
        self.value("UPDATE WorkflowState SET IsTerminal=0 WHERE EntityType='Repair' AND Status='Completed'; "
                   "INSERT INTO WorkflowTransition(EntityType,FromStatus,ToStatus,ProcedureName) VALUES "
                   "('Repair','Completed','Open','sp_SetRepairStatus'); "
                   "INSERT INTO WorkflowTransitionRole VALUES "
                   "('Repair','Completed','Open','sp_SetRepairStatus','Technician');")
        self.reject(lambda error: self.set_status(closed, 'Open', error=error), 'VSM_FINAL_STATE_IMMUTABLE')
        for status, target in [('Cancelled', 'Cancelled'), ('Open', 'Open')]:
            self.value("DELETE FROM WorkflowTransitionRole WHERE EntityType='Repair' "
                       f"AND (FromStatus='{status}' OR ToStatus='{status}'); "
                       "DELETE FROM WorkflowTransition WHERE EntityType='Repair' "
                       f"AND (FromStatus='{status}' OR ToStatus='{status}'); "
                       f"DELETE FROM WorkflowState WHERE EntityType='Repair' AND Status='{status}';")
            self.reject(lambda error: self.set_status(opened, target, error=error), 'VSM_INVALID_TRANSITION')

    def test_direct_dml_and_helper_calls_cannot_forge_repair_context(self):
        repair = self.repair()
        for user in ('tech_ben', 'mgr_mike'):
            self.actor(user, f"UPDATE Repair SET Status='Cancelled' WHERE RepairID={repair};", error='ERROR 1142')
            self.actor(user, "CALL sp_ValidateWorkflowTransition('Repair','In Progress','Completed',NULL);", error='ERROR 1370')
            self.admin_sql(f"GRANT EXECUTE ON PROCEDURE `{self.database}`.sp_ValidateWorkflowTransition TO '{user}'@'localhost';")
        before = self.application_snapshot()
        for user in ('tech_ben', 'mgr_mike'):
            with self.temporary_grants(user, 'Repair', 'SELECT', 'UPDATE'):
                if user == 'tech_ben':
                    self.actor(user, "SET @app_user_id=1,@context_id=UUID(); "
                        f"UPDATE Repair SET Status='Cancelled' WHERE RepairID={repair};", error='VSM_ACTOR_MISMATCH')
                actor = 3 if user == 'tech_ben' else 1
                self.actor(user, f'SET @app_user_id={actor},@context_id=UUID(); '
                    f"UPDATE Repair SET Status='Cancelled' WHERE RepairID={repair};", error='VSM_OPERATION_DENIED')
                self.actor(user, f"UPDATE Repair SET Status='Completed' WHERE RepairID={repair};",
                    error='VSM_COMPLETION_ENTRY_REQUIRED')
            self.actor(user, "SET @app_user_id=1,@context_id=UUID(); "
                "CALL sp_ValidateWorkflowTransition('Repair','In Progress','Completed',NULL);", error='VSM_OPERATION_DENIED')
        self.assertEqual(self.application_snapshot(), before)

    def test_trigger_revalidation_rolls_back_parts_usage_stock_and_policy_fault(self):
        repair = self.repair()
        before = self.application_snapshot()
        # Revoke permission inside the same transaction after inventory changes.
        # The final repair trigger must revalidate and the public handler must
        # roll back both business writes and this deliberately injected fault.
        self.value('CREATE TRIGGER test_RepairPolicyFault AFTER UPDATE ON Part FOR EACH ROW '
                   'FOLLOWS trg_Part_History_au DELETE FROM WorkflowTransitionRole '
                   "WHERE EntityType='Repair' AND FromStatus='In Progress' AND ToStatus='Completed' "
                   "AND ProcedureName='sp_CompleteRepair' AND RoleType='Technician';")
        self.complete(repair, [{'partId': 1, 'qty': 1}, {'partId': 2, 'qty': 1}], error='VSM_OPERATION_DENIED')
        self.assert_only_rejection_added(before)
        self.assertEqual(self.value('SELECT COUNT(*) FROM OperationContext;'), '0')
        self.assertEqual(self.value('SELECT COUNT(*) FROM TemporalWriteContext;'), '0')
        self.assertEqual(self.value("SELECT ErrorNumber,ErrorSQLSTATE,TransactionOutcome FROM AuditLog "
            "WHERE Action='Rejected' ORDER BY AuditLogID DESC LIMIT 1;"), '52006\t45000\trolled_back')
        self.value('DROP TRIGGER test_RepairPolicyFault;')
        self.complete(repair, [{'partId': 1, 'qty': 1}, {'partId': 2, 'qty': 1}])

    def test_reason_policy_fails_closed_without_adding_a_repair_reason_interface(self):
        opened, active = self.repair('Open'), self.repair()
        self.value("UPDATE WorkflowTransition SET RequiresReason=1 WHERE EntityType='Repair' "
                   "AND ((FromStatus='Open' AND ToStatus='Cancelled') OR ProcedureName='sp_CompleteRepair');")
        self.reject(lambda error: self.set_status(opened, 'Cancelled', error=error), 'VSM_REQUIRED_FIELD')
        self.reject(lambda error: self.complete(active, error=error), 'VSM_REQUIRED_FIELD')

    def test_concurrent_completion_and_status_calls_serialize_without_double_consumption(self):
        for second_operation in ('complete', 'cancel'):
            with self.subTest(second_operation=second_operation):
                repair = self.repair()
                stock = int(self.value('SELECT QuantityOnHand FROM Part WHERE PartID=1;'))
                versions = int(self.value(f'SELECT COUNT(*) FROM RepairHistory WHERE RepairID={repair};'))
                complete = f"CALL sp_CompleteRepair({repair},1,NULL,'[{{\"partId\":1,\"qty\":1}}]');"
                other = complete if second_operation == 'complete' else f"CALL sp_SetRepairStatus({repair},'Cancelled',NULL);"
                barrier = threading.Barrier(2)
                def execute(statement):
                    barrier.wait(timeout=10)
                    return self.account_sql('tech_ben', 'Tech#2026', f'USE `{self.database}`; '+statement, check=False)
                with ThreadPoolExecutor(max_workers=2) as pool:
                    results = list(pool.map(execute, [complete, other]))
                self.assertEqual(sum(result.returncode == 0 for result in results), 1,
                                 [r.stdout+r.stderr for r in results])
                loser = next(result for result in results if result.returncode != 0)
                self.assertRegex(loser.stderr, r'ERROR (54003|54005) \(45000\)')
                status = self.value(f'SELECT Status FROM Repair WHERE RepairID={repair};')
                used = int(status == 'Completed')
                self.assertIn(status, ('Completed', 'Cancelled'))
                self.assertEqual(int(self.value('SELECT QuantityOnHand FROM Part WHERE PartID=1;')), stock-used)
                self.assertEqual(self.value(f'SELECT COUNT(*),COALESCE(SUM(QuantityUsed),0) FROM PartsUsage WHERE RepairID={repair};'),
                                 f'{used}\t{used}')
                self.assertEqual(int(self.value(f'SELECT COUNT(*) FROM RepairHistory WHERE RepairID={repair};')), versions+1)
                self.assertEqual(self.value('SELECT COUNT(*) FROM OperationContext;'), '0')
                self.assertEqual(self.value('SELECT COUNT(*) FROM TemporalWriteContext;'), '0')
