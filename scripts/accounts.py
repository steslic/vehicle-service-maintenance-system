#!/usr/bin/env python3
"""Explicit account provisioning, separate from the canonical database build."""

import argparse
import getpass
import os
import re
import subprocess

from database import BUILD_SQL_MODE, literal


SCHEMA_PRIVILEGES = ("SELECT, INSERT, UPDATE, DELETE, CREATE, DROP, REFERENCES, INDEX, ALTER, "
                     "CREATE TEMPORARY TABLES, EXECUTE, CREATE VIEW, SHOW VIEW, "
                     "CREATE ROUTINE, ALTER ROUTINE, TRIGGER")
METADATA_COLUMNS = {
    "tables_priv": "User, Host, Db, Table_name",
    "procs_priv": "User, Host, Db, Routine_name, Proc_priv",
}
DEVELOPER = "'vsm_developer'@'localhost'"
ADMIN = "'vsm_admin'@'localhost'"


def database_scope(database, partial_revokes=False):
    if not re.fullmatch(r"[a-z][a-z0-9_]{0,63}", database):
        raise ValueError("Invalid database name")
    # Database-level GRANT names are patterns even inside backticks.
    return database if partial_revokes else database.replace("_", r"\_")


def bootstrap_admin(password, databases=(), *, test_namespace=False, lock_root=False):
    """SQL for one initial root connection; it creates no developer or business data."""
    scopes = [database_scope(name) for name in databases]
    if test_namespace:
        scopes.append(r"vsm\_%")
    if not scopes:
        raise ValueError("Explicit database scopes are required")
    statements = [f"CREATE USER {ADMIN} IDENTIFIED BY {literal(password)};",
                  f"GRANT CREATE USER, ROLE_ADMIN ON *.* TO {ADMIN};"]
    if test_namespace:
        # Only negative environment-preflight tests change server variables.
        statements.append(f"GRANT SYSTEM_VARIABLES_ADMIN ON *.* TO {ADMIN};")
    for scope in scopes:
        statements.append(f"GRANT {SCHEMA_PRIVILEGES} ON `{scope}`.* TO {ADMIN} WITH GRANT OPTION;")
    for table, columns in METADATA_COLUMNS.items():
        statements.append(f"GRANT SELECT ({columns}) ON mysql.{table} TO {ADMIN} WITH GRANT OPTION;")
    statements.append(f"GRANT SELECT (User, Host) ON mysql.user TO {ADMIN};")
    if lock_root:
        statements.append("ALTER USER 'root'@'localhost' ACCOUNT LOCK;")
    return "\n".join(statements)


def create_developer(password):
    statements = [f"CREATE USER {DEVELOPER} IDENTIFIED BY {literal(password)};"]
    for table, columns in METADATA_COLUMNS.items():
        statements.append(f"GRANT SELECT ({columns}) ON mysql.{table} TO {DEVELOPER};")
    return "\n".join(statements)


def grant_developer_schema(database, partial_revokes=False):
    scope = database_scope(database, partial_revokes)
    return f"GRANT {SCHEMA_PRIVILEGES} ON `{scope}`.* TO {DEVELOPER};"


def grant_admin_schema(database, partial_revokes=False):
    scope = database_scope(database, partial_revokes)
    return f"GRANT {SCHEMA_PRIVILEGES} ON `{scope}`.* TO {ADMIN} WITH GRANT OPTION;"


