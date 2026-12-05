#!/usr/bin/env python3
"""Refresh the Dec 6 appointment warehouse and separate MySQL report (inserts by default)."""

import argparse
from contextlib import ExitStack
from datetime import datetime, timezone
import getpass
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys

from database import Session, literal, verify_environment


ROOT = Path(__file__).resolve().parents[1]
COUNTS_SQL = """
    SELECT CAST(AppointmentDateTime AS DATE) AS AppointmentDate, Status,
           COUNT(*) AS AppointmentCount
    FROM ServiceAppointment
    GROUP BY CAST(AppointmentDateTime AS DATE), Status
    ORDER BY AppointmentDate, Status
"""
UPSERT_SQL = """
    INSERT INTO ServiceAppointment VALUES (?, ?, ?)
    ON CONFLICT (AppointmentID) DO UPDATE SET
      AppointmentDateTime = excluded.AppointmentDateTime, Status = excluded.Status
"""


class QuietLog:
    def write(self, message):
        pass


def validate_targets(ods_database, reporting_database):
    for name in (ods_database, reporting_database):
        if not re.fullmatch(r'[a-z][a-z0-9_]{0,63}', name):
            raise ValueError('Database names must be lowercase SQL identifiers (up to 64 characters)')
    if ods_database == reporting_database:
        raise ValueError('ODS and reporting databases must be separate')
    if not reporting_database.startswith('vsm_dev_reporting_'):
        raise ValueError('This prototype publishes only to a vsm_dev_reporting_* database')


def initialize_warehouse(warehouse, source):
    warehouse.execute("""CREATE TABLE IF NOT EXISTS WarehouseSource (
        Singleton INTEGER PRIMARY KEY CHECK (Singleton = 1), Identity VARCHAR NOT NULL)""")
    identity = json.dumps(source, sort_keys=True)
    existing = warehouse.execute('SELECT Identity FROM WarehouseSource WHERE Singleton=1').fetchone()
    if existing and existing[0] != identity:
        raise ValueError('Warehouse belongs to a different ODS server/database; use a new warehouse file')
    warehouse.execute('INSERT INTO WarehouseSource VALUES (1, ?) ON CONFLICT DO NOTHING', [identity])
    warehouse.execute("""CREATE TABLE IF NOT EXISTS ServiceAppointment (
        AppointmentID BIGINT PRIMARY KEY, AppointmentDateTime TIMESTAMP NOT NULL,
        Status VARCHAR NOT NULL)""")


def load_appointments(warehouse, rows, *, full=False):
    # Data and its MAX(ID) checkpoint commit together. No separate watermark file.
    warehouse.execute('BEGIN TRANSACTION')
    try:
        if full:
            warehouse.execute('DELETE FROM ServiceAppointment')
        if rows:
            warehouse.executemany(UPSERT_SQL, rows)
        warehouse.execute('COMMIT')
    except BaseException:
        warehouse.execute('ROLLBACK')
        raise


def publish_counts(reporting, counts):
    # Transactional replacement removes stale groups without TRUNCATE/DDL commits.
    # MySQL readers see either the previous snapshot or the complete new snapshot.
    stamp = datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M:%S.%f')
    reporting.run('START TRANSACTION;')
    try:
        reporting.run('DELETE FROM AppointmentCounts;')
        if counts:
            values = ',\n'.join(
                f'({literal(day.isoformat())},{literal(status)},{int(count)},{literal(stamp)})'
                for day, status, count in counts)
            reporting.run('INSERT INTO AppointmentCounts '
                          '(AppointmentDate,Status,AppointmentCount,RefreshedAtUTC) VALUES ' + values + ';')
        reporting.run('COMMIT;')
    except BaseException:
        # A fail-fast mysql error closes the connection and InnoDB rolls back.
        if reporting.process.poll() is None:
            reporting.run('ROLLBACK;')
        raise


