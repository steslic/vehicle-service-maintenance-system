"""Reporting setup must provision exact owner scope before creating a fresh database."""

import contextlib
import io
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from mysql_test_support import DisposableMySQLTestCase, ROOT
from accounts import SCHEMA_PRIVILEGES
import reporting_credentials


class ReportingSetupTests(DisposableMySQLTestCase):
    def setUp(self):
        super().setUp()
        self.reporting_database = 'vsm_dev_reporting_' + self.database.removeprefix('vsm_dev_')
        self.admin_file = self.fixture / 'admin.password'
        self.developer_file = self.fixture / 'developer.password'
        for path, password in ((self.admin_file, self.admin_password), (self.developer_file, self.developer_password)):
            path.touch(mode=0o600)
            path.write_text(password)
        self.addCleanup(lambda: self.admin_sql(f'DROP DATABASE IF EXISTS `{self.reporting_database}`;'))

    def command(self, script, password_file):
        return [sys.executable, '-B', str(ROOT / 'scripts' / script), '--mysql', self.mysql,
                '--socket', self.socket, '--database', self.reporting_database,
                '--password-file', str(password_file)]

    def run_script(self, script, password_file):
        result = subprocess.run(self.command(script, password_file), text=True, capture_output=True, timeout=30)
        for secret in (self.admin_password, self.developer_password):
            self.assertNotIn(secret, result.stdout + result.stderr)
        return result

    def test_fresh_selected_scope_provisioning_install_and_existing_database_refusal(self):
        before = set(self.scalar('SHOW GRANTS;').splitlines())
        denied = self.run_script('setup_reporting.py', self.developer_file)
        self.assertNotEqual(denied.returncode, 0)
        self.assertIn('First run scripts/accounts.py', denied.stderr)
        self.assertEqual(self.admin_scalar('SELECT COUNT(*) FROM information_schema.SCHEMATA '
                                         f"WHERE SCHEMA_NAME='{self.reporting_database}';"), '0')
        granted = self.run_script('accounts.py', self.admin_file)
        self.assertEqual(granted.returncode, 0, granted.stdout + granted.stderr)
        self.assertIn('completed as vsm_admin', granted.stdout)
        after = set(self.scalar('SHOW GRANTS;').splitlines())
        self.assertTrue(before <= after)
        self.assertEqual(len(after - before), 1, 'Only the selected reporting scope should be added')
        self.assertNotIn('WITH GRANT OPTION', '\n'.join(after))
        installed = self.run_script('setup_reporting.py', self.developer_file)
        self.assertEqual(installed.returncode, 0, installed.stdout + installed.stderr)
        self.assertIn(f'REPORTING SETUP SUCCESS: {self.reporting_database}.AppointmentCounts', installed.stdout)
        self.sql(f"INSERT INTO `{self.reporting_database}`.AppointmentCounts VALUES ('2026-12-06','Scheduled',5,UTC_TIMESTAMP(6));")
        repeated = self.run_script('setup_reporting.py', self.developer_file)
        self.assertNotEqual(repeated.returncode, 0)
        self.assertIn('already exists', repeated.stderr)
        self.assertEqual(self.scalar(f'SELECT AppointmentCount FROM `{self.reporting_database}`.AppointmentCounts;'), '5')
        neighbor = self.reporting_database.replace('_', 'x')
        rejected_neighbor = self.sql(f'CREATE DATABASE `{neighbor}`;', check=False)
        self.assertNotEqual(rejected_neighbor.returncode, 0, 'Underscores must not grant wildcard scope')

    def test_nonprivate_password_file_cannot_change_grants(self):
        before = self.scalar('SHOW GRANTS;')
        self.admin_file.chmod(0o644)
        result = self.run_script('accounts.py', self.admin_file)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('private', result.stderr)
        self.assertEqual(self.scalar('SHOW GRANTS;'), before)

    def test_explicit_admin_scope_extension_then_existing_provisioning_process(self):
        # Reproduce the installed server: project admin lacks the new scope.
        # An explicitly named private grantor restores only that selected scope.
        grantor = 'reporting_scope_owner'
        grantor_password = 'PrivateScopeOwner#2026'
        namespace = r'vsm\_%'
        self.admin_sql(f"CREATE USER '{grantor}'@'localhost' IDENTIFIED BY '{grantor_password}'; "
                       f"GRANT {SCHEMA_PRIVILEGES} ON `{namespace}`.* TO '{grantor}'@'localhost' WITH GRANT OPTION;")

        def restore_private_admin():
            self.account_sql(grantor, grantor_password,
                f"GRANT {SCHEMA_PRIVILEGES} ON `{namespace}`.* TO 'vsm_admin'@'localhost' WITH GRANT OPTION;")
            self.admin_sql(f"DROP USER '{grantor}'@'localhost';")

        self.addCleanup(restore_private_admin)
        self.admin_sql(f"REVOKE {SCHEMA_PRIVILEGES} ON `{namespace}`.* FROM 'vsm_admin'@'localhost';")
        original_admin_grants = set(self.admin_scalar('SHOW GRANTS;').splitlines())
        denied = self.run_script('accounts.py', self.admin_file)
        self.assertNotEqual(denied.returncode, 0)
        grantor_file = self.fixture / 'grantor.password'
        grantor_file.touch(mode=0o600)
        grantor_file.write_text(grantor_password)
        explicit = subprocess.run(self.command('accounts.py', grantor_file) +
            ['--authorize-admin', '--granting-user', grantor], text=True, capture_output=True, timeout=30)
        self.assertEqual(explicit.returncode, 0, explicit.stdout + explicit.stderr)
        self.assertNotIn(grantor_password, explicit.stdout + explicit.stderr)
        grants = self.admin_scalar('SHOW GRANTS;')
        self.assertIn(self.reporting_database.replace('_', r'\_'), grants)
        self.assertEqual(len(set(grants.splitlines()) - original_admin_grants), 1)
        self.assertNotIn('ALL PRIVILEGES ON *.*', grants)
        granted = self.run_script('accounts.py', self.admin_file)
        self.assertEqual(granted.returncode, 0, granted.stdout + granted.stderr)
        installed = self.run_script('setup_reporting.py', self.developer_file)
        self.assertEqual(installed.returncode, 0, installed.stdout + installed.stderr)
        self.assertIn('REPORTING SETUP SUCCESS', installed.stdout)


