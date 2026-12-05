# Dec 6 appointment warehouse and reporting prototype

Scope: one report, appointment counts by appointment date and status. The working
GUI and the existing MySQL database remain the operational system/ODS.

```text
MySQL ODS.ServiceAppointment (read only)
  -> local warehouse/appointments.duckdb (one row per AppointmentID)
  -> GROUP BY appointment date, status in DuckDB
  -> MySQL vsm_dev_reporting_dec6.AppointmentCounts
  -> SELECT to simulate a Power BI import
```

The Python command reuses the repository's `database.Session`, fail-fast MySQL
client, environment validation, socket selection, UTC session settings and private
password handling. DuckDB is the only additional Python dependency. No DuckDB
MySQL extension, pandas, external service or GUI change is required.

## Install and verify with disposable data

From the repository root, with Python 3.11+ and MySQL client/server installed:

```bash
python3 -m venv .venv-warehouse
.venv-warehouse/bin/python -m pip install -r requirements-warehouse.txt

MYSQL_BIN=/usr/local/mysql/bin/mysql \
MYSQLD_BIN=/usr/local/mysql/bin/mysqld \
.venv-warehouse/bin/python -B -m unittest discover -s tests \
  -p test_warehouse_reporting.py -v
```

The test command is the complete repeatable verification setup: it starts a new
socket-only MySQL server in `/tmp`, uses the existing safe builder and fictional
fixtures, creates a separate `vsm_dev_reporting_dec6` database and dedicated
reader/publisher/BI accounts there, runs the refresh command as a subprocess, and
calls `sp_CreateServiceAppointment` as a registered advisor. That is the same
public booking procedure called by the existing GUI. It cleans up its server,
accounts, data and local DuckDB file when finished. It accepts no installed-server
socket and never uses `web/.env.local` or production credentials.

Verified on December 4, 2026 with Python 3.14.2, MySQL 26.7.0 and DuckDB 2.0.1:

| Run | Rows read from ODS | DuckDB rows | MySQL report total | Watermark |
| --- | ---: | ---: | ---: | ---: |
| Initial refresh | 16 | 16 | 16 | 0 → 16 |
| Book appointment 17, refresh | 1 | 17 | 17 | 16 → 17 |
| Refresh again | 0 | 17 | 17 | 17 → 17 |

The booked appointment's `(date, Scheduled)` group increases from 0 to 1.
The test runs the actual reporting SELECT through a separate SELECT-only BI
login, verifies all ODS table contents are unchanged by refresh, checks distinct
warehouse IDs, and validates the unchanged 282-object ODS schema contract.
Additional checks cover upsert/replay, date boundaries, a full reconciliation of
an older appointment's status, rollback of a failed DuckDB load, and recovery
after a deliberately failed reporting insert. Six tests pass, including the live
database test; the fresh ODS build also passes its 52 SQL assertions.

## Set up the reporting database for a selected local ODS

These commands are for a separately selected local server with an absent
reporting database and an already authorized schema owner. `vsm_dev_operational`
is the repository's existing local ODS name; substitute your selected ODS/socket
when using a disposable GUI installation. Refresh only reads that ODS.

```bash
MYSQL_BIN=/usr/local/mysql/bin/mysql
DEV_SOCKET=/tmp/mysql.sock
ODS_DATABASE=vsm_dev_operational

# Read-only inspection of the selected account and reporting name.
"$MYSQL_BIN" --no-defaults --protocol=SOCKET --socket="$DEV_SOCKET" \
  --user=vsm_developer --password --execute="SELECT CURRENT_USER(); SHOW GRANTS;
  SELECT SCHEMA_NAME FROM information_schema.SCHEMATA
  WHERE SCHEMA_NAME = 'vsm_dev_reporting_dec6';"

# One-time installation of a NEW reporting database; no ODS DDL or grants.
"$MYSQL_BIN" --no-defaults --protocol=SOCKET --socket="$DEV_SOCKET" \
  --user=vsm_developer --password < sql/reporting/setup.sql
```

The setup deliberately refuses an occupied database name; do not rerun it as a
refresh, drop an existing database or add `IF NOT EXISTS` to bypass inspection.
If the owner lacks rights to create `vsm_dev_reporting_dec6`, stop and obtain
approval for that exact database scope through the repository's
[account setup process](build-accounts.md). No refresh/setup code creates users,
changes existing grants, provisions the web service or modifies the ODS schema.
The installed operational database and its grants were **not modified or used
for verification** in this implementation.

The default refresh users are the already authorized `vsm_developer`. Dedicated
accounts can instead be selected with `--ods-user` and `--reporting-user` after
separate approval/provisioning. Their minimal runtime rights are:

| Account | Required rights |
| --- | --- |
| ODS reader | `SELECT (AppointmentID, AppointmentDateTime, Status)` on ODS `ServiceAppointment` |
| Reporting publisher | `SELECT, INSERT, DELETE` on reporting `AppointmentCounts` |
| BI reader | `SELECT` on reporting `AppointmentCounts` |

