"""Focused Step 4C invoice policy, finalization, and rollback regressions."""

from concurrent.futures import ThreadPoolExecutor
import threading

from actor_test_support import RegisteredActorMixin
from current_build_support import CurrentBuildTestCase
import test_procedure_operations as operations


class InvoiceWorkflowTests(RegisteredActorMixin, CurrentBuildTestCase):
    book = operations.ProcedureOperationTests.book

    def invoice(self, total=0):
        self.day = getattr(self, 'day', 149) + 1
        appointment = self.book(day=self.day)
        for status in ('Checked In', 'In Progress', 'Completed'):
            self.invoke('sp_SetServiceAppointmentStatus', appointment, status, None)
        return int(self.invoke('sp_CreateInvoice', appointment, self.value('SELECT UTC_DATE();'), total))

    def finalize(self, record, user='sa_amy', person=None, error=None):
        return self.invoke('sp_FinalizeInvoice', record, user=user, person=person, error=error)

    def reject(self, record, identifier, user='sa_amy'):
        before = self.application_snapshot()
        self.finalize(record, user=user, error=identifier)
        self.assert_only_rejection_added(before)
        self.assertEqual(self.value('SELECT COUNT(*) FROM OperationContext;'), '0')
        self.assertEqual(self.value('SELECT COUNT(*) FROM TemporalWriteContext;'), '0')

    def test_advisor_and_manager_finalization_keep_provenance_audit_and_immutability(self):
        for user, actor in [('sa_amy', 2), ('mgr_mike', 1)]:
            record = self.invoice()
            self.finalize(record, user=user)
            self.assertEqual(self.value('SELECT i.FinalizedByUserID,i.FinalizationDateTime<=UTC_TIMESTAMP(),'
                'a.UserID,a.SessionAccount,a.ContextID=h.HistoryContextID,e.ContextID=a.ContextID,'
                'h.HistoryUserID,e.ResponsibleUserID '
                'FROM Invoice i JOIN InvoiceHistory h ON h.InvoiceID=i.InvoiceID AND h.HistoryIsCurrent=1 '
                'JOIN TemporalEvent e ON e.EventID=h.HistoryStartEventID '
                "JOIN AuditLog a ON a.ContextID=h.HistoryContextID AND a.AffectedEntity='Invoice' AND a.AffectedRecordID=i.InvoiceID "
                f"AND a.Action='Finalize' WHERE i.InvoiceID={record};"),
                f'{actor}\t1\t{actor}\t{user}@localhost\t1\t1\t{actor}\t{actor}')
            self.value("UPDATE WorkflowState SET IsTerminal=0 WHERE EntityType='Invoice' AND Status='Finalized';")
            self.reject(record, 'VSM_FINAL_STATE_IMMUTABLE', user=user)

    def test_missing_edge_state_and_wrong_operation_key_fail_closed(self):
        record = self.invoice()
        self.value("DELETE FROM WorkflowTransitionRole WHERE EntityType='Invoice'; "
                   "DELETE FROM WorkflowTransition WHERE EntityType='Invoice';")
        self.reject(record, 'VSM_INVALID_TRANSITION')
        self.value("INSERT INTO WorkflowTransition(EntityType,FromStatus,ToStatus,ProcedureName) VALUES "
                   "('Invoice','Draft','Finalized','sp_UpdateInvoice'); "
                   "INSERT INTO WorkflowTransitionRole VALUES ('Invoice','Draft','Finalized','sp_UpdateInvoice','Service Advisor');")
        self.reject(record, 'VSM_INVALID_TRANSITION')
        self.value("DELETE FROM WorkflowTransitionRole WHERE EntityType='Invoice'; "
                   "DELETE FROM WorkflowTransition WHERE EntityType='Invoice';")
        for status in ('Finalized', 'Draft'):
            self.value(f"DELETE FROM WorkflowState WHERE EntityType='Invoice' AND Status='{status}';")
            self.reject(record, 'VSM_INVALID_TRANSITION')

    def test_transition_role_revocation_and_reason_policy_are_enforced(self):
        for user, role in [('sa_amy', 'Service Advisor'), ('mgr_mike', 'Manager')]:
            record = self.invoice()
            self.value("DELETE FROM WorkflowTransitionRole WHERE EntityType='Invoice' "
                       f"AND ProcedureName='sp_FinalizeInvoice' AND RoleType='{role}';")
            self.reject(record, 'VSM_OPERATION_DENIED', user=user)
            self.value("INSERT INTO WorkflowTransitionRole VALUES "
                       f"('Invoice','Draft','Finalized','sp_FinalizeInvoice','{role}');")
            self.finalize(record, user=user)
        record = self.invoice()
        self.value("UPDATE WorkflowTransition SET RequiresReason=1 WHERE EntityType='Invoice';")
        self.reject(record, 'VSM_REQUIRED_FIELD')

    def test_native_direct_dml_and_overbroad_technician_permissions_cannot_bypass_guards(self):
        record = self.invoice()
        self.finalize(record, user='tech_ben', error='ERROR 1370')
        self.admin_sql(f"GRANT EXECUTE ON PROCEDURE `{self.database}`.sp_FinalizeInvoice TO 'tech_ben'@'localhost';")
        self.finalize(record, user='tech_ben', error='VSM_OPERATION_DENIED')
        self.value("INSERT INTO RoleProcedurePermission(RoleType,ProcedureName) VALUES ('Technician','sp_FinalizeInvoice'); "
                   "INSERT INTO WorkflowTransitionRole VALUES ('Invoice','Draft','Finalized','sp_FinalizeInvoice','Technician');")
        self.reject(record, 'VSM_OPERATION_DENIED', user='tech_ben')
        self.actor('sa_amy', f"UPDATE Invoice SET Status='Finalized' WHERE InvoiceID={record};", error='ERROR 1142')
        self.actor('sa_amy', "CALL sp_ValidateWorkflowTransition('Invoice','Draft','Finalized',NULL);", error='ERROR 1370')
        self.admin_sql(f"GRANT EXECUTE ON PROCEDURE `{self.database}`.sp_ValidateWorkflowTransition TO 'sa_amy'@'localhost';")
        before = self.application_snapshot()
        with self.temporary_grants('sa_amy', 'Invoice', 'UPDATE'):
            self.actor('sa_amy', f"SET @app_user_id=1; UPDATE Invoice SET Status='Finalized' WHERE InvoiceID={record};", error='VSM_ACTOR_MISMATCH')
            self.actor('sa_amy', 'SET @app_user_id=2,@context_id=UUID(); '
                       f"UPDATE Invoice SET Status='Finalized' WHERE InvoiceID={record};", error='VSM_OPERATION_DENIED')
        self.actor('sa_amy', "SET @app_user_id=2,@context_id=UUID(); CALL sp_ValidateWorkflowTransition('Invoice','Draft','Finalized',NULL);",
                   error='VSM_OPERATION_DENIED')
        self.assertEqual(self.application_snapshot(), before)

    def test_totals_draft_noops_and_finalized_content_protection_remain(self):
        record = self.invoice(total=10)
        before = self.application_snapshot()
        self.invoke('sp_UpdateInvoice', record, self.value('SELECT UTC_DATE();'), 10)
        self.assertEqual(self.application_snapshot(), before)
        self.reject(record, 'VSM_FINANCIAL_TOTAL_CONFLICT')
        line = int(self.invoke('sp_CreateInvoiceLineItem', record, 'Labor', 1, 10).split('\t')[-1])
        self.finalize(record)
        self.invoke('sp_UpdateInvoice', record, self.value('SELECT UTC_DATE();'), 20, error='VSM_FINAL_STATE_IMMUTABLE')
        self.invoke('sp_UpdateInvoiceLineItem', line, 'Denied', 2, 10, error='VSM_FINAL_STATE_IMMUTABLE')
        self.invoke('sp_DeleteInvoiceLineItem', line, error='VSM_FINAL_STATE_IMMUTABLE')
        self.value("INSERT INTO WorkflowTransition(EntityType,FromStatus,ToStatus,ProcedureName) VALUES "
                   "('Invoice','Finalized','Draft','sp_FinalizeInvoice'); "
                   "INSERT INTO WorkflowTransitionRole VALUES ('Invoice','Finalized','Draft','sp_FinalizeInvoice','Manager');")
        with self.temporary_grants('mgr_mike', 'Invoice', 'UPDATE'):
            self.actor('mgr_mike', f"UPDATE Invoice SET Status='Draft' WHERE InvoiceID={record};", error='VSM_INVALID_TRANSITION')

    def test_policy_revalidation_and_late_history_failure_restore_all_data(self):
        record = self.invoice()
        self.value('CREATE TRIGGER test_InvoicePolicyFault BEFORE UPDATE ON Invoice FOR EACH ROW '
            'PRECEDES trg_Invoice_Provenance_bu DELETE FROM WorkflowTransitionRole '
            "WHERE EntityType='Invoice' AND ProcedureName='sp_FinalizeInvoice' AND RoleType='Service Advisor';")
        self.reject(record, 'VSM_OPERATION_DENIED')
        self.value('DROP TRIGGER test_InvoicePolicyFault;')
        self.value('CREATE TRIGGER test_InvoiceHistoryFault AFTER UPDATE ON Invoice FOR EACH ROW '
            "FOLLOWS trg_Invoice_History_au SIGNAL SQLSTATE '45000' SET MYSQL_ERRNO=59001,MESSAGE_TEXT='Late invoice failure';")
        self.reject(record, 'VSM_HISTORY_INCONSISTENT')
        self.value('DROP TRIGGER test_InvoiceHistoryFault;')
        self.finalize(record)

    def test_delegated_service_finalizes_as_the_verified_person(self):
        self.service()
        record = self.invoice()
        self.admin_sql(f"GRANT EXECUTE ON PROCEDURE `{self.database}`.sp_FinalizeInvoice TO 'role_test_service';")
        self.finalize(record, user='svc_test', person=2, error='VSM_DELEGATION_DENIED')
        self.value("INSERT INTO PrincipalDelegation(SessionAccount,UserID,ProcedureName) VALUES "
                   "('svc_test@localhost',2,'sp_FinalizeInvoice');")
        self.finalize(record, user='svc_test', person=2)
        self.assertEqual(self.value('SELECT FinalizedByUserID,HistoryUserID,HistorySessionAccount '
            f'FROM InvoiceHistory WHERE InvoiceID={record} AND HistoryIsCurrent=1;'), '2\t2\tsvc_test@localhost')

    def test_concurrent_finalization_and_line_changes_preserve_atomic_totals(self):
        for second in ('finalize', 'line'):
            record = self.invoice()
            barrier = threading.Barrier(2)
            calls = [('sa_amy', 'Advisor#2026', f'CALL sp_FinalizeInvoice({record},NULL);'),
                     ('mgr_mike', 'Manager#2026', f'CALL sp_FinalizeInvoice({record},NULL);') if second == 'finalize' else
                     ('sa_amy', 'Advisor#2026', f"CALL sp_CreateInvoiceLineItem({record},'Concurrent line',1,10,NULL);")]
            def execute(call):
                user, password, statement = call
                barrier.wait(timeout=10)
                return self.account_sql(user, password, f'USE `{self.database}`; '+statement, check=False)
            with ThreadPoolExecutor(max_workers=2) as pool:
                results = list(pool.map(execute, calls))
            self.assertEqual(sum(r.returncode == 0 for r in results), 1, [r.stdout+r.stderr for r in results])
            loser = next(r for r in results if r.returncode)
            self.assertRegex(loser.stderr, r'ERROR (54003|54007) \(45000\)')
            self.assertEqual(self.value('SELECT IF(Status=\'Finalized\',TotalAmount='
                '(SELECT COALESCE(SUM(LineTotal),0) FROM InvoiceLineItem WHERE InvoiceID=i.InvoiceID),Status=\'Draft\') '
                f'FROM Invoice i WHERE InvoiceID={record};'), '1')
            self.assertEqual(self.value('SELECT COUNT(*) FROM OperationContext;'), '0')
            self.assertEqual(self.value('SELECT COUNT(*) FROM TemporalWriteContext;'), '0')
