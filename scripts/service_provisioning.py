"""Least-privilege service plans. No schema installation or credential rotation."""

from contextlib import contextmanager
import json
import os
from pathlib import Path
import re
import stat
from collections import Counter

from database import Session, literal
from schema_validation import validate_schema

SERVICE = 'shop_service'
ROLE = 'shop_service_calls'
ROLE_ACCOUNT = f"'{ROLE}'@'%'"
IDENTIFIER = re.compile(r'[A-Za-z][A-Za-z0-9_]{0,63}')


class ProvisioningError(ValueError):
    """Only fixed, secret-free messages may cross the CLI error boundary."""


MYSQL_ERROR_HINTS = {
    1044: 'The connected account cannot access the selected database. Verify --database and its existing scoped grants; connection preflight does not prove schema access.',
    1045: 'MySQL rejected this account login. Check the selected account, private password, and exact client host.',
    1049: 'The selected database does not exist on this server. Select an existing matching schema; provisioning never creates a database.',
    1064: 'MySQL rejected statement syntax. Check the supported client/server versions; raw SQL remains withheld.',
    1142: 'The connected account lacks a required object privilege. Check the existing owner/admin authority; no grants are added automatically.',
    1143: 'The connected account lacks a required column privilege. Check the approved column grants.',
    1205: 'MySQL timed out waiting for a lock. Inspect active work and retry the read-only plan.',
    1213: 'MySQL detected a deadlock. Review a fresh read-only plan before retrying.',
    1227: 'The connected account lacks required administrative authority. Use the existing authorized setup account.',
    1356: 'A view is invalid or its definer lacks required privileges. Review schema definitions and ownership.',
    1370: 'MySQL denied routine access. Check the existing approved routine authority.',
    1449: 'A database object references a missing definer. Review ownership without changing authentication policy.',
    1792: 'MySQL refused a write in a read-only transaction. Validation must remain read-only.',
    2002: 'Cannot connect through the selected MySQL socket. Verify the socket and running server.',
    2003: 'Cannot connect to the selected MySQL TCP server. Verify the host, port, and server.',
    2006: 'The MySQL connection closed. Check server availability and retry the read-only plan.',
    2013: 'The MySQL connection was lost. Check server availability and retry the read-only plan.',
    2026: 'MySQL TLS verification failed. Check the configured CA and server hostname; verification remains required.',
}


def safe_mysql_failure(error):
    # Session embeds raw driver output and possibly SQL in its RuntimeError.
    # Extract only the bounded numeric code/state, never the server message.
    match = re.search(r'(?:^|\n)(?:MySQL stopped: )?ERROR ([0-9]{4,5}) \(([A-Z0-9]{5})\)(?: at line [0-9]+)?:', str(error))
    if match:
        code, state = int(match[1]), match[2]
        hint = MYSQL_ERROR_HINTS.get(code, 'Review the account authority and selected schema; raw SQL and driver details remain withheld.')
        return ProvisioningError(f'MySQL error {code} (SQLSTATE {state}): {hint}')
    return ProvisioningError('MySQL operation failed; raw SQL and driver output withheld. Review the last completed provisioning stage.')


def identifier(value):
    if not isinstance(value, str) or not IDENTIFIER.fullmatch(value):
        raise ProvisioningError('Invalid SQL identifier; values withheld')
    return '`' + value + '`'


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ProvisioningError('Duplicate JSON keys are not allowed')
        result[key] = value
    return result


def read_json(path):
    try:
        if Path(path).stat().st_size > 1048576:
            raise ProvisioningError('Provisioning JSON exceeds 1 MiB')
        return json.loads(Path(path).read_text(), object_pairs_hook=unique_object)
    except (OSError, UnicodeError, json.JSONDecodeError):
        raise ProvisioningError('Cannot read valid provisioning JSON; details withheld') from None


