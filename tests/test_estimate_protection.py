"""Focused W2 financial sealing, controlled finalization, and SQL defenses."""

from concurrent.futures import ThreadPoolExecutor
import os
import threading

from actor_test_support import RegisteredActorMixin
from current_build_support import CurrentBuildTestCase
from database import Session
import test_estimate_workflow as workflows


class EstimateProtectionTests(RegisteredActorMixin, CurrentBuildTestCase):
    book = workflows.EstimateWorkflowTests.book
    actions = workflows.EstimateWorkflowTests.actions
    perform = workflows.EstimateWorkflowTests.perform
    estimate = workflows.EstimateWorkflowTests.estimate

    def priced(self, state='Approved'):
        record = self.estimate(total=10)
        self.invoke('sp_CreateEstimateLineItem', record, 1, 'Original labor', 1, 10)
        self.perform(record, 'Pending Approval')
        if state != 'Pending Approval':
            self.perform(record, 'Approved' if state == 'Finalized' else state)
        if state == 'Finalized':
            self.perform(record, 'Finalized')
        return record

    def test_raw_amount_and_line_writes_and_deletion_are_blocked_in_all_decided_states(self):
        records = [(self.priced(state), state) for state in ('Approved', 'Rejected', 'Expired', 'Finalized')]
        for record, state in records:
            with self.subTest(state=state):
                before = self.application_snapshot()
                with self.temporary_grants('mgr_mike', 'RepairEstimate', 'UPDATE', 'DELETE'):
                    self.actor('mgr_mike', f'UPDATE RepairEstimate SET TotalAmount=20 WHERE EstimateID={record};', error='VSM_FINAL_STATE_IMMUTABLE')
                    self.actor('mgr_mike', f'DELETE FROM RepairEstimate WHERE EstimateID={record};', error='VSM_FINAL_STATE_IMMUTABLE')
                with self.temporary_grants('mgr_mike', 'EstimateLineItem', 'INSERT', 'UPDATE', 'DELETE'):
                    for statement in [
                        f"INSERT INTO EstimateLineItem VALUES({record},2,'Zero-price addition',1,0,0)",
                        f"UPDATE EstimateLineItem SET Description='Changed' WHERE EstimateID={record} AND LineNumber=1",
                        f'UPDATE EstimateLineItem SET LineNumber=2 WHERE EstimateID={record} AND LineNumber=1',
                        f'DELETE FROM EstimateLineItem WHERE EstimateID={record} AND LineNumber=1',
                    ]:
                        self.actor('mgr_mike', statement+';', error='VSM_FINAL_STATE_IMMUTABLE')
                self.assertEqual(self.application_snapshot(), before)

    def test_empty_decided_estimates_cannot_be_deleted_without_child_foreign_keys(self):
        for state in ('Approved', 'Rejected', 'Expired', 'Finalized'):
            record = self.estimate(state)
            self.assertEqual(self.value(f'SELECT COUNT(*) FROM EstimateLineItem WHERE EstimateID={record};'), '0')
            with self.temporary_grants('mgr_mike', 'RepairEstimate', 'DELETE'):
                self.actor('mgr_mike', f'DELETE FROM RepairEstimate WHERE EstimateID={record};', error='VSM_FINAL_STATE_IMMUTABLE')

    def test_direct_line_writes_use_current_parent_state_despite_an_old_snapshot(self):
        class QuietLog:
            def write(self, message):
                pass
        command = [self.mysql, '--no-defaults', '--protocol=SOCKET', f'--socket={self.socket}',
                   '--user=mgr_mike', f'--database={self.database}', '--batch', '--raw',
                   '--skip-column-names', '--skip-force', '--skip-reconnect', '--unbuffered']
        env = dict(os.environ, MYSQL_PWD='Manager#2026')
        for operation in ('insert', 'update', 'delete'):
            record = self.priced('Pending Approval')
            statement = {
                'insert': f"INSERT INTO EstimateLineItem VALUES({record},2,'Added',1,0,0);",
                'update': f"UPDATE EstimateLineItem SET Description='Changed' WHERE EstimateID={record};",
                'delete': f'DELETE FROM EstimateLineItem WHERE EstimateID={record};',
            }[operation]
            with self.subTest(operation=operation), self.temporary_grants(
                'mgr_mike', 'EstimateLineItem', 'INSERT', 'UPDATE', 'DELETE'
            ), Session(command, env, QuietLog()) as stale:
                self.assertEqual(stale.run('START TRANSACTION WITH CONSISTENT SNAPSHOT; '
                    f'SELECT Status FROM RepairEstimate WHERE EstimateID={record};'), 'Pending Approval')
                self.perform(record, 'Approved')
                before = self.application_snapshot()
                self.assertEqual(stale.run(f'SELECT Status FROM RepairEstimate WHERE EstimateID={record};'),
                                 'Pending Approval')
                with self.assertRaisesRegex(RuntimeError, r'ERROR 54003 \(45000\)'):
                    stale.run(statement)
                self.assertEqual(self.application_snapshot(), before)

    def test_policy_flags_lock_drafts_and_cannot_unlock_core_decision_states(self):
        approved, draft = self.priced(), self.estimate()
        self.value("UPDATE WorkflowState SET LocksFinancialContent=0 WHERE EntityType='RepairEstimate' "
                   "AND Status IN ('Approved','Rejected','Expired','Finalized');")
        self.invoke('sp_UpdateRepairEstimate', approved, self.value('SELECT UTC_DATE();'), 20, error='VSM_FINAL_STATE_IMMUTABLE')
        self.invoke('sp_UpdateEstimateLineItem', approved, 1, 'Denied', 2, 10, error='VSM_FINAL_STATE_IMMUTABLE')
        self.value("UPDATE WorkflowState SET LocksFinancialContent=1 WHERE EntityType='RepairEstimate' AND Status='Draft';")
        self.invoke('sp_UpdateRepairEstimate', draft, self.value('SELECT UTC_DATE();'), 1, error='VSM_FINAL_STATE_IMMUTABLE')
        self.invoke('sp_CreateEstimateLineItem', draft, 1, 'Denied', 1, 1, error='VSM_FINAL_STATE_IMMUTABLE')

    def test_header_noops_date_corrections_and_approved_finalization_preserve_finances(self):
        for state in ('Approved', 'Rejected', 'Expired'):
            record = self.priced(state)
            date = self.value(f'SELECT EstimateDate FROM RepairEstimate WHERE EstimateID={record};')
            facts = self.value('SELECT JSON_ARRAY(ApprovedByUserID,ApprovalDateTime,TotalAmount) '
                               f'FROM RepairEstimate WHERE EstimateID={record};')
            before = self.application_snapshot()
            self.invoke('sp_UpdateRepairEstimate', record, date, 10)
            self.perform(record, state)
            self.assertEqual(self.application_snapshot(), before)
            next_date = self.value(f'SELECT DATE_ADD(EstimateDate,INTERVAL 1 DAY) FROM RepairEstimate WHERE EstimateID={record};')
            self.invoke('sp_UpdateRepairEstimate', record, next_date, 10)
            self.assertEqual(self.value('SELECT JSON_ARRAY(ApprovedByUserID,ApprovalDateTime,TotalAmount) '
                                       f'FROM RepairEstimate WHERE EstimateID={record};'), facts)
            if state == 'Approved':
                self.perform(record, 'Finalized')
                self.assertEqual(self.value('SELECT JSON_ARRAY(ApprovedByUserID,ApprovalDateTime,TotalAmount) '
                                           f'FROM RepairEstimate WHERE EstimateID={record};'), facts)

    def test_mixed_decision_and_repricing_is_rejected_even_in_a_protected_operation(self):
        # This test-only definer supplies the same context as the typed APIs,
        # proving the financial guard applies to the resulting decided state.
        self.sql(f"""USE `{self.database}`;
DELIMITER //
CREATE PROCEDURE test_MixedEstimateDecision(IN p_ID INT, IN p_Target VARCHAR(20))
SQL SECURITY DEFINER
BEGIN
    START TRANSACTION;
    INSERT INTO OperationContext(ConnectionID,SessionAccount,UserID,ProcedureName,ContextID) VALUES(CONNECTION_ID(),USER(),1,
        IF(p_Target='Expired','sp_ExpireRepairEstimate','sp_DecideRepairEstimate'),UUID());
    UPDATE RepairEstimate SET TotalAmount=10,Status=p_Target WHERE EstimateID=p_ID;
    DELETE FROM OperationContext WHERE ConnectionID=CONNECTION_ID() AND SessionAccount=USER();
    COMMIT;
END //
DELIMITER ;
""")
        self.admin_sql(f"GRANT EXECUTE ON PROCEDURE `{self.database}`.test_MixedEstimateDecision TO 'mgr_mike'@'localhost';")
        for target in ('Approved', 'Rejected', 'Expired'):
            record = self.estimate('Pending Approval')
            self.invoke('sp_CreateEstimateLineItem', record, 1, 'Unpriced header', 1, 10)
            before = self.application_snapshot()
            self.actor('mgr_mike', f"CALL test_MixedEstimateDecision({record},'{target}');", error='VSM_FINAL_STATE_IMMUTABLE')
            self.assertEqual(self.application_snapshot(), before)

    def test_finalization_rechecks_totals_for_inconsistent_legacy_data(self):
        record = self.priced()
        # Deliberately corrupt only this private fixture, emulating legacy data.
        self.value('DROP TRIGGER trg_EstimateLineItem_Validate_bu;')
        with self.temporary_grants('mgr_mike', 'EstimateLineItem', 'UPDATE'):
            self.actor('mgr_mike', f'UPDATE EstimateLineItem SET Quantity=2,LineTotal=20 WHERE EstimateID={record};')
        before = self.application_snapshot()
        self.perform(record, 'Finalized', error='VSM_FINANCIAL_TOTAL_CONFLICT')
        self.assert_only_rejection_added(before)

    def test_concurrent_approval_and_line_mutations_never_change_approved_content(self):
        for operation in ('update', 'insert', 'delete'):
            record = self.priced('Pending Approval')
            barrier = threading.Barrier(2)
            statements = [f"CALL sp_DecideRepairEstimate({record},'Approved',NULL);", {
                'update': f"CALL sp_UpdateEstimateLineItem({record},1,'Repriced',2,10,NULL);",
                'insert': f"CALL sp_CreateEstimateLineItem({record},2,'Added',1,10,NULL);",
                'delete': f'CALL sp_DeleteEstimateLineItem({record},1,NULL);',
            }[operation]]
            def execute(item):
                index, statement = item
                user, password = ('mgr_mike','Manager#2026') if index == 0 else ('sa_amy','Advisor#2026')
                barrier.wait(timeout=10)
                return self.account_sql(user, password, f'USE `{self.database}`; '+statement, check=False)
            with ThreadPoolExecutor(max_workers=2) as pool:
                results = list(pool.map(execute, enumerate(statements)))
            self.assertEqual(sum(r.returncode == 0 for r in results), 1, [r.stdout+r.stderr for r in results])
            loser = next(r for r in results if r.returncode)
            self.assertRegex(loser.stderr, r'ERROR (54003|54007) \(45000\)')
            self.assertEqual(self.value("SELECT IF(Status='Approved',TotalAmount="
                '(SELECT COALESCE(SUM(LineTotal),0) FROM EstimateLineItem WHERE EstimateID=e.EstimateID),'
                f"Status='Pending Approval') FROM RepairEstimate e WHERE EstimateID={record};"), '1')
            self.assertEqual(self.value('SELECT COUNT(*) FROM OperationContext;'), '0')
            self.assertEqual(self.value('SELECT COUNT(*) FROM TemporalWriteContext;'), '0')
