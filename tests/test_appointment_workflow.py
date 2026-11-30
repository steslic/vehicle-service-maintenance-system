"""Step 3: internal metadata validation within the appointment transaction."""

import json

from actor_test_support import RegisteredActorMixin
from current_build_support import CurrentBuildTestCase
from database import Session


class AppointmentWorkflowTests(RegisteredActorMixin, CurrentBuildTestCase):
    def appointment(self, status='Scheduled'):
        self.day = getattr(self, 'day', 200) + 1
        record = int(self.actor('sa_amy', 'CALL sp_CreateServiceAppointment(1,5,1,NULL,'
            f"TIMESTAMP(CURDATE()+INTERVAL {self.day} DAY,'08:00:00'),'Step 3 workflow',60);"))
        path = {
            'Scheduled': [], 'Checked In': ['Checked In'],
            'In Progress': ['Checked In', 'In Progress'],
            'Completed': ['Checked In', 'In Progress', 'Completed'],
            'Cancelled': ['Cancelled'], 'No Show': ['No Show'],
        }
        for target in path[status]:
            self.change(record, target)
        return record

    def change(self, record, status, reason=None, user='sa_amy', person=None, error=None):
        return self.invoke('sp_SetServiceAppointmentStatus', record, status, reason,
                           user=user, person=person, error=error)

    def reject(self, record, status, error, reason=None, user='sa_amy'):
        before = self.application_snapshot()
        self.change(record, status, reason, user=user, error=error)
        self.assert_only_rejection_added(before)
        self.assertEqual(self.value('SELECT COUNT(*) FROM OperationContext;'), '0')
        self.assertEqual(self.value('SELECT COUNT(*) FROM TemporalWriteContext;'), '0')
        self.assertEqual(self.value("SELECT TransactionOutcome FROM AuditLog WHERE Action='Rejected' "
                                    'ORDER BY AuditLogID DESC LIMIT 1;'), 'rolled_back')

    def remove_edge(self, source, target):
        where = (f"EntityType='ServiceAppointment' AND FromStatus='{source}' "
                 f"AND ToStatus='{target}' AND ProcedureName='sp_SetServiceAppointmentStatus'")
        self.value(f'DELETE FROM WorkflowTransitionRole WHERE {where}; '
                   f'DELETE FROM WorkflowTransition WHERE {where};')

    def test_all_seeded_edges_preserve_actor_audit_and_temporal_attribution(self):
        edges = [('Scheduled', 'Checked In'), ('Scheduled', 'Cancelled'),
                 ('Scheduled', 'No Show'), ('Checked In', 'In Progress'), ('In Progress', 'Completed')]
        for user, actor in [('sa_amy', 2), ('mgr_mike', 1)]:
            for source, target in edges:
                with self.subTest(user=user, source=source, target=target):
                    record = self.appointment(source)
                    before = int(self.value(f'SELECT COUNT(*) FROM ServiceAppointmentHistory WHERE AppointmentID={record};'))
                    self.change(record, target, 'Customer request' if target == 'Cancelled' else None, user=user)
                    self.assertEqual(self.value(f'SELECT Status FROM ServiceAppointment WHERE AppointmentID={record};'), target)
                    action = {'Cancelled': 'Cancel', 'Completed': 'Complete'}.get(target, 'Status Change')
                    self.assertEqual(self.value(
                        'SELECT a.UserID,a.SessionAccount,a.Action,a.ContextID=h.HistoryContextID,'
                        'a.ContextID=e.ContextID,e.ResponsibleUserID,h.HistoryUserID,'
                        'h.HistoryReason IS NULL,e.Reason IS NULL '
                        'FROM ServiceAppointmentHistory h JOIN TemporalEvent e ON e.EventID=h.HistoryStartEventID '
                        "JOIN AuditLog a ON a.ContextID=h.HistoryContextID AND a.AffectedEntity='ServiceAppointment' "
                        f'AND a.AffectedRecordID=h.AppointmentID WHERE h.AppointmentID={record} AND h.HistoryIsCurrent=1;'),
                        f'{actor}\t{user}@localhost\t{action}\t1\t1\t{actor}\t{actor}\t1\t1')
                    self.assertEqual(int(self.value(
                        f'SELECT COUNT(*) FROM ServiceAppointmentHistory WHERE AppointmentID={record};')), before + 1)
                    if target == 'Cancelled':
                        self.assertEqual(self.value('SELECT CancellationDate=UTC_DATE(),CancellationReason '
                            f'FROM ServiceAppointment WHERE AppointmentID={record};'), '1\tCustomer request')

    def test_forbidden_edges_and_terminal_requests_keep_existing_errors(self):
        allowed = {('Scheduled', 'Checked In'), ('Scheduled', 'Cancelled'), ('Scheduled', 'No Show'),
                   ('Checked In', 'In Progress'), ('In Progress', 'Completed')}
        states = ['Scheduled', 'Checked In', 'In Progress', 'Completed', 'Cancelled', 'No Show']
        for source in states:
            record = self.appointment(source)
            for target in states:
                if (source, target) in allowed or (source == target and source not in states[3:]):
                    continue
                with self.subTest(source=source, target=target):
                    error = 'VSM_FINAL_STATE_IMMUTABLE' if source in states[3:] else 'VSM_INVALID_TRANSITION'
                    self.reject(record, target, error)
            self.reject(record, None, 'VSM_INVALID_INDICATOR')
            self.reject(record, 'Unknown', 'VSM_INVALID_INDICATOR')

    def test_edge_revocation_and_operation_key_are_enforced(self):
        record = self.appointment()
        self.remove_edge('Scheduled', 'Checked In')
        self.reject(record, 'Checked In', 'VSM_INVALID_TRANSITION')
        self.value("INSERT INTO WorkflowTransition(EntityType,FromStatus,ToStatus,ProcedureName) VALUES "
            "('ServiceAppointment','Scheduled','Checked In','sp_UpdateServiceAppointment'); "
            "INSERT INTO WorkflowTransitionRole VALUES "
            "('ServiceAppointment','Scheduled','Checked In','sp_UpdateServiceAppointment','Service Advisor');")
        self.reject(record, 'Checked In', 'VSM_INVALID_TRANSITION')

    def test_transition_role_revocation_preserves_other_roles(self):
        record = self.appointment()
        self.value("DELETE FROM WorkflowTransitionRole WHERE EntityType='ServiceAppointment' "
            "AND FromStatus='Scheduled' AND ToStatus='Checked In' AND RoleType='Service Advisor';")
        self.reject(record, 'Checked In', 'VSM_OPERATION_DENIED')
        self.change(record, 'Checked In', user='mgr_mike')
        self.assertEqual(self.value(f'SELECT Status FROM ServiceAppointment WHERE AppointmentID={record};'), 'Checked In')

    def test_missing_source_or_target_state_fails_closed(self):
        record = self.appointment()
        for status in ('Checked In', 'Scheduled'):
            self.value("DELETE FROM WorkflowTransitionRole WHERE EntityType='ServiceAppointment' "
                f"AND (FromStatus='{status}' OR ToStatus='{status}'); "
                "DELETE FROM WorkflowTransition WHERE EntityType='ServiceAppointment' "
                f"AND (FromStatus='{status}' OR ToStatus='{status}'); "
                f"DELETE FROM WorkflowState WHERE EntityType='ServiceAppointment' AND Status='{status}';")
            self.reject(record, 'Checked In' if status == 'Checked In' else 'Scheduled', 'VSM_INVALID_TRANSITION')

    def test_terminal_metadata_is_enforced_and_cannot_reopen_closed_appointments(self):
        active = self.appointment('Checked In')
        closed = self.appointment('Completed')
        self.value("UPDATE WorkflowState SET IsTerminal=1 WHERE EntityType='ServiceAppointment' AND Status='Checked In';")
        self.reject(active, 'In Progress', 'VSM_FINAL_STATE_IMMUTABLE')
        self.reject(active, 'Checked In', 'VSM_FINAL_STATE_IMMUTABLE')
        self.value("UPDATE WorkflowState SET IsTerminal=0 WHERE EntityType='ServiceAppointment' AND Status='Completed'; "
            "INSERT INTO WorkflowTransition(EntityType,FromStatus,ToStatus,ProcedureName) VALUES "
            "('ServiceAppointment','Completed','Scheduled','sp_SetServiceAppointmentStatus'); "
            "INSERT INTO WorkflowTransitionRole VALUES "
            "('ServiceAppointment','Completed','Scheduled','sp_SetServiceAppointmentStatus','Service Advisor');")
        self.reject(closed, 'Scheduled', 'VSM_FINAL_STATE_IMMUTABLE')

    def test_metadata_reason_requirement_uses_existing_reason_parameter(self):
        record = self.appointment()
        self.value("UPDATE WorkflowTransition SET RequiresReason=1 WHERE EntityType='ServiceAppointment' "
            "AND FromStatus='Scheduled' AND ToStatus='Cancelled';")
        for reason in (None, '', '   '):
            self.reject(record, 'Cancelled', 'VSM_REQUIRED_FIELD', reason=reason)
        self.change(record, 'Cancelled', 'Customer requested cancellation')
        self.assertEqual(self.value('SELECT CancellationReason,CancellationDate=UTC_DATE() '
            f'FROM ServiceAppointment WHERE AppointmentID={record};'), 'Customer requested cancellation\t1')

    def test_authorized_noops_need_no_edge_and_keep_reason_only_edit_behavior(self):
        record = self.appointment()
        self.remove_edge('Scheduled', 'Checked In')
        before = self.application_snapshot()
        self.change(record, 'Scheduled')
        self.assertEqual(self.application_snapshot(), before)
        self.change(record, 'Scheduled', 'Existing reason-only behavior')
        self.assertEqual(self.value(f'SELECT CancellationReason FROM ServiceAppointment WHERE AppointmentID={record};'),
                         'Existing reason-only behavior')
        self.assertEqual(self.value("SELECT Action FROM AuditLog WHERE AffectedEntity='ServiceAppointment' "
            f'AND AffectedRecordID={record} ORDER BY AuditLogID DESC LIMIT 1;'), 'Update')
        self.change(record, 'Scheduled', person=1, error='VSM_ACTOR_MISMATCH')

    def test_native_entry_gates_and_procedure_role_entitlement_remain_required(self):
        record = self.appointment()
        for user in ('sa_amy', 'tech_ben', 'mgr_mike'):
            self.actor(user, "CALL sp_ValidateWorkflowTransition('ServiceAppointment','Scheduled','Checked In',NULL);",
                       error='ERROR 1370')
        self.change(record, 'Checked In', user='tech_ben', error='ERROR 1370')
        self.admin_sql(f"GRANT EXECUTE ON PROCEDURE `{self.database}`.sp_SetServiceAppointmentStatus TO 'tech_ben'@'localhost';")
        self.change(record, 'Checked In', user='tech_ben', error='VSM_OPERATION_DENIED')

    def test_direct_dml_and_accidental_helper_grants_cannot_forge_operation_context(self):
        record = self.appointment()
        self.actor('sa_amy', f"UPDATE ServiceAppointment SET Status='Checked In' WHERE AppointmentID={record};", error='ERROR 1142')
        self.admin_sql(f"GRANT EXECUTE ON PROCEDURE `{self.database}`.sp_ValidateWorkflowTransition TO 'sa_amy'@'localhost';")
        before = self.application_snapshot()
        with self.temporary_grants('sa_amy', 'ServiceAppointment', 'UPDATE'):
            self.actor('sa_amy', "SET @app_user_id=2,@context_id=UUID(); "
                f"UPDATE ServiceAppointment SET Status='Checked In' WHERE AppointmentID={record};", error='VSM_OPERATION_DENIED')
        for entity in ('ServiceAppointment', 'Repair', 'RepairEstimate', 'Invoice'):
            self.actor('sa_amy', "SET @app_user_id=2,@context_id=UUID(); "
                f"CALL sp_ValidateWorkflowTransition('{entity}','Scheduled','Checked In',NULL);", error='VSM_OPERATION_DENIED')
        self.actor('sa_amy', "INSERT INTO OperationContext(ConnectionID,SessionAccount,UserID,ProcedureName,ContextID) VALUES(CONNECTION_ID(),USER(),2,'sp_SetServiceAppointmentStatus',UUID());",
                   error='ERROR 1142')
        self.assertEqual(self.application_snapshot(), before)

    def test_delegated_service_is_verified_for_the_public_operation(self):
        self.service()
        record = self.appointment()
        self.admin_sql(f"GRANT EXECUTE ON PROCEDURE `{self.database}`.sp_SetServiceAppointmentStatus TO 'role_test_service';")
        self.change(record, 'Checked In', user='svc_test', person=2, error='VSM_DELEGATION_DENIED')
        self.value("INSERT INTO PrincipalDelegation(SessionAccount,UserID,ProcedureName) "
                   "VALUES('svc_test@localhost',2,'sp_SetServiceAppointmentStatus');")
        self.change(record, 'Checked In', user='svc_test', person=2)
        self.assertEqual(self.value('SELECT HistoryUserID,HistorySessionAccount,HistoryContextID IS NOT NULL '
            f'FROM ServiceAppointmentHistory WHERE AppointmentID={record} AND HistoryIsCurrent=1;'), '2\tsvc_test@localhost\t1')
        self.change(record, 'In Progress', user='svc_test', person=None, error='VSM_DELEGATION_DENIED')

    def test_metadata_cannot_bypass_existing_stage_and_unfinished_repair_guards(self):
        record = self.appointment()
        self.value("INSERT INTO WorkflowTransition(EntityType,FromStatus,ToStatus,ProcedureName) VALUES "
            "('ServiceAppointment','Scheduled','Completed','sp_SetServiceAppointmentStatus'); "
            "INSERT INTO WorkflowTransitionRole VALUES "
            "('ServiceAppointment','Scheduled','Completed','sp_SetServiceAppointmentStatus','Service Advisor');")
        self.reject(record, 'Completed', 'VSM_INVALID_TRANSITION')
        self.change(record, 'Checked In')
        self.change(record, 'In Progress')
        repair = int(self.invoke('sp_CreateRepair', record, self.value('SELECT UTC_TIMESTAMP();'),
                                 'Diagnostic', 'Unfinished work', 1))
        self.reject(record, 'Completed', 'VSM_RELATED_STATE_CONFLICT')
        self.invoke('sp_SetRepairStatus', repair, 'Cancelled', user='mgr_mike')
        self.change(record, 'Completed')

    def test_late_history_failure_rolls_back_transition_audit_history_and_context(self):
        record = self.appointment()
        self.value('CREATE TRIGGER test_AppointmentLateFailure AFTER UPDATE ON ServiceAppointment '
            "FOR EACH ROW FOLLOWS trg_ServiceAppointment_History_au SIGNAL SQLSTATE '45000' "
            "SET MYSQL_ERRNO=59001,MESSAGE_TEXT='Injected late appointment failure';")
        self.reject(record, 'Checked In', 'VSM_HISTORY_INCONSISTENT')
        self.assertEqual(self.value("SELECT ErrorNumber,ErrorSQLSTATE FROM AuditLog WHERE Action='Rejected' "
                                    'ORDER BY AuditLogID DESC LIMIT 1;'), '59001\t45000')
        self.value('DROP TRIGGER test_AppointmentLateFailure;')
        self.change(record, 'Checked In')

    def test_internal_validator_never_commits_or_rolls_back_its_callers_transaction(self):
        # A private test definer installs exactly the context normally owned by
        # the public procedure. The real actor remains the registered advisor.
        self.value('CREATE TABLE WorkflowTransactionProbe(ID INT PRIMARY KEY);')
        self.sql(f"""USE `{self.database}`;
DELIMITER //
CREATE PROCEDURE test_WorkflowTransactionOwner(IN p_Entity VARCHAR(30), IN p_Source VARCHAR(20),
                                             IN p_Target VARCHAR(20), IN p_Operation VARCHAR(64))
SQL SECURITY DEFINER
BEGIN
    DECLARE v_Error INT DEFAULT 0;
    DECLARE v_Actor INT;
    DECLARE v_Reason VARCHAR(500);
    SELECT UserID INTO v_Actor FROM UserAccount WHERE BINARY Username=BINARY SUBSTRING_INDEX(USER(),'@',1);
    START TRANSACTION;
    INSERT INTO WorkflowTransactionProbe VALUES(1);
    SET v_Reason=IF(p_Operation='sp_OverrideRepairCompletion','Verified override',NULL);
    INSERT INTO OperationContext(ConnectionID,SessionAccount,UserID,ProcedureName,ContextID,Reason)
    VALUES(CONNECTION_ID(),USER(),v_Actor,p_Operation,UUID(),v_Reason);
    BEGIN
        DECLARE CONTINUE HANDLER FOR SQLEXCEPTION GET DIAGNOSTICS CONDITION 1 v_Error=MYSQL_ERRNO;
        CALL sp_ValidateWorkflowTransition(p_Entity,p_Source,p_Target,v_Reason);
    END;
    SELECT JSON_ARRAY(v_Error,(SELECT COUNT(*) FROM WorkflowTransactionProbe),
                      (SELECT COUNT(*) FROM OperationContext));
    ROLLBACK;
    SELECT JSON_ARRAY((SELECT COUNT(*) FROM WorkflowTransactionProbe),
                      (SELECT COUNT(*) FROM OperationContext));
END //
DELIMITER ;
""")
        for user in ('sa_amy', 'tech_ben', 'mgr_mike'):
            self.admin_sql(f"GRANT EXECUTE ON PROCEDURE `{self.database}`.test_WorkflowTransactionOwner TO '{user}'@'localhost';")
        cases = [
            ('sa_amy', 'ServiceAppointment', 'Scheduled', 'Checked In', 'sp_SetServiceAppointmentStatus', 0),
            ('sa_amy', 'ServiceAppointment', 'Scheduled', 'Completed', 'sp_SetServiceAppointmentStatus', 54002),
            ('sa_amy', 'Repair', 'Open', 'In Progress', 'sp_SetServiceAppointmentStatus', 52006),
            ('tech_ben', 'Repair', 'Open', 'In Progress', 'sp_SetRepairStatus', 0),
            ('tech_ben', 'Repair', 'Open', 'Open', 'sp_SetRepairStatus', 0),
            ('tech_ben', 'Repair', 'In Progress', 'Open', 'sp_SetRepairStatus', 54002),
            ('tech_ben', 'Repair', 'In Progress', 'Completed', 'sp_SetRepairStatus', 52010),
            ('tech_ben', 'Repair', 'In Progress', 'Completed', 'sp_CompleteRepair', 0),
            ('mgr_mike', 'Repair', 'In Progress', 'Completed', 'sp_OverrideRepairCompletion', 0),
            ('mgr_mike', 'Repair', 'Open', 'Completed', 'sp_OverrideRepairCompletion', 54005),
            ('mgr_mike', 'Repair', 'Completed', 'Completed', 'sp_OverrideRepairCompletion', 54003),
            ('mgr_mike', 'Repair', 'In Progress', 'Cancelled', 'sp_OverrideRepairCompletion', 54002),
            ('tech_ben', 'Repair', 'In Progress', 'Completed', 'sp_OverrideRepairCompletion', 52006),
            ('mgr_mike', 'Repair', 'In Progress', 'Completed', 'sp_SetRepairStatus', 52010),
            ('tech_ben', 'Repair', 'Completed', 'Completed', 'sp_CompleteRepair', 54005),
            ('tech_ben', 'RepairEstimate', 'Draft', 'Pending Approval', 'sp_CompleteRepair', 52006),
            ('sa_amy', 'RepairEstimate', 'Draft', 'Pending Approval', 'sp_SubmitRepairEstimate', 0),
            ('sa_amy', 'RepairEstimate', 'Pending Approval', 'Pending Approval', 'sp_SubmitRepairEstimate', 0),
            ('sa_amy', 'RepairEstimate', 'Draft', 'Approved', 'sp_SubmitRepairEstimate', 54002),
            ('mgr_mike', 'RepairEstimate', 'Pending Approval', 'Approved', 'sp_DecideRepairEstimate', 0),
            ('mgr_mike', 'RepairEstimate', 'Approved', 'Approved', 'sp_DecideRepairEstimate', 0),
            ('mgr_mike', 'RepairEstimate', 'Rejected', 'Rejected', 'sp_DecideRepairEstimate', 0),
            ('sa_amy', 'RepairEstimate', 'Pending Approval', 'Expired', 'sp_ExpireRepairEstimate', 0),
            ('sa_amy', 'RepairEstimate', 'Expired', 'Expired', 'sp_ExpireRepairEstimate', 0),
            ('sa_amy', 'RepairEstimate', 'Approved', 'Finalized', 'sp_FinalizeRepairEstimate', 0),
            ('sa_amy', 'RepairEstimate', 'Finalized', 'Finalized', 'sp_FinalizeRepairEstimate', 54003),
            ('sa_amy', 'Invoice', 'Draft', 'Finalized', 'sp_FinalizeRepairEstimate', 52006),
            ('sa_amy', 'Invoice', 'Draft', 'Finalized', 'sp_FinalizeInvoice', 0),
            ('mgr_mike', 'Invoice', 'Draft', 'Finalized', 'sp_FinalizeInvoice', 0),
            ('sa_amy', 'Invoice', 'Finalized', 'Finalized', 'sp_FinalizeInvoice', 54003),
            ('sa_amy', 'Invoice', 'Draft', 'Draft', 'sp_FinalizeInvoice', 54002),
            ('sa_amy', 'RepairEstimate', 'Approved', 'Finalized', 'sp_FinalizeInvoice', 52006),
        ]
        for user, entity, source, target, operation, error in cases:
            with self.subTest(entity=entity, source=source, target=target, operation=operation):
                rows = self.actor(user, f"CALL test_WorkflowTransactionOwner('{entity}','{source}','{target}','{operation}');").splitlines()
                self.assertEqual([json.loads(row) for row in rows], [[error, 1, 1], [0, 0]])

    def test_public_operation_still_waits_for_its_appointment_row_lock(self):
        record = self.appointment()
        class Log:
            def write(self, message):
                pass
        command = [self.mysql, '--no-defaults', '--protocol=SOCKET', f'--socket={self.socket}',
                   '--user=vsm_developer', '--batch', '--raw', '--skip-column-names', '--skip-force', '--unbuffered']
        with Session(command, self.build_env(), Log()) as blocker:
            blocker.run(f'USE `{self.database}`; START TRANSACTION; '
                        f'SELECT AppointmentID FROM ServiceAppointment WHERE AppointmentID={record} FOR UPDATE;')
            before = self.application_snapshot()
            self.actor('sa_amy', f'SET innodb_lock_wait_timeout=1; CALL sp_SetServiceAppointmentStatus({record},'
                       "'Checked In',NULL,NULL);", error='ERROR 1205')
            self.assert_only_rejection_added(before)
            blocker.run('ROLLBACK;')
        self.assertEqual(self.value("SELECT ErrorNumber,ErrorSQLSTATE,TransactionOutcome FROM AuditLog "
                                    "WHERE Action='Rejected' ORDER BY AuditLogID DESC LIMIT 1;"), '1205\tHY000\trolled_back')
        self.change(record, 'Checked In')
