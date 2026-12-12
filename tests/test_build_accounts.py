"""Least-privilege build checks, exclusively on private disposable servers."""

import subprocess
import sys
import uuid

import mysql_test_support as support
from current_build_support import CurrentBuildTestCase


class BuildAccountTests(CurrentBuildTestCase):

    def remove_demo_accounts(self):
        self.admin_sql("DROP USER IF EXISTS 'sa_amy'@'localhost', 'tech_ben'@'localhost', 'mgr_mike'@'localhost'; "
                       "DROP ROLE IF EXISTS 'role_service_advisor', 'role_technician', 'role_manager';")

    def assert_no_developer_grant_authority(self):
        self.assertEqual(self.admin_scalar(
            "SELECT COUNT(*) FROM mysql.procs_priv WHERE User = 'vsm_developer' "
            "AND FIND_IN_SET('Grant', Proc_priv);"), "0")
        self.assertNotIn("WITH GRANT OPTION", self.scalar("SHOW GRANTS;"))

    def test_default_build_and_all_object_definers_use_developer(self):
        result = self.build()
        self.assert_success(result)
        self.assertIn("DATABASE SESSION: vsm_developer@localhost", result.stdout)
        self.assertIn("ADMINISTRATIVE ACCOUNT: vsm_admin@localhost", result.stdout)
        self.assertIn("PASS\t54", result.stdout)
        self.assertNotIn("root@", result.stdout)
        for table in ("ROUTINES", "VIEWS", "TRIGGERS"):
            schema_column = {"ROUTINES": "ROUTINE_SCHEMA", "VIEWS": "TABLE_SCHEMA", "TRIGGERS": "TRIGGER_SCHEMA"}[table]
            self.assertEqual(self.scalar(f"SELECT DISTINCT DEFINER FROM information_schema.{table} "
                                         f"WHERE {schema_column} = '{self.database}';"), "vsm_developer@localhost")
        self.assert_no_developer_grant_authority()

    def test_current_build_and_validation_preserve_explicit_routine_grants(self):
        self.assert_success(self.build('--with-demo-accounts'))
        self.admin_sql("CREATE USER 'grant_receiver'@'localhost' ACCOUNT LOCK;")
        self.addCleanup(lambda: self.admin_sql("DROP USER 'grant_receiver'@'localhost';"))
        self.admin_sql(f"GRANT EXECUTE,ALTER ROUTINE ON PROCEDURE `{self.database}`.sp_CompleteRepair "
                       "TO 'grant_receiver'@'localhost' WITH GRANT OPTION;")
        query = ("SELECT User,Host,Routine_name,Proc_priv FROM mysql.procs_priv "
                 f"WHERE Db='{self.database}' AND User<>'vsm_developer' ORDER BY User,Host,Routine_name;")
        grants = self.admin_scalar(query)
        before = self.application_snapshot()
        self.validate_current_schema()
        self.assertEqual(self.application_snapshot(), before)
        self.assertEqual(self.admin_scalar(query), grants)
        self.assert_no_developer_grant_authority()

    def test_custom_developer_owns_objects_and_hidden_definitions_fail_closed(self):
        self.admin_sql("CREATE USER 'other_builder'@'localhost' IDENTIFIED BY 'Other#2026';")
        def cleanup():
            self.sql(f'DROP DATABASE IF EXISTS `{self.database}`;')
            self.admin_sql("DROP USER 'other_builder'@'localhost';")
        self.addCleanup(cleanup)
        scope = support.accounts.database_scope(self.database)
        self.admin_sql(f"GRANT {support.accounts.SCHEMA_PRIVILEGES} ON `{scope}`.* TO 'other_builder'@'localhost';")
        for table, columns in support.accounts.METADATA_COLUMNS.items():
            self.admin_sql(f"GRANT SELECT ({columns}) ON mysql.{table} TO 'other_builder'@'localhost';")
        env = self.build_env()
        env['MYSQL_PWD'] = 'Other#2026'
        result = subprocess.run(self.build_command('--user', 'other_builder'), env=env,
                                text=True, capture_output=True, timeout=60)
        self.assert_success(result)
        self.assertIn('PASS\t54', result.stdout)
        for table, column in [('ROUTINES','ROUTINE_SCHEMA'),('VIEWS','TABLE_SCHEMA'),('TRIGGERS','TRIGGER_SCHEMA')]:
            self.assertEqual(self.scalar(f"SELECT GROUP_CONCAT(DISTINCT DEFINER) FROM information_schema.{table} "
                                         f"WHERE {column}='{self.database}';"), 'other_builder@localhost')
        self.assertNotEqual(self.scalar("SELECT COUNT(*) FROM information_schema.ROUTINES "
            f"WHERE ROUTINE_SCHEMA='{self.database}' AND ROUTINE_DEFINITION IS NULL;"), '0')
        before = self.application_snapshot()
        with self.assertRaisesRegex(ValueError, 'Cannot inspect definition'):
            self.validate_current_schema()
        self.assertEqual(self.application_snapshot(), before)
        self.assertNotIn('SHOW_ROUTINE', self.scalar('SHOW GRANTS;'))
        self.assert_no_developer_grant_authority()

    def test_admin_inspection_is_required_for_current_fresh_builds(self):
        result = self.build('--admin-user', 'unavailable_admin')
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(self.database_exists())
        self.assert_success(self.build())
        before = self.application_snapshot()
        # Read-only inspection uses the developer connection; it neither needs
        # an administrative password nor performs account/grant operations.
        self.validate_current_schema()
        self.assertEqual(self.application_snapshot(), before)
        self.assert_no_developer_grant_authority()

    def test_bad_admin_credentials_refuse_creation_and_reset_before_ddl(self):
        result = self.build('--admin-user', 'unavailable_admin')
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(self.database_exists())
        self.sql(f'CREATE DATABASE `{self.database}`; CREATE TABLE `{self.database}`.Sentinel(ID INT); '
                 f'INSERT INTO `{self.database}`.Sentinel VALUES(42);')
        before = self.application_snapshot()
        result = self.build('--dev-reset', '--admin-user', 'unavailable_admin')
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.application_snapshot(), before)
        self.assert_no_developer_grant_authority()

    def test_bad_developer_password_has_no_fallback(self):
        env = self.build_env()
        env['MYSQL_PWD'] = 'wrong-password'
        result = subprocess.run(self.build_command(), env=env, text=True, capture_output=True, timeout=30)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('Access denied', result.stderr)
        self.assertFalse(self.database_exists())

    def test_root_and_admin_are_rejected_as_ordinary_build_accounts(self):
        for options in (("--user", "root"), ("--admin-user", "root"), ("--user", "vsm_admin")):
            with self.subTest(options=options):
                result = self.build(*options)
                self.assertNotEqual(result.returncode, 0)
                self.assertFalse(self.database_exists())

    def test_developer_cannot_create_accounts_delegate_or_change_server_settings(self):
        self.assert_success(self.build())
        statements = [
            "CREATE USER 'denied_user'@'localhost';",
            "CREATE ROLE 'denied_role';",
            "ALTER USER 'vsm_admin'@'localhost' IDENTIFIED BY 'Denied';",
            f"GRANT SELECT ON `{self.database}`.* TO 'vsm_admin'@'localhost';",
            f"GRANT EXECUTE ON PROCEDURE `{self.database}`.sp_CompleteRepair TO 'vsm_admin'@'localhost';",
            "GRANT SELECT ON *.* TO 'vsm_developer'@'localhost';",
            "SET GLOBAL sql_mode = 'NO_ENGINE_SUBSTITUTION';",
            "UPDATE mysql.user SET User = 'denied' WHERE User = 'vsm_admin';",
            f"CREATE DEFINER='root'@'localhost' PROCEDURE `{self.database}`.denied_definer() SELECT 1;",
        ]
        for statement in statements:
            with self.subTest(statement=statement):
                result = self.sql(statement, check=False)
                self.assertNotEqual(result.returncode, 0, statement)
                self.assertIn('denied', result.stderr.lower())
        self.assert_no_developer_grant_authority()

    def test_developer_is_limited_to_exact_schema_names(self):
        neighbor = self.database + '_neighbor'
        self.admin_sql(f"CREATE DATABASE `{neighbor}`; CREATE TABLE `{neighbor}`.Sentinel (ID INT); "
                       f"INSERT INTO `{neighbor}`.Sentinel VALUES (42);")
        self.addCleanup(lambda: self.admin_sql(f"DROP DATABASE `{neighbor}`;"))
        # A schema GRANT containing unescaped underscores would admit this name.
        lookalike = self.database.replace('_', 'x')
        for statement in (f"CREATE DATABASE `{lookalike}`;", f"SELECT * FROM `{neighbor}`.Sentinel;",
                          f"INSERT INTO `{neighbor}`.Sentinel VALUES (1);", f"DROP DATABASE `{neighbor}`;"):
            with self.subTest(statement=statement):
                self.assertNotEqual(self.sql(statement, check=False).returncode, 0)
        self.assertEqual(self.admin_scalar(f"SELECT ID FROM `{neighbor}`.Sentinel;"), '42')
        self.assertNotEqual(self.admin_sql("CREATE DATABASE unrelated_store;", check=False).returncode, 0)

    def test_privilege_metadata_access_excludes_hashes_and_unneeded_columns(self):
        self.sql("SELECT User, Host, Db, Table_name FROM mysql.tables_priv; "
                 "SELECT User, Host, Db, Routine_name, Proc_priv FROM mysql.procs_priv;")
        for query in ("SELECT authentication_string FROM mysql.user;", "SELECT * FROM mysql.user;",
                      "SELECT Table_priv FROM mysql.tables_priv;", "SELECT * FROM mysql.procs_priv;"):
            with self.subTest(query=query):
                self.assertNotEqual(self.sql(query, check=False).returncode, 0)
        self.assertNotEqual(self.admin_sql("SELECT authentication_string FROM mysql.user;", check=False).returncode, 0)
        self.assertNotIn('SHOW_ROUTINE', self.admin_scalar('SHOW GRANTS FOR CURRENT_USER;'))

    def test_developer_setup_account_has_no_operational_person_fallback(self):
        self.assert_success(self.build())
        result = self.sql(f"USE `{self.database}`; SET @app_user_id = 1; "
                          "CALL sp_CreateServiceAppointment(1, 5, 1, 1, CURDATE() + INTERVAL 130 DAY, 'Denied', 60);",
                          check=False)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('ERROR 52001 (', result.stderr)
        self.assertEqual(self.scalar(f"SELECT CONCAT(SessionAccount, ':', COALESCE(UserID, 'NULL')) "
                                     f"FROM `{self.database}`.AuditLog WHERE Action = 'Rejected' "
                                     "ORDER BY AuditLogID DESC LIMIT 1;"), 'vsm_developer@localhost:NULL')

    def test_admin_scope_provisioning_cli_uses_only_admin(self):
        database = "vsm_dev_cli_" + uuid.uuid4().hex[:8]
        # getpass reads /dev/tty when available, regardless of piped stdin.
        # Patch only this child process; manual accounts.py keeps real prompts.
        invoke_cli = """
import os
import runpy
import sys
from unittest.mock import patch

script = sys.argv.pop(1)
sys.path.insert(0, os.path.dirname(script))
with patch('getpass.getpass', return_value=os.environ['VSM_ADMIN_PASSWORD']) as prompt:
    runpy.run_path(script, run_name='__main__')
prompt.assert_called_once_with('vsm_admin connection password: ')
"""
        result = subprocess.run(
            [sys.executable, '-B', '-c', invoke_cli, str(self.fixture / 'scripts' / 'accounts.py'),
             '--mysql', self.mysql, '--socket', self.socket, '--database', database],
            stdin=subprocess.DEVNULL, env=self.build_env(), text=True, capture_output=True, timeout=30)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('completed as vsm_admin', result.stdout)
        self.assertNotIn('connection password:', result.stdout + result.stderr)
        self.assertNotIn(self.admin_password, result.stdout + result.stderr)
        self.sql(f"CREATE DATABASE `{database}`;")
        self.addCleanup(lambda: self.sql(f"DROP DATABASE `{database}`;"))

    def test_failed_demo_provisioning_retains_partial_build_without_developer_escalation(self):
        path = self.fixture / 'sql/08_demo_accounts.sql'
        self.replace_current_input('08_demo_accounts.sql', path.read_text() +
            "\nSIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Injected demo provisioning failure';\n")
        result = self.build('--with-demo-accounts')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('Injected demo provisioning failure', result.stderr)
        self.assertIn('ADMIN OPERATION: 08_demo_accounts.sql', result.stdout)
        self.assertNotIn('Build succeeded:', result.stdout)
        self.assertNotIn('root@', result.stdout)
        self.assertTrue(self.database_exists())
        self.assertEqual(self.admin_scalar("SELECT COUNT(*) FROM mysql.user WHERE User IN "
            "('role_service_advisor','role_technician','role_manager','sa_amy','tech_ben','mgr_mike');"), '6')
        before = self.application_snapshot()
        again = self.build()
        self.assertNotEqual(again.returncode, 0)
        self.assertIn('Refusing existing database', again.stderr)
        self.assertEqual(self.application_snapshot(), before)
        log = next((self.fixture / 'logs').glob('*-build.log')).read_text()
        self.assertIn('FINAL STATUS: FAILED', log)
        self.assert_no_developer_grant_authority()


