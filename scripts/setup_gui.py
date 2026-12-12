#!/usr/bin/env python3
"""Fresh development GUI setup using the unchanged safe builder and provisioner."""

import argparse
from datetime import date
from contextlib import ExitStack
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

from accounts import SCHEMA_PRIVILEGES, verify_build_privileges
from build import FIXTURE_PRINCIPALS, load_inputs
from database import literal, verify_environment
from provision_service import ConsoleLog, password, private_prompt
from schema_validation import load_contract
from service_provisioning import (ProvisioningError, connect, identifier,
    load_policy, private_password_file, read_json, rows, validate_delegations,
    validate_service_schema)


class Parser(argparse.ArgumentParser):
    def error(self, message):
        self.exit(2, 'Invalid GUI setup arguments (values withheld). Use --help.\n')


class QuietLog:
    def write(self, message):
        pass


def load_gui_policy(root, contract):
    """Reviewed username/procedure intent, never deployment-specific UserIDs."""
    policy = read_json(root / 'scripts/gui-setup-policy.json')
    if not isinstance(policy, dict) or set(policy) != {'version', 'readProfiles', 'employees'} or policy['version'] != 1:
        raise ProvisioningError('Invalid GUI setup policy')
    profiles, employees = policy['readProfiles'], policy['employees']
    if not isinstance(profiles, list) or len(profiles) != len(set(profiles)) or set(profiles) != {
            'operations', 'gui', 'metadata', 'audit', 'history', 'appointment-create', 'appointment-options', 'maintenance'}:
        raise ProvisioningError('GUI setup requires the eight reviewed read profiles')
    tables, allowed = load_policy(root / 'scripts/service-access-policy.json', profiles, contract)
    if not isinstance(employees, dict) or not employees:
        raise ProvisioningError('GUI employee policy is missing')
    procedures, pairs = set(), 0
    entitlements = {tuple(pair) for pair in contract['application_entitlements']}
    for username, employee in employees.items():
        if not re.fullmatch(r'[a-z][a-z0-9_]{0,99}', username) or not isinstance(employee, dict) or set(employee) != {'role', 'procedures'}:
            raise ProvisioningError('Invalid GUI employee policy')
        role, entries = employee['role'], employee['procedures']
        if role not in ('Manager', 'Service Advisor', 'Technician') or not isinstance(entries, list) or not all(isinstance(name, str) for name in entries) or len(entries) != len(set(entries)):
            raise ProvisioningError('Invalid GUI role/procedure policy')
        if any(name not in allowed or (role, name) not in entitlements for name in entries):
            raise ProvisioningError('GUI procedure exceeds existing native entitlement policy')
        if (role == 'Technician' and set(entries) != {'sp_SetRepairStatus', 'sp_CompleteRepair'}
                or 'sp_ListAuditTrailForActor' in entries and role != 'Manager'):
            raise ProvisioningError('GUI setup requires assigned Technician repair operations and Manager-only audit reading')
        procedures.update(entries)
        pairs += len(entries)
    expected = allowed
    if procedures != expected or pairs != 59:
        raise ProvisioningError('GUI setup requires exactly 35 reviewed procedures and 59 delegations')
    return policy, tables, procedures


def resolve_employees(owner, policy):
    names = ','.join(literal(name) for name in policy['employees'])
    records = rows(owner, f"""SELECT JSON_ARRAY(u.UserID,u.Username,u.RoleType,u.TechnicianID,p.RequiresTechnician,t.ActiveStatus)
        FROM UserAccount u JOIN UserRolePolicy p ON p.RoleType=u.RoleType
        LEFT JOIN Technician t ON t.TechnicianID=u.TechnicianID
        WHERE u.Username IN ({names}) ORDER BY u.Username,u.UserID;""")
    resolved = {}
    for username, employee in policy['employees'].items():
        matches = [row for row in records if row[1] == username]
        if len(matches) != 1:
            raise ProvisioningError('A configured GUI username is missing or ambiguous')
        user, _, role, technician, required, active = matches[0]
        if type(user) is not int or not 1 <= user <= 2147483647 or role != employee['role']:
            raise ProvisioningError('A configured GUI employee has an unexpected identity or role')
        if not (required == 0 and technician is None or required == 1 and technician is not None and active == 1):
            raise ProvisioningError('A configured GUI employee has an invalid current technician profile')
        resolved[username] = user
    if len(set(resolved.values())) != len(resolved):
        raise ProvisioningError('GUI employees must resolve to distinct UserIDs')
    delegations = {(resolved[name], procedure) for name, employee in policy['employees'].items() for procedure in employee['procedures']}
    validate_delegations(owner, delegations)
    return resolved, delegations


