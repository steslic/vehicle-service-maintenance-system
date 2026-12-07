"""Service setup runs only on the private server created by this test harness."""

import json
import re
import subprocess
import sys
import uuid

from current_build_support import CurrentBuildTestCase
from database import BUILD_SQL_MODE
from schema_validation import load_contract, validate_schema


class ServiceProvisioningTests(CurrentBuildTestCase):
    def setUp(self):
        super().setUp()
        self.service_password = "Service#'\\" + uuid.uuid4().hex
        self.addCleanup(lambda: self.admin_sql(
            "DROP USER IF EXISTS 'shop_service'@'localhost'; DROP ROLE IF EXISTS 'shop_service_calls'@'%';"))
        self.assert_success(self.build('--with-application-security'))

    def provision(self, *options, secret=None):
        return subprocess.run([sys.executable, '-B', str(self.fixture / 'scripts/provision_service.py'),
            '--mysql', self.mysql, '--socket', self.socket, '--database', self.database,
            '--read-profile', 'operations', *options],
            env=dict(self.build_env(), VSM_SERVICE_PASSWORD=self.service_password if secret is None else secret),
            text=True, capture_output=True, timeout=60)

    def ok(self, result):
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertNotIn(self.service_password, result.stdout + result.stderr)

    def service(self, sql, check=True):
        return self.account_sql('shop_service', self.service_password, f'USE `{self.database}`; ' + sql, check)

    def absent(self):
        self.assertEqual(self.admin_scalar("SELECT COUNT(*) FROM mysql.user WHERE User='shop_service';"), '0')
        self.assertEqual(self.value("SELECT COUNT(*) FROM DatabasePrincipal WHERE SessionAccount='shop_service@localhost';"), '0')

    def manifest(self, entries):
        path = self.fixture / 'delegations.json'
        path.write_text(json.dumps(entries))
        return str(path)

    def test_plan_apply_and_rerun_preserve_data_credentials_and_exact_permissions(self):
        before = self.application_snapshot()
        result = self.provision(secret='')  # No mode flag must remain read-only.
        self.ok(result)
        self.assertIn('create_account', result.stdout)
        self.absent()
        self.ok(self.provision('--apply'))
        self.assertEqual(self.service('SELECT UserID,RoleType,TechnicianID FROM UserAccount LIMIT 1;').returncode, 0)
        self.assertEqual(self.value("SELECT CONCAT(PrincipalType,':',IFNULL(UserID,'NULL')) FROM DatabasePrincipal WHERE SessionAccount='shop_service@localhost';"), 'Service:NULL')
        for sql in ('SELECT Username FROM UserAccount;', 'SELECT * FROM Customer;',
                    'UPDATE Part SET QuantityOnHand=QuantityOnHand;',
                    'CALL sp_CompleteRepair(1,1,NULL,NULL);',
                    "CALL sp_ValidateWorkflowTransition('Repair','Open','In Progress',NULL);",
                    "SELECT User,Host FROM mysql.user;", 'CREATE TABLE ServiceForbidden(ID INT);'):
            self.assertNotEqual(self.service(sql, check=False).returncode, 0, sql)
        state = self.application_snapshot()
        changed = {k for k in before if before[k] != state[k]}
        self.assertLessEqual(changed, {'DatabasePrincipal', 'DatabasePrincipalHistory', 'PrincipalDelegation', 'PrincipalDelegationHistory', 'TemporalEvent'})
        self.ok(self.provision('--apply'))
        self.assertEqual(self.application_snapshot(), state)
        self.assertIn('noop', self.provision('--plan').stdout)
        self.assertNotEqual(self.provision('--apply', secret='Incorrect-test-password').returncode, 0)
        self.assertEqual(self.application_snapshot(), state)
        self.service('SELECT AppointmentID FROM ServiceAppointment LIMIT 1;')

    def test_explicit_delegation_uses_live_policy_and_rejects_unapproved_actors(self):
        amy = int(self.value("SELECT UserID FROM UserAccount WHERE Username='sa_amy';"))
        ben = int(self.value("SELECT UserID FROM UserAccount WHERE Username='tech_ben';"))
        path = self.manifest([{'userId': amy, 'procedure': 'sp_SetServiceAppointmentStatus'}])
        self.ok(self.provision('--apply', '--delegations', path))
        self.assertEqual(self.value("SELECT COUNT(*) FROM PrincipalDelegation WHERE SessionAccount='shop_service@localhost';"), '1')
        # Native EXECUTE alone cannot impersonate any other user.
        result = self.service(f'CALL sp_SetServiceAppointmentStatus(1,\'Checked In\',NULL,{ben});', check=False)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('ERROR 52004', result.stderr)
        snapshot = self.application_snapshot()
        self.assertNotEqual(self.provision('--apply').returncode, 0)
        self.assertEqual(self.application_snapshot(), snapshot)
        path = self.manifest([{'userId': ben, 'procedure': 'sp_FinalizeInvoice'}])
        self.assertNotEqual(self.provision('--apply', '--delegations', path).returncode, 0)
        self.assertEqual(self.application_snapshot(), snapshot)

    def test_profiles_extend_additively_and_overscoped_grants_are_never_rewritten(self):
        self.ok(self.provision('--apply'))
        self.ok(self.provision('--apply', '--read-profile', 'metadata', '--read-profile', 'audit', '--read-profile', 'history'))
        self.service('SELECT HistoryID,HistoryVersion,RepairID FROM RepairHistory LIMIT 1;')
        snapshot = self.application_snapshot()
        result = self.provision('--apply')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('exceed', result.stdout)
        self.assertEqual(self.application_snapshot(), snapshot)
        self.admin_sql(f"GRANT SELECT ON `{self.database}`.Customer TO 'shop_service'@'localhost';")
        result = self.provision('--apply', '--read-profile', 'metadata', '--read-profile', 'audit', '--read-profile', 'history')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('broad', result.stdout)
        self.service('SELECT CustomerID FROM Customer LIMIT 1;')

    def test_manager_audit_wrapper_plan_apply_rerun_and_revocation(self):
        mike = int(self.value("SELECT UserID FROM UserAccount WHERE Username='mgr_mike' AND RoleType='Manager';"))
        amy = int(self.value("SELECT UserID FROM UserAccount WHERE Username='sa_amy';"))
        ben = int(self.value("SELECT UserID FROM UserAccount WHERE Username='tech_ben';"))
        path = self.manifest([{'userId': mike, 'procedure': 'sp_ListAuditTrailForActor'}])
        plan = self.provision('--plan', '--delegations', path)
        self.ok(plan)
        self.assertIn('sp_ListAuditTrailForActor', plan.stdout)
        self.assertNotIn('HistoryID', plan.stdout)
        self.absent()
        self.ok(self.provision('--apply', '--delegations', path))
        call = lambda user: f"CALL sp_ListAuditTrailForActor({user},'Part',NULL,NULL,NULL,NULL,NULL,1);"
        self.service(call(mike))
        for user in (amy, ben):
            denied = self.service(call(user), check=False)
            self.assertIn('ERROR 52004', denied.stderr)
        for statement in ("CALL sp_ListAuditTrail('Part',NULL,NULL,NULL,NULL,NULL,1);",
                          'SELECT HistoryID FROM PartHistory;', 'SELECT EventID FROM TemporalEvent;',
                          'SELECT EventID FROM vw_AuditTrail;'):
            self.assertNotEqual(self.service(statement, check=False).returncode, 0)
        state = self.application_snapshot()
        self.ok(self.provision('--apply', '--delegations', path))
        self.assertEqual(self.application_snapshot(), state)
        self.value(f"UPDATE UserAccount SET RoleType='Service Advisor' WHERE UserID={mike};")
        self.assertIn('ERROR 52006', self.service(call(mike), check=False).stderr)
        self.value(f"UPDATE UserAccount SET RoleType='Manager' WHERE UserID={mike};")
        self.value(f"DELETE FROM PrincipalDelegation WHERE SessionAccount='shop_service@localhost' AND UserID={mike} AND ProcedureName='sp_ListAuditTrailForActor';")
        self.assertIn('ERROR 52004', self.service(call(mike), check=False).stderr)

    def test_appointment_create_profile_grants_only_capability_reads_and_approved_booking(self):
        amy = int(self.value("SELECT UserID FROM UserAccount WHERE Username='sa_amy' AND RoleType='Service Advisor';"))
        path = self.manifest([{'userId': amy, 'procedure': 'sp_CreateServiceAppointment'}])
        self.ok(self.provision('--plan', '--read-profile', 'appointment-create', '--delegations', path))
        self.absent()
        self.ok(self.provision('--apply', '--read-profile', 'appointment-create', '--delegations', path))
        self.service('SELECT EntityType,Status,IsInitial FROM WorkflowState LIMIT 1;')
        self.service('SELECT RoleType,ProcedureName FROM RoleProcedurePermission LIMIT 1;')
        self.service('SELECT SessionAccount,UserID,ProcedureName FROM PrincipalDelegation LIMIT 1;')
        created = self.service(f"CALL sp_CreateServiceAppointment(1,5,1,{amy},TIMESTAMP(UTC_DATE()+INTERVAL 900 DAY,'09:00:00'),'Private booking fixture',60);").stdout.strip()
        self.assertEqual(self.value(f'SELECT CreatedByUserID FROM ServiceAppointment WHERE AppointmentID={int(created)};'), str(amy))
        # provision() always includes operations. Its vehicle context and repair
        # labels remain available when appointment-create is added to that base.
        self.service('SELECT VehicleID,VIN,Make,Model,Year FROM Vehicle LIMIT 1;')
        self.service('SELECT IndicatorName,ValueCode,Description FROM IndicatorValue LIMIT 1;')
        self.assertNotEqual(self.service('SELECT CustomerID FROM Customer;', check=False).returncode, 0)
        for sql in ('SELECT CustomerID FROM Vehicle;', 'SELECT DisplayOrder FROM IndicatorValue;',
                    'SELECT Phone FROM Technician;', 'SELECT UnitCost FROM Part;',
                    'SELECT UnitSellingPrice FROM Part;'):
            self.assertNotEqual(self.service(sql, check=False).returncode, 0, sql)
        state = self.application_snapshot()
        self.ok(self.provision('--apply', '--read-profile', 'appointment-create', '--delegations', path))
        self.assertEqual(self.application_snapshot(), state)

    def test_gui_profile_reads_only_catalog_columns_and_never_grants_metadata_writes_or_workflow_execution(self):
        self.ok(self.provision('--plan', '--read-profile', 'gui'))
        self.absent()
        self.ok(self.provision('--apply', '--read-profile', 'gui'))
        self.service("SELECT IndicatorName,ValueCode,Description,DisplayOrder FROM IndicatorValue WHERE IndicatorName='gui_screen' LIMIT 1;")
        for sql in ("INSERT INTO IndicatorValue VALUES ('gui_screen','forged','invalid',1);",
                    "SELECT ProcedureName FROM WorkflowTransition;",
                    "CALL sp_CreateServiceAppointment(1,5,1,2,UTC_DATE()+INTERVAL 900 DAY,'Denied',60);"):
            self.assertNotEqual(self.service(sql, check=False).returncode, 0)
        state = self.application_snapshot()
        self.ok(self.provision('--apply', '--read-profile', 'gui'))
        self.assertEqual(self.application_snapshot(), state)

    def test_appointment_options_profile_has_only_lookup_columns_and_preserves_booking_on_rerun(self):
        amy = int(self.value("SELECT UserID FROM UserAccount WHERE Username='sa_amy' AND RoleType='Service Advisor';"))
        path = self.manifest([{'userId': amy, 'procedure': 'sp_CreateServiceAppointment'}])
        options = ('--read-profile', 'appointment-create', '--read-profile', 'appointment-options', '--delegations', path)
        self.ok(self.provision('--plan', *options))
        self.absent()
        self.ok(self.provision('--apply', *options))
        self.service('SELECT CustomerID,Name FROM Customer LIMIT 1;')
        self.service('SELECT VehicleID,CustomerID,VIN,Make,Model,Year FROM Vehicle WHERE CustomerID=1 LIMIT 1;')
        self.service('SELECT TechnicianID,Name FROM Technician WHERE ActiveStatus=1 LIMIT 1;')
        # The options profile adds lookups to operations; VIN was already
        # authorized by operations, while contacts/prices and writes stay denied.
        for sql in ('SELECT Email FROM Customer;', 'SELECT Phone FROM Technician;',
                    'SELECT UnitCost FROM Part;', 'SELECT UnitSellingPrice FROM Part;',
                    "UPDATE Vehicle SET VIN=VIN;", 'SELECT ProcedureName FROM WorkflowTransition;'):
            self.assertNotEqual(self.service(sql, check=False).returncode, 0, sql)
        state = self.application_snapshot()
        self.ok(self.provision('--apply', *options))
        self.assertEqual(self.application_snapshot(), state)

    def test_audit_wrapper_rejects_accidental_nonmanager_entitlement_and_native_impersonation(self):
        mike = int(self.value("SELECT UserID FROM UserAccount WHERE Username='mgr_mike';"))
        amy = int(self.value("SELECT UserID FROM UserAccount WHERE Username='sa_amy';"))
        self.value("INSERT INTO RoleProcedurePermission(RoleType,ProcedureName) VALUES ('Service Advisor','sp_ListAuditTrailForActor');")
        path = self.manifest([{'userId': amy, 'procedure': 'sp_ListAuditTrailForActor'}])
        self.assertNotEqual(self.provision('--apply', '--delegations', path).returncode, 0)
        self.absent()
        path = self.manifest([{'userId': mike, 'procedure': 'sp_ListAuditTrailForActor'}])
        self.ok(self.provision('--apply', '--delegations', path))
        self.value(f"INSERT INTO PrincipalDelegation(SessionAccount,UserID,ProcedureName) VALUES ('shop_service@localhost',{amy},'sp_ListAuditTrailForActor');")
        self.assertIn('ERROR 52006', self.service(f"CALL sp_ListAuditTrailForActor({amy},'Part',NULL,NULL,NULL,NULL,NULL,1);", check=False).stderr)
        # An accidental native grant still cannot make Amy impersonate Mike.
        native_password = uuid.uuid4().hex
        self.admin_sql(f"CREATE USER 'sa_amy'@'localhost' IDENTIFIED BY '{native_password}'; GRANT EXECUTE ON PROCEDURE `{self.database}`.sp_ListAuditTrailForActor TO 'sa_amy'@'localhost';")
        denied = self.account_sql('sa_amy', native_password, f'USE `{self.database}`; CALL sp_ListAuditTrailForActor({mike},NULL,NULL,NULL,NULL,NULL,NULL,1);', check=False)
        self.assertIn('ERROR 52002', denied.stderr)

    def test_separate_history_and_operational_audit_profiles_preserve_wrapper_scope(self):
        mike = int(self.value("SELECT UserID FROM UserAccount WHERE Username='mgr_mike';"))
        path = self.manifest([{'userId': mike, 'procedure': 'sp_ListAuditTrailForActor'}])
        self.ok(self.provision('--apply', '--delegations', path, '--read-profile', 'audit', '--read-profile', 'history'))
        self.service('SELECT AuditLogID,PreviousValue,NewValue FROM AuditLog LIMIT 1;')
        self.service('SELECT HistoryID,HistoryVersion,HistoryOrigin FROM RepairHistory LIMIT 1;')
        self.assertNotEqual(self.service('SELECT HistorySessionAccount FROM RepairHistory;', check=False).returncode, 0)
        self.assertNotEqual(self.service("CALL sp_ListAuditTrail(NULL,NULL,NULL,NULL,NULL,NULL,1);", check=False).returncode, 0)

    def test_installing_only_the_wrapper_preserves_existing_definitions_and_business_data(self):
        # Simulate the previously deployed schema only on this disposable DB.
        self.value('DROP PROCEDURE sp_ListAuditTrailForActor;')
        prior = load_contract(self.fixture / 'sql')
        prior['objects'].pop('PROCEDURE:sp_listaudittrailforactor')
        validate_schema(self.schema_session(), self.database, prior)
        refused = self.provision('--plan')
        self.assertNotEqual(refused.returncode, 0)
        self.assertIn('PROCEDURE=43/44', refused.stdout)
        before = self.application_snapshot()
        source = (self.fixture / 'sql/04_procedures.sql').read_text()
        ddl = source[source.index('CREATE PROCEDURE sp_ListAuditTrailForActor('):].split('\nEND //', 1)[0] + '\nEND //\n'
        connection = self.schema_session()
        connection.run("SET SESSION sql_mode='" + BUILD_SQL_MODE + "';\nDELIMITER //\n" + ddl + "DELIMITER ;")
        self.validate_current_schema()
        self.assertEqual(self.application_snapshot(), before)
        self.ok(self.provision('--plan'))

    def test_missing_schema_password_or_changed_schema_never_creates_account(self):
        self.assertNotEqual(self.provision('--apply', secret='').returncode, 0)
        self.absent()
        self.value('CREATE TABLE UnreviewedServiceChange(ID INT);')
        self.assertNotEqual(self.provision('--apply').returncode, 0)
        self.absent()

    def test_missing_database_is_never_created_by_provisioning(self):
        missing = 'vsm_dev_absent_' + uuid.uuid4().hex[:12]
        self.grant_database(missing)  # Distinguish missing DB (1049) from denied scope (1044).
        before = self.application_snapshot()
        result = self.provision('--apply', '--database', missing)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('schema selection (' + missing + ')', result.stdout)
        self.assertIn('MySQL error 1049 (SQLSTATE 42000)', result.stdout)
        self.assertFalse(self.database_exists(missing))
        self.absent()
        self.assertEqual(self.application_snapshot(), before)

    def test_existing_database_outside_owner_scope_reports_1044_without_granting_access(self):
        other = 'vsm_dev_ungranted_' + uuid.uuid4().hex[:12]
        self.admin_sql(f'CREATE DATABASE `{other}`;')
        self.addCleanup(lambda: self.admin_sql(f'DROP DATABASE `{other}`;'))
        before = self.application_snapshot()
        grants = self.scalar('SHOW GRANTS;')
        result = self.provision('--plan', '--database', other)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('PREFLIGHT: PASS', result.stdout)
        self.assertIn('schema selection (' + other + ')', result.stdout)
        self.assertIn('MySQL error 1044 (SQLSTATE 42000)', result.stdout)
        self.assertIn('cannot access the selected database', result.stdout)
        self.assertEqual(self.scalar('SHOW GRANTS;'), grants)
        self.assertEqual(self.application_snapshot(), before)
        self.absent()

    def test_legacy_inventory_failure_explains_required_objects_without_bypassing_contract(self):
        self.value('DROP PROCEDURE sp_FinalizeInvoice;')
        before = self.application_snapshot()
        result = self.provision('--plan')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('schema contract validation (' + self.database + ')', result.stdout)
        self.assertIn('PROCEDURE=43/44', result.stdout)
        self.assertIn('separately reviewed upgrade', result.stdout)
        self.assertEqual(self.application_snapshot(), before)
        self.absent()

    def test_definition_drift_is_reported_without_echoing_live_sql(self):
        self.value('ALTER TABLE Customer ADD COLUMN UnreviewedNote INT NULL;')
        before = self.application_snapshot()
        result = self.provision('--plan')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('schema definitions do not match', result.stdout)
        self.assertNotIn('UnreviewedNote', result.stdout)
        self.assertEqual(self.application_snapshot(), before)
        self.absent()

    def test_matching_definitions_with_wrong_definer_still_fail_closed(self):
        ddl = self.value('SHOW CREATE VIEW vw_MyAppointments;').split('\t')[1]
        ddl = re.sub(r'DEFINER=`[^`]+`@`[^`]+`', '', ddl, count=1)
        ddl = ddl.replace('CREATE ', 'CREATE OR REPLACE ', 1)
        self.admin_sql(f'USE `{self.database}`; ' + ddl + ';')
        before = self.application_snapshot()
        result = self.provision('--plan')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('Object definers do not match', result.stdout)
        self.assertEqual(self.application_snapshot(), before)
        self.absent()

    def test_security_and_build_locks_prevent_mutation(self):
        from database import checksum
        for name in ('vsm:application-security', 'vsm:build:' + checksum(self.database.encode())[:40]):
            with self.schema_session() as session:
                self.assertEqual(session.run(f"SELECT GET_LOCK('{name}',0);"), '1')
                self.assertNotEqual(self.provision('--apply').returncode, 0)
                self.absent()

    def test_stale_roles_and_conflicting_principals_fail_without_overwriting(self):
        self.admin_sql("CREATE ROLE 'shop_service_calls'@'%';")
        self.assertNotEqual(self.provision('--apply').returncode, 0)
        self.absent()
        self.admin_sql("DROP ROLE 'shop_service_calls'@'%';")
        self.value("INSERT INTO DatabasePrincipal(SessionAccount,PrincipalType,UserID) SELECT 'shop_service@localhost','Person',UserID FROM UserAccount WHERE Username='sa_amy';")
        before = self.application_snapshot()
        self.assertNotEqual(self.provision('--apply').returncode, 0)
        self.assertEqual(self.application_snapshot(), before)

    def test_logs_never_contain_service_password_even_on_driver_failure(self):
        log_dir = self.fixture / 'private-logs'
        self.ok(self.provision('--apply', '--log-dir', str(log_dir)))
        for path in log_dir.rglob('*'):
            if path.is_file():
                self.assertNotIn(self.service_password, path.read_text())
        result = self.provision('--apply', secret='Wrong#SecretForRegressionOnly')
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn('Wrong#SecretForRegressionOnly', result.stdout + result.stderr)

    def test_missing_grants_and_default_role_are_repaired_without_rotating_credentials(self):
        self.ok(self.provision('--apply'))
        self.admin_sql(f"REVOKE SELECT (EstimatedDuration) ON `{self.database}`.ServiceAppointment FROM 'shop_service_calls'@'%'; "
                       "SET DEFAULT ROLE NONE TO 'shop_service'@'localhost';")
        before = self.application_snapshot()
        planned = self.provision('--plan')
        self.ok(planned)
        self.assertIn('set_default_role', planned.stdout)
        self.assertIn('EstimatedDuration', planned.stdout)
        self.assertNotIn('create_account', planned.stdout)
        self.ok(self.provision('--apply'))
        self.service('SELECT EstimatedDuration FROM ServiceAppointment LIMIT 1;')
        self.assertEqual(self.application_snapshot(), before)

    def test_live_policy_denial_and_unregistered_users_fail_before_any_mutation(self):
        ben = int(self.value("SELECT UserID FROM UserAccount WHERE Username='tech_ben';"))
        for user, procedure in ((ben, 'sp_FinalizeInvoice'), (2147483647, 'sp_CompleteRepair')):
            path = self.manifest([{'userId': user, 'procedure': procedure}])
            before = self.application_snapshot()
            self.assertNotEqual(self.provision('--apply', '--delegations', path).returncode, 0)
            self.absent()
            self.assertEqual(self.application_snapshot(), before)