def refresh(warehouse, ods, reporting, ods_database, *, full=False):
    source = {'server_uuid': ods.run('SELECT @@server_uuid;'), 'database': ods_database}
    initialize_warehouse(warehouse, source)
    before = warehouse.execute('SELECT COALESCE(MAX(AppointmentID),0) FROM ServiceAppointment').fetchone()[0]
    # READ ONLY is enforced by MySQL even if the supplied account has write rights.
    ods.run('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY;')
    try:
        predicate = '' if full else f'WHERE AppointmentID > {int(before)} '
        payload = ods.run("SELECT JSON_ARRAY(AppointmentID, "
                          "DATE_FORMAT(AppointmentDateTime, '%Y-%m-%d %H:%i:%s'), Status) "
                          f"FROM ServiceAppointment {predicate}"
                          'ORDER BY AppointmentID;')
        rows = [json.loads(line) for line in payload.splitlines()]
        ods.run('COMMIT;')
    except BaseException:
        if ods.process.poll() is None:
            ods.run('ROLLBACK;')
        raise
    load_appointments(warehouse, rows, full=full)
    counts = warehouse.execute(COUNTS_SQL).fetchall()
    # Always republish, even if no new rows: retry after a reporting failure heals
    # publication from the committed local warehouse without rereading old IDs.
    publish_counts(reporting, counts)
    after = warehouse.execute('SELECT COALESCE(MAX(AppointmentID),0) FROM ServiceAppointment').fetchone()[0]
    return {'mode': 'full' if full else 'incremental', 'extracted_rows': len(rows),
            'watermark_before': before, 'watermark_after': after,
            'warehouse_rows': sum(row[2] for row in counts), 'report_groups': len(counts)}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--mysql', default=os.environ.get('MYSQL_BIN', 'mysql'))
    parser.add_argument('--socket', required=True, help='Explicit MySQL socket; ODS and report share this server')
    parser.add_argument('--ods-database', required=True)
    parser.add_argument('--reporting-database', default='vsm_dev_reporting_dec6')
    parser.add_argument('--ods-user', default='vsm_developer')
    parser.add_argument('--reporting-user', default='vsm_developer')
    parser.add_argument('--warehouse', type=Path, default=ROOT / 'warehouse/appointments.duckdb')
    parser.add_argument('--full', action='store_true', help='Read all source rows and reconcile updates/deletes')
    args = parser.parse_args(argv)
    stage = 'configuration'
    try:
        validate_targets(args.ods_database, args.reporting_database)
        if str(args.warehouse) == ':memory:':
            raise ValueError('A persistent local warehouse file is required')
        import duckdb

        client_version = subprocess.check_output([args.mysql, '--no-defaults', '--version'], text=True).strip()
        with ExitStack() as stack:
            sessions = []
            for name, database, user, variable in (
                ('ODS', args.ods_database, args.ods_user, 'VSM_WAREHOUSE_ODS_PASSWORD'),
                ('reporting', args.reporting_database, args.reporting_user, 'VSM_WAREHOUSE_REPORTING_PASSWORD'),
            ):
                stage = name + ' connection/preflight'
                password = os.environ.get(variable)
                if password is None:
                    password = getpass.getpass(f'{name} {user} password: ')
                env = {key: value for key, value in os.environ.items()
                       if key != 'MYSQL_PWD' and not (key.startswith('VSM_') and 'PASSWORD' in key)}
                env['MYSQL_PWD'] = password
                command = [args.mysql, '--no-defaults', '--protocol=SOCKET', f'--socket={args.socket}',
                           f'--user={user}', f'--database={database}', '--batch', '--raw',
                           '--skip-column-names', '--skip-force', '--skip-reconnect', '--binary-mode',
                           '--unbuffered', '--default-character-set=utf8mb4']
                session = stack.enter_context(Session(command, env, QuietLog()))
                verify_environment(session, client_version, QuietLog(), read_only=True)
                sessions.append(session)
            ods, reporting = sessions
            stage = 'reporting table preflight'
            engine = reporting.run("SELECT ENGINE FROM information_schema.TABLES "
                                   "WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='AppointmentCounts';")
            if engine != 'InnoDB':
                raise ValueError('Authorize the reporting scope with scripts/accounts.py, then install '
                                 'the separate InnoDB reporting table using scripts/setup_reporting.py')
            # One cooperating writer per target throughout extraction/publication.
            lock = 'vsm_report:' + hashlib.sha256(args.reporting_database.encode()).hexdigest()[:48]
            if reporting.run(f'SELECT GET_LOCK({literal(lock)},0);') != '1':
                raise ValueError('Another refresh is publishing to this reporting database')
            stage = 'warehouse extraction/publication'
            args.warehouse.parent.mkdir(parents=True, exist_ok=True)
            warehouse = stack.enter_context(duckdb.connect(str(args.warehouse)))
            result = refresh(warehouse, ods, reporting, args.ods_database, full=args.full)
            print(json.dumps(result, sort_keys=True))
        return 0
    except Exception as error:
        # MySQL diagnostics may contain row values; never emit raw SQL or secrets.
        detail = str(error) if isinstance(error, (ValueError, ImportError)) else type(error).__name__
        print(f'Refresh failed during {stage}: {detail}', file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
