"""The one-command GUI setup runs only on disposable MySQL servers."""

import json
import subprocess
import sys
import uuid

from current_build_support import CurrentBuildTestCase
from accounts import database_scope
from database import Session
from setup_gui import QuietLog, load_gui_policy, resolve_employees
from schema_validation import load_contract
from service_provisioning import ProvisioningError, parse_grants


class GuiSetupTests(CurrentBuildTestCase):
    def setUp(self):
        super().setUp()
        self.service_password = uuid.uuid4().hex + "'\\"
        self.addCleanup(lambda: self.admin_sql("DROP USER IF EXISTS 'shop_service'@'localhost'; DROP ROLE IF EXISTS 'shop_service_calls'@'%';"))

    def setup_gui(self, *options, database=None, secret=None):
        return subprocess.run([sys.executable, '-B', str(self.fixture / 'scripts/setup_gui.py'), '--seed-profile', 'fixtures',
            '--mysql', self.mysql, '--socket', self.socket, '--database', database or self.database, *options],
            env=dict(self.build_env(), VSM_SERVICE_PASSWORD=self.service_password if secret is None else secret),
            text=True, capture_output=True, timeout=120)

    def ok(self, result):
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        for secret in (self.service_password, self.developer_password, self.admin_password):
            self.assertNotIn(secret, result.stdout + result.stderr)

    def service(self, sql, check=True):
        return self.account_sql('shop_service', self.service_password, f'USE `{self.database}`; ' + sql, check)

    def test_plan_is_read_only_then_one_command_installs_complete_exact_configuration(self):
        self.ok(self.setup_gui('--plan', secret=''))
        self.assertFalse(self.database_exists())
        self.assertEqual(self.admin_scalar("SELECT COUNT(*) FROM mysql.user WHERE User IN ('shop_service','shop_service_calls','role_manager');"), '0')
        result = self.setup_gui()
        self.ok(result)
        self.assertIn('GUI SETUP SUCCESS:', result.stdout)
        report = json.loads(next(line.split('GUI SETUP RESULT: ')[1] for line in result.stdout.splitlines() if line.startswith('GUI SETUP RESULT: ')))
        self.assertEqual((report['guiRows'], report['executeGrants'], report['delegationPairs'], report['postApplyPlan']), (361, 35, 59, 'noop'))
        self.assertEqual(self.value("SELECT COUNT(*) FROM IndicatorValue WHERE IndicatorName LIKE 'gui!_%' ESCAPE '!';"), '361')
        self.assertEqual(self.value('SELECT COUNT(*) FROM PrincipalDelegation;'), '59')
        self.assertEqual(self.value("SELECT COUNT(*) FROM DatabasePrincipal WHERE SessionAccount='shop_service@localhost' AND PrincipalType='Service' AND UserID IS NULL;"), '1')
        policy, tables, procedures = load_gui_policy(self.fixture, load_contract(self.fixture / 'sql'))
        grants = self.service("SHOW GRANTS FOR CURRENT_USER USING 'shop_service_calls'@'%';").stdout
        actual, roles = parse_grants(grants, self.database)
        expected = {('select', self.database.lower(), table.lower(), column.lower()) for table, columns in tables.items() for column in columns}
        expected |= {('execute', self.database.lower(), name.lower(), '') for name in procedures}
        self.assertEqual(actual, expected)
        self.assertEqual(roles, {('shop_service_calls', '%')})
        ids = {name: int(self.value(f"SELECT UserID FROM UserAccount WHERE Username='{name}';")) for name in policy['employees']}
        native_pairs = {tuple(json.loads(line)) for line in self.value('SELECT JSON_ARRAY(UserID,ProcedureName) FROM PrincipalDelegation;').splitlines()}
        self.assertEqual(native_pairs, {(ids[name], procedure) for name, employee in policy['employees'].items() for procedure in employee['procedures']})
        # OIDC GUI setup never creates native demo logins with sample passwords.
        self.assertEqual(self.admin_scalar("SELECT COUNT(*) FROM mysql.user WHERE User IN ('sa_amy','mgr_mike','tech_ben');"), '0')
        for sql in ("SELECT Description FROM IndicatorValue LIMIT 1;", 'SELECT HistoryID FROM RepairHistory LIMIT 1;', 'SELECT CustomerID,Name FROM Customer LIMIT 1;'):
            self.service(sql)
        for sql in ('UPDATE Customer SET Name=Name;', 'UPDATE Vehicle SET VIN=VIN;',
                    "INSERT INTO IndicatorValue VALUES ('gui_screen','forged','invalid',1);",
                    "CALL sp_ListAuditTrail('Part',NULL,NULL,NULL,NULL,NULL,1);",
                    "CALL sp_ValidateWorkflowTransition('Repair','Open','In Progress',NULL);"):
            self.assertNotEqual(self.service(sql, check=False).returncode, 0)
        self.validate_current_schema()

    def test_authorized_booking_and_audit_and_unapproved_actor_are_enforced_immediately(self):
        self.ok(self.setup_gui())
        mike = self.value("SELECT UserID FROM UserAccount WHERE Username='mgr_mike';")
        amy = self.value("SELECT UserID FROM UserAccount WHERE Username='sa_amy';")
        ben = self.value("SELECT UserID FROM UserAccount WHERE Username='tech_ben';")
        appointment = self.service(f"CALL sp_CreateServiceAppointment(1,5,1,{amy},TIMESTAMP(UTC_DATE()+INTERVAL 950 DAY,'09:00:00'),'Fresh GUI booking',60);").stdout.strip()
        self.assertEqual(self.value(f'SELECT CreatedByUserID FROM ServiceAppointment WHERE AppointmentID={int(appointment)};'), amy)
        self.service(f"CALL sp_SetServiceAppointmentStatus({int(appointment)},'Checked In',NULL,{amy});")
        self.service(f"CALL sp_ListAuditTrailForActor({mike},'ServiceAppointment',NULL,NULL,NULL,NULL,NULL,1);")
        for user in (amy, ben):
            self.assertNotEqual(self.service(f"CALL sp_ListAuditTrailForActor({user},'ServiceAppointment',NULL,NULL,NULL,NULL,NULL,1);", check=False).returncode, 0)
        self.assertNotEqual(self.service(f"CALL sp_SetServiceAppointmentStatus({int(appointment)},'In Progress',NULL,{ben});", check=False).returncode, 0)

    def test_rerun_or_second_database_refuses_without_changing_existing_database_or_grants(self):
        self.ok(self.setup_gui())
        before = self.application_snapshot()
        grants = self.service("SHOW GRANTS FOR CURRENT_USER USING 'shop_service_calls'@'%';").stdout
        result = self.setup_gui()
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn('GUI SETUP SUCCESS:', result.stdout)
        self.assertIn('already exists', result.stdout)
        other = 'vsm_dev_other_' + uuid.uuid4().hex[:8]
        self.grant_database(other)
        result = self.setup_gui(database=other)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('native accounts/roles already exist', result.stdout)
        self.assertFalse(self.database_exists(other))
        self.assertEqual(self.application_snapshot(), before)
        self.assertEqual(self.service("SHOW GRANTS FOR CURRENT_USER USING 'shop_service_calls'@'%';").stdout, grants)

    def test_existing_service_collision_is_refused_before_any_build(self):
        self.admin_sql(f"CREATE USER 'shop_service'@'localhost' IDENTIFIED BY '{uuid.uuid4().hex}';")
        result = self.setup_gui()
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(self.database_exists())
        self.assertEqual(self.admin_scalar("SELECT COUNT(*) FROM mysql.user WHERE User='role_manager';"), '0')

    def test_empty_service_secret_bad_admin_and_insufficient_grant_authority_refuse_before_build(self):
        self.assertNotEqual(self.setup_gui(secret='').returncode, 0)
        self.assertFalse(self.database_exists())
        original = self.build_env
        self.build_env = lambda: dict(original(), VSM_ADMIN_PASSWORD=uuid.uuid4().hex)
        self.assertNotEqual(self.setup_gui().returncode, 0)
        self.assertFalse(self.database_exists())
        self.build_env = original
        # This changes only the scoped developer grants on the private server.
        self.admin_sql(f'REVOKE CREATE ON `{database_scope(self.database)}`.* FROM \'vsm_developer\'@\'localhost\';')
        self.assertNotEqual(self.setup_gui().returncode, 0)
        self.assertFalse(self.database_exists())

    def test_failure_after_build_never_reports_success_or_runs_service_apply(self):
        # A reviewed disposable fault after the normal build: omit an expected
        # username from setup policy without changing SQL or weakening checks.
        path = self.fixture / 'scripts/gui-setup-policy.json'
        policy = json.loads(path.read_text())
        policy['employees']['missing_manager'] = policy['employees'].pop('mgr_mike')
        path.write_text(json.dumps(policy))
        result = self.setup_gui()
        self.assertNotEqual(result.returncode, 0)
        self.assertTrue(self.database_exists())
        self.assertIn('username is missing or ambiguous', result.stdout)
        self.assertIn('Setup is incomplete', result.stdout)
        self.assertNotIn('GUI SETUP SUCCESS:', result.stdout)
        self.assertEqual(self.admin_scalar("SELECT COUNT(*) FROM mysql.user WHERE User='shop_service';"), '0')
        self.assertEqual(self.value('SELECT COUNT(*) FROM PrincipalDelegation;'), '0')

    def test_resolves_non_seed_ids_and_rejects_role_drift_and_native_duplicate_names(self):
        self.assert_success(self.build('--with-application-security'))
        self.value("DELETE FROM DatabasePrincipal WHERE SessionAccount IN ('mgr_mike@localhost','sa_amy@localhost');")
        self.value("UPDATE UserAccount SET Username=CONCAT('archived_',Username) WHERE Username IN ('mgr_mike','sa_amy');")
        self.value("INSERT INTO UserAccount(UserID,Username,Name,RoleType,TechnicianID) VALUES (701,'mgr_mike','Mike','Manager',NULL),(903,'sa_amy','Amy','Service Advisor',NULL);")
        policy, _, _ = load_gui_policy(self.fixture, load_contract(self.fixture / 'sql'))
        command = [self.mysql, '--no-defaults', '--protocol=SOCKET', '--socket=' + self.socket, '--user=vsm_developer', '--batch', '--raw', '--skip-column-names', '--skip-force', '--unbuffered']
        with Session(command, self.build_env(), QuietLog()) as owner:
            owner.run(f'USE `{self.database}`;')
            employees, pairs = resolve_employees(owner, policy)
            self.assertEqual(employees['mgr_mike'], 701)
            self.assertEqual(employees['sa_amy'], 903)
            self.assertEqual({user for user, _ in pairs}, {701, 903, employees['tech_ben']})
            self.assertEqual({name for user, name in pairs if user == employees['tech_ben']}, {'sp_SetRepairStatus', 'sp_CompleteRepair'})
            self.value("UPDATE UserAccount SET RoleType='Service Advisor' WHERE UserID=701;")
            with self.assertRaises(ProvisioningError): resolve_employees(owner, policy)
            self.value("UPDATE UserAccount SET RoleType='Manager' WHERE UserID=701;")
            duplicate=self.sql(f"USE `{self.database}`; INSERT INTO UserAccount(UserID,Username,Name,RoleType,TechnicianID) VALUES (704,'mgr_mike','Duplicate','Manager',NULL);",check=False)
            self.assertNotEqual(duplicate.returncode,0)
