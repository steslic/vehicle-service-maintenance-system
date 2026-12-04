# Database-authored GUI metadata and viewport grids

The operational GUI reads its screen definitions and validation constraints from
`IndicatorValue`, alongside the existing workflow and reference metadata. Screen
configuration is data; fixed SQL projections, typed procedure adapters, authenticated
identity mapping, read policy and native authorization remain code/security boundaries.
There is no generic SQL executor or metadata permission editor in the browser.

## Catalog contract

The `-- BEGIN GUI METADATA` / `-- END GUI METADATA` block in
[`sql/06_sample_data.sql`](../sql/06_sample_data.sql) seeds 120 namespaced rows.
The existing 99 reference rows are retained, making 219 initial indicator values.
For `gui_*` namespaces, `Description` contains a validated JSON descriptor (at most
255 characters per row); `ValueCode` identifies the screen, field or action and
`DisplayOrder` determines layout order. Existing business domains keep their
ordinary descriptions and reference codes. No tables or procedures were added.

| Namespace | Meaning |
| --- | --- |
| `gui_screen` | Supported screen titles and help |
| `gui_detail_<resource>` | Operational detail/grid fields, types, order, category domains and grid visibility |
| `gui_grid_<view>` | Audit/history column order and labels, using reviewed publication renderers |
| `gui_action` | Labels and field-domain references for approved procedure adapters |
| `gui_form_*` | Input types, labels, order, required flags, bounds, dependencies and collection item domains |
| `gui_form` | Explicit declarations for actions with no editable parameters |
| `gui_create` | Creation-screen headings and help |
| `gui_filters`, `gui_filter_<view>` | Filter layout, defaults, indicator choices and validation |
| `gui_keys_*` | Numeric key labels/bounds within the history reader's allowed key shapes |
| `gui_inventory_filter`, `gui_repair_date_field` | Reference choices used by filters |

Supported form primitives are text, integer, datetime, record lookup, indicator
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

## APIs and runtime authorization

`GET /api/metadata/screens?resource=<supported-view>` supplies the layout. Existing
`/api/metadata/filters`, record-detail and appointment-creation endpoints now use the
same catalog parser. Each checks the current authenticated database profile and
read scope before reading/publishing descriptors. Technician scope remains assigned
appointments; this milestone does not broaden repair, inventory, financial or audit
read access. Native role and delegation checks remain independent of UI metadata.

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
reads needs only the 120 GUI rows plus SELECT on `IndicatorValue.Description`
and `DisplayOrder` via the `gui` profile. Additional transition permissions are
separate from this read-only repair.

## Existing database installation

The existing `vsm_dev_operational` database must not be reset or rebuilt for this
change. Object definitions and the 282-object fingerprint inventory are unchanged.
Only the reviewed `06_sample_data.sql` and `07_tests.sql` input hashes changed; the
existing indicator-count assertion now expects 219. All 52 installation assertions
and existing fingerprint/definer checks remain enabled.

Before applying local changes, obtain approval for the exact metadata rows and
permission plan. Use the authorized schema-owner connection to compare the 120
`gui_*` key/JSON/order tuples with the marked seed block. Insert missing tuples
only, in one transaction. Matching tuples are a no-op; conflicting existing tuples
must stop for review. Do not source the complete sample-data file, overwrite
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
  --read-profile gui \
  --delegations /private/path/reviewed-delegations.json \
  -p --admin-password --service-password --plan
```

Review exact columns, procedures and verified user IDs. Repeat with `--apply` only
after approval, using current private credentials; never pass passwords in argv or
paste them into SQL/logs. The provisioner does not install catalog rows or rotate
credentials. Keep the protected audit-wrapper delegation and booking pairs on
reruns. Do not grant direct `sp_ListAuditTrail`, history-wide SELECT, internal
procedures or metadata writes to make screens work.

Compared with the five-profile baseline, adding `gui` and `metadata` proposes
16 additional SELECT columns. Include `--read-profile metadata` only for separately
approved transition discovery:

| Table | Additional columns |
| --- | --- |
| `IndicatorValue` | `Description`, `DisplayOrder` |
| `WorkflowState` | `StatusIndicator`, `IsTerminal`, `LocksFinancialContent` |
| `WorkflowTransition` | `EntityType`, `FromStatus`, `ToStatus`, `ProcedureName`, `ProcedureIndicator`, `RequiresReason` |
| `WorkflowTransitionRole` | `EntityType`, `FromStatus`, `ToStatus`, `ProcedureName`, `RoleType` |

The five supported transition adapters are `sp_SetServiceAppointmentStatus`,
`sp_SetRepairStatus`, `sp_CompleteRepair`, `sp_OverrideRepairCompletion` and
`sp_FinalizeInvoice`. Any proposed EXECUTE/delegation additions need separate
approval for the actual employees. A Manager may be delegated all five; a Service
Advisor's existing native entitlement permits only appointment status and invoice
finalization among these five. Native business checks still apply. This change
does not broaden Technician read scopes or add Technician delegations by default.
Preserve the existing creation and protected-audit-reader pairs in the manifest.
These are proposed additions, not evidence that the existing database was changed.

The local `vsm_dev_operational` screen-access repair has now installed all 120 GUI
rows and added only the two IndicatorValue columns above using the existing
provisioner. Its repeat plan is a no-op. All 38 non-catalog business/security
tables and the three existing delegation pairs remained unchanged; the ordinary
triggers recorded 120 system-attributed catalog events. All 282 schema definitions
still match. Protected live Manager requests passed for every screen/filter,
operational list/detail, AuditLog, record history, temporal audit trail and booking
discovery. No new EXECUTE grant or delegation was applied. The remaining 14 metadata
columns and any transition EXECUTEs/delegations still require separate approval.

Fresh development builds use the ordinary safe `build.py` path and seed these
rows automatically. Service-account grants and delegations still require the
separate provisioner; `build.py` does not create `shop_service`. Existing installations require the explicit approved data-only
installation above; schema validation is not bypassed to hide missing UI data.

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
