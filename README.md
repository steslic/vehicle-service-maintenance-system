# Vehicle Service and Maintenance Management System

A MySQL database for an auto repair shop: customers, vehicles, appointments,
repairs, inventory, estimates, invoices, reporting, and auditing. Business
mutations use authorized stored procedures. Constraints and triggers preserve
lifecycle, provenance, financial, inventory, and temporal-history rules.

Rutgers University, 01:198:437 Database Systems, Fall 2026.

## Current architecture

The nine SQL files below are the authoritative current database sources.
[scripts/build.py](scripts/build.py) reads the ordered [manifest](sql/build.sql),
creates a fresh database, runs **52 SQL assertions**, and validates the reviewed
[schema contract](sql/schema_contract.json). The contract contains fingerprints
and permission expectations, not executable SQL. Git commits and tags identify
source versions. Schema builds do not update an existing schema; application
security can be provisioned separately on a matching existing database.

| File | Responsibility |
| --- | --- |
| [01_schema.sql](sql/01_schema.sql) | Database, tables, primary keys, checks, and foreign keys |
| [02_indexes.sql](sql/02_indexes.sql) | Secondary and unique indexes |
| [03_views_reports.sql](sql/03_views_reports.sql) | Six views and six report queries |
| [04_procedures.sql](sql/04_procedures.sql) | Business APIs, identity, errors, and audit readers/writers |
| [05_triggers_roles.sql](sql/05_triggers_roles.sql) | Business, provenance, audit, and history guards/writers |
| [06_sample_data.sql](sql/06_sample_data.sql) | Reference values, fictional fixtures, and initial history snapshots |
| [07_tests.sql](sql/07_tests.sql) | Current SQL assertions and failure gate |
| [08_application_security.sql](sql/08_application_security.sql) | Native application roles and required least-privilege grants |
| [08_demo_accounts.sql](sql/08_demo_accounts.sql) | Optional fictional logins, role memberships, and default roles |

