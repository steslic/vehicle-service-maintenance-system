# Build and application accounts

The current [build runner](../scripts/build.py) installs a fresh database from
[the nine current SQL files](../README.md#current-architecture). It also offers
read-only validation and a separate `--provision-security` mode for existing
databases. [accounts.py](../scripts/accounts.py) provisions setup accounts
explicitly and separately. [Installation commands](../README.md#fresh-installation)
select an exact socket and schema; no tool discovers an installed project server.

## Responsibilities and privileges

| Account | Responsibility | Authority |
| --- | --- | --- |
| `vsm_developer@localhost` | Schema creation, fixture/assertion work, object ownership, validation, and explicitly authorized development reset | Exact selected-schema SELECT, INSERT, UPDATE, DELETE, CREATE, DROP, REFERENCES, INDEX, ALTER, CREATE TEMPORARY TABLES, EXECUTE, CREATE VIEW, SHOW VIEW, CREATE ROUTINE, ALTER ROUTINE, TRIGGER; no GRANT OPTION |
| `vsm_admin@localhost` | Principal collision inspection and explicit account/role provisioning | Global CREATE USER/ROLE_ADMIN; selected-schema rights with GRANT OPTION; narrow privilege metadata reads |
| Inspection-only identity | Schema-only build principal collision checks | `SELECT(User, Host)` on `mysql.user`; no account administration or grant authority |
| Named people/services | Business operations and permitted reads | Authorized EXECUTE and SELECT through provisioned application roles; no direct business/view DML or policy/audit/history/context writes |
| Root | One initial administrative bootstrap | Used only by explicit `--bootstrap-admin` or initialization of a new private test server; test startup locks it afterward |

Developer schema grants escape underscores when database grants are patterns.
They do not authorize neighboring/lookalike schemas. The developer has no global
data/DDL grant, account/role administration, global SHOW_ROUTINE, SUPER, FILE,
PROCESS, global variable administration, arbitrary definer authority, or delegation.
It is a trusted schema owner, not an application login. Definer builds require its
direct owner rights; a caller's active role alone does not prove definer authority.

The admin's CREATE USER/ROLE_ADMIN operations are server-scoped and cannot be
restricted to a username prefix. The utility still refuses existing account names
and bounds schema privileges to explicitly selected names. Neither account has
mysql-table writes, password-hash reads, or arbitrary foreign-definer authority.
The private harness alone gives its admin SYSTEM_VARIABLES_ADMIN for negative
server-preflight tests, and an escaped test-schema namespace; each developer grant
remains exact. Production bootstrap does not grant those test-only powers.

## Privilege-metadata boundaries

Both setup accounts have SELECT on only these columns:

- `mysql.tables_priv`: User, Host, Db, Table_name.
- `mysql.procs_priv`: User, Host, Db, Routine_name, Proc_priv.

The admin additionally reads `mysql.user(User, Host)` for principal collisions and
can delegate the two narrow column grants during developer setup. Neither account
can read password hashes. Native users inspect their own grants. Build authority
preflight uses the connected accounts' grants, honors scope patterns and partial
revocations, and checks demo delegation rights without granting any missing power.

## Explicit setup

```bash
MYSQL_BIN=/usr/local/mysql/bin/mysql
DEV_SOCKET=/absolute/path/to/private/mysql.sock
VSM_DATABASE=vsm_dev_example

python3 -B scripts/accounts.py --mysql "$MYSQL_BIN" --socket "$DEV_SOCKET" \
    --database "$VSM_DATABASE" --bootstrap-admin
python3 -B scripts/accounts.py --mysql "$MYSQL_BIN" --socket "$DEV_SOCKET" \
    --database "$VSM_DATABASE" --create-developer
python3 -B scripts/build.py --mysql "$MYSQL_BIN" --socket "$DEV_SOCKET" \
    --database "$VSM_DATABASE" -p --admin-password
```

Bootstrap prompts for the existing root password and a new admin password. The
second command prompts for the existing admin password and a new developer
password. The build prompts for the existing developer/admin passwords separately.
For an additional schema already inside the admin's bootstrap scope, omit both
account-creation flags. Repeat `--database` during setup to authorize several exact
names. Existing accounts/passwords are never silently replaced.

Bootstrap requires `partial_revokes=OFF` for escaped initial scopes. Subsequent
developer authorization supports literal names when partial revokes is enabled.
With binary logging, routine creation needs the administrator-approved
`log_bin_trust_function_creators=ON`; the runner never enables it or falls back to
root. For a standalone disposable server without replication, disabling binary
logging at server startup is another valid configuration.

Every fresh build authenticates the admin and refuses collisions with fixture
users/roles before creating/resetting the database, including builds without demo
provisioning. Native grants on preexisting principals are never reused or converted.
Schema work and all object definers remain developer-owned. Missing inputs,
invalid contract/phases/environment, bad credentials, insufficient owner authority,
or selected security/demo provisioning authority cause refusal before reset. Partial DDL/account
state after a later runtime failure remains available for inspection.

## Required application security provisioning

An application-ready deployment must install
[08_application_security.sql](../sql/08_application_security.sql). It creates the
three application roles and their current table/view SELECT and public-procedure
EXECUTE grants, including the manager-only repair override. It creates no person
logins and contains no passwords or role membership assignments.

Use `--with-application-security` during a fresh build, or run this separate step
after a schema-only build:

```bash
python3 -B scripts/build.py --mysql "$MYSQL_BIN" --socket "$DEV_SOCKET" \
    --database "$VSM_DATABASE" -u vsm_developer -p --admin-password --provision-security
```

Standalone provisioning requires an existing database with matching reviewed
definitions and the owning developer for read-only validation. It uses a separate
administrator for collision inspection and native role/grant creation, without
schema DDL, SQL assertions, fixture reloads, or live-policy changes. The administrator
needs `CREATE USER`, `ROLE_ADMIN`, and selected-schema SELECT/EXECUTE with grant
option. Internal validation/writer procedures remain ungranted.

Cooperating builders/provisioners hold the same database advisory lock and a
server-wide application-security lock while creating fixed-name principals.
Existing fixture principals at any host are refused before mutation. Existing
roles are never reused, reset, or silently granted broader rights. Native account
DDL is not transactional: a later failure retains partial state for explicit
administrative inspection, and retry refuses any principals already created.

Schema-only builds create no roles or logins and require no server-level account
administration or grant authority. Their separate collision-inspection connection
needs only `SELECT(User, Host)` on `mysql.user`; select that account with
`--admin-user`. The developer's privileges and all schema definers are unchanged.

## Optional people and services

`--with-demo-accounts` implies application security and then executes
[08_demo_accounts.sql](../sql/08_demo_accounts.sql) as admin. That file creates only
the fictional Amy/Ben/Mike logins, assigns existing roles, and sets default roles.
The option works during a fresh build or initial `--provision-security` invocation.
Choose it before provisioning; reruns refuse existing roles rather than altering
them. The seeded `DatabasePrincipal` rows are identity metadata and create no
native users. Real people/services require explicit native login/role setup and
verified identity registration. Reset affects a database, not users/roles, and
collision checks include the unprovisioned fixture login `tech_carla`.

Application users receive no business table/view DML, internal-writer EXECUTE,
context/history/audit writes, or grant options. Services need explicitly bounded
native EXECUTEs, a registered service identity, and per-person/per-operation
[delegations](reference-and-identity.md#service-setup-example). They do not inherit
administrative identity or the developer's privileges.

Build automation may supply `MYSQL_PWD` for the developer and `VSM_ADMIN_PASSWORD`
for the admin. The admin secret is removed from developer client environments;
the developer secret is never reused for administration. Prompts are selected
with `-p` and `--admin-password`. Do not put passwords in command-line arguments.
The [demo](../README.md#live-demonstration) uses separate named secrets/logins and
requires no admin connection. [Read-only validation](../README.md#read-only-schema-validation)
also requires no admin and preserves explicitly granted routine permissions.

## Verification

```bash
python3 -B -m unittest discover -s tests -p test_build_accounts.py -v
python3 -B -m unittest discover -s tests -p test_build_preflight.py -v
```

Tests create private servers, bootstrap and lock root, and verify exact scopes,
protected metadata, no fallback, developer definers, demo collisions, failed
provisioning, binary-logging preflight, and unchanged permissions during validation.
No test uses the installed project database.
