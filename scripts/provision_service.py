#!/usr/bin/env python3
"""Explicit shop_service provisioning on a validated existing database; plan by default."""

import argparse
from contextlib import ExitStack
import getpass
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import warnings

from accounts import verify_build_privileges
from database import RunLog, checksum, verify_environment
from schema_validation import load_contract
from service_provisioning import (SERVICE, ROLE, ProvisioningError, apply_plan, connect,
    identifier, inspect_state, load_delegations, load_policy, private_password_file, rows,
    validate_columns, validate_service_schema)


class Parser(argparse.ArgumentParser):
    def error(self, message):
        # Even incorrectly supplied password arguments must not be echoed.
        self.exit(2, 'Invalid provisioning arguments (values withheld). Use --help.\n')


class ConsoleLog:
    def write(self, message):
        print(message, flush=True)


def private_prompt(prompt):
    if not sys.stdin.isatty():
        raise ProvisioningError('Password prompts require an interactive terminal; automation must use a private file or secret environment variables')
    try:
        with warnings.catch_warnings():
            warnings.simplefilter('error', getpass.GetPassWarning)
            return getpass.getpass(prompt)
    except (getpass.GetPassWarning, EOFError):
        raise ProvisioningError('A hidden password prompt is unavailable; use a private file or secret environment variables') from None


def password(prompt, variable, interactive):
    value = private_prompt(prompt) if interactive else os.environ.get(variable, '')
    if not value.strip() or len(value) > 4096 or '\x00' in value:
        raise ProvisioningError('A nonempty password is required via the private prompt or documented secret environment variable')
    return value


