# Existing-installation reporting reference

Use the [classroom walkthrough](installation.md#demonstrating-reporting-with-an-existing-installation)
for the live presentation. This reference retains the detailed preparation,
validation, recovery guidance and integration demonstrations. Step numbers below
belong to this reference, not to the classroom walkthrough.

Complete the read-only checks before class, especially warehouse selection/schema
validation (step 2) and financial publication consistency (step 6). Stop on any
failed check. The optional write demonstrations require separate approval for
their exact targets; copying a command from this reference does not authorize it.


Run from the repository root, using the existing Python environment with DuckDB
installed (`.venv-warehouse/bin/python` below; substitute its actual path if needed).
Do not repeat the [fresh installation or private-server shutdown sequence](installation.md#1-prepare-a-fresh-server-and-tools).

| Steps | Effect |
| --- | --- |
| 1–6 | Read-only inspection of the existing server, ODS, warehouse and reporting database |
| 7–8 | **Optional writes:** refresh the existing DuckDB file and replace MySQL reporting snapshots; require approval and a closed-file backup |
| 9 | **Isolated writes only:** demonstrate source changes using newly created disposable test servers/files |

### 1. Identify the existing server and socket — read-only

Inspect the running processes and, where `lsof` is available, their Unix sockets:

```bash
command -v mysql
ps -ax -o pid=,command= | rg '[m]ysqld|[r]efresh_warehouse.py|[s]weep_warehouse.py'
lsof -nP -a -U -c mysqld

# Display only non-secret GUI settings, if this file exists.
if [ -f web/.env.local ]; then
  rg -n '^(MYSQL_SOCKET_PATH|MYSQL_DATABASE)=' web/.env.local
fi
```

Match the intended process's `--socket` and `--datadir` arguments with the
installation's launch configuration. The GUI may receive `MYSQL_SOCKET_PATH`
from its launcher instead of `.env.local`. A running refresh/sweep command or its
saved launch configuration identifies the selected warehouse path. Do not assume
`/tmp/mysql.sock`, choose the first socket/file found, or source the GUI environment
file. Keep credentials private. The connection check in step 3 confirms which
server the selected socket actually reaches.

### 2. Locate and verify the existing warehouse — read-only

Complete these checks before the reporting verification commands in steps 3–6.
Use the same Terminal throughout so the variables remain available. None of the
commands in this step initializes a database or runs an ETL script.

#### Find candidate files on macOS

From the repository root, search this checkout, common project locations and
`/private/tmp` (the physical location behind macOS `/tmp`):

```bash
for search_root in "$PWD" "$HOME/Developer" "$HOME/Projects" "$HOME/projects" \
                   "$HOME/src" "$HOME/Documents" "$HOME/Desktop" /private/tmp; do
  if [ -d "$search_root" ]; then
    find "$search_root" -type f -name 'appointments.duckdb' -print
  fi
done | sort -u
```

The output contains absolute candidate paths, including the default
`warehouse/appointments.duckdb` in a checkout and retained private-server files
such as `/private/tmp/vsm-dec6.A1b2C3/appointments.duckdb`. The latter is an example,
not a path to reuse. If the project is elsewhere, search that actual directory too.
For a broader search of your home directory:

```bash
find "$HOME" -type f -name 'appointments.duckdb' -print
```

Keep any `Permission denied` / `Operation not permitted` messages visible: they
mean those directories were not searched. Do not use `sudo` or change permissions;
consult the installation's saved launch configuration or its owner for inaccessible
locations. A custom `--warehouse` filename will not match this search; inspect its
recorded path directly.

If several files appear, compare their parent directories with the intended
server's `--datadir`, the original launch configuration and any saved
`--warehouse` argument. Temporary test servers, old rehearsals and other checkouts
can all have identically named files. File size, modification time and being first
in the list do **not** establish ownership. Check each plausible candidate's
recorded source identity below. If multiple files match the same ODS, use the
configured warehouse path and, for financial reporting, the instance/generation
comparison in step 6 to distinguish them; source identity alone cannot distinguish
copies. Do not proceed with an ambiguous selection.

If no file is found, check the original installation/refresh configuration and
ask its owner for the existing warehouse or an approved recovery location. A
server directory under `/private/tmp` may have been removed. Stop the warehouse
portion of the demonstration until the file is located or recovery is separately
reviewed. Do not create an empty file, run a loader/refresh, or repeat fresh setup
to make this check pass.

#### Set the five targets and check the Python environment

Set `MYSQL_BIN` to the existing client executable and `DEV_SOCKET` to the socket
identified in step 1. Use the actual existing database names; the refresh scripts
require separate lowercase names and a reporting name starting with
`vsm_dev_reporting_`. These variables do not alter the GUI configuration.

```bash
MYSQL_BIN=/usr/local/mysql/bin/mysql
DEV_SOCKET=/absolute/path/to/existing/mysql.sock
ODS_DATABASE=vsm_dev_operational
REPORTING_DATABASE=vsm_dev_reporting_dec6

# Paste ONE absolute path printed by find, without surrounding quotes or escapes.
# read assigns that exact path to WAREHOUSE_FILE, including any spaces.
printf 'Existing warehouse absolute path: '
IFS= read -r WAREHOUSE_FILE

.venv-warehouse/bin/python -B -c \
  'import sys, duckdb; print(sys.executable); print(sys.version); print("DuckDB", duckdb.__version__); sys.exit(0 if sys.version_info >= (3, 11) else 1)'
```

Use the existing warehouse interpreter, not an unrelated system Python. The
repository requires Python 3.11+ and pins `duckdb==2.0.1` in
[`requirements-warehouse.txt`](../requirements-warehouse.txt). If the interpreter
is elsewhere, substitute its actual path in every command below. Stop if it is
missing, cannot import DuckDB, or has a different dependency version; resolve the
environment separately before continuing.

Print and validate all five values before connecting. This checks the executable,
Unix socket, database-name rules, and an existing readable absolute file path:

```bash
.venv-warehouse/bin/python -B - "$MYSQL_BIN" "$DEV_SOCKET" \
  "$ODS_DATABASE" "$REPORTING_DATABASE" "$WAREHOUSE_FILE" <<'PY'
import os
from pathlib import Path
import re
import stat
import sys

mysql, socket, ods, reporting, filename = sys.argv[1:]
for name, value in zip(
    ('MYSQL_BIN', 'DEV_SOCKET', 'ODS_DATABASE', 'REPORTING_DATABASE', 'WAREHOUSE_FILE'),
    sys.argv[1:],
):
    print(f'{name}={value}')
if not (Path(mysql).is_file() and os.access(mysql, os.X_OK)):
    raise SystemExit('STOP: MYSQL_BIN must identify an existing executable')
if not stat.S_ISSOCK(Path(socket).stat().st_mode):
    raise SystemExit('STOP: DEV_SOCKET must identify an existing Unix socket')
if not all(re.fullmatch(r'[a-z][a-z0-9_]{0,63}', name) for name in (ods, reporting)):
    raise SystemExit('STOP: database names must be lowercase SQL identifiers')
if ods == reporting or not reporting.startswith('vsm_dev_reporting_'):
    raise SystemExit('STOP: select a separate vsm_dev_reporting_* reporting database')
path = Path(filename)
if not (path.is_absolute() and path.is_file() and os.access(path, os.R_OK)):
    raise SystemExit('STOP: WAREHOUSE_FILE must be an existing readable absolute file path')
print('Target paths and names checked; confirm they are the intended installation.')
PY
```

Stop on any error, including a missing socket. A socket file alone does not prove
which server it reaches; the next command verifies the live ODS identity.

#### Verify DuckDB schema and source ownership

Read the intended MySQL ODS's server UUID and selected database name into a shell
variable. Enter the existing developer password at the hidden prompt, or use an
already-authorized reader for `--user`; do not use the GUI service password:

```bash
ODS_IDENTITY=$("$MYSQL_BIN" --no-defaults --no-login-paths --protocol=SOCKET \
  --socket="$DEV_SOCKET" --user=vsm_developer --password \
  --database="$ODS_DATABASE" --batch --raw --skip-column-names \
  --execute="SELECT JSON_OBJECT('server_uuid', @@server_uuid, 'database', DATABASE());")
printf 'Live ODS identity: %s\n' "$ODS_IDENTITY"
```

Stop if the MySQL command fails. Confirm this is the intended server/database
using the installation records and step 1; matching a warehouse to an accidentally
selected server would not identify the intended ODS.

Open the selected file with **`read_only=True`**, which refuses a missing file
instead of creating one. This standalone check uses the repository's current
appointment tables and optional version-2 dimensional schema; it runs only SELECTs:

```bash
.venv-warehouse/bin/python -B - "$WAREHOUSE_FILE" "$ODS_IDENTITY" <<'PY'
import json
from pathlib import Path
import sys
import duckdb

path = Path(sys.argv[1])
expected_source = json.loads(sys.argv[2])
if not (path.is_absolute() and path.is_file()):
    raise SystemExit('STOP: select an existing absolute warehouse file path')
with duckdb.connect(str(path), read_only=True) as warehouse:
    print('DuckDB opened read-only:', path)
    required_columns = {
        'WarehouseSource': {'Singleton': 'INTEGER', 'Identity': 'VARCHAR'},
        'ServiceAppointment': {'AppointmentID': 'BIGINT',
                               'AppointmentDateTime': 'TIMESTAMP', 'Status': 'VARCHAR'},
    }
    for table, required in required_columns.items():
        columns = dict(warehouse.execute(
            'SELECT column_name, data_type FROM information_schema.columns '
            'WHERE table_catalog=current_database() AND table_schema=? AND table_name=?',
            ['main', table],
        ).fetchall())
        if any(columns.get(name) != kind for name, kind in required.items()):
            raise SystemExit(f'STOP: missing or incompatible main.{table} columns')
    bindings = warehouse.execute('SELECT Singleton, Identity FROM main.WarehouseSource').fetchall()
    if len(bindings) != 1 or bindings[0][0] != 1:
        raise SystemExit('STOP: expected exactly one WarehouseSource row with Singleton=1')
    source = json.loads(bindings[0][1])
    print('Recorded warehouse source:', source)
    if source != expected_source:
        raise SystemExit('STOP: warehouse source UUID/database does not match the selected MySQL ODS')
    print('Appointment rows:', warehouse.execute(
        'SELECT COUNT(*) FROM main.ServiceAppointment').fetchone()[0])
    schemas = {row[0] for row in warehouse.execute(
        'SELECT schema_name FROM information_schema.schemata '
        'WHERE catalog_name=current_database()').fetchall()}
    if 'analytics' in schemas:
        required = {'LoadState', 'DimDate', 'DimRegion', 'DimPart', 'DimAppointment',
                    'FactInvoice', 'FactRepair', 'FactPartsUsage',
                    'QuarterlyInvoiceRevenue', 'QuarterlyPartsActivity', 'QuarterlyActivity'}
        actual = {row[0] for row in warehouse.execute(
            'SELECT table_name FROM information_schema.tables '
            "WHERE table_catalog=current_database() AND table_schema='analytics'").fetchall()}
        if not required <= actual:
            raise SystemExit(f'STOP: missing analytics objects: {sorted(required - actual)}')
        states = warehouse.execute(
            'SELECT Singleton, SchemaVersion, SourceServerUUID, SourceDatabase, LoadID, '
            'SnapshotStartedUTC, SnapshotFinishedUTC FROM analytics.LoadState').fetchall()
        if len(states) != 1 or states[0][:4] != (
            1, 2, expected_source['server_uuid'], expected_source['database']
        ):
            raise SystemExit('STOP: analytics.LoadState version/source does not match the current model/ODS')
        print('Version-2 load state (singleton, version, UUID, ODS, load ID, snapshot times):', states[0])
        if 'etl' in schemas:
            checkpoints = warehouse.execute(
                'SELECT Singleton, Version, InstanceID, Revision, GenerationLoadID '
                'FROM etl.SweepState').fetchall()
            if len(checkpoints) != 1 or checkpoints[0][:2] != (1, 1):
                raise SystemExit('STOP: missing or incompatible sweep checkpoint')
            print('Sweep checkpoint (singleton, version, instance, revision, generation):', checkpoints[0])
            if checkpoints[0][4] != states[0][4]:
                print('Checkpoint generation differs from LoadID; preserve this state for recovery review.')
        else:
            print('No sweep checkpoint: financial publication is not verified; see step 6.')
    else:
        if 'etl' in schemas:
            raise SystemExit('STOP: sweep checkpoint exists without the analytics schema')
        print('Appointment-only warehouse: skip financial warehouse checks in steps 5–6.')
    print('Warehouse schema/source checks passed. Publication consistency is checked in steps 4–6.')
PY
```

A successful read-only open and these queries confirm a readable DuckDB database
with the expected warehouse objects and source metadata; they are not a full
integrity/recovery audit. If the file is invalid, a table/column is absent, JSON
is malformed, or a source UUID/database differs, stop and retain the file unchanged.
Check another candidate by repeating the path assignment and checks. Do not edit
`WarehouseSource` or `LoadState`, rename a different warehouse into place, migrate,
or run ETL to force a match. If none matches, have the installation owner review
the configuration or recovery separately. A rebuilt MySQL server can have the
same database name but a different UUID and requires separate recovery planning.

If DuckDB reports a lock conflict, coordinate with the active writer's owner and
retry when it has closed the file; do not delete lock/WAL files or change access
mode. For files sharing the same source binding, compare the printed load/sweep
identifiers with the MySQL financial publication in step 6 before choosing the
configured file. Proceed only after the path, live source identity and appropriate
schema checks succeed.

### 3. Confirm server identity and both databases — read-only

Use the existing developer password at each hidden prompt, or substitute an
already-authorized reader for `--user`. Do not use the GUI service password.

```bash
"$MYSQL_BIN" --no-defaults --no-login-paths --protocol=SOCKET \
  --socket="$DEV_SOCKET" --user=vsm_developer --password --table --execute="
  SELECT @@server_uuid AS ServerUUID, @@socket AS ServerSocket,
         @@datadir AS DataDirectory, @@version AS MySQLVersion,
         USER() AS LoginSession, CURRENT_USER() AS AuthenticatedAccount;"

"$MYSQL_BIN" --no-defaults --no-login-paths --protocol=SOCKET \
  --socket="$DEV_SOCKET" --user=vsm_developer --password \
  --database="$ODS_DATABASE" --table --execute="
  START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY;
  SELECT DATABASE() AS OperationalDatabase;
  SELECT COUNT(*) AS Appointments, MAX(AppointmentID) AS HighestAppointmentID
    FROM ServiceAppointment;
  COMMIT;"

"$MYSQL_BIN" --no-defaults --no-login-paths --protocol=SOCKET \
  --socket="$DEV_SOCKET" --user=vsm_developer --password \
  --database="$REPORTING_DATABASE" --table --execute="
  START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY;
  SELECT DATABASE() AS ReportingDatabase;
  SELECT TABLE_NAME, ENGINE FROM information_schema.TABLES
    WHERE TABLE_SCHEMA=DATABASE()
      AND TABLE_NAME IN ('AppointmentCounts','QuarterlyFinancials','FinancialPublication')
    ORDER BY TABLE_NAME;
  COMMIT;"
```

Confirm the UUID/data directory identify the intended server and both selected
database names are correct. The reporting check should list all three InnoDB
tables. A missing database/table or access denial is a reason to stop and inspect
the installation, not to run setup, account creation, grants or `--add-financials`.

### 4. Display existing appointment reports — read-only

These SELECTs match [the appointment pull](../sql/reporting/power_bi_pull.sql),
but use the selected database instead of its hardcoded sample name:

```bash
"$MYSQL_BIN" --no-defaults --no-login-paths --protocol=SOCKET \
  --socket="$DEV_SOCKET" --user=vsm_developer --password \
  --database="$REPORTING_DATABASE" --table --execute="
  START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY;
  SELECT AppointmentDate, Status, AppointmentCount, RefreshedAtUTC
    FROM AppointmentCounts ORDER BY AppointmentDate, Status;
  SELECT COALESCE(SUM(AppointmentCount),0) AS TotalAppointments FROM AppointmentCounts;
  COMMIT;"
```

Inspect the same warehouse file without creating it or opening a writer:

```bash
.venv-warehouse/bin/python -B - "$WAREHOUSE_FILE" <<'PY'
import sys
import duckdb

with duckdb.connect(sys.argv[1], read_only=True) as warehouse:
    print("Source binding:", warehouse.execute(
        'SELECT Identity FROM main.WarehouseSource WHERE Singleton=1').fetchall())
    print("Rows / distinct IDs:", warehouse.execute(
        'SELECT COUNT(*), COUNT(DISTINCT AppointmentID) FROM main.ServiceAppointment').fetchone())
    print("Date / status / count:")
    for row in warehouse.execute('SELECT CAST(AppointmentDateTime AS DATE), Status, COUNT(*) '
                                'FROM main.ServiceAppointment GROUP BY 1,2 ORDER BY 1,2').fetchall():
        print(row)
PY
```

Confirm the source JSON's `server_uuid`/`database` match step 3 and `ODS_DATABASE`.
Warehouse row and distinct-ID counts should agree; its grouped counts should
match `AppointmentCounts` after a successful appointment publication. Existing
totals need not be the fixture total of 16. Coordinate with active DuckDB writers;
a read-only open can fail while another process holds the file.

### 5. Display existing quarterly financial reports — read-only

These columns match [the financial pull](../sql/reporting/financial_power_bi_pull.sql):

```bash
"$MYSQL_BIN" --no-defaults --no-login-paths --protocol=SOCKET \
  --socket="$DEV_SOCKET" --user=vsm_developer --password \
  --database="$REPORTING_DATABASE" --table --execute="
  START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY;
  SELECT CalendarYear, CalendarQuarter, RegionCode, RegionName, InvoiceCount,
         FinalizedInvoiceValue, PartsUsageCount, CapturedPartsCost, CapturedPartsSalesValue,
         CapturedPartsSalesValue-CapturedPartsCost AS CapturedPartsSpread,
         ActualLaborCost, WarehouseRevision, PublishedUTC
    FROM QuarterlyFinancials ORDER BY QuarterKey, RegionKey;
  COMMIT;"
```

Display the existing DuckDB quarterly views and fact counts:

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
    for table, key in [('FactInvoice', 'InvoiceID'), ('FactRepair', 'RepairID'),
                       ('FactPartsUsage', 'PartsUsageID')]:
        print(table, warehouse.execute(
            f'SELECT COUNT(*), COUNT(DISTINCT {key}) FROM analytics.{table}').fetchone())
PY
```

The two counts for each fact should agree. Invoice quarters use `InvoiceDate`;
parts activity uses repair completion date. Unknown region and NULL actual labor
cost are intentional; captured parts spread is not total profit. If `analytics`
is absent, the file is appointment-only: report that financial reporting is not
initialized rather than running a loader during this read-only demonstration.

### 6. Verify existing financial publication metadata — read-only

```bash
"$MYSQL_BIN" --no-defaults --no-login-paths --protocol=SOCKET \
  --socket="$DEV_SOCKET" --user=vsm_developer --password \
  --database="$REPORTING_DATABASE" --table --execute="
  START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY;
  SELECT Singleton, WarehouseInstanceID, SourceServerUUID, SourceDatabase, Revision,
         WarehouseGenerationID, PayloadHash, SourceSnapshotStartedUTC,
         SourceSnapshotFinishedUTC, PublishedUTC FROM FinancialPublication;
  SELECT COUNT(*) AS QuarterlyRows, MIN(WarehouseRevision) AS MinRevision,
         MAX(WarehouseRevision) AS MaxRevision FROM QuarterlyFinancials;
  COMMIT;"

.venv-warehouse/bin/python -B - "$WAREHOUSE_FILE" <<'PY'
import sys
import duckdb

with duckdb.connect(sys.argv[1], read_only=True) as warehouse:
    for query in [
        'SELECT SchemaVersion, SourceServerUUID, SourceDatabase, LoadID, '
        'SnapshotStartedUTC, SnapshotFinishedUTC FROM analytics.LoadState',
        'SELECT InstanceID, Revision, GenerationLoadID, SnapshotStartedUTC, '
        'SnapshotFinishedUTC FROM etl.SweepState WHERE Singleton=1',
    ]:
        result = warehouse.execute(query)
        print([column[0] for column in result.description])
        print(result.fetchall())
PY
```

A successful financial publication has one `Singleton=1` row, even if there are
zero quarterly rows. No metadata row means no recorded successful publication;
an empty report alone does not prove a successful refresh. Check:

- `SourceServerUUID` matches the selected MySQL server; `SourceDatabase` matches the ODS.
- `WarehouseInstanceID` matches `etl.SweepState.InstanceID`; revisions match after publication.
- `WarehouseGenerationID`, `GenerationLoadID` and `analytics.LoadState.LoadID` match.
- Nonempty quarterly rows carry the publication's revision; timestamps describe its source observation/publication, not continuous live synchronization.

Different revisions can indicate a warehouse commit whose publication has not
completed. Preserve and report that state during a read-only demo. An incompatible
schema or another warehouse's publication requires separate recovery review.
Appointment and financial reports have independent snapshot times.

### 7. Optional appointment refresh and financial sweep — WRITES

**Do not run these for a read-only demonstration.** After approval for these exact
targets, coordinate an exclusive maintenance window and retain a closed-file
warehouse backup plus the reporting database's normal backup. Keep the same ODS,
server UUID and warehouse instance. Require an already initialized current
financial model (`SchemaVersion=2`) and checkpoint whose `GenerationLoadID` equals
the current `LoadID`; otherwise a normal sweep can initialize/rebaseline the model.
Resolve that separately instead of using this no-rebuild procedure.

```bash
# WRITES DuckDB main appointment rows and MySQL AppointmentCounts; reads ODS only.
.venv-warehouse/bin/python -B scripts/refresh_warehouse.py \
  --mysql "$MYSQL_BIN" --socket "$DEV_SOCKET" \
  --ods-database "$ODS_DATABASE" --reporting-database "$REPORTING_DATABASE" \
  --warehouse "$WAREHOUSE_FILE"

# WRITES DuckDB analytics/etl and MySQL quarterly rows/publication metadata; reads ODS only.
.venv-warehouse/bin/python -B scripts/sweep_warehouse.py \
  --mysql "$MYSQL_BIN" --socket "$DEV_SOCKET" \
  --ods-database "$ODS_DATABASE" --reporting-database "$REPORTING_DATABASE" \
  --warehouse "$WAREHOUSE_FILE"
```

Without configured secret inputs, both commands prompt separately for existing
ODS/reporting credentials and default to `vsm_developer`; use
`--ods-user`/`--reporting-user` for already-authorized runtime
accounts. They do not use the GUI's dotenv/service credentials. The sweep also
accepts the [private password-file flags in the fresh guide](installation.md#intraday-sweeps-and-financial-publication);
the appointment refresh does not accept those flags. Neither command has a dry-run
flag. Do not add `--full`, run a loader, rebuild, migrate or grant privileges here.

The appointment default reads only IDs above its existing watermark: it does not
reconcile old status edits/deletes or lower IDs committed late. Financial sweeps
scan the ODS snapshot and apply changed/deleted rows. Each pipeline publishes
only its own reporting tables. See [appointment limits](warehouse-reporting.md#demo-limits)
and [financial recovery](warehouse-sweeps.md#reporting-snapshot-and-recovery).

### 8. Demonstrate a second refresh without duplicate report data — optional WRITES

Use only after the writes in step 7 are approved. During a quiet period with no
source changes or other refresh writers, capture business rows **after the first
successful refresh/sweep**. This helper only SELECTs reporting data and writes
local comparison files, not databases:

```bash
REPORT_DEMO_DIR=$(mktemp -d /tmp/vsm-report-demo.XXXXXX)
capture_reporting_rows() {
  "$MYSQL_BIN" --no-defaults --no-login-paths --protocol=SOCKET \
    --socket="$DEV_SOCKET" --user=vsm_developer --password \
    --database="$REPORTING_DATABASE" --batch --raw --skip-column-names --execute="
    START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY;
    SELECT 'appointments', AppointmentDate, Status, AppointmentCount
      FROM AppointmentCounts ORDER BY AppointmentDate, Status;
    SELECT 'financials', QuarterKey, RegionKey, InvoiceCount, FinalizedInvoiceValue,
           PartsUsageCount, CapturedPartsCost, CapturedPartsSalesValue, ActualLaborCost,
           WarehouseRevision FROM QuarterlyFinancials ORDER BY QuarterKey, RegionKey;
    SELECT 'publication', SourceServerUUID, SourceDatabase, WarehouseInstanceID,
           Revision, WarehouseGenerationID, PayloadHash FROM FinancialPublication;
    COMMIT;" > "$1"
}
capture_reporting_rows "$REPORT_DEMO_DIR/first.tsv"
```

Stop if the capture fails. Run a second refresh/sweep with the same targets, then
capture and compare again. The first two commands below **write**; the final two
only capture/compare report rows:

```bash
# WRITES the existing DuckDB appointment table and MySQL AppointmentCounts.
.venv-warehouse/bin/python -B scripts/refresh_warehouse.py \
  --mysql "$MYSQL_BIN" --socket "$DEV_SOCKET" \
  --ods-database "$ODS_DATABASE" --reporting-database "$REPORTING_DATABASE" \
  --warehouse "$WAREHOUSE_FILE"

# WRITES the existing DuckDB analytics/etl schemas and MySQL financial snapshots.
.venv-warehouse/bin/python -B scripts/sweep_warehouse.py \
  --mysql "$MYSQL_BIN" --socket "$DEV_SOCKET" \
  --ods-database "$ODS_DATABASE" --reporting-database "$REPORTING_DATABASE" \
  --warehouse "$WAREHOUSE_FILE"

capture_reporting_rows "$REPORT_DEMO_DIR/second.tsv"
diff -u "$REPORT_DEMO_DIR/first.tsv" "$REPORT_DEMO_DIR/second.tsv"
```

After successful captures, no diff means grouped counts, financial measures,
revision and payload hash stayed unchanged. Rerun the read-only warehouse/count
checks in steps 4–6 too. Expect appointment `extracted_rows=0`, unchanged
`warehouse_rows`/watermark; financial `source_changed=0`, `source_deleted=0`,
`warehouse_delta={}` and unchanged revision. `source_scanned` can still be nonzero.
Refresh/publication timestamps may advance because both commands republish even
without deltas; those timestamps are deliberately excluded from the comparison.
Real ODS changes can legitimately change totals and are not evidence of duplication.

### 9. Demonstrate changed reporting data in an isolated environment

To show new bookings, invoice finalization or parts consumption without changing
the existing installation, use the repository's disposable demonstrations below.
**These tests build and write only their own temporary instances.** They start
separate socket-only MySQL servers under `/tmp/vsm-tests-*`, use generated test
credentials, and remove their test databases/files afterwards. They do not use
`DEV_SOCKET`, `ODS_DATABASE`, `REPORTING_DATABASE`, `WAREHOUSE_FILE` or `web/.env.local`.
`MYSQL_BIN`/`MYSQLD_BIN` select executables, not an existing instance/data directory.

```bash
# WRITES disposable test databases/warehouses; does not use the installed targets.
PYTHONPATH=tests MYSQL_BIN="$MYSQL_BIN" MYSQLD_BIN=/usr/local/mysql/bin/mysqld \
  .venv-warehouse/bin/python -B -m unittest -v \
  test_warehouse_reporting.WarehouseReportingDemoTest.test_three_refresh_demo_and_publication_recovery \
  test_warehouse_sweeps.FinancialSweepIntegrationTests.test_initial_later_transitions_noop_publication_failure_retry_and_appointments
```

Set `MYSQLD_BIN` to the installed server executable if different. The appointment
test demonstrates fixture counts `16 → 17 → 17` using the same booking procedure
as the GUI, then checks rollback/retry. The financial test prints fixture totals
`491.94/221.50/526.84 → 612.90/230.50/546.82` (invoice value / captured cost / captured
sales), verifies a no-op sweep, and exercises publication failure/recovery. These
are isolated fixture expectations, not promises about the existing installation.
