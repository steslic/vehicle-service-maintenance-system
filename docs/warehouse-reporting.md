# Appointment warehouse and reporting prototype

The existing MySQL operational database is the ODS. The GUI and refresh both use
`vsm_dev_operational`; date/status counts are published to the separate
`vsm_dev_reporting_dec6` database.

```text
vsm_dev_operational.ServiceAppointment (read only)
  -> $WAREHOUSE_FILE in the private directory (one row per AppointmentID)
  -> GROUP BY appointment date, status in DuckDB
  -> vsm_dev_reporting_dec6.AppointmentCounts
  -> reporting SELECT / simulated Power BI import
```

Python reuses `database.Session`, fail-fast MySQL execution, explicit sockets,
UTC session settings and private password handling. DuckDB is the only additional
Python dependency. The ETL never changes the ODS schema or business data.

The separate DuckDB dimensional model sits beside these main
appointment tables. Its [metric/source analysis and current schema](warehouse-model.md)
and [warehouse ER diagram](warehouse-erd.md) are authoritative for invoice value,
recorded parts costs, approved service regions and internal labor expense. The original
appointment refresh and MySQL publication stay unchanged. Use the
[initial and recurring financial sweep command](installation.md#intraday-sweeps-and-financial-publication)
on the same selected ODS/file; each pipeline has its own snapshot time and must
be refreshed separately when both outputs need updating.

[Intraday financial sweeps](warehouse-sweeps.md) now add snapshot-diff row updates,
checkpointing, and quarterly financial publication to two separate reporting
tables. They preserve this appointment command/table and its inserts-only
default; use appointment `--full` for status-change reconciliation.

## Setup and command references

The [complete fresh-installation guide](installation.md) owns the command order.
Use its steps rather than installing a demo ODS and then attempting GUI setup:

| Step | Authoritative location |
| --- | --- |
| Tools and consistent database/socket variables | [Prepare tools](installation.md#1-prepare-a-fresh-server-and-tools) |
| Create admin/developer with both ODS and reporting scopes | [Account creation](installation.md#2-create-accounts-with-both-database-scopes) |
| Build the ODS and provision GUI roles/service | [GUI setup](installation.md#3-build-the-ods-and-provision-the-gui-service) |
| Match GUI `MYSQL_DATABASE` to `ODS_DATABASE` | [GUI configuration](installation.md#4-configure-and-start-the-gui-against-the-same-ods) |
| Create the separate reporting database | [Reporting installation](installation.md#5-install-the-separate-reporting-database) |
| Initial and repeat refresh; optional `--full` | [Warehouse refresh](installation.md#6-refresh-the-warehouse-and-report) |
| Reporting rows and total | [Reporting queries](installation.md#7-query-the-reporting-database) |
| Three-run GUI/warehouse walkthrough | [Demo checklist](installation.md#demo-checklist-and-verification) |

Fresh account creation includes **both** scopes, so reporting setup needs no
additional grant. For already-installed accounts missing reporting authority,
use [explicit scope authorization](build-accounts.md#existing-account-scope-authorization),
then resume reporting installation. Hidden Terminal credential entry and private
file handling are documented once in [account credentials](build-accounts.md#private-credential-entry).

The authoritative Power BI-style query is
[sql/reporting/power_bi_pull.sql](../sql/reporting/power_bi_pull.sql). The report
contains `AppointmentDate`, `Status`, `AppointmentCount` and `RefreshedAtUTC`.
Refresh timestamps change even when the grouped counts do not.

## Verification

After installing dependencies through [installation step 1](installation.md#1-prepare-a-fresh-server-and-tools),
run the focused reporting regressions from the repository root:

```bash
MYSQL_BIN=/usr/local/mysql/bin/mysql \
MYSQLD_BIN=/usr/local/mysql/bin/mysqld \
.venv-warehouse/bin/python -B -m unittest discover -s tests \
  -p 'test_*reporting*.py' -v
```

These tests start socket-only private MySQL servers under `/tmp`, create their
own credentials and remove their accounts/databases/warehouse files afterwards.
They never use the installed local database, `web/.env.local` or production
credentials. Eleven tests cover exact scope provisioning, explicit admin scope
extension, setup refusal without privileges, preservation of existing report
contents, private credentials, DuckDB upsert/replay, full reconciliation and
publication rollback/retry. The fresh ODS build also passes 52 SQL assertions and
its 282-object schema contract.

The complete installation sequence was separately exercised on a fresh private
server on December 5, 2026, starting with no project accounts. Verification ran
the guide's exact initialization, startup, readiness and shutdown blocks and
confirmed the effective settings and isolated socket/data directory. Both account
creation commands supplied both scopes. `setup_gui.py` owned the initial build;
no demo roles/logins were pre-created. Its final check reported 120 GUI rows,
7 EXECUTEs, 10 delegations and a no-op provisioning recheck. A private GUI dotenv
configuration was loaded through the application's actual configuration code,
with `MYSQL_SOCKET_PATH` supplied from `DEV_SOCKET` as in the documented launch.
Its `shop_service` connection selected the same operational database and private
socket as the refresh. Reporting was then installed without another authorization
step. The warehouse also used the new private directory rather than the existing
installed warehouse file.

| Run | Rows extracted | DuckDB rows | Reporting total | Watermark |
| --- | ---: | ---: | ---: | --- |
| Initial refresh | 16 | 16 | 16 | 0 → 16 |
| Book appointment 17 through the GUI's service procedure, refresh | 1 | 17 | 17 | 16 → 17 |
| Refresh again | 0 | 17 | 17 | 17 → 17 |

The checked-in reporting SELECT supplied the totals. Verification also confirmed
that rerunning GUI setup refuses the existing ODS, an absent second ODS still
fails on server-wide role/service collisions, and reporting setup refuses an
occupied reporting database without resetting it. Duplicate admin/developer
creation also refuses while the original credentials remain valid. The installed local server,
GUI environment and previously created warehouse were untouched. A sanitized
local transcript is in ignored `logs/fresh-server-startup-verification.log`.
The documented SIGTERM/wait shutdown completed and the private process/socket
were gone before verification-only cleanup removed its temporary data.

The walkthrough verifies database setup, the GUI service connection and the
booking procedure the GUI calls. It does not claim a real provider/browser login,
a configured Redis deployment or an actual Power BI connection. Those require
[authentication configuration](web-authentication.md) and the manual checklist.

## Runtime privileges and data flow

The prototype defaults to the trusted `vsm_developer` login for ODS reads and
report publication; the GUI continues to use `shop_service`. Dedicated runtime
logins can be selected with `--ods-user` and `--reporting-user` after separately
approved account provisioning:

| Account | Minimal runtime rights |
| --- | --- |
| ODS reader | `SELECT (AppointmentID, AppointmentDateTime, Status)` on ODS `ServiceAppointment` |
| Reporting publisher | `SELECT, INSERT, DELETE` on reporting `AppointmentCounts` |
| BI reader | `SELECT` on reporting `AppointmentCounts` |

The private regression tests use these restricted logins. Refresh requires no
DDL, business-procedure EXECUTE or grant authority; do not broaden the GUI service
for warehouse work. Reporting setup uses the already-authorized schema owner and
refuses an existing target rather than replaying DDL.

## Demo limits

The ODS table has an auto-increment `AppointmentID` and a second-resolution
`CreationTimestamp`, but no last-modified column. Creation time is neither unique
nor an update watermark. Incremental mode uses `MAX(AppointmentID)` from DuckDB
and extracts only `AppointmentID > watermark`; primary-key upsert prevents
replayed IDs from increasing counts. Data and the checkpoint commit together.

This covers committed inserts with increasing IDs while demo bookings and
refreshes run sequentially. Auto-increment allocation is not commit order: a
lower ID still uncommitted when a higher ID is checkpointed can be missed.
Explicit lower-ID inserts, source rebuilds, updates/status changes and deletions
are outside default incremental coverage. Use `--full` for the small prototype's
complete reconciliation. A later reliable incremental design needs an approved
last-modified watermark with tie-breaker, overlap/replay and delete handling, or a
commit-aware history/binlog CDC feed, still upserting by `AppointmentID`.

Dates are the calendar date of the ODS `DATETIME`; GUI booking conventions and
sessions use UTC. All statuses are included. Data is buffered in memory and
counts are republished in full, suitable for this manual demonstration. The
separate [dimensional model](warehouse-model.md) now supports initial calendar-quarter
invoice and parts activity analysis. Actual total profit, assigned regions,
scheduling automation and production batching remain later milestones/source gaps.

DuckDB commits before MySQL publication. A reporting failure retains the prior
InnoDB snapshot and returns failure; a rerun republishes the full local counts
even with no new source IDs. There is no cross-engine distributed transaction.
Use one persistent warehouse per source/report pairing; do not publish unrelated
ODS datasets from independent warehouse files to the same reporting database.
