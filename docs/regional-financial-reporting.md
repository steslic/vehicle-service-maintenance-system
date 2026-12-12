# Regional financial reporting — fresh builds only

Design recorded before implementation, December 9, 2026.

Existing source: Repair.LaborHours, immutable PartsUsage cost/selling snapshots,
finalized Invoice totals and event dates. There is no service site, geography,
wage rate, payroll ledger or internal labor expense. DimRegion and
FactRepair.ActualLaborCost already exist as Unknown/NULL placeholders.

Approved implementation assumptions:

* Region is the geographic service area where this appointment's work occurred.
  ServiceAppointment.RegionID defaults to 0 (Unknown). Customer and technician
  residences never supply attribution. All invoice, repair and usage facts inherit
  the appointment assignment. A Manager can correct even a closed appointment's
  region, with a reason, without changing operational dates/status/assignments.
* Region is a normalized immutable reference: RegionID, RegionCode, RegionName.
  Original fixtures seed only Unknown. Default fresh builds additionally include
  explicitly fictional Northeast/West demo definitions and assignments, described
  in [the seed-data reference](demo-seed-data.md). Approved positive IDs/codes/names are inserted by the
  schema owner; ordinary employees cannot create, relabel or delete definitions.
  Definitions have no changing versions; appointment assignments have full temporal
  history and audit. No existing sample record receives a guessed region.
* Repair.ActualLaborCost is an approved **total internal direct labor expense**
  for that repair, DECIMAL(10,2), nullable. No current hourly rate is consulted and
  customer labor charges are never used. A Manager records/corrects it with a
  required reason through a dedicated procedure. The procedure validates a canonical amount string (at most two decimal places)
  before casting to DECIMAL, so parameter rounding cannot create a zero expense
  from a tiny nonzero input. The recorded amount is itself the historical snapshot; no mutable rate dependency exists. NULL means unknown;
  0.00 means a deliberately approved zero. Existing LaborHours are unchanged.
  Completed repairs become reportable only with their recorded cost; completion
  remains possible with unknown cost. Cost-only corrections retain completion
  metadata, preserve workflow locks and produce new history/audit versions.
* Aggregate invoice revenue on InvoiceDate; parts and labor on repair completion
  date. Aggregate each fact independently before combining quarter/region groups.
  ActualLaborCost and ActivityContribution are NULL if any completed repair in
  that group lacks a cost. MissingLaborCostCount and CompletedRepairCount expose
  coverage. No repairs in a group means zero labor expense. ActivityContribution
  = finalized invoice value - captured parts cost - actual labor cost. This is a
  mixed-event-date activity contribution, not matched-period or net profit. It
  excludes overhead, taxes, discounts not captured separately, payroll burdens
  not in the approved cost, and other expenses. Parts sales are never added to
  invoice revenue. Single implicit currency remains an ODS assumption.
* Preserve source binding, exact decimal extraction, complete-snapshot publication,
  revision checks and transactional rollback. Extend snapshot-diff sources so
  reference/assignment/cost corrections update all dependent facts and remove stale
  groups. Do not change the appointment insertion checkpoint.
* Use shared metadata forms and Manager-only delegations for the two new actions.
  Internal costs are excluded from advisor/technician projections and native reads.
  Manager audit/history retains the values and correction reasons.

Only authoritative fresh-build definitions change. Older ODS/reporting databases
and warehouse version 2 files are incompatible and receive no automatic upgrade.
Use new database names, a new warehouse path and fresh application principals on
an isolated server. No migration scripts or history are changed.

## Fresh installation commands