def verify_build_privileges(session, database, required, *, context, grantable=False, direct_only=False):
    """Read effective schema/global grants before any destructive build step.

    Table/routine-specific grants cannot authorize their replacements after a
    reset. Definer builds require direct owner rights; caller roles alone do not
    prove that installed views/functions can execute. Other checks expand active
    roles. Match database patterns using MySQL LIKE (literal names with partial
    revokes enabled).
    """
    if direct_only:
        # CURRENT_USER expands active roles on the pinned server. An explicit
        # account shows owner rights, which definer execution actually needs.
        user, host = session.run('SELECT CURRENT_USER();').rsplit('@', 1)
        grants = session.run(f'SHOW GRANTS FOR {literal(user)}@{literal(host)};')
    else:
        roles = session.run('SELECT CURRENT_ROLE();')
        grants = session.run('SHOW GRANTS FOR CURRENT_USER' + ('' if roles == 'NONE' else ' USING ' + roles) + ';')
    partial = session.run('SELECT @@partial_revokes;') == '1'
    global_grants, schema_grants, restrictions = set(), set(), set()
    for line in grants.splitlines():
        match = re.match(r'^(GRANT|REVOKE) (.*?) ON (\*\.\*|`((?:``|[^`])+)`\.\*) (?:TO|FROM) ', line)
        if not match:
            continue
        action, privileges, scope, pattern = match.groups()
        if action == 'GRANT' and grantable and not line.endswith(' WITH GRANT OPTION'):
            continue
        if scope != '*.*':
            pattern = pattern.replace('``', '`')
            matches = pattern == database if partial else session.run(
                f'SELECT {literal(database)} LIKE {literal(pattern)};') == '1'
            if not matches:
                continue
        # ALL PRIVILEGES covers static rights, not dynamic ROLE_ADMIN.
        values = (set(SCHEMA_PRIVILEGES.split(', ')) | {'CREATE USER'} if privileges == 'ALL PRIVILEGES'
                  else {privilege.strip() for privilege in privileges.split(',')})
        if action == 'REVOKE':
            restrictions.update(values)
        elif scope == '*.*':
            global_grants.update(values)
        else:
            schema_grants.update(values)
    found = (global_grants - restrictions) | schema_grants
    missing = set(required) - found
    if missing:
        suffix = ' WITH GRANT OPTION' if grantable else ''
        raise ValueError(f'{context} preflight missing privileges{suffix}: ' + ', '.join(sorted(missing)))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mysql", default=os.environ.get("MYSQL_BIN", "mysql"))
    parser.add_argument("--socket", required=True, help="Explicit socket of the selected server")
    parser.add_argument("--database", action="append", required=True,
                        help="Exact schema to authorize; repeat for multiple schemas")
    parser.add_argument("--bootstrap-admin", action="store_true",
                        help="One initial root connection to create vsm_admin only")
    parser.add_argument("--create-developer", action="store_true",
                        help="Create vsm_developer; existing account names are refused")
    parser.add_argument("--password-file", help="Private 0600/0400 existing connection password file; otherwise prompt")
    parser.add_argument("--authorize-admin", action="store_true",
                        help="Explicitly extend existing vsm_admin authority to the exact selected schema(s)")
    parser.add_argument("--granting-user", help="Existing server administrator for --authorize-admin; never selected automatically")
    args = parser.parse_args()
    try:
        for name in args.database:
            database_scope(name)
        if sum((args.bootstrap_admin, args.create_developer, args.authorize_admin)) > 1:
            parser.error("Bootstrap, developer creation and admin-scope authorization require separate invocations")
        if args.authorize_admin:
            if not args.granting_user or not re.fullmatch(r'[A-Za-z0-9_.-]{1,32}', args.granting_user):
                parser.error("--authorize-admin requires an explicit valid --granting-user")
            if args.granting_user in ('vsm_admin', 'vsm_developer', 'shop_service'):
                parser.error("Use an existing administrator with grant authority beyond the project accounts")
        elif args.granting_user:
            parser.error("--granting-user is only valid with --authorize-admin")
        user = args.granting_user if args.authorize_admin else ("root" if args.bootstrap_admin else "vsm_admin")
        if args.password_file:
            # Build/account helpers must also import in a minimal installation.
            # The provisioning dependency is needed only for this CLI option.
            from service_provisioning import private_password_file
            connection_password = private_password_file(args.password_file)
        else:
            connection_password = getpass.getpass(f"{user} connection password: ")
        env = os.environ.copy()
        env["MYSQL_PWD"] = connection_password
        command = [args.mysql, "--no-defaults", "--protocol=SOCKET", f"--socket={args.socket}",
                   f"--user={user}", "--batch", "--raw", "--skip-column-names", "--skip-force"]
        # Escaped schema patterns have different semantics when partial_revokes is ON.
        probe = subprocess.run(command, env=env, input="SELECT @@partial_revokes;", text=True,
                               capture_output=True, check=True)
        partial = probe.stdout.strip() == "1"
        if args.bootstrap_admin:
            if partial:
                raise ValueError("Bootstrap requires partial_revokes=OFF; see account provisioning documentation")
            sql = bootstrap_admin(getpass.getpass("New vsm_admin password: "), args.database)
        elif args.authorize_admin:
            # This opt-in mode grants no global rights and never creates/resets
            # accounts. It is not an authentication/privilege fallback.
            sql = "\n".join(grant_admin_schema(name, partial) for name in args.database)
        else:
            sql = create_developer(getpass.getpass("New vsm_developer password: ")) if args.create_developer else ""
            sql += "\n" + "\n".join(grant_developer_schema(name, partial) for name in args.database)
        subprocess.run(command, env=env, input=f"SET SESSION sql_mode = '{BUILD_SQL_MODE}';\n" + sql,
                       text=True, check=True)
        print(f"Account provisioning completed as {user}")
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        parser.exit(1, f"Account provisioning failed: {error}\n")


if __name__ == "__main__":
    main()