class BinaryLoggingBuildTests(CurrentBuildTestCase):
    binary_logging = True

    def test_validation_needs_no_function_creation_authority_with_binary_logging(self):
        previous = self.admin_scalar('SELECT @@global.log_bin_trust_function_creators;')
        self.addCleanup(lambda: self.admin_sql(f'SET GLOBAL log_bin_trust_function_creators={int(previous)};'))
        self.admin_sql('SET GLOBAL log_bin_trust_function_creators=ON;')
        self.assert_success(self.build())
        before = self.application_snapshot()
        self.admin_sql('SET GLOBAL log_bin_trust_function_creators=OFF;')
        result = self.build('--validate-only', '--admin-user', 'unavailable_admin')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertNotIn('ADMINISTRATIVE ACCOUNT:', result.stdout)
        self.assertEqual(self.application_snapshot(), before)
        refused = self.build('--dev-reset')
        self.assertNotEqual(refused.returncode, 0)
        self.assertIn('log_bin_trust_function_creators', refused.stderr)
        self.assertEqual(self.application_snapshot(), before)

    def test_routine_creation_requires_admin_approved_binary_logging_setting(self):
        result = self.build()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('log_bin_trust_function_creators', result.stderr)
        self.assertFalse(self.database_exists())
        self.admin_sql('SET GLOBAL log_bin_trust_function_creators = ON;')
        result = self.build()
        self.assert_success(result)
        self.assertIn('DATABASE SESSION: vsm_developer@localhost', result.stdout)
