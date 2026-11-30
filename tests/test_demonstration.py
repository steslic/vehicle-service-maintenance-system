"""Run the documented demonstration through real users on disposable MySQL."""

from pathlib import Path
import shutil
import subprocess
import sys
import unittest
import uuid

from current_build_support import CurrentBuildTestCase
import mysql_test_support as support


class DemonstrationTests(CurrentBuildTestCase):
    def demo_environment(self):
        env = self.build_env()
        env.update(VSM_DEMO_DEVELOPER_PASSWORD=self.developer_password,
                   VSM_DEMO_ADVISOR_PASSWORD='Advisor#2026', VSM_DEMO_TECHNICIAN_PASSWORD='Tech#2026',
                   VSM_DEMO_MANAGER_PASSWORD='Manager#2026')
        return env

    def demo(self, root=None, env=None):
        return subprocess.run([sys.executable, '-B', str((root or self.fixture) / 'scripts/demo.py'),
            '--mysql', self.mysql, '--socket', self.socket, '--database', self.database],
            env=env or self.demo_environment(), text=True, capture_output=True, timeout=90)

    def test_clean_checkout_build_demo_permissions_inventory_history_and_read_only_validation(self):
        clone = self.server_dir / ('demo_clone_' + uuid.uuid4().hex[:8])
        subprocess.run(['git', 'clone', '--quiet', str(self.fixture), str(clone)], check=True)
        self.addCleanup(lambda: shutil.rmtree(clone))
        build = self.build('--with-demo-accounts', root=clone, cwd=self.server_dir)
        self.assert_success(build)
        self.assertIn('PASS\t52', build.stdout)
        self.assertIn('WORKTREE DIRTY: false', build.stdout)
        stocks = {part: int(self.value(f'SELECT QuantityOnHand FROM Part WHERE PartID={part};')) for part in (1,2,4)}
        grants = self.native_grants()
        audit_start = self.value('SELECT COALESCE(MAX(AuditLogID),0) FROM AuditLog;')
        result = self.demo(root=clone)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn('DEMO PASSED: 20 steps; 18 checks; 9 expected rejections', result.stdout)
        # Whole-second audit timestamps must not hide evidence from a fast demo.
        audit_rows = self.value('SELECT AuditLogID, Action, AffectedEntity, AffectedRecordID, UserID, '
            'SessionAccount, ContextID, ErrorNumber, TransactionOutcome FROM AuditLog '
            f'WHERE AuditLogID>{audit_start} ORDER BY AuditLogID;').splitlines()
        self.assertTrue(audit_rows)
        printed = set(result.stdout.splitlines())
        self.assertEqual([row for row in audit_rows if row not in printed], [])
        self.assertEqual(int(self.value('SELECT QuantityOnHand FROM Part WHERE PartID=1;')), stocks[1]-1)
        self.assertEqual(int(self.value('SELECT QuantityOnHand FROM Part WHERE PartID=4;')), stocks[4]-1)
        self.assertEqual(int(self.value('SELECT QuantityOnHand FROM Part WHERE PartID=2;')), stocks[2]+5)
        self.assertEqual(self.native_grants(), grants)
        before = self.application_snapshot()
        validation = self.build('--validate-only', '--admin-user', 'unavailable_admin', root=clone)
        self.assertEqual(validation.returncode, 0, validation.stdout + validation.stderr)
        self.assertIn('CURRENT SCHEMA: VERIFIED (281 objects)', validation.stdout)
        self.assertNotIn('ADMINISTRATIVE ACCOUNT:', validation.stdout)
        self.assertEqual(self.application_snapshot(), before)
        repeated = self.demo(root=clone)
        self.assertNotEqual(repeated.returncode, 0)
        self.assertIn('Demo records already exist', repeated.stderr)
        self.assertEqual(self.application_snapshot(), before)
        self.assert_no_developer_grant_authority()

    def native_grants(self):
        return {user: self.account_sql(user, password, f"SHOW GRANTS FOR CURRENT_USER USING '{role}';").stdout
            for user,password,role in [('sa_amy','Advisor#2026','role_service_advisor'),
                ('tech_ben','Tech#2026','role_technician'),('mgr_mike','Manager#2026','role_manager')]}

    def test_demo_authenticates_every_account_before_any_write(self):
        self.assert_success(self.build('--with-demo-accounts'))
        before = self.application_snapshot()
        env = self.demo_environment()
        env['VSM_DEMO_MANAGER_PASSWORD'] = 'wrong-password'
        result = self.demo(env=env)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('Access denied', result.stderr)
        self.assertNotIn('STEP ', result.stdout)
        self.assertEqual(self.application_snapshot(), before)

    def test_performance_examples_are_read_only_and_preserve_schema_and_data(self):
        self.assert_success(self.build())
        before = self.application_snapshot()
        self.assertGreater(int(self.value('SELECT COUNT(*) FROM AuditLog;')), 5)
        session = self.schema_session()
        session.run('SET SESSION TRANSACTION READ ONLY;')
        for name in ('perf_data.sql', 'OPT-01_common_repairs_covering_index.sql',
                     'OPT-02_daily_appointments_range_filter.sql', 'OPT-03_auditlog_keyset_pagination.sql'):
            with self.subTest(name=name):
                result = session.run((support.ROOT / 'docs/performance' / name).read_text())
                if name.startswith(('OPT-02', 'OPT-03')):
                    comparison = result.splitlines()[-1].split('\t')
                    self.assertEqual(len(comparison), 2)
                    self.assertEqual(comparison[0], comparison[1], result)
        self.assertEqual(self.application_snapshot(), before)
        self.validate_current_schema()


class DemonstrationSafetyTests(unittest.TestCase):
    def test_demo_refuses_a_non_disposable_database_before_password_prompts(self):
        result = subprocess.run([sys.executable, '-B', str(support.ROOT / 'scripts/demo.py'),
            '--database', 'vehicle_service_maintenance', '--socket', '/nonexistent-vsm.sock'],
            stdin=subprocess.DEVNULL, text=True, capture_output=True, timeout=10)
        self.assertEqual(result.returncode, 2)
        self.assertIn('disposable vsm_dev_*', result.stderr)
        self.assertNotIn('password:', result.stdout + result.stderr)
