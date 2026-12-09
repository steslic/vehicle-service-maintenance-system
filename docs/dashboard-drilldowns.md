# Daily operational dashboard and drill-down verification

## Review state

Implemented on `feature/dashboard-drilldowns`, created from verified local `main`
at `b7faf41215919b4028a0283314486fb769524e11`. Local `origin/main` matched that
commit; no remote fetch was used to claim remote freshness. Git connectivity
verification passed. The original worktree remained on `main` with its existing
`web/next-env.d.ts` edit preserved. The feature uses a separate worktree at
`/private/tmp/vsm-dashboard-drilldowns`. No repository commit, push, merge, or PR
was made during initial implementation verification; publication is tracked by
the repository's subsequent commit and pull-request history.

## Existing functionality reused

The existing implementation already provided the five metric cards, appointment
and repair status breakdowns, metric links, live ODS aggregates, independently
authorized API routes, filtered/sorted server pagination, virtualized grids, and
record-detail navigation. It also had API tests for metric/grid consistency,
native read denials and assignment restrictions.

This change extends `getDashboard`, `DashboardSummary`, `OperationalApp`, the
shared `FilterForm`, `GuiCatalog`, and the existing viewport cache. Operational
list/detail APIs, fixed record projections, database views/procedures, workflow
transitions, validations, and read policy are reused. There is no new dashboard
query architecture or business status list.

The gaps addressed are selection of a report day, catalog labels/order and
clickable zero-count statuses, detection of overlapping cached rows after
concurrent edits, and a real-browser demonstration covering the full flow.

## Counting rules and drill-down mappings

The report day defaults to MySQL `UTC_DATE()`. `/dashboard?date=YYYY-MM-DD` and
`/api/dashboard?date=YYYY-MM-DD` select another day. All daily ranges are
`[date 00:00:00, next date 00:00:00)`. Stored DATETIME values are compared directly
with these UTC calendar bounds; no local-time conversion is introduced.

| Displayed metric | Counting rule | Drill-down |
| --- | --- | --- |
| Scheduled appointments | Count ServiceAppointment rows with AppointmentDateTime on the report day, including all statuses. This is scheduled day, not creation day or only the Scheduled status. | `/appointments?date=<day>` |
| Each appointment status, including In Progress, Completed and Cancelled | Count those same appointments whose **current** Status equals the selected `appointment_status` ValueCode. The transition need not have occurred on the report day. Every catalog status appears, including zero. | `/appointments?date=<day>&status=<code>` |
| Daily repairs | Count Repair rows with RepairDateTime on the report day, all statuses. | `/repairs?date=<day>&dateField=repair` |
| Completed repairs | Count Repair rows with CompletionDateTime on the report day. | `/repairs?date=<day>&dateField=completion` |
| Daily revenue | Exact DECIMAL sum of Invoice.TotalAmount for current Finalized invoices with InvoiceDate on the report day. No line-item join or double counting. | `/invoices?date=<day>&status=Finalized` |
| Low-inventory parts | Count Part rows with QuantityOnHand strictly below MinimumInventoryLevel, including inactive parts; independent of report day. | `/parts?lowInventory=true` |
| Each repair workload status | Count Repair rows by current `repair_status` ValueCode across **all dates**. Open and In Progress remain separate drill-downs; no combined business status is invented. | `/repairs?status=<code>` |

Revenue is invoiced value, not cash receipts. Its amount matches the sum of the
qualifying invoice rows; the invoice grid's `total` is a record count, not money.
No currency/payment policy is added. Zero revenue is `"0.00"`.

## Metadata and authorization

The dashboard projects the existing validated `gui_filter_appointments.date`
descriptor into `filters` in its API response. The shared filter renderer accepts
a caller-owned destination and can omit pagination settings for this date form.
No new metadata rows or migration are needed. Date bounds are checked on both
client and server; duplicate or invalid dates are rejected. `appointment_status`
and `repair_status` supply status codes, labels and DisplayOrder. Missing metadata,
unsupported stored statuses, or missing catalog read columns fail closed with
`503 GUI_METADATA_UNAVAILABLE`.

List columns, labels, field types, status labels, filter controls, detail screens
and actions continue to use the existing validated GUI/workflow catalog. Numeric
record IDs remain internal grid keys, with business-label links to the existing
detail screens. Presentation metadata cannot expand fixed SQL projections.

Managers and Service Advisors retain shop-wide dashboard/list access. Technicians
retain assigned appointments/repairs and authorized parts access, with the
shop-wide dashboard/invoices denied. Each API independently authenticates and
resolves the current employee role, active technician linkage and Service
registration within its read snapshot. Assignment predicates apply to both
counts and rows. Browser role/technician hints do not grant access; inaccessible
record details return 404. Native MySQL SELECT remains an independent gate.

There are no changes to roles, grants, delegations, procedure authorization,
OIDC, Redis sessions, warehouse loading or reporting. The dashboard now uses the
already-supported GUI catalog profile; an installation missing that profile must
follow the existing separately approved setup/maintenance process.

## Page requests and concurrent changes

Each viewport or page change issues a separate bounded API request. The existing
viewport size calculation requests 4–100 rows, retaining at most three batches.
The APIs default to 25 rows and reject sizes outside 1–100. MySQL applies filters,
sorting, LIMIT and OFFSET; the browser never downloads a business table to page
it. Default appointment order is AppointmentDateTime, AppointmentID; all reviewed
sorts include a unique key tie-breaker. Record links open the existing detail API.