def verify_catalog(connection):
    catalog = rows(connection, "SELECT JSON_ARRAY(IndicatorName,ValueCode,Description,DisplayOrder) FROM IndicatorValue "
                   "WHERE IndicatorName LIKE 'gui!_%' ESCAPE '!' ORDER BY IndicatorName,ValueCode;")
    if len(catalog) != 361 or len({(row[0], row[1]) for row in catalog}) != 361:
        raise ProvisioningError('Fresh GUI catalog must contain all 361 unique metadata rows')
    for domain, key, description, order in catalog:
        if not isinstance(json.loads(description), dict) or type(order) is not int or order < 0:
            raise ProvisioningError('Fresh GUI metadata is invalid')
    screens = {row[1] for row in catalog if row[0] == 'gui_screen'}
    if screens != {'appointments', 'repairs', 'parts', 'invoices', 'audit', 'history', 'audit-trail'}:
        raise ProvisioningError('Fresh GUI screen definitions are incomplete')
    region = next((json.loads(description) for domain, key, description, _ in catalog
                   if domain == 'gui_detail_appointments' and key == 'regionName'), None)
    if not region or region.get('kind') != 'text' or region.get('grid') is not True:
        raise ProvisioningError('Fresh GUI appointment region display must be enabled in grid and detail metadata')


def child_environment(**secrets):
    env = {key: value for key, value in os.environ.items()
           if not key.startswith(('MYSQL_', 'VSM_', 'OIDC_', 'WORKFLOW_AUTH_'))}
    return dict(env, **secrets)


def run_child(command, env):
    """Never publish child stdout/stderr, driver errors, SQL or environment."""
    result = subprocess.run(command, env=env, text=True, capture_output=True, timeout=180)
    if result.returncode:
        raise ProvisioningError('A required child command failed; raw output withheld')
    return result.stdout


def service_report(output, database, profiles):
    reports = [json.loads(line[len('SERVICE PLAN: '):]) for line in output.splitlines() if line.startswith('SERVICE PLAN: ')]
    if len(reports) != 1:
        raise ProvisioningError('Service provisioner did not return one verifiable plan')
    report = reports[0]
    if report.get('database') != database or report.get('service') != 'shop_service@localhost' or report.get('profiles') != sorted(profiles):
        raise ProvisioningError('Service report target or profiles differ from GUI setup')
    return report


def fresh_actions(tables, delegations):
    return ([{'action': 'create_account', 'account': 'shop_service@localhost'},
             {'action': 'create_role', 'role': 'shop_service_calls'},
             {'action': 'assign_role', 'role': 'shop_service_calls'},
             {'action': 'set_default_role', 'role': 'shop_service_calls'}]
            + [{'action': 'grant_select', 'table': table, 'columns': sorted(columns)} for table, columns in sorted(tables.items())]
            + [{'action': 'grant_execute', 'procedure': name} for name in sorted({name for _, name in delegations})]
            + [{'action': 'register_service', 'account': 'shop_service@localhost'}]
            + [{'action': 'delegate', 'userId': user, 'procedure': name} for user, name in sorted(delegations)])