def load_policy(path, profiles, contract):
    document = read_json(path)
    if not isinstance(document, dict) or set(document) != {'version', 'common', 'profiles', 'publicProcedures'} or document['version'] != 1:
        raise ProvisioningError('Invalid service access policy')
    if not isinstance(document['profiles'], dict) or not profiles or set(profiles) - document['profiles'].keys():
        raise ProvisioningError('Select supported read profiles explicitly')
    procedures = document['publicProcedures']
    if not isinstance(procedures, list) or not all(isinstance(name, str) for name in procedures) or len(procedures) != len(set(procedures)):
        raise ProvisioningError('Invalid public procedure inventory')
    public = {name for _, name in contract['application_entitlements']}
    if any(name not in public for name in procedures):
        raise ProvisioningError('Service procedures must be existing entitled public entry points')
    tables = {}
    for mapping in [document['common']] + [document['profiles'][profile] for profile in sorted(set(profiles))]:
        if not isinstance(mapping, dict):
            raise ProvisioningError('Invalid read-column inventory')
        for table, columns in mapping.items():
            identifier(table)
            if not any(kind + ':' + table.lower() in contract['objects'] for kind in ('TABLE', 'VIEW')) or not isinstance(columns, list) or not columns:
                raise ProvisioningError('Read inventory must reference existing application tables/views and explicit columns')
            for column in columns:
                identifier(column)
            if len(columns) != len(set(columns)):
                raise ProvisioningError('Duplicate read columns')
            tables.setdefault(table, set()).update(columns)
    return tables, set(procedures)


def load_delegations(path, allowed):
    entries = [] if path is None else read_json(path)
    if not isinstance(entries, list) or len(entries) > 1000:
        raise ProvisioningError('Delegations must be a list of at most 1000 approved user/procedure pairs')
    result = set()
    for entry in entries:
        if not isinstance(entry, dict) or set(entry) != {'userId', 'procedure'}:
            raise ProvisioningError('Each delegation requires exactly userId and procedure')
        user, procedure = entry['userId'], entry['procedure']
        if type(user) is not int or not 1 <= user <= 2147483647 or not isinstance(procedure, str) or procedure not in allowed:
            raise ProvisioningError('Invalid user ID or unapproved public procedure')
        if (user, procedure) in result:
            raise ProvisioningError('Duplicate delegation')
        result.add((user, procedure))
    return result


def private_password_file(path):
    """Reject symlinks and group/world-readable secret files; never report data."""
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
        with os.fdopen(fd) as stream:
            info = os.fstat(stream.fileno())
            if not stat.S_ISREG(info.st_mode) or stat.S_IMODE(info.st_mode) not in (0o400, 0o600) or info.st_uid != os.getuid():
                raise ProvisioningError('Service password file must be owned by this user, regular, and private (0600 or 0400)')
            value = stream.read(4097).removesuffix('\n')
            if not value.strip() or len(value) > 4096 or '\x00' in value:
                raise ProvisioningError('Service password must be nonempty and at most 4096 characters')
            return value
    except (OSError, UnicodeError):
        raise ProvisioningError('Cannot read a private service password file; details withheld') from None


class SafeSession:
    """Retain existing Session mechanics, suppressing raw driver errors and SQL."""
    def __init__(self, session):
        self.session = session

    def run(self, sql, echo=False):
        if echo:
            raise ProvisioningError('Provisioning SQL output must not be echoed')
        try:
            return self.session.run(sql, echo=False)
        except (OSError, RuntimeError) as error:
            raise safe_mysql_failure(error) from None


@contextmanager
def connect(command, password, log):
    # Never inherit another account's password or app/provider secrets in mysql.
    env = {key: value for key, value in os.environ.items()
           if not key.startswith(('MYSQL_', 'VSM_', 'OIDC_', 'WORKFLOW_AUTH_'))}
    env['MYSQL_PWD'] = password
    env['MYSQL_HISTFILE'] = os.devnull
    try:
        with Session(command, env, log) as raw:
            yield SafeSession(raw)
    except OSError:
        raise ProvisioningError('Cannot start the MySQL client; details withheld') from None


