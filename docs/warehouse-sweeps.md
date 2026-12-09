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

First perform the explicit reporting installation and one successful sweep from
the [installation guide](installation.md#intraday-sweeps-and-financial-publication).
Keep the selected private server running. For unattended sweeps, provide private
current-user-owned 0600/0400 password files using `--ods-password-file` and
`--reporting-password-file` (both can reference the developer password file for
this development setup), or the documented secret environment variables.
Never store secrets in the crontab or arguments. No account is created/reset by
the sweep command.

Optional user-crontab example, every 15 minutes, using actual absolute paths:

```cron
*/15 * * * * /absolute/checkout/.venv-warehouse/bin/python -B /absolute/checkout/scripts/sweep_warehouse.py --mysql /usr/local/mysql/bin/mysql --socket /tmp/vsm-dec6.ACTUAL/mysql.sock --ods-database vsm_dev_operational --reporting-database vsm_dev_reporting_dec6 --warehouse /tmp/vsm-dec6.ACTUAL/appointments.duckdb --ods-password-file /private/path/developer.password --reporting-password-file /private/path/developer.password >> /absolute/checkout/logs/financial-sweeps.log 2>&1
```

Replace both `ACTUAL` paths with the same `DEV_MYSQL_DIR` selected at startup;
do not substitute the installed MySQL socket or another warehouse. Create the
ignored `logs/` directory first. Add this line through `crontab -e`, preserving
existing entries, only if recurring execution is wanted. It uses the host's cron
clock; source/publication timestamps are UTC. The normal scheduled command omits
`--full`. Overlapping writers fail safely; the next
scheduled run can retry. Review nonzero exits in the log. Remove/disable the job
before stopping or removing the private server/credentials. No job is installed
automatically by this milestone.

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
