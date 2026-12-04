"""Current schema, permission, and temporal expectations on disposable databases."""

from collections import Counter
import copy
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

import mysql_test_support as support
from database import Session
from current_build_support import CurrentBuildTestCase
from schema_validation import load_contract, normalize_sql, validate_initial_policy, validate_schema, verify_objects
from temporal_contract import TABLES


class CurrentContractTests(unittest.TestCase):
    def current_inputs(self):
        directory = tempfile.TemporaryDirectory(prefix='vsm-current-contract-', dir='/tmp')
        self.addCleanup(directory.cleanup)
        root = Path(directory.name)
        sql_dir = root / 'sql'
        sql_dir.mkdir()
        contract = load_contract(support.ROOT / 'sql')
        for name in ('schema_contract.json', *contract['input_sha256']):
            shutil.copy2(support.ROOT / 'sql' / name, sql_dir / name)
        return root

    def test_current_contract_covers_all_application_objects_and_permissions(self):
        current = load_contract(support.ROOT / 'sql')
        self.assertEqual(Counter(name.split(':')[0] for name in current['objects']),
                         {'TABLE': 41, 'PROCEDURE': 44, 'FUNCTION': 4, 'VIEW': 6, 'TRIGGER': 187})
        self.assertEqual(len(current['application_entitlements']), 57)

    def test_current_contract_and_account_helpers_load_from_current_inputs(self):
        root = self.current_inputs()
        scripts = root / 'scripts'
        scripts.mkdir()
        for name in ('database.py', 'schema_validation.py', 'accounts.py'):
            shutil.copy2(support.ROOT / 'scripts' / name, scripts / name)
        result = subprocess.run([sys.executable, '-B', '-c',
            "import sys; from pathlib import Path; sys.path.insert(0, sys.argv[1]); "
            "import accounts; from schema_validation import load_contract; "
            "print(len(load_contract(Path(sys.argv[2]))['objects']))",
            str(scripts), str(root / 'sql')], text=True, capture_output=True, timeout=10)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(result.stdout.strip(), '282')

    def test_changed_pinned_input_is_rejected(self):
        root = self.current_inputs()
        path = root / 'sql' / '08_demo_accounts.sql'
        path.write_text(path.read_text() + '\n-- changed grants\n')
        with self.assertRaisesRegex(ValueError, 'input checksum mismatch: 08_demo_accounts.sql'):
            load_contract(root / 'sql')

    def test_invalid_contracts_do_not_silently_weaken_validation(self):
        root = self.current_inputs()
        path = root / 'sql' / 'schema_contract.json'
        original = json.loads(path.read_text())
        invalid = []
        for field, value in [('version', 7), ('objects', {}), ('input_sha256', {})]:
            contract = copy.deepcopy(original)
            contract[field] = value
            invalid.append(contract)
        contract = copy.deepcopy(original)
        contract['objects']['PROCEDURE:sp_createcustomer'] = 'invalid-digest'
        invalid.append(contract)
        contract = copy.deepcopy(original)
        contract['input_sha256']['../outside.sql'] = '0' * 64
        invalid.append(contract)
        contract = copy.deepcopy(original)
        contract['native_roles']['role_technician']['tables']['customer'] = 'Insert'
        invalid.append(contract)
        contract = copy.deepcopy(original)
        contract['application_entitlements'].append(['Manager', 'sp_MissingProcedure'])
        invalid.append(contract)
        for index, contract in enumerate(invalid):
            with self.subTest(case=index):
                path.write_text(json.dumps(contract))
                with self.assertRaises(ValueError):
                    load_contract(root / 'sql')

    def test_normalization_preserves_business_literals_while_ignoring_installation_details(self):
        first = "CREATE TABLE `vsm_dev_one`.`Customer` (`ID` int(11), `Name` varchar(50) DEFAULT 'Mixed  Case') AUTO_INCREMENT=10"
        second = "create table `vsm_dev_two`.`customer` (`id` int, `name` varchar(50) default 'Mixed  Case') AUTO_INCREMENT=200"
        self.assertEqual(normalize_sql(first, 'vsm_dev_one'), normalize_sql(second, 'vsm_dev_two'))
        self.assertNotEqual(normalize_sql(first, 'vsm_dev_one'),
                            normalize_sql(first.replace('Mixed  Case', 'mixed case'), 'vsm_dev_one'))

    def test_object_comparison_rejects_missing_extra_and_changed_definitions(self):
        expected = {'TABLE:customer': 'expected', 'PROCEDURE:sp_createcustomer': 'expected'}
        cases = [({'TABLE:customer': 'expected'}, 'PROCEDURE:sp_createcustomer'),
                 ({**expected, 'TABLE:unexpected': 'extra'}, 'TABLE:unexpected'),
                 ({**expected, 'TABLE:customer': 'changed'}, 'TABLE:customer')]
        for actual, difference in cases:
            with self.subTest(difference=difference):
                with self.assertRaisesRegex(ValueError, difference):
                    verify_objects(actual, expected, 'Current')

    def test_temporal_contract_covers_every_current_mirrored_history_table(self):
        self.assertEqual(len(TABLES), 17)
        self.assertEqual(len({table for table, _, _, _ in TABLES}), 17)
        objects = load_contract(support.ROOT / 'sql')['objects']
        expected_history = {'TABLE:' + table.lower() + 'history' for table, _, _, _ in TABLES}
        actual_history = {name for name in objects if name.startswith('TABLE:') and name.endswith('history')}
        self.assertEqual(actual_history, expected_history)
        for table, _, _, _ in TABLES:
            self.assertIn('TABLE:' + table.lower(), objects)

    def test_shared_current_harness_loads_from_current_files(self):
        with tempfile.TemporaryDirectory(prefix='vsm-current-support-', dir='/tmp') as directory:
            root = Path(directory)
            (root / 'tests').mkdir()
            (root / 'scripts').mkdir()
            shutil.copy2(support.ROOT / 'tests/mysql_test_support.py', root / 'tests')
            for name in ('accounts.py', 'database.py'):
                shutil.copy2(support.ROOT / 'scripts' / name, root / 'scripts')
            result = subprocess.run([sys.executable, '-B', '-c',
                'import mysql_test_support; print(mysql_test_support.DisposableMySQLTestCase.__name__)'],
                cwd=root / 'tests', text=True, capture_output=True, timeout=10)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            self.assertEqual(result.stdout.strip(), 'DisposableMySQLTestCase')

    def test_account_cli_rejects_retired_inspection_authority_before_connecting(self):
        result = subprocess.run([sys.executable, '-B', str(support.ROOT / 'scripts/accounts.py'),
            '--socket', '/nonexistent-vsm-test.sock', '--database', 'vsm_dev_test',
            '--legacy-routine-inspection'], stdin=subprocess.DEVNULL, text=True, capture_output=True, timeout=10)
        self.assertEqual(result.returncode, 2)
        self.assertIn('unrecognized arguments: --legacy-routine-inspection', result.stderr)
        self.assertNotIn('connection password:', result.stdout + result.stderr)