def rows(session, sql):
    return [json.loads(line) for line in session.run(sql).splitlines()]


def validate_service_schema(owner, database, contract, log):
    """Explain legacy/partially visible schemas before full unchanged validation."""
    expected = Counter(key.split(':', 1)[0] for key in contract['objects'])
    inventory = (
        ('TABLE', 'TABLES', 'TABLE_SCHEMA', "TABLE_TYPE='BASE TABLE'"),
        ('VIEW', 'VIEWS', 'TABLE_SCHEMA', '1=1'),
        ('PROCEDURE', 'ROUTINES', 'ROUTINE_SCHEMA', "ROUTINE_TYPE='PROCEDURE'"),
        ('FUNCTION', 'ROUTINES', 'ROUTINE_SCHEMA', "ROUTINE_TYPE='FUNCTION'"),
        ('TRIGGER', 'TRIGGERS', 'TRIGGER_SCHEMA', '1=1'),
    )
    query = ' UNION ALL '.join(
        f'SELECT JSON_ARRAY({literal(kind)},COUNT(*)) FROM information_schema.{table} '
        f'WHERE {schema_column}={literal(database)} AND {predicate}'
        for kind, table, schema_column, predicate in inventory) + ';'
    actual = dict(rows(owner, query))
    summary = ', '.join(f'{kind}={actual[kind]}/{expected[kind]}' for kind, *_ in inventory)
    log.write('SCHEMA INVENTORY (visible/required): ' + summary)
    if actual != dict(expected):
        raise ProvisioningError('Selected schema inventory does not match the current application contract: ' + summary +
            '. Check schema selection and owner visibility. A legacy schema requires a separately reviewed upgrade; provisioning will not rebuild it or bypass validation.')
    try:
        validate_schema(owner, database, contract)
    except ProvisioningError:
        raise
    except ValueError as error:
        if str(error).startswith('Current schema definer mismatch:'):
            raise ProvisioningError('Object definers do not match the connected schema owner. Select the actual non-root owner; provisioning will not change object ownership.') from None
        raise ProvisioningError('Selected schema definitions do not match the current application contract or cannot be fully inspected by this owner. Review schema drift/visibility and any required upgrade; no validation is bypassed.') from None


def desired_permissions(database, tables, procedures):
    result = {('select', database.lower(), table.lower(), column.lower())
              for table, columns in tables.items() for column in columns}
    result.update(('execute', database.lower(), name.lower(), '') for name in procedures)
    return result


def parse_grants(text, database):
    """Fail closed on broad, unknown, inherited or grantable authority."""
    permissions, roles = set(), set()
    for line in text.splitlines():
        if 'WITH GRANT OPTION' in line or 'WITH ADMIN OPTION' in line:
            raise ProvisioningError('Unexpected grant/admin option on service identity')
        if re.fullmatch(r'GRANT USAGE ON \*\.\* TO .+', line):
            continue
        match = re.fullmatch(r'GRANT (.+) ON (PROCEDURE )?`([^`]+)`\.`([^`]+)` TO .+', line)
        if match:
            privilege, routine, schema, name = match.groups()
            if schema.lower() != database.lower():
                raise ProvisioningError('Service has grants outside the selected database')
            if routine and privilege == 'EXECUTE':
                permissions.add(('execute', schema.lower(), name.lower(), ''))
                continue
            columns = re.fullmatch(r'SELECT \(([^)]+)\)', privilege)
            if not routine and columns:
                for column in columns[1].split(','):
                    column = column.strip().strip('`')
                    identifier(column)
                    permissions.add(('select', schema.lower(), name.lower(), column.lower()))
                continue
            raise ProvisioningError('Service has broad or unauthorized table/procedure privileges')
        membership = re.fullmatch(r'GRANT `([^`]+)`@`([^`]+)` TO .+', line)
        if membership:
            roles.add(tuple(membership.groups()))
            continue
        raise ProvisioningError('Unrecognized or unauthorized service grant; manual review required')
    return permissions, roles


