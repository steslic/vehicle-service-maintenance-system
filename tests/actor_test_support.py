"""Registered-account helpers for current procedure-only database tests."""

from contextlib import contextmanager
import os
import re
import subprocess

import mysql_test_support as support
from database import Session
from error_contract import ERRORS as BASE_ERRORS
from operation_contract import CURRENT_ERRORS
from schema_validation import load_contract, validate_schema


ERRORS = {**BASE_ERRORS, **CURRENT_ERRORS}


class RegisteredActorMixin:
    def setUp(self):
        super().setUp()
        self.addCleanup(self.remove_demo_accounts)
        result = self.build('--with-demo-accounts')
        self.assert_success(result)
        self.assertIn('PASS\t45', result.stdout)
        self.assertIn('CONSOLIDATED REVISION 007: VERIFIED', result.stdout)

    def remove_demo_accounts(self):
        self.admin_sql("DROP USER IF EXISTS 'sa_amy'@'localhost', 'tech_ben'@'localhost', 'mgr_mike'@'localhost', "
                 "'svc_test'@'localhost', 'unknown_test'@'localhost'; "
                 "DROP ROLE IF EXISTS 'role_service_advisor', 'role_technician', 'role_manager', 'role_test_service';")

    def actor(self, user, sql, error=None):
        password = {"sa_amy": "Advisor#2026", "tech_ben": "Tech#2026", "mgr_mike": "Manager#2026",
                    "svc_test": "Service#2026", "unknown_test": "Unknown#2026"}[user]
        env = os.environ.copy()
        env["MYSQL_PWD"] = password
        result = subprocess.run([self.mysql, "--no-defaults", "--protocol=SOCKET", f"--socket={self.socket}",
                                 f"--user={user}", f"--database={self.database}", "--batch", "--raw",
                                 "--skip-column-names", "--skip-force"], env=env, input=sql, text=True,
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=30)
        if error:
            self.assertNotEqual(result.returncode, 0, result.stdout)
            expected = f'ERROR {ERRORS[error][0]} (' if error in ERRORS else error
            self.assertIn(expected, result.stderr)
        else:
            self.assertEqual(result.returncode, 0, result.stderr)
        return result.stdout.strip()

    def service(self):
        self.admin_sql(f"""
            CREATE USER 'svc_test'@'localhost' IDENTIFIED BY 'Service#2026';
            CREATE ROLE 'role_test_service';
            GRANT EXECUTE ON PROCEDURE `{self.database}`.sp_CreateServiceAppointment TO 'role_test_service';
            GRANT EXECUTE ON PROCEDURE `{self.database}`.sp_CompleteRepair TO 'role_test_service';
            GRANT EXECUTE ON PROCEDURE `{self.database}`.sp_ListIndicatorValues TO 'role_test_service';
            GRANT 'role_test_service' TO 'svc_test'@'localhost';
            SET DEFAULT ROLE 'role_test_service' TO 'svc_test'@'localhost';
        """)
        self.sql(f"""
            INSERT INTO `{self.database}`.DatabasePrincipal (SessionAccount, PrincipalType, UserID)
            VALUES ('svc_test@localhost', 'Service', NULL);
            INSERT INTO `{self.database}`.PrincipalDelegation (SessionAccount, UserID, ProcedureName) VALUES
              ('svc_test@localhost', 2, 'sp_CreateServiceAppointment'),
              ('svc_test@localhost', 3, 'sp_CompleteRepair');
        """)

    def book(self, user="sa_amy", person="NULL", vehicle=5):
        return int(self.actor(user, f"CALL sp_CreateServiceAppointment(1, {vehicle}, 1, {person}, "
                                   "TIMESTAMP(CURDATE() + INTERVAL 120 DAY, '08:00:00'), 'Reference test', 60);"))

    def value(self, sql):
        return self.scalar(f'USE `{self.database}`; ' + sql)

    def invoke(self, name, *args, user='sa_amy', person=None, error=None):
        def literal(value):
            if value is None:
                return 'NULL'
            if isinstance(value, (int, float)):
                return str(value)
            return support.accounts.literal(value)
        statement = 'CALL ' + name + '(' + ', '.join(literal(value) for value in (*args, person)) + ');'
        return self.actor(user, statement, error)

    def open_repair(self, appointment, repair_type='Oil Change'):
        self.invoke('sp_SetServiceAppointmentStatus', appointment, 'Checked In', None)
        self.invoke('sp_SetServiceAppointmentStatus', appointment, 'In Progress', None)
        return int(self.invoke('sp_CreateRepair', appointment, self.value('SELECT UTC_TIMESTAMP();'),
                               repair_type, 'Valid repair', 0.5))

    @contextmanager
    def temporary_grants(self, user, table, *privileges):
        """Reach a trigger invariant after an accidental grant, then restore rights.

        Normal workflows use procedures. Only fault/defense tests request these
        grants, on the private server, through the separate administrator.
        """
        assert re.fullmatch(r'[a-z_]+', user) and re.fullmatch(r'[A-Za-z]+', table)
        requested = set(privileges)
        assert requested and requested <= {'SELECT', 'INSERT', 'UPDATE', 'DELETE'}
        # Demo users inherit reads through roles and have no direct table
        # grants. Inspect only the metadata columns the admin may already read.
        existing = self.admin_scalar("SELECT User, Host FROM mysql.tables_priv "
            f"WHERE Db='{self.database}' AND User='{user}' AND Host='localhost' "
            f"AND LOWER(Table_name)='{table.lower()}';")
        self.assertFalse(existing, 'Fault grants require a previously ungranted user/table pair')
        scope = f'ON `{self.database}`.`{table}`'
        principal = f"'{user}'@'localhost'"
        names = ', '.join(sorted(requested))
        self.admin_sql(f'GRANT {names} {scope} TO {principal};')
        try:
            yield
        finally:
            self.admin_sql(f'REVOKE {names} {scope} FROM {principal};')

    def application_snapshot(self, exclude=()):
        """All columns/rows, including diagnostics and binary history identifiers."""
        excluded = {name.lower() for name in exclude}
        tables = self.value("SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() "
            "AND TABLE_TYPE='BASE TABLE' AND TABLE_NAME NOT IN "
            "('schema_migrations','schema_object_versions','schema_revisions') ORDER BY TABLE_NAME;")
        result = {}
        for table in tables.splitlines():
            if table.lower() in excluded:
                continue
            columns = self.value("SELECT COLUMN_NAME, DATA_TYPE FROM information_schema.COLUMNS "
                f"WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='{table}' ORDER BY ORDINAL_POSITION;")
            projection = ', '.join(f'HEX(`{name}`)' if kind in
                ('binary', 'varbinary', 'bit', 'tinyblob', 'blob', 'mediumblob', 'longblob') else f'`{name}`'
                for name, kind in (row.split('\t') for row in columns.splitlines()))
            result[table] = sorted(self.value(f'SELECT JSON_ARRAY({projection}) FROM `{table}`;').splitlines())
        return result

    def assert_only_rejection_added(self, before):
        """Rollback preserves every existing row; only one rejection may append."""
        after = self.application_snapshot()
        self.assertEqual(set(after), set(before))
        for table in before:
            with self.subTest(table=table):
                if table.lower() == 'auditlog':
                    self.assertEqual(len(after[table]), len(before[table]) + 1)
                    self.assertTrue(set(before[table]) <= set(after[table]))
                else:
                    self.assertEqual(after[table], before[table])
        self.assertEqual(self.value('SELECT Action FROM AuditLog ORDER BY AuditLogID DESC LIMIT 1;'), 'Rejected')

    def schema_session(self):
        class QuietLog:
            def write(self, message):
                pass
        command = [self.mysql, '--no-defaults', '--protocol=SOCKET', f'--socket={self.socket}',
                   '--user=vsm_developer', '--batch', '--raw', '--skip-column-names',
                   '--skip-force', '--skip-reconnect', '--unbuffered']
        session = Session(command, self.build_env(), QuietLog())
        self.addCleanup(session.close)
        session.run(f'USE `{self.database}`;')
        return session

    def validate_current_schema(self):
        # The existing installer still creates bookkeeping until the cutover.
        validate_schema(self.schema_session(), self.database, load_contract(self.fixture / 'sql'),
                        excluded_tables={'schema_migrations', 'schema_object_versions', 'schema_revisions'})
