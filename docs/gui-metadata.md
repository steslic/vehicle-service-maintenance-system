# Database-authored GUI metadata and viewport grids

The operational GUI reads its screen definitions and validation constraints from
`IndicatorValue`, alongside the existing workflow and reference metadata. Screen
configuration is data; fixed SQL projections, typed procedure adapters, authenticated
identity mapping, read policy and native authorization remain code/security boundaries.
There is no generic SQL executor or metadata permission editor in the browser.

Appointment grid and detail region names use the shared `regionName` projection,
resolved from `ServiceAppointment.RegionID` through the existing `Region` table.
The `gui_detail_appointments.regionName` text field enables both displays with
`grid: true`; region 0 resolves to the existing "Unknown" reference row. Fresh
GUI setup seeds this field and verifies all 361 GUI metadata rows. The operations
read profile includes only the region ID needed for the join and the region name.
Manager-only region assignment and correction actions retain their existing
authorization. Existing installations require separately approved metadata and,
where needed, read-profile updates; setup does not apply them to occupied targets.

See [operational creation and editing](gui-operations.md) for the current screens,
procedure mapping, API and limitations.

## Automated fresh-database setup

The [fresh-installation guide](installation.md) owns the complete command order.
Create both setup-account scopes at [step 2](installation.md#2-create-accounts-with-both-database-scopes),
then use [step 3](installation.md#3-build-the-ods-and-provision-the-gui-service) to
invoke `setup_gui.py` directly. Do not pre-run the builder: an existing ODS or
pre-created application roles/native people cause refusal. The wrapper uses the
existing builder and provisioner; no manual SQL seed, delegation manifest editing
or later GUI activation is required.

GUI setup requires an absent `vsm_dev_operational` and unused project principal
names at every MySQL host. It checks the three application roles, four native
fixture-person names and `shop_service`/`shop_service_calls`; the
[installation prerequisites](installation.md#1-prepare-a-fresh-server-and-tools)
list them explicitly. Existing setup logins are expected. These checks apply
server-wide, so another database name does not bypass them. The current installed
server is not a fresh target while its project principals exist.

The command neither starts a server nor grants itself missing setup authority.
It uses the confirmed absolute socket and a separate authorized non-root owner
(`vsm_developer` by default). It never reads or overwrites `web/.env.local`, resets
the ODS, deletes accounts or repoints an existing service. The guide includes an
optional `--plan` invocation, which performs only read-only preflight; a plan
alone does not install or configure the GUI.

Automation can inject `MYSQL_PWD`, `VSM_ADMIN_PASSWORD`, and `VSM_SERVICE_PASSWORD`
from a secret manager instead of prompt flags. Alternatively, replace
`--service-password` with `--service-password-file /absolute/private/password-file`;
the existing private-file rules require a current-user-owned regular 0600/0400
file and reject symlinks. The wrapper forwards only the credentials each child
tool needs. Captured child output and temporary build logs/manifests remain in a
private temporary directory and are removed on normal exit; public progress and
failure messages contain no raw SQL, driver output or credentials.

The setup performs these steps in order and stops at the first failure:

1. Validate inputs and privileges and refuse existing databases/project principals.
   A setup lock serializes cooperating GUI setups. Existing build/security locks
   and overwrite protection remain in the child tools.
2. Run `build.py --with-application-security`, including all current SQL, the 361
   GUI metadata rows, 52 installation assertions and all 282 object/definer checks.
   It creates the native application roles, **without native demo logins or sample
   passwords**. `UserAccount` demo identities still come from the ordinary seed.
3. Resolve `mgr_mike`, `sa_amy`, and `tech_ben` from current `UserAccount` rows and
   verify exact usernames, expected roles, distinct valid IDs and active technician
   linkage. Build the 57 exact pairs from the reviewed
   [GUI setup policy](../scripts/gui-setup-policy.json), never assumed numeric IDs.
4. Run `provision_service.py --plan`, verify the exact fresh plan, then `--apply`
   with all eight profiles: `operations`, `gui`, `metadata`, `audit`, `history`,
   `appointment-create`, `appointment-options`, `maintenance`. The service receives only their
   reviewed column SELECTs, its dedicated default role and Service registration.
5. Require a repeat service plan to be `noop`, verify fresh service connections,
   actual bounded reads of every approved table, complete GUI metadata, and schema
   compatibility. Only then print `GUI SETUP SUCCESS` and the resolved identity map.

The [GUI setup policy](../scripts/gui-setup-policy.json) owns the exact
person/procedure matrix. The [operational mapping](gui-operations.md#procedure-mapping)
describes the available work: **33 distinct EXECUTE grants and 57 exact delegations**.
The service has reviewed column SELECTs and public procedure EXECUTEs only;
unrestricted audit access, internal writers, business DML and grant/admin options
remain denied. Technician scope includes assigned appointments/repairs and permitted reference
reads; see the [role matrix](gui-operations.md#role-permissions).

After success, follow [installation step 4](installation.md#4-configure-and-start-the-gui-against-the-same-ods)
for the private GUI environment and HTTPS startup. `MYSQL_DATABASE` and the
warehouse's `ODS_DATABASE` must both be `vsm_dev_operational`; use the chosen
service password and the same selected socket. Provider subjects, Redis and
session secrets remain external configuration; use the verified IDs printed by
setup for subject mappings.

An error returns nonzero and never reports GUI readiness. DDL/native grants can
commit before a later failure, so retain partial state for inspection. The command
does not automatically roll back grants, delete accounts, rotate passwords or
reset the schema; rerunning against an existing/partial target refuses safely.
Use the reported stage and existing validation/provisioner diagnostics after
reviewing that state. A new fresh setup needs an available authorized namespace.

`npm run test:gui-setup` tests this exact command on disposable MySQL/Redis/OIDC
services, then exercises real protected GUI APIs and allowed/disallowed mutations.
It does not add the broader workflow delegations used by the legacy API test
fixture. Initial readiness, reads, booking and status execution are checked with
no native person logins. Test-only native accounts are created later solely to
arrange the retained baseline workflow fixture. New create/edit scenarios use only
the GUI API. The database suite also verifies exact grants, 57 pairs, changed
employee IDs, refusal/rerun behavior and failure/secret handling. CI runs both.

## Catalog contract

The `-- BEGIN GUI METADATA` / `-- END GUI METADATA` block in
[`sql/06_sample_data.sql`](../sql/06_sample_data.sql) seeds 349 namespaced rows.
The existing 99 reference rows are retained, making 448 initial indicator values.
For `gui_*` namespaces, `Description` contains a validated JSON descriptor (at most
255 characters per row); `ValueCode` identifies the screen, field or action and
`DisplayOrder` determines layout order. Existing business domains keep their
ordinary descriptions and reference codes. No tables or procedures were added.

| Namespace | Meaning |
| --- | --- |
| `gui_manage`, `gui_manage_<resource>` | Editor titles and reviewed record fields |
| `gui_screen` | Supported screen titles, help and visible `recordLabelKey` |
| `gui_detail_<resource>` | Operational detail/grid fields, types, order, category domains and grid visibility |
| `gui_grid_<view>` | Audit/history column order and labels, using reviewed publication renderers |
| `gui_action` | Labels and field-domain references for approved procedure adapters |
| `gui_form_*` | Input types, labels, order, required flags, bounds, dependencies and collection item domains |
| `gui_form` | Explicit declarations for actions with no editable parameters |
| `gui_create` | Creation-screen headings and help |
| `gui_filters`, `gui_filter_<view>` | Filter layout, defaults, indicator choices and validation |
| `gui_keys_*` | Numeric key labels/bounds within the history reader's allowed key shapes |
| `gui_inventory_filter`, `gui_repair_date_field` | Reference choices used by filters |
| `gui_collection`, `gui_collection_repair_parts` | Related parts-used table title, empty state and approved display fields |

Operational `recordKey` identifies the existing primary key. Fresh metadata puts
Appointment ID, Repair ID, Part ID, and Invoice ID first in their summary grids.
The shared renderer links both `recordKey` and the visible `recordLabelKey` to the
same detail page, preserving vehicle/repair/part name links. Related security and
metadata identifiers are not added. Existing installations can enable these
columns with a separately approved update of the four existing metadata rows;
no rebuild or additional read grants are needed. The repair collection has a fixed
nonfinancial SQL projection and a code-owned 100-row cap; metadata controls its
labels/order but cannot change its query or assignment boundary.

Supported form primitives are text, integer, exact decimal, date, datetime, record lookup, indicator
choice and repeatable parts rows. Integer bounds, text lengths, future-time flags,
collection limits and item constraints come from the descriptors. A record lookup
names an approved endpoint resource and can depend on another field. An indicator
choice gets its allowed codes, labels and ordering from the named reference domain.
Filter date bounds and cross-field `notAfter` constraints are also catalog data.

For example, the `estimatedDuration` row in `gui_form_appointment_create` contains:

```json
{"label":"Estimated duration (minutes)","kind":"integer","required":true,"min":1,"max":1440}
```

Changing its label/order or tightening its maximum changes the next form response
and server validation without changing React code. Setting a supported string
input to `kind: "choice"` with an `indicator` reference generates a dropdown and
membership validation. Native stored procedures still enforce business rules;
metadata never replaces native ownership, scheduling, stock or financial checks.

`GuiCatalog` rejects unknown keys, unsafe field names, invalid JSON/types/bounds,
missing parameter definitions, dependency cycles, unsupported controls and privacy
projection expansion. Missing or invalid configuration fails closed with
`GUI_METADATA_UNAVAILABLE`; there are no coded default screens to fall back to.
The bounded catalog read permits at most 2,048 configuration/reference rows and is
not a business-record grid load. Only the authorized screen's public descriptors
are serialized, not SQL bindings or the complete private catalog.

Live `WorkflowState`, `WorkflowTransition`, `WorkflowTransitionRole`, role
entitlements, exact person/procedure delegations and native EXECUTE grants determine
available actions. `RequiresReason`, terminal flags and financial locks drive
required reasons and confirmation. On submit the server reloads the authorized
record and catalog, validates values, resolves the opaque action and binds trusted
identity/assignment/status parameters. Changed action definitions invalidate stale
form IDs. Stored-procedure names cannot be supplied through this GUI contract.

## Filter validation in React and the API

`IndicatorValue.Description` supplies JSON descriptors in `gui_filter_<view>`;
`DisplayOrder` supplies their order. `gui_filters` supplies help, submit labels
and pagination mode. `server/filter-metadata.ts` resolves these descriptors and
their current indicator choices for `/api/metadata/filters`. React's shared
`components/filter-form.tsx` renders them and uses `lib/filter-contract.ts` for
validation and URL construction. Paths in this section are relative to `web/src`.
The corresponding `app/api/<view>/route.ts` handlers delegate to
`server/appointments.ts`, `server/operational-lists.ts` (repairs/parts/invoices),
`server/audit.ts`, `server/history.ts`, `server/temporal-trail.ts` and
`server/dashboard.ts`. These readers invoke descriptor validation before their
existing parameterized query builders or approved procedure call.

The data APIs now read and enforce the same current descriptors **after read
authorization, on the same connection and snapshot as the protected query**.
They reuse the shared validator, apply choice defaults, then reparse through
the existing typed server parsers. Out-of-range values, unavailable choices,
incomplete keys and unmet dependencies return HTTP 400 before count/page queries
or the temporal procedure call. Missing or invalid metadata returns HTTP 503.
A browser with stale descriptors must reload its filter options. Previously,
most data APIs enforced only fixed type/database limits and could accept values
that React rejected; dashboard date bounds were already checked separately.

The current seed defines these filters; it introduces no January 2026 minimum:

| Area / metadata namespace | Filters and applicable constraints |
| --- | --- |
| Appointments / `gui_filter_appointments` | Optional `date`: valid UTC calendar date, inclusive `1000-01-01`–`9999-12-30`. Optional `status`: current `appointment_status` choice. |
| Repairs / `gui_filter_repairs` | Optional `date`: same bounds. `dateField`: `gui_repair_date_field` choice, defaults to `repair`, active only with `date`. Optional `status`: `repair_status` choice. |
| Parts / `gui_filter_parts` | `lowInventory`: `gui_inventory_filter` choice, defaults to `false`; `true` applies the existing stock predicate. |
| Invoices / `gui_filter_invoices` | Optional `date`: same bounds. Optional `status`: `invoice_status` choice. |
| Dashboard | Uses only the appointment date descriptor. Omitted date still selects the current UTC day. |
| Operational audit / `gui_filter_audit` | Optional `entityType` / `action`: `audit_entity` / `audit_action` choices. Optional `entityId`: requires an entity and the `gui_keys/audit` numeric bounds (`1`–`2147483647`). Optional `auditId` and numeric `actorUserId`: same bounds. Actor may also be `unknown`. Optional `from` / `to`: same date bounds, with `from.notAfter = to`. |
| Version history / `gui_filter_history` | Entity choice restricted to approved history sources; UI default `Repair`, while direct API requests still require `entityType`. Optional `recordId`: complete entity key from `gui_keys_<entity>`. Numeric key bounds are `1`–`2147483647`, except signed `EstimateLineItem.LineNumber` (`-2147483648`–`2147483647`). Optional actor and dates match operational audit, including unknown attribution and `notAfter`. |
| Temporal events / `gui_filter_audit-trail` | Same entity/key/date rules as history; `allowUnknown = false` for the optional actor. Exact BIGINT cursor and page size remain separate server contracts. |

Filter descriptors support `choice`, `date`, `integer`, `actor` and `record`.
They have no free-text type, generic `required` flag or `maxLength` property.
A choice without `emptyLabel` needs an allowed value or its configured default
when active. Other filters remain optional. A record key may be wholly empty;
once supplied, every component must be present and within its own bounds.
Actor mode “Specific user ID” requires an ID in React; an omitted API actor means
all users. Explicit dependent API filters without their parent are rejected;
disabled React controls omit them. Unsupported descriptor properties fail closed.

Existing transport/database limits remain additional checks: operational status
30 characters, audit action 50, audit entity 100, structured history key 256;
positive IDs, valid calendar dates, ordered from/to ranges, approved history entities and fixed repair
date-column mappings cannot be widened by metadata. Pagination, sorting, query
identifiers, parameterized values and technician assignment scopes are unchanged.
The separate maintenance search box has a code-owned 100-character `q` limit in
`components/maintenance-app.tsx` and `server/maintenance.ts`; it has no filter
descriptor and is not a metadata-driven field.

Fresh application builds include this enforcement. Existing databases already
contain the needed descriptors: no metadata update, new grant, migration or
historical-record rewrite is needed. An existing presentation needs an approved
web application deployment to use the new validation; editing source alone does
not update its running build.

## APIs and runtime authorization

`GET /api/metadata/screens?resource=<supported-view>` supplies the layout. Existing
`/api/metadata/filters`, record-detail and appointment-creation endpoints now use the
same catalog parser. Each checks the current authenticated database profile and
read scope before reading/publishing descriptors. The [current role matrix](gui-operations.md#role-permissions)
covers assigned Technician appointments/repairs and permitted reference reads.
Native role and delegation checks remain independent of UI metadata.

The optional `gui` service read profile grants only `IndicatorValue` columns
`IndicatorName`, `ValueCode`, `Description`, `DisplayOrder`. It grants no writes or
EXECUTE. General transition forms also need the existing `metadata` profile plus
explicit approved procedure EXECUTEs/delegations. Lookup and operational profiles
remain separate. Configuration writes require the existing authorized schema owner
or setup administrator; no human application role or service metadata writes are
introduced.

Employee read-policy checks run before the GUI catalog query. A service that
cannot read that catalog receives `503 GUI_METADATA_UNAVAILABLE`, displayed as
**Screen configuration unavailable**. Missing or invalid screen definitions use
the same safe error. Genuine employee role denials remain `403 FORBIDDEN`, shown
as **Access restricted**. Neither error exposes raw SQL, grants or record data.
For an existing service with the five baseline read profiles, restoring screen
reads needs the GUI catalog rows plus SELECT on `IndicatorValue.Description`
and `DisplayOrder` via the `gui` profile. Additional transition permissions are
separate from this read-only repair.

## Operational audit line-item details

The invoice-line audit triggers in `sql/05_triggers_roles.sql` already record
`InvoiceID` and `Quantity`, alongside private description/price fields, through
`sp_WriteAuditLog` into `AuditLog.PreviousValue` / `NewValue`. Previously,
`web/src/lib/server/audit.ts` omitted both safe fields from its SQL and response
allowlist, leaving empty details even though the shared `ChangeComparison`
renderer already supported them. The reader now includes `InvoiceID`, `Quantity`
and the corresponding estimate-line `EstimateID` / `LineNumber`. Existing label
formatting displays “Invoice ID”, “Quantity”, “Estimate ID” and “Line Number”.

Descriptions, customer prices, contacts, raw errors and arbitrary/nested JSON
remain excluded. Rejected events still withhold all request/change values.
Manager authorization, filtering, pagination and the stored triggers are unchanged.
Old entries need no rewrite: absent values stay absent. An empty approved
projection now says “No approved before/after details are available for this entry.”

Fresh web builds include this display fix. The running production presentation
needs the updated web application built and its web process restarted; restarting
the old build alone will not install the fix. No database, grant, metadata or
historical-record update is needed. Deployment requires separate approval.

## Operational rejection reasons

The audit reader maps exact recorded procedure/entity/SIGNAL-message combinations
to fixed public codes, then the shared renderer resolves their reviewed labels.
This includes invoice-total mismatches, incomplete appointments, open repairs,
technician scheduling conflicts, vehicle/customer mismatches and invalid parts
usage. Raw driver text, arbitrary request reasons and mismatched combinations
remain excluded. A diagnostic without a reviewed mapping displays “A specific
rejection reason is unavailable for this recorded attempt.” Existing history is
interpreted on read; this web-only change needs no metadata, grant or record update.

## Operational audit actor names

The existing metadata-selected `actorUserId` column displays the actor's current
`UserAccount.Name` alongside the recorded UserID. Its label is **Who (current
name / UserID)**, and the screen help explains that names are current directory
values and may have changed since the event. This is a current-name lookup,
not a historical name snapshot. The API returns `actor.currentName` without
copying names into AuditLog or changing any stored audit record.

The reader uses a left join, so missing UserAccount rows do not remove events or
alter pagination totals. A known recorded ID without an available name displays
`Name unavailable · User #ID`. An event with no recorded UserID remains
`Unknown / not attributed`. No identity is inferred from rejected request data.
Names are escaped as ordinary text. Temporal/version audit displays are unchanged.

Manager-only audit authorization and existing UserID filters/sorts are unchanged.
Fresh GUI setup already grants the service `UserAccount.Name` through its reviewed
maintenance read profile, so the complete GUI needs no new grant. A narrower old
service without that column must have its existing permissions reviewed explicitly;
the application fails closed rather than bypassing a native denial.

Fresh installation includes the two revised descriptors, with the same metadata
counts and stored-object fingerprints. For an installed presentation, deploy the
updated audit reader, contract and renderer together with the reviewed
[`sql/maintenance/audit_actor_names.sql`](../sql/maintenance/audit_actor_names.sql)
after approval. It updates only `(gui_grid_audit, actorUserId)` and
`(gui_screen, audit)` descriptions after locking/checking their complete original
values and display orders. Matching new descriptors are a no-op; partial or
customized metadata is refused. Normal metadata history remains enabled.
Back up the current build and rows, briefly pause/restart only the presentation
web process for deployment, and preserve its private environment and socket.
Do not rewrite AuditLog, rename users, rebuild the ODS, or reseed an installation
to enable these labels.

## Parts-usage part names

Fresh setup includes a `partName` text column immediately after `partId` in
`gui_manage_parts-usage`. Its fields use the existing shared grid; the API joins
each usage to its `Part` row using the same fixed part-label source as the part
picker and repair-detail collection. The name is the current catalog name;
captured usage quantities and prices are unchanged. Count, search, sorting and
pagination use the same one-to-one join, with `PartsUsageID` as the stable sort
tie-breaker. Existing Parts usage role scopes and read-only behavior are retained.
The already-reviewed GUI service reads include `Part.PartName`; no new grant is
required. Permission failures continue to fail closed.

The additional metadata row raises the fresh GUI count to **362**, and the total
indicator count to **463**. Fresh-setup checks and the two affected input hashes
are updated; stored objects and their fingerprints are unchanged.

An installed presentation needs **both the updated web application and a
targeted metadata update**. Review and approve
[`sql/maintenance/parts_usage_name.sql`](../sql/maintenance/parts_usage_name.sql)
against the confirmed `vsm_dev_final_ods` socket. It inserts only the `partName`
descriptor at position 4 and advances the four following layout positions by
one. It locks and verifies the complete original seven-row layout, does nothing
for the matching new eight-row layout, and refuses customized or partial layouts.
Normal metadata history remains enabled; no business rows are changed.

Back up the selected layout and current application files before an approved
deployment. Build the new web version separately, pause only the presentation
web process while installing its application files and layout, and restart it
using the unchanged private environment and MySQL socket. An old application
rejects the new field and a new application rejects the old incomplete layout,
so deploy them together. Do not rebuild or reseed the ODS, run the complete
sample-data file, or change credentials/grants for this display update.

## Repair-type dropdown correction

Fresh installations define the `repairType` fields for `sp_CreateRepair`
(`gui_form_m45`) and `sp_UpdateRepair` (`gui_form_m51`) as
`{"label":"Repair type","kind":"choice","required":true,"indicator":"repair_type"}`.
`GuiCatalog.form` resolves the current `repair_type` rows to `{value: ValueCode,
label: Description}` options, ordered by `DisplayOrder` and `ValueCode`.
The shared form displays each description and submits the exact value code.
The API validates membership before calling the unchanged stored procedure.

The previous seed incorrectly declared these two fields as text; the catalog
API and shared choice renderer already supported the required dropdown.
Only the two seed descriptors and the sample-data input checksum need changing
for fresh builds. The metadata count, object fingerprints, procedures, service
grants, and other repair-type display fields stay the same.

An existing installation needs an explicitly approved update to those **two
`IndicatorValue.Description` rows**, using the existing schema owner. Review
[`sql/maintenance/repair_type_dropdown.sql`](../sql/maintenance/repair_type_dropdown.sql)
before applying it. The script locks the selected rows and updates both only
when their complete old descriptions and display orders match the original
seed. Matching new descriptors are a no-op; missing, customized, or partial
metadata is refused without updating either row. Normal history triggers remain
enabled. Save the existing rows privately before an approved update.

For the persistent presentation installation, select the confirmed presentation
socket and **`vsm_dev_final_ods`** explicitly, then run the reviewed script only
after approval:

```bash
DEMO="$HOME/.local/share/vsm-final-demo"
/usr/local/mysql/bin/mysql --no-defaults --no-login-paths --protocol=SOCKET \
  --socket="$DEMO/mysql/mysql.sock" --user=vsm_developer --password \
  --database=vsm_dev_final_ods --skip-force \
  < sql/maintenance/repair_type_dropdown.sql
```

Expect `APPLIED` with `UpdatedRows = 2`, or `NOOP` with zero updates. `REFUSED`
requires inspection of the selected catalog. Reopen the repair editor after the
update; its metadata is read per request, so no application rebuild or restart
is needed. Do not rerun setup or source the complete sample-data file against
an installed database. This correction changes no repair timing rule.

## Existing database installation

This section is for separately approved maintenance of an **existing** database.
Fresh databases use the automated command above; skip these manual activation
steps for a fresh setup. They remain necessary for older or deliberately narrower
installations and must not be used to rebuild an existing database.

The existing `vsm_dev_operational` database must not be reset or rebuilt for this
change. Object definitions and the 282-object fingerprint inventory are unchanged.
Only the reviewed `06_sample_data.sql` and `07_tests.sql` input hashes changed; the
existing indicator-count assertion now expects 448. All 52 installation assertions
and existing fingerprint/definer checks remain enabled.

Before applying local changes, obtain approval for the exact metadata rows and
permission plan. Use the authorized schema-owner connection to compare the 349
`gui_*` key/JSON/order tuples with the marked seed block. Insert missing tuples
only, in one transaction. Matching tuples are a no-op; conflicting existing tuples
must stop for review. The Technician workspace adds 21 rows and revises the three
operational layouts: obtain approval for those exact descriptor/order changes,
then update only reviewed GUI keys with unchanged-value/concurrency checks in
the same transaction. Preserve unrelated rows and all business data. Do not
source the complete sample-data file, overwrite
business/reference data, disable history triggers, or install a second metadata
source. Existing temporal triggers record these owner changes as system maintenance.

Then use the existing service provisioner, preserving all approved profiles and the
complete delegation manifest:

```bash
python3 -B scripts/provision_service.py \
  --mysql /usr/local/mysql/bin/mysql --socket /tmp/mysql.sock \
  --database vsm_dev_operational \
  --read-profile operations --read-profile audit --read-profile history \
  --read-profile appointment-create --read-profile appointment-options \
  --read-profile gui --read-profile metadata --read-profile maintenance \
  --delegations /private/path/reviewed-delegations.json \
  -p --admin-password --service-password --plan
```

Review exact columns, procedures and verified user IDs. Repeat with `--apply` only
after approval, using current private credentials; never pass passwords in argv or
paste them into SQL/logs. The provisioner does not install catalog rows or rotate
credentials. Keep the protected audit-wrapper delegation and booking pairs on
reruns. Do not grant direct `sp_ListAuditTrail`, history-wide SELECT, internal
procedures or metadata writes to make screens work.

For current GUI permissions, preserve every approved pair and review the exact
column/procedure additions from the [service policy](../scripts/service-access-policy.json)
and [GUI role matrix](gui-operations.md#role-permissions). Include `metadata` for
current transition and navigation discovery. Technicians need only the two
assigned-repair procedure delegations; financial-line removal is Advisor/Manager
only. Use verified employee IDs from the actual target, never assumed seed IDs.
These instructions describe a maintenance plan; this source change has not
modified an installed database, credentials, native roles or delegations.

The standalone `build.py` still seeds the rows but does not create `shop_service`.
For a complete fresh GUI use `setup_gui.py`, which invokes both existing tools.
Existing installations retain the approved data-only/provisioning path above;
schema validation is never bypassed to hide missing UI data.

## Viewport loading

Production operational, AuditLog and record-history grids measure the scroll
viewport, choose an API batch size from its height, and fetch the corresponding
`page`/`pageSize` offsets. SQL still performs LIMIT/OFFSET filtering, deterministic
ordering and authorization-aware COUNT in the same read snapshot. A bookmarked
page retains its starting record offset when converted to a viewport-sized batch.
Sort/filter changes reset navigation and protected caches.

TanStack Virtual renders only visible rows plus two rows of overscan on each side.
Rows have a minimum estimate of 64px and are remeasured when audit/history details
expand. Native continuous scrolling retains position while a new bounded request
fills placeholders. Direct scrollbar jumps request the destination pages instead
of traversing every intervening offset. Next/Previous links remain available and
preserve filters/sort. Resizing recalculates batch size, bounded by the API maximum
of 100. Offset grids preserve the visible record; cursor grids restart at the
current known batch boundary after a resize.

At most three record pages and three requests are retained. Older pages are evicted
and fetched again when revisited. Obsolete requests are aborted and late responses
ignored. Authentication or authorization failures clear records and totals; retries
are explicit. Session, filters and refresh changes discard the previous cache.
No unbounded API query or full-record-table preload is used.

The temporal audit trail keeps its existing EventID keyset reader and filters.
Reaching the known edge loads the next exact cursor. It has no invented grand total
or OFFSET query. Only cursor boundary tokens are retained to refetch earlier event
batches; record payloads remain limited to three pages. Before/after publication
rules and the protected audit wrapper remain unchanged.

## Verification

Run the ordinary unit and disposable API/OIDC integration suites, TypeScript check,
production build and full database regression suite. Real-browser checks additionally
exercise large scroll jumps, cache eviction, resizing, bookmarked/page navigation,
expanded rows, metadata-selected widgets and access loss:

```bash
cd web
npx playwright install chromium
npm run build
npm run test:browser
```

Browser tests use explicitly mocked UI transport and a test server with deployment
configuration blanked. They never access the configured development database.
Native identity, role, SQL and action execution are covered by the real disposable
MySQL/Redis/OIDC integration tests. CI runs both layers, installing the pinned
Playwright Chromium build and its system dependencies.

## Service geography and approved labor expense

Fresh builds register `sp_SetAppointmentRegion` and `sp_RecordRepairLaborCost`
as ordinary metadata-driven maintenance actions. Existing edit actions retain
their order. The shared `MetadataForm` renders a paginated approved-region lookup,
a nullable decimal total expense and required correction/basis reasons. Region 0
is a valid Unknown choice; blank expense is unknown and 0.00 is deliberate zero.
SQL validates region existence and exact expense precision independently.

Only Managers receive the two procedure entitlements/delegations. Narrow
correction actions remain available for closed appointments and completed repairs;
other terminal-state edits remain sealed. Cancelled repairs reject cost changes.
The approved Region reference list is read-only in the GUI; definitions are
configured by the schema owner and cannot be relabeled/deleted.

Expense is absent from advisor/technician record projections. Native advisors
receive explicit nonexpense Repair column reads and technicians retain their
existing restricted view. Manager-only history/audit projections include
`ActualLaborCost` and `RegionID`; database history records the correction reason.
New read profiles grant only these reviewed columns, without generic business DML.
OIDC, Redis sessions and authentication implementation are unchanged.
