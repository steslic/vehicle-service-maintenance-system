"""Read-only schema inspection and current expectations, independent of migrations.

Fingerprints preserve the existing normalization rules. Callers must explicitly
name any tables to exclude; inspection otherwise includes every deployed table.
"""

import json
import re

from database import checksum, literal


CONTRACT_FILE = "schema_contract.json"
CONTRACT_INPUTS = {"01_schema.sql", "06_sample_data.sql", "07_tests.sql", "08_demo_accounts.sql"}


def load_contract(sql_dir):
    """Load reviewed current expectations and check pinned inputs before any DDL.

    This file contains hashes and permission expectations, never executable SQL
    or migration ancestry. Updating it is an explicit source-review decision.
    """
    contract = json.loads((sql_dir / CONTRACT_FILE).read_text())
    fields = {"objects", "input_sha256", "application_entitlements", "native_roles"}
    if not isinstance(contract, dict) or set(contract) != fields:
        raise ValueError("Invalid current schema contract fields")
    objects = contract['objects']
    if not isinstance(objects, dict) or not objects or any(
            not re.fullmatch(r"(?:TABLE|VIEW|PROCEDURE|FUNCTION|TRIGGER):[a-z][a-z0-9_]*", name)
            or not isinstance(digest, str) or not re.fullmatch(r"[0-9a-f]{64}", digest)
            for name, digest in objects.items()):
        raise ValueError("Invalid current schema object fingerprints")
    inputs = contract['input_sha256']
    if not isinstance(inputs, dict) or set(inputs) != CONTRACT_INPUTS or any(
            not isinstance(digest, str) or not re.fullmatch(r"[0-9a-f]{64}", digest)
            for digest in inputs.values()):
        raise ValueError("Invalid current schema input fingerprints")
    entitlements = contract['application_entitlements']
    if not isinstance(entitlements, list) or not all(
            isinstance(pair, list) and len(pair) == 2
            and pair[0] in ('Manager', 'Service Advisor', 'Technician')
            and isinstance(pair[1], str) and 'PROCEDURE:' + pair[1].lower() in objects
            for pair in entitlements):
        raise ValueError("Invalid current application entitlements")
    if entitlements != sorted(entitlements) or len({tuple(pair) for pair in entitlements}) != len(entitlements):
        raise ValueError("Current application entitlements must be unique and sorted")
    roles = contract['native_roles']
    if not isinstance(roles, dict) or set(roles) != {'role_manager', 'role_service_advisor', 'role_technician'}:
        raise ValueError("Invalid current native role inventory")
    for role, grants in roles.items():
        if not isinstance(grants, dict) or set(grants) != {'tables', 'procedures'}:
            raise ValueError("Invalid current native role grants: " + role)
        tables, procedures = grants['tables'], grants['procedures']
        if not isinstance(tables, dict) or any(
                privilege != 'Select' or not any(kind + ':' + name in objects for kind in ('TABLE', 'VIEW'))
                for name, privilege in tables.items()):
            raise ValueError("Invalid current native read grants: " + role)
        if not isinstance(procedures, list) or not all(
                isinstance(name, str) and 'PROCEDURE:' + name in objects for name in procedures):
            raise ValueError("Invalid current native procedure grants: " + role)
        if procedures != sorted(set(procedures)):
            raise ValueError("Current native procedure grants must be unique and sorted: " + role)
    for name, digest in inputs.items():
        if checksum((sql_dir / name).read_bytes()) != digest:
            raise ValueError("Current schema input checksum mismatch: " + name)
    return contract


def normalize_sql(sql, database):
    # Normalize identifiers/formatting, preserving quoted business values and messages.
    parts = re.split(r"('(?:''|\\.|[^'\\])*')", sql)
    for index in range(0, len(parts), 2):
        text = re.sub(r"\bAUTO_INCREMENT=\d+\b", "", parts[index], flags=re.IGNORECASE)
        text = text.replace("`", "").lower()
        text = re.sub(r"\b" + re.escape(database) + r"\b", "vehicle_service_maintenance", text)
        text = re.sub(r"\b(tinyint|smallint|mediumint|int|bigint)\(\d+\)", r"\1", text)
        parts[index] = re.sub(r"\s+", " ", text)
    return "".join(parts).strip()


