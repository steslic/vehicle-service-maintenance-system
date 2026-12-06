# Fresh installation: operational GUI, ODS, warehouse and reporting

This is the authoritative command sequence for a complete new development
installation. Run the numbered steps in order from the repository root. The
existing MySQL operational database is the ODS; the GUI and warehouse reader must
select that same database.

| Setting | Value throughout this guide |
| --- | --- |
| Operational database / ODS | `vsm_dev_operational` |
| GUI `MYSQL_DATABASE` | `vsm_dev_operational` |
| Refresh `ODS_DATABASE` | `vsm_dev_operational` |
| Reporting database | `vsm_dev_reporting_dec6` |
| Local warehouse | `$WAREHOUSE_FILE` inside the new private server directory |
| MySQL socket / GUI `MYSQL_SOCKET_PATH` | `$DEV_SOCKET` inside that same directory |
| GUI database login | `shop_service` |
| Setup / prototype refresh login | `vsm_developer` |

## 1. Prepare a fresh server and tools

Use a new MySQL instance with **neither database nor any project accounts/roles
already present**. Do not run this fresh sequence on the installed local server
when it already hosts the project. A different database name on the same server
does not avoid server-wide account/role collisions.

The two setup logins are `vsm_admin@localhost` and `vsm_developer@localhost`.
GUI setup also requires these names unused at every host: `role_service_advisor`,
`role_technician`, `role_manager`, `sa_amy`, `tech_ben`, `mgr_mike`, `tech_carla`,
`shop_service`, and `shop_service_calls`. The setup accounts created in step 2 are
expected and are not GUI collisions. Human `UserAccount` fixture rows inside the
ODS are distinct from native MySQL logins.

Install Git, Python 3.11+ for the warehouse (the database tools alone support
3.9+), MySQL client/server 8.0.18+ and Node.js 24/npm. MySQL 26.7.0 and Python 3.14
are the CI targets; MariaDB is unsupported. The application also supports the
Node ranges in [web/package.json](../web/package.json).

### Install the Python dependency

```bash
python3 -m venv .venv-warehouse
.venv-warehouse/bin/python -m pip install -r requirements-warehouse.txt
```

### Start the private MySQL server

Run in a dedicated Terminal as your normal OS user, without `sudo`. Set the two
executable paths for your installation. `mktemp` creates a new owner-only directory
under `/tmp`; initialization never uses an installed server's data directory.
Keep this Terminal and its variables through shutdown in step 8.

```bash
MYSQL_BIN=/usr/local/mysql/bin/mysql
MYSQLD_BIN=/usr/local/mysql/bin/mysqld
ODS_DATABASE=vsm_dev_operational
REPORTING_DATABASE=vsm_dev_reporting_dec6

umask 077
DEV_MYSQL_DIR=$(mktemp -d /tmp/vsm-dec6.XXXXXX)
DEV_SOCKET="$DEV_MYSQL_DIR/mysql.sock"
WAREHOUSE_FILE="$DEV_MYSQL_DIR/appointments.duckdb"
mkdir "$DEV_MYSQL_DIR/data"

"$MYSQLD_BIN" --no-defaults --initialize-insecure \
  --datadir="$DEV_MYSQL_DIR/data" >"$DEV_MYSQL_DIR/initialize.log" 2>&1

"$MYSQLD_BIN" --no-defaults \
  --datadir="$DEV_MYSQL_DIR/data" \
  --socket="$DEV_SOCKET" --pid-file="$DEV_MYSQL_DIR/mysql.pid" \
  --log-error="$DEV_MYSQL_DIR/server.log" \
  --skip-networking --mysqlx=OFF --skip-log-bin \
  --default-time-zone=+00:00 --default-storage-engine=InnoDB \
  --transaction-isolation=REPEATABLE-READ --autocommit=ON \
  --innodb-flush-log-at-trx-commit=1 --innodb-buffer-pool-size=64M \
  --read-only=OFF --super-read-only=OFF --partial-revokes=OFF \
  --character-set-server=utf8mb4 --collation-server=utf8mb4_0900_ai_ci \
  --sql-mode=ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION \
  >"$DEV_MYSQL_DIR/console.log" 2>&1 &
DEV_MYSQL_PID=$!
printf 'Private directory: %s\nSocket: %s\nPID: %s\n' \
  "$DEV_MYSQL_DIR" "$DEV_SOCKET" "$DEV_MYSQL_PID"
```