There are **282 application objects**: 41 tables, 44 procedures, 4 functions,
6 views, and 187 triggers. Initial policy contains 56 role/procedure entitlements.
The 41 tables include 17 mirrored histories, a temporal event directory, protected
contexts, reference/security policy, three workflow-policy tables,
and the append-only operational audit log. Appointment, repair, estimate, and invoice status changes use an
internal metadata validator inside their existing public transactions. Typed
procedure scopes and domain protections remain enforced. See the
[W1–W4 baseline and acceptance checkpoints](docs/procedure-operations.md#incremental-workflow-baseline-w1w4-steps-12).
The build phases are tables → indexes → foreign keys → procedures → views/reports
→ fixture/snapshots → triggers → selected security/demo provisioning → SQL tests → validation.
Indexes precede foreign keys to avoid redundant implicit indexes.

## Requirements

The database tools use Python 3.9+ (standard library only), Git and MySQL
client/server 8.0.18+. The complete GUI/warehouse installation needs Python 3.11+
with DuckDB, Node.js/npm and external OIDC/Redis configuration; see the
[installation prerequisites](docs/installation.md#1-prepare-a-fresh-server-and-tools).
CI pins Python 3.14 and MySQL Community Server 26.7.0; those are
the reproducibility targets used by the automated suite. MariaDB is unsupported.
Choose the socket of an explicitly selected MySQL instance. Automated tests start
their own private servers with networking disabled and never use an installed
project database.

The build requires InnoDB, REPEATABLE READ, autocommit, foreign-key/unique checks,
a writable server, and `innodb_flush_log_at_trx_commit=1`. SQL mode must include
STRICT_TRANS_TABLES and NO_ENGINE_SUBSTITUTION and exclude ANSI_QUOTES and
NO_BACKSLASH_ESCAPES. The runner pins creation-time SQL mode and UTC; connections
use utf8mb4 and new databases use utf8mb4_0900_ai_ci. With binary logging enabled,
the administrator must enable `log_bin_trust_function_creators`; no privilege
fallback or automatic global-setting change occurs.

## Fresh installation

> **GUI login needs external services.** A configured OIDC provider and Redis
> 6.2+ are required. Seeded MySQL employees are not browser login accounts.
> Read the [GUI login prerequisite](docs/installation.md#gui-login-prerequisite)
> before starting; step 4 provides a complete local Redis/Auth0 walkthrough.

Follow the [complete fresh-installation guide](docs/installation.md) in order:
account creation with **both ODS and reporting scopes** → GUI/ODS setup → matching
GUI configuration → reporting setup → warehouse refresh → reporting queries.
It consistently uses `vsm_dev_operational` for both the GUI and ODS and
`vsm_dev_reporting_dec6` for reporting. The guide owns all fresh setup commands;
the documents below describe policies and maintenance rather than another setup
sequence.

Use a fresh MySQL server with unused project native account/role names. Running
the native SQL demo build first creates roles/logins that make fresh GUI setup
refuse, even under another database name. That separate path is documented under
[native SQL demonstration](docs/installation.md#alternative-native-sql-demonstration-only).
For existing installations, use the [maintenance procedure](docs/gui-metadata.md#existing-database-installation).
Load the [installation variables](docs/installation.md#1-prepare-a-fresh-server-and-tools)
before using the maintenance examples below; normal schema work belongs to the
separate developer, not root/admin.

### Existing databases, failures, and explicit reset

An existing database is refused by default, including a development database.
There is no implicit replay of a partial installation. Every run writes an ignored
`logs/<UTC timestamp>-<pid>-build.log` with source SHA/dirty status, server settings,
operations/checksums, assertion results, and SUCCESS/FAILED/INTERRUPTED status.
SQL errors stop the client immediately. DDL can commit before a later failure;
retain the partial database and log for inspection. A killed process may have no
final log status. Builds do not silently recover or delete that state.

Only an explicitly named `vsm_dev_*` database accepts destructive reset:

```bash
python3 -B scripts/build.py --mysql "$MYSQL_BIN" --socket "$DEV_SOCKET" \
    --database "$ODS_DATABASE" -p --admin-password --dev-reset
```

This deletes that database's business and audit data. Retain a verified backup
when data matters, and stop application writers before an authorized reset.
The runner checks all inputs, ordered phases, contract, environment, credentials,
principal collisions, and required owner/admin privileges before DROP. A build
lock serializes cooperating builders; CREATE DATABASE without IF NOT EXISTS
also protects against other creators. The lock does not stop application traffic.

### Read-only schema validation

```bash
python3 -B scripts/build.py --mysql "$MYSQL_BIN" --socket "$DEV_SOCKET" \
    --database "$ODS_DATABASE" -u vsm_developer -p --validate-only
```

Use the developer identity that owns the objects. This compares all definitions,
signatures, security types, indexes/constraints, trigger order, and definers to the
current contract. Extra/missing/changed objects fail; hidden definitions fail
closed. It uses read-only session transactions and no admin connection, seed,
SQL assertion suite, account changes, or build lock. All data, histories, audits,
grants, and live administrator-managed policy are preserved. Initial entitlements
are checked at fresh build time, not imposed again on live policy.

Validation works on a read-only server and does not require function-creation or
durable-write settings. Other connection/version checks still apply. It cannot
combine with reset, security/demo provisioning, or an admin password prompt. Review and
update SQL/test/contract expectations explicitly when changing the design; validation
never learns replacement hashes from the database it is checking.

### Application security and optional demo accounts

**Application-ready deployments must provision native application roles and
grants.** Demo logins are optional and do not define the security policy.

| Installation | Build option |
| --- | --- |
| Schema only | Neither account/security option; no roles or logins are created |
| Schema plus application roles/grants | `--with-application-security`; no demo logins |
| Schema plus application security and local demo logins | `--with-demo-accounts` |

For a database already built in schema-only mode, provision security separately:

```bash
python3 -B scripts/build.py --mysql "$MYSQL_BIN" --socket "$DEV_SOCKET" \
    --database "$ODS_DATABASE" -u vsm_developer -p --admin-password --provision-security
```

This mode validates existing definitions through the owning developer, then uses
the separate administrator to create roles and grants. It executes no schema DDL,
fixture loads, or SQL assertions and preserves live application/policy/history data.
Add `--with-demo-accounts` at this provisioning step if fictional local logins are
wanted. Provisioning refuses existing fixture principals, including roles; it does
not update or broaden them. Choose the demo option before initial provisioning.
Real application logins require explicit native role membership and verified
person/service registration; a role alone does not establish actor identity.

Schema-only builds retain principal-collision inspection. That connection needs
only `SELECT(User, Host)` on `mysql.user`, not `CREATE USER`, `ROLE_ADMIN`, or grant
authority. Use `--admin-user` to select a dedicated inspection account.
See [provisioning and privileges](docs/build-accounts.md).

`08_demo_accounts.sql` creates `sa_amy` / `Advisor#2026`, `tech_ben` / `Tech#2026`, and `mgr_mike` /
`Manager#2026` with their default advisor, technician, and manager roles. These are
fictional local demonstration credentials. Every fresh build checks for existing
fixture principals, even without provisioning. Existing names, including the
fourth seeded person `tech_carla`, cause refusal before creation/reset. No existing
role is reused or converted. A demo-enabled reset therefore requires separately
managed principals or a fresh disposable server; reset does not drop users/roles.

Application roles receive SELECT/report access and authorized EXECUTE only.
They cannot write business tables/views or history, audit, policy, and context
tables, or call internal writers. Registered human callers pass NULL for the
optional actor assertion; services need explicit person/operation delegation.
Use clean connections with autocommit, `completion_type=0`, and no caller-owned
transaction. See [procedure interfaces](docs/procedure-operations.md),
[identity and reference values](docs/reference-and-identity.md),
[temporal history](docs/temporal-audit.md), and [error diagnostics](docs/error-handling.md).

## Provision the web service in an existing database

The local operational GUI uses `vsm_dev_operational` on the existing MySQL server
at `/tmp/mysql.sock`. Its private service configuration is in ignored
`web/.env.local`; no second MySQL instance is required.

Operational list identifiers open reusable record details and metadata-driven
workflow forms. Status actions use live transition/indicator metadata and the
existing authenticated workflow API. See [detail views, supported actions, and
required service provisioning](docs/gui-metadata.md).
Screen fields and validations are authored in the existing INDICATOR/VALUE catalog;
[the GUI metadata contract](docs/gui-metadata.md) documents the data-only setup and
security boundaries. Shared grids use measured viewport batches and virtual rows,
bounded record caches, server-side sorting/filters and filtered page navigation.
The [audit and history screens](docs/web-api.md#audit-versions-and-temporal-events) show
manager-authorized operational events and record versions, with who/what/when
search, reviewed before/after values and links to existing entity details.
Their native SELECT permissions require the explicit `audit` and `history` read
profiles; the dashboard's `operations` profile alone does not enable them.

For a new GUI database, the [fresh GUI step](docs/installation.md#3-build-the-ods-and-provision-the-gui-service)
coordinates build and provisioning without separate activation. For a separately
approved existing-database update, use [service provisioner](scripts/provision_service.py), starting with
`--plan` and selecting `--read-profile operations` for the dashboard. Explicit
`--apply` creates the restricted `shop_service` login/default role, exact SELECT
column grants, and service registration. Workflow EXECUTEs/delegations require a
separately approved manifest of actual database user IDs. Passwords come from
private input; reruns preserve existing credentials and refuse conflicts.

See [local commands, private password configuration, optional profiles and
recovery](docs/build-accounts.md#separate-service-provisioning). This does not
rebuild the database, change the build/migration path, or alter the existing
`--provision-security` command. The application never provisions accounts itself.

## Live demonstration

Fresh demo builds include 36 repair estimates and 112 estimate lines across all
six supported estimate statuses. See [demo dataset and estimate workflow examples](docs/demo-seed-data.md)
for counts, starting record IDs and reproducible seed dates.

For the SQL-only walkthrough, follow the separate
[native SQL demonstration path](docs/installation.md#alternative-native-sql-demonstration-only).
It replaces GUI setup on a fresh server; it is not a step to run before or after
the GUI installation. For the GUI/warehouse walkthrough, use the
[complete demo checklist](docs/installation.md#demo-checklist-and-verification).

The runner prompts separately for the developer, Amy, Ben, and Mike passwords.
It authenticates all four and validates the schema before writing. It only accepts
`vsm_dev_*` databases and refuses to repeat an existing demo. It creates no accounts,
objects, or grants. [sql/demo.sql](sql/demo.sql) labels each step's real user;
run it through the runner rather than sourcing all roles into one connection.

The workflow registers a customer/vehicle, books and checks in an appointment,
opens a repair, completes it with two parts as Ben, closes the appointment, submits
an estimate for Mike's approval, and finalizes the estimate/invoice as Amy. Mike
records a reasoned inventory delivery and reads the temporal audit. The final
checks show captured part prices, stock deductions, verified actor/session/context,
rollback after insufficient stock, three repair history versions, and empty
protected contexts. Reports show appointments/workload, completed vehicle repairs,
common repairs, low inventory, and revenue.

Nine expected rejections demonstrate overlap protection, actor spoofing, premature
closing, unauthorized completion/approval, native table/view denial, insufficient
stock, and the developer's lack of a human operational identity. Each expected
failure uses its own fail-fast client and must match the documented numeric error
and SQLSTATE. Unexpected success/failure or a failed verification stops the demo.
A successful run ends with `DEMO PASSED`. Failed or repeated runs are not cleaned
up automatically; inspect their retained data and use a fresh disposable setup.

For automation, set only the four selected-server secrets:
`VSM_DEMO_DEVELOPER_PASSWORD`, `VSM_DEMO_ADVISOR_PASSWORD`,
`VSM_DEMO_TECHNICIAN_PASSWORD`, and `VSM_DEMO_MANAGER_PASSWORD`. Missing values
prompt. Passwords are never command-line arguments or output; the demo needs no
admin password. [Performance examples](docs/performance/README.md) run read-only
against the chosen database without dropping indexes or generating bulk writes.

## Tests and CI

The [dimensional warehouse](docs/warehouse-model.md) adds exact-decimal invoice
and captured-parts facts, conformed date/region dimensions and transactional full
ODS snapshots beside the appointment prototype. See its
[ER diagram](docs/warehouse-erd.md),
[initial and recurring sweep command](docs/installation.md#intraday-sweeps-and-financial-publication), and
[DuckDB queries](docs/installation.md#dimensional-warehouse-queries). Unknown
region and actual labor-cost gaps remain explicit. The
[intraday sweep/publication milestone](docs/warehouse-sweeps.md) adds atomic
snapshot-diff checkpoints and recoverable financial MySQL publication without
ODS changes; see its [commands](docs/installation.md#intraday-sweeps-and-financial-publication).

The optional [Dec 6 appointment warehouse/reporting prototype](docs/warehouse-reporting.md)
reads the MySQL ODS into a local DuckDB file and publishes date/status counts to a
separate development reporting database. The [installation guide](docs/installation.md)
owns setup, refresh and query commands;
[warehouse verification](docs/warehouse-reporting.md#verification) owns the focused
regression command and results. Install dependencies through
[installation step 1](docs/installation.md#1-prepare-a-fresh-server-and-tools) before
running the complete Python suite below. The operational schema/build scripts
retain their standard-library-only requirements.

```bash
.venv-warehouse/bin/python -B -m unittest discover -s tests -v
.venv-warehouse/bin/python -B -m unittest discover -s tests -p test_demonstration.py -v
```

Set `MYSQL_BIN` and `MYSQLD_BIN` to installed client/server executables if they
are not found on PATH or under `/usr/local/mysql/bin`. Each test class initializes
a private temporary data directory and socket, bootstraps/locks root, and uses
restricted accounts. Test fixtures are temporary Git repositories; no test commits
to the project repository or uses its installed database. No database assertions
are skipped merely because an account lacks authority.

[GitHub Actions](.github/workflows/database-ci.yml) checks Python syntax, whitespace,
manifest and contract integrity, then runs the same full discovery command. Coverage
includes clean-checkout builds, all 52 SQL assertions, every current object,
authorization, reference data, identity, diagnostics, stock/financial invariants,
rollback, concurrent writers, auditing, and all 17 history tables. The live demo and
read-only performance examples are also exercised. The
[acceptance map](tests/acceptance_coverage.json) retains 66 result cases, 22 setup
cases, and six real-login permission cases with discoverable current test targets.

The same workflow also validates `web/` with Node.js 24: lockfile installation,
unit/component tests, isolated API/OIDC integration tests, production build,
Chromium metadata/scrolling regressions, and
TypeScript checks including generated routes. The integration fixture starts its
own disposable MySQL, pinned Redis 7.4.7, and HTTPS issuer; CI uses no Auth0, Redis,
or development-database credentials. Runs trigger on pushes to `main` and
`feature/operational-gui`, pull requests to `main`, and manual dispatch. Existing
database regression checks and schema/build safety gates remain required.

## Source versions with Git

Find actual available tags; a tag name in these examples is a placeholder:

```bash
git fetch --tags origin
git tag --list --sort=-creatordate
DB_TAG=replace-with-an-existing-tag
git show --no-patch --decorate "$DB_TAG"
git rev-parse "${DB_TAG}^{commit}"
```

Start with a clean worktree (commit or stash your work first), then inspect the
selected source and return afterward:

```bash
git switch --detach "$DB_TAG"
# Read that version's README and inspect its SQL.
# Reproduce only on a separate fresh disposable server/database using its instructions.
git switch refactor/simplify-db-versioning
git status
```

Checking out a tag changes **source files only**. It does not automatically upgrade,
downgrade, restore, or otherwise transform an existing database. Older source may
have different interfaces and installation requirements. Returning to the current
branch also changes only source; current fresh installation remains explicit.
No release tag is created by these instructions or by the build command.

## Design documentation and limits

- [Functional requirements](docs/FRD.md), [technical design](docs/tdd.md), and [ERD](docs/erd.md).
- [Account setup and security](docs/build-accounts.md), [procedure catalog](docs/procedure-operations.md),
  [identity/reference policy](docs/reference-and-identity.md), [history](docs/temporal-audit.md),
  and [errors/transactions](docs/error-handling.md).
- [Instructor feedback response](docs/instructor_feedback_response.md) and [query performance](docs/performance/README.md).

Current triggers still contain lifecycle/business validation; moving those rules
into thinner triggers is separate work. The GUI provides dashboards, lists, record
details, and bounded metadata-driven action forms. There is no generic database workflow engine,
caller-transaction detector, general idempotency mechanism, guaranteed autonomous
rejection log, complete server-security audit, or privileged-owner tamper proofing.
Estimate amounts and line items are locked after approval, rejection, expiration,
or finalization. Approval validates the total first; Approved estimates can still
finalize with their financial content preserved. Finalized invoices cannot be
voided through a current public API. See [estimate protection](docs/procedure-operations.md#approved-estimate-protection).
Application DML grants must not bypass the procedure interfaces.
[Scheduling concurrency](docs/procedure-operations.md#scheduling-concurrency) uses
vehicle and ordered technician locks before appointment rows, with current
locking overlap checks. Booking and schedule changes require protected procedure
context even under accidental direct-write grants.
[Repair and financial concurrency](docs/procedure-operations.md#repair-and-financial-concurrency)
coordinates appointment/repair locks, stock in PartID order, and financial headers
before lines. Closure and total checks use current locking reads; invoice creation
requires a currently completed appointment.
[Manager Repair Override](docs/procedure-operations.md#w4-manager-repair-override)
provides `sp_OverrideRepairCompletion` with a mandatory recorded reason. Generic
repair status changes cannot complete repairs; the dedicated override leaves
stock and parts usage unchanged.

Fresh-build regional financial support is documented in [regional reporting](docs/regional-financial-reporting.md). Existing ODS/reporting schemas and warehouse files do not receive automatic updates.
