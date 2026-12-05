#!/usr/bin/env python3
"""Install an absent development reporting database after explicit accounts.py provisioning."""

from pathlib import Path
import os
import re
import subprocess
import sys

from accounts import verify_build_privileges
from database import literal, verify_environment
from provision_service import Parser, private_prompt
from refresh_warehouse import QuietLog
from service_provisioning import ProvisioningError, connect, private_password_file


ROOT = Path(__file__).resolve().parents[1]


def main(argv=None):
    parser = Parser(description=__doc__)
    parser.add_argument('--mysql', default=os.environ.get('MYSQL_BIN', 'mysql'))
    parser.add_argument('--socket', required=True)
    parser.add_argument('--database', required=True, help='Exact vsm_dev_reporting_* database already authorized via accounts.py')
    parser.add_argument('--password-file', type=Path, help='Private 0600/0400 existing vsm_developer password; otherwise prompt')
    args = parser.parse_args(argv)
    stage = 'input validation'
    mutating = False
    try:
        if not re.fullmatch(r'vsm_dev_reporting_[a-z0-9_]+', args.database) or len(args.database) > 64:
            raise ProvisioningError('Select an exact vsm_dev_reporting_* database (up to 64 characters)')
        if not Path(args.socket).is_absolute():
            raise ProvisioningError('Select an absolute MySQL socket path')
        password = private_password_file(args.password_file) if args.password_file else private_prompt('Existing vsm_developer password: ')
        if not password.strip():
            raise ProvisioningError('An existing developer password is required')
        version = subprocess.check_output([args.mysql, '--no-defaults', '--version'], text=True).strip()
        command = [args.mysql, '--no-defaults', '--protocol=SOCKET', f'--socket={args.socket}',
                   '--user=vsm_developer', '--batch', '--raw', '--skip-column-names',
                   '--skip-force', '--skip-reconnect', '--binary-mode', '--unbuffered',
                   '--default-character-set=utf8mb4']
        stage = 'developer connection/preflight'
        with connect(command, password, QuietLog()) as owner:
            verify_environment(owner, version, QuietLog(), read_only=True)
            if owner.run('SELECT CURRENT_USER();') != 'vsm_developer@localhost':
                raise ProvisioningError('Use the existing vsm_developer@localhost setup identity')
            stage = 'reporting scope preflight'
            try:
                verify_build_privileges(owner, args.database, {'CREATE', 'SELECT', 'INSERT', 'DELETE'},
                                        context='Reporting setup', direct_only=True)
            except ValueError as error:
                raise ProvisioningError(str(error) + '. First run scripts/accounts.py with this exact --database.') from None
            existing = owner.run('SELECT COUNT(*) FROM information_schema.SCHEMATA '
                                 f'WHERE SCHEMA_NAME={literal(args.database)};')
            if existing != '0':
                raise ProvisioningError('Reporting database already exists; inspect it and use refresh. Setup never resets it')
            if owner.run('SELECT @@global.read_only OR @@global.super_read_only;') != '0':
                raise ProvisioningError('Reporting setup requires a writable server')
            sql = (ROOT / 'sql/reporting/setup.sql').read_text().replace('vsm_dev_reporting_dec6', args.database)
            stage = 'reporting installation'
            mutating = True
            owner.run(sql)
            check = owner.run(f'SELECT COUNT(*) FROM `{args.database}`.AppointmentCounts;')
            if check != '0':
                raise ProvisioningError('New reporting table did not pass the empty-table check')
        print(f'REPORTING SETUP SUCCESS: {args.database}.AppointmentCounts (0 rows)')
        return 0
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        detail = str(error) if isinstance(error, ValueError) else type(error).__name__
        print(f'Reporting setup failed during {stage}: {detail}', file=sys.stderr)
        if mutating:
            print('DDL may be partially applied; inspect the selected reporting database. No automatic reset.', file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
