"""Guard the acceptance handoff before historical SQL tests are retired."""

import importlib
import json
import re
import unittest

import mysql_test_support as support


class AcceptanceCoverageTests(unittest.TestCase):
    def coverage(self):
        return json.loads((support.ROOT / 'tests/acceptance_coverage.json').read_text())

    def test_every_mapped_target_is_a_current_discoverable_database_test(self):
        coverage = self.coverage()
        self.assertEqual(len(coverage['sql_sites']), 88)
        self.assertEqual(len(coverage['manual_cases']), 6)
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
                self.assertIsNone(cls.fixture_ref)
                self.assertEqual(cls.build_profile, 'auto')
                method = getattr(cls, method_name)
                self.assertTrue(method_name.startswith('test_') and callable(method))
                self.assertFalse(getattr(cls, '__unittest_skip__', False))
                self.assertFalse(getattr(method, '__unittest_skip__', False))
                self.assertEqual(unittest.defaultTestLoader.loadTestsFromName(target).countTestCases(), 1)

    def test_every_legacy_sql_site_has_a_current_mapping_before_removal(self):
        # Transitional comparison: retire this source read with legacy SQL in
        # Stage 6. The current-target integrity check above remains useful.
        source = (support.ROOT / 'sql/legacy/v001/07_tests.sql').read_text()
        pattern = re.compile(r"CALL\s+(tst_ExpectError|tst_ExpectSuccess|tst_Assert)\s*\(\s*"
                             r"'((?:''|[^'])*)'\s*,\s*'((?:''|[^'])*)'", re.IGNORECASE)
        sites = [(match.start(), match[1], match[2], match[3].replace("''", "'")) for match in pattern.finditer(source)]
        privilege = re.search(r"VALUES\s*\(\s*'(T-49)'\s*,\s*'((?:''|[^'])*)'", source)
        self.assertIsNotNone(privilege)
        sites.append((privilege.start(), 'PrivilegeCheck', privilege[1], privilege[2].replace("''", "'")))
        sites.sort()
        rows = self.coverage()['sql_sites']
        self.assertEqual([(row['kind'], row['legacy_id'], row['description']) for row in rows],
                         [(kind, identifier, description) for _, kind, identifier, description in sites])
        self.assertEqual(sum(row['kind'] != 'tst_ExpectSuccess' for row in rows), 66)
        self.assertEqual(sum(row['kind'] == 'tst_ExpectSuccess' for row in rows), 22)