def main(argv=None):
    parser = Parser(description=__doc__)
    parser.add_argument('--database', required=True, help='New vsm_dev_* database only; existing databases are refused')
    parser.add_argument('--socket', required=True, help='Confirmed absolute Unix socket on the setup host')
    parser.add_argument('--mysql', default=os.environ.get('MYSQL_BIN', 'mysql'))
    parser.add_argument('-u', '--user', default='vsm_developer')
    parser.add_argument('-p', '--password', action='store_true', help='Private schema-owner prompt; otherwise MYSQL_PWD')
    parser.add_argument('--admin-password', action='store_true', help='Private vsm_admin prompt; otherwise VSM_ADMIN_PASSWORD')
    secret = parser.add_mutually_exclusive_group()
    secret.add_argument('--service-password', action='store_true', help='Private new service password and confirmation')
    secret.add_argument('--service-password-file', type=Path, help='Private 0600/0400 new service password file')
    parser.add_argument('--plan', action='store_true', help='Read-only fresh-target/authority preflight; do not build or provision')
    parser.add_argument('--seed-profile', choices=('demo', 'fixtures'), default='demo', help='Fresh fictional demo dataset, or original regression fixtures only')
    parser.add_argument('--seed-date', type=date.fromisoformat, help='Demo UTC anchor YYYY-MM-DD; default current UTC day')
    args = parser.parse_args(argv)
    stage, build_started = 'input validation', False
    log = ConsoleLog()
    try:
        if not re.fullmatch(r'vsm_dev_[a-z0-9_]+', args.database) or len(args.database) > 64:
            raise ProvisioningError('GUI setup accepts only a new vsm_dev_* database')
        if not Path(args.socket).is_absolute() or not re.fullmatch(r'[A-Za-z][A-Za-z0-9_]{0,31}', args.user) or args.user in {'root', 'vsm_admin', 'shop_service'}:
            raise ProvisioningError('Use an absolute socket and separate non-root schema owner')
        root = Path(__file__).resolve().parents[1]
        load_inputs(root / 'sql')
        contract = load_contract(root / 'sql')
        policy, tables, procedures = load_gui_policy(root, contract)
        owner_secret = password('Existing schema-owner MySQL password: ', 'MYSQL_PWD', args.password)
        admin_secret = password('Existing vsm_admin MySQL password: ', 'VSM_ADMIN_PASSWORD', args.admin_password)
        service_secret = ''
        if not args.plan:
            service_secret = private_password_file(args.service_password_file) if args.service_password_file else password('New shop_service password: ', 'VSM_SERVICE_PASSWORD', args.service_password)
            if args.service_password and service_secret != private_prompt('Confirm new shop_service password: '):
                raise ProvisioningError('New service password confirmation did not match')
        client = [args.mysql, '--no-defaults', '--no-login-paths', '--protocol=SOCKET', '--socket=' + args.socket,
                  '--batch', '--raw', '--skip-column-names', '--skip-force', '--skip-reconnect', '--unbuffered',
                  '--binary-mode', '--default-character-set=utf8mb4', '--connect-timeout=5']
        version = subprocess.check_output([args.mysql, '--no-defaults', '--version'], text=True, stderr=subprocess.PIPE)
        with ExitStack() as stack, tempfile.TemporaryDirectory(prefix='vsm-gui-setup-') as private:
            private = Path(private)
            stage = 'read-only owner/administrator preflight'
            owner = stack.enter_context(connect(client + ['--user=' + args.user], owner_secret, QuietLog()))
            admin = stack.enter_context(connect(client + ['--user=vsm_admin'], admin_secret, QuietLog()))
            for connection in (owner, admin):
                verify_environment(connection, version, QuietLog(), read_only=True)
            if rows(admin, 'SELECT JSON_ARRAY(USER(),CURRENT_USER());') != [['vsm_admin@localhost', 'vsm_admin@localhost']]:
                raise ProvisioningError('Use the existing trusted vsm_admin@localhost setup identity')
            if admin.run("SELECT GET_LOCK('vsm:gui-setup',0);") != '1':
                raise ProvisioningError('Another GUI setup holds the setup lock')
            if admin.run('SELECT COUNT(*) FROM information_schema.SCHEMATA WHERE SCHEMA_NAME=' + literal(args.database) + ';') != '0':
                raise ProvisioningError('Target database already exists; nothing was overwritten')
            names = ','.join(literal(name) for name in (*FIXTURE_PRINCIPALS, 'shop_service', 'shop_service_calls'))
            if rows(admin, 'SELECT JSON_ARRAY(User,Host) FROM mysql.user WHERE User IN (' + names + ');'):
                raise ProvisioningError('Project native accounts/roles already exist on this server; no database or permissions changed. Existing installations require separately approved provisioning; fresh setup requires a server without these project principals')
            verify_build_privileges(owner, args.database, SCHEMA_PRIVILEGES.split(', '), context='GUI schema owner', direct_only=True)
            verify_build_privileges(admin, args.database, {'CREATE USER', 'ROLE_ADMIN'}, context='GUI administrator')
            verify_build_privileges(admin, args.database, {'SELECT', 'EXECUTE'}, context='GUI administrator', grantable=True)
            verify_build_privileges(admin, args.database, {'SELECT', 'INSERT'}, context='GUI metadata administrator')
            if admin.run('SELECT @@global.read_only OR @@global.super_read_only;') != '0':
                raise ProvisioningError('GUI setup requires a writable server')
            intent = {'database': args.database, 'profiles': policy['readProfiles'], 'employees': policy['employees'],
                      'guiRows': 361, 'executeProcedures': sorted(procedures), 'delegationPairs': 59}
            log.write('GUI SETUP PLAN: ' + json.dumps(intent, sort_keys=True))
            if args.plan:
                log.write('GUI SETUP PLAN ONLY: preflight passed; no database, accounts, grants or records changed')
                return 0
            common = ['--mysql', args.mysql, '--socket', args.socket, '--database', args.database, '--user', args.user]
            seed_options = ['--seed-profile', args.seed_profile]
            if args.seed_date:
                seed_options += ['--seed-date', args.seed_date.isoformat()]
            stage, build_started = 'safe fresh build and installation assertions', True
            build_output = run_child([sys.executable, '-B', str(root / 'scripts/build.py'), *common, *seed_options, '--with-application-security', '--log-dir', str(private / 'build-logs')],
                      child_environment(MYSQL_PWD=owner_secret, VSM_ADMIN_PASSWORD=admin_secret))
            for line in build_output.splitlines():
                if re.fullmatch(r'PASS\s+\d+', line) or line.startswith(('CURRENT SCHEMA: VERIFIED', 'DATABASE TEST SUITE: PASS', 'SEED PROFILE:')):
                    log.write(line)
            log.write('GUI SETUP: fresh build passed')
            owner.run('USE ' + identifier(args.database) + '; SET SESSION TRANSACTION READ ONLY;')
            stage = 'schema, catalog and live employee resolution'
            validate_service_schema(owner, args.database, contract, QuietLog())
            verify_catalog(owner)
            employees, delegations = resolve_employees(owner, policy)
            manifest = private / 'delegations.json'
            manifest.write_text(json.dumps([{'userId': user, 'procedure': name} for user, name in sorted(delegations)]))
            manifest.chmod(0o600)
            command = [sys.executable, '-B', str(root / 'scripts/provision_service.py'), *common, '--delegations', str(manifest)]
            for profile in policy['readProfiles']:
                command += ['--read-profile', profile]
            environment = child_environment(MYSQL_PWD=owner_secret, VSM_ADMIN_PASSWORD=admin_secret, VSM_SERVICE_PASSWORD=service_secret)
            expected = fresh_actions(tables, delegations)
            stage = 'service provisioner plan'
            plan = service_report(run_child(command + ['--plan'], environment), args.database, policy['readProfiles'])
            if plan.get('actions') != expected:
                raise ProvisioningError('Fresh service plan differs from the reviewed GUI policy; apply refused')
            stage = 'service provisioner apply'
            output = run_child(command + ['--apply'], environment)
            if service_report(output, args.database, policy['readProfiles']).get('actions') != expected or 'SERVICE VERIFIED:' not in output:
                raise ProvisioningError('Service apply did not verify the expected configuration')
            stage = 'post-apply no-op verification'
            report = service_report(run_child(command + ['--plan'], environment), args.database, policy['readProfiles'])
            if report.get('actions') != [] or report.get('state') != 'noop':
                raise ProvisioningError('GUI service provisioning is incomplete')
            stage = 'fresh service reads and catalog verification'
            service = stack.enter_context(connect(client + ['--user=shop_service'], service_secret, QuietLog()))
            service.run('USE ' + identifier(args.database) + '; SET SESSION TRANSACTION READ ONLY; START TRANSACTION;')
            for table, columns in sorted(tables.items()):
                service.run('SELECT ' + ','.join(identifier(column) for column in sorted(columns)) + ' FROM ' + identifier(table) + ' LIMIT 1;')
            verify_catalog(service)
            service.run('ROLLBACK;')
            validate_service_schema(owner, args.database, contract, QuietLog())
            completion = {'database': args.database, 'profiles': sorted(policy['readProfiles']),
                'employees': employees, 'guiRows': 361, 'executeGrants': 35, 'delegationPairs': 59, 'postApplyPlan': 'noop'}
        log.write('GUI SETUP RESULT: ' + json.dumps(completion, sort_keys=True))
        log.write('GUI SETUP SUCCESS: fully configured fresh database; application secrets and OIDC mappings remain external')
        return 0
    except KeyboardInterrupt:
        log.write('GUI SETUP INTERRUPTED: no success reported; inspect partial state before any separately authorized cleanup')
        return 130
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError, KeyError, TypeError):
        error = sys.exc_info()[1]
        detail = str(error) if isinstance(error, ProvisioningError) else 'Validation/connection failed; raw details withheld'
        log.write('GUI SETUP FAILED during ' + stage + ': ' + detail)
        if build_started:
            log.write('Setup is incomplete and may contain committed DDL/grants. No automatic reset, credential rotation or success; inspect retained state. A rerun will refuse the existing database')
        return 1


if __name__ == '__main__':
    sys.exit(main())
