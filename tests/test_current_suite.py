"""Keep current CI complete without executing archived migration behavior."""

import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

import mysql_test_support as support
from current_suite import iter_cases, load_current_suite


class CurrentSuiteTests(unittest.TestCase):
    def test_current_ci_contains_every_acceptance_target_and_no_archived_fixture(self):
        cases = list(iter_cases(load_current_suite()))
        identifiers = {case.id() for case in cases}
        coverage = json.loads((support.ROOT / 'tests/acceptance_coverage.json').read_text())
        required = {target for row in coverage['sql_sites'] + coverage['manual_cases']
                    for target in row['current_tests']}
        self.assertTrue(required <= identifiers, required - identifiers)
        self.assertEqual(len(identifiers), len(cases))
        for case in cases:
            self.assertIsNone(getattr(case, 'fixture_ref', None), case.id())
            self.assertNotIn(case.__class__.__module__, ('test_historical_migrations', 'test_consolidated_build'))
            self.assertFalse(getattr(case, '__unittest_skip__', False), case.id())

    def test_shared_current_harness_imports_without_any_historical_files(self):
        with tempfile.TemporaryDirectory(prefix='vsm-current-support-', dir='/tmp') as directory:
            root = Path(directory)
            (root / 'tests').mkdir()
            (root / 'scripts').mkdir()
            shutil.copy2(support.ROOT / 'tests/mysql_test_support.py', root / 'tests')
            for name in ('accounts.py', 'database.py'):
                shutil.copy2(support.ROOT / 'scripts' / name, root / 'scripts')
            result = subprocess.run([sys.executable, '-B', '-c',
                'import mysql_test_support; print(mysql_test_support.DisposableMySQLTestCase.fixture_ref)'],
                cwd=root / 'tests', text=True, capture_output=True, timeout=10)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            self.assertEqual(result.stdout.strip(), 'None')
