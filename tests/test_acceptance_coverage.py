"""Keep the complete acceptance map tied to executed current database tests."""

import importlib
import json
import unittest

import mysql_test_support as support


class AcceptanceCoverageTests(unittest.TestCase):
    def coverage(self):
        return json.loads((support.ROOT / 'tests/acceptance_coverage.json').read_text())

    def test_every_mapped_target_is_a_current_discoverable_database_test(self):
        coverage = self.coverage()
        rows = coverage['sql_sites'] + coverage['manual_cases']
        self.assertEqual(len({row['site'] for row in rows}), len(rows))
        targets = set()
        for row in rows:
            self.assertTrue(row['current_tests'], row)
            targets.update(row['current_tests'])
        for target in sorted(targets):
            with self.subTest(target=target):
                module_name, class_name, method_name = target.split('.')
                cls = getattr(importlib.import_module(module_name), class_name)
                self.assertTrue(issubclass(cls, support.DisposableMySQLTestCase))
                method = getattr(cls, method_name)
                self.assertTrue(method_name.startswith('test_') and callable(method))
                self.assertFalse(getattr(cls, '__unittest_skip__', False))
                self.assertFalse(getattr(method, '__unittest_skip__', False))
                self.assertEqual(unittest.defaultTestLoader.loadTestsFromName(target).countTestCases(), 1)

    def test_acceptance_map_retains_all_result_setup_and_real_login_cases(self):
        coverage = self.coverage()
        rows = coverage['sql_sites']
        self.assertEqual([row['site'] for row in rows], [f'SQL-{number:03d}' for number in range(1, 89)])
        self.assertEqual(sum(row['kind'] != 'tst_ExpectSuccess' for row in rows), 66)
        self.assertEqual(sum(row['kind'] == 'tst_ExpectSuccess' for row in rows), 22)
        self.assertEqual({row['kind'] for row in rows},
                         {'tst_ExpectError', 'tst_ExpectSuccess', 'tst_Assert', 'PrivilegeCheck'})
        manual = coverage['manual_cases']
        self.assertEqual([row['site'] for row in manual], [f'T11-{number:02d}' for number in range(1, 7)])
        self.assertTrue(all(row['description'] and row['legacy_id'] for row in rows + manual))

    def test_full_discovery_executes_every_mapped_acceptance_target(self):
        loader = unittest.TestLoader()
        suite = loader.discover(str(support.ROOT / 'tests'))
        self.assertFalse(loader.errors)
        def cases(items):
            for item in items:
                if isinstance(item, unittest.TestSuite):
                    yield from cases(item)
                else:
                    yield item
        discovered = list(cases(suite))
        identifiers = {case.id() for case in discovered}
        coverage = self.coverage()
        required = {target for row in coverage['sql_sites'] + coverage['manual_cases']
                    for target in row['current_tests']}
        self.assertTrue(required <= identifiers, required - identifiers)
        self.assertEqual(len(identifiers), len(discovered))
        for case in discovered:
            self.assertFalse(getattr(case, '__unittest_skip__', False), case.id())
            self.assertFalse(getattr(getattr(case, case._testMethodName), '__unittest_skip__', False), case.id())