class CurrentSchemaValidationTests(CurrentBuildTestCase):

    def setUp(self):
        super().setUp()
        self.assert_success(self.build())
        self.contract = load_contract(self.fixture / 'sql')

    def validation_session(self):
        class QuietLog:
            def write(self, message):
                pass
        command = [self.mysql, '--no-defaults', '--protocol=SOCKET', f'--socket={self.socket}',
                   '--user=vsm_developer', '--batch', '--raw', '--skip-column-names',
                   '--skip-force', '--skip-reconnect', '--unbuffered']
        session = self.enterContext(Session(command, self.build_env(), QuietLog()))
        session.run(f'USE `{self.database}`;')
        return session

    def test_current_validation_matches_the_build_and_preserves_all_rows(self):
        session = self.validation_session()
        before = self.application_snapshot()
        self.assertEqual(len(before), 41)
        validate_schema(session, self.database, self.contract)
        validate_initial_policy(session, self.contract)
        self.assertEqual(self.application_snapshot(), before)

    def test_snapshots_preserve_binary_json_nulls_duplicates_and_empty_tables(self):
        self.value("""
            CREATE TABLE `snapshot``'rows` (
                id INT, raw_bytes BINARY(4), variable_bytes VARBINARY(16),
                flags BIT(8), blob_bytes BLOB, nullable_value TEXT, text_value TEXT,
                json_value JSON, amount DECIMAL(10,2), event_date DATE, `quoted``column` INT
            );
            CREATE TABLE snapshot_empty (id INT);
            CREATE VIEW snapshot_view AS SELECT * FROM snapshot_empty;
            INSERT INTO `snapshot``'rows` VALUES
              (7, X'000AFF80', X'00FF', b'10100101', X'0001FF', NULL,
               CONCAT('line', CHAR(9), 'one', CHAR(10), 'two'),
               JSON_OBJECT('nested', JSON_ARRAY(1, NULL, 'value')), 12.50, '2026-01-02', 9);
            INSERT INTO `snapshot``'rows` SELECT * FROM `snapshot``'rows`;
        """)
        snapshot = self.application_snapshot()
        expected = [7, '000AFF80', '00FF', 'A5', '0001FF', None, 'line\tone\ntwo',
                    {'nested': [1, None, 'value']}, 12.5, '2026-01-02', 9]
        self.assertEqual([json.loads(row) for row in snapshot["snapshot`'rows"]], [expected, expected])
        self.assertEqual(snapshot['snapshot_empty'], [])
        self.assertNotIn('snapshot_view', snapshot)
        self.assertEqual(len(snapshot), 43)

    def test_snapshots_read_live_schema_and_honor_case_insensitive_exclusions(self):
        before = self.application_snapshot()
        self.value('CREATE TABLE snapshot_added (id INT);')
        self.assertEqual(self.application_snapshot()['snapshot_added'], [])
        self.value("ALTER TABLE snapshot_added ADD COLUMN note TEXT; "
                   "INSERT INTO snapshot_added VALUES (1, 'new column');")
        snapshot = self.application_snapshot()
        self.assertEqual([json.loads(row) for row in snapshot['snapshot_added']], [[1, 'new column']])
        self.assertEqual(self.application_snapshot(exclude=('SNAPSHOT_ADDED',)), before)
        self.assertEqual(self.application_snapshot(exclude=snapshot), {})
        self.value('DROP TABLE snapshot_added;')
        self.assertEqual(self.application_snapshot(), before)

    def test_definition_drift_is_rejected_without_changing_expectations(self):
        session = self.validation_session()
        session.run('ALTER TABLE Customer ADD COLUMN Unexpected INT;')
        with self.assertRaisesRegex(ValueError, 'TABLE:customer'):
            validate_schema(session, self.database, self.contract)
        self.assertEqual(self.contract, load_contract(self.fixture / 'sql'))

    def test_initial_policy_drift_is_rejected(self):
        session = self.validation_session()
        session.run("DELETE FROM RoleProcedurePermission WHERE RoleType='Manager' AND ProcedureName='sp_CreateCustomer';")
        with self.assertRaisesRegex(ValueError, 'application entitlement mismatch'):
            validate_initial_policy(session, self.contract)


if __name__ == '__main__':
    unittest.main()