Run from this feature worktree. First follow [installation steps 1–2](installation.md#1-prepare-a-fresh-server-and-tools)
to initialize a **new socket-only MySQL instance** in a private temporary directory
and bootstrap new admin/developer accounts scoped to both new databases. Those
steps show readiness verification and private credential prompts. Use:

```bash
ODS_DATABASE=vsm_dev_regional_ods
REPORTING_DATABASE=vsm_dev_reporting_regional
# DEV_SOCKET must be the new private server socket from installation step 1.
# WAREHOUSE_FILE must be a new path inside that same private directory.

python3 -B scripts/setup_gui.py --mysql "$MYSQL_BIN" --socket "$DEV_SOCKET" \
  --database "$ODS_DATABASE" -p --admin-password --service-password

.venv-warehouse/bin/python -B scripts/setup_reporting.py \
  --mysql "$MYSQL_BIN" --socket "$DEV_SOCKET" --database "$REPORTING_DATABASE"

.venv-warehouse/bin/python -B scripts/load_warehouse.py \
  --mysql "$MYSQL_BIN" --socket "$DEV_SOCKET" \
  --ods-database "$ODS_DATABASE" --warehouse "$WAREHOUSE_FILE"

.venv-warehouse/bin/python -B scripts/sweep_warehouse.py \
  --mysql "$MYSQL_BIN" --socket "$DEV_SOCKET" --ods-database "$ODS_DATABASE" \
  --reporting-database "$REPORTING_DATABASE" --warehouse "$WAREHOUSE_FILE"

# Independent appointment pipeline; its insertion checkpoint is unchanged.
.venv-warehouse/bin/python -B scripts/refresh_warehouse.py \
  --mysql "$MYSQL_BIN" --socket "$DEV_SOCKET" --ods-database "$ODS_DATABASE" \
  --reporting-database "$REPORTING_DATABASE" --warehouse "$WAREHOUSE_FILE"
```

Repeat the sweep command for intraday financial updates. The offline full load
is optional; initial sweeps can create the model directly. Do not use the existing
installed socket/databases/warehouse, `--dev-reset`, or `--add-financials` for this
feature's installation. Older installations require a separately scoped future
transition; no migration is provided. Existing migration-related files remain
unchanged. Browser OIDC and Redis configuration follow installation step 4 with
`MYSQL_DATABASE` set to the new ODS; no authentication implementation changed.

An authorized schema owner can add approved immutable reference definitions using
`INSERT INTO Region (RegionID,RegionCode,RegionName) VALUES (...)` on the new ODS.
Choose documented business service-area boundaries; IDs must be positive, codes
unique uppercase identifiers, and names descriptive. Definitions cannot be
relabeled/deleted. Managers then select a region through the appointment editor.
No region guesses or amounts are inserted into the production seed.

## Reproducible verification

```bash
.venv-warehouse/bin/python -B -m unittest discover -s tests -v
cd web
npm ci
npm run typecheck
npm test
npm run test:integration
npm run test:gui-setup
```

The Python harness always initializes its own private socket-only MySQL servers;
warehouse files and reporting tables are disposable. `test_regional_financials.py`
prints the controlled fictional initial and incremental ODS → DuckDB → MySQL
reporting results and tests publication rollback/retry without altering grants.
The web integration harness uses private MySQL, private Redis and a local HTTPS
OIDC issuer. It never falls back to installed services.

## Executed fictional demonstration

The focused private-server test performed an offline initial load, a financial
baseline publication, permitted Manager corrections, a failing publication and
an unchanged retry. Q4 2026 output actually observed:

| Run | Region | Invoice count | Finalized value | Parts cost | Parts sales | Parts spread | Labor expense | Activity contribution |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Initial | NORTHEAST | 1 | 49.98 | 4.50 | 9.99 | 5.49 | 25.25 | 20.23 |
| Initial | WEST | 1 | 399.97 | 92.00 | 209.97 | 117.97 | 25.25 | 282.72 |
| Incremental correction | WEST | 2 | 449.95 | 96.50 | 219.96 | 123.46 | 55.75 | 297.70 |

The corrected Northeast appointment moved to West; its labor expense changed
from 25.25 to 30.50. The Northeast row disappeared after complete snapshot
publication. The unchanged retry wrote no warehouse row deltas, retained the
new revision and published the corrected report. A further repeat kept the same
payload hash and business amounts.

Other sample work remained explicitly Unknown: Q4 parts cost 125.00, parts sales
306.88, spread 181.88, five missing repair expenses, NULL labor and NULL contribution.
A Q3 Unknown invoice of 41.99 remained in its business-date quarter with no Q3
repair expenses. This illustrates why event-date activity is not a matched
profit statement and why Unknown/NULL must remain visible.

Across all groups, finalized revenue stayed 491.94 and captured parts cost
221.50. No invoice or expense was duplicated by regional reassignment. These
are fictional test results from disposable databases, not installed business data.

## Delivered implementation

The prior architecture already provided invoice/repair/usage fact grains,
finalized header revenue, captured parts valuations, calendar dimensions,
read-only snapshot extraction, source binding, incremental snapshot differences,
revision checkpoints and atomic MySQL publication. This implementation extends
those components rather than adding another warehouse expense fact or loader.

| Authoritative ODS change | Exact definition / behavior |
| --- | --- |
| `Region` | `RegionID INT` PK, nonnegative; `RegionCode VARCHAR(64)` ASCII case-sensitive unique uppercase identifier; `RegionName VARCHAR(100)` nonblank. ID 0/code UNKNOWN/name Unknown reserved; UPDATE and DELETE refused. |
| `ServiceAppointment.RegionID` | `INT NOT NULL DEFAULT 0`, indexed FK to Region. New appointments start Unknown; Manager records service attribution with a reason. |
| `ServiceAppointmentHistory.RegionID` | Same integer/default, included in snapshots, change detection, before/after JSON and temporal events; no history FK, matching existing historical retention policy. |
| `Repair.ActualLaborCost` | Nullable `DECIMAL(10,2)`, nonnegative CHECK, at most 99,999,999.99. Existing LaborHours definition and sample values unchanged. |
| `RepairHistory.ActualLaborCost` | Mirrored nullable `DECIMAL(10,2)`, captured on initial snapshots and every changed repair version. |
| `sp_SetAppointmentRegion` | `(AppointmentID INT, RegionID INT, Reason VARCHAR(500), ActorUserID INT)`; existing identity/delegation/transaction/diagnostic protocol. |
| `sp_RecordRepairLaborCost` | `(RepairID INT, ActualLaborCost VARCHAR(64), Reason VARCHAR(500), ActorUserID INT)`; canonical decimal input validated before DECIMAL conversion; NULL supported. |
| Closed-record guards | Allow only the corresponding field correction with protected Manager procedure context/reason and all other ordinary fields equal. Existing scheduling/completion/financial workflow restrictions remain. |

The reference table is immutable configuration rather than changing temporal
master data. Its assignments, which determine financial grouping, receive full
existing temporal/audit coverage. Geographic boundary definitions and direct
labor expense evidence remain business-owner inputs, not inferred data.

Warehouse version 3 reads eight explicit source projections in one consistent
read-only transaction, adding Region plus appointment RegionID and repair cost.
It populates the existing DimRegion and FactRepair.ActualLaborCost, preserves all
fact keys and date roles, validates fact-to-appointment geography, and reconciles
known labor totals plus missing counts. Existing snapshot differences propagate
corrections through all dependent facts; unchanged facts remain unchanged.

`QuarterlyLaborActivity` aggregates repair expenses/counts independently of
invoice and usage facts. `QuarterlyActivity` combines the three already aggregated
grains using the union of quarter/region keys, including labor-only quarters.
`QuarterlyFinancials` adds CompletedRepairCount, MissingLaborCostCount,
CapturedPartsSpread and ActivityContribution, and permits nonnegative known labor
expense. Coverage/formula CHECKs protect the published numbers. The
FinancialPublication schema, ownership/revision protocol, reporting transaction
and retry logic remain intact. Appointment refresh/checkpoint behavior is intact.

GUI changes use IndicatorValue metadata, fixed typed bindings and the shared
form renderer. Fresh setup now verifies 360 GUI rows, 35 public service EXECUTEs,
59 resolved delegations and a 287-object ODS contract (42 tables, 46 procedures,
4 functions, 6 views and 189 triggers). Native Advisor reads use a precise Repair
column list excluding internal cost; technicians retain their restricted view.
Manager-only audit/history allowlists include cost and geography. No new
OIDC/session/authentication code, migration framework or deployment service exists.

Remaining accounting limits: manual approved expense basis; no wage/payroll
integration; no site master or automatic address mapping; single implicit
currency; parts consumption valuation rather than purchase-lot accounting;
no separate tax/discount/payment/overhead ledger. Source scanning remains O(source
size), with incremental target application. Region corrections deliberately
restate prior quarter groups. None of these measures is labeled net profit.

All project changes remain uncommitted on `feature/regional-financial-reporting`
from local main `b7faf41` in `/private/tmp/vsm-regional-financial-reporting`.
The original worktree's generated `web/next-env.d.ts` edit was preserved.
No push, merge or pull request was made; installed databases, warehouse files,
credentials/grants/accounts and migration artifacts were never changed.

## Final executed verification — December 9, 2026

| Command / suite | Passed | Failed | Skipped |
| --- | ---: | ---: | ---: |
| `python -B -m unittest discover -s tests -v` (fresh private MySQL and DuckDB) | 406 | 0 | 0 |
| Fresh-build `sql/07_tests.sql` assertions (also executed during builds above) | 54 | 0 | 0 |
| `npm test` (Vitest unit/component tests) | 836 | 0 | 0 |
| `npm run test:integration` | 153 | 0 | 0 |
| `npm run test:gui-setup` | 28 | 0 | 0 |
| `VSM_BROWSER_CHANNEL=chrome npm run test:audit` | 177 | 0 | 0 |
| `VSM_BROWSER_CHANNEL=chrome npm run test:browser` | 17 | 0 | 0 |

`npm run typecheck`, `npm run build` and `git diff --check` succeeded. Browser
verification used installed Chrome with new temporary profiles; no existing
browser profile or external identity-provider account was used. SQL assertion
counts overlap the Python fresh-build checks and should not be added as distinct
Python test cases. The regional test file contributes 11 focused tests, including
the actual reporting demonstration, exact sub-cent rejection, historical expense
stability, missing versus zero, authorization and late-history-failure rollback.

The preliminary full Python run had 392 passes and 13 failures: stale object-count
expectations and the demonstration failure-injection setup. Those were corrected;
the final clean full run above passed 406/406, including the additional rollback
test. Earlier reporting CHECK-definition and GUI default-action ordering issues
were corrected before these final successful runs.

Verification reused installed dependency directories through temporary local
symlinks. Those symlinks were removed after testing and are absent from the diff.
No dependencies or framework versions were changed.

## Exact changed files

The review patch includes every tracked modification and the three new source/doc
files below. No migration or migration-history file is included. The patch is an
uncommitted working-tree diff against local main `b7faf41`.

```text
.github/workflows/database-ci.yml
README.md
docs/erd.md
docs/gui-metadata.md
docs/installation.md
docs/regional-financial-reporting.md
docs/warehouse-erd.md
docs/warehouse-model.md
docs/warehouse-reporting.md
docs/warehouse-sweeps.md
scripts/gui-setup-policy.json
scripts/schema_validation.py
scripts/service-access-policy.json
scripts/setup_gui.py
scripts/warehouse_model.py
scripts/warehouse_sweeps.py
sql/01_schema.sql
sql/02_indexes.sql
sql/03_views_reports.sql
sql/04_procedures.sql
sql/05_triggers_roles.sql
sql/06_sample_data.sql
sql/07_tests.sql
sql/08_application_security.sql
sql/demo.sql
sql/reporting/financial.sql
sql/reporting/financial_power_bi_pull.sql
sql/schema_contract.json
sql/warehouse/load.sql
sql/warehouse/queries.sql
sql/warehouse/schema.sql
tests/actor_test_support.py
tests/operation_contract.py
tests/temporal_contract.py
tests/test_build.py
tests/test_build_accounts.py
tests/test_current_build_cli.py
tests/test_demonstration.py
tests/test_error_handling.py
tests/test_gui_metadata.py
tests/test_gui_setup.py
tests/test_gui_setup_policy.py
tests/test_procedure_operations.py
tests/test_reference_identity.py
tests/test_regional_financials.py
tests/test_schema_validation.py
tests/test_security_provisioning.py
tests/test_service_provisioning.py
tests/test_service_provisioning_policy.py
tests/test_temporal_history.py
tests/test_warehouse_model.py
tests/test_warehouse_sweeps.py
web/playwright.config.ts
web/src/lib/audit-contract.ts
web/src/lib/audit-rejections.ts
web/src/lib/record-contract.ts
web/src/lib/server/audit.ts
web/src/lib/server/gui-metadata.ts
web/src/lib/server/history-sources.ts
web/src/lib/server/maintenance-bindings.ts
web/src/lib/server/maintenance-limits.ts
web/src/lib/server/maintenance.ts
web/src/lib/server/read-policy.json
web/src/lib/server/read-policy.ts
web/tests/api.integration.test.ts
web/tests/audit-rejections.test.ts
web/tests/gui-metadata.test.ts
web/tests/gui-setup.integration.test.ts
web/tests/read-policy.test.ts
web/tests/regional-forms.test.tsx
web/tests/support/run_mysql_integration.py
web/tests/support/workflow-audit.ts
web/tests/workflow-browser.integration.test.ts
```
