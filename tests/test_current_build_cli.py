"""Fresh-only entry point and read-only inspection on private MySQL servers."""

import shutil
import subprocess

from current_build_support import CurrentBuildTestCase


class CurrentBuildCLITests(CurrentBuildTestCase):
    def test_reversed_schema_boundaries_refuse_before_reset(self):
        self.sql(f'CREATE DATABASE `{self.database}`; CREATE TABLE `{self.database}`.Sentinel(ID INT); '
                 f'INSERT INTO `{self.database}`.Sentinel VALUES(42);')
        path = self.fixture / 'sql/01_schema.sql'
        source = path.read_text().replace('-- BEGIN APPLICATION TABLES\n', '-- TEMPORARY BOUNDARY\n')
        source = source.replace('-- BEGIN FOREIGN KEYS\n', '-- BEGIN APPLICATION TABLES\n')
        source = source.replace('-- TEMPORARY BOUNDARY\n', '-- BEGIN FOREIGN KEYS\n')
        self.replace_current_input('01_schema.sql', source)
        result = self.build('--dev-reset')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('schema phase boundary', result.stderr)
        self.assertEqual(self.value('SELECT ID FROM Sentinel;'), '42')

    def test_missing_developer_build_privileges_refuse_before_reset(self):
        self.sql(f'CREATE DATABASE `{self.database}`; CREATE TABLE `{self.database}`.Sentinel(ID INT); '
                 f'INSERT INTO `{self.database}`.Sentinel VALUES(42);')
        from accounts import database_scope
        scope = database_scope(self.database)
        for privilege in ('CREATE', 'INDEX', 'REFERENCES', 'TRIGGER'):
            with self.subTest(privilege=privilege):
                self.admin_sql(f"REVOKE {privilege} ON `{scope}`.* FROM 'vsm_developer'@'localhost';")
                try:
                    result = self.build('--dev-reset')
                    self.assertNotEqual(result.returncode, 0)
                    self.assertIn('preflight missing privileges', result.stderr)
                    self.assertIn(privilege, result.stderr)
                    self.assertEqual(self.value('SELECT ID FROM Sentinel;'), '42')
                finally:
                    self.admin_sql(f"GRANT {privilege} ON `{scope}`.* TO 'vsm_developer'@'localhost';")

    def test_role_only_creator_privileges_cannot_authorize_a_definer_build_reset(self):
        from accounts import database_scope
        scope = database_scope(self.database)
        self.sql(f'CREATE DATABASE `{self.database}`; CREATE TABLE `{self.database}`.Sentinel(ID INT); '
                 f'INSERT INTO `{self.database}`.Sentinel VALUES(42);')
        self.admin_sql(f"CREATE ROLE 'role_build_creator'; GRANT CREATE ON `{scope}`.* TO 'role_build_creator'; "
                       "GRANT 'role_build_creator' TO 'vsm_developer'@'localhost'; "
                       "SET DEFAULT ROLE 'role_build_creator' TO 'vsm_developer'@'localhost'; "
                       f"REVOKE CREATE ON `{scope}`.* FROM 'vsm_developer'@'localhost';")
        def cleanup():
            self.admin_sql(f"GRANT CREATE ON `{scope}`.* TO 'vsm_developer'@'localhost'; "
                           "SET DEFAULT ROLE NONE TO 'vsm_developer'@'localhost'; "
                           "REVOKE 'role_build_creator' FROM 'vsm_developer'@'localhost'; DROP ROLE 'role_build_creator';")
        self.addCleanup(cleanup)
        result = self.build('--dev-reset')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('preflight missing privileges: CREATE', result.stderr)
        self.assertEqual(self.value('SELECT ID FROM Sentinel;'), '42')

    def test_removed_upgrade_options_refuse_before_connecting_or_changing_data(self):
        self.sql(f'CREATE DATABASE `{self.database}`; CREATE TABLE `{self.database}`.Sentinel(ID INT); '
                 f'INSERT INTO `{self.database}`.Sentinel VALUES(42);')
        for options in (('--migrate',), ('--baseline',), ('--target-version', '1'),
                        ('--build-profile', 'legacy'), ('--build-profile', 'consolidated')):
            with self.subTest(options=options):
                result = self.build(*options)
                self.assertEqual(result.returncode, 2)
                self.assertIn('unrecognized arguments', result.stderr)
                self.assertNotIn('DATABASE SESSION:', result.stdout)
                self.assertEqual(self.value('SELECT ID FROM Sentinel;'), '42')

    def test_fresh_build_and_validation_use_only_the_current_runtime_files(self):
        required_scripts = {'build.py', 'accounts.py', 'database.py', 'schema_validation.py', 'demo_seed.py'}
        required_sql = {'build.sql', 'schema_contract.json', '01_schema.sql', '02_indexes.sql',
                        '03_views_reports.sql', '04_procedures.sql', '05_triggers_roles.sql',
                        '06_sample_data.sql', '07_tests.sql', '08_application_security.sql', '08_demo_accounts.sql'}
        for directory, required in (('scripts', required_scripts), ('sql', required_sql)):
            for path in (self.fixture / directory).iterdir():
                if path.name not in required:
                    if path.is_dir():
                        # Optional reporting/warehouse SQL is outside the ODS build.
                        shutil.rmtree(path)
                    else:
                        self.assertTrue(path.is_file())
                        path.unlink()
            self.assertEqual({path.name for path in (self.fixture / directory).iterdir()}, required)
        result = self.build('--with-demo-accounts')
        self.assert_success(result)
        self.assertIn('PASS\t54', result.stdout)
        result = self.build('--validate-only', '--admin-user', 'unavailable_admin')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn('CURRENT SCHEMA: VERIFIED (287 objects)', result.stdout)
        self.assertNotIn('ADMINISTRATIVE ACCOUNT:', result.stdout)
        self.assertEqual(len(self.application_snapshot()), 42)

    def test_validation_preserves_all_data_runtime_policy_principals_and_grants(self):
        self.assert_success(self.build('--with-demo-accounts'))
        self.account_sql('sa_amy', 'Advisor#2026', f'USE `{self.database}`; '
                         "CALL sp_CreateCustomer('Keep live data',NULL,NULL,NULL);")
        # Live application policy is administrator-managed, not reset to seed.
        self.sql(f"USE `{self.database}`; DELETE FROM RoleProcedurePermission "
                 "WHERE RoleType='Manager' AND ProcedureName='sp_CreateCustomer';")
        before = self.application_snapshot()
        grants = self.admin_scalar(f"SELECT User,Host,Routine_name,Proc_priv FROM mysql.procs_priv "
                                   f"WHERE Db='{self.database}' ORDER BY User,Host,Routine_name;")
        principals = self.admin_scalar('SELECT User,Host FROM mysql.user ORDER BY User,Host;')
        env = self.build_env()
        env.pop('VSM_ADMIN_PASSWORD')
        result = subprocess.run(self.build_command('--validate-only', '--admin-user', 'unavailable_admin'),
                                env=env, text=True, capture_output=True, timeout=60)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn('Validation succeeded:', result.stdout)
        for forbidden in ('OPERATION ', 'ADMINISTRATIVE ACCOUNT:', 'PASS\t54', 'Building '):
            self.assertNotIn(forbidden, result.stdout)
        self.assertEqual(self.application_snapshot(), before)
        self.assertEqual(self.admin_scalar(f"SELECT User,Host,Routine_name,Proc_priv FROM mysql.procs_priv "
                                          f"WHERE Db='{self.database}' ORDER BY User,Host,Routine_name;"), grants)
        self.assertEqual(self.admin_scalar('SELECT User,Host FROM mysql.user ORDER BY User,Host;'), principals)
        self.assert_no_developer_grant_authority()

    def test_validation_never_executes_current_sql_or_assertion_files(self):
        self.assert_success(self.build())
        path = self.fixture / 'sql/04_procedures.sql'
        path.write_text(path.read_text() + '\nTHIS MUST NEVER EXECUTE;\n')
        path = self.fixture / 'sql/07_tests.sql'
        self.replace_current_input('07_tests.sql', path.read_text() + '\nTHIS MUST NEVER EXECUTE;\n')
        before = self.application_snapshot()
        result = self.build('--validate-only')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertNotIn('OPERATION ', result.stdout)
        self.assertEqual(self.application_snapshot(), before)

    def test_validation_refuses_a_missing_database_without_creating_one(self):
        result = self.build('--validate-only', '--admin-user', 'unavailable_admin')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('Validation requires an existing database', result.stderr)
        self.assertFalse(self.database_exists())
        self.assertNotIn('ADMINISTRATIVE ACCOUNT:', result.stdout)
        self.assertIn('FINAL STATUS: FAILED', result.stdout)

    def test_validation_rejects_destructive_or_administrative_combinations(self):
        self.assert_success(self.build())
        before = self.application_snapshot()
        for options in (('--dev-reset',), ('--with-demo-accounts',), ('--admin-password',)):
            with self.subTest(options=options):
                result = self.build('--validate-only', *options)
                self.assertEqual(result.returncode, 2)
                self.assertNotIn('DATABASE SESSION:', result.stdout)
                self.assertEqual(self.application_snapshot(), before)

    def test_validation_detects_changed_and_missing_definitions_without_writes(self):
        self.assert_success(self.build())
        self.sql(f'ALTER TABLE `{self.database}`.Customer ADD COLUMN Unexpected INT; '
                 f'DROP PROCEDURE `{self.database}`.sp_UpdateCustomer;')
        before = self.application_snapshot()
        contract = (self.fixture / 'sql/schema_contract.json').read_bytes()
        result = self.build('--validate-only')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('TABLE:customer', result.stderr)
        self.assertIn('PROCEDURE:sp_updatecustomer', result.stderr)
        self.assertEqual(self.application_snapshot(), before)
        self.assertEqual((self.fixture / 'sql/schema_contract.json').read_bytes(), contract)
        self.assertNotIn('ADMINISTRATIVE ACCOUNT:', result.stdout)

    def test_validation_rejects_changed_definers_even_with_identical_view_bodies(self):
        self.assert_success(self.build())
        create = self.value('SHOW CREATE VIEW vw_AuditTrail;').split('\t')[1]
        self.assertIn('DEFINER=`vsm_developer`@`localhost`', create)
        self.admin_sql(f'USE `{self.database}`; ' + create.replace('CREATE ALGORITHM', 'CREATE OR REPLACE ALGORITHM', 1)
                       .replace('DEFINER=`vsm_developer`@`localhost`', 'DEFINER=CURRENT_USER', 1) + ';')
        before = self.application_snapshot()
        result = self.build('--validate-only')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('definer mismatch: VIEWS', result.stderr)
        self.assertEqual(self.application_snapshot(), before)

    def test_validation_runs_on_a_read_only_server_with_no_creation_preconditions(self):
        self.assert_success(self.build())
        before = self.application_snapshot()
        self.addCleanup(lambda: self.admin_sql('SET GLOBAL read_only=OFF; SET GLOBAL innodb_flush_log_at_trx_commit=1;'))
        self.admin_sql('SET GLOBAL read_only=ON; SET GLOBAL innodb_flush_log_at_trx_commit=2;')
        result = self.build('--validate-only', '--admin-user', 'unavailable_admin')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(self.application_snapshot(), before)
        refused = self.build('--dev-reset')
        self.assertNotEqual(refused.returncode, 0)
        self.assertIn('writable server', refused.stderr)
        self.assertEqual(self.application_snapshot(), before)

    def test_validation_does_not_require_the_build_lock(self):
        self.assert_success(self.build())
        from database import checksum
        with self.schema_session() as blocker:
            lock = 'vsm:build:' + checksum(self.database.encode())[:40]
            self.assertEqual(blocker.run(f"SELECT GET_LOCK('{lock}',0);"), '1')
            result = self.build('--validate-only')
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            refused = self.build('--dev-reset')
            self.assertNotEqual(refused.returncode, 0)
            self.assertIn('database build lock', refused.stderr)

    def test_invalid_manifest_and_missing_schema_boundary_refuse_before_reset(self):
        self.sql(f'CREATE DATABASE `{self.database}`; CREATE TABLE `{self.database}`.Sentinel(ID INT); '
                 f'INSERT INTO `{self.database}`.Sentinel VALUES(42);')
        manifest = self.fixture / 'sql/build.sql'
        original = manifest.read_text()
        for tail in ('\nSOURCE migrations/001_baseline.sql\n', '\nSOURCE 01_schema.sql\n', '\nsource ../outside.sql\n'):
            with self.subTest(tail=tail):
                manifest.write_text(original + tail)
                result = self.build('--dev-reset')
                self.assertNotEqual(result.returncode, 0)
                self.assertIn('Invalid build input order', result.stderr)
                self.assertEqual(self.value('SELECT ID FROM Sentinel;'), '42')
        manifest.write_text(original)
        path = self.fixture / 'sql/01_schema.sql'
        self.replace_current_input('01_schema.sql', path.read_text().replace('-- BEGIN FOREIGN KEYS\n', ''))
        result = self.build('--dev-reset')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('schema phase boundary', result.stderr)
        self.assertEqual(self.value('SELECT ID FROM Sentinel;'), '42')