def main(argv=None):
    parser = Parser(description=__doc__)
    parser.add_argument('--database', required=True)
    parser.add_argument('--mysql', default=os.environ.get('MYSQL_BIN', 'mysql'))
    transport = parser.add_mutually_exclusive_group(required=True)
    transport.add_argument('--socket')
    transport.add_argument('--host')
    parser.add_argument('--port', type=int)
    parser.add_argument('--ssl-ca', type=Path)
    parser.add_argument('--service-host', default='localhost', help='Exact native account/client host, never a wildcard')
    parser.add_argument('-u', '--user', default='vsm_developer', help='Existing schema owner for read-only validation')
    parser.add_argument('-p', '--password', action='store_true', help='Prompt for schema owner password; otherwise MYSQL_PWD')
    parser.add_argument('--admin-password', action='store_true', help='Prompt for vsm_admin password; otherwise VSM_ADMIN_PASSWORD')
    secret = parser.add_mutually_exclusive_group()
    secret.add_argument('--service-password', action='store_true', help='Prompt privately; new accounts require confirmation')
    secret.add_argument('--service-password-file', type=Path, help='Private file containing the new/current service password')
    parser.add_argument('--read-profile', action='append', required=True, choices=['operations', 'metadata', 'audit', 'history', 'appointment-create', 'appointment-options', 'gui', 'maintenance'])
    parser.add_argument('--delegations', type=Path, help='Approved JSON list of {userId, procedure}; omitted means no procedure EXECUTE/delegations')
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--plan', action='store_true', help='Read-only plan (default)')
    mode.add_argument('--apply', action='store_true', help='Apply the explicitly selected plan; never resets credentials or database')
    parser.add_argument('--log-dir', type=Path, help='Optional sanitized progress log')
    args = parser.parse_args(argv)
    log = ConsoleLog()
    stage, mutating, success = 'input validation', False, False
    try:
        if not re.fullmatch(r'[a-z][a-z0-9_]{0,63}', args.database):
            raise ProvisioningError('Invalid database identifier')
        if not re.fullmatch(r'[A-Za-z0-9.:-]{1,253}', args.service_host):
            raise ProvisioningError('Service account host must be exact, without wildcards')
        if args.user in ('root', 'vsm_admin', SERVICE):
            raise ProvisioningError('Use a separate existing schema-owner account, never root/admin/service')
        if args.socket and (not Path(args.socket).is_absolute() or args.port or args.ssl_ca):
            raise ProvisioningError('An absolute Unix socket cannot be combined with TCP settings')
        if args.port is not None and not 1 <= args.port <= 65535:
            raise ProvisioningError('Invalid TCP port')
        if args.host and not args.ssl_ca:
            raise ProvisioningError('TCP provisioning requires --ssl-ca with verified TLS; local development should use the confirmed socket')
        if args.ssl_ca and not args.ssl_ca.is_file():
            raise ProvisioningError('TLS CA file is unavailable')
        root = Path(__file__).resolve().parents[1]
        contract = load_contract(root / 'sql')
        tables, allowed = load_policy(root / 'scripts/service-access-policy.json', args.read_profile, contract)
        delegations = load_delegations(args.delegations, allowed)
        owner_password = password('Schema-owner MySQL password: ', 'MYSQL_PWD', args.password)
        admin_password = password('vsm_admin MySQL password: ', 'VSM_ADMIN_PASSWORD', args.admin_password)
        service_password = private_password_file(args.service_password_file) if args.service_password_file else os.environ.get('VSM_SERVICE_PASSWORD', '')
        if args.log_dir:
            log = RunLog(args.log_dir)
        log.write('SERVICE PROVISIONING: ' + ('apply' if args.apply else 'plan') + '; database=' + args.database)
        client = [args.mysql, '--no-defaults', '--no-login-paths', '--batch', '--raw', '--skip-column-names',
                  '--skip-force', '--skip-reconnect', '--unbuffered', '--binary-mode', '--default-character-set=utf8mb4', '--connect-timeout=5']
        if args.socket:
            client += ['--protocol=SOCKET', '--socket=' + args.socket]
        else:
            client += ['--protocol=TCP', '--host=' + args.host, '--port=' + str(args.port or 3306),
                       '--ssl-mode=VERIFY_IDENTITY', '--ssl-ca=' + str(args.ssl_ca)]
        def command(user):
            return client + ['--user=' + user]
        client_version = subprocess.check_output([args.mysql, '--no-defaults', '--version'], text=True, stderr=subprocess.PIPE)
        with ExitStack() as stack:
            stage = 'schema-owner connection preflight'
            owner = stack.enter_context(connect(command(args.user), owner_password, log))
            verify_environment(owner, client_version, log, read_only=True)
            stage = 'schema selection (' + args.database + ')'
            owner.run(f'USE {identifier(args.database)};')
            stage = 'read-only schema validation setup'
            owner.run('SET SESSION TRANSACTION READ ONLY;')
            stage = 'schema contract validation (' + args.database + ')'
            validate_service_schema(owner, args.database, contract, log)
            stage = 'read-column validation'
            validate_columns(owner, args.database, tables)
            # Match build.py's lock names and ordering; never run build/reset SQL.
            stage = 'database provisioning lock'
            if owner.run("SELECT GET_LOCK('vsm:build:" + checksum(args.database.encode())[:40] + "',0);") != '1':
                raise ProvisioningError('Database build/provisioning lock is held; no changes made')
            stage = 'administrator preflight'
            admin = stack.enter_context(connect(command('vsm_admin'), admin_password, log))
            verify_environment(admin, client_version, log, read_only=True)
            identity = rows(admin, 'SELECT JSON_ARRAY(USER(),CURRENT_USER());')[0]
            if identity != ['vsm_admin@localhost', 'vsm_admin@localhost']:
                raise ProvisioningError('Provisioning metadata requires the existing trusted vsm_admin@localhost setup identity')
            if admin.run("SELECT GET_LOCK('vsm:application-security',0);") != '1':
                raise ProvisioningError('Application-security provisioning lock is held; no changes made')
            admin.run(f'USE {identifier(args.database)};')
            # Owner can inspect definitions, but cannot perform administrative DDL.
            verify_build_privileges(admin, args.database, {'CREATE USER', 'ROLE_ADMIN'}, context='Service administrator')
            verify_build_privileges(admin, args.database, {'SELECT'}, context='Service administrator', grantable=True)
            verify_build_privileges(admin, args.database, {'SELECT', 'INSERT'}, context='Service metadata administrator')
            if delegations:
                verify_build_privileges(admin, args.database, {'EXECUTE'}, context='Service administrator', grantable=True)
            existing = rows(admin, f"SELECT JSON_ARRAY(User,Host) FROM mysql.user WHERE User='{SERVICE}';")
            account_exists = [SERVICE, args.service_host] in existing
            if account_exists and args.service_password:
                service_password = password('Existing shop_service MySQL password: ', 'VSM_SERVICE_PASSWORD', True)
            if account_exists and not service_password.strip():
                raise ProvisioningError('Existing account requires its current service password; use --service-password, a private file, or VSM_SERVICE_PASSWORD. No reset is performed')
            session_account = SERVICE + '@' + args.service_host
            stage = 'service permission and delegation inspection'
            service = stack.enter_context(connect(command(SERVICE), service_password, log)) if account_exists else None
            actions, _ = inspect_state(admin, service, args.database, session_account, args.service_host, tables, delegations)
            report = {'mode': 'apply' if args.apply else 'plan', 'database': args.database, 'service': session_account,
                      'profiles': sorted(set(args.read_profile)), 'actions': actions, 'state': 'changes-required' if actions else 'noop'}
            log.write('SERVICE PLAN: ' + json.dumps(report, sort_keys=True))
            if args.apply and actions:
                if admin.run('SELECT @@global.read_only OR @@global.super_read_only;') != '0':
                    raise ProvisioningError('Apply requires a writable server')
                if not account_exists and args.service_password:
                    service_password = password('New shop_service MySQL password: ', 'VSM_SERVICE_PASSWORD', True)
                    if service_password != private_prompt('Confirm new shop_service password: '):
                        raise ProvisioningError('New service password confirmation did not match')
                if not service_password.strip() or len(service_password) > 4096 or '\x00' in service_password:
                    raise ProvisioningError('Apply requires a private new/current service password; no password is generated or reset automatically')
                stage, mutating = 'native account/grant and metadata application', True
                apply_plan(admin, args.database, args.service_host, session_account, actions, service_password, delegations, log)
                stage = 'fresh service verification'
                # New connection observes actual default-role activation and host.
                verified = stack.enter_context(connect(command(SERVICE), service_password, log))
                remaining, _ = inspect_state(admin, verified, args.database, session_account, args.service_host, tables, delegations)
                if remaining:
                    raise ProvisioningError('Post-apply state differs from the approved plan; review partial state with --plan')
                verified.run(f'USE {identifier(args.database)}; SET SESSION TRANSACTION READ ONLY; START TRANSACTION;')
                for table, columns in sorted(tables.items()):
                    verified.run('SELECT ' + ','.join(identifier(column) for column in sorted(columns)) + ' FROM ' + identifier(table) + ' LIMIT 0;')
                verified.run('ROLLBACK;')
                log.write('SERVICE VERIFIED: connection, default role, exact SELECT/EXECUTE scope, registration and approved delegations')
            success = True
            log.write('SERVICE RESULT: ' + ('no changes (matching state)' if not actions else 'applied' if args.apply else 'plan only; no accounts, grants, credentials or records changed'))
        return 0
    except KeyboardInterrupt:
        log.write('Provisioning interrupted; review a fresh --plan before retrying. No automatic cleanup or credential rotation.')
        return 130
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError, KeyError, TypeError):
        # Neither driver exception strings nor SQL/passwords may leave this boundary.
        error = sys.exc_info()[1]
        detail = str(error) if isinstance(error, ProvisioningError) else 'Validation/connection failed; raw details withheld. Check the selected schema, owner and administrator authority.'
        log.write('SERVICE FAILED during ' + stage + ': ' + detail)
        if mutating:
            log.write('Native DDL/grants may be partially applied (implicit commits). No automatic account deletion, password reset or privilege rollback; inspect --plan with the same manifest.')
        return 1
    finally:
        if isinstance(log, RunLog):
            log.close('SUCCESS' if success else 'FAILED')


if __name__ == '__main__':
    sys.exit(main())