One read-only REPEATABLE READ snapshot contains all dashboard metrics. Each grid
request independently resolves authorization, counts and fetches its page in one
snapshot. On unchanged data, all count metrics match their filtered grid totals;
page order is stable and does not repeat records. The revenue exception is the
explicit amount-versus-record-count distinction above.

There is no shared snapshot spanning dashboard and later HTTP requests. Changes
can alter counts, membership and row positions. Changed totals invalidate cached
pages. If a same-count reorder causes a record to overlap another cached page,
the browser clears cached records/totals and offers a reload instead of displaying
duplicates. Empty metrics remain clickable, empty pages display their filtered
zero total, and stale date/identity results are hidden while loading.

## Verification

Verification performed December 9, 2026. The final runs use Node 24.23.0, matching
CI's Node 24 major, with disposable MySQL 26.7.0 and Redis 8.12.0, private HTTPS
OIDC, and installed Chrome selected
through `VSM_BROWSER_CHANNEL=chrome`. The initial system Node 25 was outside the
declared engines; its results are superseded by the supported-runtime runs.
Playwright's bundled Chromium was absent; no application APIs are mocked in the
new real-browser integration suite.

| Command from `web/` | Final result | Evidence covered |
| --- | --- | --- |
| `npm test` | PASS: 844 tests, 37 files | Metric values/links, catalog labels and zero counts, date bounds, loading/stale-date/error/retry states, role checks, filters, bounded cache, concurrent overlap/reload. |
| `npm run test:integration` | PASS: 155 tests | Real daily counts and sums, selected-day midnight boundaries, all status totals, one-row pages and sorting without duplicate IDs, technician restrictions, authentication and native denials. Fresh schema: 52 installation assertions and object contract passed. |
| `VSM_BROWSER_CHANNEL=chrome npm run test:dashboard` | PASS: 4 tests | Production HTTPS dashboard → date → metric → separate page/sort requests → ODS detail; SQL LIMIT inspection; zero-result status grid; technician 403/404, hidden controls and unsigned 401. Fresh GUI setup verifies its exact existing grants/delegations. |
| `VSM_BROWSER_CHANNEL=chrome npm run test:browser` | PASS: 18 tests | Existing metadata/navigation/forms/viewport regressions plus concurrent overlap recovery; browser API fixtures. |
| `npm run build` | PASS | Production Next/Webpack build and generated route types. |
| `npm run typecheck` | PASS | Application, unit/API/browser tests and generated routes. |
| `git diff --check` | PASS | Tracked patch whitespace. |

The new `test:dashboard` command extends the existing private-server runner and
is included in CI after the production build and browser installation. The
complete Python/warehouse regression suite and hosted CI were not run for this
change. No installed `vsm_dev_operational` was opened or modified; no existing
accounts, roles or grants were reset. All database-writing tests used disposable
private servers, whose fixture accounts and data were removed with those servers.

## Exact changed files

| Area | Files |
| --- | --- |
| Runtime | `web/src/app/api/dashboard/route.ts`, `web/src/lib/server/dashboard.ts`, `web/src/lib/operational-contract.ts`, `web/src/components/dashboard-summary.tsx`, `web/src/components/operational-app.tsx` |
| Shared filter/grid extension | `web/src/components/filter-form.tsx`, `web/src/lib/filter-contract.ts`, `web/src/components/viewport-grid.tsx`, `web/src/lib/grid-window.ts`, `web/src/lib/client-api.ts` |
| Unit/component tests | `web/tests/business-routes.test.ts`, `web/tests/operational-ui.test.tsx`, `web/tests/dashboard-ui.test.tsx`, `web/tests/filter-form-ui.test.tsx`, `web/tests/grid-window.test.ts`, `web/tests/read-oidc.test.ts` |
| Integration/browser tests | `web/tests/api.integration.test.ts`, `web/tests/dashboard-browser.integration.test.ts`, `web/tests/support/run_mysql_integration.py`, `web/e2e/navigation.spec.ts`, `web/e2e/viewport.spec.ts` |
| Commands and CI | `web/package.json`, `web/playwright.config.ts`, `.github/workflows/database-ci.yml` |
| Documentation | `docs/dashboard-drilldowns.md`, `docs/web-api.md`, `docs/testing-plan.md`, `web/README.md` |

The navigation fixture now returns distinct, sorted page records; previously it
repeated repair #9 on every page, which correctly tripped the new overlap guard.

## Remaining limits and demonstration

Counts are live per request, not a persistent historical snapshot. Concurrent
changes outside the bounded cache can still shift offsets, skip or repeat a
record across separate navigations; refresh reconciles current membership. Deep
OFFSETs and aggregate counts may be costly on large tables. The existing cache
and indexed range predicates are retained; no new indexes/schema objects are added.

There is no new per-technician daily workload aggregate: the dashboard retains
its existing all-date repair status workload, and the dedicated Workload screen
is unchanged. Customer contact/name fields are not added to operational grid
projections. Existing metadata determines whether IDs/assigned-technician fields
appear in a grid or only in details. Technician dashboard access is not expanded.
The installed application/database/provider was not deployed or exercised.

For a local demonstration on an already configured application, sign in as a
Manager or Service Advisor, open `/dashboard`, choose a report day with existing
appointments, and apply filters. Click Scheduled appointments or an appointment
status, use Next/Previous or scroll, then open a vehicle link to its ODS record.
Use the browser Network panel to observe separate `/api/appointments` requests
with the selected date/status, bounded `pageSize`, and changing page/sort values.
For a reproducible demonstration without installed data or credentials, build
and run `npm run test:dashboard` on the disposable stack.
