# Fictional fresh-build demonstration data

`sql/06_sample_data.sql` remains authoritative for existing reference values,
employee accounts, workflow/security/GUI metadata and original fixture records.
None of those records was replaced, renumbered or assigned an invented expense
or region. The generated additions are entirely fictional; contact addresses
use `example.invalid`, names carry a Demo label and VINs use a DEMO prefix.
Additional technicians are directory records, not new employee/native/OIDC
accounts. Existing employee identity and authorization tests retain their scope.

`scripts/demo_seed.py:generate(anchor)` constructs related records with fixed
IDs in 1000..1999, decimal arithmetic and no randomness, database access or
external input beyond the anchor date. Region IDs 10/20 represent fictional
Northeast/West service areas, never inferred customer/technician residences.
There is no CLI that inserts these records into an installed database.

`scripts/build.py` defaults to `--seed-profile demo`. After loading the original
records, it injects the generated INSERTs at `BEGIN INITIAL HISTORY SNAPSHOTS`
in file 06, then executes the original snapshot initialization for **all mirrored** rows.
Triggers and application security follow in their unchanged order. The normal
`scripts/setup_gui.py` fresh-build command forwards these settings automatically;
there is no extra manual generation/import step. Build logs identify the profile,
UTC date, generator hash and generated SQL hash. Existing-database/account
collision refusal, schema fingerprints, foreign keys and security checks remain.

The default anchor is the current UTC build day. `--seed-date YYYY-MM-DD` on
either fresh-build entry point reproduces the additional dataset for a chosen
presentation date. Original file-06 fixtures still have their original fixed or
relative dates and observation clocks. The generated completed appointments span
the anchor day back through 215 days; active appointments span today through day
8. On the anchor day, additional data contributes 10 appointments (four completed,
six scheduled), eight completed repairs and four finalized invoices. UTC dates
are deliberate; the dashboard does not use the browser's local calendar day.

| Table | Original | Additional | Fresh total |
| --- | ---: | ---: | ---: |
| Region | 1 | 2 | 3 |
| Customer | 5 | 35 | 40 |
| Vehicle | 6 | 35 | 41 |
| Technician | 3 | 4 | 7 |
| UserAccount | 4 | 0 | 4 |
| Part | 6 | 18 | 24 |
| ServiceAppointment | 16 | 224 | 240 |
| Repair | 10 | 128 | 138 |
| Invoice | 4 | 80 | 84 |
| InvoiceLineItem | 9 | 240 | 249 |
| PartsUsage | 9 | 180 | 189 |
| AuditLog | 120 | 12 | 132 |
| RepairEstimate / EstimateLineItem | 4 / 9 | 0 / 0 | 4 / 9 |

Additional appointment statuses are 112 Completed, 50 Scheduled, 28 Checked In,
24 In Progress and 10 Cancelled. All 112 completed appointments have completed
repairs; eight have two tasks. Another eight active appointments have in-progress
repairs. All generated completed repairs have a completing technician, completion
time and fictional approved direct labor expense; noncompleted repairs retain
NULL expense. Labor hours range from 0.50 to 2.00 per task. Amounts are fixed
fictional opening balances constructed from hours and a demonstration allowance,
not evidence of real payroll, current employee rates or customer labor charges.
Original seven completed repair fixtures retain NULL cost, deliberately exposing
incomplete cost coverage. NULL contribution is correct for those groups.

64 generated invoices are Finalized and 16 Draft (fresh totals 67/17). Each has
three lines whose amounts sum exactly to its header. Parts usage snapshots are
historical consumption; seeded inventory is the closing balance **after** that
consumption, not stock that must be decremented a second time. Ten fresh parts
are below their minimum, including eight additional active parts. Generated
active bookings have no technician or vehicle overlap and fit six-hour slots.

The 12 additional AuditLog rows are labeled fictional imported observations,
following the existing file-06 observation model. They do not invent authenticated
sessions or temporal events. Initial histories remain version-1 Snapshot rows
with unknown valid-from/actor. Later region/expense corrections use the existing
Manager procedures and create real attributed temporal events/history. No guard,
trigger, workflow rule or permission was relaxed for seeding.

The fixture profile (`--seed-profile fixtures`) preserves the original dataset
and 54 SQL assertions for regression tests. The default adds 15 acceptance checks:
exact generated counts, region references, expense coverage, invoice line totals,
completion consistency and active scheduling. The schema contract remains 287
objects; only the reviewed seed/assertion input hashes change.

Regression commands, from the repository root:

```bash
.venv-warehouse/bin/python -B -m unittest discover -s tests -v
(cd web && npm test && npm run typecheck && npm run build)
(cd web && npm run test:integration && npm run test:gui-setup)
(cd web && VSM_BROWSER_CHANNEL=chrome python3 -B tests/support/run_mysql_integration.py --demo-data)
(cd web && VSM_BROWSER_CHANNEL=chrome npm run test:audit)
(cd web && VSM_BROWSER_CHANNEL=chrome npm run test:browser)
```

The Python suite includes a default-profile GUI build, independent ODS/warehouse
reconciliation, authorized corrections and a no-change sweep. The demo browser
suite uses a production Next app, private MySQL/Redis, local HTTPS test OIDC and
temporary Chrome profiles. It checks generated dashboard metrics, actual metric
links, filters, server pagination, Manager metadata corrections and access denial.
It does not verify the external Auth0 development tenant. Dashboard drill-downs
from `main` are integrated into this branch; see [dashboard behavior and browser
verification](dashboard-drilldowns.md). Both the `--demo-data` and
`--dashboard-browser` integration suites remain available after the merge.
