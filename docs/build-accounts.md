# Build and application accounts

The current [build runner](../scripts/build.py) installs a fresh database from
[the nine current SQL files](../README.md#current-architecture). It also offers
read-only validation and a separate `--provision-security` mode for existing
databases. [accounts.py](../scripts/accounts.py) provisions setup accounts
explicitly and separately. [Installation commands](installation.md)
select an exact socket and schema; no tool discovers an installed project server.

For a complete new GUI database, [fresh GUI setup](installation.md#3-build-the-ods-and-provision-the-gui-service)
coordinates the unchanged safe build and service provisioner in one command. It
requires these existing authorized setup accounts and an absent database/project
principal namespace. It does not bootstrap root, broaden setup privileges, reuse
existing project principals or change the existing `--provision-security` mode.

## Responsibilities and privileges

| Account | Responsibility | Authority |
| --- | --- | --- |
| `vsm_developer@localhost` | Schema creation, fixture/assertion work, object ownership, validation, and explicitly authorized development reset | Exact selected-schema SELECT, INSERT, UPDATE, DELETE, CREATE, DROP, REFERENCES, INDEX, ALTER, CREATE TEMPORARY TABLES, EXECUTE, CREATE VIEW, SHOW VIEW, CREATE ROUTINE, ALTER ROUTINE, TRIGGER; no GRANT OPTION |
| `vsm_admin@localhost` | Principal collision inspection and explicit account/role provisioning | Global CREATE USER/ROLE_ADMIN; selected-schema rights with GRANT OPTION; narrow privilege metadata reads |
| Inspection-only identity | Schema-only build principal collision checks | `SELECT(User, Host)` on `mysql.user`; no account administration or grant authority |
| Named people/services | Business operations and permitted reads | Authorized EXECUTE and SELECT through provisioned application roles; no direct business/view DML or policy/audit/history/context writes |
| Server administrator (including root when explicitly selected) | Initial bootstrap or explicitly authorized exact-schema extension for the project admin | `--bootstrap-admin` creates the initial admin; `--authorize-admin --granting-user USER` extends only selected schema authority; never used by builds, refresh or business operations. Private test startup locks root afterward. |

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

The authoritative fresh sequence is [installation step 2](installation.md#2-create-accounts-with-both-database-scopes).
It creates the administrator and developer with **both** `vsm_dev_operational`
and `vsm_dev_reporting_dec6` scopes before the GUI/ODS build and reporting
installer. Do not repeat a schema-only or demo build ahead of `setup_gui.py`;
that wrapper must own the fresh build and application-role creation.

Bootstrap requires `partial_revokes=OFF` for escaped initial scopes. Subsequent
schema authorization supports literal names when partial revokes is enabled.
With binary logging, routine creation needs the administrator-approved
`log_bin_trust_function_creators=ON`; builders never enable it or fall back to
root. Disabling binary logging at private-server startup is another supported
choice. Account creation refuses existing names and never resets passwords.

### Existing account scope authorization

This is maintenance for already-created setup accounts, not part of the fresh
sequence. Select the same [database/socket variables](installation.md#1-prepare-a-fresh-server-and-tools).
If admin already has the reporting scope, grant the developer that exact scope:

```bash
python3 -B scripts/accounts.py --mysql "$MYSQL_BIN" --socket "$DEV_SOCKET" \
  --database "$REPORTING_DATABASE"
```

It prompts for the existing admin password and preserves passwords and other
schema grants. If admin itself lacks grantable reporting authority, an explicitly
selected server administrator must first authorize that scope:

```bash
python3 -B scripts/accounts.py --mysql "$MYSQL_BIN" --socket "$DEV_SOCKET" \
  --database "$REPORTING_DATABASE" --authorize-admin --granting-user YOUR_DBA_USER
```

Then run the developer authorization above and continue at
[reporting installation](installation.md#5-install-the-separate-reporting-database).
This separate opt-in mode adds only the selected exact-schema policy to existing
`vsm_admin` with GRANT OPTION. It creates no accounts and changes no passwords or
global privileges. It cannot combine with bootstrap/developer creation, refuses
project accounts as grantors and is never selected as a fallback. Fresh step 2
already supplies both scopes, so a fresh install needs neither repair command.

### Private credential entry

Interactive fresh setup uses the password prompts documented in the installation
steps. For agent-assisted maintenance of existing accounts, run this in your own
Terminal instead of putting passwords in chat:

```bash
python3 -B scripts/reporting_credentials.py
```

Hidden prompts save existing admin/developer passwords in
`warehouse/.reporting-credentials/admin.password` and `developer.password`.
The directory is 0700, files are 0600 and the entire warehouse directory is
ignored by Git. The helper refuses to overwrite existing files. Use
`--server-admin` separately to collect a DBA username/password as
`server-admin.user` and `server-admin.password` when explicitly extending scopes.
The helper never changes database credentials.

`accounts.py` and `setup_reporting.py` accept `--password-file /private/path` for
an existing connection password; the file must be current-user-owned, regular,
non-symlinked and 0600/0400. New account passwords still prompt when account
creation is explicitly requested. For GUI automation, its existing secret
inputs are documented in [GUI setup internals](gui-metadata.md#automated-fresh-database-setup).
Remove temporary credential files after maintenance:

```bash
rm warehouse/.reporting-credentials/admin.password warehouse/.reporting-credentials/developer.password
rm -f warehouse/.reporting-credentials/server-admin.user warehouse/.reporting-credentials/server-admin.password
rmdir warehouse/.reporting-credentials
```

Every fresh build authenticates admin and checks native fixture names at all
hosts, even without demo provisioning. The GUI wrapper additionally checks its
service login/role. Definition, input, environment, credential, privilege and
collision preflights must pass before mutation; a later DDL/account failure can
leave partial state for explicit inspection. Native roles are never silently
reused, reset or converted.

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
    --database "$ODS_DATABASE" -u vsm_developer -p --admin-password --provision-security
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

## Separate service provisioning

[scripts/provision_service.py](../scripts/provision_service.py) configures the
Next.js machine identity in an **existing** database. It never runs build SQL,
fixtures, assertions, migrations, schema DDL, or reset. `build.py`, `build.sql`,
and the existing human-role `--provision-security` behavior are unchanged.

The schema must match the current reviewed contract. Use its actual owner for
validation (`-u vsm_developer` by default), and the existing trusted
`vsm_admin@localhost` for native administration/security metadata. Existing account
bootstrap and selected-schema authority must already be configured. Do not
substitute root or give the web application setup credentials. If validation
fails because the existing schema differs, resolve that discrepancy explicitly;
do not rebuild an existing database simply to create the service.

### Local dashboard: preview, password, apply

Run from the repository root in an interactive terminal. Select an existing schema
whose owner has the required scope and whose definitions match the current
application. The standard name `vehicle_service_maintenance` does not prove that
your current local build uses that name. Substitute your verified schema below;
never switch to another legacy schema merely because the owner can access it.
The current local target is `vsm_dev_operational` on the existing server at
`/tmp/mysql.sock`. Adjust the explicit database/socket for other installations.
These commands do not obtain or reset your owner/admin passwords.
`-p` prompts for the schema-owner password; `--admin-password` prompts separately
for the existing administrator password. Prompt input is hidden.

```bash
ODS_DATABASE=vsm_dev_operational

python3 -B scripts/provision_service.py \
  --mysql /usr/local/mysql/bin/mysql --socket /tmp/mysql.sock \
  --database "$ODS_DATABASE" --read-profile operations \
  -p --admin-password --plan
```

`--plan` is also the default. It authenticates the setup accounts, validates the
schema and column inventory, and reports the exact missing account, role, SELECT
columns, principal and delegations. It changes no account, credential, grant, or
record. For a new account the plan does not need a service password. Reruns against
an existing account need its **current** password to inspect effective grants;
add `--service-password` (also to `--plan`) to enter it privately.

Choose and save a strong, unique service password in your password manager. After
reviewing the plan and authorizing the selected database, run:

```bash
python3 -B scripts/provision_service.py \
  --mysql /usr/local/mysql/bin/mysql --socket /tmp/mysql.sock \
  --database "$ODS_DATABASE" --read-profile operations \
  -p --admin-password --service-password --apply
```

For a new account, the service password is requested twice privately after
preflight. For an existing account, supply its current password; the command never
rotates it. No password arguments are supported. For the web environment, use the
authoritative
[GUI configuration step](installation.md#4-configure-and-start-the-gui-against-the-same-ods),
selecting this same operational database and the existing service password.
Preserve other OIDC/Redis settings and restart Next.js. The `operations` profile
permits dashboard and appointment/repair/part/invoice reads under the existing
TypeScript role policy. It grants no workflow execution; no delegation is required
for dashboard reads.

### Diagnosing a plan that stops after preflight

`PREFLIGHT: PASS` confirms login and compatible session/server settings. It does
not prove access to the selected schema or a matching schema version. Failures now
name the exact stage and, for driver failures, include only the MySQL numeric error
code/SQLSTATE and a fixed explanation. SQL, server error text, passwords, and
authentication hashes remain withheld.

| Result | Meaning and next step |
| --- | --- |
| `schema selection`, MySQL `1044` | The owner cannot access `--database`. Verify that name against its existing grants. Do not broaden grants to a different legacy schema just to pass this step. |
| `schema selection`, MySQL `1049` | The selected database does not exist on that server. Select the correct existing schema; this tool never creates one. |
| `schema contract validation`, inventory mismatch | The visible object inventory is incomplete or from an older schema. Compare owner visibility and the reviewed contract; a legacy schema needs a separately reviewed upgrade. |
| `schema contract validation`, definition/definer mismatch | The object counts may match, but definitions or ownership differ. Resolve the actual drift without bypassing validation. |

Using your existing administrator connection, these read-only queries identify
scope and ownership without returning secrets (substitute the selected schema):

```sql
SHOW GRANTS FOR 'vsm_developer'@'localhost';
SELECT ROUTINE_SCHEMA, DEFINER, ROUTINE_TYPE, COUNT(*) AS routine_count
FROM information_schema.ROUTINES
WHERE ROUTINE_SCHEMA = '<your selected schema>'
GROUP BY ROUTINE_SCHEMA, DEFINER, ROUTINE_TYPE;
```

The current contract requires 41 tables, 6 views, 44 procedures, 4 functions, and
187 triggers. The inventory diagnostic reports visible/required counts; restricted
metadata visibility can also reduce visible counts. Full definition fingerprints
and ownership checks still run after counts match. If your only existing databases
predate that contract, provisioning cannot upgrade them. Review a data-preserving
upgrade separately, or explicitly approve a new isolated current-schema database.
Do not reset an existing database or point Next.js at an older schema to bypass
this check. Keep `web/.env.local` aligned with the schema actually validated.

### Optional profiles and workflow delegations

Repeat `--read-profile` for `metadata`, `audit`, `history`, `appointment-create`,
`appointment-options`, `gui`, or `maintenance` only when those APIs
are required. Common authentication-profile columns are included automatically.
[service-access-policy.json](../scripts/service-access-policy.json) lists every
allowed SELECT column and the 33 reviewed public EXECUTEs for maintenance,
workflow, booking and the protected `sp_ListAuditTrailForActor` reader. No
`SELECT *`, schema-wide grant, human role membership, business DML, internal
EXECUTE, grant option, or policy/context/audit/history write is given to the
service. `shop_service_calls@%` is the dedicated native role used by the existing
service/delegation architecture; the login defaults to exact
`shop_service@localhost` (no wildcard host). `%` here is a role host, not a service
login allowed from every host.

For workflow actions, an authorized operator prepares a JSON **array** for
`--delegations /private/path/approved-delegations.json`. Each object must have
exactly `userId` (positive integer verified from the target `UserAccount`) and
`procedure` (one of the public procedure names). An empty array is valid. Never
copy seed UserIDs into deployment approval. The provisioner checks live
`UserRolePolicy`, active technician linkage, and `RoleProcedurePermission`, then
adds only those exact `PrincipalDelegation` pairs and their procedure EXECUTEs.
Metadata action discovery additionally needs the `metadata` read profile. Request
these same profiles and complete manifest on later runs. The application and
stored procedures continue to recheck each person's current rights at runtime.

For booking alone, `appointment-create` is narrower than `metadata`: it reads only
initial-state, role/procedure and exact service/person delegation columns. Add
`sp_CreateServiceAppointment` only for verified, approved Service Advisor/Manager
identities in the complete delegation manifest. Preserve current operational and
audit/history profiles and delegations on reruns. See the
[service column inventory](../scripts/service-access-policy.json) and
[existing-database GUI procedure](gui-metadata.md#existing-database-installation)
for the exact columns and plan command. This uses the existing procedure without a
schema change, rebuild, or credential replacement.

Booking record dropdowns separately need `appointment-options`: `CustomerID`/`Name`
from Customer; `VehicleID`/`CustomerID`/`Make`/`Model`/`Year` from Vehicle; and
`TechnicianID`/`Name`/`ActiveStatus` from Technician. The API returns only ID/label
pairs to current authorized, delegated booking users. It excludes contacts and
VIN and filters vehicles by owner and technicians by active status. Add the profile
to the same reviewed plan while preserving existing profiles and delegation pairs;
it adds no procedure EXECUTE or delegation by itself.

The `gui` profile reads only `IndicatorName`, `ValueCode`, `Description` and
`DisplayOrder` from IndicatorValue. Fresh GUI setup seeds all 349 definitions and
invokes the provisioner automatically. For older existing databases, the marked
GUI seed block can be installed only through the separately approved data-only
[maintenance procedure](gui-metadata.md#existing-database-installation). The service
provisioner itself does not insert UI metadata, reset data or grant catalog writes.

### Automation, safety, and recovery

For `sp_ListAuditTrailForActor`, see the
[protected audit installation review](audit-reader-service-design.md). The service
inventory permits only this protected audit entry point, with current-Manager
validation and an approved manager delegation; it excludes `sp_ListAuditTrail`.
The separate `audit`/`history` SELECT profiles enable the existing operational-log
and version APIs. An existing database missing the wrapper fails schema validation
until approved CREATE-only installation; the provisioner never installs it.

Automation may inject `MYSQL_PWD` (owner), `VSM_ADMIN_PASSWORD` (administrator), and
`VSM_SERVICE_PASSWORD` (new/current service password) from its secret manager.
Do not print/export literal secrets in recorded commands. The tool does not load
`.env.local` or log SQL, passwords, driver exceptions, or authentication hashes.
Each client receives only its own credential. Interactive flags override their
respective environment variables; prompts require an interactive terminal.

Alternatively, replace `--service-password` with `--service-password-file
/absolute/private/path` pointing to a current-user-owned regular file with mode
0600/0400. Symlinks, empty files, and group/world access are refused. Create it
outside the repository using a private editor/password manager or a hidden prompt,
not a command containing the password. One final newline is removed. Keep it in
protected secret storage and remove it when no longer needed.

Select exactly one transport. Local development should use the confirmed Unix
socket. TCP requires `--host`, optional `--port` (3306), and `--ssl-ca` with
`VERIFY_IDENTITY`; use `--service-host` only for an explicitly reviewed exact native
client host. Security metadata retains the existing trusted local setup identity
requirement; remote deployment should run the command from the database setup
host with the appropriate owner/admin accounts rather than relaxing that check.

Reruns with identical state are no-ops. Missing selected grants, default role,
service registration, and approved delegations are added. Existing credentials
are never overwritten, and nothing is revoked, dropped, or rebuilt. Conflicting
principal mappings, extra roles/grants, cross-schema authority, uninspectable
preexisting roles, or delegations outside the manifest cause refusal. An unknown
existing service password requires separate administrator-approved recovery;
this command is not a password-reset utility.

The command shares the existing database-build lock and global security lock,
validates before mutation, and commits registration/delegations as one metadata
transaction. MySQL native account/grant DDL has implicit commits: a later error
can leave partial native state. It reports that condition without deleting users,
revoking grants, or changing credentials. Review a fresh plan with the same
password/profiles/manifest. If an unassigned role or another conflict prevents
inspection, an administrator must review that partial state explicitly. A fresh
service connection verifies actual host/default role, effective grants,
registration, delegations, and projected SELECTs after apply.

## Verification

```bash
python3 -B -m unittest discover -s tests -p 'test_service_provisioning*.py' -v
python3 -B -m unittest discover -s tests -p test_build_accounts.py -v
python3 -B -m unittest discover -s tests -p test_build_preflight.py -v
```

Tests create private servers, bootstrap and lock root, and verify exact scopes,
protected metadata, no fallback, developer definers, demo collisions, failed
provisioning, binary-logging preflight, and unchanged permissions during validation.
No test uses the installed project database.

GUI role/resource authorization and the fresh setup's exact person/procedure
matrix are documented in [GUI permissions](gui-operations.md#role-permissions).
The service `maintenance` profile includes only named columns for authorized
reference readers (including the existing service-history/workload views); it
grants no table/view DML. Native roles and protected procedures are unchanged.
An existing installation needs an explicitly approved catalog/service-provisioning
plan. Source updates do not apply permissions or change credentials in a live ODS.
