"""Service setup runs only on the private server created by this test harness."""

import json
import re
import subprocess
import sys
import uuid

from current_build_support import CurrentBuildTestCase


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
        self.assertIn('PROCEDURE=42/43', result.stdout)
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