Stop on any initialization/startup error and inspect `initialize.log`,
`server.log` and `console.log` in the printed directory. Do not continue to
account setup until the readiness check below succeeds. `--no-defaults` prevents
loading an installed server's configuration. Networking and the X protocol are
disabled, so this server can coexist with the installed server without taking
its ports or `/tmp/mysql.sock`. Its socket is protected by the 0700 directory.

The flags explicitly provide the build's required engine, isolation, durability,
writable state, charset, UTC and SQL-mode settings. Foreign-key and unique checks
use MySQL's enabled defaults, and setup verifies both are enabled before building.
Binary logging is disabled for this disposable instance, so no global
`log_bin_trust_function_creators` change is needed. Database setup scripts do not
start the server or change these global settings themselves.

### Wait for a real connection

This bounded check connects as the newly initialized root account on **only**
`DEV_SOCKET`; checking a socket file or accepting an authentication failure as
readiness would not prove a usable connection. The blank password is specific to
this fresh `--initialize-insecure` instance. No installed root credential is used.

```bash
DEV_MYSQL_READY=0
DEV_MYSQL_ATTEMPTS=0
while [ "$DEV_MYSQL_ATTEMPTS" -lt 100 ]; do
  if ! kill -0 "$DEV_MYSQL_PID" 2>/dev/null; then
    break
  fi
  if "$MYSQL_BIN" --no-defaults --no-login-paths --protocol=SOCKET \
      --socket="$DEV_SOCKET" --user=root --password= --connect-timeout=1 \
      --batch --skip-column-names --execute='SELECT 1;' >/dev/null 2>&1; then
    DEV_MYSQL_READY=1
    break
  fi
  DEV_MYSQL_ATTEMPTS=$((DEV_MYSQL_ATTEMPTS + 1))
  sleep 0.2
done
if [ "$DEV_MYSQL_READY" -eq 1 ]; then
  printf 'MYSQL READY: %s\n' "$DEV_SOCKET"
else
  printf 'MySQL is not ready; stop here and inspect %s\n' "$DEV_MYSQL_DIR" >&2
  false
fi
```

Continue only after `MYSQL READY` appears. All later commands reuse this
`DEV_SOCKET`; do not replace it with the installed server's socket. The warehouse
also stays inside this directory, preserving any existing local warehouse file.
Passwords for the new project accounts are entered at hidden prompts. Step 2
creates the admin/developer passwords; step 3 creates the service password.
[Account policy](build-accounts.md) documents the exact grants.

## 2. Create accounts with both database scopes

On the fresh server, bootstrap the project administrator, then create the
developer in a separate invocation. **Both commands include both database names.**
The commands authorize schema scopes; they do not create either database.

```bash
python3 -B scripts/accounts.py --mysql "$MYSQL_BIN" --socket "$DEV_SOCKET" \
  --database "$ODS_DATABASE" --database "$REPORTING_DATABASE" --bootstrap-admin

python3 -B scripts/accounts.py --mysql "$MYSQL_BIN" --socket "$DEV_SOCKET" \
  --database "$ODS_DATABASE" --database "$REPORTING_DATABASE" --create-developer
```

The first command requests the root connection password: **press Enter** for the
fresh server initialized above. Then choose a new `vsm_admin` password. The
second command requests that admin password and a new
`vsm_developer` password. Admin receives the exact two scopes with GRANT OPTION;
developer receives the standard schema-owner policy for those scopes without
GRANT OPTION. Underscores are escaped rather than treated as wildcard matches.
Existing account names cause failure; passwords are never reset.

