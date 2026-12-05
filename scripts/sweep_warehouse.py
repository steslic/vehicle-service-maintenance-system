#!/usr/bin/env python3
"""One repeatable intraday financial sweep: snapshot diff, warehouse delta, publication."""

from contextlib import ExitStack
import getpass
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys

from database import literal, verify_environment
from provision_service import Parser
from refresh_warehouse import QuietLog, validate_targets
from service_provisioning import connect, private_password_file
from warehouse_model import extract_snapshot
from warehouse_sweeps import apply_sweep, publish_financials


def main(argv=None):
    parser=Parser(description=__doc__)
    parser.add_argument('--mysql',default=os.environ.get('MYSQL_BIN','mysql'))
    parser.add_argument('--socket',required=True)
    parser.add_argument('--ods-database',required=True)
    parser.add_argument('--reporting-database',default='vsm_dev_reporting_dec6')
    parser.add_argument('--warehouse',required=True,type=Path)
    parser.add_argument('--ods-user',default='vsm_developer')
    parser.add_argument('--reporting-user',default='vsm_developer')
    parser.add_argument('--ods-password-file',type=Path)
    parser.add_argument('--reporting-password-file',type=Path)
    parser.add_argument('--full',action='store_true',help='Full rebuild and baseline reset; ordinary sweeps apply only row deltas')
    args=parser.parse_args(argv)
    stage='input validation'
    try:
        validate_targets(args.ods_database,args.reporting_database)
        if not Path(args.socket).is_absolute() or str(args.warehouse)==':memory:':
            raise ValueError('Select an absolute socket and persistent warehouse file')
        if args.ods_user in ('root','vsm_admin','shop_service') or args.reporting_user in ('root','vsm_admin','shop_service'):
            raise ValueError('Use existing reader/publisher or developer accounts; never root/admin/GUI service')
        import duckdb
        version=subprocess.check_output([args.mysql,'--no-defaults','--version'],text=True).strip()
        def secret(kind,path):
            if path:
                return private_password_file(path)
            value=os.environ.get('VSM_WAREHOUSE_'+kind.upper()+'_PASSWORD')
            return value if value is not None else getpass.getpass(kind+' password: ')
        ods_secret=secret('ODS',args.ods_password_file)
        reporting_secret=secret('REPORTING',args.reporting_password_file)
        base=[args.mysql,'--no-defaults','--no-login-paths','--protocol=SOCKET',f'--socket={args.socket}',
              '--batch','--raw','--skip-column-names','--skip-force','--skip-reconnect','--binary-mode',
              '--unbuffered','--default-character-set=utf8mb4']
        args.warehouse.parent.mkdir(parents=True,exist_ok=True)
        stage='warehouse file lock'
        with ExitStack() as stack:
            warehouse=stack.enter_context(duckdb.connect(str(args.warehouse)))
            stage='reporting preflight'
            reporting=stack.enter_context(connect(base+[f'--user={args.reporting_user}',f'--database={args.reporting_database}'],reporting_secret,QuietLog()))
            verify_environment(reporting,version,QuietLog(),read_only=True)
            engines=reporting.run("SELECT TABLE_NAME,ENGINE FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() "
                "AND TABLE_NAME IN ('QuarterlyFinancials','FinancialPublication');").splitlines()
            if len(engines)!=2 or any(line.split('\t')[-1]!='InnoDB' for line in engines):
                raise ValueError('Install financial reporting tables with setup_reporting.py (existing databases: --add-financials)')
            lock='vsm_financial:'+hashlib.sha256(args.reporting_database.encode()).hexdigest()[:48]
            if reporting.run(f'SELECT GET_LOCK({literal(lock)},0);')!='1':
                raise ValueError('Another financial sweep holds the reporting lock; retry later')
            stage='read-only ODS snapshot'
            ods=stack.enter_context(connect(base+[f'--user={args.ods_user}',f'--database={args.ods_database}'],ods_secret,QuietLog()))
            verify_environment(ods,version,QuietLog(),read_only=True)
            snapshot=extract_snapshot(ods,args.ods_database)
            stage='warehouse delta/checkpoint transaction'
            checkpoint=apply_sweep(warehouse,snapshot,full=args.full)
            stage='transactional financial publication'
            publication=publish_financials(reporting,warehouse,snapshot,checkpoint)
            print(json.dumps({'sweep':checkpoint,'publication':publication},sort_keys=True))
        return 0
    except Exception as error:
        detail=str(error) if isinstance(error,(ValueError,ImportError)) else type(error).__name__
        print(f'Sweep failed during {stage}: {detail}',file=sys.stderr)
        return 1


if __name__=='__main__':
    sys.exit(main())