class ReportingCredentialHelperTests(unittest.TestCase):
    def test_separate_server_admin_entry_preserves_project_password_files(self):
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / 'warehouse/.reporting-credentials'
            target.mkdir(parents=True, mode=0o700)
            (target / 'admin.password').write_text('existing-project-password')
            output = io.StringIO()
            with patch.object(reporting_credentials, 'DIRECTORY', target), \
                    patch('sys.stdin.isatty', return_value=True), \
                    patch('builtins.input', return_value='server_owner'), \
                    patch.object(reporting_credentials, 'private_prompt', return_value='server-secret'), \
                    contextlib.redirect_stdout(output):
                self.assertEqual(reporting_credentials.main(['--server-admin']), 0)
            self.assertEqual((target / 'admin.password').read_text(), 'existing-project-password')
            self.assertEqual((target / 'server-admin.user').read_text(), 'server_owner')
            self.assertEqual((target / 'server-admin.password').read_text(), 'server-secret')
            self.assertEqual((target / 'server-admin.password').stat().st_mode & 0o777, 0o600)
            self.assertNotIn('server-secret', output.getvalue())

    def test_helper_writes_private_files_without_printing_passwords_and_refuses_replacement(self):
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / 'warehouse/.reporting-credentials'
            output = io.StringIO()
            with patch.object(reporting_credentials, 'DIRECTORY', target), \
                    patch('sys.stdin.isatty', return_value=True), \
                    patch.object(reporting_credentials, 'private_prompt', side_effect=['private-admin', 'private-developer']), \
                    contextlib.redirect_stdout(output):
                self.assertEqual(reporting_credentials.main([]), 0)
            self.assertNotIn('private-admin', output.getvalue())
            self.assertNotIn('private-developer', output.getvalue())
            self.assertEqual(target.stat().st_mode & 0o777, 0o700)
            for name, value in [('admin.password', 'private-admin'), ('developer.password', 'private-developer')]:
                self.assertEqual((target / name).stat().st_mode & 0o777, 0o600)
                self.assertEqual((target / name).read_text(), value)
            with patch.object(reporting_credentials, 'DIRECTORY', target), \
                    patch('sys.stdin.isatty', return_value=True), \
                    patch.object(reporting_credentials, 'private_prompt') as prompt, \
                    contextlib.redirect_stderr(io.StringIO()):
                self.assertEqual(reporting_credentials.main([]), 1)
                prompt.assert_not_called()


if __name__ == '__main__':
    unittest.main()
