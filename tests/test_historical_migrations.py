"""Transitional migration-only regressions; retire with the execution runner.

Current build, security, and acceptance coverage lives in the current suites.
No current installation test inherits these historical profiles.
"""

import subprocess
import time

import mysql_test_support as support
from current_build_support import BuildInspectionMixin

# These tests use the immutable v006 checkout, independently of current files.
NEXT_VERSION = 7


class HistoricalMigrationTests(BuildInspectionMixin, support.Version006TestCase):
    build_profile = 'legacy'

    def test_migration_preserves_records_and_versions_changed_objects(self):
        self.assert_success(self.build("--target-version", "1"))
        self.sql(f"INSERT INTO `{self.database}`.Customer (CustomerID, Name) VALUES (9999, 'Keep through upgrade');")
        before = self.snapshot()
        result = self.build("--migrate")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(self.snapshot(), before)
        self.assertEqual(self.scalar("SELECT COUNT(*) FROM information_schema.STATISTICS "
                                     f"WHERE TABLE_SCHEMA = '{self.database}' AND INDEX_NAME = 'idx_Customer_Name';"), "1")
        self.assertEqual(self.scalar(f"SELECT migration_version FROM `{self.database}`.schema_object_versions "
                                     "WHERE object_type = 'TABLE' AND object_name = 'customer';"), "2")
        self.assertEqual(self.scalar(f"SELECT migration_version FROM `{self.database}`.schema_object_versions "
                                     "WHERE object_type = 'PROCEDURE' AND object_name = 'sp_completerepair';"), "6")

    def test_migrating_twice_is_a_noop(self):
        self.assert_success(self.build("--target-version", "1"))
        self.assertEqual(self.build("--migrate").returncode, 0)
        before = self.migration_history()
        rows = self.snapshot()
        result = self.build("--migrate")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(self.migration_history(), before)
        self.assertEqual(self.snapshot(), rows)
        self.assertNotIn("OPERATION migration", result.stdout)

    def test_modified_applied_migration_is_rejected(self):
        self.assert_success(self.build())
        before = self.migration_history()
        path = self.fixture / "sql" / "migrations" / "002_customer_name_index.sql"
        path.write_text(path.read_text() + "\n-- Edited after deployment\n")
        result = self.build("--migrate")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("checksum/filename mismatch", result.stderr)
        self.assertEqual(self.migration_history(), before)

    def test_out_of_order_files_are_rejected(self):
        self.assert_success(self.build())
        before = self.snapshot()
        self.add_migration(f"{NEXT_VERSION + 1:03d}_skipped_version.sql", "CREATE TABLE ShouldNotRun (ID INT);\n")
        result = self.build("--migrate")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Out-of-order", result.stderr)
        self.assertEqual(self.snapshot(), before)

    def test_unlisted_migration_is_rejected(self):
        self.assert_success(self.build())
        self.add_migration(f"{NEXT_VERSION:03d}_unlisted.sql", "CREATE TABLE ShouldNotRun (ID INT);\n", listed=False)
        result = self.build("--migrate")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("unlisted migration", result.stderr)

    def test_out_of_order_history_is_rejected(self):
        self.assert_success(self.build())
        self.sql(f"DELETE FROM `{self.database}`.schema_object_versions WHERE migration_version = 1; "
                 f"DELETE FROM `{self.database}`.schema_migrations WHERE version = 1;")
        result = self.build("--migrate")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Out-of-order migration history", result.stderr)

    def test_verified_baseline_adoption_preserves_existing_rows(self):
        self.assert_success(self.build("--target-version", "1"))
        self.remove_version_metadata()  # Simulate the pre-versioning schema.
        before = self.snapshot()
        rejected = self.build("--migrate")
        self.assertNotEqual(rejected.returncode, 0)
        self.assertIn("Unversioned database", rejected.stderr)
        result = self.build("--migrate", "--baseline")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("BASELINE SCHEMA VERIFICATION: PASS", result.stdout)
        self.assertEqual(self.snapshot(), before)

    def test_baseline_rejects_schema_drift_without_creating_history(self):
        self.assert_success(self.build("--target-version", "1"))
        self.remove_version_metadata()
        self.sql(f"ALTER TABLE `{self.database}`.Customer ADD COLUMN Unexpected INT NULL;")
        before = self.snapshot()
        result = self.build("--migrate", "--baseline")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Baseline schema mismatch: TABLE:customer", result.stderr)
        self.assertEqual(self.snapshot(), before)
        self.assertEqual(self.scalar("SELECT COUNT(*) FROM information_schema.TABLES "
                                     f"WHERE TABLE_SCHEMA = '{self.database}' AND TABLE_NAME = 'schema_migrations';"), "0")

    def test_deployed_routine_drift_is_rejected(self):
        self.assert_success(self.build())
        self.sql(f"DROP PROCEDURE `{self.database}`.sp_CompleteRepair;")
        result = self.build("--migrate")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Deployed object schema mismatch", result.stderr)
        self.assertIn("PROCEDURE:sp_completerepair", result.stderr)

    def test_failed_ddl_migration_is_recorded_and_never_retried(self):
        self.assert_success(self.build())
        before = self.snapshot()
        self.add_migration(f"{NEXT_VERSION:03d}_partial_failure.sql", "CREATE INDEX idx_Partial ON Customer (Phone);\nINVALID SQL;\n")
        result = self.build("--migrate")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.scalar(f"SELECT status FROM `{self.database}`.schema_migrations WHERE version = {NEXT_VERSION};"), "failed")
        self.assertEqual(self.scalar("SELECT COUNT(*) FROM information_schema.STATISTICS "
                                     f"WHERE TABLE_SCHEMA = '{self.database}' AND INDEX_NAME = 'idx_Partial';"), "1")
        again = self.build("--migrate")
        self.assertNotEqual(again.returncode, 0)
        self.assertIn(f"Incomplete migration {NEXT_VERSION} (failed): no retry", again.stderr)
        self.assertEqual(self.snapshot(), before)

    def test_killed_runner_leaves_durable_interrupted_migration(self):
        self.assert_success(self.build())
        before = self.snapshot()
        self.add_migration(f"{NEXT_VERSION:03d}_interruption.sql", "CREATE INDEX idx_Interrupted ON Customer (Phone);\nSELECT SLEEP(15);\n")
        process = subprocess.Popen(self.build_command("--migrate"), env=self.build_env(), text=True,
                                   stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        connection = None
        try:
            for _ in range(100):
                connection = self.scalar("SELECT ID FROM information_schema.PROCESSLIST "
                                         f"WHERE DB = '{self.database}' AND INFO LIKE 'SELECT SLEEP(15)%';")
                if connection:
                    break
                if process.poll() is not None:
                    self.fail("Migration exited before interruption: " + "".join(process.communicate()))
                time.sleep(0.05)
            self.assertTrue(connection, "Migration did not reach the post-DDL interruption point")
            process.kill()  # No Python cleanup/failure handler can run.
            process.communicate(timeout=10)
            self.sql(f"KILL CONNECTION {int(connection)};")  # Release only this private test session's lock.
        finally:
            if process.poll() is None:
                process.kill()
                process.communicate(timeout=10)
        self.assertEqual(self.scalar(f"SELECT status FROM `{self.database}`.schema_migrations WHERE version = {NEXT_VERSION};"), "applying")
        result = self.build("--migrate")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(f"Incomplete migration {NEXT_VERSION} (applying): no retry", result.stderr)
        self.assertEqual(self.snapshot(), before)

    def test_interrupted_history_initialization_is_rejected(self):
        self.assert_success(self.build("--target-version", "1"))
        self.remove_version_metadata()
        ddl = (self.fixture / "sql" / "09_schema_migrations.sql").read_text()
        self.sql(f"USE `{self.database}`;\n" + ddl)
        result = self.build("--migrate", "--baseline")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Interrupted migration initialization", result.stderr)

    def test_baseline_refuses_orphan_metadata_without_modifying_it(self):
        self.assert_success(self.build("--target-version", "1"))
        self.remove_version_metadata()
        self.sql(f"CREATE TABLE `{self.database}`.schema_object_versions (Sentinel INT); "
                 f"INSERT INTO `{self.database}`.schema_object_versions VALUES (42);")
        result = self.build("--migrate", "--baseline")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Orphan migration metadata", result.stderr)
        self.assertEqual(self.scalar(f"SELECT Sentinel FROM `{self.database}`.schema_object_versions;"), "42")

    def test_migration_lock_prevents_concurrent_execution(self):
        self.assert_success(self.build())
        name = f"migrations/{NEXT_VERSION:03d}_lock_test.sql"
        self.add_migration(f"{NEXT_VERSION:03d}_lock_test.sql", "CREATE INDEX idx_LockTest ON Customer (Phone);\nSELECT SLEEP(15);\n")
        process = subprocess.Popen(self.build_command("--migrate"), env=self.build_env(), text=True,
                                   stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        try:
            for _ in range(100):
                ready = self.scalar(f"SELECT COUNT(*) FROM `{self.database}`.schema_migrations "
                                     f"WHERE filename = '{name}' AND status = 'applying';") == "1"
                if ready:
                    break
                time.sleep(0.05)
            self.assertTrue(ready)
            second = self.build("--migrate")
            self.assertNotEqual(second.returncode, 0)
            self.assertIn("holds the database migration lock", second.stderr)
        finally:
            connection = self.scalar("SELECT ID FROM information_schema.PROCESSLIST "
                                     f"WHERE DB = '{self.database}' AND INFO LIKE 'SELECT SLEEP(15)%';")
            if connection:
                self.sql(f"KILL CONNECTION {int(connection)};")
            process.communicate(timeout=10)


class HistoricalMigrationAccountTests(BuildInspectionMixin, support.Version006TestCase):
    build_profile = 'legacy'
    legacy_routine_inspection = True

    def test_upgrade_preserves_data_and_restores_routine_privileges(self):
        self.addCleanup(self.remove_demo_accounts)
        self.admin_sql("CREATE USER 'grant_receiver'@'localhost';")
        self.addCleanup(lambda: self.admin_sql("DROP USER 'grant_receiver'@'localhost';"))
        self.assert_success(self.build("--target-version", "2", "--with-demo-accounts"))
        self.admin_sql(f"GRANT EXECUTE, ALTER ROUTINE ON PROCEDURE `{self.database}`.sp_CompleteRepair "
                       "TO 'grant_receiver'@'localhost' WITH GRANT OPTION;")
        query = ("SELECT User, Host, Routine_name, Proc_priv FROM mysql.procs_priv "
                 f"WHERE Db = '{self.database}' AND User <> 'vsm_developer' ORDER BY User, Routine_name;")
        before_grants = self.admin_scalar(query)
        before = self.snapshot()
        result = self.build("--migrate")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("DATABASE SESSION: vsm_developer@localhost", result.stdout)
        self.assertEqual(before, self.snapshot())
        # The reference reader is deliberately added by migration 003.
        actual = self.admin_scalar(query)
        self.assertEqual([line for line in actual.splitlines()
                          if 'sp_listindicatorvalues' not in line.lower() and 'sp_listaudittrail' not in line.lower()],
                         before_grants.splitlines())
        self.assert_no_developer_grant_authority()

    def test_legacy_definer_upgrade_uses_admin_for_metadata_only(self):
        self.admin_sql("CREATE USER 'legacy_builder'@'localhost' IDENTIFIED BY 'Legacy#2026';")
        def cleanup():
            self.sql(f"DROP DATABASE IF EXISTS `{self.database}`;")
            self.admin_sql("DROP USER 'legacy_builder'@'localhost';")
        self.addCleanup(cleanup)
        schema = support.accounts.database_scope(self.database)
        self.admin_sql(f"GRANT {support.accounts.SCHEMA_PRIVILEGES} ON `{schema}`.* TO 'legacy_builder'@'localhost';")
        for table, columns in support.accounts.METADATA_COLUMNS.items():
            self.admin_sql(f"GRANT SELECT ({columns}) ON mysql.{table} TO 'legacy_builder'@'localhost';")
        env = self.build_env()
        env['MYSQL_PWD'] = 'Legacy#2026'
        result = subprocess.run(self.build_command('--user', 'legacy_builder', '--target-version', '2'),
                                env=env, text=True, capture_output=True, timeout=60)
        self.assert_success(result)
        self.assertNotEqual(self.scalar("SELECT COUNT(*) FROM information_schema.ROUTINES "
                                        f"WHERE ROUTINE_SCHEMA = '{self.database}' AND ROUTINE_DEFINITION IS NULL;"), '0')
        before = self.snapshot()
        result = self.build('--migrate')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn('DATABASE SESSION: vsm_developer@localhost', result.stdout)
        self.assertIn('ADMIN metadata inspection:', result.stdout)
        self.assertEqual(before, self.snapshot())
        self.assertNotIn('SHOW_ROUTINE', self.scalar('SHOW GRANTS;'))
        self.assert_no_developer_grant_authority()

    def test_baseline_build_and_noop_upgrade_need_no_administrator_connection(self):
        result = self.build("--target-version", "2", "--admin-user", "unavailable_admin")
        self.assert_success(result)
        self.assertNotIn("ADMINISTRATIVE ACCOUNT", result.stdout)
        self.assertEqual(self.build("--migrate").returncode, 0)
        result = self.build("--migrate", "--admin-user", "unavailable_admin")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertNotIn("ADMINISTRATIVE ACCOUNT", result.stdout)

    def test_failed_migration_helper_removes_temporary_grant_authority(self):
        self.addCleanup(self.remove_demo_accounts)
        path = self.fixture / 'sql' / 'migrations' / '003_indicator_values.sql'
        sql = path.read_text()
        needle = '    CLOSE principals;'
        self.assertEqual(sql.count(needle), 1)
        path.write_text(sql.replace(needle, "    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Injected grant helper failure';\n" + needle))
        result = self.build('--with-demo-accounts')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('Injected grant helper failure', result.stderr)
        self.assertEqual(self.scalar(f"SELECT status FROM `{self.database}`.schema_migrations WHERE version = 3;"), 'failed')
        self.assert_no_developer_grant_authority()

class HistoricalCurrentRevisionMigrationTests(support.DisposableMySQLTestCase):
    fixture_ref = '17adbb8ea44babcf64494cba503b262d11cda729'

    def test_current_tools_preserve_historical_upgrade_and_separate_revision_scope(self):
        self.assert_success(self.build('--target-version','1'))
        self.sql(f"INSERT INTO `{self.database}`.Customer(CustomerID,Name) VALUES(9990,'Preserve upgrade');")
        result=self.build('--migrate')
        self.assertEqual(result.returncode,0,result.stdout+result.stderr)
        self.assertEqual(self.scalar(f'SELECT Name FROM `{self.database}`.Customer WHERE CustomerID=9990;'),'Preserve upgrade')
        self.assertEqual(self.scalar(f'SELECT MAX(version) FROM `{self.database}`.schema_migrations;'),'6')
        self.assertEqual(self.scalar("SELECT COUNT(*) FROM information_schema.TABLES "
            f"WHERE TABLE_SCHEMA='{self.database}' AND TABLE_NAME='schema_revisions';"),'0')


    def test_future_additive_migration_still_runs_once_on_current_revision(self):
        self.assert_success(self.build())
        self.add_migration('007_future_test.sql','CREATE TABLE FutureTest(ID INT PRIMARY KEY);\n')
        result=self.build('--migrate')
        self.assertEqual(result.returncode,0,result.stdout+result.stderr)
        before=self.migration_history()
        result=self.build('--migrate')
        self.assertEqual(result.returncode,0,result.stdout+result.stderr)
        self.assertEqual(self.migration_history(),before)
        self.assertEqual(self.scalar(f'SELECT status FROM `{self.database}`.schema_revisions;'),'installed')
