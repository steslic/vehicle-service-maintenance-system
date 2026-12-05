"""Dec 6 prototype: real DuckDB + private MySQL + the GUI's booking procedure.

Run with .venv-warehouse/bin/python -B -m unittest discover -s tests \
    -p test_warehouse_reporting.py -v
"""

from datetime import date
import json
import os
import subprocess
import sys
import unittest
import uuid

from actor_test_support import RegisteredActorMixin
from mysql_test_support import DisposableMySQLTestCase, ROOT
import duckdb
from refresh_warehouse import (COUNTS_SQL, initialize_warehouse, load_appointments,
                               validate_targets)


class WarehouseBehaviorTest(unittest.TestCase):
    def setUp(self):
        self.warehouse = duckdb.connect()
        self.addCleanup(self.warehouse.close)
        self.source = {'server_uuid': 'private-server', 'database': 'vsm_dev_ods'}
        initialize_warehouse(self.warehouse, self.source)

    def test_upsert_preserves_grain_and_groups_by_calendar_date_and_status(self):
        rows = [(1, '2026-12-06 09:00:00', 'Scheduled'),
                (2, '2026-12-06 23:59:59', 'Scheduled'),
                (3, '2026-12-07 00:00:00', 'Scheduled')]
        load_appointments(self.warehouse, rows)
        load_appointments(self.warehouse, rows)
        load_appointments(self.warehouse, [(2, '2026-12-06 23:59:59', 'Cancelled')])
        self.assertEqual(self.warehouse.execute(COUNTS_SQL).fetchall(), [
            (date(2026, 12, 6), 'Cancelled', 1), (date(2026, 12, 6), 'Scheduled', 1),
            (date(2026, 12, 7), 'Scheduled', 1)])

    def test_full_snapshot_removes_deleted_rows_and_empty_snapshot_is_valid(self):
        load_appointments(self.warehouse, [(1, '2026-12-06 09:00:00', 'Scheduled')])
        load_appointments(self.warehouse, [], full=True)
        self.assertEqual(self.warehouse.execute(COUNTS_SQL).fetchall(), [])

    def test_failed_load_rolls_back_rows_and_watermark(self):
        load_appointments(self.warehouse, [(1, '2026-12-06 09:00:00', 'Scheduled')])
        with self.assertRaises(duckdb.Error):
            load_appointments(self.warehouse, [(2, '2026-12-06 09:00:00', 'Scheduled'),
                                                (3, 'invalid timestamp', 'Scheduled')], full=True)
        self.assertEqual(self.warehouse.execute('SELECT AppointmentID FROM ServiceAppointment').fetchall(), [(1,)])

    def test_warehouse_cannot_mix_sources(self):
        initialize_warehouse(self.warehouse, self.source)
        with self.assertRaisesRegex(ValueError, 'different ODS'):
            initialize_warehouse(self.warehouse, dict(self.source, database='vsm_dev_other'))

    def test_target_guards(self):
        for ods, reporting in [('vsm_dev_reporting_dec6', 'vsm_dev_reporting_dec6'),
                               ('vsm_dev_ods', 'vehicle_service_maintenance'),
                               ('invalid;name', 'vsm_dev_reporting_dec6')]:
            with self.subTest(ods=ods, reporting=reporting), self.assertRaises(ValueError):
                validate_targets(ods, reporting)


