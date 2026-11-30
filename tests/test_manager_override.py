"""W4: a reasoned, manager-only, inventory-free repair completion operation."""

from actor_test_support import RegisteredActorMixin
from current_build_support import CurrentBuildTestCase
import test_repair_financial_concurrency as concurrency


class ManagerOverrideTests(RegisteredActorMixin, CurrentBuildTestCase):
    appointment = concurrency.RepairFinancialConcurrencyTests.appointment
    repair = concurrency.RepairFinancialConcurrencyTests.repair
    race = concurrency.RepairFinancialConcurrencyTests.race
    install_pause = concurrency.RepairFinancialConcurrencyTests.install_pause
    paused = concurrency.RepairFinancialConcurrencyTests.paused
    finish = concurrency.RepairFinancialConcurrencyTests.finish
    assert_clean = concurrency.RepairFinancialConcurrencyTests.assert_clean

    def override(self, record, reason='Supervisor verified completion', **kwargs):
        return self.invoke('sp_OverrideRepairCompletion', record, reason, user=kwargs.pop('user', 'mgr_mike'), **kwargs)

    def reject(self, record, reason, identifier, **kwargs):
        before = self.application_snapshot()
        self.override(record, reason, error=identifier, **kwargs)
        self.assert_only_rejection_added(before)
        self.assert_clean()

    def test_success_records_one_reason_and_manager_context_without_inventory_changes(self):
        _, record = self.repair()
        before = self.application_snapshot()
        self.override(record, '  Supervisor verified completion  ')
        after = self.application_snapshot()
        for table in ('Part','PartHistory','PartsUsage','PartsUsageHistory'):
            self.assertEqual(after[table], before[table])
        self.assertEqual(self.value('SELECT r.Status,r.CompletedByTechnicianID,'
            "JSON_UNQUOTE(JSON_EXTRACT(a.NewValue,'$.CompletionMode'))='Manager Override',"
            "JSON_UNQUOTE(JSON_EXTRACT(a.NewValue,'$.Reason'))='Supervisor verified completion',"
            'h.HistoryReason=e.Reason,h.HistoryReason=p.HistoryCloseReason,'
            'a.ContextID=h.HistoryContextID,a.ContextID=e.ContextID,a.ContextID=p.HistoryClosedContextID,'
            'a.UserID,h.HistoryUserID,e.ResponsibleUserID,a.SessionAccount,h.HistorySessionAccount '
            'FROM Repair r JOIN RepairHistory h ON h.RepairID=r.RepairID AND h.HistoryIsCurrent=1 '
            'JOIN TemporalEvent e ON e.EventID=h.HistoryStartEventID '
            'JOIN RepairHistory p ON p.HistoryEndEventID=e.EventID '
            "JOIN AuditLog a ON a.ContextID=e.ContextID AND a.AffectedEntity='Repair' AND a.Action='Complete' "
            f'WHERE r.RepairID={record};'),
            'Completed\t1\t1\t1\t1\t1\t1\t1\t1\t1\t1\t1\tmgr_mike@localhost\tmgr_mike@localhost')
        self.assertEqual(self.value(f'SELECT COUNT(*) FROM RepairHistory WHERE RepairID={record};'), '3')
        self.assert_clean()

    def test_null_empty_and_whitespace_reasons_are_rejected_even_if_policy_is_weakened(self):
        _, record = self.repair()
        self.value("UPDATE WorkflowTransition SET RequiresReason=0 WHERE ProcedureName='sp_OverrideRepairCompletion';")
        for reason in (None, '', '   ', '\t\n', '\r\n '):
            with self.subTest(reason=reason):
                self.reject(record, reason, 'VSM_REQUIRED_FIELD')
        self.override(record, 'x'*500)
        self.assertEqual(self.value(f'SELECT CHAR_LENGTH(HistoryReason) FROM RepairHistory WHERE RepairID={record} AND HistoryIsCurrent=1;'), '500')

    def test_native_and_application_permissions_cannot_grant_nonmanagers_override_authority(self):
        _, record = self.repair()
        for user, role in [('sa_amy','Service Advisor'), ('tech_ben','Technician')]:
            self.override(record, user=user, error='ERROR 1370')
            self.admin_sql(f"GRANT EXECUTE ON PROCEDURE `{self.database}`.sp_OverrideRepairCompletion TO '{user}'@'localhost';")
            self.reject(record, 'Verified', 'VSM_OPERATION_DENIED', user=user)
            self.value("INSERT INTO RoleProcedurePermission(RoleType,ProcedureName) VALUES "
                f"('{role}','sp_OverrideRepairCompletion');")
            self.value("INSERT INTO WorkflowTransitionRole(EntityType,FromStatus,ToStatus,ProcedureName,RoleType) "
                f"VALUES('Repair','In Progress','Completed','sp_OverrideRepairCompletion','{role}');")
            self.reject(record, 'Verified', 'VSM_OPERATION_DENIED', user=user)
        self.reject(record, 'Verified', 'VSM_ACTOR_MISMATCH', person=2)

    def test_current_repair_state_and_terminal_refusals_are_preserved(self):
        parent = self.appointment()
        opened = int(self.invoke('sp_CreateRepair', parent, self.value('SELECT UTC_TIMESTAMP();'), 'Diagnostic', 'Open work', 1))
        self.reject(opened, 'Verified', 'VSM_RELATED_STATE_CONFLICT')
        self.invoke('sp_SetRepairStatus', opened, 'Cancelled', user='mgr_mike')
        self.reject(opened, 'Verified', 'VSM_FINAL_STATE_IMMUTABLE')
        _, completed = self.repair(401)
        self.override(completed)
        self.reject(completed, 'Repeat', 'VSM_FINAL_STATE_IMMUTABLE')
        self.reject(999999, 'Verified', 'VSM_RECORD_NOT_FOUND')

    def test_scheduled_and_checked_in_parents_cannot_be_overridden(self):
        for day, status in [(400,'Scheduled'),(401,'Checked In')]:
            parent = self.appointment(day, status='Scheduled')
            if status == 'Checked In':
                self.invoke('sp_SetServiceAppointmentStatus', parent, status, None)
            record = int(self.invoke('sp_CreateRepair', parent, self.value('SELECT UTC_TIMESTAMP();'), 'Diagnostic', 'Early work', 1))
            self.invoke('sp_SetRepairStatus', record, 'In Progress', user='mgr_mike')
            self.reject(record, 'Verified', 'VSM_RELATED_STATE_CONFLICT')

    def test_closed_parent_is_rejected_even_for_inconsistent_legacy_work(self):
        parent, record = self.repair()
        # Corrupt only this private fixture to reach an otherwise prohibited state.
        self.value('DROP TRIGGER trg_ServiceAppointment_Status_Validate_bu;')
        self.invoke('sp_SetServiceAppointmentStatus', parent, 'Completed', None)
        self.reject(record, 'Verified', 'VSM_RELATED_STATE_CONFLICT')

    def test_metadata_state_edge_and_role_revocations_fail_closed(self):
        _, record = self.repair()
        self.value("DELETE FROM WorkflowTransitionRole WHERE ProcedureName='sp_OverrideRepairCompletion';")
        self.reject(record, 'Verified', 'VSM_OPERATION_DENIED')
        self.value("DELETE FROM WorkflowTransition WHERE ProcedureName='sp_OverrideRepairCompletion';")
        self.reject(record, 'Verified', 'VSM_INVALID_TRANSITION')
        self.value("DELETE FROM WorkflowTransitionRole WHERE EntityType='Repair' AND ToStatus='Completed'; "
                   "DELETE FROM WorkflowTransition WHERE EntityType='Repair' AND ToStatus='Completed'; "
                   "DELETE FROM WorkflowState WHERE EntityType='Repair' AND Status='Completed';")
        self.reject(record, 'Verified', 'VSM_INVALID_TRANSITION')

    def test_policy_cannot_enable_generic_completion_or_skip_the_source_state(self):
        _, active = self.repair()
        self.value("INSERT INTO WorkflowTransition(EntityType,FromStatus,ToStatus,ProcedureName,RequiresReason) "
                   "VALUES('Repair','In Progress','Completed','sp_SetRepairStatus',0);")
        for role in ('Manager','Technician'):
            self.value("INSERT INTO WorkflowTransitionRole(EntityType,FromStatus,ToStatus,ProcedureName,RoleType) "
                f"VALUES('Repair','In Progress','Completed','sp_SetRepairStatus','{role}');")
        for user in ('mgr_mike','tech_ben'):
            before = self.application_snapshot()
            self.invoke('sp_SetRepairStatus', active, 'Completed', user=user, error='VSM_COMPLETION_ENTRY_REQUIRED')
            self.assert_only_rejection_added(before)
        parent = self.appointment(401)
        opened = int(self.invoke('sp_CreateRepair', parent, self.value('SELECT UTC_TIMESTAMP();'), 'Diagnostic', 'Open work', 1))
        self.value("INSERT INTO WorkflowTransition(EntityType,FromStatus,ToStatus,ProcedureName,RequiresReason) "
                   "VALUES('Repair','Open','Completed','sp_OverrideRepairCompletion',1); "
                   "INSERT INTO WorkflowTransitionRole(EntityType,FromStatus,ToStatus,ProcedureName,RoleType) "
                   "VALUES('Repair','Open','Completed','sp_OverrideRepairCompletion','Manager');")
        self.reject(opened, 'Verified', 'VSM_RELATED_STATE_CONFLICT')

    def test_direct_sql_helper_calls_and_session_variables_cannot_forge_an_override(self):
        _, record = self.repair()
        self.admin_sql(f"GRANT EXECUTE ON PROCEDURE `{self.database}`.sp_ValidateWorkflowTransition TO 'mgr_mike'@'localhost';")
        before = self.application_snapshot()
        with self.temporary_grants('mgr_mike','Repair','UPDATE'):
            self.actor('mgr_mike', 'SET @app_user_id=1,@adj_reason=\'Forged\',@override_reason=\'Forged\',@context_id=UUID(); '
                f"UPDATE Repair SET Status='Completed' WHERE RepairID={record};", 'VSM_COMPLETION_ENTRY_REQUIRED')
        self.actor('mgr_mike', "CALL sp_ValidateWorkflowTransition('Repair','In Progress','Completed','Forged');", 'VSM_OPERATION_DENIED')
        self.actor('mgr_mike', "INSERT INTO OperationContext(ConnectionID,SessionAccount,UserID,ProcedureName,ContextID,Reason) "
            "VALUES(CONNECTION_ID(),USER(),1,'sp_OverrideRepairCompletion',UUID(),'Forged');", 'ERROR 1142')
        self.assertEqual(self.application_snapshot(), before)

    def test_validator_requires_protected_reason_and_manager_without_owning_a_transaction(self):
        self.value('CREATE TABLE test_OverrideProbe(ID INT PRIMARY KEY);')
        self.sql(f"""USE `{self.database}`;
DELIMITER //
CREATE PROCEDURE test_OverrideValidator(IN p_Reason VARCHAR(500), IN p_ContextReason VARCHAR(500),
                                      IN p_Target VARCHAR(20))
SQL SECURITY DEFINER
BEGIN
    DECLARE v_Error INT DEFAULT 0;
    DECLARE v_Actor INT;
    SELECT UserID INTO v_Actor FROM UserAccount WHERE BINARY Username=BINARY SUBSTRING_INDEX(USER(),'@',1);
    START TRANSACTION;
    INSERT INTO test_OverrideProbe VALUES(1);
    INSERT INTO OperationContext(ConnectionID,SessionAccount,UserID,ProcedureName,ContextID,Reason)
    VALUES(CONNECTION_ID(),USER(),v_Actor,'sp_OverrideRepairCompletion',UUID(),p_ContextReason);
    BEGIN
        DECLARE CONTINUE HANDLER FOR SQLEXCEPTION GET DIAGNOSTICS CONDITION 1 v_Error=MYSQL_ERRNO;
        CALL sp_ValidateWorkflowTransition('Repair','In Progress',p_Target,p_Reason);
    END;
    SELECT v_Error,(SELECT COUNT(*) FROM test_OverrideProbe),(SELECT COUNT(*) FROM OperationContext);
    ROLLBACK;
END //
DELIMITER ;
""")
        self.value("INSERT INTO RoleProcedurePermission(RoleType,ProcedureName) VALUES('Technician','sp_OverrideRepairCompletion'); "
            "INSERT INTO WorkflowTransitionRole(EntityType,FromStatus,ToStatus,ProcedureName,RoleType) "
            "VALUES('Repair','In Progress','Completed','sp_OverrideRepairCompletion','Technician'); "
            "UPDATE WorkflowTransition SET RequiresReason=0 WHERE ProcedureName='sp_OverrideRepairCompletion';")
        for user in ('mgr_mike','tech_ben'):
            self.admin_sql(f"GRANT EXECUTE ON PROCEDURE `{self.database}`.test_OverrideValidator TO '{user}'@'localhost';")
        for user, reason, protected, target, code in [
            ('mgr_mike', "'Verified'", "'Verified'", 'Completed', 0),
            ('mgr_mike', "'Verified'", 'NULL', 'Completed', 51004),
            ('mgr_mike', "'Verified'", "' '", 'Completed', 51004),
            ('mgr_mike', "'verified'", "'Verified'", 'Completed', 52006),
            ('mgr_mike', "'Verified'", "'Verified'", 'Cancelled', 54002),
            ('tech_ben', "'Verified'", "'Verified'", 'Completed', 52006),
        ]:
            self.assertEqual(self.actor(user,f"CALL test_OverrideValidator({reason},{protected},'{target}');"), f'{code}\t1\t1')
            self.assertEqual(self.value('SELECT COUNT(*) FROM test_OverrideProbe;'),'0')
            self.assert_clean()

    def test_parent_is_locked_before_the_repair(self):
        parent, record = self.repair()
        self.install_pause('sp_OverrideRepairCompletion', '    SELECT TechnicianID, Status INTO v_AssignedTechnicianID, v_AppointmentStatus')
        with self.paused(f"CALL sp_OverrideRepairCompletion({record},'Verified',NULL);") as (blocker, caller):
            blocker.run('SET innodb_lock_wait_timeout=1; '
                        f'SELECT AppointmentID FROM ServiceAppointment WHERE AppointmentID={parent} FOR UPDATE;')
            self.assertEqual(blocker.run(f'SELECT RepairID FROM Repair WHERE RepairID={record} FOR UPDATE;'), str(record))
            self.finish(blocker, caller)
        self.assert_clean()

    def test_stale_assignment_requires_a_fresh_retry_and_keeps_technician_attribution(self):
        parent, record = self.repair()
        self.install_pause('sp_OverrideRepairCompletion', '    SELECT VehicleID, TechnicianID INTO v_VehicleID, v_ObservedTechnicianID')
        with self.paused(f"CALL sp_OverrideRepairCompletion({record},'Verified',NULL);") as (blocker, caller):
            when = self.value(f'SELECT AppointmentDateTime FROM ServiceAppointment WHERE AppointmentID={parent};')
            self.invoke('sp_UpdateServiceAppointment', parent, 2, when, 'Reassigned', 60)
            before = self.application_snapshot()
            self.finish(blocker, caller, error=54005)
            self.assert_only_rejection_added(before)
        self.override(record)
        self.assertEqual(self.value(f'SELECT CompletedByTechnicianID FROM Repair WHERE RepairID={record};'), '2')

    def test_override_races_have_one_terminal_decision_and_no_invented_stock_usage(self):
        for day, other in [(400,'override'),(401,'complete'),(402,'cancel')]:
            _, record = self.repair(day)
            stock = int(self.value('SELECT QuantityOnHand FROM Part WHERE PartID=1;'))
            versions = int(self.value(f'SELECT COUNT(*) FROM RepairHistory WHERE RepairID={record};'))
            first = f"CALL sp_OverrideRepairCompletion({record},'Supervisor decision',NULL);"
            second = {'override': first, 'complete': f"CALL sp_CompleteRepair({record},1,NULL,'[{{\"partId\":1,\"qty\":1}}]');",
                      'cancel': f"CALL sp_SetRepairStatus({record},'Cancelled',NULL);"}[other]
            results = self.race([first,second])
            self.assertEqual(sum(r.returncode == 0 for r in results), 1, [r.stdout+r.stderr for r in results])
            self.assertRegex(next(r for r in results if r.returncode).stderr, r'ERROR (54003|54005) \(45000\)')
            used = int(self.value(f'SELECT COALESCE(SUM(QuantityUsed),0) FROM PartsUsage WHERE RepairID={record};'))
            self.assertIn(used,(0,1))
            if other != 'complete': self.assertEqual(used,0)
            self.assertEqual(int(self.value('SELECT QuantityOnHand FROM Part WHERE PartID=1;')),stock-used)
            self.assertEqual(int(self.value(f'SELECT COUNT(*) FROM RepairHistory WHERE RepairID={record};')),versions+1)
            self.assert_clean()

    def test_late_failure_rolls_back_reason_state_audit_and_history_and_reason_does_not_leak(self):
        _, record = self.repair()
        self.value('CREATE TRIGGER test_OverrideLateFailure AFTER UPDATE ON Repair '
            "FOR EACH ROW FOLLOWS trg_Repair_History_au SIGNAL SQLSTATE '45000' "
            "SET MYSQL_ERRNO=59001,MESSAGE_TEXT='Injected override failure';")
        self.reject(record, 'Rolled-back reason', 'VSM_HISTORY_INCONSISTENT')
        self.value('DROP TRIGGER test_OverrideLateFailure;')
        _, normal = self.repair(401)
        self.actor('mgr_mike', f"CALL sp_OverrideRepairCompletion({record},'Committed reason',NULL); "
                   f'CALL sp_CompleteRepair({normal},1,NULL,NULL);')
        self.assertEqual(self.value(f'SELECT HistoryReason IS NULL FROM RepairHistory WHERE RepairID={normal} AND HistoryIsCurrent=1;'), '1')
        self.assertEqual(self.value("SELECT JSON_CONTAINS_PATH(NewValue,'one','$.Reason') FROM AuditLog "
            f"WHERE AffectedEntity='Repair' AND AffectedRecordID={normal} AND Action='Complete';"), '0')
        self.assert_clean()

    def test_resource_timeout_keeps_native_diagnostics_and_clears_protected_reason(self):
        _, record = self.repair()
        before = self.application_snapshot()
        with self.schema_session() as blocker:
            blocker.run('START TRANSACTION; SELECT TechnicianID FROM Technician WHERE TechnicianID=1 FOR UPDATE;')
            self.actor('mgr_mike', f"SET innodb_lock_wait_timeout=1; CALL sp_OverrideRepairCompletion({record},'Blocked reason',NULL);", 'ERROR 1205')
            blocker.run('ROLLBACK;')
        self.assert_only_rejection_added(before)
        self.assertEqual(self.value("SELECT ErrorNumber,ErrorSQLSTATE,TransactionOutcome FROM AuditLog "
            "WHERE Action='Rejected' ORDER BY AuditLogID DESC LIMIT 1;"),'1205\tHY000\trolled_back')
        self.override(record,'Fresh reason')
        self.assert_clean()

    def test_delegated_service_records_the_verified_manager_and_real_session(self):
        _, record = self.repair()
        self.service()
        self.admin_sql(f"GRANT EXECUTE ON PROCEDURE `{self.database}`.sp_OverrideRepairCompletion TO 'role_test_service';")
        self.reject(record,'Delegated','VSM_DELEGATION_DENIED',user='svc_test',person=1)
        self.value("INSERT INTO PrincipalDelegation(SessionAccount,UserID,ProcedureName) "
                   "VALUES('svc_test@localhost',1,'sp_OverrideRepairCompletion');")
        self.override(record,'Delegated manager decision',user='svc_test',person=1)
        self.assertEqual(self.value(f'SELECT HistoryUserID,HistorySessionAccount,HistoryReason FROM RepairHistory '
            f'WHERE RepairID={record} AND HistoryIsCurrent=1;'),'1\tsvc_test@localhost\tDelegated manager decision')
        self.assert_clean()