Runtime users need no DDL, business-procedure EXECUTE, admin or grant authority.
The private verification uses precisely these restricted accounts. Do not broaden
`shop_service` or another existing account merely to run the prototype.

## Repeatable refresh command

```bash
.venv-warehouse/bin/python -B scripts/refresh_warehouse.py \
  --mysql "$MYSQL_BIN" --socket "$DEV_SOCKET" \
  --ods-database "$ODS_DATABASE" \
  --reporting-database vsm_dev_reporting_dec6 \
  --warehouse warehouse/appointments.duckdb
```

Run that same command for the initial load and every subsequent refresh. It
prompts privately for the ODS and reporting passwords, even when the username is
the same. Automation can supply `VSM_WAREHOUSE_ODS_PASSWORD` and
`VSM_WAREHOUSE_REPORTING_PASSWORD` through a secret manager; never put passwords
in command arguments or tracked files. `MYSQL_PWD` is not used as a fallback.
Both databases are on the explicitly selected local socket for this prototype.

Successful output is one JSON object, for example on the second run:

```json
{"extracted_rows": 1, "mode": "incremental", "report_groups": 13, "warehouse_rows": 17, "watermark_after": 17, "watermark_before": 16}
```

`report_groups` depends on fixture dates and selected data. Warehouse files and
the virtual environment are ignored by Git. Use the same file across refreshes;
use a new file for a different/rebuilt ODS. The file records its source server
UUID and database name and refuses a different source. One cooperating refresh
can run per reporting database; DuckDB also locks the local file.

## Reporting query / simulated Power BI pull

```sql
SELECT AppointmentDate, Status, AppointmentCount, RefreshedAtUTC
FROM vsm_dev_reporting_dec6.AppointmentCounts
ORDER BY AppointmentDate, Status;
```

Run the checked-in query directly against MySQL:

```bash
"$MYSQL_BIN" --no-defaults --protocol=SOCKET --socket="$DEV_SOCKET" \
  --user=vsm_developer --password < sql/reporting/power_bi_pull.sql
```

For a total before/after booking, also run:

```sql
SELECT COALESCE(SUM(AppointmentCount), 0) AS TotalAppointments
FROM vsm_dev_reporting_dec6.AppointmentCounts;
```

## Demo checklist and limits

1. Run the isolated verification command above to rehearse without changing the
   installed GUI/ODS. Confirm the `16 → 17 → 17` output and final `OK`.
2. For a live GUI walkthrough, use a disposable GUI installation or obtain the
   existing installation's required approval before booking demo data. Install
   the new reporting database once with the authorized owner.
3. Run refresh, run the reporting SELECT and record the total and chosen
   `(date, Scheduled)` group. Choose an available future booking slot in UTC.
4. Book exactly one appointment through the GUI's existing New appointment form.
   Refresh again: `extracted_rows=1`, total and that group each increase by one.
5. Run refresh a third time: `extracted_rows=0`, all grouped counts stay the same.
   Reporting timestamps change because the snapshot is republished each run.

The automated test verified the existing booking **procedure**, including actor,
scheduling and audit rules; it did not click through the browser or connect an
actual Power BI installation. The SQL query simulates its import.

The live ODS schema has an auto-increment `AppointmentID` and a second-resolution
`CreationTimestamp`, but no last-modified column. Creation time is neither an
update watermark nor unique. The default demo uses `MAX(AppointmentID)` from
DuckDB and extracts only `WHERE AppointmentID > watermark`. Upsert by the primary
key prevents duplicates on replay. This covers committed inserts with increasing
IDs while demo bookings and refreshes run sequentially. Auto-increment allocation
is not commit order: an earlier, uncommitted lower ID could be missed if a higher
ID is committed and checkpointed first. Explicit lower-ID inserts, source resets,
updates, status changes and deletions are also outside incremental coverage.

For this small prototype, add `--full` to the same refresh command to reread the
complete ODS snapshot and reconcile updates/deletes transactionally in DuckDB.
For reliable ongoing incremental updates, a later milestone must use an approved
last-modified column with a tie-breaker, overlap/replay and delete handling, or a
commit-aware history/binlog CDC feed, still upserting by `AppointmentID`.

Appointment dates are the calendar date of the ODS `DATETIME`; current GUI booking
conventions and sessions use UTC. The report includes all statuses and has no
customer, revenue, profit, quarter or region dimensions. Data is buffered in
memory and report counts are replaced in full; this is a small manual prototype,
with no scheduler or production-scale batching.

DuckDB commits before MySQL publication. A reporting failure leaves the previous
InnoDB snapshot intact and the command fails; rerunning republishes the complete
DuckDB counts even with zero newly extracted rows. There is no cross-engine
distributed transaction. Do not use independent warehouse files to publish
different ODS datasets into the same reporting database.