class WarehouseReportingDemoTest(RegisteredActorMixin, DisposableMySQLTestCase):
    def setUp(self):
        super().setUp()
        self.reporting_database = 'vsm_dev_reporting_dec6'
        self.addCleanup(lambda: self.sql(f'DROP DATABASE IF EXISTS `{self.reporting_database}`;'))
        admin_file = self.fixture / 'admin.password'
        developer_file = self.fixture / 'developer.password'
        for path, password in ((admin_file, self.admin_password), (developer_file, self.developer_password)):
            path.touch(mode=0o600)
            path.write_text(password)
        # Exercise the actual documented authorization + installation commands,
        # starting with no reporting-schema rights on the developer account.
        common = ['--mysql', self.mysql, '--socket', self.socket, '--database', self.reporting_database]
        for script, password_file in [('accounts.py', admin_file), ('setup_reporting.py', developer_file)]:
            result = subprocess.run([sys.executable, '-B', str(ROOT / 'scripts' / script), *common,
                                     '--password-file', str(password_file)], text=True, capture_output=True, timeout=30)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.password = uuid.uuid4().hex
        self.addCleanup(lambda: self.admin_sql(
            "DROP USER IF EXISTS 'warehouse_reader'@'localhost', 'warehouse_publisher'@'localhost', "
            "'warehouse_bi'@'localhost';"))
        self.admin_sql(f"""
            CREATE USER 'warehouse_reader'@'localhost' IDENTIFIED BY '{self.password}';
            CREATE USER 'warehouse_publisher'@'localhost' IDENTIFIED BY '{self.password}';
            CREATE USER 'warehouse_bi'@'localhost' IDENTIFIED BY '{self.password}';
            GRANT SELECT (AppointmentID, AppointmentDateTime, Status)
              ON `{self.database}`.ServiceAppointment TO 'warehouse_reader'@'localhost';
            GRANT SELECT, INSERT, DELETE ON `{self.reporting_database}`.AppointmentCounts
              TO 'warehouse_publisher'@'localhost';
            GRANT SELECT ON `{self.reporting_database}`.AppointmentCounts TO 'warehouse_bi'@'localhost';
        """)
        self.warehouse_path = self.fixture / 'appointments.duckdb'

    def run_refresh(self, *options, succeeds=True):
        env = {key: value for key, value in os.environ.items()
               if key != 'MYSQL_PWD' and not (key.startswith('VSM_') and 'PASSWORD' in key)}
        env.update(VSM_WAREHOUSE_ODS_PASSWORD=self.password,
                   VSM_WAREHOUSE_REPORTING_PASSWORD=self.password)
        result = subprocess.run([
            sys.executable, '-B', str(ROOT / 'scripts/refresh_warehouse.py'),
            '--mysql', self.mysql, '--socket', self.socket, '--ods-database', self.database,
            '--ods-user', 'warehouse_reader', '--reporting-user', 'warehouse_publisher',
            '--warehouse', str(self.warehouse_path), *options,
        ], env=env, text=True, capture_output=True, timeout=60)
        if succeeds:
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            return json.loads(result.stdout)
        self.assertNotEqual(result.returncode, 0)
        return result

    def report_rows(self):
        query = (ROOT / 'sql/reporting/power_bi_pull.sql').read_text()
        result = self.account_sql('warehouse_bi', self.password, query)
        return [line.split('\t') for line in result.stdout.splitlines()]

    def test_three_refresh_demo_and_publication_recovery(self):
        columns = self.value("SELECT COLUMN_NAME, EXTRA FROM information_schema.COLUMNS "
                             "WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='ServiceAppointment';")
        self.assertIn('CreationTimestamp', columns)
        self.assertNotIn('on update', columns.lower())
        before = self.application_snapshot()
        initial_count = int(self.value('SELECT COUNT(*) FROM ServiceAppointment;'))
        first = self.run_refresh()
        self.assertEqual(first['extracted_rows'], initial_count)
        self.assertEqual(first['warehouse_rows'], initial_count)
        self.assertEqual(self.application_snapshot(), before, 'Refresh must only read the ODS')
        first_report = self.report_rows()
        self.assertEqual(sum(int(row[2]) for row in first_report), initial_count)
        print(f'\nWAREHOUSE DEMO initial: extracted={first["extracted_rows"]}, count={initial_count}', flush=True)

        # Exact public booking procedure used by appointmentCreationCommand in
        # web/src/lib/server/workflow-contract.ts; real authenticated advisor.
        appointment = self.book()
        self.assertGreater(appointment, first['watermark_after'])
        day, status = self.value('SELECT DATE(AppointmentDateTime), Status FROM ServiceAppointment '
                                 f'WHERE AppointmentID={appointment};').split('\t')
        initial_group = next((int(row[2]) for row in first_report if row[:2] == [day, status]), 0)
        after_booking = self.application_snapshot()
        second = self.run_refresh()
        self.assertEqual(second['extracted_rows'], 1)
        self.assertEqual(second['watermark_before'], first['watermark_after'])
        self.assertEqual(second['watermark_after'], appointment)
        self.assertEqual(second['warehouse_rows'], initial_count + 1)
        second_report = self.report_rows()
        self.assertEqual(sum(int(row[2]) for row in second_report), initial_count + 1)
        self.assertEqual(next(int(row[2]) for row in second_report if row[:2] == [day, status]), initial_group + 1)
        print(f'WAREHOUSE DEMO booked AppointmentID={appointment}: extracted=1, count={initial_count + 1}, '
              f'group=({day}, {status}) {initial_group}->{initial_group + 1}', flush=True)

        third = self.run_refresh()
        self.assertEqual(third['extracted_rows'], 0)
        self.assertEqual(third['warehouse_rows'], initial_count + 1)
        self.assertEqual([row[:3] for row in self.report_rows()], [row[:3] for row in second_report])
        self.assertEqual(self.application_snapshot(), after_booking)
        with duckdb.connect(str(self.warehouse_path)) as warehouse:
            self.assertEqual(warehouse.execute('SELECT COUNT(*), COUNT(DISTINCT AppointmentID) '
                                               'FROM ServiceAppointment').fetchone(), (initial_count + 1,) * 2)
        print(f'WAREHOUSE DEMO repeat: extracted=0, count={initial_count + 1}; Power BI SELECT passed', flush=True)

        # Updates at older IDs are deliberately invisible to incremental mode.
        self.invoke('sp_SetServiceAppointmentStatus', appointment, 'Checked In', None)
        self.run_refresh()
        self.assertEqual([row[:3] for row in self.report_rows()], [row[:3] for row in second_report])
        full = self.run_refresh('--full')
        self.assertEqual(full['extracted_rows'], initial_count + 1)
        updated_report = self.report_rows()
        self.assertEqual(next(int(row[2]) for row in updated_report if row[:2] == [day, 'Checked In']), 1)
        self.assertFalse(any(row[:2] == [day, 'Scheduled'] for row in updated_report))

        # A second newly booked ID commits in DuckDB, then publication fails after
        # DELETE. The previous reporting snapshot must survive intact, and retry
        # must publish the missing appointment despite extracting zero new IDs.
        next_appointment = int(self.actor('sa_amy', "CALL sp_CreateServiceAppointment(1, 1, 1, NULL, "
            "TIMESTAMP(CURDATE() + INTERVAL 121 DAY, '08:00:00'), 'Publication retry test', 60);"))
        self.admin_sql(f"CREATE TRIGGER `{self.reporting_database}`.reject_publication "
                       f"BEFORE INSERT ON `{self.reporting_database}`.AppointmentCounts FOR EACH ROW "
                       "SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Disposable publication failure';")
        self.run_refresh(succeeds=False)
        self.assertEqual(self.report_rows(), updated_report)
        with duckdb.connect(str(self.warehouse_path)) as warehouse:
            self.assertEqual(warehouse.execute('SELECT MAX(AppointmentID) FROM ServiceAppointment').fetchone()[0], next_appointment)
        self.sql(f'DROP TRIGGER `{self.reporting_database}`.reject_publication;')
        retry = self.run_refresh()
        self.assertEqual(retry['extracted_rows'], 0)
        self.assertEqual(sum(int(row[2]) for row in self.report_rows()), initial_count + 2)
        self.validate_current_schema()
        print('WAREHOUSE CHECKS full reconciliation, publish rollback/retry, ODS schema unchanged: passed', flush=True)


if __name__ == '__main__':
    unittest.main()
