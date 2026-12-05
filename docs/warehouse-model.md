# Dimensional warehouse: current schema and metrics

The DuckDB `analytics` schema stores the dimensional model in the selected
warehouse file. The [intraday sweep/publication workflow](warehouse-sweeps.md)
uses this model, transactional checkpoints and separate financial MySQL tables.
It preserves the GUI, ODS, appointment tables in DuckDB and
`vsm_dev_reporting_dec6.AppointmentCounts`. The selected ODS remains
`vsm_dev_operational`, matching the GUI and appointment refresh.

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
| Actual labor cost | Unavailable; all `FactRepair.ActualLaborCost` values are SQL `NULL` | No labor expense can currently be calculated |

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
| `DimRegion` | One approved region definition; currently only Unknown | Key 0, code `UNKNOWN`, explicit missing-source assignment basis |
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
`QuarterlyInvoiceRevenue` and `QuarterlyPartsActivity` aggregate their own facts
before `QuarterlyActivity` combines them by quarter and region. This preserves
totals, but the different date/eligibility bases still make it contextual activity,
not a matched income/profit statement. Never sum invoice measures after drilling
to individual usage rows. The query examples deliberately expose no total-profit
or profit-margin calculation.

Monetary inputs are selected from MySQL as decimal **strings**, bound into typed
DuckDB staging columns and never converted through binary floating point.
Invoice/unit amounts use `DECIMAL(18,2)`, extended parts amounts
`DECIMAL(28,2)`, aggregate monetary outputs `DECIMAL(38,2)`, and labor hours
`DECIMAL(7,2)`. Integer quantities are cast to decimal before multiplication.
JSON reconciliation amounts are strings too.

## Missing source data and smallest justified next steps

There is no shop/site/location entity or geographic address/region on Customer,
Vehicle, Technician or ServiceAppointment. Customer/vehicle relationships support
traceability only, not geographic classification. Phone area codes, email,
technician names and the university's location are not geographic assignments.
Every current fact therefore joins to the explicit Unknown region. Missing
optional finalization dates use date key 0; a missing part label uses part key 0
while retaining `SourcePartID`. Missing vehicle lookup retains the appointment
and a NULL customer reference. Required business dates/keys and eligible repair
completion timestamps fail validation instead of silently losing facts.

No labor pay rate or actual labor expense is present in Repair, Technician or
their histories. Hours and labor line-item selling prices cannot supply it.
The smallest source addition would be an approved nullable actual labor-cost
amount captured at repair completion, mirrored in repair history and protected
through the completion/override procedures, audit and tests. A historical cost
rate plus the actual hours it applies to is another option; a current wage lookup
would not preserve history. The cost basis (payroll, burdened, contractor, etc.)
must be agreed first.

For region, first choose whether the business means service-shop geography or
customer geography. The smallest initial solution is an approved external
appointment-to-region mapping, fixed for the service event, plus a reviewed
region reference list; this need not change the ODS. If maintained operationally,
an effective-dated location/region reference and assignment captured by authorized
procedures/history would require a separately approved source change. No such
mapping, cost fields or ODS/grant changes are implemented by this milestone.
Even after adding labor expense, missing overhead/other expenses would still
prevent a claim of total profit.

## Snapshot, transactions and existing files

`load_warehouse.py` holds the DuckDB writer lock from before extraction through
loading; competing CLI writers fail rather than publish an older overlapping
snapshot later. It opens one MySQL session and one `WITH CONSISTENT SNAPSHOT,
READ ONLY` transaction for all seven InnoDB sources: ServiceAppointment, Vehicle,
Invoice, InvoiceLineItem, Repair, PartsUsage and Part. Independent source totals
are queried in the **same read view**. No histories are joined into live facts,
which would repeat versions. Source DDL must not change during extraction.

The warehouse transaction includes schema initialization/replacement, staging,
dimensions, facts, LoadState and reconciliation. On any error the entire
transaction rolls back, including DDL. Readers retain the previous complete
state. Empty sources are valid and retain Unknown members. Reruns replace the
current full dimensional snapshot and capture updates/deletes without adding
duplicate facts; load IDs/clocks change while unchanged source metrics do not.

The installed `warehouse/appointments.duckdb` was inspected before simplification:
it used model version 1 and contained 17 appointment rows plus 3 invoice, 7 repair
and 9 usage facts. After a complete rehearsal on a private copy and explicit user
approval, it was transitioned to the current model (internal version 2). All
stored business rows, source binding, original LoadID, snapshot metadata and
quarterly view results were preserved; only schema version/definition/catalog
metadata changed alongside relationship enforcement. The original file and a
comparison manifest are retained under ignored `warehouse/backups/`. No MySQL
data or grants changed. This was one-time local maintenance, not a runtime
compatibility path.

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

Only the current model is supported; its internal schema version is 2. Fresh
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

All 23 warehouse tests passed (8 dimensional tests, 6 appointment prototype tests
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
