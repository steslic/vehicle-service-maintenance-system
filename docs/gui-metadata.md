# Database-authored GUI metadata and viewport grids

The operational GUI reads its screen definitions and validation constraints from
`IndicatorValue`, alongside the existing workflow and reference metadata. Screen
configuration is data; fixed SQL projections, typed procedure adapters, authenticated
identity mapping, read policy and native authorization remain code/security boundaries.
There is no generic SQL executor or metadata permission editor in the browser.

## Automated fresh-database setup

Use [setup_gui.py](../scripts/setup_gui.py) for a **new development database**.
It coordinates the existing builder and service provisioner; no manual SQL,
delegation manifest editing, or later GUI activation is required:

```bash
python3 -B scripts/setup_gui.py \
  --mysql /usr/local/mysql/bin/mysql --socket /tmp/mysql.sock \
  --database vsm_dev_gui_fresh \
  -p --admin-password --service-password
```

The command prompts privately for the existing schema-owner and `vsm_admin`
passwords, then a new service password with confirmation. Store that service
password privately for the web server. Passwords never belong in command arguments,
SQL source, Git, or logs. The setup does not read or overwrite `web/.env.local`.

Prerequisites are the supported existing MySQL server, its confirmed absolute
Unix socket, and the trusted setup accounts with their existing approved scope
for the exact new database. Follow [setup-account provisioning](build-accounts.md#explicit-setup)
if those accounts/scopes have not been authorized. The setup command cannot grant
itself missing administrator or owner authority. It uses `vsm_developer` by default;
`--user` can select a separately authorized non-root schema owner. It does not start
another MySQL instance or support an implicit server/transport fallback.

**The database must be absent and the project native account/role names unused on
that server.** MySQL principals are server-wide. The existing architecture permits
one `shop_service`/`shop_service_calls` project namespace; the provisioner rejects
cross-schema service grants. Consequently this command deliberately refuses your
currently configured server while those project principals exist. It does not
repoint the service, reuse/broaden existing human roles, reset a database, delete
accounts or modify `vsm_dev_operational`. Replacing an existing installation needs
separate explicit authorization. Different new `vsm_dev_*` names are reproducible
on an available project namespace; they do not bypass these collision checks.

For optional read-only preflight, use the same command with `--plan` and omit
`--service-password`. It validates target absence, account collisions, input hashes,
environment, owner/admin credentials and required scope; it prints the reviewed
username/procedure intent without building or granting anything. Numeric IDs are
resolved only after the fresh build. A plan is not a configured database.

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
2. Run `build.py --with-application-security`, including all current SQL, the 120
   GUI metadata rows, 52 installation assertions and all 282 object/definer checks.
   It creates the native application roles, **without native demo logins or sample
   passwords**. `UserAccount` demo identities still come from the ordinary seed.
3. Resolve `mgr_mike`, `sa_amy`, and `tech_ben` from current `UserAccount` rows and
   verify exact usernames, expected roles, distinct valid IDs and active technician
   linkage. Build the ten exact pairs from the reviewed
   [GUI setup policy](../scripts/gui-setup-policy.json), never assumed numeric IDs.
4. Run `provision_service.py --plan`, verify the exact fresh plan, then `--apply`
   with all seven profiles: `operations`, `gui`, `metadata`, `audit`, `history`,
   `appointment-create`, `appointment-options`. The service receives only their
   reviewed column SELECTs, its dedicated default role and Service registration.
5. Require a repeat service plan to be `noop`, verify fresh service connections,
   actual bounded reads of every approved table, complete GUI metadata, and schema
   compatibility. Only then print `GUI SETUP SUCCESS` and the resolved identity map.

The complete procedure/delegation matrix is:

| Procedure | Mike — Manager | Amy — Service Advisor | Ben — Technician |
| --- | --- | --- | --- |
| `sp_CreateServiceAppointment` | Yes | Yes | No |
| `sp_SetServiceAppointmentStatus` | Yes | Yes | No |
| `sp_SetRepairStatus` | Yes | No | No |
| `sp_CompleteRepair` | Yes | No | No |
| `sp_OverrideRepairCompletion` | Yes | No | No |
| `sp_FinalizeInvoice` | Yes | Yes | No |
| `sp_ListAuditTrailForActor` | Yes | No | No |

This is **seven distinct EXECUTE grants and ten person/procedure delegations**.
It grants neither the unrestricted audit reader nor internal/estimate procedures,
business DML, catalog writes, broad SELECT or grant/admin options to the service.
Technician read scope remains assigned appointments; existing user-role, JWT,
delegation and native procedure checks remain authoritative.

After success, configure the web server's existing private environment to select
the new schema: `MYSQL_DATABASE=vsm_dev_gui_fresh`, `MYSQL_USER=shop_service`, the
same chosen service password, and the one socket transport. Auth0/OIDC, Redis,
session secrets and HTTPS remain external deployment configuration. Use the
resolved IDs printed by setup for the existing OIDC subject mapping; no provider
subjects or secret values are invented. See [web authentication setup](web-authentication.md#auth0-setup).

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
arrange repairs/invoices whose creation is outside the supported GUI; they add no
service authority. The full database suite also verifies exact grants, ten pairs, changed
employee IDs, refusal/rerun behavior and failure/secret handling. CI runs both.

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

This section is for separately approved maintenance of an **existing** database.
Fresh databases use the automated command above; skip these manual activation
steps for a fresh setup. They remain necessary for older or deliberately narrower
installations and must not be used to rebuild an existing database.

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
