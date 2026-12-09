"""Application role provisioning is independent of optional fictional logins."""

import subprocess
from unittest.mock import patch

from actor_test_support import RegisteredActorMixin
from current_build_support import CurrentBuildTestCase
import mysql_test_support as support
import test_procedure_operations as operations
import test_repair_financial_concurrency as repairs


class ApplicationSecurityTests(CurrentBuildTestCase):
    actor = RegisteredActorMixin.actor
    invoke = RegisteredActorMixin.invoke
    appointment = repairs.RepairFinancialConcurrencyTests.appointment
    repair = repairs.RepairFinancialConcurrencyTests.repair
    assert_role_grants = operations.ProcedureOperationTests.test_all_native_grants_are_read_or_authorized_execute_only

    @classmethod
    def setUpClass(cls):
        bootstrap = support.accounts.bootstrap_admin

        def with_inspector(*args, **kwargs):
            # Add this account only during the private server's one root connection.
            # The production administrator cannot delegate mysql.user inspection.
            return bootstrap(*args, **kwargs) + (
                "\nCREATE USER 'schema_inspector'@'localhost' IDENTIFIED BY 'Inspector#2026'; "
                "GRANT SELECT(User,Host) ON mysql.user TO 'schema_inspector'@'localhost';")

        with patch.object(support.accounts, 'bootstrap_admin', side_effect=with_inspector):
            super().setUpClass()

    def setUp(self):
        super().setUp()
        self.addCleanup(self.remove_demo_accounts)

    def native_principals(self):
        return self.admin_scalar("SELECT User,Host FROM mysql.user WHERE User IN "
            "('role_service_advisor','role_technician','role_manager','sa_amy','tech_ben','mgr_mike','tech_carla') "
            "ORDER BY User,Host;")

    def test_role_only_build_has_exact_grants_and_no_demo_logins(self):
        self.assert_success(self.build('--with-application-security'))
        self.assertEqual(self.native_principals().splitlines(),
                         ['role_manager\t%', 'role_service_advisor\t%', 'role_technician\t%'])
        # Explicit, optional user setup consumes the already-provisioned roles.
        self.admin_sql((self.fixture / 'sql/08_demo_accounts.sql').read_text())
        self.assert_role_grants()
        customer = int(self.invoke('sp_CreateCustomer', 'Security provisioning', None, None))
        self.assertGreater(customer, 0)
        self.invoke('sp_CreateCustomer', 'Denied', None, None, user='tech_ben', error='ERROR 1370')
        parent, record = self.repair()
        stock = int(self.value('SELECT QuantityOnHand FROM Part WHERE PartID=1;'))
        self.actor('tech_ben', f'CALL sp_CompleteRepair({record},1,NULL,\'[{{"partId":1,"qty":1}}]\');')
        self.assertEqual(int(self.value('SELECT QuantityOnHand FROM Part WHERE PartID=1;')), stock - 1)
        other = int(self.invoke('sp_CreateRepair', parent, self.value('SELECT UTC_TIMESTAMP();'),
                                'Diagnostic', 'Manager permission', 1))
        self.invoke('sp_SetRepairStatus', other, 'In Progress', user='mgr_mike')
        self.invoke('sp_OverrideRepairCompletion', other, 'Verified by manager', user='mgr_mike')
        for user in ('sa_amy', 'tech_ben'):
            self.invoke('sp_OverrideRepairCompletion', other, 'Denied', user=user, error='ERROR 1370')
        for user in ('sa_amy', 'tech_ben', 'mgr_mike'):
            self.actor(user, "CALL sp_ValidateWorkflowTransition('Repair','Open','In Progress',NULL);",
                       error='ERROR 1370')
            self.actor(user, "UPDATE WorkflowState SET IsTerminal=IsTerminal;", error='ERROR 1142')
        self.assert_no_developer_grant_authority()

    def test_standalone_security_preserves_schema_data_and_live_policy(self):
        self.assert_success(self.build())
        self.value("DELETE FROM RoleProcedurePermission WHERE RoleType='Manager' AND ProcedureName='sp_CreateCustomer';")
        before = self.application_snapshot()
        result = self.build('--provision-security')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn('Application security provisioning succeeded:', result.stdout)
        self.assertIn('ADMIN OPERATION: 08_application_security.sql', result.stdout)
        self.assertNotIn('ADMIN OPERATION: 08_demo_accounts.sql', result.stdout)
        self.assertNotIn('PASS\t54', result.stdout)
        self.assertEqual(self.application_snapshot(), before)
        self.assertEqual(len(self.native_principals().splitlines()), 3)
        self.validate_current_schema()
        principals = self.native_principals()
        again = self.build('--provision-security')
        self.assertNotEqual(again.returncode, 0)
        self.assertIn('existing users/roles would collide', again.stderr)
        self.assertEqual(self.native_principals(), principals)
        self.assertEqual(self.application_snapshot(), before)

    def test_standalone_security_can_include_optional_demo_users(self):
        self.assert_success(self.build())
        before = self.application_snapshot()
        result = self.build('--provision-security', '--with-demo-accounts')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn('ADMIN OPERATION: 08_application_security.sql', result.stdout)
        self.assertIn('ADMIN OPERATION: 08_demo_accounts.sql', result.stdout)
        self.assertEqual(len(self.native_principals().splitlines()), 6)
        self.assertEqual(self.application_snapshot(), before)
        self.assert_role_grants()
        self.assertIn('repair_status\tOpen\t', self.actor('tech_ben', "CALL sp_ListIndicatorValues('repair_status');"))

    def test_schema_only_build_needs_inspection_but_no_account_administration(self):
        env = dict(self.build_env(), VSM_ADMIN_PASSWORD='Inspector#2026')
        result = subprocess.run(self.build_command('--admin-user', 'schema_inspector'),
                                env=env, text=True, capture_output=True, timeout=60)
        self.assert_success(result)
        self.assertEqual(self.native_principals(), '')
        for statement in ("CREATE USER 'inspector_denied'@'localhost';", "CREATE ROLE 'inspector_denied_role';"):
            self.assertNotEqual(self.account_sql('schema_inspector', 'Inspector#2026', statement,
                                                 check=False).returncode, 0)
        before = self.application_snapshot()
        result = subprocess.run(self.build_command('--dev-reset', '--with-application-security',
                                                   '--admin-user', 'schema_inspector'),
                                env=env, text=True, capture_output=True, timeout=60)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('Security administrator preflight missing privileges', result.stderr)
        self.assertEqual(self.application_snapshot(), before)
        self.assertEqual(self.native_principals(), '')
        self.assert_no_developer_grant_authority()

    def test_standalone_refuses_missing_or_changed_schema_before_creating_roles(self):
        result = self.build('--provision-security')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('requires an existing database', result.stderr)
        self.assertFalse(self.database_exists())
        self.assert_success(self.build())
        self.value('CREATE TABLE Unexpected(ID INT);')
        before = self.application_snapshot()
        result = self.build('--provision-security')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('schema mismatch', result.stderr)
        self.assertEqual(self.application_snapshot(), before)
        self.assertEqual(self.native_principals(), '')

    def test_native_collision_preserves_existing_principals_and_data(self):
        self.assert_success(self.build())
        self.admin_sql("CREATE USER 'sa_amy'@'localhost' ACCOUNT LOCK;")
        before = self.application_snapshot()
        principals = self.native_principals()
        for options in (('--provision-security',), ('--provision-security', '--with-demo-accounts')):
            result = self.build(*options)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('existing users/roles would collide', result.stderr)
            self.assertEqual(self.native_principals(), principals)
            self.assertEqual(self.application_snapshot(), before)

    def test_global_security_lock_refuses_concurrent_provisioning_before_mutation(self):
        self.assert_success(self.build())
        with self.schema_session() as holder:
            self.assertEqual(holder.run("SELECT GET_LOCK('vsm:application-security', 0);"), '1')
            result = self.build('--provision-security')
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('application-security provisioning lock', result.stderr)
            self.assertEqual(self.native_principals(), '')

    def test_changed_security_input_refuses_before_development_reset(self):
        self.assert_success(self.build())
        before = self.application_snapshot()
        path = self.fixture / 'sql/08_application_security.sql'
        path.write_text(path.read_text() + '\n-- Unreviewed role change\n')
        result = self.build('--dev-reset', '--with-application-security')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('input checksum mismatch: 08_application_security.sql', result.stderr)
        self.assertEqual(self.application_snapshot(), before)
        self.assertEqual(self.native_principals(), '')

    def test_security_and_demo_are_incompatible_with_read_only_validation(self):
        for options in (('--validate-only', '--with-application-security'),
                        ('--validate-only', '--with-demo-accounts'),
                        ('--validate-only', '--provision-security')):
            result = self.build(*options)
            self.assertEqual(result.returncode, 2)
            self.assertFalse(self.database_exists())