def validate_columns(owner, database, tables):
    available = rows(owner, 'SELECT JSON_ARRAY(TABLE_NAME,COLUMN_NAME) FROM information_schema.COLUMNS '
                     f'WHERE TABLE_SCHEMA={literal(database)};')
    names = {(table.lower(), column.lower()) for table, column in available}
    if any((table.lower(), column.lower()) not in names for table, columns in tables.items() for column in columns):
        raise ProvisioningError('A selected read column does not exist in the validated schema')


def validate_delegations(admin, delegations):
    for user, procedure in sorted(delegations):
        count = admin.run(f"""SELECT COUNT(*) FROM UserAccount u
            JOIN UserRolePolicy p ON p.RoleType=u.RoleType
            LEFT JOIN Technician t ON t.TechnicianID=u.TechnicianID
            JOIN RoleProcedurePermission r ON r.RoleType=u.RoleType AND r.ProcedureName={literal(procedure)}
            WHERE u.UserID={user}
              AND ({literal(procedure)} <> 'sp_ListAuditTrailForActor' OR u.RoleType='Manager')
              AND ((p.RequiresTechnician=0 AND u.TechnicianID IS NULL)
              OR (p.RequiresTechnician=1 AND t.ActiveStatus=1));""")
        if count != '1':
            raise ProvisioningError('Approved delegation is not permitted by the current database role/profile policy')


def inspect_state(admin, service, database, session_account, host, tables, delegations):
    native = rows(admin, f"SELECT JSON_ARRAY(User,Host) FROM mysql.user WHERE User IN ('{SERVICE}','{ROLE}');")
    account_exists = (SERVICE, host) in {tuple(item) for item in native}
    role_exists = (ROLE, '%') in {tuple(item) for item in native}
    if any(user == SERVICE and account_host != host or user == ROLE and account_host != '%' for user, account_host in native):
        raise ProvisioningError('Unexpected service/role host collision; explicit review required')
    if not account_exists and role_exists:
        raise ProvisioningError('Existing unassigned service role cannot be safely inspected; explicit review required')
    principals = rows(admin, 'SELECT JSON_ARRAY(PrincipalType,UserID) FROM DatabasePrincipal '
                      f'WHERE SessionAccount={literal(session_account)};')
    if principals and principals != [['Service', None]]:
        raise ProvisioningError('Conflicting DatabasePrincipal; it must be Service with NULL UserID')
    existing_delegations = {tuple(pair) for pair in rows(admin, 'SELECT JSON_ARRAY(UserID,ProcedureName) FROM PrincipalDelegation '
                            f'WHERE SessionAccount={literal(session_account)};')}
    if existing_delegations - delegations:
        raise ProvisioningError('Existing delegations exceed the approved manifest; no automatic revocation')
    validate_delegations(admin, delegations)
    procedures = {procedure for _, procedure in delegations}
    desired = desired_permissions(database, tables, procedures)
    actual, assigned = set(), set()
    default_role = False
    if account_exists:
        if service is None:
            raise ProvisioningError('Existing account requires its current service password for safe inspection; no password reset is performed')
        # CURRENT_ROLE is a binary string on newer MySQL; normalize before JSON
        # serialization so it cannot become a base64:type15 value.
        identity = rows(service, 'SELECT JSON_ARRAY(USER(),CURRENT_USER(),CAST(CURRENT_ROLE() AS CHAR));')[0]
        if identity[:2] != [session_account, session_account]:
            raise ProvisioningError('Service login/host does not match the approved native account')
        actual, assigned = parse_grants(service.run('SHOW GRANTS;'), database)
        if assigned - {(ROLE, '%')}:
            raise ProvisioningError('Service has unexpected role memberships')
        if role_exists and not assigned:
            raise ProvisioningError('Existing unassigned service role cannot be safely inspected; explicit review required')
        if assigned:
            expanded, expanded_roles = parse_grants(service.run(f'SHOW GRANTS FOR CURRENT_USER USING {ROLE_ACCOUNT};'), database)
            if expanded_roles - {(ROLE, '%')}:
                raise ProvisioningError('Service inherits unexpected roles')
            actual |= expanded
        if identity[2] not in ('NONE', f'`{ROLE}`@`%`'):
            raise ProvisioningError('Unexpected default service roles')
        default_role = identity[2] != 'NONE'
        if actual - desired:
            raise ProvisioningError('Existing grants exceed the selected access policy; no automatic revocation')
    missing = desired - actual
    actions = []
    if not account_exists: actions.append({'action': 'create_account', 'account': session_account})
    if not role_exists: actions.append({'action': 'create_role', 'role': ROLE})
    if not assigned: actions.append({'action': 'assign_role', 'role': ROLE})
    if not default_role: actions.append({'action': 'set_default_role', 'role': ROLE})
    for table, columns in sorted(tables.items()):
        absent = sorted(column for column in columns if ('select', database.lower(), table.lower(), column.lower()) in missing)
        if absent: actions.append({'action': 'grant_select', 'table': table, 'columns': absent})
    for procedure in sorted(procedures):
        if ('execute', database.lower(), procedure.lower(), '') in missing:
            actions.append({'action': 'grant_execute', 'procedure': procedure})
    if not principals: actions.append({'action': 'register_service', 'account': session_account})
    for user, procedure in sorted(delegations - existing_delegations):
        actions.append({'action': 'delegate', 'userId': user, 'procedure': procedure})
    return actions, account_exists