def schema_fingerprints(session, database, get_admin=None, log=None, *, excluded_tables=()):
    """Definitions only: row contents, AUTO_INCREMENT counters, and definers are excluded."""
    excluded_tables = {name.lower() for name in excluded_tables}
    objects = {}
    schema = literal(database)
    tables = session.run(f"SELECT TABLE_NAME FROM information_schema.TABLES "
                         f"WHERE TABLE_SCHEMA = {schema} AND TABLE_TYPE = 'BASE TABLE' ORDER BY TABLE_NAME;")
    for table in tables.splitlines():
        if table.lower() in excluded_tables:
            continue
        ddl = session.run(f"SHOW CREATE TABLE `{table.replace('`', '``')}`;").split("\t", 1)[1]
        objects["TABLE:" + table.lower()] = checksum(normalize_sql(ddl, database).encode())

    queries = {
        "VIEW": f"""SELECT JSON_ARRAY(TABLE_NAME, VIEW_DEFINITION, CHECK_OPTION, SECURITY_TYPE, IS_UPDATABLE)
                   FROM information_schema.VIEWS WHERE TABLE_SCHEMA = {schema};""",
        "PROCEDURE": f"""SELECT JSON_ARRAY(ROUTINE_NAME, ROUTINE_TYPE, ROUTINE_DEFINITION,
                    IS_DETERMINISTIC, SQL_DATA_ACCESS, SECURITY_TYPE, SQL_MODE,
                    (SELECT GROUP_CONCAT(CONCAT_WS(':', ORDINAL_POSITION, COALESCE(PARAMETER_MODE, ''),
                        COALESCE(PARAMETER_NAME, ''), DTD_IDENTIFIER) ORDER BY ORDINAL_POSITION SEPARATOR '|')
                     FROM information_schema.PARAMETERS p
                     WHERE p.SPECIFIC_SCHEMA = r.ROUTINE_SCHEMA AND p.SPECIFIC_NAME = r.ROUTINE_NAME))
                   FROM information_schema.ROUTINES r WHERE ROUTINE_SCHEMA = {schema};""",
        "TRIGGER": f"""SELECT JSON_ARRAY(TRIGGER_NAME, EVENT_MANIPULATION, EVENT_OBJECT_TABLE,
                       ACTION_ORDER, ACTION_STATEMENT, ACTION_TIMING, SQL_MODE)
                   FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = {schema};""",
    }
    for kind, query in queries.items():
        rows = [json.loads(line) for line in session.run(query).splitlines()]
        if kind == "PROCEDURE" and any(row[2] is None for row in rows) and get_admin is not None:
            if log:
                log.write(f"ADMIN metadata inspection: routine bodies in {database} have another definer")
            # This query remains restricted to the target schema. SHOW_ROUTINE,
            # when explicitly approved, belongs only to the administrative account.
            rows = [json.loads(line) for line in get_admin().run(query).splitlines()]
        for row in rows:
            definition = row[2] if kind == "PROCEDURE" else row[1]
            if definition is None:
                raise ValueError(f"Cannot inspect definition of {kind} {row[0]}")
            actual_kind = row[1] if kind == "PROCEDURE" else kind
            objects[actual_kind + ":" + row[0].lower()] = checksum(
                normalize_sql(json.dumps(row[1:], ensure_ascii=False), database).encode())
    return dict(sorted(objects.items()))


def verify_objects(actual, expected, context):
    differences = sorted(key for key in actual.keys() | expected.keys() if actual.get(key) != expected.get(key))
    if differences:
        raise ValueError(f"{context} schema mismatch: " + ", ".join(differences))


def validate_schema(session, database, contract, *, excluded_tables=()):
    """Compare deployed definitions without writing rows or registering versions."""
    objects = schema_fingerprints(session, database, excluded_tables=excluded_tables)
    verify_objects(objects, contract['objects'], "Current")
    # Object normalization excludes account names; check ownership separately
    # without administrative fallback or broader routine-inspection privileges.
    owner = session.run('SELECT CURRENT_USER();')
    for kind, schema in (('ROUTINES', 'ROUTINE_SCHEMA'), ('VIEWS', 'TABLE_SCHEMA'),
                         ('TRIGGERS', 'TRIGGER_SCHEMA')):
        definers = session.run(f'SELECT DISTINCT DEFINER FROM information_schema.{kind} '
                              f'WHERE {schema} = {literal(database)};').splitlines()
        if definers != [owner]:
            raise ValueError(f'Current schema definer mismatch: {kind}; expected {owner}')


def validate_initial_policy(session, contract, context="Current schema"):
    """Check initial entitlements only; live policy remains administrator-managed."""
    rows = session.run('SELECT JSON_ARRAY(RoleType, ProcedureName) FROM RoleProcedurePermission ORDER BY RoleType, ProcedureName;')
    if [json.loads(row) for row in rows.splitlines()] != contract['application_entitlements']:
        raise ValueError(context + ' application entitlement mismatch')
