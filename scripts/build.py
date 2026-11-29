#!/usr/bin/env python3
"""Build a fresh current database, or validate an existing schema without writes."""

import argparse
from contextlib import ExitStack
import getpass
import os
from pathlib import Path
import re
import subprocess
import sys

from database import checksum, literal, RunLog, Session, source_revision, verify_environment
from schema_validation import load_contract, validate_initial_policy, validate_schema
from accounts import SCHEMA_PRIVILEGES, verify_build_privileges


PROJECT_DATABASE = 'vehicle_service_maintenance'
DEMO_FILE = '08_demo_accounts.sql'
FIXTURE_PRINCIPALS = ('role_service_advisor', 'role_technician', 'role_manager',
                      'sa_amy', 'tech_ben', 'mgr_mike', 'tech_carla')
BUILD_FILES = ('01_schema.sql', '02_indexes.sql', '04_procedures.sql',
               '03_views_reports.sql', '06_sample_data.sql', '05_triggers_roles.sql',
               DEMO_FILE, '07_tests.sql')


def load_inputs(sql_dir):
    """Read every current input and reject an invalid manifest before any DDL."""
    manifest = (sql_dir / 'build.sql').read_text()
    entries = re.findall(r'^\s*SOURCE\b([^\n]*)', manifest, re.MULTILINE | re.IGNORECASE)
    if [entry.strip() for entry in entries] != list(BUILD_FILES):
        raise ValueError('Invalid build input order; expected the current 01–08 files exactly once')
    inputs = {}
    for name in BUILD_FILES:
        data = (sql_dir / name).read_bytes()
        if re.search(r'^\s*SOURCE\b', data.decode('utf-8'), re.MULTILINE | re.IGNORECASE):
            raise ValueError(f'Nested SOURCE is not supported: {name}')
        inputs[name] = data
    # These boundaries preserve the reviewed index-before-FK creation order.
    schema = inputs['01_schema.sql'].decode('utf-8')
    for marker in ('-- BEGIN APPLICATION TABLES\n', '-- BEGIN FOREIGN KEYS\n'):
        if schema.count(marker) != 1:
            raise ValueError('Missing/duplicate schema phase boundary: ' + marker.strip())
    if schema.index('-- BEGIN FOREIGN KEYS\n') < schema.index('-- BEGIN APPLICATION TABLES\n'):
        raise ValueError('Invalid schema phase boundary order; tables must precede foreign keys')
    return inputs


