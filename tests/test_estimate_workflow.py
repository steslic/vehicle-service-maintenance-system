"""Typed estimate workflows, decision policy, and W2 approval-total validation."""

from concurrent.futures import ThreadPoolExecutor
import threading

from actor_test_support import RegisteredActorMixin
from current_build_support import CurrentBuildTestCase
import test_procedure_operations as operations


class EstimateWorkflowTests(RegisteredActorMixin, CurrentBuildTestCase):
    book = operations.ProcedureOperationTests.book
    actions = {
        'Pending Approval': 'sp_SubmitRepairEstimate',
        'Approved': 'sp_DecideRepairEstimate', 'Rejected': 'sp_DecideRepairEstimate',
        'Expired': 'sp_ExpireRepairEstimate', 'Finalized': 'sp_FinalizeRepairEstimate',
    }

    def perform(self, record, target, user=None, person=None, error=None):
        user = user or ('mgr_mike' if target in ('Approved', 'Rejected') else 'sa_amy')
        args = (record, target) if target in ('Approved', 'Rejected') else (record,)
        return self.invoke(self.actions[target], *args, user=user, person=person, error=error)

    def estimate(self, status='Draft', total=0):
        self.day = getattr(self, 'day', 149) + 1
        record = int(self.invoke('sp_CreateRepairEstimate', self.book(day=self.day),
                                 self.value('SELECT UTC_DATE();'), total))
        if status != 'Draft':
            self.perform(record, 'Pending Approval')
        if status in ('Approved', 'Rejected', 'Expired'):
            self.perform(record, status)
        elif status == 'Finalized':
            self.perform(record, 'Approved')
            self.perform(record, 'Finalized')
        return record

    def reject(self, record, target, identifier, user=None):
        before = self.application_snapshot()
        self.perform(record, target, user=user, error=identifier)
        self.assert_only_rejection_added(before)
        self.assertEqual(self.value('SELECT COUNT(*) FROM OperationContext;'), '0')
        self.assertEqual(self.value('SELECT COUNT(*) FROM TemporalWriteContext;'), '0')
        self.assertEqual(self.value("SELECT TransactionOutcome FROM AuditLog WHERE Action='Rejected' "
                                    'ORDER BY AuditLogID DESC LIMIT 1;'), 'rolled_back')

    def remove_edge(self, source, target):
        where = (f"EntityType='RepairEstimate' AND FromStatus='{source}' AND ToStatus='{target}' "
                 f"AND ProcedureName='{self.actions[target]}'")
        self.value(f'DELETE FROM WorkflowTransitionRole WHERE {where}; '
                   f'DELETE FROM WorkflowTransition WHERE {where};')

    def test_every_estimate_operation_enforces_its_metadata_edge(self):
        cases = [('Draft', 'Pending Approval'), ('Pending Approval', 'Approved'),
                 ('Pending Approval', 'Rejected'), ('Pending Approval', 'Expired'), ('Approved', 'Finalized')]
        records = [(self.estimate(source), source, target) for source, target in cases]
        for record, source, target in records:
            with self.subTest(source=source, target=target):
                self.remove_edge(source, target)
                self.reject(record, target, 'VSM_INVALID_TRANSITION')
        record = records[-1][0]
        # A submit-keyed row cannot authorize the finalization procedure.
        self.value("INSERT INTO WorkflowTransition(EntityType,FromStatus,ToStatus,ProcedureName) VALUES "
                   "('RepairEstimate','Approved','Finalized','sp_SubmitRepairEstimate'); "
                   "INSERT INTO WorkflowTransitionRole VALUES "
                   "('RepairEstimate','Approved','Finalized','sp_SubmitRepairEstimate','Service Advisor');")
        self.reject(record, 'Finalized', 'VSM_INVALID_TRANSITION')

    def test_each_transition_role_is_enforced_independently_of_native_execute(self):
        cases = [('Draft', 'Pending Approval'), ('Pending Approval', 'Approved'),
                 ('Pending Approval', 'Rejected'), ('Pending Approval', 'Expired'), ('Approved', 'Finalized')]
        records = [(self.estimate(source), source, target) for source, target in cases]
        for record, source, target in records:
            role = 'Manager' if target in ('Approved', 'Rejected') else 'Service Advisor'
            with self.subTest(target=target, role=role):
                self.value("DELETE FROM WorkflowTransitionRole WHERE EntityType='RepairEstimate' "
                           f"AND FromStatus='{source}' AND ToStatus='{target}' AND RoleType='{role}';")
                self.reject(record, target, 'VSM_OPERATION_DENIED')
                if role == 'Service Advisor':
                    self.perform(record, target, user='mgr_mike')
                    self.assertEqual(self.value(f'SELECT Status FROM RepairEstimate WHERE EstimateID={record};'), target)

    def test_repeated_submit_decisions_and_expiration_remain_noops_without_edges(self):
        cases = [('Pending Approval', 'Pending Approval'), ('Approved', 'Approved'),
                 ('Rejected', 'Rejected'), ('Expired', 'Expired')]
        records = [(self.estimate(source), target) for source, target in cases]
        finalized = self.estimate('Finalized')
        self.value("DELETE FROM WorkflowTransitionRole WHERE EntityType='RepairEstimate'; "
                   "DELETE FROM WorkflowTransition WHERE EntityType='RepairEstimate';")
        before = self.application_snapshot()
        for record, target in records:
            self.perform(record, target)
            self.perform(record, target)
        self.assertEqual(self.application_snapshot(), before)
        self.reject(finalized, 'Finalized', 'VSM_FINAL_STATE_IMMUTABLE')

    def test_editable_policy_cannot_skip_or_reopen_decisions(self):
        cases = [('Draft', target) for target in ('Approved', 'Rejected', 'Expired', 'Finalized')]
        cases += [('Approved', 'Pending Approval'), ('Approved', 'Rejected'),
                  ('Rejected', 'Pending Approval'), ('Expired', 'Approved')]
        records = [(self.estimate(source), source, target) for source, target in cases]
        self.value("UPDATE WorkflowState SET IsTerminal=0 WHERE EntityType='RepairEstimate' "
                   "AND Status IN ('Rejected','Expired');")
        for record, source, target in records:
            role = 'Manager' if target in ('Approved', 'Rejected') else 'Service Advisor'
            with self.subTest(source=source, target=target):
                self.value('INSERT INTO WorkflowTransition(EntityType,FromStatus,ToStatus,ProcedureName) '
                    f"VALUES('RepairEstimate','{source}','{target}','{self.actions[target]}'); "
                    'INSERT INTO WorkflowTransitionRole VALUES '
                    f"('RepairEstimate','{source}','{target}','{self.actions[target]}','{role}');")
                self.reject(record, target, 'VSM_INVALID_TRANSITION')

    def test_approval_remains_manager_only_after_overbroad_grants_and_policy(self):
        record = self.estimate('Pending Approval')
        self.perform(record, 'Approved', user='sa_amy', error='ERROR 1370')
        self.admin_sql(f"GRANT EXECUTE ON PROCEDURE `{self.database}`.sp_DecideRepairEstimate TO 'sa_amy'@'localhost';")
        self.perform(record, 'Approved', user='sa_amy', error='VSM_OPERATION_DENIED')
        self.value("INSERT INTO RoleProcedurePermission(RoleType,ProcedureName) VALUES "
                   "('Service Advisor','sp_DecideRepairEstimate'); "
                   "INSERT INTO WorkflowTransitionRole VALUES "
                   "('RepairEstimate','Pending Approval','Approved','sp_DecideRepairEstimate','Service Advisor');")
        self.reject(record, 'Approved', 'VSM_OPERATION_DENIED', user='sa_amy')
        self.perform(record, 'Approved')
        self.assertEqual(self.value('SELECT ApprovedByUserID,ApprovalDateTime IS NOT NULL '
                                   f'FROM RepairEstimate WHERE EstimateID={record};'), '1\t1')

    def test_approval_checks_totals_before_sealing_financial_content(self):
        record = self.estimate('Pending Approval', total=10)
        self.reject(record, 'Approved', 'VSM_FINANCIAL_TOTAL_CONFLICT')
        self.invoke('sp_UpdateRepairEstimate', record, self.value('SELECT UTC_DATE();'), 0)
        self.perform(record, 'Approved')
        approval = self.value('SELECT JSON_ARRAY(ApprovedByUserID,ApprovalDateTime) '
                              f'FROM RepairEstimate WHERE EstimateID={record};')
        self.invoke('sp_UpdateRepairEstimate', record, self.value('SELECT UTC_DATE();'), 10,
                    error='VSM_FINAL_STATE_IMMUTABLE')
        self.perform(record, 'Finalized')
        self.assertEqual(self.value(f'SELECT Status,TotalAmount FROM RepairEstimate WHERE EstimateID={record};'), 'Finalized\t0.00')
        self.assertEqual(self.value('SELECT JSON_ARRAY(ApprovedByUserID,ApprovalDateTime) '
                                    f'FROM RepairEstimate WHERE EstimateID={record};'), approval)

    def test_direct_dml_and_helper_execute_cannot_forge_estimate_context(self):
        cases = [('Draft', 'Pending Approval'), ('Pending Approval', 'Approved'),
                 ('Pending Approval', 'Rejected'), ('Pending Approval', 'Expired'), ('Approved', 'Finalized')]
        records = [(self.estimate(source), target) for source, target in cases]
        self.actor('mgr_mike', f"UPDATE RepairEstimate SET Status='Pending Approval' WHERE EstimateID={records[0][0]};", error='ERROR 1142')
        self.actor('mgr_mike', "CALL sp_ValidateWorkflowTransition('RepairEstimate','Draft','Pending Approval',NULL);", error='ERROR 1370')
        self.admin_sql(f"GRANT EXECUTE ON PROCEDURE `{self.database}`.sp_ValidateWorkflowTransition TO 'mgr_mike'@'localhost';")
        before = self.application_snapshot()
        with self.temporary_grants('mgr_mike', 'RepairEstimate', 'UPDATE'):
            self.actor('mgr_mike', 'SET @app_user_id=2; '
                f"UPDATE RepairEstimate SET Status='Pending Approval' WHERE EstimateID={records[0][0]};", error='VSM_ACTOR_MISMATCH')
            for record, target in records:
                self.actor('mgr_mike', 'SET @app_user_id=1,@context_id=UUID(); '
                    f"UPDATE RepairEstimate SET Status='{target}' WHERE EstimateID={record};", error='VSM_OPERATION_DENIED')
        self.actor('mgr_mike', 'SET @app_user_id=1,@context_id=UUID(); '
            "CALL sp_ValidateWorkflowTransition('RepairEstimate','Draft','Pending Approval',NULL);", error='VSM_OPERATION_DENIED')
        self.assertEqual(self.application_snapshot(), before)

    def test_policy_recheck_and_late_history_failure_roll_back_fields_audit_and_context(self):
        record = self.estimate('Pending Approval')
        self.value('CREATE TRIGGER test_EstimatePolicyFault BEFORE UPDATE ON RepairEstimate FOR EACH ROW '
            'PRECEDES trg_RepairEstimate_Provenance_bu DELETE FROM WorkflowTransitionRole '
            "WHERE EntityType='RepairEstimate' AND FromStatus='Pending Approval' AND ToStatus='Approved' "
            "AND ProcedureName='sp_DecideRepairEstimate' AND RoleType='Manager';")
        self.reject(record, 'Approved', 'VSM_OPERATION_DENIED')
        self.value('DROP TRIGGER test_EstimatePolicyFault;')
        self.value('CREATE TRIGGER test_EstimateHistoryFault AFTER UPDATE ON RepairEstimate FOR EACH ROW '
            "FOLLOWS trg_RepairEstimate_History_au SIGNAL SQLSTATE '45000' "
            "SET MYSQL_ERRNO=59001,MESSAGE_TEXT='Injected late estimate failure';")
        self.reject(record, 'Approved', 'VSM_HISTORY_INCONSISTENT')
        self.value('DROP TRIGGER test_EstimateHistoryFault;')
        self.perform(record, 'Approved')
        self.assertEqual(self.value('SELECT a.UserID,a.SessionAccount,a.ContextID=h.HistoryContextID,'
            'e.ContextID=a.ContextID,h.HistoryUserID,e.ResponsibleUserID '
            'FROM RepairEstimateHistory h JOIN TemporalEvent e ON e.EventID=h.HistoryStartEventID '
            "JOIN AuditLog a ON a.ContextID=h.HistoryContextID AND a.AffectedEntity='RepairEstimate' "
            f'AND a.AffectedRecordID=h.EstimateID WHERE h.EstimateID={record} AND h.HistoryIsCurrent=1;'),
            '1\tmgr_mike@localhost\t1\t1\t1\t1')

    def test_state_metadata_and_finalized_immutability_fail_closed(self):
        draft, pending, finalized = self.estimate(), self.estimate('Pending Approval'), self.estimate('Finalized')
        self.value("UPDATE WorkflowState SET IsTerminal=1 WHERE EntityType='RepairEstimate' AND Status='Pending Approval';")
        self.reject(pending, 'Expired', 'VSM_INVALID_TRANSITION')
        before = self.application_snapshot()
        self.perform(pending, 'Pending Approval')
        self.assertEqual(self.application_snapshot(), before)
        self.value("UPDATE WorkflowState SET IsTerminal=0 WHERE EntityType='RepairEstimate' AND Status IN ('Pending Approval','Finalized');")
        self.reject(finalized, 'Finalized', 'VSM_FINAL_STATE_IMMUTABLE')
        for status, record, target in [('Approved', pending, 'Approved'), ('Draft', draft, 'Pending Approval')]:
            self.value("DELETE FROM WorkflowTransitionRole WHERE EntityType='RepairEstimate' "
                       f"AND (FromStatus='{status}' OR ToStatus='{status}'); "
                       "DELETE FROM WorkflowTransition WHERE EntityType='RepairEstimate' "
                       f"AND (FromStatus='{status}' OR ToStatus='{status}'); "
                       f"DELETE FROM WorkflowState WHERE EntityType='RepairEstimate' AND Status='{status}';")
            self.reject(record, target, 'VSM_INVALID_TRANSITION')

    def test_decision_input_errors_and_reason_policy_keep_existing_interfaces(self):
        draft, pending, finalized = self.estimate(), self.estimate('Pending Approval'), self.estimate('Finalized')
        for record in (pending, finalized):
            for decision in (None, 'Draft', 'Finalized', 'Unknown'):
                self.invoke('sp_DecideRepairEstimate', record, decision, user='mgr_mike', error='VSM_REQUIRED_FIELD')
        self.value("UPDATE WorkflowTransition SET RequiresReason=1 WHERE EntityType='RepairEstimate' "
                   "AND ProcedureName='sp_SubmitRepairEstimate';")
        self.reject(draft, 'Pending Approval', 'VSM_REQUIRED_FIELD')

    def test_delegated_services_use_the_person_and_public_operation_permissions(self):
        self.service()
        record = self.estimate()
        for procedure in ('sp_SubmitRepairEstimate', 'sp_DecideRepairEstimate'):
            self.admin_sql(f"GRANT EXECUTE ON PROCEDURE `{self.database}`.{procedure} TO 'role_test_service';")
        self.perform(record, 'Pending Approval', user='svc_test', person=2, error='VSM_DELEGATION_DENIED')
        self.value("INSERT INTO PrincipalDelegation(SessionAccount,UserID,ProcedureName) VALUES "
                   "('svc_test@localhost',2,'sp_SubmitRepairEstimate'),"
                   "('svc_test@localhost',1,'sp_DecideRepairEstimate'),"
                   "('svc_test@localhost',2,'sp_DecideRepairEstimate');")
        self.perform(record, 'Pending Approval', user='svc_test', person=2)
        self.perform(record, 'Approved', user='svc_test', person=2, error='VSM_OPERATION_DENIED')
        self.perform(record, 'Approved', user='svc_test', person=1)
        self.assertEqual(self.value('SELECT ApprovedByUserID,HistoryUserID,HistorySessionAccount '
            'FROM RepairEstimateHistory '
            f'WHERE EstimateID={record} AND HistoryIsCurrent=1;'), '1\t1\tsvc_test@localhost')

    def test_concurrent_decisions_preserve_single_decision_and_idempotent_retries(self):
        for targets in [('Approved', 'Rejected'), ('Approved', 'Approved'), ('Expired', 'Approved')]:
            with self.subTest(targets=targets):
                record = self.estimate('Pending Approval')
                versions = int(self.value(f'SELECT COUNT(*) FROM RepairEstimateHistory WHERE EstimateID={record};'))
                barrier = threading.Barrier(2)
                def execute(target):
                    user, password = ('sa_amy', 'Advisor#2026') if target == 'Expired' else ('mgr_mike', 'Manager#2026')
                    arguments = f"{record},'{target}',NULL" if target in ('Approved', 'Rejected') else f'{record},NULL'
                    barrier.wait(timeout=10)
                    return self.account_sql(user, password,
                        f'USE `{self.database}`; CALL {self.actions[target]}({arguments});', check=False)
                with ThreadPoolExecutor(max_workers=2) as pool:
                    results = list(pool.map(execute, targets))
                self.assertEqual(sum(r.returncode == 0 for r in results), 2 if targets[0] == targets[1] else 1,
                                 [r.stdout+r.stderr for r in results])
                for result in results:
                    if result.returncode:
                        self.assertIn('ERROR 54002 (45000)', result.stderr)
                self.assertEqual(int(self.value(f'SELECT COUNT(*) FROM RepairEstimateHistory WHERE EstimateID={record};')), versions+1)
                self.assertEqual(self.value('SELECT COUNT(*) FROM OperationContext;'), '0')
                self.assertEqual(self.value('SELECT COUNT(*) FROM TemporalWriteContext;'), '0')
                self.assertEqual(self.value('SELECT Status IN (\'Approved\',\'Rejected\',\'Expired\'),'
                    "IF(Status='Expired',ApprovedByUserID IS NULL,ApprovedByUserID=1) "
                    f'FROM RepairEstimate WHERE EstimateID={record};'), '1\t1')
