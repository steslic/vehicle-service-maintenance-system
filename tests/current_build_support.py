"""Current-build inspection and explicitly reviewed disposable fault inputs."""

from contextlib import contextmanager
from datetime import datetime
import json
import re

import mysql_test_support as support
from actor_test_support import RegisteredActorMixin
from database import checksum


class BuildInspectionMixin:
    value = RegisteredActorMixin.value
    application_snapshot = RegisteredActorMixin.application_snapshot
    schema_session = RegisteredActorMixin.schema_session
    validate_current_schema = RegisteredActorMixin.validate_current_schema
    remove_demo_accounts = RegisteredActorMixin.remove_demo_accounts

    def assert_no_developer_grant_authority(self):
        self.assertEqual(self.admin_scalar("SELECT COUNT(*) FROM mysql.procs_priv WHERE User='vsm_developer' "
                                          "AND FIND_IN_SET('Grant',Proc_priv);"), '0')
        self.assertNotIn('WITH GRANT OPTION', self.scalar('SHOW GRANTS;'))

    def replace_current_input(self, name, sql):
        """Review a fault input in a private checkout without disabling validation.

        Pin the intentional candidate input, retaining every expected deployed
        object and permission. Production SQL and historical contracts are never
        edited. At the fresh-only cutover, remove the numbered-contract bridge.
        """
        self.assertNotEqual(self.fixture.resolve(), support.ROOT.resolve())
        self.assertIn(name, ('01_schema.sql', '06_sample_data.sql', '07_tests.sql', '08_demo_accounts.sql'))
        (self.fixture / 'sql' / name).write_text(sql)
        path = self.fixture / 'sql/consolidated/007_procedure_only.json'
        old = path.read_bytes()
        candidate = json.loads(old)
        candidate['input_sha256'][name] = checksum((self.fixture / 'sql' / name).read_bytes())
        data = (json.dumps(candidate, indent=2, sort_keys=True) + '\n').encode()
        path.write_bytes(data)
        runner = self.fixture / 'scripts/consolidated_baseline.py'
        source = runner.read_text()
        self.assertEqual(source.count(checksum(old)), 1)
        runner.write_text(source.replace(checksum(old), checksum(data)))
        current = self.fixture / 'sql/schema_contract.json'
        contract = json.loads(current.read_text())
        contract['input_sha256'][name] = candidate['input_sha256'][name]
        current.write_text(json.dumps(contract, indent=2, sort_keys=True) + '\n')

    @contextmanager
    def selected_database(self, database):
        self.assertTrue(database.startswith('vsm_dev_'))
        previous = self.database
        self.database = database
        try:
            yield
        finally:
            self.database = previous

    def fixture_payloads(self):
        """Normalize declared fixture/observation clocks, preserving other data."""
        data = self.application_snapshot()
        # File 06 uses @fixture_clock-2 seconds for observed fixture events.
        # This known fixture row supplies that anchor without broad replacement
        # of business dates or arbitrary timestamps that happen to be today.
        anchor = datetime.fromisoformat(self.value('SELECT CreationTimestamp FROM ServiceAppointment WHERE AppointmentID=11;'))
        def normalize(value):
            if isinstance(value, dict):
                return {key: normalize(child) for key, child in value.items()}
            if isinstance(value, list):
                return [normalize(child) for child in value]
            if isinstance(value, str) and re.fullmatch(r'\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d(?:\.\d+)?', value):
                if datetime.fromisoformat(value) == anchor:
                    return '<fixture-observation>'
            return value
        for table, rows in data.items():
            columns = self.value("SELECT COLUMN_NAME FROM information_schema.COLUMNS "
                f"WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='{table}' ORDER BY ORDINAL_POSITION;").splitlines()
            normalized = []
            for row in rows:
                values = json.loads(row)
                if 'HistoryRecordedAt' in columns:
                    index = columns.index('HistoryRecordedAt')
                    self.assertIsNotNone(values[index])
                    values[index] = '<snapshot-observation>'
                normalized.append(json.dumps(normalize(values), sort_keys=True))
            data[table] = sorted(normalized)
        return data

    def audit_json_types(self):
        """Retain native JSON DATE/DATETIME/DECIMAL types, not just serialization."""
        result = {}
        for column in ('PreviousValue', 'NewValue'):
            paths = set()
            def walk(value, path='$'):
                paths.add(path)
                if isinstance(value, dict):
                    for key, child in value.items():
                        walk(child, path + '.' + json.dumps(key))
                elif isinstance(value, list):
                    for index, child in enumerate(value):
                        walk(child, path + f'[{index}]')
            for row in self.value(f'SELECT JSON_ARRAY(AuditLogID,`{column}`) FROM AuditLog;').splitlines():
                walk(json.loads(row)[1])
            paths = sorted(paths)
            expressions = ', '.join(f'JSON_TYPE(JSON_EXTRACT(`{column}`,{support.accounts.literal(path)}))' for path in paths)
            rows = self.value(f'SELECT JSON_ARRAY(AuditLogID,{expressions}) FROM AuditLog ORDER BY AuditLogID;')
            result[column] = (paths, rows)
        return result


class CurrentBuildTestCase(BuildInspectionMixin, support.DisposableMySQLTestCase):
    def setUp(self):
        super().setUp()
        self.assertIsNone(self.fixture_ref)
        self.assertEqual(self.build_profile, 'auto')
        self.addCleanup(self.remove_demo_accounts)
