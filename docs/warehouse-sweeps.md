# Intraday warehouse sweeps and financial publication

Commit-safe snapshot-diff sweeps publish the existing quarterly metrics to the
separate MySQL reporting database. One command creates the current warehouse and
publishes on its first run, then applies deltas and republishes on later runs. The
[optional offline full loader](installation.md#offline-full-load-optional), appointment refresh, dimensional
grains and metric definitions remain supported. Installation owns the
[sweep commands](installation.md#intraday-sweeps-and-financial-publication) and
[reporting SELECTs](installation.md#financial-reporting-queries).

## Change source decision

`TemporalEvent` and the seven entities' history tables record updates/deletes
transactionally. However, `sp_BeginTemporalEvent` allocates `EventID` and captures
`EventTimestamp` before the enclosing business transaction commits. Histories'
IDs and observation clocks have the same issue. A lower ID/earlier timestamp can
become visible after a higher value has already been swept. A fixed timestamp
overlap cannot guarantee correctness for arbitrarily long transactions. Creation
timestamps also miss later invoice finalization and repair completion entirely.

For change detection in this small project, no separate ODS change log is necessary: each sweep reads all
eight supported source projections and independent reconciliation totals in one
InnoDB REPEATABLE READ, consistent, read-only snapshot. It compares every current
primary key and payload with the last committed baseline. New/changed payloads
and missing keys define the delta, including deletions. No ID or clock is treated
as a source high-water mark. A transaction invisible now will be seen on the next
scan regardless of its IDs; only committed states enter a sweep.

This is **incremental warehouse application with full source scanning**, not
selective log-based extraction. A no-change sweep still physically reads source
rows but reports `source_changed=0` and `source_deleted=0`. Transient states that
are both created and removed between sweeps are not an event history; the model
represents current eligible facts, matching a full load.

For future selective extraction at larger scale, the smallest source-schema
change is none if reviewed row-binlog CDC is available: configure the server and
least-privilege CDC access, establish a consistent initial snapshot/committed
resume position, and persist applied CDC positions with warehouse changes.
Those server/grant changes need separate authorization. The private installation
guide intentionally disables binary logging, so it does not currently provide
CDC. An alternative producer-maintained transactional outbox would require
approved ODS objects/procedure/history changes and an acknowledgement/processed
event ledger, not `MAX(EventID)`. Neither source change is made here.

## Current model and transaction boundaries

There is one supported model, defined in [schema.sql](../sql/warehouse/schema.sql).
Fresh full loads and first sweeps create it directly; ordinary and `--full`
sweeps use the same model. The internal version is 3 to detect incompatible
files, not to offer a choice of models. Natural keys, unique constraints, decimal
types, CHECKs and quarterly views remain enforced. DuckDB 2.0.1 cannot
delete certain parent/child FK rows atomically even after the child is deleted in
the same transaction. Therefore cross-table relationships are validated explicitly
inside the managed transaction. PK/UNIQUE/
CHECK constraints remain physical. Direct unmanaged SQL writes are unsupported.

Both loaders refuse older/incompatible versions or modified analytical schemas
without changing their data. Unrecognized/modified ETL state also fails closed.
There is no runtime migration switch or legacy model path. Before modifying an
installed file, obtain approval for the exact transition, stop its writers and
retain a closed-file backup. Any needed transition must preserve every stored
business row and source binding; it is separate from the normal setup/sweep
workflow. Appointment-only files can be extended directly, preserving their
existing rows and unrelated schemas. There is no force/CASCADE path.

The checkpoint lives in a separate `etl` schema:

| Table | Purpose |
| --- | --- |
| `etl.SourceRows` | One `(SourceTable, SourceKey, Payload)` per projected source row, including currently ineligible drafts/open repairs |
| `etl.SweepState` | One versioned checkpoint: warehouse instance UUID, local revision, analytical generation UUID, baseline digest and source snapshot clocks |

The revision is a **local successful-application counter**, not a source commit
sequence. A baseline digest covers all persisted source payloads. Unknown schema
or baseline modifications cause refusal instead of silently resetting it.

For an ordinary changed sweep, the existing full transformation builds a typed
candidate in memory. Comparing the candidate to the warehouse determines actual
dimension/fact row inserts, updates and removals. Only those differing rows are
written to the real file. Consequently repair status/date changes propagate to
usage eligibility/date roles, invoice finalization creates its header fact,
vehicle ownership changes update appointment context, and part-label resolution
updates related dimension keys. Region resolution/reassignment restates all
appointment-related facts; expense corrections update the existing repair fact
and completion-quarter aggregate. Reference definitions are included in the
source baseline. Captured usage prices never come from today's
catalog prices. All facts are reconciled to the same source snapshot before
commit. This also handles administrative eligibility corrections and deletions,
although finalized source invoices are normally immutable through business APIs.

Target row deltas, metadata, the complete source baseline and the new checkpoint
commit together. A failure after writing facts or even the new checkpoint rolls
back everything. An unchanged sweep does not advance the revision or rewrite
business rows. The DuckDB writer lock is held through extraction and publication;
a competing invocation fails rather than applying an older overlapping snapshot.

`--full` performs an intentional complete rebuild and baseline reset inside
the same transaction. The optional offline `load_warehouse.py` command uses the
same model. It creates a new analytical generation; the next sweep detects
the generation change and safely rebaselines rather than using stale cached
payloads. Its local revision remains monotonic. Facts' `LoadID` denotes the
current analytical generation; `etl.SweepState.Revision` identifies successive
applied projections within it. Neither snapshot clock is an incremental watermark.

The source scan and candidate transformation remain O(source size), buffered in
memory. This is intended for the school project's intraday prototype, not a claim
of production-scale CDC or delta-only source I/O.

## Reporting snapshot and recovery

Fresh `setup_reporting.py` creates the original appointment table plus
`QuarterlyFinancials` and `FinancialPublication`. For an already installed
appointment reporting database, the separately authorized `--add-financials`
mode adds only these two absent tables. It refuses occupied/partial financial
setup and never drops/replays the appointment table or changes grants. No DDL
runs in a sweep. Existing setup owners already authorized for the selected
reporting schema need no additional grants; dedicated publishers need SELECT,
INSERT and DELETE on the two new tables, provisioned through a separately
reviewed permissions change. BI readers need SELECT only.

`QuarterlyFinancials` has one row per `(QuarterKey, RegionKey)` and exact
`DECIMAL(38,2)` monetary columns. It reads the existing DuckDB `QuarterlyActivity`
view, which aggregates invoice, repair and usage facts independently before joining.
Invoice quarters use `InvoiceDate`; parts and labor use repair completion date.
No invoice amount is multiplied by repair/usage joins. All facts inherit the
approved appointment service region; missing geography maps to Unknown.
`ActualLaborCost` uses recorded internal repair expenses. `CompletedRepairCount`
and `MissingLaborCostCount` expose coverage; any missing repair cost suppresses
aggregate labor cost and `ActivityContribution`. Otherwise that contribution is
invoice value minus parts cost minus labor expense, with no additional parts
sales revenue. It is mixed-event-date activity, not net profit or a matched
income statement. Tax/discount and currency metadata gaps
documented in the [metric contract](warehouse-model.md) still apply.

Publication is a separate MySQL InnoDB transaction: lock/check publication
ownership, DELETE the previous quarterly rows, insert the complete new
aggregate, replace publication metadata, then COMMIT. Readers see the old or new
complete financial snapshot. Stale groups disappear. No TRUNCATE or implicit DDL
commit is involved. The singleton metadata row records a successful publication
even for an empty financial snapshot.

The reporting snapshot binds to the warehouse instance UUID and source UUID/
database. A different file/instance cannot silently take over, and lower revisions
or conflicting payloads for the same revision are refused. The reporting
advisory lock serializes cooperating financial publishers. An old backup restored
behind an already published revision or a lost/replaced warehouse instance needs
explicit recovery review; there is no automatic ownership reset.

Warehouse commit happens **before** MySQL publication. If publishing fails, the
warehouse checkpoint stays valid and the prior reporting data/metadata remain
intact. Retry the identical command: it always republishes the complete current
aggregate, including when `source_changed=0`. A retry after an uncertain MySQL
COMMIT is also idempotent. There is no distributed cross-engine transaction and
no promise that readers of ODS, DuckDB and reporting observe the same instant.
Source observation clocks in publication metadata describe the verified source
snapshot; they can refresh on a zero-delta retry without advancing the checkpoint.

The appointment pipeline retains its own refresh/publication command and lock.
Financial sweeps neither reset its ID checkpoint nor write `AppointmentCounts`.
Use its existing `--full` option when appointment status updates/deletes need
reconciliation; its existing inserts-only default has not been relabeled as CDC.

## Repeatable scheduling

This walkthrough tests cron every minute, then either removes that test job or
changes it to every 15 minutes. Run the numbered steps in one interactive
Terminal, one block at a time, and stop on any unexpected failure. Cron needs the
computer awake and MySQL running; it does not start the database or catch up on
every missed interval after sleep. Its schedule uses the host clock; publication
timestamps are UTC.

Before starting, complete reporting installation and one successful financial
sweep from the [installation guide](installation.md#intraday-sweeps-and-financial-publication).
This walkthrough requires an existing version 3 warehouse, matching published
financials, and an existing `vsm_developer` authorized for both schemas. It does
not install/migrate a warehouse or create/change accounts or grants. The manual
and scheduled sweeps **write DuckDB and MySQL financial reporting**, reading the
ODS only. Obtain approval for these targets and recurring writes, pause other
warehouse/reporting writers, and take the backups below before running them.

### 1. Select exactly one installation

**For a fresh installation built with `installation.md`:** use its original
Terminal and repository root. Keep that installation's existing connection
variables; do not substitute the presentation instance's socket or warehouse.

```bash
SWEEP_CHECKOUT="$(pwd -P)"
SWEEP_PYTHON="$SWEEP_CHECKOUT/.venv-warehouse/bin/python"
: "${MYSQL_BIN:?Set MYSQL_BIN from your installation}"
: "${DEV_SOCKET:?Set DEV_SOCKET from your installation}"
: "${ODS_DATABASE:?Set ODS_DATABASE from your installation}"
: "${REPORTING_DATABASE:?Set REPORTING_DATABASE from your installation}"
: "${WAREHOUSE_FILE:?Set WAREHOUSE_FILE from your installation}"
SWEEP_PASSWORD_FILE=
```

**For the separately prepared persistent presentation installation:** use this
block instead of the fresh-install block. These paths apply only if that local
installation already exists; they are not created by a normal repository build.

```bash
SWEEP_ROOT="$HOME/.local/share/vsm-final-demo"
SWEEP_CHECKOUT="$SWEEP_ROOT/checkout"
SWEEP_PYTHON="$SWEEP_ROOT/venv/bin/python"
MYSQL_BIN=/usr/local/mysql/bin/mysql
DEV_SOCKET="$SWEEP_ROOT/mysql/mysql.sock"
ODS_DATABASE=vsm_dev_final_ods
REPORTING_DATABASE=vsm_dev_reporting_final
WAREHOUSE_FILE="$SWEEP_ROOT/appointments.duckdb"
SWEEP_PASSWORD_FILE="$SWEEP_ROOT/private/developer.password"
```

For either choice, verify the paths and export the selected settings:

```bash
test -x "$SWEEP_PYTHON" && test -x "$MYSQL_BIN" &&
  test -f "$SWEEP_CHECKOUT/scripts/sweep_warehouse.py" &&
  test -S "$DEV_SOCKET" && test -f "$WAREHOUSE_FILE"
export SWEEP_CHECKOUT SWEEP_PYTHON MYSQL_BIN DEV_SOCKET
export ODS_DATABASE REPORTING_DATABASE WAREHOUSE_FILE SWEEP_PASSWORD_FILE
printf 'Checkout: %s\nSocket: %s\nODS: %s\nReporting: %s\nWarehouse: %s\n' \
  "$SWEEP_CHECKOUT" "$DEV_SOCKET" "$ODS_DATABASE" "$REPORTING_DATABASE" "$WAREHOUSE_FILE"
```

Continue only if the path check succeeds and every printed target is correct.

### 2. Prepare private credentials and a scheduling directory

The new owner-only directory holds this schedule's launcher, logs, backups and
printed cron entries outside the repository. Keep its printed path for cleanup
if the Terminal closes.

```bash
umask 077
mkdir -p "$HOME/.local/share"
SCHEDULE_DIR=$(mktemp -d "$HOME/.local/share/vsm-sweeps.XXXXXX")
mkdir "$SCHEDULE_DIR/logs" "$SCHEDULE_DIR/backups"
SWEEP_LOG="$SCHEDULE_DIR/logs/financial-sweeps.log"
SWEEP_PASSWORD_FILE="${SWEEP_PASSWORD_FILE:-$SCHEDULE_DIR/developer.password}"
export SCHEDULE_DIR SWEEP_LOG SWEEP_PASSWORD_FILE
printf 'Scheduling directory: %s\n' "$SCHEDULE_DIR"
```

Save and inspect the current crontab before running any sweep or editing it:

```bash
crontab -l > "$SCHEDULE_DIR/crontab.before"
cat "$SCHEDULE_DIR/crontab.before"
```

On a first installation, `no crontab for ...` is expected and means there are no
existing entries; the saved file is empty. Stop on any other cron access error.
If an entry already sweeps this warehouse, pause/review that entry before
continuing; do not install overlapping jobs.

The following helper reuses the selected credential file if it exists. Otherwise
it privately asks for the **existing `vsm_developer` password** for this instance
and saves a new 0600 file without overwriting anything. It never changes the
MySQL password. This development example uses that same credential for both ODS
reads and reporting publication; no Auth0 or GUI-service credential is required.

```bash
"$SWEEP_PYTHON" -B - <<'PY'
import getpass
import os
from pathlib import Path
import sys

sys.path.insert(0, str(Path(os.environ['SWEEP_CHECKOUT']) / 'scripts'))
from service_provisioning import private_password_file

path = Path(os.environ['SWEEP_PASSWORD_FILE'])
if not path.exists() and not path.is_symlink():
    value = getpass.getpass('Existing vsm_developer password: ')
    if not value.strip() or len(value) > 4096 or any(c in value for c in '\x00\r\n'):
        raise SystemExit('STOP: enter a nonempty single-line password')
    if value != getpass.getpass('Confirm existing password: '):
        raise SystemExit('STOP: passwords did not match; no file written')
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'w') as output:
        output.write(value)
private_password_file(path)
print('Private credential file validated; no account changes made.')
PY
```

Do not display or commit that file, put password values in the crontab/arguments,
or use `shop_service` for the sweep. Existing files must be current-user-owned,
regular non-symlink files with mode 0600 or 0400.

### 3. Verify source and publication identities — read-only

Keep other writers paused. This compares the live MySQL UUID, selected ODS,
warehouse source binding, analytical generation, instance and published revision.
It refuses a missing/uninitialized/older warehouse or a mismatched publication;
do not run a loader, edit metadata or remove lock/WAL files to bypass a failure.

```bash
"$SWEEP_PYTHON" -B - <<'PY'
import json
import os
from pathlib import Path
import subprocess
import sys
import duckdb

sys.path.insert(0, str(Path(os.environ['SWEEP_CHECKOUT']) / 'scripts'))
from service_provisioning import private_password_file

env = os.environ.copy()
env['MYSQL_PWD'] = private_password_file(Path(env['SWEEP_PASSWORD_FILE']))
command = [env['MYSQL_BIN'], '--no-defaults', '--no-login-paths', '--protocol=SOCKET',
           '--socket=' + env['DEV_SOCKET'], '--user=vsm_developer', '--batch', '--raw',
           '--skip-column-names', '--database=' + env['REPORTING_DATABASE']]
sql = """START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY;
SELECT JSON_OBJECT('server_uuid',@@server_uuid,'source_uuid',SourceServerUUID,
 'source_database',SourceDatabase,'instance',WarehouseInstanceID,
 'generation',WarehouseGenerationID,'revision',Revision)
FROM FinancialPublication WHERE Singleton=1;
COMMIT;"""
result = subprocess.run(command, input=sql, env=env, text=True, capture_output=True)
if result.returncode or len(result.stdout.strip().splitlines()) != 1:
    raise SystemExit('STOP: cannot read one existing financial publication; inspect the selected connection')
publication = json.loads(result.stdout)
expected = {'server_uuid': publication['server_uuid'], 'database': env['ODS_DATABASE']}
path = Path(env['WAREHOUSE_FILE'])
if not path.is_absolute() or not path.is_file():
    raise SystemExit('STOP: choose an existing absolute warehouse path')
with duckdb.connect(str(path), read_only=True) as warehouse:
    source = warehouse.execute('SELECT Singleton, Identity FROM main.WarehouseSource').fetchall()
    loads = warehouse.execute('SELECT SourceServerUUID, SourceDatabase, LoadID, SchemaVersion '
                              'FROM analytics.LoadState WHERE Singleton=1').fetchall()
    states = warehouse.execute('SELECT InstanceID, Revision, GenerationLoadID '
                               'FROM etl.SweepState WHERE Singleton=1').fetchall()
    if len(source) != 1 or source[0][0] != 1 or json.loads(source[0][1]) != expected:
        raise SystemExit('STOP: warehouse belongs to another MySQL source')
    if len(loads) != 1 or len(states) != 1 or loads[0][3] != 3:
        raise SystemExit('STOP: an initialized current warehouse/checkpoint is required')
    load, state = loads[0], states[0]
    if ((load[0], load[1]) != (expected['server_uuid'], expected['database'])
        or publication['source_uuid'] != expected['server_uuid']
        or publication['source_database'] != expected['database']
        or str(load[2]) != str(state[2]) or str(load[2]) != publication['generation']
        or str(state[0]) != publication['instance'] or state[1] != publication['revision']):
        raise SystemExit('STOP: source, generation, instance or revision mismatch; review recovery separately')
print('Verified source:', expected)
print('Verified warehouse/publication instance:', publication['instance'])
print('Verified revision:', publication['revision'])
PY
```

### 4. Back up the closed warehouse and reporting database

Ensure no other warehouse connections or scheduled/manual writers are active.
The read-only DuckDB connection above has closed. If the WAL check fails, stop
and inspect the open connections; do not delete the WAL. Keep MySQL running.

```bash
test ! -e "$WAREHOUSE_FILE.wal" &&
  cp -p "$WAREHOUSE_FILE" "$SCHEDULE_DIR/backups/appointments.duckdb"

MYSQLDUMP_BIN="$(dirname "$MYSQL_BIN")/mysqldump"
test -x "$MYSQLDUMP_BIN"
MYSQLDUMP_EXTRA_ARGS=()
if "$MYSQLDUMP_BIN" --no-defaults --help | rg -- '--masking-policies' >/dev/null; then
  MYSQLDUMP_EXTRA_ARGS+=(--skip-masking-policies)
fi
"$MYSQLDUMP_BIN" --no-defaults --no-login-paths --protocol=SOCKET \
  --socket="$DEV_SOCKET" --user=vsm_developer --password \
  --single-transaction --skip-lock-tables --no-tablespaces \
  --set-gtid-purged=OFF --column-statistics=0 \
  "${MYSQLDUMP_EXTRA_ARGS[@]}" \
  --databases "$REPORTING_DATABASE" > "$SCHEDULE_DIR/backups/reporting.sql"
```

Enter the same existing developer password at the hidden dump prompt. If the
dump executable is elsewhere, set `MYSQLDUMP_BIN` to its actual absolute path.
On MySQL 26.7, `mysqldump` includes masking policies by default and otherwise
tries to read the protected `mysql.column_masking_policy` system table. These
project reporting tables use no masking policies, so the command skips that
metadata when the client supports the option; older clients omit the option.
No system-table SELECT grant is needed. If a previous dump failed, its redirected
file may be incomplete: rerun this backup command successfully before continuing.
Continue only after both backups succeed. They preserve the pre-test state;
restoring them later requires separate review, especially after newer revisions
have been published.

### 5. Generate an absolute-path launcher and run it once — WRITES

This creates a private launcher for the repository's `sweep_warehouse.py`, not a
dependency on the presentation-only `bin/demo` helper. Arguments contain paths,
not password values. A scheduled run does not rely on your Terminal's variables,
working directory, activated Python environment or interactive prompts. The
launcher logs UTC start/finish times and the exit status. It deliberately omits
`--full`.

```bash
"$SWEEP_PYTHON" -B - <<'PY'
import os
from pathlib import Path
import shlex

env = os.environ
directory = Path(env['SCHEDULE_DIR'])
launcher = directory / 'run-sweep.sh'
log = env['SWEEP_LOG']
if any(c in str(launcher) + log for c in '\r\n%'):
    raise SystemExit('STOP: cron launcher/log paths must not contain newlines or percent signs')
command = [env['SWEEP_PYTHON'], '-B', str(Path(env['SWEEP_CHECKOUT']) / 'scripts/sweep_warehouse.py'),
           '--mysql', env['MYSQL_BIN'], '--socket', env['DEV_SOCKET'],
           '--ods-database', env['ODS_DATABASE'], '--reporting-database', env['REPORTING_DATABASE'],
           '--warehouse', env['WAREHOUSE_FILE'], '--ods-password-file', env['SWEEP_PASSWORD_FILE'],
           '--reporting-password-file', env['SWEEP_PASSWORD_FILE']]
body = ('#!/bin/sh\numask 077\n'
        + 'cd ' + shlex.quote(env['SWEEP_CHECKOUT']) + ' || exit 1\n'
        + '/bin/date -u "+sweep started %Y-%m-%dT%H:%M:%SZ"\n'
        + shlex.join(command) + '\nstatus=$?\n'
        + '/bin/date -u "+sweep finished %Y-%m-%dT%H:%M:%SZ"\n'
        + 'printf "exit_status=%s\\n" "$status"\nexit "$status"\n')
with launcher.open('x') as output:
    output.write(body)
launcher.chmod(0o700)
job = shlex.quote(str(launcher)) + ' >> ' + shlex.quote(log) + ' 2>&1\n'
for filename, frequency in [('cron-test.txt', '* * * * *'), ('cron-15min.txt', '*/15 * * * *')]:
    with (directory / filename).open('x') as output:
        output.write(frequency + ' ' + job)
print('Created private launcher and two cron-entry files; no job installed.')
PY

if "$SCHEDULE_DIR/run-sweep.sh" >> "$SWEEP_LOG" 2>&1; then
  tail -n 5 "$SWEEP_LOG"
else
  tail -n 20 "$SWEEP_LOG"
  false
fi
```

Expect one JSON sweep/publication result and `exit_status=0`. Stop on a nonzero
status; do not install a job that fails manually. No-change runs should report
`source_changed=0`, `source_deleted=0` and `warehouse_delta={}` when no ODS data
has changed since the prior sweep.

Define a read-only report helper and record the baseline revision, payload hash,
measures and publication time:

```bash
show_sweep_report() {
  "$MYSQL_BIN" --no-defaults --no-login-paths --protocol=SOCKET \
    --socket="$DEV_SOCKET" --user=vsm_developer --password \
    --database="$REPORTING_DATABASE" --table --execute="
    START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY;
    SELECT CalendarYear, CalendarQuarter, RegionCode, FinalizedInvoiceValue,
           ActualLaborCost, CompletedRepairCount, MissingLaborCostCount,
           ActivityContribution, WarehouseRevision
      FROM QuarterlyFinancials ORDER BY QuarterKey, RegionKey;
    SELECT SourceDatabase, WarehouseInstanceID, Revision, PayloadHash, PublishedUTC
      FROM FinancialPublication;
    COMMIT;"
}
show_sweep_report
```

### 6. Inspect existing cron entries and add a one-minute test job — SCHEDULE CHANGE

Recheck the current crontab before editing it; step 2 saved the original for
reference. Preserve any entries added since that inspection:

```bash
crontab -l
```

As in step 2, `no crontab for ...` means there are no existing entries. Stop on
other access errors or if another job is already sweeping this warehouse.

Print the generated one-minute entry, then open the editor:

```bash
cat "$SCHEDULE_DIR/cron-test.txt"
crontab -e
```

Copy the printed **single line** into the crontab, preserving unrelated entries,
then save and exit. If the editor is vi/vim, press `i`, paste the line, press
Escape, type `:wq`, then press Enter. Confirm the installed entry:

```bash
crontab -l
```

The entry runs at each minute boundary, not one minute after you save it. Cron
uses the absolute launcher/log paths written above; it does not expand variables
from this interactive Terminal. No secret values should appear in `crontab -l`.

### 7. Verify two or three automatic runs

Keep the computer awake and other source/reporting writers paused for the stable
totals test. Watch the log for two or three new start/finish pairs:

```bash
tail -f "$SWEEP_LOG"
```

Each automatic run should finish with `exit_status=0`. Press Ctrl+C to stop
watching; **this does not remove or stop the cron job**. Then compare the report
with the baseline recorded in step 5:

```bash
show_sweep_report
```

With no intervening ODS changes, expect unchanged business measures, warehouse
instance, revision and payload hash, with newer publication timestamps. This
proves cron actually ran even when the warehouse delta is empty. For an approved
financial-change demonstration, make one change through the authorized GUI,
wait for the next automatic run, and compare again. A new appointment alone
need not change financial measures. To show all reporting columns, use the
[installation guide's financial SELECT](installation.md#financial-reporting-queries).

If the manual run worked but no automatic start appears after two or three minute
boundaries, recheck `crontab -l`, absolute paths, server availability and OS cron
access/privacy settings. A nonzero status is a failure, not a successful refresh.
Do not reset passwords or change database grants as a scheduling workaround.
Overlapping writers fail safely; investigate and retry after the other writer
finishes.

### 8. Remove the test job or switch to every 15 minutes

For a temporary test, edit the crontab and remove **only this launcher's line**:

```bash
crontab -e
crontab -l
```

Confirm the launcher path no longer appears. If no entries remain, `no crontab
for ...` is also an acceptable result. Do not use `crontab -r` or restore an old
crontab wholesale: either could remove someone else's later entries. Removing
an entry prevents future runs; let an already-running sweep finish before
stopping MySQL or taking another closed-file backup.

Alternatively, retain recurring execution by replacing the test line with the
generated 15-minute line, preserving other entries:

```bash
cat "$SCHEDULE_DIR/cron-15min.txt"
crontab -e
crontab -l
```

There must be exactly one line for this launcher, beginning `*/15 * * * *`.
Do not append the 15-minute entry while leaving the one-minute entry enabled.
Watch the log across the next quarter-hour boundary to verify execution. Disable
the job before stopping/removing its server, checkout, warehouse or credentials.
Keep the scheduling directory while the job exists; retain its backups/logs for
review. If your Terminal closes, the schedule persists: use `crontab -l` to find
the launcher's absolute path, and remove/change that entry through `crontab -e`.

This schedules **financial sweeps only**. The independent appointment-count
pipeline still uses `refresh_warehouse.py`; this job never updates
`AppointmentCounts`. No OS schedule is installed by repository setup or automated
tests.

## Disposable verification

```bash
.venv-warehouse/bin/python -B -m unittest discover -s tests -p 'test_warehouse*.py' -v
.venv-warehouse/bin/python -B -m unittest discover -s tests -p test_reporting_setup.py -v
```

| Stage | Finalized invoice value | Captured parts cost | Captured parts sales value |
| --- | ---: | ---: | ---: |
| Initial load/publication | 491.94 | 221.50 | 526.84 |
| Existing draft invoice finalized; previously open repair completed | 612.90 | 230.50 | 546.82 |
| Later invoice finalized; reporting insert deliberately fails | Warehouse 614.13; report stays 612.90 | 230.50 | 546.82 |
| Retry with zero new/changed/deleted source records | 614.13 | 230.50 | 546.82 |

All 23 warehouse tests passed for the single-model workflow. Tests verify fresh
full loads and first sweeps create the current model directly, incompatible
versions are refused without data loss, and appointment rows remain intact.
They also verify the affected invoice quarter and unchanged other quarter, exact
decimals, duplicate/no-op sweeps, a lower ID appearing after a higher ID, updates
to existing IDs, source deletion/eligibility removal, related dimensions, full
reload/rebaseline, rollback after checkpoint insertion, and unchanged old report
data/metadata after a MySQL insert fault. Additional cases cover an empty report
with publication metadata, stale/foreign writer refusal, additive installation
preserving appointment rows and grants, and the original appointment count flow.
Existing snapshot-isolation, quarter boundaries and ODS-schema checks also run.
Automated tests write only disposable servers/files. Separately, the installed
warehouse's one-time transition was rehearsed on a private copy, approved by the
user and applied with a timestamped original-file backup. Every stored business
row and quarterly view result was compared before/after and preserved. The
installed ODS, reporting schema, grants and GUI configuration were untouched.
Real Power BI and
installation of an OS scheduler are not part of automated verification.
