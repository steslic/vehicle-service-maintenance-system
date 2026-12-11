"""Fast validation and secret-handling tests; no installed database connections."""

import contextlib
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
from schema_validation import load_contract
from service_provisioning import (ProvisioningError, SafeSession, apply_plan, identifier,
    load_delegations, load_policy, parse_grants, private_password_file)
import provision_service


class ServicePolicyTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / 'input.json'
        self.contract = load_contract(ROOT / 'sql')
        self.policy = ROOT / 'scripts/service-access-policy.json'

    def test_explicit_profiles_have_only_reviewed_tables_columns_and_public_procedures(self):
        tables, procedures = load_policy(self.policy, ['operations'], self.contract)
        self.assertEqual(tables['UserAccount'], {'UserID', 'RoleType', 'TechnicianID'})
        self.assertNotIn('AuditLog', tables)
        self.assertNotIn('Customer', tables)
        self.assertIn('RegionID', tables['ServiceAppointment'])
        self.assertEqual(tables['Region'], {'RegionID', 'RegionName'})
        self.assertNotIn('ActualLaborCost', tables['Repair'])
        self.assertEqual(len(procedures), 35)
        self.assertNotIn('sp_ResolveActor', procedures)
        self.assertIn('sp_ListAuditTrailForActor', procedures)
        self.assertNotIn('sp_ListAuditTrail', procedures)
        self.assertIn('sp_CreateServiceAppointment', procedures)
        create_tables, _ = load_policy(self.policy, ['appointment-create'], self.contract)
        self.assertEqual(create_tables['WorkflowState'], {'EntityType', 'Status', 'IsInitial'})
        self.assertEqual(create_tables['PrincipalDelegation'], {'SessionAccount', 'UserID', 'ProcedureName'})
        self.assertNotIn('Customer', create_tables)
        self.assertNotIn('Vehicle', create_tables)
        gui_tables, _ = load_policy(self.policy, ['gui'], self.contract)
        self.assertEqual(gui_tables['IndicatorValue'], {'IndicatorName', 'ValueCode', 'Description', 'DisplayOrder'})
        self.assertNotIn('Customer', gui_tables)
        self.assertNotIn('WorkflowTransition', gui_tables)
        option_tables, _ = load_policy(self.policy, ['appointment-options'], self.contract)
        self.assertEqual(option_tables['Customer'], {'CustomerID', 'Name'})
        self.assertEqual(option_tables['Vehicle'], {'VehicleID', 'CustomerID', 'Make', 'Model', 'Year'})
        self.assertEqual(option_tables['Technician'], {'TechnicianID', 'Name', 'ActiveStatus'})
        for columns in option_tables.values():
            self.assertFalse({'Phone', 'Email', 'VIN'} & columns)
        for profiles in ([], ['unknown']):
            with self.assertRaises(ProvisioningError): load_policy(self.policy, profiles, self.contract)
        all_tables, _ = load_policy(self.policy, ['operations', 'metadata', 'audit', 'history'], self.contract)
        self.assertIn('RepairHistory', all_tables)
        self.assertNotIn('HistorySessionAccount', all_tables['RepairHistory'])

    def test_delegations_reject_duplicate_keys_unknown_users_and_internal_routines(self):
        _, allowed = load_policy(self.policy, ['operations'], self.contract)
        for invalid in ([{'userId': True, 'procedure': 'sp_CompleteRepair'}],
                        [{'userId': 0, 'procedure': 'sp_CompleteRepair'}],
                        [{'userId': 7, 'procedure': 'sp_ResolveActor'}],
                        [{'userId': 7, 'procedure': 'sp_CompleteRepair', 'role': 'Manager'}],
                        [{'userId': 7, 'procedure': 'sp_CompleteRepair'}] * 2):
            self.path.write_text(json.dumps(invalid))
            with self.assertRaises(ProvisioningError): load_delegations(self.path, allowed)
        self.path.write_text('[{"userId":7,"userId":8,"procedure":"sp_CompleteRepair"}]')
        with self.assertRaises(ProvisioningError): load_delegations(self.path, allowed)
        self.assertEqual(load_delegations(None, allowed), set())

    def test_grant_parser_accepts_exact_scope_and_rejects_broader_authority(self):
        permissions, roles = parse_grants("GRANT USAGE ON *.* TO `shop_service`@`localhost`\n"
            "GRANT SELECT (`UserID`, `RoleType`) ON `vsm_db`.`UserAccount` TO `shop_service_calls`@`%`\n"
            "GRANT EXECUTE ON PROCEDURE `vsm_db`.`sp_CompleteRepair` TO `shop_service_calls`@`%`\n"
            "GRANT `shop_service_calls`@`%` TO `shop_service`@`localhost`", 'vsm_db')
        self.assertEqual(len(permissions), 3)
        self.assertEqual(roles, {('shop_service_calls', '%')})
        for grant in ('GRANT SELECT ON `vsm_db`.`UserAccount` TO `x`@`localhost`',
                      'GRANT SELECT ON `vsm_db`.* TO `x`@`localhost`',
                      'GRANT ALL PRIVILEGES ON *.* TO `x`@`localhost`',
                      'GRANT SELECT (`UserID`) ON `other`.`UserAccount` TO `x`@`localhost`',
                      'GRANT SELECT (`UserID`) ON `vsm_db`.`UserAccount` TO `x`@`localhost` WITH GRANT OPTION',
                      'GRANT `shop_service_calls`@`%` TO `x`@`localhost` WITH ADMIN OPTION'):
            with self.assertRaises(ProvisioningError): parse_grants(grant, 'vsm_db')

    def test_secret_file_requires_private_owned_regular_file(self):
        secret = Path(self.temp.name) / 'secret'
        secret.write_text('Test-only-secret\n')
        secret.chmod(0o600)
        self.assertEqual(private_password_file(secret), 'Test-only-secret')
        secret.chmod(0o644)
        with self.assertRaises(ProvisioningError): private_password_file(secret)
        secret.chmod(0o600)
        link = Path(self.temp.name) / 'link'
        link.symlink_to(secret)
        with self.assertRaises(ProvisioningError): private_password_file(link)
        secret.write_text('')
        with self.assertRaises(ProvisioningError): private_password_file(secret)

    def test_no_driver_or_argument_errors_can_echo_secrets(self):
        class Broken:
            def run(self, *args, **kwargs): raise RuntimeError('secret-needle SQL')
        with self.assertRaises(ProvisioningError) as error:
            SafeSession(Broken()).run("CREATE USER IDENTIFIED BY 'secret-needle';")
        self.assertNotIn('secret-needle', str(error.exception))
        result = subprocess.run([sys.executable, '-B', str(ROOT / 'scripts/provision_service.py'),
            '--password=secret-needle'], text=True, capture_output=True)
        self.assertEqual(result.returncode, 2)
        self.assertNotIn('secret-needle', result.stdout + result.stderr)
        out = io.StringIO()
        with patch.dict(os.environ, {'MYSQL_PWD': 'test-owner', 'VSM_ADMIN_PASSWORD': 'test-admin'}), \
             patch.object(provision_service.subprocess, 'check_output', side_effect=OSError('secret-needle')), \
             contextlib.redirect_stdout(out):
            code = provision_service.main(['--database', 'vsm_db', '--socket', '/tmp/test-only.sock',
                                           '--read-profile', 'operations', '--plan'])
        self.assertEqual(code, 1)
        self.assertNotIn('secret-needle', out.getvalue())

    def test_mysql_error_diagnostics_include_only_code_state_and_fixed_hint(self):
        class Broken:
            def __init__(self, message): self.message = message
            def run(self, *args, **kwargs): raise RuntimeError(self.message)
        for code, state, hint in ((1044, '42000', 'cannot access'), (1049, '42000', 'does not exist'),
                                  (1045, '28000', 'rejected this account login'), (9999, 'HY000', 'details remain withheld')):
            with self.assertRaises(ProvisioningError) as error:
                SafeSession(Broken(f'MySQL stopped: ERROR {code} ({state}) at line 1: secret-needle SQL credential')).run('SELECT 1;')
            self.assertIn(f'MySQL error {code} (SQLSTATE {state})', str(error.exception))
            self.assertIn(hint, str(error.exception))
            self.assertNotIn('secret-needle', str(error.exception))
            self.assertNotIn('credential', str(error.exception))
        for malformed in ('secret-needle ERROR 1044 (42000): invalid prefix',
                          'MySQL stopped: ERROR secret-needle (42000): invalid code',
                          'MySQL stopped: ERROR 1044 (secret-needle): invalid state'):
            with self.assertRaises(ProvisioningError) as error:
                SafeSession(Broken(malformed)).run('SELECT 1;')
            self.assertNotIn('secret-needle', str(error.exception))
            self.assertNotIn('MySQL error', str(error.exception))

    def test_identifiers_and_transports_fail_before_starting_client(self):
        for value in ('x;DROP USER x', 'a`b', '', '1bad'):
            with self.assertRaises(ProvisioningError): identifier(value)
        for options in (['--host', 'localhost'], ['--socket', 'relative.sock'],
                        ['--socket', '/tmp/safe.sock', '--service-host', '%'],
                        ['--socket', '/tmp/safe.sock', '-u', 'root']):
            with patch.object(provision_service.subprocess, 'check_output') as client, contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(provision_service.main(['--database', 'vsm_db', '--read-profile', 'operations', *options]), 1)
                client.assert_not_called()

    def test_metadata_failure_rolls_back_without_destructive_native_cleanup(self):
        statements, messages = [], []
        class Admin:
            def run(self, sql):
                statements.append(sql)
                if 'INSERT INTO PrincipalDelegation' in sql:
                    raise ProvisioningError('Test metadata refusal')
                return '1'
        class Log:
            def write(self, text): messages.append(text)
        actions = [{'action': 'create_account'}, {'action': 'register_service'},
                   {'action': 'delegate', 'userId': 7, 'procedure': 'sp_CompleteRepair'}]
        with self.assertRaises(ProvisioningError):
            apply_plan(Admin(), 'vsm_db', 'localhost', 'shop_service@localhost',
                       actions, 'test-secret-sentinel', {(7, 'sp_CompleteRepair')}, Log())
        self.assertEqual(statements[-1], 'ROLLBACK;')
        self.assertNotIn('COMMIT;', statements)
        self.assertFalse(any(sql.startswith(('DROP ', 'REVOKE ', 'ALTER USER ')) for sql in statements))
        self.assertNotIn('test-secret-sentinel', '\n'.join(messages))

    def test_private_prompts_fail_closed_without_an_interactive_terminal(self):
        with patch.object(provision_service.sys.stdin, 'isatty', return_value=False), \
             patch.object(provision_service.getpass, 'getpass') as prompt:
            with self.assertRaises(ProvisioningError): provision_service.private_prompt('Test password: ')
            prompt.assert_not_called()
        with patch.object(provision_service.sys.stdin, 'isatty', return_value=True), \
             patch.object(provision_service.getpass, 'getpass', side_effect=provision_service.getpass.GetPassWarning):
            with self.assertRaises(ProvisioningError): provision_service.private_prompt('Test password: ')
