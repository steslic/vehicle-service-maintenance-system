# Dimensional warehouse: current schema and metrics

The DuckDB `analytics` schema stores the dimensional model in the selected
warehouse file. The [intraday sweep/publication workflow](warehouse-sweeps.md)
uses this model, transactional checkpoints and separate financial MySQL tables.
It preserves the GUI, ODS, appointment tables in DuckDB and
the selected reporting database's `AppointmentCounts`. Select a fresh ODS matching the GUI and appointment refresh; see the
[regional model and fresh-install commands](regional-financial-reporting.md).
The installed ODS/reporting databases and warehouse are not upgraded.

Use the authoritative [initial and recurring sweep command](installation.md#intraday-sweeps-and-financial-publication)
and [DuckDB query command](installation.md#dimensional-warehouse-queries).
[schema.sql](../sql/warehouse/schema.sql) and [load.sql](../sql/warehouse/load.sql)
define the one supported model. They are DuckDB SQL, separate
from the unchanged MySQL build manifest. The implemented
[warehouse ER diagram](warehouse-erd.md) documents keys and cardinalities.

## Source findings and supported metrics

The findings below follow [ODS tables](../sql/01_schema.sql),
[unique indexes](../sql/02_indexes.sql),
[procedures](../sql/04_procedures.sql),
[financial/history guards](../sql/05_triggers_roles.sql),
[sample data](../sql/06_sample_data.sql), [FRD](FRD.md) and
[technical requirements](tdd.md). These are operational reporting definitions,
not a new accounting recognition policy.

| Metric | Eligibility and formula | Date / quarter |
| --- | --- | --- |
| Finalized invoice value (`InvoiceRevenue`) | `Invoice.Status='Finalized'`; sum each `TotalAmount` once | `InvoiceDate`; Gregorian calendar year/quarter |
| Captured parts cost | `Repair.Status='Completed'`; `QuantityUsed * UnitCostAtTimeOfUse` per usage row | Repair `CompletionDateTime` calendar date |
| Captured parts sales value | Same usage eligibility; `QuantityUsed * UnitSellingPriceAtTimeOfUse` | Repair completion date |
| Captured parts spread | Captured parts sales value minus captured parts cost | Repair completion date; a parts valuation spread, never total profit |
| Recorded labor hours | Sum non-NULL `Repair.LaborHours` for completed repairs; report missing-hour count alongside it | Repair completion date |
| Actual labor cost | Manager-approved `Repair.ActualLaborCost`; completed repairs only; preserve NULL and genuine zero | Repair completion date |

The invoice definition matches the existing GUI dashboard. Finalization is
immutable and requires header total = sum of invoice line totals. The quarter
comes from the invoice's business date, **not** finalization time, booking date,
repair date or parts recording time. `FinalizedAt` and its role-playing date key
remain available for traceability. Calendar quarters are an explicit reporting
assumption; no fiscal calendar is supplied by the ODS. Draft invoices and every
estimate status are excluded from invoice revenue. No payment/receipt ledger
exists, so the measure is not cash collected.

There are no tax or discount columns. The loader copies finalized invoice value
exactly, without adding tax, reversing an assumed tax rate, or subtracting an
inferred discount. Generic invoice descriptions cannot reliably classify charges.
Positive-quantity/nonnegative-price constraints prohibit negative discount lines;
reduced prices could already reflect discounts, but their amounts cannot be
recovered. Tax-exclusive revenue and separate discount/tax totals are unsupported.
No currency code exists either: aggregation assumes the one ODS uses a single
implicit currency. No USD or other currency assignment is invented.

`sp_CompleteRepair` locks parts and copies current catalog sale/cost values into
each `PartsUsage` record when consuming inventory. Usage/history guards preserve
those captured values, and `PartsUsageHistory` mirrors them. This supports a
historical **recorded consumption-cost valuation**, not independently proven
purchase-lot/FIFO/accounting costs. The warehouse never reprices usage from the
current `Part.UnitCost` or `UnitSellingPrice`. Current part names/numbers are
Type 1 labels; they are not reconstructed historical labels.

The ODS RQ-06 parts report includes all completed repairs regardless of invoice
status. The warehouse follows that eligibility and explicitly chooses completion
date for its new quarterly parts activity measure. `RecordedAt`/`RecordedDateKey`
retain the actual usage capture clock as a second date role. Sample usage and
completion clocks are build-relative and can differ substantially from invoice
dates. Parts totals can include work without a finalized invoice. Their sales
value is **not** an additional component to add to invoice revenue.

## Grains, keys and avoiding fan-out

| Table | Exactly one row represents | Key and source trace |
| --- | --- | --- |
| `FactInvoice` | One eligible finalized invoice header | `InvoiceID` PK; unique `AppointmentKey` reflects the ODS unique invoice/appointment constraint |
| `FactRepair` | One completed repair | `RepairID` PK; appointment, technician and repair type retained |
| `FactPartsUsage` | One usage record attached to a completed repair | `PartsUsageID` PK; source repair, appointment and part IDs retained |
| `DimAppointment` | One source appointment, including non-completed statuses | `AppointmentKey=AppointmentID`; source vehicle/customer IDs and booking timestamp/status |
| `DimPart` | One current source part label, plus the Unknown member | `PartKey=PartID`; `SourcePartID`, number, name; Unknown key 0 |
| `DimDate` | One calendar day from the minimum to maximum extracted event date, plus Unknown | Deterministic `YYYYMMDD` key, full date, year/quarter/month/day and `QuarterKey=year*10+quarter`; Unknown 0 |
| `DimRegion` | One immutable ODS Region definition; Unknown key 0 plus approved service regions | `RegionKey=RegionID`, unique code, name; appointment service-geography basis |
| `LoadState` | The current analytical generation and applied snapshot's metadata | UUID referenced by all facts; schema version/hash, source UUID/database, UTC clocks, source counts and reconciled totals |

One appointment can have multiple repairs, each with multiple usage rows and
each invoice with multiple lines. Directly joining an invoice header to repair
or usage facts repeats its amount. Invoice lines are extracted only to validate
formulas and finalized totals; they are not another revenue fact. Neither line
items nor descriptions identify a repair/part, so invoice-to-usage allocation is
unsupported. The source's unique invoice/appointment constraint does not make
invoice-to-usage a one-to-one relationship.

All fact/dimension keys have PK/UNIQUE constraints. The
[current model](warehouse-sweeps.md#current-model-and-transaction-boundaries)
checks cross-table relationships inside each transaction. A fact joined to its date,
region, part or appointment dimensions cannot multiply rows.
`QuarterlyInvoiceRevenue`, `QuarterlyPartsActivity` and `QuarterlyLaborActivity` aggregate their own facts
before `QuarterlyActivity` combines them by quarter and region. This preserves
totals, but the different date/eligibility bases still make it contextual activity,
not a matched income/profit statement. Never sum invoice measures after drilling
to individual usage rows. `ActivityContribution` is invoice value less captured parts and recorded labor
expenses on these distinct event-date bases. Missing labor cost in any completed
repair suppresses both aggregate labor cost and contribution for that group.
`CompletedRepairCount` and `MissingLaborCostCount` expose coverage; zero repairs
means zero labor expense. This contextual measure excludes overhead and other
uncaptured expenses; it is neither net profit nor a matched income statement.

Monetary inputs are selected from MySQL as decimal **strings**, bound into typed
DuckDB staging columns and never converted through binary floating point.
Invoice/unit amounts use `DECIMAL(18,2)`, extended parts amounts
`DECIMAL(28,2)`, aggregate monetary outputs `DECIMAL(38,2)`, labor expense in the fact `DECIMAL(28,2)`, and labor hours
`DECIMAL(7,2)`. Integer quantities are cast to decimal before multiplication.
JSON reconciliation amounts are strings too.

## Service attribution and approved labor expense

The ODS now supplies immutable `Region` definitions and an appointment `RegionID`
foreign key, default 0 (Unknown). Original fixtures retain Unknown; default fresh
builds add explicitly fictional Northeast/West demonstration records through the
[deterministic seed generator](demo-seed-data.md). An authorized schema
owner supplies the approved reference list; no geography is inferred from names,
phone numbers, customer residence or technician residence. Managers use the
metadata-driven appointment editor to record or correct the service geography,
including closed appointments. Every related fact follows that assignment;
reassignment deliberately restates prior regional groups on the next sweep.
The assignment and its reason enter appointment temporal history and audit.

`Repair.ActualLaborCost DECIMAL(10,2)` is a nullable approved total direct labor
expense, not a customer labor charge and not a live wage-rate calculation.
The recorded amount is its historical snapshot: later technician/catalog changes
cannot reprice it. A Manager uses the existing shared repair editor to record or
correct it with a reason. Cost-only corrections preserve all other repair fields,
including original labor hours and completion provenance. Cancelled repairs
cannot receive corrections. Repair history and audit retain before/after amounts
and correction reasons; normal advisor/technician reads omit internal expense.

A completed repair with missing cost remains a fact with NULL cost. Deliberate
zero is stored as 0.00. Completion still permits missing cost. No fictional
expense is added to ordinary fresh-build sample rows. A partial known-cost sum
is available in reconciliation, alongside the missing-cost count; quarterly
reportable expense/contribution remains NULL until all repairs in that group
have approved amounts. See the full [business rules](regional-financial-reporting.md).

## Snapshot, transactions and existing files

`load_warehouse.py` holds the DuckDB writer lock from before extraction through
loading; competing CLI writers fail rather than publish an older overlapping
snapshot later. It opens one MySQL session and one `WITH CONSISTENT SNAPSHOT,
READ ONLY` transaction for all eight InnoDB sources: Region, ServiceAppointment, Vehicle,
Invoice, InvoiceLineItem, Repair, PartsUsage and Part. Independent source totals
are queried in the **same read view**. No histories are joined into live facts,
which would repeat versions. Source DDL must not change during extraction.

The warehouse transaction includes schema initialization/replacement, staging,
dimensions, facts, LoadState and reconciliation. On any error the entire
transaction rolls back, including DDL. Readers retain the previous complete
state. Empty sources are valid and retain Unknown members. Reruns replace the
current full dimensional snapshot and capture updates/deletes without adding
duplicate facts; load IDs/clocks change while unchanged source metrics do not.

This change is fresh-build only. No installed MySQL database, account/grant,
warehouse file or migration/history artifact was modified. Existing version 2
warehouse files are incompatible and refused; create a new file for version 3.

The loader reuses the source-identity format, manages only `analytics`, and
preserves existing main tables and unrelated schemas. Appointment refresh/publication continues independently;
its checkpoint is neither reset nor advanced by the dimensional loader.
On a new file, the reused prototype helper also initializes `WarehouseSource`
and an empty main `ServiceAppointment`; the appointment refresh owns filling
that table. The dimensional snapshot does not make it current automatically.

For an installed file, obtain approval for the exact change, stop its writers
and retain a closed-file copy before modification.
Do not copy a live DuckDB file with an active WAL. Select the same source UUID and
database already bound to that file, or use a new file. An unrecognized analytics
schema, incompatible version/definition/catalog, extra tables/indexes, or external
dependencies cause refusal and rollback. There is no force/reset/CASCADE path
or automatic migration. A separately reviewed transition is required instead
of deleting the file.

Only the current model is supported; its internal schema version is 3. Fresh
offline full loads and first sweeps both create this same model directly.
The managed schema can be replaced only when its
stored SQL definition hash and live catalog signature match. LoadState records
the current analytical generation/snapshot, not a source watermark or history of
all runs. The sweep path adds its separate `etl.SweepState` revision and source
baseline atomically with row deltas; offline full loads remain supported.
Neither snapshot clock nor auto-increment ID is claimed to be a safe update
watermark. Selective log CDC remains future work; financial publication is now
implemented through the [recoverable sweep protocol](warehouse-sweeps.md#reporting-snapshot-and-recovery).

## Disposable verification

From the repository root, with the dependency installed through
[installation step 1](installation.md#install-the-python-dependency):

```bash
.venv-warehouse/bin/python -B -m unittest discover -s tests -p 'test_warehouse*.py' -v
```

Historical baseline verification (December 5, before regional support): all 23 warehouse tests passed (8 dimensional tests, 6 appointment prototype tests
and 9 sweep/publication tests) on December 5, 2026 with DuckDB 2.0.1, MySQL 26.7.0
and Python 3.14.2. The additional 5 reporting setup tests also passed. See the
[intraday verification results](warehouse-sweeps.md#disposable-verification).

Initial fictional ODS reconciliation:

| Measure | ODS = DuckDB |
| --- | ---: |
| Finalized invoices | 3 |
| Finalized invoice value | 491.94 |
| Completed repairs | 7 |
| Recorded labor hours | 7.75 |
| Eligible usage rows | 9 |
| Captured parts cost | 221.50 |
| Captured parts sales value | 526.84 |
| Captured parts spread | 305.34 |

The draft invoice is excluded even though its current header and line totals
differ. Tests cover rerun equality, primary-key grains, dimensional joins,
aggregate-before-join behavior, all quarter/year edges, leap day, Unknown region/
part/date, missing hours/customer reference, empty sources, appointment-only
file extension and refusal of modified/unrecognized schemas. A failure after loading
different invoice data but before commit restores old facts and old LoadState.
An actual concurrent ODS invoice finalization is invisible until the next
snapshot (491.94 then 612.90); a catalog repricing leaves usage costs at 221.50.
Read-only extraction leaves all ODS data unchanged. Restricted reader tests grant
only the explicitly extracted columns on their own private server. The original
appointment pipeline is exercised before/after dimensions in the same file,
retaining the `16 → 17 → 17` publication behavior. Installed databases, accounts,
grants, GUI configuration and warehouse files are not used for disposable writes.
