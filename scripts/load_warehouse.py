#!/usr/bin/env python3
"""Initial/repeat full dimensional ODS extraction into the selected DuckDB file."""

import argparse
import getpass
import json
import os
from pathlib import Path
import re
import subprocess
import sys

from database import verify_environment
from refresh_warehouse import QuietLog
from service_provisioning import connect
from warehouse_model import extract_snapshot, load_snapshot


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--mysql', default=os.environ.get('MYSQL_BIN','mysql'))
    parser.add_argument('--socket', required=True)
    parser.add_argument('--ods-database', required=True)
    parser.add_argument('--ods-user', default='vsm_developer')
    parser.add_argument('--warehouse', required=True, type=Path, help='Explicit persistent file; may be the existing appointment warehouse')
    args = parser.parse_args(argv)
    stage = 'input validation'
    try:
        if not re.fullmatch(r'[a-z][a-z0-9_]{0,63}',args.ods_database) or not Path(args.socket).is_absolute():
            raise ValueError('Use the selected lowercase ODS database and absolute MySQL socket')
        if args.ods_user in ('root','vsm_admin','shop_service') or str(args.warehouse)==':memory:':
            raise ValueError('Use a separate ODS reader/owner and an explicit persistent warehouse file')
        import duckdb
        password = os.environ.get('VSM_WAREHOUSE_ODS_PASSWORD')
        if password is None:
            password = getpass.getpass(f'ODS {args.ods_user} password: ')
        command = [args.mysql,'--no-defaults','--no-login-paths','--protocol=SOCKET',f'--socket={args.socket}',
                   f'--user={args.ods_user}',f'--database={args.ods_database}','--batch','--raw',
                   '--skip-column-names','--skip-force','--skip-reconnect','--binary-mode','--unbuffered',
                   '--default-character-set=utf8mb4']
        version = subprocess.check_output([args.mysql,'--no-defaults','--version'],text=True).strip()
        stage = 'warehouse file lock'
        args.warehouse.parent.mkdir(parents=True,exist_ok=True)
        # Hold DuckDB's writer lock during extraction too, so a competing CLI
        # cannot extract an older snapshot and later overwrite a newer load.
        with duckdb.connect(str(args.warehouse)) as warehouse:
            stage = 'ODS snapshot extraction'
            with connect(command,password,QuietLog()) as ods:
                verify_environment(ods,version,QuietLog(),read_only=True)
                snapshot = extract_snapshot(ods,args.ods_database)
            stage = 'transactional warehouse loading'
            result = load_snapshot(warehouse,snapshot)
        print(json.dumps(result,sort_keys=True))
        return 0
    except Exception as error:
        detail = str(error) if isinstance(error,(ValueError,ImportError)) else type(error).__name__
        print(f'Dimensional load failed during {stage}: {detail}',file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