def apply_plan(admin, database, host, session_account, actions, password, delegations, log):
    account = f"'{SERVICE}'@{literal(host)}"
    # Preflight is complete; account/grant statements have implicit commits.
    for action in actions:
        kind = action['action']
        if kind == 'create_account':
            admin.run(f'CREATE USER {account} IDENTIFIED BY {literal(password)};')
        elif kind == 'create_role': admin.run(f'CREATE ROLE {ROLE_ACCOUNT};')
        elif kind == 'assign_role': admin.run(f'GRANT {ROLE_ACCOUNT} TO {account};')
        elif kind == 'set_default_role': admin.run(f'SET DEFAULT ROLE {ROLE_ACCOUNT} TO {account};')
        elif kind == 'grant_select':
            columns = ','.join(identifier(column) for column in action['columns'])
            admin.run(f"GRANT SELECT ({columns}) ON {identifier(database)}.{identifier(action['table'])} TO {ROLE_ACCOUNT};")
        elif kind == 'grant_execute':
            admin.run(f"GRANT EXECUTE ON PROCEDURE {identifier(database)}.{identifier(action['procedure'])} TO {ROLE_ACCOUNT};")
        else: continue
        log.write('Completed native stage: ' + kind)
    metadata = [action for action in actions if action['action'] in ('register_service', 'delegate')]
    if metadata:
        admin.run('START TRANSACTION;')
        try:
            validate_delegations(admin, delegations)
            for action in metadata:
                if action['action'] == 'register_service':
                    admin.run('INSERT INTO DatabasePrincipal (SessionAccount,PrincipalType,UserID) '
                              f"VALUES ({literal(session_account)},'Service',NULL);")
                else:
                    admin.run('INSERT INTO PrincipalDelegation (SessionAccount,UserID,ProcedureName) '
                              f"VALUES ({literal(session_account)},{action['userId']},{literal(action['procedure'])});")
            admin.run('COMMIT;')
        except Exception:
            try: admin.run('ROLLBACK;')
            except ProvisioningError: pass
            raise
        log.write('Completed metadata transaction: service registration / approved delegations')
