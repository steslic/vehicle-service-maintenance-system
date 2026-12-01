# Application service — authenticated workflow actions

Next.js App Router, TypeScript, Tailwind CSS, and `mysql2/promise`. Includes the
connection/health, appointments/dashboard, workflow metadata, operational audit,
and temporal version-history read foundations. Task 2 adds OIDC-authenticated
workflow actions through existing public procedures. **The five protected read
routes remain disabled** pending reviewed read authorization and native access.
No dashboard GUI or provider login UI is implemented.

## Local setup

Use Node.js 24 LTS and npm (also supported: Node 22.12+ in the 22.x line or 26+).
From this directory:

```bash
npm ci
cp .env.example .env.local
# Edit .env.local with your confirmed database settings and existing service secret.
npm run dev
```

Open `http://localhost:3000`. Environment files containing credentials are ignored
by Git. Never send MySQL credentials to the browser or put secrets in command
arguments or `NEXT_PUBLIC_` variables. Workflow API callers send an issuer-provided
access token in the Authorization header; tokens must not be logged or placed in
URLs. Restart the server after changing configuration.

| Variable | Meaning |
| --- | --- |
| `MYSQL_USER` | Required: `shop_service`, the intended native service login. Other logins, including setup/admin/demo users, are rejected. |
| `MYSQL_PASSWORD` | Required: the existing service account's nonempty password. No fallback. |
| `MYSQL_DATABASE` | Required: explicitly select the installed schema; the repository default is `vehicle_service_maintenance`. Disposable builds can have a `vsm_dev_*` name. |
| `MYSQL_SOCKET_PATH` | Absolute path to the explicitly confirmed Unix socket. Configure this or `MYSQL_HOST`, never both. |
| `MYSQL_HOST` | TCP hostname, only when not using a socket. There is no implicit host. |
| `MYSQL_PORT` | TCP port, default `3306`; leave empty for a socket. |
| `MYSQL_SSL_CA` | PEM CA certificate for verified TLS; required for non-loopback TCP, optional for loopback, empty for a socket. Use a quoted multiline value in the env file. |
| `MYSQL_POOL_SIZE` | Optional maximum per process: `1`–`20`, default `5`. Account for all worker processes/replicas when sizing MySQL capacity. |
| `WORKFLOW_AUTH_ISSUER` | Exact trusted HTTPS issuer for workflow API access tokens. No discovery from browser/token URLs. |
| `WORKFLOW_AUTH_AUDIENCE` | Dedicated API audience issued by that provider, not an interactive login client ID. |
| `WORKFLOW_AUTH_JWKS_URL` | Reviewed HTTPS public signing-key endpoint from the provider's configuration. |
| `WORKFLOW_AUTH_SUBJECTS_JSON` | Server-only JSON object mapping exact verified `sub` strings to reviewed existing integer `UserAccount.UserID` values. No default subjects or fixture identities. Empty object maps nobody. |

The repository's [installation instructions](../README.md#fresh-installation)
select a Unix socket explicitly. They do not establish a universal socket path or
confirm a locally installed database. `localhost` in the TCP setting means TCP;
mysql2 uses a socket only when `MYSQL_SOCKET_PATH` is set.

## Service account and current setup blocker