## 3. Build the ODS and provision the GUI service

Use the wrapper directly on the still-absent ODS. Do **not** first run `build.py`,
`--with-application-security`, or `--with-demo-accounts`: the wrapper owns that
build, and pre-created databases/roles make its collision checks refuse.

```bash
# Optional read-only check; this does not install anything.
python3 -B scripts/setup_gui.py --mysql "$MYSQL_BIN" --socket "$DEV_SOCKET" \
  --database "$ODS_DATABASE" -p --admin-password --plan

python3 -B scripts/setup_gui.py --mysql "$MYSQL_BIN" --socket "$DEV_SOCKET" \
  --database "$ODS_DATABASE" -p --admin-password --service-password
```

The installation requests existing developer/admin passwords, then a new
`shop_service` password and confirmation. Save that service password privately
for step 4. Expect `GUI SETUP SUCCESS` and a result containing 349 GUI rows,
33 EXECUTE grants, 57 delegation pairs and `postApplyPlan: noop`. The wrapper's
build runs 52 SQL assertions and validates the 282-object ODS contract; it then
provisions the exact GUI read profiles and resolves employee IDs by username.
It creates application roles and the service login, **not native demo-person
logins**. No manual metadata seed, delegation manifest or later activation is
required. [GUI setup internals](gui-metadata.md#automated-fresh-database-setup)
describe the verified policy.

Do not rerun setup to refresh data. An existing database or occupied project
principal causes refusal before the build. DDL/grants may survive a later failure;
retain partial state for inspection instead of deleting accounts or adding reset
flags. Existing installations use the [maintenance path](gui-metadata.md#existing-database-installation).

## 4. Configure and start the GUI against the same ODS

Use a fresh checkout/private web environment for this new GUI. If your checkout
already contains the installed GUI's `web/.env.local`, keep that file intact and
use a separate checkout for the new GUI rather than repointing the running one.
Install the web dependencies and create the private environment file only when
it is absent:

```bash
(cd web && npm ci)
test -f web/.env.local || cp web/.env.example web/.env.local
chmod 600 web/.env.local
```

Edit `web/.env.local` privately. Replace the template's database name with the
values below; do not leave `vehicle_service_maintenance` from `.env.example`.
Use the **same service password** chosen in step 3. Replace the password
placeholder and use dotenv quoting appropriate to the secret. Remove any stale
`MYSQL_SOCKET_PATH` line; the launch commands below pass the current `DEV_SOCKET`
directly as `MYSQL_SOCKET_PATH` instead of hardcoding a generated directory:

```dotenv
MYSQL_USER=shop_service
MYSQL_PASSWORD="REPLACE_WITH_THE_SERVICE_PASSWORD_FROM_STEP_3"
MYSQL_DATABASE=vsm_dev_operational
MYSQL_HOST=
MYSQL_PORT=
MYSQL_SSL_CA=
MYSQL_POOL_SIZE=5
```

`MYSQL_DATABASE=vsm_dev_operational` must equal `ODS_DATABASE` from step 1.
`MYSQL_PASSWORD` is the service credential, not the developer/admin credential.
Keep exactly the socket transport; a socket cannot be combined with TCP settings.
Setup does not read, write or repoint this environment file for you.

Complete the [authentication configuration](web-authentication.md#required-authentication-variables)
using your real OIDC provider, dedicated Redis 6.2+ session store, session key and
reviewed provider-subject-to-employee mappings. Use the IDs printed by GUI setup
or an authorized lookup in **this ODS**; do not assume fixture IDs. The
[Auth0 instructions](web-authentication.md#auth0-setup) own provider configuration,
callback/logout URLs and Redis/HTTPS details. SQL setup alone does not enable
browser login.

```bash
(cd web && MYSQL_SOCKET_PATH="$DEV_SOCKET" npm run auth:check)
(cd web && MYSQL_SOCKET_PATH="$DEV_SOCKET" npm run dev -- --experimental-https)
```

Open `https://localhost:3000/dashboard`, trust the development certificate and
sign in. `auth:check` validates configuration syntax, not connectivity or grants.
Restart Next.js after environment changes. For other transports and operational
settings, use the [web configuration reference](../web/README.md#configuration).
If starting through an IDE or another launcher, supply the same printed
`DEV_SOCKET` as its `MYSQL_SOCKET_PATH`; never substitute `/tmp/mysql.sock`.

## 5. Install the separate reporting database

Step 2 already authorized both admin and developer for this scope. No extra
grant, bootstrap, ODS rebuild or service reprovisioning belongs here:

```bash
python3 -B scripts/setup_reporting.py --mysql "$MYSQL_BIN" --socket "$DEV_SOCKET" \
  --database "$REPORTING_DATABASE"
```

Enter the existing developer password. Expect `REPORTING SETUP SUCCESS:
vsm_dev_reporting_dec6.AppointmentCounts (0 rows)` plus confirmation that financial
tables were installed. Fresh setup creates `AppointmentCounts`,
`QuarterlyFinancials` and `FinancialPublication`. The installer preflights
developer rights and creates the InnoDB report table from
[sql/reporting/setup.sql](../sql/reporting/setup.sql). It refuses an occupied
database, makes no grants and never modifies the ODS. For an existing installation
missing this scope, use [explicit scope authorization](build-accounts.md#existing-account-scope-authorization)
instead of repeating fresh account creation.

For an existing appointment reporting database, separately review/authorize the
additive financial DDL, then run this explicit extension instead of fresh setup:

```bash
python3 -B scripts/setup_reporting.py --mysql "$MYSQL_BIN" --socket "$DEV_SOCKET" \
  --database "$REPORTING_DATABASE" --add-financials
```

This creates only the two absent financial tables, changes no appointment rows
or grants, and refuses existing/partial financial setup. No installed database
is modified automatically by the sweep. Use the normal account authorization
process if the selected setup owner lacks the reporting scope; dedicated
publishers/readers require a separately approved grant plan.

## 6. Refresh the warehouse and report

### Appointment counts and MySQL publication

Run this command initially and after each new demo booking:

```bash
.venv-warehouse/bin/python -B scripts/refresh_warehouse.py \
  --mysql "$MYSQL_BIN" --socket "$DEV_SOCKET" \
  --ods-database "$ODS_DATABASE" --reporting-database "$REPORTING_DATABASE" \
  --warehouse "$WAREHOUSE_FILE"
```

The command separately prompts for the ODS and reporting passwords; both default
users are `vsm_developer`. It does not use `shop_service` or assume `MYSQL_PWD`.
For automation only, supply `VSM_WAREHOUSE_ODS_PASSWORD` and
`VSM_WAREHOUSE_REPORTING_PASSWORD` through a secret manager. All ODS data access
uses a read-only transaction. DuckDB holds one row per appointment, calculates
the date/status counts, and publishes a transactional MySQL reporting snapshot.

Keep the same warehouse file across refreshes; it records its source server UUID
and ODS name. Use a new file after rebuilding/changing the source. Add `--full`
to the same command for a complete reconciliation of updates/deletes. Default
incremental mode demonstrates sequential inserts only; see the
[watermark and recovery limits](warehouse-reporting.md#demo-limits).

### Intraday sweeps and financial publication

After reporting table installation, use this same command for both the initial
load/publication and every later sweep. A fresh file, or an appointment-only file,
initializes the current dimensional model directly; no separate initial loader
or migration flag is needed. Keep the same selected ODS, socket and file:

```bash
.venv-warehouse/bin/python -B scripts/sweep_warehouse.py \
  --mysql "$MYSQL_BIN" --socket "$DEV_SOCKET" \
  --ods-database "$ODS_DATABASE" --reporting-database "$REPORTING_DATABASE" \
  --warehouse "$WAREHOUSE_FILE"
```

Each run privately requests ODS/reporting credentials (default existing developer
for both). For unattended execution, use `--ods-password-file` and
`--reporting-password-file` with owner-only 0600/0400 files, or the existing
`VSM_WAREHOUSE_ODS_PASSWORD` / `VSM_WAREHOUSE_REPORTING_PASSWORD` secret variables.
Never put passwords in arguments. Add `--full` to the sweep command for a full
rebuild/rebaseline and publication using the same current model.

Before changing an installed warehouse, obtain approval for the exact change,
stop its writers and retain a closed-file backup. The internal model version is
2; older/incompatible or modified schemas are refused without changing their
data. There is no runtime compatibility, automatic migration, or reset mode.
Any incompatible file needs a separately reviewed data-preserving transition.
Existing appointment tables and unrelated schemas are preserved. See the
[implemented model and source gaps](warehouse-model.md) and
[warehouse ER diagram](warehouse-erd.md). Regions remain Unknown and actual labor
cost remains NULL, so total profit is unsupported.

The ODS is fully scanned in a consistent read-only snapshot; only changed target
rows are applied. The local checkpoint advances atomically with warehouse
changes. A zero-delta sweep still republishes financial aggregates, recovering
a previous publication failure without duplicating facts. Automatic periodic
execution is optional; see the [15-minute scheduling example](warehouse-sweeps.md#repeatable-scheduling).
The [change-source and recovery contract](warehouse-sweeps.md) explains
why source history IDs/timestamps are not used as commit-order watermarks and why
the model uses transactional relationship validation for related-row deltas.

### Offline full load (optional)

For extraction without MySQL publication, the existing offline command uses the
same current model. It is optional and is not a prerequisite for sweeps:

```bash
.venv-warehouse/bin/python -B scripts/load_warehouse.py \
  --mysql "$MYSQL_BIN" --socket "$DEV_SOCKET" \
  --ods-database "$ODS_DATABASE" --warehouse "$WAREHOUSE_FILE"
```

It privately requests the existing ODS developer password or reads
`VSM_WAREHOUSE_ODS_PASSWORD`; `--ods-user` selects an authorized reader. A full
load creates a new analytical generation. The next normal sweep detects it,
rebaselines safely and publishes. This command does not refresh the independent
appointment table or write any MySQL reporting rows.

## 7. Query the reporting database

The authoritative Power BI-style SELECT is
[sql/reporting/power_bi_pull.sql](../sql/reporting/power_bi_pull.sql), which selects
date, status, count and refresh timestamp from
`vsm_dev_reporting_dec6.AppointmentCounts`. Execute it with the developer password:

```bash
"$MYSQL_BIN" --no-defaults --protocol=SOCKET --socket="$DEV_SOCKET" \
  --user=vsm_developer --password < sql/reporting/power_bi_pull.sql

"$MYSQL_BIN" --no-defaults --protocol=SOCKET --socket="$DEV_SOCKET" \
  --user=vsm_developer --password --execute="SELECT COALESCE(SUM(AppointmentCount),0)
    AS TotalAppointments FROM vsm_dev_reporting_dec6.AppointmentCounts;"
```

The reporting database is the BI source; neither query reads the ODS or DuckDB.
If adapting database names, change the reporting SQL too. This prototype uses a
SQL pull rather than a configured Power BI connector.

### Dimensional warehouse queries

The dimensional queries can still run directly in DuckDB. The authoritative SQL is
[sql/warehouse/queries.sql](../sql/warehouse/queries.sql). From the repository root:

```bash
.venv-warehouse/bin/python -B - "$WAREHOUSE_FILE" <<'PY'
from pathlib import Path
import sys
import duckdb

with duckdb.connect(sys.argv[1], read_only=True) as warehouse:
    for statement in warehouse.extract_statements(Path('sql/warehouse/queries.sql').read_text()):
        result = warehouse.execute(statement)
        print([column[0] for column in result.description])
        print(result.fetchall())
PY
```

Invoice quarters use `InvoiceDate`; parts quarters use repair completion date.
The contextual quarterly view joins independently aggregated facts, so it does
not multiply invoice value by repairs or parts rows.

### Financial reporting queries

After a successful sweep, the authoritative MySQL financial pull is
[financial_power_bi_pull.sql](../sql/reporting/financial_power_bi_pull.sql):

```bash
"$MYSQL_BIN" --no-defaults --protocol=SOCKET --socket="$DEV_SOCKET" \
  --user=vsm_developer --password < sql/reporting/financial_power_bi_pull.sql
```

The first SELECT reads quarterly finalized invoice value and captured parts
cost/sales, with Unknown region and NULL actual labor cost. The second reads
publication revision/source-observation timestamps, including for an empty
snapshot. Both queries use only the separate reporting database. The SELECT's
parts spread is not total profit. The original appointment pull is unchanged.

## 8. Shut down the private server

Disable any optional scheduled sweeps before stopping this private server.
After the demo, stop the new GUI with Ctrl-C in its Terminal. From the original
server Terminal, send SIGTERM only to the process launched in step 1 and wait for
its graceful shutdown. The PID-file check ties the signal to this private data
directory; this does not stop a system MySQL service or need a SHUTDOWN grant.

```bash
if [ -f "$DEV_MYSQL_DIR/mysql.pid" ] &&
   [ "$(cat "$DEV_MYSQL_DIR/mysql.pid")" = "$DEV_MYSQL_PID" ]; then
  kill -TERM "$DEV_MYSQL_PID"
  wait "$DEV_MYSQL_PID"
  printf 'Private MySQL stopped; data and logs retained in %s\n' "$DEV_MYSQL_DIR"
else
  printf 'Private PID file is absent or mismatched; inspect %s before signaling anything.\n' \
    "$DEV_MYSQL_DIR" >&2
  false
fi
```

Shutdown retains this instance's data, logs and warehouse for inspection; do not
reinitialize that directory. A new rehearsal starts at step 1 with a new
`mktemp` directory and warehouse, while the installed instance stays intact.

## Demo checklist and verification

1. Finish steps 1–7 and record the initial report total and chosen date/status
   group. Untouched fixtures contain 16 appointments.
2. Book exactly one appointment through the existing GUI New appointment form
   as an authorized advisor/manager, using an available future UTC slot.
3. Repeat step 6, then step 7: `extracted_rows=1`; the total and the selected
   `(date, Scheduled)` count increase by one.
4. Repeat steps 6–7 again: `extracted_rows=0`; grouped counts stay the same.
   Refresh timestamps change because each run republishes the snapshot.

Verification results and reproducible regression commands are recorded in
[warehouse verification](warehouse-reporting.md#verification). The disposable
walkthrough executes the documented initialization, startup, real-connection
readiness and guarded shutdown blocks, confirms the effective server settings,
and checks both account scopes, GUI service configuration, reporting installation,
booking, all three refreshes and collision refusal. Live OIDC/Redis
configuration and a real browser/provider login remain external requirements.

## Alternative: native SQL demonstration only

This is a separate installation path on another fresh server, not a prerequisite
for step 3. After steps 1–2, **replace** GUI setup with:

```bash
python3 -B scripts/build.py --mysql "$MYSQL_BIN" --socket "$DEV_SOCKET" \
  --database "$ODS_DATABASE" -u vsm_developer -p --admin-password --with-demo-accounts
python3 -B scripts/demo.py --mysql "$MYSQL_BIN" --socket "$DEV_SOCKET" \
  --database "$ODS_DATABASE"
```

This creates the native fictional Amy/Ben/Mike logins used by the SQL demo, plus
the application roles. Those principals collide with a subsequent fresh GUI
setup on the same server. Schema-only and existing-security maintenance options
are described in [account/security policy](build-accounts.md#required-application-security-provisioning);
they are not extra steps in the complete GUI installation.
