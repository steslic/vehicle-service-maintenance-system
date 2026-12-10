# Operational web API reference

Start with the [web README](../web/README.md). This reference describes HTTP
contracts; [authentication](web-authentication.md), [GUI metadata/setup](gui-metadata.md)
and [native procedure interfaces](procedure-operations.md) are maintained separately.
The route implementations are under [web/src/app/api](../web/src/app/api).

## Endpoint index

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/maintenance/[resource]` | Authorized record editor metadata or bounded business record list. |
| GET | `/api/maintenance/options` | Authorized paginated editor foreign-key labels. |
| POST | `/api/maintenance/[resource]` | Execute a presented create/edit or estimate lifecycle action. |
| GET | `/api/health` | Public minimal database connectivity probe. |
| POST | `/api/auth/login` | Start same-origin provider sign-in. |
| GET | `/api/auth/callback` | Validate the OIDC callback and establish a server session. |
| GET | `/api/auth/session` | Authenticated status and expiry only. |
| POST | `/api/auth/logout` | Revoke the app session and initiate provider logout. |
| GET | `/api/dashboard` | Daily operational metrics and status breakdowns. |
| GET | `/api/appointments` | Authorized scheduled appointments. |
| GET | `/api/appointments/create` | Appointment form metadata and current creation capability. |
| GET | `/api/appointments/options` | Paged customer, vehicle and active-technician choices. |
| GET | `/api/repairs` | Repair drill-down list. |
| GET | `/api/parts` | Inventory drill-down list. |
| GET | `/api/invoices` | Invoice drill-down list. |
| GET | `/api/metadata` | Workflow states, eligible transitions and referenced status domains. |
| GET | `/api/metadata/screens` | Authorized screen/detail/grid descriptors. |
| GET | `/api/metadata/filters` | Authorized filter descriptors and reference choices. |
| GET | `/api/records/[resource]/[recordId]` | Operational record details and available actions. |
| GET | `/api/audit` | Operational AuditLog, including safe rejected-attempt summaries. |
| GET | `/api/history` | Business record versions, observations and validity periods. |
| GET | `/api/audit-trail` | Successful temporal events through the protected reader. |
| POST | `/api/workflow/actions` | Execute a supported creation, presented action or typed workflow command. |

## Authorization and errors

Business, metadata and workflow requests use the server-managed browser session
or an explicit provider bearer token. Auth routes have their own OIDC/session
checks; health is intentionally unauthenticated. See the
[token/session contract](web-authentication.md#session-and-verification-contract).
An explicit invalid Authorization header never falls back to a cookie.

| Current database role | Appointment list/details | Dashboard, repairs, parts, invoices and booking | Workflow metadata | Audit, history and temporal trail |
| --- | --- | --- | --- | --- |
| Service Advisor | Shop-wide | Shop-wide | Eligible transitions | Denied |
| Technician | Assigned appointments | Assigned repairs; shop parts; dashboard/invoices/booking denied | Eligible transitions | Denied |
| Manager | Shop-wide | Shop-wide | Eligible transitions | Shop-wide |
| Unknown/unlisted | Denied | Denied | Denied | Denied |

The authoritative matrix is [read-policy.json](../web/src/lib/server/read-policy.json).
It grants no write authority. Every reader resolves current `UserAccount`,
`UserRolePolicy`, active technician linkage and the actual SQL `USER()` Service
registration in the same snapshot as its data. Service registration requires
`DatabasePrincipal.PrincipalType='Service'` with NULL UserID. Technician predicates
restrict both records and totals; a browser cannot select a different technician.
The service cannot use native-person `vw_MyAppointments` to identify the OIDC user.

Identity headers/cookies, URL hints and signed role/actor claims do not grant
scope. There is no role/profile cache: subsequent requests see committed changes;
in-flight requests retain their transaction snapshot. Native SELECT remains an
independent gate, with no elevated fallback. Exact column profiles are maintained
in [service-access-policy.json](../scripts/service-access-policy.json), not duplicated here.

JWT verification precedes filter/body parsing and database access; Origin checks
can reject cross-site writes first. Syntax errors may be returned before database
role resolution, while catalog membership and reads follow the scope check.
Protected responses use `Cache-Control: no-store` and the Node runtime. Failures
roll back reads; connections with uncertain transaction state are destroyed.

Read connections use a lazy per-process pool that survives development reloads;
builds/type checks need no live database connection. Pool overload fails without
an unbounded wait queue, multiple SQL statements are disabled, and input values
are parameterized. Fixed server bindings choose identifiers. Remote TCP verifies
the configured CA and hostname; there is no credential or transport fallback.

| Read response | Meaning |
| --- | --- |
| `200` | Authorized, projected data; an empty result is valid. |
| `400 INVALID_*` | Invalid filters, sort, page or record reference. |
| `401` | Missing/invalid/expired authentication; includes a Bearer challenge. |
| `403 FORBIDDEN` | Unmapped subject, invalid profile/Service registration, denied role/scope or ordinary native read denial. |
| `404 RECORD_NOT_FOUND` | Missing operational record or one outside assignment scope. |
| `503 AUTHENTICATION_UNAVAILABLE` | Missing/invalid/unavailable identity or session setup. |
| `503 GUI_METADATA_UNAVAILABLE` | Missing/invalid screen catalog or missing service access to its columns. |
| `503 READ_AUTHORIZATION_UNAVAILABLE` | Invalid server read-policy configuration. |
| `503 DATABASE_UNAVAILABLE` | Database configuration/login/connection/query/capacity failure. |

Public errors contain fixed messages/codes, never raw SQL, credentials, tokens,
native sessions, grants or driver diagnostics. The GUI distinguishes unavailable
screen configuration from genuine employee access restriction.

## Health and API clients

`GET /api/health` runs fixed `SELECT 1 AS ok` through the configured pool. It
returns `{"status":"ok"}` with 200 or sanitized `DATABASE_UNAVAILABLE` with 503;
both are uncached. Success proves connectivity, not schema compatibility,
employee authorization, Service registration or correct grants.

Browser clients use same-origin HttpOnly sessions automatically. For a separate
API client, obtain a real access token through your private credential process.
For example, from `web/`, with `WORKFLOW_ACCESS_TOKEN` supplied privately:

```bash
node --input-type=module <<'JS'
import nextEnv from '@next/env';
nextEnv.loadEnvConfig(process.cwd(), true);
const token = process.env.WORKFLOW_ACCESS_TOKEN;
const origin = new URL(process.env.OIDC_APP_URL ?? '');
if (!token || origin.protocol !== 'https:') throw new Error('Configure HTTPS and a private API token.');
const response = await fetch(new URL('/api/appointments?pageSize=1', origin), {
  headers: { Authorization: `Bearer ${token}` },
});
console.log(response.status);
JS
```

Trust the local development CA when using Node against localhost HTTPS. Do not
disable TLS, print tokens, include them in URLs, or paste them into shell arguments.
The example reports status only and performs no mutation.

## Offset pagination, sorting and operational lists

Appointments, repairs, parts, invoices, AuditLog and version history return:
`{ records, total, page, pageSize }`. Defaults are page 1 and size 25; size is
1–100. `total` is the exact authorization-aware count. Invalid, empty, repeated,
fractional, unsafe or overflowing page/offset values yield `INVALID_PAGINATION`.
Pages beyond the result set return empty records with the actual total.

MySQL applies bound LIMIT/OFFSET with deterministic unique-key ordering. Profile,
filters, count and page share one read-only repeatable-read snapshot. Independent
requests can see new data and shifted offsets; deep offsets/counts can still be
costly. The browser fetches viewport batches and retains at most three record
pages; see [virtual grid behavior](gui-metadata.md#viewport-loading).

All six APIs accept `sort=<supported-key>&direction=asc|desc`. Direction defaults
to asc when a sort is requested; otherwise the existing default order applies.
Unknown keys, duplicate sorts, direction without a sort or invalid directions
produce `INVALID_SORT`. Keys are defined in [grid-contract.ts](../web/src/lib/grid-contract.ts)
and bound to fixed SQL columns in [grid-sort.ts](../web/src/lib/server/grid-sort.ts),
with numeric/DECIMAL sorting, native NULL ordering and a unique-key tie-breaker.

| Resource | Optional filters | Record fields | Default order |
| --- | --- | --- | --- |
| Appointments | `date`, `status` | `appointmentId`, `vehicleId`, `technicianId`, `appointmentDateTime`, `status`, `estimatedDuration`, `vehicle`, `vin`, `serviceRequestDescription`, `assignedTechnician` | AppointmentDateTime ASC, AppointmentID ASC |
| Repairs | `date`, `dateField=repair` or `completion`, `status` | `repairId`, `appointmentId`, `repairDateTime`, `completionDateTime`, `status`, `vehicleId`, `technicianId`, `vehicle`, `vin`, `assignedTechnician`, `appointmentDateTime`, `appointmentStatus`, `repairType`, `repairDescription`, `laborHours`, `partsUsed` | RepairDateTime ASC, RepairID ASC |
| Parts | `lowInventory=true` or `false` | `partId`, `partNumber`, `partName`, `quantityOnHand`, `minimumInventoryLevel`, `active`, `availability` | PartNumber ASC, PartID ASC |
| Invoices | `date`, `status` | `invoiceId`, `appointmentId`, `invoiceDate`, `status`, `totalAmount` | InvoiceDate ASC, InvoiceID ASC |

Dates are real `YYYY-MM-DD` values from `1000-01-01` through `9999-12-30`;
ranges use `[midnight, next midnight)`. Appointment dates mean scheduled dates;
invoice dates mean InvoiceDate. Repair `dateField` defaults to repair date and
requires `date` when supplied. Date/status predicates intersect assignment scope
identically for counts and rows. Status text is bound; an unmatched stored status
returns no rows. Resource-inapplicable, repeated or malformed known filters yield
`INVALID_FILTER`. Stored DATETIME strings are preserved without inventing offsets.
Low inventory means strictly below minimum and includes inactive parts, as in RQ-04.

## Dashboard and revenue definition

`GET /api/dashboard` is shop-scoped for Advisors/Managers. Technicians receive
403 rather than partial metrics that could reveal shop-wide totals. One captured
MySQL `UTC_DATE()` supplies the default `date` and `timeZone: "UTC"`.
Optional `?date=YYYY-MM-DD` selects another report day for all daily bounds.
Malformed, repeated or out-of-catalog-range dates return `400 INVALID_FILTER`.
The response includes `filters`: the existing validated appointment filter
descriptor projected to its date field for the shared dashboard filter form.
Dashboard access also requires the existing GUI catalog read profile; missing
catalog columns/definitions return `503 GUI_METADATA_UNAVAILABLE`.

| Field | Definition |
| --- | --- |
| `daily.appointmentsScheduled` | AppointmentDateTime in the report day, including every status; not booking-creation date. |
| `daily.appointmentsByStatus` | Those appointments grouped by current stored status; `{status,label,count}` follows `appointment_status` catalog order and includes zero-count choices. |
| `daily.repairsDated` | RepairDateTime in the report day; the schema has no repair creation timestamp. |
| `daily.repairsCompleted` | CompletionDateTime in the report day. |
| `daily.revenue` | Exact DECIMAL string summing finalized Invoice.TotalAmount by InvoiceDate; zero is `"0.00"`. |
| `repairsByStatus` | All-time repair counts by current stored status; `{status,label,count}` follows `repair_status` catalog order and includes zero-count choices. |
| `lowInventoryParts` | QuantityOnHand strictly below MinimumInventoryLevel, including inactive parts. |

**Daily revenue means finalized invoice value, not cash received or a new
accounting rule.** Include only `Status='Finalized'`, exclude Draft, and select
by **InvoiceDate**, not finalization, appointment or repair-completion time.
A backdated invoice finalized today belongs to its invoice date. Sum each invoice
once without joining line items; native finalization already validates totals.
Keep DECIMAL arithmetic and string formatting; invent no currency, tax, payment,
refund or revenue-recognition policy absent from the [FRD](FRD.md).

All metrics use one snapshot and half-open day ranges. Stored scheduling values
are compared to UTC calendar bounds, not reinterpreted as a local timezone;
confirm the deployment's scheduling convention. Empty data gives real zero counts
and clickable zero-count status rows. Completed/Cancelled appointment groups
use the scheduled date and current status, not the date of the status transition.
Cards/statuses link to corresponding filtered lists. See the
[counting rules, drill-down mappings and verification report](dashboard-drilldowns.md).

## Metadata, record details and booking

- `/api/metadata` accepts no query parameters. It returns `states`, `transitions`
  and `indicatorValues` for workflow status domains. State/value order follows
  entity/domain, catalog DisplayOrder and code; transitions order by entity,
  source, target and procedure. Transitions intersect current role, entitlement
  and exact service/person delegation. Empty transitions do not revoke reads or
  prove a workflow action will succeed. It does not dump every reference domain.
- `/api/metadata/screens?resource=<view>` and `/api/metadata/filters?view=<view>`
  support appointments, repairs, parts, invoices, audit, history and audit-trail.
  They enforce the requested resource's read policy. The
  [catalog contract](gui-metadata.md#catalog-contract) owns field kinds, labels,
  order, indicator choices, dependencies and validation bounds. `recordKey` retains
  the internal ID; `recordLabelKey` selects the visible grid link field. Metadata cannot
  expand fixed privacy projections or choose arbitrary SQL identifiers/procedures.
- `/api/records/<resource>/<recordId>` supports the four operational resources.
  It returns resource/ID/entity/title, projected record fields and workflow
  availability/actions. Assigned readers cannot distinguish another person's
  appointment or repair from a missing record. Repair details additionally return
  metadata-authored `collections` with bounded, nonfinancial parts-usage rows.
  Parts are read-only in the operational workflow view; authorized maintenance
  remains separate. Estimates use the authorized maintenance editor. Missing transition capabilities
  can make workflow actions unavailable without hiding authorized record data.
- `/api/appointments/create` returns screen/help and either a ready opaque action
  or an unavailable capability. Creation requires a shop-scoped Advisor/Manager,
  native EXECUTE, exact delegation, current entitlement and the Scheduled initial
  state. It has no source-state transition. Catalog failure remains a setup error.
- `/api/appointments/options?resource=customers|vehicles|technicians` returns
  paged `{value,label}` records plus total/page/pageSize. It rechecks booking
  capability. Vehicles require `parentId=<customerId>`; technicians must be active.
  Optional `q` searches literal text/ID, maximum 100 characters. Default size is
  25, maximum 100, ordered by ID. Labels include customer/technician names or
  vehicle make/model/year; contacts and VINs remain excluded.

Booking uses database-record dropdowns with paged search, resets vehicle selection
when the customer changes, and uses inputs for future UTC date/time, service
request and whole-minute duration. Current seed limits are 500 characters and
1–1440 minutes; validated metadata can tighten limits. Confirmation is required.
The server supplies creator identity and initial status; native ownership, active
technician and overlap checks remain authoritative. Success opens the returned
appointment ID. Missing lookup access never falls back to an unrestricted ID box.

## Audit, versions and temporal events

All three APIs are Manager-only and serve different evidence. Filter dates are
inclusive UTC calendar days; `from` must not follow `to`. Actor IDs refer to
stored application people, not arbitrary caller identity claims.

| API | Filters beyond offset pagination/sort | Evidence |
| --- | --- | --- |
| `/api/audit` | Optional `entityType`, `entityId`, `auditId`, `action`, `actorUserId`, `from`, `to` | Operational AuditLog, including rejected attempts. |
| `/api/history` | Required `entityType`; optional `recordId`, `actorUserId`, `from`, `to` | Versions, snapshots, validity and deletion closure. |
| `/api/audit-trail` | Required `entityType`; optional complete `recordId`, positive `actorUserId`, `from`, `to`, `beforeEventId`, `pageSize` | Successful temporal changes; EventID keyset pagination, not OFFSET/sort. |

Audit/history support `actorUserId=unknown` for NULL attribution. The temporal
reader rejects unknown-only filtering; its NULL actor argument means no filter.

### Operational AuditLog

`entityType`/`action` membership comes from the existing audit indicator domains.
`entityId` requires an entity; IDs are positive SQL INTs, at most 2147483647.
Records include `auditId`, stored `{userId}` actor or NULL, action, timestamp,
entityType/entityId, limited previous/new values, and a `rejection` summary only
for Rejected events. Default order is Timestamp DESC, AuditLogID DESC.

Published changes are limited to Status, AppointmentDateTime, EstimatedDuration,
CompletionDateTime, QuantityOnHand, QuantityUsed and CompletionMode. Missing/NULL
keys are omitted in this operational projection; `{}` means no publishable keys,
not proof that no change occurred. Rejected previous/new values remain NULL.

Rejected operation/reason codes come only from exact reviewed procedure/entity
and procedure/error pairs in trusted logger fields. Request data cannot override
those captured fields. Raw diagnostic columns, error text and rejected request
payloads remain private. The UI displays attempted operation, rejection status,
and a fixed public reason when available. **Reason: Not available for publication.**
is the frontend fallback for a NULL/unpublishable reason: the stored reason may
be absent or outside the reviewed allowlist. It does not establish which case
occurred and must not be replaced by untrusted descriptions. The business action
Reject is separate from the failed-attempt action Rejected. See
[publication codes](../web/src/lib/audit-rejections.ts) and
[SQL projection](../web/src/lib/server/audit-rejections.ts).

### Record history

Supported case-sensitive entities and complete keys are:

| Entity | Key |
| --- | --- |
| Customer | CustomerID |
| Vehicle | VehicleID |
| Technician | TechnicianID |
| Part | PartID |
| ServiceAppointment | AppointmentID |
| Repair | RepairID |
| RepairEstimate | EstimateID |
| EstimateLineItem | EstimateID and LineNumber |
| Invoice | InvoiceID |
| InvoiceLineItem | InvoiceLineItemID |
| PartsUsage | PartsUsageID |

Single keys accept a positive INT or JSON object containing exactly the named
key; composite keys require complete numeric JSON objects with no extra fields,
for example `{"EstimateID":8,"LineNumber":2}` (URL-encode the value). LineNumber
permits the signed INT range; other keys must be positive INTs. Example IDs show
syntax only. Unsupported entities, duplicate filters, wrong/incomplete keys and
excessive input produce `INVALID_HISTORY_FILTER`. Table/column bindings come from
[history-sources.ts](../web/src/lib/server/history-sources.ts), never caller SQL.

The offset envelope's `total` counts versions, not operations or distinct records.
Default order is HistoryRecordedAt DESC, HistoryID DESC. The query pages history
IDs before hydrating versions and indexed predecessors; it does not materialize
all histories in application memory. Deleted records remain searchable.

| Record fields | Meaning |
| --- | --- |
| `entityType`, `recordId` | Entity and complete stored key object. |
| `historyId`, `version`, `origin` | Decimal-string BIGINT IDs/version and Snapshot/Insert/Update origin. |
| `actor`, `timestamp` | Stored HistoryUserID or NULL; HistoryRecordedAt, which is observation time for snapshots. |
| `validFrom`, `validTo`, `isCurrent` | Half-open validity; NULL start means unknown, NULL end means not closed. |
| `startEventId`, `endEventId` | Decimal-string temporal event links or NULL. |
| `previousVersion` | Event-linked predecessor ID/version/validity, or NULL. |
| `previousValue`, `newValue` | Reviewed predecessor/version projection, retaining explicit SQL NULL values. |
| `closure` | Closing operation, timestamp and stored actor, or NULL while open. |

Delete closes the last version instead of inventing an empty one. Event links,
not version-minus-one or a live-key join, identify predecessors across key changes.
Insertion after deletion has no predecessor, even when version numbering continues.
Key filters match the stored key exactly; search both keys when reviewing a rename.

The reviewed payload includes business keys, states, dates, quantities, vehicle
make/model/year and repair category/labor hours. It excludes contacts, names,
VINs, logins, free text/reasons, amounts and arbitrary JSON. Customers therefore
publish only keys. User/security/reference histories remain outside this API.
Initial observations cannot recover earlier actors, values or unknown validity;
workflow-policy and native-grant changes are not a complete temporal security log.
See [database history semantics and limits](temporal-audit.md).

### Protected temporal reader

`/api/audit-trail` uses the same eleven reviewed entities/projections with
`sp_ListAuditTrailForActor`, not unrestricted `sp_ListAuditTrail` access. It
verifies the authenticated requester separately from responsible-person filters,
including a current Manager role and exact approved service delegation.

`beforeEventId` is an exclusive descending unsigned BIGINT decimal-string cursor.
The response is `{records,pageSize,nextBeforeEventId}` with no invented total;
default size is 25, maximum 200. A full page offers its last EventID as the next
cursor, even if the next page is empty. Records preserve complete keys, stored
actor/time, operation, reviewed changed fields and before/after values; inserts
have NULL previous values and deletes have NULL new values. Snapshots remain
in `/api/history`, and rejected attempts remain in `/api/audit`.

The fixed reader needs a repeatable-read READ WRITE transaction for temporary
tables. All ordinary SELECT readers remain READ ONLY; persistent service DML/DDL
remains denied. Native wrapper behavior, its broader native-manager payload and
installation permissions are documented in the
[protected reader contract](audit-reader-service-design.md#identity-and-api-contracts).

## Record creation and editing

The [operational GUI guide](gui-operations.md) owns the maintenance endpoint
contracts, editable resources, procedure mapping and current role scope. Existing
booking and workflow endpoints below retain their contracts.

## Workflow actions

All three request shapes use `POST /api/workflow/actions` with JSON, a maximum
streamed body of 16 KiB and the same authentication/native authorization. Cookie
writes require exact same-origin Origin; cross-site requests are rejected and no
credentialed CORS is enabled. These examples describe payload shapes, not commands
to run against arbitrary installed records.

### GUI presented actions

Record details return opaque action IDs. Submit only the supported resource,
numeric record ID, ID from the current response, expected stored status and fields:

```json
{
  "resource": "repairs",
  "recordId": 11,
  "actionId": "<64 hexadecimal characters from the current detail response>",
  "expectedStatus": "Open",
  "parameters": {}
}
```

The server reloads the authorized record/catalog, rejects stale state/actions,
validates fields, and supplies trusted target, assignment and actor arguments to
a fixed typed adapter. Action IDs are presentation choices, not permission tokens.
The browser cannot choose arbitrary SQL procedures, actor IDs or target states.
See [metadata/action rules](gui-metadata.md#catalog-contract) for supported forms.

### Appointment creation

Submit `{intent:"create",resource:"appointments",actionId,parameters}` using the
current creation response. Parameters are customerId, vehicleId, technicianId,
appointmentDateTime, serviceRequestDescription and estimatedDuration. The validated
date/time is a future UTC MySQL DATETIME; no appointment ID, creator or status is
accepted from the browser. Success returns completed/entityType/recordId/warnings
and the GUI opens that ID. Native validation and creator association remain intact.

### Existing typed API clients

The legacy shape is `{entityType,recordId,procedureName,parameters}`. Only the
fixed [workflow-contract.ts](../web/src/lib/server/workflow-contract.ts) adapters
are callable; a requested procedure name is not authority:

| Entity | Adapter | Editable parameters |
| --- | --- | --- |
| ServiceAppointment | sp_SetServiceAppointmentStatus | `status` (max 20), optional nonblank `cancellationReason` (max 500) or NULL |
| Repair | sp_SetRepairStatus | `status` (max 20) |
| Repair | sp_CompleteRepair | Claimed `technicianId`, optional NULL/array `parts` of positive INT `{partId,qty}`; maximum 100 entries |
| Repair | sp_OverrideRepairCompletion | Nonblank `reason` (max 500) |
| RepairEstimate | sp_SubmitRepairEstimate | None |
| RepairEstimate | sp_ExpireRepairEstimate | None |
| RepairEstimate | sp_DecideRepairEstimate | `decision` (max 20) |
| RepairEstimate | sp_FinalizeRepairEstimate | None |
| Invoice | sp_FinalizeInvoice | None |

Top-level/parameter extras, actor/role fields, arbitrary identifiers and SQL are
rejected. IDs are positive SQL INTs. The database validates indicator membership,
workflow rules and claimed technician assignment. Duplicate part entries remain
for native validation/aggregation/locking. Estimate lifecycle actions also appear in the maintenance editor and are included
in fresh setup's exact procedure grants.

### Execution and failure handling

Each authorized action uses a fresh bounded `shop_service` connection, autocommit,
completion_type=0 and UTC, then exactly one parameterized public CALL. The app
passes the mapped actor in the actual signature position, supplies no actor session
variables, and does not manage the procedure's transaction or call internal writers.
Native EXECUTE, registration, delegation, live role/profile, protected context,
ownership, workflow and business/financial checks remain independent gates.

Read-pool capacity and fresh write-session concurrency are each bounded by
MYSQL_POOL_SIZE per process. Connection/setup timeout is five seconds; the mutation
CALL timeout is 30 seconds. Successful sessions close, failed sessions are destroyed,
and cleanup failures do not replace a known operation result. No write is replayed.

Typed success contains `status:"completed"`, entityType, recordId, procedureName
and warnings; GUI presented actions retain that typed result. Creation omits the
procedure name. Completed means the expected procedure result returned, not a
fabricated business status. Nonfatal warnings retain success with warnings=true.

| Status | Action meaning |
| --- | --- |
| 400 | Invalid action/fields/indicator/business input. |
| 401 / 403 | Invalid authentication / denied identity, origin, role, delegation, ownership or native entry. |
| 404 | Required record missing. |
| 409 | Stale state, lifecycle, schedule, stock, totals or published concurrency conflict. |
| 413 / 415 | Oversized body / non-JSON content. |
| 500 | Published internal consistency failure with no private details. |
| 503 | Unavailable authentication/database/capacity/setup or unconfirmed mutation outcome. |

Timeout, lost connection, unexpected output or another unclassified failure after
CALL begins yields `WORKFLOW_OUTCOME_UNCONFIRMED`: the procedure may have committed.
Refresh/reconcile the record before deciding whether to submit again. Aborting a
browser request does not prove rollback. No idempotency key or exactly-once promise
exists; neither warnings nor numeric conflicts justify automatic replay. See
[native error semantics](error-handling.md) for the database-level contract.
