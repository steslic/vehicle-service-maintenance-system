"""Reference, identity, and provenance regressions on the current procedure-only schema."""

import mysql_test_support as support
from actor_test_support import RegisteredActorMixin


class ReferenceIdentityTests(RegisteredActorMixin, support.DisposableMySQLTestCase):
    def test_catalog_covers_existing_domains_and_ordered_dropdowns(self):
        domains = self.scalar(f"SELECT DISTINCT IndicatorName FROM `{self.database}`.IndicatorValue ORDER BY IndicatorName;")
        for domain in ("appointment_status", "repair_status", "estimate_status", "invoice_status", "repair_type",
                       "user_role", "active_status", "audit_action", "audit_entity", "principal_type", "procedure_name"):
            self.assertIn(domain, domains.splitlines())
        result = self.actor("sa_amy", "CALL sp_ListIndicatorValues('appointment_status');")
        self.assertEqual([line.split("\t")[1] for line in result.splitlines()],
                         ["Scheduled", "Checked In", "In Progress", "Completed", "Cancelled", "No Show"])
        self.actor("tech_ben", "CALL sp_ListIndicatorValues('missing_domain');", 'VSM_UNKNOWN_INDICATOR')

    def test_insert_adds_a_legal_repair_type_without_code_changes(self):
        before = self.actor("sa_amy", "CALL sp_ListIndicatorValues('repair_type');")
        self.assertNotIn("Wheel Alignment", before)
        self.sql(f"INSERT INTO `{self.database}`.IndicatorValue (IndicatorName, ValueCode, Description, DisplayOrder) "
                 "VALUES ('repair_type', 'Wheel Alignment', 'Wheel alignment and balancing', 25);")
        after = self.actor("sa_amy", "CALL sp_ListIndicatorValues('repair_type');")
        self.assertIn("repair_type\tWheel Alignment\tWheel alignment and balancing\t25", after)
        repair = int(self.invoke('sp_CreateRepair', 9, self.value('SELECT UTC_TIMESTAMP();'),
                                 'Wheel Alignment', 'Alignment', 0))
        self.assertEqual(self.scalar(f"SELECT RepairTypeDescription FROM `{self.database}`.vw_RepairReferenceLabels "
                                     f"WHERE RepairID = {repair};"), "Wheel alignment and balancing")

    def test_unknown_and_wrong_domain_codes_are_rejected(self):
        for status, repair_type, domain in (("Draft", "Oil Change", "repair_status"),
                                           ("Open", "Finalized", "repair_type"),
                                           ("Open", "Unknown repair", "repair_type")):
            with self.subTest(domain=domain, code=repair_type, status=status):
                if status != 'Open':
                    # No public creation API accepts a caller-supplied initial
                    # status. Exercise the trigger after an accidental grant.
                    with self.temporary_grants('sa_amy', 'Repair', 'INSERT'):
                        self.actor("sa_amy", "INSERT INTO Repair (AppointmentID, RepairDateTime, RepairType, RepairDescription, Status) "
                                   f"VALUES (9, NOW(), '{repair_type}', 'Rejected', '{status}');", 'VSM_INVALID_INDICATOR')
                else:
                    self.invoke('sp_CreateRepair', 9, self.value('SELECT UTC_TIMESTAMP();'),
                                repair_type, 'Rejected', 0, error='VSM_INVALID_INDICATOR')
        for prefix in ('', 'SET foreign_key_checks = 0; '):
            self.actor('mgr_mike', prefix + "CALL sp_UpdatePart(1,'Test part','Test part',1,2,1,2,NULL);",
                       'VSM_INVALID_INDICATOR')

    def test_referenced_codes_cannot_be_removed_and_invalid_labels_are_visible(self):
        result = self.sql(f"DELETE FROM `{self.database}`.IndicatorValue WHERE IndicatorName = 'repair_status' AND ValueCode = 'Open';", check=False)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.scalar(f"SELECT `{self.database}`.fn_IndicatorDescription('repair_type', 'Missing');"), "[INVALID: Missing]")

    def test_new_status_membership_does_not_create_a_workflow_edge(self):
        self.sql(f"INSERT INTO `{self.database}`.IndicatorValue VALUES ('invoice_status', 'Paid', 'Paid', 3);")
        self.assertEqual(self.value("SELECT (SELECT COUNT(*) FROM WorkflowState WHERE EntityType='Invoice' AND Status='Paid'),"
                                    "(SELECT COUNT(*) FROM WorkflowTransition WHERE EntityType='Invoice' AND ToStatus='Paid');"), '0\t0')
        with self.temporary_grants('sa_amy', 'Invoice', 'UPDATE'):
            self.actor("sa_amy", "UPDATE Invoice SET Status = 'Paid' WHERE InvoiceID = 3;", 'VSM_OPERATION_DENIED')
        self.assertEqual(self.scalar(f"SELECT Status FROM `{self.database}`.Invoice WHERE InvoiceID = 3;"), "Draft")

    def test_named_user_is_derived_and_system_person_are_recorded(self):
        appointment = self.book()
        self.assertEqual(self.scalar(f"SELECT CreatedByUserID FROM `{self.database}`.ServiceAppointment WHERE AppointmentID = {appointment};"), "2")
        self.assertEqual(self.scalar(f"SELECT CONCAT(UserID, ':', SessionAccount) FROM `{self.database}`.AuditLog "
                                     f"WHERE AffectedEntity = 'ServiceAppointment' AND AffectedRecordID = {appointment};"), "2:sa_amy@localhost")
        self.assertEqual(self.scalar(f"SELECT COUNT(*) FROM `{self.database}`.OperationContext;"), "0")

    def test_forged_person_is_rejected_and_real_session_is_audited(self):
        self.actor("sa_amy", "CALL sp_CreateServiceAppointment(1, 5, 1, 1, CURDATE() + INTERVAL 130 DAY, 'Forged', 60);",
                   'VSM_ACTOR_MISMATCH')
        self.assertEqual(self.scalar(f"SELECT CONCAT(UserID, ':', SessionAccount) FROM `{self.database}`.AuditLog "
                                     "WHERE Action = 'Rejected' ORDER BY AuditLogID DESC LIMIT 1;"), "2:sa_amy@localhost")
        self.invoke('sp_DecideRepairEstimate', 3, 'Approved', error='ERROR 1370')
        with self.temporary_grants('sa_amy', 'RepairEstimate', 'UPDATE'):
            self.actor("sa_amy", "SET @app_user_id = 1; UPDATE RepairEstimate SET Status = 'Approved', ApprovedByUserID = 1 WHERE EstimateID = 3;",
                       'VSM_ACTOR_MISMATCH')

    def test_unmapped_login_and_invalid_responsible_actor_fail_closed(self):
        self.admin_sql(f"CREATE USER 'unknown_test'@'localhost' IDENTIFIED BY 'Unknown#2026'; "
                 f"GRANT EXECUTE ON PROCEDURE `{self.database}`.sp_CreateServiceAppointment TO 'unknown_test'@'localhost';")
        self.actor("unknown_test", "SET @app_user_id = 1; CALL sp_CreateServiceAppointment(1, 5, 1, 2, CURDATE() + INTERVAL 130 DAY, 'Unknown', 60);",
                   'VSM_UNREGISTERED_SESSION')
        self.assertEqual(self.scalar(f"SELECT CONCAT(COALESCE(UserID, 'NULL'), ':', SessionAccount) FROM `{self.database}`.AuditLog "
                                     "WHERE Action = 'Rejected' ORDER BY AuditLogID DESC LIMIT 1;"), "NULL:unknown_test@localhost")
        self.actor("sa_amy", "CALL sp_CreateServiceAppointment(1, 5, 1, 99999, CURDATE() + INTERVAL 130 DAY, 'Unknown actor', 60);",
                   'VSM_ACTOR_MISMATCH')

    def test_host_mapping_and_active_native_roles_are_enforced(self):
        self.actor("sa_amy", "SET ROLE NONE; CALL sp_CreateServiceAppointment(1, 5, 1, 2, CURDATE() + INTERVAL 130 DAY, 'No role', 60);", "ERROR 1370")
        self.sql(f"UPDATE `{self.database}`.DatabasePrincipal SET SessionAccount = 'tech_ben@elsewhere' WHERE UserID = 3;")
        self.assertEqual(self.actor("tech_ben", "SELECT COUNT(*) FROM vw_MyRepairs;"), "0")
        self.actor("tech_ben", "CALL sp_CompleteRepair(9, 1, 3, NULL);", 'VSM_UNREGISTERED_SESSION')

    def test_service_delegation_is_scoped_and_cannot_escalate_person_permissions(self):
        self.service()
        appointment = self.book("svc_test", "2")
        self.assertEqual(self.scalar(f"SELECT CONCAT(UserID, ':', SessionAccount) FROM `{self.database}`.AuditLog "
                                     f"WHERE AffectedEntity = 'ServiceAppointment' AND AffectedRecordID = {appointment};"), "2:svc_test@localhost")
        self.actor("svc_test", "CALL sp_CreateServiceAppointment(1, 5, 1, 1, CURDATE() + INTERVAL 130 DAY, 'Denied', 60);", 'VSM_DELEGATION_DENIED')
        self.actor("svc_test", "CALL sp_CreateServiceAppointment(1, 5, 1, NULL, CURDATE() + INTERVAL 130 DAY, 'Missing person', 60);", 'VSM_DELEGATION_DENIED')
        self.sql(f"INSERT INTO `{self.database}`.PrincipalDelegation (SessionAccount, UserID, ProcedureName) "
                 "VALUES ('svc_test@localhost', 3, 'sp_CreateServiceAppointment');")
        self.actor("svc_test", "CALL sp_CreateServiceAppointment(1, 5, 1, 3, CURDATE() + INTERVAL 130 DAY, 'Role escalation', 60);", 'VSM_OPERATION_DENIED')

    def test_service_context_cannot_be_forged_with_variables_or_direct_writes(self):
        self.service()
        self.actor("svc_test", "SET @app_user_id = 1; UPDATE Part SET UnitCost = 0 WHERE PartID = 1;", "ERROR 1142")
        self.actor("svc_test", "INSERT INTO OperationContext (ConnectionID, SessionAccount, UserID, ProcedureName, ContextID) "
                   "VALUES (CONNECTION_ID(), USER(), 1, 'sp_CompleteRepair', UUID());", "ERROR 1142")
        self.actor("svc_test", "CALL sp_ResolveActor(1, 'sp_CompleteRepair', @u);", "ERROR 1370")
        # Even an accidental direct grant cannot give a service an operation context.
        with self.temporary_grants('svc_test', 'ServiceAppointment', 'SELECT', 'UPDATE'):
            self.actor("svc_test", "SET @app_user_id = 2; UPDATE ServiceAppointment SET EstimatedDuration = 61 WHERE AppointmentID = 9;", 'VSM_DELEGATION_DENIED')

    def test_delegated_repair_completion_keeps_stock_and_all_audit_attribution(self):
        self.service()
        appointment = self.book("svc_test", "2")
        repair = self.open_repair(appointment)
        self.invoke('sp_SetRepairStatus', repair, 'In Progress', user='tech_ben')
        stock = int(self.scalar(f"SELECT QuantityOnHand FROM `{self.database}`.Part WHERE PartID = 1;"))
        boundary = self.scalar(f"SELECT MAX(AuditLogID) FROM `{self.database}`.AuditLog;")
        self.actor("svc_test", f"CALL sp_CompleteRepair({repair}, 1, 3, '[{{\"partId\":1,\"qty\":1}}]');")
        self.assertEqual(self.scalar(f"SELECT QuantityOnHand FROM `{self.database}`.Part WHERE PartID = 1;"), str(stock - 1))
        self.assertEqual(self.scalar(f"SELECT COUNT(*) FROM `{self.database}`.AuditLog WHERE AuditLogID > {boundary} "
                                     "AND UserID = 3 AND SessionAccount = 'svc_test@localhost' AND ContextID IS NOT NULL;"), "3")
        self.assertEqual(self.scalar(f"SELECT COUNT(*) FROM `{self.database}`.OperationContext;"), "0")
        self.invoke('sp_SetServiceAppointmentStatus', appointment, 'Completed', None)

    def test_rejected_service_request_has_correct_attribution_and_leaves_no_context(self):
        self.service()
        self.actor("svc_test", "CALL sp_CompleteRepair(99999, 1, 3, NULL);", 'VSM_REPAIR_NOT_FOUND')
        self.assertEqual(self.scalar(f"SELECT CONCAT(UserID, ':', SessionAccount) FROM `{self.database}`.AuditLog "
                                     "WHERE Action = 'Rejected' ORDER BY AuditLogID DESC LIMIT 1;"), "3:svc_test@localhost")
        self.assertEqual(self.scalar(f"SELECT COUNT(*) FROM `{self.database}`.OperationContext;"), "0")

    def test_role_technician_links_and_required_text_are_validated(self):
        for role, tech in (("Technician", "NULL"), ("Manager", "1")):
            with self.subTest(role=role):
                result = self.sql(f"INSERT INTO `{self.database}`.UserAccount (Username, Name, RoleType, TechnicianID) "
                                  f"VALUES ('invalid_profile', 'Invalid', '{role}', {tech});", check=False)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("ERROR 51005 (", result.stderr)
        self.invoke('sp_CreateCustomer', '   ', None, None, error='VSM_REQUIRED_FIELD')
        self.invoke('sp_UpdateVehicle', 1, 1, self.value('SELECT VIN FROM Vehicle WHERE VehicleID=1;'),
                    '', 'Model', 2026, error='VSM_REQUIRED_FIELD')
        self.sql(f"UPDATE `{self.database}`.Technician SET ActiveStatus = 0 WHERE TechnicianID = 1;")
        self.actor("tech_ben", "CALL sp_CompleteRepair(9, 1, 3, NULL);", 'VSM_ACTOR_INACTIVE')

    def test_creators_and_premature_completion_metadata_cannot_be_forged(self):
        with self.temporary_grants('sa_amy', 'Invoice', 'INSERT'):
            self.actor("sa_amy", "INSERT INTO Invoice (AppointmentID, CreatedByUserID, InvoiceDate, Status, TotalAmount) "
                       "VALUES (9, 1, CURDATE(), 'Draft', 0);", 'VSM_ACTOR_MISMATCH')
        with self.temporary_grants('sa_amy', 'Repair', 'INSERT'):
            self.actor("sa_amy", "INSERT INTO Repair (AppointmentID, RepairDateTime, RepairType, RepairDescription, Status, "
                       "CompletedByTechnicianID, CompletionDateTime) VALUES (9, NOW(), 'Diagnostic', 'Forged', 'Open', 1, NOW());", 'VSM_PREMATURE_PROVENANCE')
        with self.temporary_grants('mgr_mike', 'Repair', 'UPDATE'):
            self.actor("mgr_mike", "UPDATE Repair SET CompletedByTechnicianID = 1, CompletionDateTime = NOW() WHERE RepairID = 9;", 'VSM_PROVENANCE_IMMUTABLE')
        with self.temporary_grants('sa_amy', 'ServiceAppointment', 'UPDATE'):
            self.actor("sa_amy", "UPDATE ServiceAppointment SET CreationTimestamp = '1900-01-01' WHERE AppointmentID = 9;", 'VSM_PROVENANCE_IMMUTABLE')

    def test_draft_decision_metadata_is_rejected_and_event_clocks_are_database_owned(self):
        with self.temporary_grants('sa_amy', 'RepairEstimate', 'INSERT'):
            self.actor("sa_amy", "INSERT INTO RepairEstimate (AppointmentID, CreatedByUserID, EstimateDate, Status, TotalAmount, ApprovedByUserID) "
                       "VALUES (9, 2, CURDATE(), 'Draft', 0, 1);", 'VSM_PREMATURE_PROVENANCE')
        with self.temporary_grants('sa_amy', 'Invoice', 'UPDATE'):
            self.actor("sa_amy", "UPDATE Invoice SET FinalizedByUserID = 1, FinalizationDateTime = '1900-01-01' WHERE InvoiceID = 3;", 'VSM_PROVENANCE_IMMUTABLE')
        with self.temporary_grants('mgr_mike', 'RepairEstimate', 'UPDATE'):
            self.actor("mgr_mike", "UPDATE RepairEstimate SET Status = 'Approved', ApprovalDateTime = '1900-01-01' WHERE EstimateID = 3;",
                       'VSM_OPERATION_DENIED')
        self.actor('mgr_mike', "SET timestamp=1; CALL sp_DecideRepairEstimate(3,'Approved',NULL);")
        self.assertEqual(self.scalar(f"SELECT ABS(TIMESTAMPDIFF(SECOND, ApprovalDateTime, UTC_TIMESTAMP())) < 10 FROM `{self.database}`.RepairEstimate WHERE EstimateID = 3;"), "1")
        total = self.value('SELECT SUM(LineTotal) FROM InvoiceLineItem WHERE InvoiceID=3;')
        self.actor('sa_amy', f'CALL sp_UpdateInvoice(3,UTC_DATE(),{total},NULL);')
        with self.temporary_grants('sa_amy', 'Invoice', 'UPDATE'):
            self.actor("sa_amy", "UPDATE Invoice SET Status = 'Finalized', FinalizationDateTime = '1900-01-01' WHERE InvoiceID = 3;", 'VSM_OPERATION_DENIED')
        self.actor('sa_amy', 'SET timestamp=1; CALL sp_FinalizeInvoice(3,NULL);')
        self.assertEqual(self.scalar(f"SELECT ABS(TIMESTAMPDIFF(SECOND, FinalizationDateTime, UTC_TIMESTAMP())) < 10 FROM `{self.database}`.Invoice WHERE InvoiceID = 3;"), "1")

    def test_existing_database_refusal_preserves_business_audit_and_identity_rows(self):
        self.book()
        before = self.application_snapshot()
        self.assertEqual(len(before), 42)
        result = self.build()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('Refusing existing database', result.stderr)
        self.assertEqual(self.application_snapshot(), before)
        self.validate_current_schema()
        self.assertEqual(self.application_snapshot(), before)

    def test_role_policy_cannot_invalidate_referenced_profiles(self):
        result = self.sql(f"UPDATE `{self.database}`.UserRolePolicy SET RequiresTechnician = 0 WHERE RoleType = 'Technician';", check=False)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ERROR 54006 (", result.stderr)
        result = self.sql(f"DELETE FROM `{self.database}`.UserRolePolicy WHERE RoleType = 'Technician';", check=False)
        self.assertNotEqual(result.returncode, 0)

    def test_custom_reference_codes_remain_usable_and_survive_read_only_validation(self):
        self.sql(f"USE `{self.database}`; INSERT INTO IndicatorValue VALUES "
                 "('repair_type','Legacy Special','Custom repair category',100), "
                 "('audit_action','Legacy Import','Custom audit action',100);")
        repair = int(self.invoke('sp_CreateRepair', 9, self.value('SELECT UTC_TIMESTAMP();'),
                                 'Legacy Special', 'Custom category', 0))
        self.sql(f"USE `{self.database}`; INSERT INTO AuditLog (UserID, `Timestamp`, Action, AffectedEntity) "
                 "VALUES (1, UTC_TIMESTAMP(), 'Legacy Import', 'Customer');")
        before = self.application_snapshot()
        self.validate_current_schema()
        self.assertEqual(self.application_snapshot(), before)
        self.assertEqual(self.value(f'SELECT RepairTypeDescription FROM vw_RepairReferenceLabels WHERE RepairID={repair};'),
                         'Custom repair category')
        self.assertIn('Legacy Special', self.actor('sa_amy', "CALL sp_ListIndicatorValues('repair_type');"))
        self.assertIn('Legacy Import', self.actor('mgr_mike', "CALL sp_ListIndicatorValues('audit_action');"))

    def test_late_repair_failure_rolls_back_context_stock_and_success_audits(self):
        self.service()
        appointment = self.book()
        repair = self.open_repair(appointment)
        self.invoke('sp_SetRepairStatus', repair, 'In Progress', user='tech_ben')
        before = self.application_snapshot()
        # This fault is installed only in the private test database, after parts
        # writes but before the completion update can commit.
        self.sql(f"USE `{self.database}`;\nDELIMITER //\n"
                 f"CREATE TRIGGER test_CompletionFault BEFORE UPDATE ON Repair FOR EACH ROW "
                 "BEGIN IF NEW.Status = 'Completed' THEN SIGNAL SQLSTATE '45000' "
                 "SET MESSAGE_TEXT = 'Injected final-step failure'; END IF; END //\nDELIMITER ;\n")
        self.actor("svc_test", f"CALL sp_CompleteRepair({repair}, 1, 3, '[{{\"partId\":1,\"qty\":1}}]');", "Injected final-step failure")
        self.assert_only_rejection_added(before)
        self.assertEqual(self.scalar(f"SELECT COUNT(*) FROM `{self.database}`.OperationContext;"), "0")
        self.assertEqual(self.scalar(f"SELECT CONCAT(UserID, ':', SessionAccount) FROM `{self.database}`.AuditLog "
                                     "WHERE Action = 'Rejected' ORDER BY AuditLogID DESC LIMIT 1;"), "3:svc_test@localhost")

    def test_manager_override_preserves_assignment_and_database_clock(self):
        appointment = self.book()
        repair = self.open_repair(appointment)
        self.invoke('sp_SetRepairStatus', repair, 'In Progress', user='tech_ben')
        with self.temporary_grants('mgr_mike', 'Repair', 'UPDATE'):
            self.actor("mgr_mike", f"UPDATE Repair SET Status = 'Completed', CompletedByTechnicianID = 2 WHERE RepairID = {repair};", 'VSM_COMPLETION_ENTRY_REQUIRED')
        self.actor('mgr_mike', "SET timestamp=946684800; SET time_zone='+12:00'; "
                   f"CALL sp_OverrideRepairCompletion({repair},'Supervisor verified completion',NULL);")
        self.assertEqual(self.scalar(f"SELECT CompletedByTechnicianID = 1 AND ABS(TIMESTAMPDIFF(SECOND, CompletionDateTime, UTC_TIMESTAMP())) < 10 "
                                     f"FROM `{self.database}`.Repair WHERE RepairID = {repair};"), "1")
        self.assertEqual(self.scalar(f"SELECT CONCAT(UserID, ':', SessionAccount) FROM `{self.database}`.AuditLog "
                                     f"WHERE AffectedEntity = 'Repair' AND AffectedRecordID = {repair} ORDER BY AuditLogID DESC LIMIT 1;"), "1:mgr_mike@localhost")

    def test_caller_timestamp_and_time_zone_cannot_forge_event_or_audit_times(self):
        self.actor("mgr_mike", "SET time_zone = '+12:00'; SET timestamp = 946684800; "
                   "CALL sp_DecideRepairEstimate(3,'Approved',NULL);")
        self.assertEqual(self.scalar(f"SELECT ABS(TIMESTAMPDIFF(SECOND, ApprovalDateTime, UTC_TIMESTAMP())) < 10 "
                                     f"FROM `{self.database}`.RepairEstimate WHERE EstimateID = 3;"), "1")
        self.assertEqual(self.scalar(f"SELECT ABS(TIMESTAMPDIFF(SECOND, `Timestamp`, UTC_TIMESTAMP())) < 10 "
                                     f"FROM `{self.database}`.AuditLog WHERE SessionAccount = 'mgr_mike@localhost' "
                                     "ORDER BY AuditLogID DESC LIMIT 1;"), "1")

    def test_direct_writes_are_denied_before_and_after_deliberate_trigger_fault_grants(self):
        statement = "UPDATE Customer SET Name='' WHERE CustomerID=1;"
        before = self.application_snapshot()
        self.actor('sa_amy', statement, 'ERROR 1142')
        with self.temporary_grants('sa_amy', 'Customer', 'UPDATE'):
            self.actor('sa_amy', statement, 'VSM_REQUIRED_FIELD')
        self.actor('sa_amy', statement, 'ERROR 1142')
        self.actor('tech_ben', "UPDATE vw_MyRepairs SET Status='In Progress' WHERE RepairID=9;", 'ERROR 1142')
        self.assertEqual(self.application_snapshot(), before)
