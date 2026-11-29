"""Safe current builds. Always start a private, disposable MySQL server.

Run: python3 -B -m unittest discover -s tests -v
MYSQL_BIN and MYSQLD_BIN may select executables, never an existing server.
"""

import os
import shutil
import subprocess
import time
import unittest
import uuid


import mysql_test_support as support
from current_build_support import CurrentBuildTestCase

ROOT = support.ROOT


class SafeBuildTests(CurrentBuildTestCase):
    def test_existing_database_preserves_business_and_audit_rows(self):
        self.assert_success(self.build())
        self.sql(f"INSERT INTO `{self.database}`.Customer (CustomerID, Name) VALUES (9999, 'Keep me');")
        before = self.application_snapshot()
        result = self.build()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Refusing existing database", result.stderr)
        self.assertEqual(self.application_snapshot(), before)


    def test_explicit_development_reset_rebuilds_disposable_database(self):
        self.assert_success(self.build())
        self.sql(f"INSERT INTO `{self.database}`.Customer (CustomerID, Name) VALUES (9999, 'Reset me');")
        self.sql(f"INSERT INTO `{self.database}`.AuditLog (UserID, `Timestamp`, Action, AffectedEntity, NewValue) "
                 "VALUES (1, NOW(), 'Create', 'Customer', JSON_OBJECT('ResetMarker', TRUE));")
        self.assert_success(self.build("--dev-reset"))
        self.assertEqual(self.scalar(f"SELECT COUNT(*) FROM `{self.database}`.Customer WHERE CustomerID = 9999;"), "0")
        self.assertEqual(self.scalar(f"SELECT COUNT(*) FROM `{self.database}`.AuditLog "
                                     "WHERE JSON_EXTRACT(NewValue, '$.ResetMarker') = TRUE;"), "0")
        self.assertGreater(int(self.scalar(f"SELECT COUNT(*) FROM `{self.database}`.AuditLog;")), 0)


    def test_reset_rejects_non_development_database(self):
        protected = "vsm_keep_" + uuid.uuid4().hex[:12]
        self.grant_database(protected)
        self.addCleanup(lambda: self.sql(f"DROP DATABASE `{protected}`;"))
        self.sql(f"CREATE DATABASE `{protected}`; CREATE TABLE `{protected}`.Sentinel (ID INT); "
                 f"INSERT INTO `{protected}`.Sentinel VALUES (42);")
        result = self.build("--dev-reset", database=protected)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("development-only", result.stderr)
        self.assertEqual(self.scalar(f"SELECT ID FROM `{protected}`.Sentinel;"), "42")


    def test_failed_assertion_fails_build_and_stops_following_sql(self):
        path = self.fixture / 'sql/07_tests.sql'
        source = path.read_text()
        self.assertIn("'stable error code', IF(", source)
        self.replace_current_input('07_tests.sql', source.replace("'stable error code', IF(",
            "'stable error code', IF(FALSE AND ", 1) + '\nCREATE TABLE ShouldNotRun (ID INT);\n')
        result = self.build()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('FAIL', result.stdout)
        self.assertIn('Test suite failed', result.stderr)
        self.assertNotIn('Build succeeded:', result.stdout)
        log = next((self.fixture / 'logs').glob('*-build.log')).read_text()
        for text in ('Test suite failed', 'FINAL STATUS: FAILED', 'WORKTREE DIRTY: true'):
            self.assertIn(text, log)
        self.assertEqual(self.value("SELECT COUNT(*) FROM information_schema.TABLES "
            "WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='ShouldNotRun';"), '0')
        self.assert_no_developer_grant_authority()


    def test_sql_error_stops_current_file_and_later_files(self):
        path = self.fixture / "sql" / "02_indexes.sql"
        path.write_text(path.read_text() + "\nTHIS IS INVALID SQL;\nCREATE TABLE ShouldNotRun (ID INT);\n")
        result = self.build()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ERROR 1064", result.stderr)
        self.assertNotIn("Build succeeded:", result.stdout)
        self.assertEqual(self.scalar("SELECT COUNT(*) FROM information_schema.TABLES "
                                    f"WHERE TABLE_SCHEMA = '{self.database}' AND TABLE_NAME = 'ShouldNotRun';"), "0")
        self.assertEqual(self.scalar("SELECT COUNT(*) FROM information_schema.VIEWS "
                                    f"WHERE TABLE_SCHEMA = '{self.database}';"), "0")
        self.assertEqual(self.scalar(f"SELECT COUNT(*) FROM `{self.database}`.Customer;"), "0")


    def test_missing_file_refuses_before_even_an_explicit_reset(self):
        self.sql(f"CREATE DATABASE `{self.database}`; CREATE TABLE `{self.database}`.Sentinel (ID INT); "
                 f"INSERT INTO `{self.database}`.Sentinel VALUES (42);")
        (self.fixture / "sql" / "06_sample_data.sql").unlink()
        result = self.build("--dev-reset")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("06_sample_data.sql", result.stderr)
        self.assertEqual(self.scalar(f"SELECT ID FROM `{self.database}`.Sentinel;"), "42")


    def test_direct_source_entry_point_refuses_before_any_ddl(self):
        result = self.sql((self.fixture / "sql" / "build.sql").read_text(), check=False)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("direct SOURCE builds are disabled", result.stderr)
        self.assertFalse(self.database_exists("vehicle_service_maintenance"))


    def test_schema_create_guard_preserves_an_existing_database(self):
        self.sql(f"CREATE DATABASE `{self.database}`; CREATE TABLE `{self.database}`.Sentinel (ID INT); "
                 f"INSERT INTO `{self.database}`.Sentinel VALUES (42);")
        schema = (self.fixture / "sql" / "01_schema.sql").read_text()
        result = self.sql(schema.replace("vehicle_service_maintenance", self.database), check=False)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ERROR 1007", result.stderr)
        self.assertEqual(self.scalar(f"SELECT ID FROM `{self.database}`.Sentinel;"), "42")
        self.assertEqual(self.scalar("SELECT COUNT(*) FROM information_schema.TABLES "
                                    f"WHERE TABLE_SCHEMA = '{self.database}';"), "1")


    def test_demo_principals_are_untouched_and_opt_in_refuses_collisions(self):
        self.admin_sql("CREATE ROLE 'role_service_advisor'; "
                       "CREATE USER 'sa_amy'@'localhost' IDENTIFIED BY 'Unrelated-test-only';")
        metadata = ("SELECT User,Host FROM mysql.user WHERE User IN ('role_service_advisor','sa_amy'); "
                    "SELECT User,Host,Db,Table_name FROM mysql.tables_priv WHERE User IN ('role_service_advisor','sa_amy'); "
                    "SELECT User,Host,Db,Routine_name,Proc_priv FROM mysql.procs_priv WHERE User IN ('role_service_advisor','sa_amy');")
        before = self.admin_scalar(metadata)
        for options in ((), ('--with-demo-accounts',)):
            with self.subTest(options=options):
                result = self.build(*options)
                self.assertNotEqual(result.returncode, 0)
                self.assertFalse(self.database_exists())
                self.assertTrue('existing application principals' in result.stderr or 'existing users/roles' in result.stderr, result.stderr)
        self.sql(f'CREATE DATABASE `{self.database}`; CREATE TABLE `{self.database}`.Sentinel(ID INT); '
                 f'INSERT INTO `{self.database}`.Sentinel VALUES(42);')
        data = self.application_snapshot()
        for options in (('--dev-reset',), ('--dev-reset', '--with-demo-accounts')):
            with self.subTest(options=options):
                result = self.build(*options)
                self.assertNotEqual(result.returncode, 0)
                self.assertTrue('existing application principals' in result.stderr or 'existing users/roles' in result.stderr, result.stderr)
                self.assertEqual(self.application_snapshot(), data)
        self.assertEqual(self.admin_scalar(metadata), before)
        self.account_sql('sa_amy', 'Unrelated-test-only', 'SELECT 1;')
        self.assertEqual(self.admin_scalar("SELECT COUNT(*) FROM mysql.user WHERE User IN "
            "('role_technician','role_manager','tech_ben','mgr_mike');"), '0')


    def test_current_sql_assertions_and_six_real_login_permission_cases(self):
        self.addCleanup(lambda: self.admin_sql("DROP USER IF EXISTS 'sa_amy'@'localhost', 'tech_ben'@'localhost', 'mgr_mike'@'localhost'; "
                                        "DROP ROLE IF EXISTS 'role_service_advisor', 'role_technician', 'role_manager';"))
        result = self.build("--with-demo-accounts")
        self.assert_success(result)
        self.assertIn("PASS\t45\n", result.stdout)
        self.assertNotIn("\tFAIL\t", result.stdout)
        self.assertNotIn("\tSKIP\t", result.stdout)
        # Also execute the existing manual T-11 permission cases using real logins.
        cases = [
            ("tech_ben", "Tech#2026", "SELECT COUNT(*) FROM Part;", None),
            ("tech_ben", "Tech#2026", "UPDATE Customer SET Name = 'Denied' WHERE CustomerID = 1;", "ERROR 1142"),
            ("tech_ben", "Tech#2026", "SELECT * FROM Invoice;", "ERROR 1142"),
            ("sa_amy", "Advisor#2026", "SELECT COUNT(*) FROM Customer;", None),
            ("sa_amy", "Advisor#2026", "CALL sp_CompleteRepair(6, 1, 2, NULL);", "ERROR 1370"),
            ("sa_amy", "Advisor#2026", "SELECT * FROM AuditLog;", "ERROR 1142"),
        ]
        for user, password, statement, error in cases:
            with self.subTest(user=user, statement=statement):
                env = os.environ.copy()
                env["MYSQL_PWD"] = password
                check = subprocess.run([self.mysql, "--no-defaults", "--protocol=SOCKET",
                                        f"--socket={self.socket}", f"--user={user}",
                                        f"--database={self.database}", "--batch", "--skip-force"],
                                       env=env, input=statement, text=True,
                                       stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=10)
                if error:
                    self.assertNotEqual(check.returncode, 0)
                    self.assertIn(error, check.stderr)
                else:
                    self.assertEqual(check.returncode, 0, check.stderr)


    def test_clean_clone_build_from_another_directory_has_revision_and_test_log(self):
        clone = self.server_dir / ('clone_' + uuid.uuid4().hex[:8])
        subprocess.run(['git', 'clone', '--quiet', str(self.fixture), str(clone)], check=True)
        self.addCleanup(lambda: shutil.rmtree(clone))
        result = self.build(root=clone, cwd=self.server_dir)
        self.assert_success(result)
        sha = subprocess.check_output(['git', '-C', str(clone), 'rev-parse', 'HEAD'], text=True).strip()
        logs = list((clone / 'logs').glob('*-build.log'))
        self.assertEqual(len(logs), 1)
        log = logs[0].read_text()
        for text in ('SOURCE COMMIT: '+sha, 'WORKTREE DIRTY: false', 'MYSQL CLIENT:',
                     'MYSQL SERVER AND SETTINGS:', 'PREFLIGHT: PASS', 'OPERATION 01_schema.sql',
                     'OPERATION 07_tests.sql', 'PASS\t45', 'FINAL STATUS: SUCCESS'):
            self.assertIn(text, log)
        self.assertNotIn('OPERATION migration', log)
        self.assertNotIn('root@', log)
        self.validate_current_schema()


    def test_preflight_rejects_unsafe_server_defaults_before_ddl(self):
        old = self.scalar("SELECT @@global.sql_mode;")
        self.addCleanup(lambda: self.admin_sql("SET GLOBAL sql_mode = '" + old + "';"))
        self.admin_sql("SET GLOBAL sql_mode = 'NO_ENGINE_SUBSTITUTION';")
        result = self.build()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Required SQL modes", result.stderr)
        self.assertFalse(self.database_exists())


    def test_compatible_sql_mode_defaults_create_reproducible_objects(self):
        old = self.scalar("SELECT @@global.sql_mode;")
        self.addCleanup(lambda: self.admin_sql("SET GLOBAL sql_mode = '" + old + "';"))
        self.admin_sql("SET GLOBAL sql_mode = 'STRICT_TRANS_TABLES,NO_ENGINE_SUBSTITUTION';")
        result = self.build()
        self.assert_success(result)
        self.assertIn("SESSION SETTINGS: sql_mode=ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES", result.stdout)


    def test_preflight_rejects_non_durable_checkpoints_before_ddl(self):
        old = self.scalar("SELECT @@global.innodb_flush_log_at_trx_commit;")
        self.addCleanup(lambda: self.admin_sql("SET GLOBAL innodb_flush_log_at_trx_commit = " + old + ";"))
        self.admin_sql("SET GLOBAL innodb_flush_log_at_trx_commit = 2;")
        result = self.build()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("innodb_flush_log_at_trx_commit", result.stderr)
        self.assertFalse(self.database_exists())

    def test_manifest_order_and_nested_sources_refuse_before_creation(self):
        path = self.fixture / 'sql/build.sql'
        original = path.read_text()
        path.write_text(original.replace('SOURCE 04_procedures.sql', 'SOURCE swapped.sql')
                        .replace('SOURCE 03_views_reports.sql', 'SOURCE 04_procedures.sql')
                        .replace('SOURCE swapped.sql', 'SOURCE 03_views_reports.sql'))
        result = self.build()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('Invalid build input order', result.stderr)
        self.assertFalse(self.database_exists())
        path.write_text(original)
        nested = self.fixture / 'sql/04_procedures.sql'
        nested.write_text('SOURCE 01_schema.sql\n' + nested.read_text())
        result = self.build()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('Nested SOURCE', result.stderr)
        self.assertFalse(self.database_exists())

    def test_current_fresh_build_does_not_require_historical_sql(self):
        shutil.rmtree(self.fixture / 'sql/legacy')
        shutil.rmtree(self.fixture / 'sql/migrations')
        (self.fixture / 'sql/09_schema_migrations.sql').unlink()
        result = self.build()
        self.assert_success(result)
        self.assertIn('PASS\t45', result.stdout)
        self.assertIn('ADMINISTRATIVE ACCOUNT: vsm_admin@localhost', result.stdout)
        self.assertNotIn('OPERATION migration', result.stdout)
        self.validate_current_schema()

    def test_wrong_deployed_object_fails_validation_and_retains_database(self):
        path = self.fixture / 'sql/04_procedures.sql'
        source = path.read_text()
        self.assertIn("RETURN 'retry_transaction';", source)
        path.write_text(source.replace("RETURN 'retry_transaction';", "RETURN 'wrong_action';"))
        result = self.build()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('schema mismatch', result.stderr)
        self.assertIn('FUNCTION:fn_errorcalleraction', result.stderr)
        self.assertNotIn('Build succeeded:', result.stdout)
        self.assertTrue(self.database_exists())
        before = self.application_snapshot()
        again = self.build()
        self.assertNotEqual(again.returncode, 0)
        self.assertIn('Refusing existing database', again.stderr)
        self.assertEqual(self.application_snapshot(), before)
        self.assert_no_developer_grant_authority()

    def test_interrupted_fresh_installation_is_retained_and_not_replayed(self):
        path = self.fixture / 'sql/02_indexes.sql'
        path.write_text('SELECT SLEEP(30);\n' + path.read_text())
        process = subprocess.Popen(self.build_command(), env=self.build_env(), text=True,
                                   stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        connection = None
        try:
            for _ in range(200):
                connection = self.scalar("SELECT ID FROM information_schema.PROCESSLIST "
                    f"WHERE DB='{self.database}' AND INFO LIKE 'SELECT SLEEP(30)%';")
                if connection:
                    break
                if process.poll() is not None:
                    self.fail('Build stopped before the interruption point: ' + ''.join(process.communicate()))
                time.sleep(0.05)
            self.assertTrue(connection, 'Build did not reach the pre-index interruption point')
            process.kill()
            process.communicate(timeout=10)
            self.sql(f'KILL CONNECTION {int(connection)};')
            self.assertTrue(self.database_exists())
            before = self.application_snapshot()
            result = self.build()
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('Refusing existing database', result.stderr)
            self.assertEqual(self.application_snapshot(), before)
            self.assertNotIn('Build succeeded:', result.stdout)
            self.assert_no_developer_grant_authority()
        finally:
            if process.poll() is None:
                process.kill()
                process.communicate(timeout=10)
            if connection:
                # It may already be gone after the explicit kill above.
                self.sql(f'KILL CONNECTION {int(connection)};', check=False)

    def test_current_builds_reproduce_fixture_payloads_and_native_json_types(self):
        self.assert_success(self.build())
        data = self.fixture_payloads()
        self.assertEqual(len(data), 38)
        types = self.audit_json_types()
        self.validate_current_schema()
        other = self.database + '_second'
        self.grant_database(other)
        self.addCleanup(lambda: self.sql(f'DROP DATABASE IF EXISTS `{other}`;'))
        self.assert_success(self.build(database=other))
        with self.selected_database(other):
            self.validate_current_schema()
            self.assertEqual(self.fixture_payloads(), data)
            self.assertEqual(self.audit_json_types(), types)


if __name__ == "__main__":
    unittest.main()