The repository does **not** automatically provision `shop_service`. Its native
login, restricted role, principal registration, and delegation appear only in the
[service setup example](../docs/reference-and-identity.md#service-setup-example).
The optional demo accounts are people, not service accounts. No local environment
file was present when this stage was implemented. Live service-account connectivity
and grants therefore remain unverified; a socket's existence does not prove either.

Before live validation:

1. Confirm the intended existing MySQL instance, its socket (or TCP address), and
   exact schema name. Fill in those values in `.env.local`.
2. Obtain the existing `shop_service` secret through your local secret-management
   process and put it only in `.env.local` or server runtime environment variables.
3. Connect **as the service**, using a password prompt, to inspect its own identity
   and native/default-role grants. Substitute the confirmed socket and schema:

   ```bash
   /usr/local/mysql/bin/mysql --no-defaults --protocol=SOCKET \
     --socket=/absolute/confirmed/mysql.sock --user=shop_service -p \
     --database=vehicle_service_maintenance
   ```

   ```sql
   SELECT USER(), CURRENT_USER(), CURRENT_ROLE(), DATABASE();
   SHOW GRANTS;
   SELECT 1 AS ok;
   ```

4. If the login, default role, or service registration is missing, have the database
   owner review and perform the linked **explicit service setup** for the selected
   database and exact session host. The documented example creates `shop_service`,
   `shop_service_calls`, assigns/defaults that role, grants only its three named
   public procedure EXECUTEs, registers a `DatabasePrincipal` of type `Service`
   with NULL `UserID`, and adds separately reviewed per-person/per-operation
   `PrincipalDelegation` rows. Replace its sample database/password and review
   actor mappings; do not copy fixture actor IDs into a real deployment. Do not
   rerun CREATE statements against existing principals or silently broaden grants.
5. Verify effective role grants with the database owner. No global/admin privileges,
   grant options, business-table DML, internal routine EXECUTE, or policy/context/
   audit/history writes are appropriate. The health probe needs no table SELECT
   and invokes no stored procedure; the login must be permitted to select the
   configured schema. The example's schema-scoped routine grants provide access.
6. Run `npm run test:db`, then request `/api/health` from the running app.

No account, grant, delegation, or database SQL was changed by this application.
The application never uses root, admin, developer, or a demo-person login as a
fallback. Do not add business/audit SELECT grants just to make later endpoints work;
their authorization design needs review first.

## Endpoints

### `GET /api/health`

```bash
curl -i http://localhost:3000/api/health
```

`GET /api/health` is an intentionally unauthenticated, minimal readiness check.
Each request runs `SELECT 1 AS ok` against the configured database through the
service pool. It returns `200` with `{"status":"ok"}` only after a successful
probe. Configuration, login, connection, timeout, and pool-capacity failures return
`503` with:

```json
{"error":{"code":"DATABASE_UNAVAILABLE","message":"Service temporarily unavailable."}}
```

Both responses include `Cache-Control: no-store`. No SQL errors, grants, accounts,
hostnames, schema names, or credentials are returned or logged. Health success
proves connectivity to the configured schema, not application schema compatibility,
actor registration, business authorization, or least-privilege grant correctness.

### `GET /api/appointments?page=1&pageSize=25`

```bash
curl -i 'http://localhost:3000/api/appointments?page=2&pageSize=25'
```

Current production behavior is **503**, before any database access, with:

```json
{"error":{"code":"AUTHENTICATION_UNAVAILABLE","message":"Service temporarily unavailable."}}
```

The server-side read implementation is ready for an authorized shop-wide scope;
its success path is exercised only through test-local mocks of the access gate.
It does not currently expose records to HTTP callers. Its contract is:

| Field | Meaning |
| --- | --- |
| `records` | Requested page only: `appointmentId`, `vehicleId`, `technicianId`, `appointmentDateTime`, `status`, `estimatedDuration`. No customer contact/provenance details. |
| `total` | Exact row count from MySQL `COUNT(*)`, converted without integer precision loss. |
| `page` | Positive integer, default `1`. |
| `pageSize` | Positive integer from `1` to `100`, default `25`. |

Pagination rejects zero, negative, fractional, empty, nonnumeric, repeated, unsafe
integer, and overflowing offset values with structured `400 INVALID_PAGINATION`
**after access is authorized**. An unavailable identity integration always takes
precedence, including for invalid pagination. Pages beyond the total return an
empty array with the actual total. MySQL applies prepared `LIMIT ? OFFSET ?`;
ordering is `AppointmentDateTime ASC, AppointmentID ASC`, including a unique tie
breaker. No complete table is loaded into application memory. Count and page
queries share one read-only repeatable-read transaction. Separate HTTP requests
can observe later data changes and shifted offsets; this is not a cursor API.

`appointmentDateTime` preserves the stored MySQL DATETIME string, without inventing
an offset or converting scheduled wall-clock values.

### `GET /api/dashboard`

```bash
curl -i http://localhost:3000/api/dashboard
```

Current production behavior is the same **503 AUTHENTICATION_UNAVAILABLE**, with
no database access. After reviewed authentication and shop-wide read authorization,
the implemented success contract is:

| Field | Database definition |
| --- | --- |
| `date`, `timeZone` | One captured MySQL `UTC_DATE()` formatted `YYYY-MM-DD`; report calendar is `UTC`. |
| `daily.appointmentsScheduled` | Appointments whose `AppointmentDateTime` falls in the report day, including every status. This is the scheduled day, not the booking/creation day. |
| `daily.appointmentsByStatus` | Counts for that day grouped by the stored appointment `Status`, ordered by status. |
| `daily.repairsDated` | Repairs whose `RepairDateTime` falls in the report day. The schema has no repair creation timestamp, so this metric does not claim creation time. |
| `daily.repairsCompleted` | Repairs with `CompletionDateTime` in the report day. |
| `repairsByStatus` | All-time repair counts grouped by stored `Status`, ordered by status. |
| `lowInventoryParts` | Parts with `QuantityOnHand < MinimumInventoryLevel`, matching existing report RQ-04, including inactive parts. |

All day ranges are half-open (`>= date`, `< date + 1 day`) and bind the captured
date as parameters. No `DATE(column)` filter obscures the appointment date index.
The same captured date is used even if midnight passes between queries. The
report compares stored DATETIME values against UTC calendar bounds; it does not
reinterpret existing local scheduling data. Confirm the deployment's scheduling
time convention before enabling the report. Statuses come from database grouping,
with no workflow-state or role-permission lists embedded in the API. Empty data
produces zero counts and empty status arrays. All metrics share one snapshot;
no individual repairs, parts, customer details, or financial amounts are returned.

All protected routes disable caching and use the Node runtime. Failed reads roll
back; a connection whose setup or rollback fails is destroyed rather than returned
to the pool. Native table/column/procedure access denials return sanitized
`403 FORBIDDEN`; connection/login/query failures return sanitized
`503 DATABASE_UNAVAILABLE`. Driver errors are neither serialized nor logged.

### `GET /api/metadata`

```bash
curl -i http://localhost:3000/api/metadata
```

Current production behavior is **503 AUTHENTICATION_UNAVAILABLE**, before any
database read. The separate metadata gate must eventually return a person ID
mapped from a verified server-side subject. Query parameters, cookies, role
headers, and actor assertions never establish that person. There are no supported
metadata query parameters, and none are used to select a role or user.

The implemented, test-verified success contract is:

| Field | Meaning |
| --- | --- |
| `states` | Workflow states with `entityType`, `status`, `indicatorName`, catalog `description`/`displayOrder`, and boolean `isInitial`, `isTerminal`, `locksFinancialContent`. Ordered by entity, catalog display order, then status. |
| `transitions` | Eligible policy edges with `entityType`, `fromStatus`, `toStatus`, `procedureName`, catalog `description`, and boolean `requiresReason`. Ordered by entity, source, destination, procedure. |
| `indicatorValues` | `indicatorName`, `valueCode`, `description`, and `displayOrder` from the status domains referenced by `WorkflowState.StatusIndicator`. Ordered by indicator, display order, then code. |

States and status-domain values are descriptive catalogs; transitions are filtered
to the mapped person's database role. A profile check uses `UserRolePolicy` and
active technician requirements, and verifies the original SQL session is a
registered service. Transition discovery intersects `WorkflowTransitionRole`,
`UserAccount`, `RoleProcedurePermission`, and the exact service/person/procedure
`PrincipalDelegation`. An ineligible person or unregistered service gets `403`;
an eligible person with no matching transitions gets an empty transition array.
The frontend receives neither the full role matrix nor other users' identity data.
All reads share one read-only snapshot, and no catalog or identity is cached.

No workflow states, transition edges, or role permissions are hard-coded in the
API. The metadata query derives relevant indicator domains from the database
rather than dumping `user_role`, `principal_type`, or all procedure codes. This
endpoint currently supplies workflow **status** catalogs, not every reference
domain such as repair types. A frontend can match a record's current state to the
returned source states, render catalog labels, and request a reason where required.
Mutation endpoints are outside this task. Discovery is advisory: native EXECUTE,
record ownership/current state, protected procedure context, independent W1–W4
rules, and business prerequisites must still be checked by the operation. Metadata
does not prove that a particular action will succeed or authorize a write.

### `GET /api/audit`

```bash
curl -i 'http://localhost:3000/api/audit?entityType=Repair&entityId=11&page=1&pageSize=25'
curl -i 'http://localhost:3000/api/audit?entityType=Part&page=2&pageSize=25'
```

Current production behavior is **503 AUTHENTICATION_UNAVAILABLE**, before filters
or pagination are evaluated and before any database read. Audit has its own closed
access gate: enabling general business reads must not enable audit reads. The
existing native audit grants are manager-only. The future gate must establish
that the verified person has authorized audit scope without trusting browser roles
or treating the shared service login as a manager.

This endpoint reads the existing **operational `AuditLog`**, including recorded
rejected attempts. Its success contract is `records`, `total`, `page`, `pageSize`:

| Record field | Meaning |
| --- | --- |
| `auditId` | Existing `AuditLogID`. |
| `actor` | `{ "userId": <verified stored UserID> }`, or NULL when attribution is unknown/unverified. No actor is inferred from request payloads or sessions. |
| `action`, `timestamp` | Stored operation and database UTC DATETIME string. |
| `entityType`, `entityId` | Stored `AffectedEntity` and `AffectedRecordID`; record ID can be NULL when unknown. |
| `previousValue`, `newValue` | Limited change projection, or NULL for absent payloads/rejected attempts. |

`entityType` is optional; when supplied it must be a nonblank value of at most
100 characters and exist in `IndicatorValue`'s `audit_entity` domain. No entity
allowlist is hard-coded. `entityId` is optional but requires `entityType`; it must
be a positive integer up to `2147483647`, matching the operational log's SQL INT.
Repeated filters, malformed IDs, and unknown entity types return structured
`400 INVALID_AUDIT_FILTER` after authorization. IDs are interpreted within their
entity type, not as global record keys. Omitting both filters lists the authorized
operational log. Valid filters with no records return an empty page with total 0.
Composite temporal identifiers are not accepted by this operational endpoint.

Pagination uses the shared defaults (`page=1`, `pageSize=25`), maximum page size
100, positive safe integers, overflow checks, and structured validation errors.
Filters are bound parameters in both the MySQL count and page queries. Data rows
use `LIMIT ? OFFSET ?`, ordered by `Timestamp DESC, AuditLogID DESC` with a unique
tie breaker. Count and page share one read-only repeatable-read snapshot; no full
log is loaded before pagination. Independent requests can observe new records and
shifted offsets. The existing entity/record/time index is preserved; unfiltered
counts and deep offsets can still be costly. No new indexes or SQL changes are made.

Change fields are restricted to the existing structured audit keys `Status`,
`AppointmentDateTime`, `EstimatedDuration`, `CompletionDateTime`, `QuantityOnHand`,
`QuantityUsed`, and `CompletionMode`. SQL projects only these keys, then the server
enforces the same response field boundary. Unavailable/NULL keys are omitted;
an existing payload with no permitted fields becomes `{}`. This is a partial
projection and does not distinguish missing fields from fields cleared to NULL.
All details for action `Rejected` are suppressed because request values may be
unvalidated. No customer contacts, names, login/session identifiers, free-text
descriptions/reasons, financial values, diagnostic messages, request bodies, or
arbitrary JSON properties are returned. Raw evidence remains in the database.

The separate [temporal audit reader](../docs/temporal-audit.md#denormalized-read-interface-and-pagination)
(`sp_ListAuditTrail`) returns successful row-version changes with composite JSON
keys and cursor pagination. It is intentionally not merged with operational log
entries, initial observations, or rejected attempts. This endpoint does not provide
complete temporal history, point-in-time reconstruction, or a full security audit.

### Audit Trail requirements review

Against the professor's requirements supplied for this task, `/api/audit` alone
is insufficient: it reports operational/security events rather than the mirrored
record versions required for the Audit Trail screen. It remains available for
that operational purpose. The new `/api/history` is the separate data foundation
for the temporal Audit Trail screen; no GUI is built by this change.

| Requirement | Existing database evidence and endpoint behavior |
| --- | --- |
| Mirrored core business records | The SQL has 17 `<Table>History` tables preserving original source columns. `/api/history` reads 11 core business histories, not `AuditLog`. |
| Preserved record versions | `HistoryID`, `HistoryVersion`, `HistoryOrigin`, and start/end event links identify observed or changed versions. The endpoint returns versions, including initial snapshots and subsequently deleted records. |
| Validity periods | Each history has nullable `HistoryValidFrom`, nullable `HistoryValidTo`, and required `HistoryRecordedAt`. All are preserved without inventing unknown initial validity. |
| Actor/timestamp | Version opening and closing person IDs and timestamps are returned when stored. Unknown/system person attribution stays NULL. Private SQL login/session details are withheld. |
| Previous/new values | Prior and current history rows provide limited before/after values, linked through actual event IDs. NULL-valued fields remain NULL, so an explicit cleared value is distinguishable from an omitted private field. |
| Search and server pagination | Required entity type, optional complete record key, SQL count and bounded page in one read-only snapshot. |

The inspected `vw_AuditTrail` already denormalizes successful temporal events into
before/after payloads, and `sp_ListAuditTrail` paginates those events. They do not
expose version-validity columns or initial observation rows. Selecting the mirror
tables directly lets this endpoint return both without creating a new view, table,
procedure, or migration. The event view's raw payloads also contain personal data,
so it must not simply be serialized into a web response.

### `GET /api/history`

```bash
curl -i 'http://localhost:3000/api/history?entityType=Repair&recordId=11&page=1&pageSize=25'
# Browse an entity's recorded versions without restricting the record key:
curl -i 'http://localhost:3000/api/history?entityType=Part&page=1&pageSize=25'
# A composite key requires all components, not just its parent estimate ID:
curl -i --get http://localhost:3000/api/history \
  --data-urlencode 'entityType=EstimateLineItem' \
  --data-urlencode 'recordId={"EstimateID":8,"LineNumber":2}'
```

Current production behavior is **503 AUTHENTICATION_UNAVAILABLE**, before parsing
filters or opening a database connection. This route reuses the unchanged closed
`requireAuditReadAccess` gate and existing error, no-store, pagination, and
read-only snapshot helpers. It does not accept a browser-supplied role or actor.

`entityType` is required and case-sensitive. Supported entities/record keys are:

| Entity | Record key |
| --- | --- |
| `Customer` | `CustomerID` |
| `Vehicle` | `VehicleID` |
| `Technician` | `TechnicianID` |
| `Part` | `PartID` |
| `ServiceAppointment` | `AppointmentID` |
| `Repair` | `RepairID` |
| `RepairEstimate` | `EstimateID` |
| `EstimateLineItem` | `{EstimateID, LineNumber}` |
| `Invoice` | `InvoiceID` |
| `InvoiceLineItem` | `InvoiceLineItemID` |
| `PartsUsage` | `PartsUsageID` |

`recordId` is optional. Single-column keys accept a positive SQL INT up to
`2147483647` or a JSON object containing exactly that key and a numeric value.
Composite keys require the complete JSON object with no extra fields. IDs must
be positive; `LineNumber` accepts the signed SQL INT range because the actual
schema has no positivity check on that column. Malformed/duplicate parameters,
unsupported entities, wrong key names/types, excessive input, and incomplete
composite keys return `400 INVALID_HISTORY_FILTER` **after** access authorization.
Entity names select only fixed, reviewed table/column definitions in
[history-sources.ts](src/lib/server/history-sources.ts); browser input is never
interpolated as a SQL identifier. All record-key values and page bounds are bound
parameters. This registry describes schema and privacy scope, not role permissions.

The success envelope is `records`, `total`, `page`, and `pageSize`. The existing
defaults are page 1/size 25, with maximum size 100 and safe-integer/overflow checks.
`total` counts **versions**, not operations or distinct business records. A
missing record or page beyond the result set returns an empty array with the
actual total. Record fields are:

| Field | Stored meaning |
| --- | --- |
| `entityType`, `recordId` | Business entity and complete stored primary-key object. |
| `historyId`, `version`, `origin` | Mirrored version ID, per-key version number, and `Snapshot`/`Insert`/`Update` origin. BIGINT values are decimal strings to preserve precision. |
| `actor`, `timestamp` | `{userId}` from `HistoryUserID`, or NULL; timestamp is the stored `HistoryRecordedAt` UTC DATETIME(6) string. For Snapshot this is an observation time, not a fabricated creation event. |
| `validFrom`, `validTo`, `isCurrent` | Stored half-open validity bounds and current-version flag. NULL `validFrom` is unknown; NULL `validTo` means the version has not been closed. |
| `startEventId`, `endEventId` | Available temporal event links as decimal strings, or NULL. No context/session identifiers are returned. |
| `previousVersion` | Prior history ID, version, and validity bounds if an actual event-linked predecessor exists; otherwise NULL. |
| `previousValue`, `newValue` | Privacy-limited predecessor and stored version contents. Initial observations and insertions have no predecessor. SQL NULL column values are preserved in the selected fields. |
| `closure` | NULL while open; otherwise stored closing operation, `HistoryValidTo` timestamp, and closing `{userId}` or NULL. |

The endpoint returns a **version timeline**, not one row per mutation event.
Deletion closes the last version rather than inserting a synthetic empty version:
its contents remain in `newValue`, `isCurrent` becomes false, and
`closure.operation` is `Delete` with the available deleting actor/time. An update
can close an earlier Snapshot without inventing that Snapshot's original actor
or start time. An insertion after deletion has no predecessor even when its
version number continues the old key's sequence. Before/after links use
`previous.HistoryEndEventID = current.HistoryStartEventID`, rather than assuming
version minus one or joining by the current primary key; this preserves evidence
when a key changes. Key filters match the stored key exactly. A search spanning a
rename should consider both keys; the response does not automatically follow an
entire renamed-key lineage.

SQL first counts matching versions, then selects at most `pageSize` history IDs
using `HistoryRecordedAt DESC, HistoryID DESC`. Only that bounded page is joined
to the mirrored rows and their indexed predecessors. All queries use one
read-only repeatable-read transaction. Independent requests can observe later
changes and shifted offsets; entity-wide sorting and deep offsets can still cost
database work. This does not materialize the full history in application memory
or sort the full denormalized UNION view to serve a page.

Privacy projections cover business keys, relevant state/date/quantity fields,
vehicle make/model/year, and repair category/labor hours. The exact projection
is in `history-sources.ts`, checked against the authoritative SQL by focused tests.
Contacts, names, VINs, personal login information, free-text descriptions/reasons,
financial amounts, and arbitrary JSON fields are not selected into payloads or
returned. Customer values therefore show only their record key; other changes
remain redacted. User/security/reference histories are intentionally outside this
endpoint's current scope; they are not missing from the database.

The database supports the described core temporal requirement, with explicit
limits: initial snapshots cannot recover pre-observation values, original actors,
or unknown prior validity; there are no mirrored histories for the three workflow
policy tables; and native account/grant changes are outside the temporal model.
This endpoint does not fabricate those records or claim a complete security audit.
It also is not yet usable by an authenticated screen: trusted web identity and an
approved native history read interface remain unresolved. Current manager grants
on `vw_AuditTrail`/`sp_ListAuditTrail` do not grant `shop_service` direct SELECT on
these history tables. A database owner must review least-privilege access
separately. No grants, procedures, views, histories, triggers, or production SQL
were changed to make the endpoint work.

## Connection and security boundaries

`src/lib/server/db-config.ts` and `db.ts` import `server-only`, which makes an
accidental Client Component import fail in Next.js. Credentials are read only at
runtime on the server; the Next config does not inject env values into bundles.
No database connection is needed for TypeScript checks or builds.

The lazy process-wide pool survives development hot reloads. Connections have a
five-second connect timeout; the health query has a five-second query timeout.
Overload fails immediately instead of creating an unbounded queue. mysql2 returns
connections after pool queries. Multiple SQL statements are disabled. The probe
is fixed SQL and accepts no browser input. Future input-dependent SQL must use
bound values. Remote TCP requires certificate verification; socket connections
use the selected local instance. This is a Node server application, not an Edge
or static-export application.

Workflow writes now have an OIDC access-token verifier and a reviewed server-side
subject-to-person mapping. No provider or real user mappings are configured by
this repository; missing configuration remains closed. A service credential is
not an authenticated human. Protected read endpoints still need their own verified
identity and approved resource scope before returning data. Browser actor IDs,
role headers, and privilege claims cannot establish identity. Native grants,
`DatabasePrincipal`, `PrincipalDelegation`, `UserRolePolicy`,
`RoleProcedurePermission`, and the existing actor/context procedures remain the
authorization boundaries. Do not call internal resolvers with elevated credentials,
set actor session variables to impersonate users, or give all users a manager role.
The `USER()`-filtered technician views cannot scope a shared service connection
to a human technician.

The scoped `read-access.ts` gates deliberately deny every request; there is no
environment switch, browser-header shortcut, sample session, or default person.
Before replacing this gate, integrate a real verified server session, map its
subject to a database person, and determine authorized read scope from trusted
database policy. The current queries are **shop-wide** and must never be enabled
for every authenticated person. Technician-scoped access needs a separate reviewed
read design; the existing `USER()` views identify native person logins, not people
behind the shared service pool. `PrincipalDelegation` only bounds named procedure
calls; it does not authorize direct SELECT on behalf of a person.

An independent blocker is the native read path: the documented service role has
EXECUTE only. Stage 2 queries read `ServiceAppointment`, `Repair`, and `Part`, but
no service grants were added. An owner must approve a read interface and its scope,
then provision least-privilege access separately before deployment. Do not grant
the service a broad human role or bypass database authorization. Production SQL
also does not expose workflow-policy tables to application roles, and audit access
is manager-only. No existing SQL is changed here.

Stage 3 adds independent `requireMetadataReadAccess` and `requireAuditReadAccess`
gates; both remain closed with no configuration bypass. Metadata reads require
an approved interface to `WorkflowState`, `WorkflowTransition`,
`WorkflowTransitionRole`, `IndicatorValue`, `UserAccount`, `UserRolePolicy`,
`Technician`, `DatabasePrincipal`, `RoleProcedurePermission`, and
`PrincipalDelegation`. Operational audit reads require `AuditLog` and the
`audit_entity` catalog lookup. These dependencies describe the implementation,
not authorization to grant broad SELECT. Native role grants in the current SQL do
not provide this interface to `shop_service`. The authorized indicator procedure
alone does not expose workflow policies or scoped action discovery. An owner must
review a least-privilege read design and authenticate the real person before
either gate is replaced. Do not grant internal resolver/context routines, read
system grant tables with elevated credentials, or add manager membership as a
workaround. Existing actors, delegation, mutation procedures, W1–W4 protections,
histories, and native grants are unchanged.

`/api/history` shares the existing audit gate and additionally needs an approved
read interface for the selected business `<Table>History` tables. Its table
registry is a privacy/source boundary, not an authorization bypass or a request
to broaden a service role. Returning data through the existing temporal view
alone would not supply Snapshot/validity information; this direct reader remains
closed until its native read path has been approved and provisioned separately.

## Task 2 — authenticated workflow actions

### `POST /api/workflow/actions`

This is a backend API for an existing OIDC provider's JWT access tokens. It does
not create an issuer, implement a login/password store, mint tokens, or treat the
fictional MySQL demo people as web sessions. The provider's login flow remains
responsible for authenticating the end user and obtaining an API access token.
There is no unauthenticated workflow bypass, token query parameter, or cookie
authentication fallback.

Set the four `WORKFLOW_AUTH_*` variables only from your real provider and a reviewed
subject-to-person registration. The issuer and public key endpoint must be HTTPS,
without URL credentials, query strings, or fragments. Verification uses JOSE with
an explicit RS256/ES256 algorithm allowlist, exact issuer and API audience,
required `sub`/`iat`/`exp`, token type `at+jwt`, maximum age 15 minutes, expiration
and not-before checks, and five seconds of clock tolerance. The `at+jwt` header is
required to distinguish this access-token profile from ID tokens. If your provider
does not issue this profile, its integration needs explicit review; do not disable
signature/type/audience checks just to accept a token. The implementation follows
[JOSE verification options](https://github.com/panva/jose/blob/main/docs/jwt/verify/interfaces/JWTVerifyOptions.md),
[trusted remote key resolution](https://github.com/panva/jose/blob/main/docs/jwks/remote/functions/createRemoteJWKSet.md),
and [JWT audience/algorithm guidance](https://www.rfc-editor.org/rfc/rfc8725.html).

The key resolver uses only the configured URL, with a five-second fetch timeout,
30-second refresh cooldown, and five-minute key cache. No token-provided issuer,
`jku`, role, group, `userId`, or actor claim selects keys or grants authority.
Only the signed, verified subject is mapped, within the single configured issuer,
to the server's reviewed person ID. Usernames/emails are not implicit fallback
identifiers. A valid but unmapped subject gets `403`. JWTs are bearer credentials:
the app stores neither tokens nor private signing keys, and does not provide
immediate provider-side revocation/introspection. Short token age, mapping removal,
and current database delegation/permission checks bound continuing access. Treat
tokens as secrets and serve the deployed API over HTTPS.

The JSON request contract is:

```json
{
  "entityType": "Repair",
  "recordId": 11,
  "procedureName": "sp_SetRepairStatus",
  "parameters": { "status": "In Progress" }
}
```

IDs in examples identify request shape, not records installed by this task.
The top-level object accepts only `entityType`, `recordId`, `procedureName`, and
optional `parameters`. IDs must be positive SQL INTs. The procedure is a requested
action, not a permission claim: it must match one of the fixed typed adapters below
and the matching entity. Arbitrary routine/table/column dispatch is forbidden.
Actor IDs, roles, captured prices, and SQL supplied in the body are rejected,
including extra fields inside `parameters` or parts entries.

| Entity | Procedure | Parameters |
| --- | --- | --- |
| `ServiceAppointment` | `sp_SetServiceAppointmentStatus` | `status` (nonblank, max 20), optional `cancellationReason` (NULL or nonblank, max 500) |
| `Repair` | `sp_SetRepairStatus` | `status` (nonblank, max 20) |
| `Repair` | `sp_CompleteRepair` | `technicianId`, optional `parts` (NULL or array of `{partId, qty}`); maximum 100 entries, positive integer IDs/quantities |
| `Repair` | `sp_OverrideRepairCompletion` | `reason` (nonblank, max 500) |
| `RepairEstimate` | `sp_SubmitRepairEstimate` | No parameters |
| `RepairEstimate` | `sp_ExpireRepairEstimate` | No parameters |
| `RepairEstimate` | `sp_DecideRepairEstimate` | `decision` (nonblank, max 20) |
| `RepairEstimate` | `sp_FinalizeRepairEstimate` | No parameters |
| `Invoice` | `sp_FinalizeInvoice` | No parameters |

The adapter registry is an interface/signature boundary, not a hard-coded
workflow-state, transition, or role-permission matrix. Status and decision codes
are checked by the database's existing indicator/workflow policy, and the public
procedure remains authoritative. Duplicate part entries stay intact for the
procedure's validation, aggregation, locking, price capture, and stock deduction.
`technicianId` is a claimed business assignment, not authenticated identity: the
database verifies it against the current assignment and the responsible person.
Generic repair status completion still fails; normal completion and reasoned
manager override retain their dedicated paths and all W1–W4 checks.

Example request without placing the access token in process arguments or printing
it: make `WORKFLOW_ACCESS_TOKEN` available through your local secret process, then
run from `web/` while the app is serving. For nonlocal use, use the HTTPS app URL.

```bash
node --input-type=module - <<'JS'
const token = process.env.WORKFLOW_ACCESS_TOKEN;
if (!token) throw new Error('Supply a real API access token through the environment.');
const response = await fetch('http://localhost:3000/api/workflow/actions', {
  method: 'POST',
  headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ entityType: 'Repair', recordId: 11,
    procedureName: 'sp_SetRepairStatus', parameters: { status: 'In Progress' } }),
});
console.log(response.status, await response.json());
JS
```

The endpoint authenticates before reading/parsing the body or opening MySQL.
Only JSON is accepted, and the streamed body is bounded to 16 KiB regardless of
claimed Content-Length. Cross-site browser requests or a mismatching Origin are
denied; no credentialed CORS or cookie fallback is enabled. Nonbrowser requests
without Origin still require a valid bearer token. Responses use `no-store`.

Each authorized action opens a **fresh `shop_service` connection**, sets session
autocommit=1, completion_type=0, and UTC, then executes exactly one fixed,
parameterized public `CALL`. The mapped person is supplied in the procedure's
actual actor parameter position, including the distinct repair-completion
signature. The application does not begin/commit its own transaction, set actor
session variables, write context/business tables directly, or call internal
resolvers. Native EXECUTE, exact service `DatabasePrincipal` registration,
`PrincipalDelegation`, current `RoleProcedurePermission`/profile, protected
OperationContext, ownership, and workflow/business checks remain in the database.

Write connections are separate from the existing read pool, with concurrent
write sessions bounded per Node process by `MYSQL_POOL_SIZE`. Budget for both
read-pool and write-session limits across workers/replicas. Setup has a five-second
query timeout; the one CALL has a 30-second timeout. Success closes the fresh
session; failure destroys it, so no user hint or uncertain transaction state can
return to a shared pool. Cleanup errors do not overwrite the known operation
result. No action is automatically retried.

A `200` response contains `status: "completed"`, `entityType`, `recordId`,
`procedureName`, and boolean `warnings`. Here `completed` means the procedure
returned its expected record ID; it is not a fabricated business workflow state.
Nonfatal server warnings retain success with `warnings: true`; raw diagnostics
are not returned. Never replay a completed action just to clear a warning.

| Status | Meaning |
| --- | --- |
| `400` | Invalid request/parameters, invalid indicator or business data. |
| `401` | With configured authentication, missing/invalid/expired/wrong-profile access token; includes a Bearer challenge. |
| `403` | Unmapped person, cross-site request, native EXECUTE/delegation/role/ownership denial, or protected-entry violation. |
| `404` | A required business record no longer exists. |
| `409` | Current lifecycle, schedule, stock, financial-total, lock, or other published conflict. Refresh and resolve before resubmitting. |
| `413` / `415` | Oversized body / non-JSON content type. |
| `500` | Published internal consistency failure, with no internal details exposed. |
| `503` | Missing/unavailable provider setup, unavailable database/capacity, or an unconfirmed mutation outcome. |

Connection loss, timeout, unexpected CALL output, and other unclassified failures
after CALL begins return `WORKFLOW_OUTCOME_UNCONFIRMED`. The database may already
have committed. Refresh/reconcile the record before any resubmission; there is no
idempotency key or exactly-once execution guarantee. Even a numeric conflict is
not an instruction for automatic replay. Public errors contain neither SQL,
credentials, tokens, actor context, server messages, nor grant details.

### Remaining Task 2 setup and validation limits

No real provider endpoints, access-token audience/profile, reviewed subject map,
service credentials, or target records were supplied/configured locally. The
default new POST therefore remains `503 AUTHENTICATION_UNAVAILABLE`; configuring
real issuer/mapping values enables actual verification rather than a hard-coded
successful identity. Review and set the four auth variables through server-only
deployment configuration. Do not use test signing keys, test tokens, sample
subjects, or fixture actor IDs as production authentication.

The documented service example grants only booking, repair completion, and
indicator reading, with limited example delegations. It does not grant all nine
actions. A database owner must independently verify the service registration,
appropriate native EXECUTEs and exact person/operation delegations, and each
person's current permissions, for the actions actually intended. This task creates
no SQL accounts, grants, person records, delegations, migrations, or production
data. Missing authority produces a denial, never an admin/root/person fallback.

The existing five read gates are unchanged and still reject requests, even if
workflow authentication is configured. A verified token alone cannot authorize
shop-wide appointment/dashboard, metadata, operational audit, or history reads.
Their reviewed read scopes and native read interfaces remain separate blockers.
This task does not expose policy tables or enable broad SELECT rights to support
the action API.

Tests use ephemeral signing keys and real JOSE cryptography; only remote key
transport and SQL execution are mocked. They verify that signatures/claims must
pass before any SQL connection, role/actor claims have no authority, all nine real
procedure signatures bind the verified person correctly, invalid bodies and
cross-site requests are rejected, current database denials survive, connections
are cleaned up, warnings retain success, and unknown outcomes are never replayed.
Live provider/MySQL workflow execution is not claimed until the setup above is
supplied and an explicit live test is authorized against appropriate records.

Task 2 validation under Node 24.22.3: **297 focused tests passed**, TypeScript
passed, and the production build passed. Production HTTP checks confirmed the
unconfigured workflow route stays closed even with forged identity claims,
cross-origin POSTs are denied, GET/PUT/DELETE return `405`, no CORS exposure is
introduced, and all five existing read gates remain closed. Server authentication
and database markers were absent from client JavaScript. No live provider/MySQL
mutations or complete Python database regression suite were run.

## Validation

```bash
npm test             # Focused reads, history, cryptographic authentication and workflow tests
npm run typecheck
npm run build
npm run test:db      # Explicit live read-only test; requires configured real service
npm run start       # Serve the production build locally
```

Unit tests exercise configuration validation, administrative-login rejection,
transport/TLS requirements, pool limits/reuse, real handler response construction,
query execution, transient recovery, and sanitized failure handling. The opt-in
live test uses the real driver and configured account; it asserts the selected
database and original service login, and never creates accounts or test data.
It fails when setup is missing rather than skipping or inventing credentials.

Stage 2 tests cover pagination boundaries, MySQL LIMIT/OFFSET binding, stable
ordering, count/page snapshots, dashboard response structure and field semantics,
database-defined status groups, empty results, sanitized errors, transaction
cleanup, and real-gate rejection of spoofed headers/cookies/actor/role claims.
Success-path handler tests mock the closed gate **only in the test runner**;
production has no mock authentication or mock data. No live business reads are
claimed while identity integration and native service read access are unresolved.

Stage 3 tests exercise catalog-derived states/labels/flags, bound server subject
selection, role/procedure/delegation query restrictions, ineligible-person denial,
empty metadata, audit catalog membership and filters, ID/page boundaries,
parameter binding, empty pages, actor NULL preservation, privacy projections,
rejected-payload suppression, native permission/connectivity errors, rollback,
and real-gate rejection of forged browser claims on all four protected routes.
As in stage 2, successful identities and SQL results are mocked only in unit tests;
these checks do not establish that real SQL grants or web authentication exist.

The Node test runner alone aliases `server-only` to an empty module so server code
can execute outside Next.js; the application build uses the real guard. No full
Python database regression run is required or performed for this stage.

The production build uses Next.js's supported Webpack compiler. Turbopack's CSS
worker required an additional local port that this execution environment denied;
the Webpack production build passed without database credentials.

Stage 1 validation under Node 24.22.3: **27 focused tests passed**, TypeScript passed,
and the Webpack production build passed. Production HTTP checks confirmed home
`200`, unconfigured health `503` with the sanitized JSON/no-store header, and
unsupported health POST `405`. Server connection markers were absent from client
JavaScript bundles. The live `test:db` was not run because service credentials and
the intended instance were not configured; no successful MySQL connection is claimed.

Stage 2 validation under Node 24.22.3: **92 focused tests passed**, TypeScript passed,
and the production build passed. Production HTTP checks confirmed both business
routes reject absent/forged identity claims with sanitized uncached `503`, even
with invalid pagination; both POSTs returned `405`. Client JavaScript excludes
server connection/query markers. These checks do not validate live SQL execution:
the identity integration, native service read grants, and local connection setup
remain unresolved.

Stage 3 validation under Node 24.22.3: **149 focused tests passed**, TypeScript
passed, and the production build passed. Production HTTP checks verified 10 new
metadata/audit requests (including forged identity claims and invalid filters)
return sanitized uncached `503`; unsupported POSTs return `405`. No live database
reads or SQL regression assertions were run: trusted authentication, approved
native read interfaces, and local service configuration remain unresolved.
No production SQL, roles, users, grants, or existing data were modified.

Temporal history tests additionally cover the source-column/index contract,
entity/complete-key validation, composite key searches and renames, SQL pagination
before payload joins, Snapshot unknowns, update before/after validity, deletion
closure, key reuse, exact BIGINT strings, privacy redaction, scoped access denial,
and failure rollback. The real access-gate tests also include `/api/history`;
successful reads are mocked only in unit tests, and no successful live SQL
execution is claimed while service setup and authorization remain unresolved.

Temporal endpoint validation under Node 24.22.3: **206 focused tests passed**,
TypeScript passed, and the production build passed. Ten production HTTP requests
to history/operational audit (including forged identity and invalid input) returned
sanitized uncached `503`. History POST/PUT/DELETE returned `405`. Server connection
and temporal-query markers were absent from client JavaScript. No live MySQL
assertions or Python database regression suite were run, and no production SQL or
grants were changed. The operational `/api/audit` implementation was preserved.

Framework references: [Next.js App Router setup](https://nextjs.org/docs/app/getting-started/installation),
[Route Handlers](https://nextjs.org/docs/app/getting-started/route-handlers), and
[mysql2 pools](https://sidorares.github.io/node-mysql2/docs/examples/connections/create-pool).
