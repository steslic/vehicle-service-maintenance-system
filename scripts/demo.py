#!/usr/bin/env python3
"""Run the current SQL demonstration through real, separately authenticated users."""

import argparse
from datetime import datetime, timedelta, timezone
import getpass
import json
import os
from pathlib import Path
import re
import subprocess
import sys

from database import BUILD_SQL_MODE, Session, literal, verify_environment
from schema_validation import load_contract, validate_schema


ACCOUNTS = {
    'vsm_developer': ('VSM_DEMO_DEVELOPER_PASSWORD', None),
    'sa_amy': ('VSM_DEMO_ADVISOR_PASSWORD', 'role_service_advisor'),
    'tech_ben': ('VSM_DEMO_TECHNICIAN_PASSWORD', 'role_technician'),
    'mgr_mike': ('VSM_DEMO_MANAGER_PASSWORD', 'role_manager'),
}
VIN = '9ABCDEF1234567890'
NAME = 'Live Demo Customer'
MARKER = re.compile(r'^-- @demo ([a-z0-9-]+) ([a-z_]+)(?: error=(\d+)/(\w{5}))?$')


class QuietLog:
    def write(self, message):
        pass


def load_steps(path):
    steps = []
    current = None
    for line in path.read_text().splitlines():
        match = MARKER.fullmatch(line)
        if match:
            if current is not None:
                steps.append(current)
            name, user, error, state = match.groups()
            if user not in ACCOUNTS:
                raise ValueError('Unknown demonstration account: ' + user)
            current = {'name': name, 'user': user, 'error': int(error) if error else None,
                       'state': state, 'lines': []}
        elif current is not None:
            current['lines'].append(line)
        elif line.strip() and not line.startswith('--'):
            raise ValueError('SQL must belong to an authenticated demo step')
    if current is not None:
        steps.append(current)
    if not steps or len({step['name'] for step in steps}) != len(steps):
        raise ValueError('Demo steps must be nonempty and uniquely named')
    for step in steps:
        step['sql'] = '\n'.join(step.pop('lines'))
        if not re.search(r'^(?:SELECT|SET|CALL|SHOW|UPDATE)\b', step['sql'], re.MULTILINE):
            raise ValueError('Empty demo step: ' + step['name'])
        if re.search(r'^\s*(?:SOURCE|USE|CREATE|ALTER|DROP|GRANT|REVOKE|TRUNCATE)\b',
                     step['sql'], re.MULTILINE | re.IGNORECASE):
            raise ValueError('Demo steps cannot install objects or change permissions')
    return steps


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--database', required=True, help='Fresh demo-enabled vsm_dev_* database')
    parser.add_argument('--socket', required=True, help='Explicit socket of the selected disposable server')
    parser.add_argument('--mysql', default=os.environ.get('MYSQL_BIN', 'mysql'))
    args = parser.parse_args(argv)
    if not re.fullmatch(r'vsm_dev_[a-z0-9_]+', args.database) or len(args.database) > 64:
        parser.error('Demonstrations require a disposable vsm_dev_* database')
    root = Path(__file__).resolve().parent.parent
    try:
        steps = load_steps(root / 'sql/demo.sql')
        contract = load_contract(root / 'sql')
        passwords = {user: os.environ.get(variable) or getpass.getpass(user + ' password: ')
                     for user, (variable, _) in ACCOUNTS.items()}
        client = [args.mysql, '--no-defaults', '--protocol=SOCKET', f'--socket={args.socket}',
                  '--batch', '--raw', '--skip-column-names', '--skip-force', '--skip-reconnect',
                  '--binary-mode', '--unbuffered', '--default-character-set=utf8mb4', f'--database={args.database}']
        def environment(user):
            env = {key: value for key, value in os.environ.items()
                   if key not in {'MYSQL_PWD', 'VSM_ADMIN_PASSWORD', *(item[0] for item in ACCOUNTS.values())}}
            env['MYSQL_PWD'] = passwords[user]
            return env
        def command(user):
            return [*client, f'--user={user}']
        version = subprocess.check_output([args.mysql, '--no-defaults', '--version'], text=True).strip()
        # Authenticate all accounts and validate definitions before any demo write.
        for user, (_, role) in ACCOUNTS.items():
            with Session(command(user), environment(user), QuietLog()) as session:
                identity = json.loads(session.run('SELECT JSON_ARRAY(CURRENT_USER(), '
                    'CAST(CURRENT_ROLE() AS CHAR CHARACTER SET utf8mb4));'))
                if identity[0].split('@', 1)[0] != user or (role and role not in identity[1]):
                    raise ValueError(f'Wrong authenticated identity or inactive default role: {user}: {identity!r}')
                if user == 'vsm_developer':
                    verify_environment(session, version, QuietLog(), read_only=True)
                    validate_schema(session, args.database, contract)
                    if session.run('SELECT @@global.read_only OR @@global.super_read_only;') != '0':
                        raise ValueError('The demonstration requires a writable disposable server')
                    used = session.run(f'SELECT (SELECT COUNT(*) FROM Vehicle WHERE VIN={literal(VIN)}) + '
                        f'(SELECT COUNT(*) FROM Customer WHERE Name={literal(NAME)});')
                    if used != '0':
                        raise ValueError('Demo records already exist; use a fresh disposable database. No records were changed.')
                    audit_start = int(session.run('SELECT COALESCE(MAX(AuditLogID), 0) FROM AuditLog;'))
        now = datetime.now(timezone.utc)
        slot = (now + timedelta(days=200)).replace(hour=9, minute=0, second=0, microsecond=0)
        preamble = (f"SET SESSION sql_mode={literal(BUILD_SQL_MODE)}; SET SESSION time_zone='+00:00'; "
                    'SET SESSION completion_type=0; SET autocommit=1; '
                    f'SET @demo_vin={literal(VIN)}, @demo_name={literal(NAME)}, '
                    f"@demo_slot={literal(slot.strftime('%Y-%m-%d %H:%M:%S'))}, "
                    f'@demo_audit_start={audit_start};\n')
        checks = 0
        rejections = 0
        for step in steps:
            print(f"STEP {step['name']} ({step['user']})", flush=True)
            result = subprocess.run(command(step['user']), env=environment(step['user']),
                input=preamble + step['sql'], text=True, capture_output=True, timeout=90)
            if step['error'] is not None:
                diagnostic = f"ERROR {step['error']} ({step['state']})"
                if result.returncode == 0 or diagnostic not in result.stderr:
                    raise ValueError(f"{step['name']}: expected {diagnostic}; received {result.stderr or result.stdout}")
                rejections += 1
                print('  PASS expected rejection: ' + diagnostic)
                continue
            if result.returncode:
                raise ValueError(step['name'] + ': ' + result.stderr)
            for line in result.stdout.splitlines():
                if line.startswith('DEMO_CHECK\t'):
                    _, label, value = line.split('\t')
                    if value != '1':
                        raise ValueError(step['name'] + ': check failed: ' + label)
                    checks += 1
                    print('  PASS ' + label)
                else:
                    print(line)
        if checks == 0:
            raise ValueError('No demonstration verification checks ran')
        print(f'DEMO PASSED: {len(steps)} steps; {checks} checks; {rejections} expected rejections')
        return 0
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
        print('Demo failed: ' + str(error), file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