def install(session, log, database, inputs, contract, with_demo, get_admin):
    def run(name, sql):
        log.write(f'OPERATION {name} sha256={checksum(inputs[name])}')
        operation = get_admin() if name == DEMO_FILE else session
        if operation is not session:
            log.write('ADMIN OPERATION: ' + name)
        operation.run(sql.replace(PROJECT_DATABASE, database), echo=True)

    prefix, body = inputs['01_schema.sql'].decode('utf-8').split('-- BEGIN APPLICATION TABLES\n')
    tables, foreign_keys = body.split('-- BEGIN FOREIGN KEYS\n')
    run('01_schema.sql', prefix + tables)
    run('02_indexes.sql', inputs['02_indexes.sql'].decode('utf-8'))
    log.write('OPERATION 01_schema.sql foreign keys')
    session.run(foreign_keys.replace(PROJECT_DATABASE, database), echo=True)
    for name in BUILD_FILES[2:]:
        if name == DEMO_FILE and not with_demo:
            log.write('SKIP optional ' + DEMO_FILE)
            continue
        run(name, inputs[name].decode('utf-8'))
    validate_schema(session, database, contract)
    validate_initial_policy(session, contract)
    log.write(f"CURRENT SCHEMA: VERIFIED ({len(contract['objects'])} objects)")
    log.write('DATABASE TEST SUITE: PASS (see individual SQL assertions above)')


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--database', default=PROJECT_DATABASE)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--dev-reset', action='store_true', help='Delete/recreate only a database named vsm_dev_*')
    mode.add_argument('--validate-only', action='store_true', help='Read-only definition/definer validation; no SQL files are executed')
    parser.add_argument('--with-demo-accounts', action='store_true', help='Opt in to demo users/roles; existing principals cause refusal')
    parser.add_argument('--mysql', default=os.environ.get('MYSQL_BIN', 'mysql'))
    parser.add_argument('-u', '--user', default='vsm_developer')
    parser.add_argument('-p', '--password', action='store_true', help='Prompt for a developer password')
    parser.add_argument('--admin-user', default='vsm_admin', help='Separate account for principal inspection and optional demo provisioning')
    parser.add_argument('--admin-password', action='store_true', help='Prompt for admin password (otherwise VSM_ADMIN_PASSWORD)')
    parser.add_argument('--socket')
    parser.add_argument('--host')
    parser.add_argument('--port', type=int)
    parser.add_argument('--log-dir', type=Path, help='Log directory (default: repository logs/)')
    args = parser.parse_args(argv)
    if 'root' in (args.user, args.admin_user):
        parser.error('Root is reserved for initial bootstrapping; use developer/admin accounts')
    if args.user == 'vsm_admin' or args.user == args.admin_user:
        parser.error('Builds require a developer account separate from the administrative account')
    if not re.fullmatch(r'[a-z][a-z0-9_]{0,63}', args.database):
        parser.error('Database names must use lowercase letters, digits, and underscores (max 64)')
    if args.dev_reset and not re.fullmatch(r'vsm_dev_[a-z0-9_]+', args.database):
        parser.error('--dev-reset is development-only and requires a vsm_dev_* database')
    if args.validate_only and (args.with_demo_accounts or args.admin_password):
        parser.error('--validate-only cannot provision demo accounts or request an administrative password')

    root = Path(__file__).resolve().parent.parent
    log = None
    status = 'FAILED'
    action = 'Validation' if args.validate_only else 'Build'
    try:
        log = RunLog(args.log_dir or root / 'logs')
        log.write(f"MODE: {'validate-only' if args.validate_only else 'build'}; DATABASE: {args.database}")
        sha, dirty = source_revision(root)
        log.write(f'SOURCE COMMIT: {sha}; WORKTREE DIRTY: {str(dirty).lower()}')
        inputs = load_inputs(root / 'sql')
        contract = load_contract(root / 'sql')
        client_version = subprocess.check_output([args.mysql, '--no-defaults', '--version'], text=True).strip()
        client = [args.mysql, '--no-defaults', '--batch', '--raw', '--skip-column-names',
                  '--skip-force', '--skip-reconnect', '--unbuffered', '--binary-mode',
                  '--default-character-set=utf8mb4', f'--user={args.user}']
        if args.socket:
            client += ['--protocol=SOCKET', f'--socket={args.socket}']
        else:
            if args.host:
                client.append(f'--host={args.host}')
            if args.port is not None:
                client.append(f'--port={args.port}')
        env = os.environ.copy()
        env.pop('VSM_ADMIN_PASSWORD', None)
        if args.password:
            env['MYSQL_PWD'] = getpass.getpass('MySQL password: ')
        with ExitStack() as connections:
            session = connections.enter_context(Session(client, env, log))
            verify_environment(session, client_version, log, read_only=args.validate_only)
            exists = session.run('SELECT COUNT(*) FROM information_schema.SCHEMATA '
                                 f'WHERE SCHEMA_NAME = {literal(args.database)};') != '0'
            if args.validate_only:
                if not exists:
                    raise ValueError('Validation requires an existing database')
                session.run(f'USE `{args.database}`;')
                session.run('SET SESSION TRANSACTION READ ONLY;')
                validate_schema(session, args.database, contract)
                log.write(f"CURRENT SCHEMA: VERIFIED ({len(contract['objects'])} objects)")
                log.write('READ ONLY: no schema, application, policy, or account data changed; SQL assertions not run')
            else:
                lock = 'vsm:build:' + checksum(args.database.encode())[:40]
                if session.run(f'SELECT GET_LOCK({literal(lock)}, 0);') != '1':
                    raise ValueError('Another build connection holds the database build lock')
                # The connection holds the lock through account preflight/reset/build.
                # CREATE DATABASE without IF NOT EXISTS also guards other creators.
                exists = session.run('SELECT COUNT(*) FROM information_schema.SCHEMATA '
                                     f'WHERE SCHEMA_NAME = {literal(args.database)};') != '0'
                if exists and not args.dev_reset:
                    raise ValueError(f"Refusing existing database '{args.database}'; contents were not changed")
                admin_env = env.copy()
                admin_env.pop('MYSQL_PWD', None)
                if args.admin_password:
                    admin_env['MYSQL_PWD'] = getpass.getpass('Administrative MySQL password: ')
                elif 'VSM_ADMIN_PASSWORD' in os.environ:
                    admin_env['MYSQL_PWD'] = os.environ['VSM_ADMIN_PASSWORD']
                admin_client = [f'--user={args.admin_user}' if option.startswith('--user=') else option for option in client]
                admin = connections.enter_context(Session(admin_client, admin_env, log))
                identity = admin.run('SELECT CURRENT_USER();')
                if identity.split('@', 1)[0] == 'root':
                    raise ValueError('Root is not an administrative build identity')
                log.write(f'ADMINISTRATIVE ACCOUNT: {identity}')
                names = ', '.join(literal(name) for name in FIXTURE_PRINCIPALS)
                collisions = admin.run(f'SELECT User, Host FROM mysql.user WHERE User IN ({names});')
                log.write('ADMIN inspection: current native-principal collision preflight')
                if collisions:
                    raise ValueError('Refusing fresh build: existing users/roles would collide; '
                                     'explicit privilege conversion is required:\n' + collisions)
                verify_build_privileges(session, args.database, SCHEMA_PRIVILEGES.split(', '),
                                        context='Developer', direct_only=True)
                if args.with_demo_accounts:
                    verify_build_privileges(admin, args.database, {'CREATE USER', 'ROLE_ADMIN'}, context='Demo administrator')
                    verify_build_privileges(admin, args.database, {'SELECT', 'EXECUTE'},
                                            context='Demo administrator', grantable=True)
                log.write('BUILD AUTHORITY PREFLIGHT: PASS')
                if args.dev_reset:
                    log.write(f'OPERATION DEVELOPMENT RESET: {args.database}')
                    session.run(f'DROP DATABASE IF EXISTS `{args.database}`;')
                log.write(f'Building {args.database}')
                session.run(f'SET @build_with_demo_accounts = {int(args.with_demo_accounts)};')
                install(session, log, args.database, inputs, contract, args.with_demo_accounts, lambda: admin)
        log.write(f'{action} succeeded: {args.database}')
        status = 'SUCCESS'
        return 0
    except KeyboardInterrupt:
        status = 'INTERRUPTED'
        if log:
            log.write('Interrupted; database may be partial. Inspect retained data and logs before an explicit development reset.')
        return 130
    except (OSError, ValueError, RuntimeError, subprocess.CalledProcessError) as error:
        message = f'{action} refused/failed: {error}'
        if log:
            log.write(message)
        print(message, file=sys.stderr)
        return 1
    finally:
        if log:
            log.close(status)


if __name__ == '__main__':
    sys.exit(main())
