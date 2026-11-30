# Procedure-only business operations

The current database exposes 32 business mutation interfaces: 30 typed procedures
plus appointment booking and atomic repair completion. Their definitions are in
[04_procedures.sql](../sql/04_procedures.sql); existing constraints and
[triggers](../sql/05_triggers_roles.sql) continue to enforce lifecycle, identity,
financial, stock, provenance, and history rules. There is no caller-selected
SQL table/column dispatcher.

## Application entitlements

A = Service Advisor, T = Technician, M = Manager. Application roles have permitted
SELECT/report access and authorized EXECUTE only. Business tables and the two
technician views have no application INSERT/UPDATE/DELETE grants.

| Work | Roles | Interface and boundary |
| --- | --- | --- |
| Customer and vehicle creation/editing | A, M | Typed create/update; required values, owner FK, VIN uniqueness |
| Technician and part creation/editing | M | Typed create/update; activation, profile, nonnegative prices/stock |
| Inventory adjustments | M | `sp_AdjustPartInventory`; required recorded reason |
| Booking, rescheduling, check-in, appointment lifecycle | A, M | Booking plus typed update/status APIs; overlap, ownership, open-repair, and terminal-state guards |
| Repair creation | A, M | `sp_CreateRepair`; starts Open and locks parent appointment |
| Repair detail editing | M | `sp_UpdateRepair`; provenance and closed-state protection |
| Repair status | T, M | Assigned technician only, including no-ops; technician completion uses the completion API |
| Manager completion override | M | `sp_OverrideRepairCompletion`; required recorded reason, In Progress repair/appointment, no inventory changes |
| Atomic completion and parts consumption | T, M | `sp_CompleteRepair`; assignment, quantities, captured prices/costs, stock, audit, and history commit together |
| Estimates and their line items | A, M | Draft editing, submit/expire/finalize, typed line CRUD; manager-only approval/rejection |
| Invoices and their line items | A, M | Completed-appointment requirement, typed line CRUD, verified finalizer and total checks |
| Security/reference policy | Setup administration | No application mutation API or direct write grants |
| Audit/history/events/contexts | Protected internal code | No application writes or internal-writer EXECUTE |

There are no general customer/vehicle/appointment/repair/part/technician deletion,
parts-reversal, invoice-voiding, or account-management business APIs. Inventory
writes are manager-only; an advisor's catalog/report reads do not confer them.

## Procedure interfaces

Every new interface has a final `p_ActorUserID INT` parameter. Pass NULL for a registered human login; it is an optional assertion, never an identity source. A registered service must provide the person and have a matching `PrincipalDelegation` for that exact procedure, as well as native EXECUTE. `sp_ResolveActor` also checks that person's current `RoleProcedurePermission`. Native EXECUTE alone cannot bypass that metadata check.

Updates replace the listed editable fields; NULL is a real SQL NULL, not an implicit keep-existing marker. Keys and provenance fields are not editable. New APIs return their affected record ID (invoice-line creation also returns its parent ID; estimate-line creation returns its composite key). Existing booking/completion signatures and result columns are retained.

| Procedure | Parameters before final ActorUserID | Roles |
| --- | --- | --- |
| `sp_CreateCustomer` | `Name VARCHAR(100)`, `Phone VARCHAR(25)`, `Email VARCHAR(100)` | A, M |
| `sp_UpdateCustomer` | `CustomerID INT`, `Name VARCHAR(100)`, `Phone VARCHAR(25)`, `Email VARCHAR(100)` | A, M |
| `sp_CreateVehicle` | `CustomerID INT`, `VIN VARCHAR(17)`, `Make VARCHAR(50)`, `Model VARCHAR(50)`, `Year SMALLINT` | A, M |
| `sp_UpdateVehicle` | `VehicleID INT`, `CustomerID INT`, `VIN VARCHAR(17)`, `Make VARCHAR(50)`, `Model VARCHAR(50)`, `Year SMALLINT` | A, M |
| `sp_CreateTechnician` | `Name VARCHAR(100)`, `Phone VARCHAR(25)`, `Email VARCHAR(100)`, `ActiveStatus TINYINT` | M |
| `sp_UpdateTechnician` | `TechnicianID INT`, `Name VARCHAR(100)`, `Phone VARCHAR(25)`, `Email VARCHAR(100)`, `ActiveStatus TINYINT` | M |
| `sp_CreatePart` | `PartNumber VARCHAR(50)`, `PartName VARCHAR(100)`, `UnitCost DECIMAL(10,2)`, `UnitSellingPrice DECIMAL(10,2)`, `MinimumInventoryLevel INT`, `ActiveStatus TINYINT`, `QuantityOnHand INT` | M |
| `sp_UpdatePart` | `PartID INT`, `PartNumber VARCHAR(50)`, `PartName VARCHAR(100)`, `UnitCost DECIMAL(10,2)`, `UnitSellingPrice DECIMAL(10,2)`, `MinimumInventoryLevel INT`, `ActiveStatus TINYINT` | M |
| `sp_AdjustPartInventory` | `PartID INT`, `QuantityOnHand INT`, `Reason VARCHAR(500)` | M |
| `sp_UpdateServiceAppointment` | `AppointmentID INT`, `TechnicianID INT`, `AppointmentDateTime DATETIME`, `ServiceRequestDescription VARCHAR(500)`, `EstimatedDuration INT` | A, M |
| `sp_SetServiceAppointmentStatus` | `AppointmentID INT`, `Status VARCHAR(20)`, `CancellationReason VARCHAR(500)` | A, M |
| `sp_CreateRepair` | `AppointmentID INT`, `RepairDateTime DATETIME`, `RepairType VARCHAR(100)`, `RepairDescription VARCHAR(500)`, `LaborHours DECIMAL(5,2)` | A, M |
| `sp_UpdateRepair` | `RepairID INT`, `RepairDateTime DATETIME`, `RepairType VARCHAR(100)`, `RepairDescription VARCHAR(500)`, `LaborHours DECIMAL(5,2)` | M |
| `sp_SetRepairStatus` | `RepairID INT`, `Status VARCHAR(20)`; completion excluded | T, M |
| `sp_OverrideRepairCompletion` | `RepairID INT`, `Reason VARCHAR(500)` | M |
| `sp_CreateRepairEstimate` | `AppointmentID INT`, `EstimateDate DATE`, `TotalAmount DECIMAL(10,2)` | A, M |
| `sp_UpdateRepairEstimate` | `EstimateID INT`, `EstimateDate DATE`, `TotalAmount DECIMAL(10,2)` | A, M |
| `sp_FinalizeRepairEstimate` | `EstimateID INT` | A, M |
| `sp_CreateInvoice` | `AppointmentID INT`, `InvoiceDate DATE`, `TotalAmount DECIMAL(10,2)` | A, M |
| `sp_UpdateInvoice` | `InvoiceID INT`, `InvoiceDate DATE`, `TotalAmount DECIMAL(10,2)` | A, M |
| `sp_FinalizeInvoice` | `InvoiceID INT` | A, M |
| `sp_SubmitRepairEstimate` | `EstimateID INT` | A, M |
| `sp_ExpireRepairEstimate` | `EstimateID INT` | A, M |
| `sp_DecideRepairEstimate` | `EstimateID INT`, `Decision VARCHAR(20)` | M |
| `sp_CreateEstimateLineItem` | `EstimateID INT`, `LineNumber INT`, `Description VARCHAR(500)`, `Quantity INT`, `UnitPrice DECIMAL(10,2)` | A, M |
| `sp_UpdateEstimateLineItem` | `EstimateID INT`, `LineNumber INT`, `Description VARCHAR(500)`, `Quantity INT`, `UnitPrice DECIMAL(10,2)` | A, M |
| `sp_DeleteEstimateLineItem` | `EstimateID INT`, `LineNumber INT` | A, M |
| `sp_CreateInvoiceLineItem` | `InvoiceID INT`, `Description VARCHAR(500)`, `Quantity INT`, `UnitPrice DECIMAL(10,2)` | A, M |
| `sp_UpdateInvoiceLineItem` | `InvoiceLineItemID INT`, `Description VARCHAR(500)`, `Quantity INT`, `UnitPrice DECIMAL(10,2)` | A, M |
| `sp_DeleteInvoiceLineItem` | `InvoiceLineItemID INT` | A, M |

`sp_DecideRepairEstimate` accepts only Approved or Rejected. `sp_FinalizeRepairEstimate` requires a previously approved estimate whose stored total matches its lines. `sp_FinalizeInvoice` likewise verifies its stored total; update that total through its typed API before finalizing. Parent locks serialize line mutation against finalization. Repair creation locks its appointment before the source trigger reads its status.

Manager `sp_OverrideRepairCompletion(RepairID, Reason, ActorUserID)` is the dedicated
inventory-free override. It requires a nonblank recorded reason and current In
Progress repair/appointment, records the assigned technician and verified manager,
and does not create parts usage or deduct stock. Generic `sp_SetRepairStatus`
completion is rejected for every role. Use `sp_CompleteRepair` for normal completion
and parts consumption. See [W4](#w4-manager-repair-override).

## Booking and completion

These existing signatures differ from the typed interfaces' final actor parameter:

```sql
-- Registered advisor; NULL derives Amy from her real login.
CALL sp_CreateServiceAppointment(1, 5, 1, NULL,
    TIMESTAMP(CURDATE()+INTERVAL 200 DAY, '08:00:00'), 'Service request', 60);
-- Registered assigned technician; NULL derives Ben.
CALL sp_CompleteRepair( /* selected RepairID */ 9, 1, NULL,
    '[{"partId":1,"qty":1}]');
```

Select a valid appointment/repair and perform the required parent/status steps;
IDs above illustrate parameters, not a ready-to-repeat workflow. The executable
[live demo](../README.md#live-demonstration) creates its own records and checks
success, denial, stock rollback, identity, and auditing.

## Native privileges and setup

[08_application_security.sql](../sql/08_application_security.sql) provisions the
complete current native roles/grants, required for application-ready deployments.
Use `--with-application-security` during a fresh build or `--provision-security`
after a schema-only build. [08_demo_accounts.sql](../sql/08_demo_accounts.sql)
contains only optional fictional login creation and role/default-role assignments;
`--with-demo-accounts` installs security first, then those logins.
Existing fixture principals are refused before a
fresh build or reset, even when demo provisioning is omitted. They are never
silently reused or granted new rights. The separate admin performs inspection and
explicit provisioning; the developer owns schema objects and receives no grant
option. See [accounts](build-accounts.md) and [fresh installation](../README.md#fresh-installation).

Roles cannot call protected identity, context, temporal, or rejection writers.
A native EXECUTE grant is the outer gate; registered-session identity and current
application procedure entitlements remain inner gates. Filtered technician views
are readable, with no writable-view escape. Service setup uses explicit native
EXECUTEs plus person/operation [delegation](reference-and-identity.md#service-setup-example).

## Transactions, errors, and auditing

Call transaction-owning procedures on clean connections with autocommit enabled,
`completion_type=0`, and no pending caller transaction. Do not wrap them in an
application-owned transaction. There is no caller-transaction detector;
START TRANSACTION can commit caller work if this contract is violated.

Typed mutations resolve identity, begin their business transaction, install
protected operation context, execute the mutation, remove context, and commit.
On failure they preserve original stacked diagnostics, roll back, attempt a
structured rejection through the private `sp_TryRecordRejectedDiagnostic`, and
RESIGNAL the original error. Secondary logging failures do not replace it. The
existing booking/completion handlers retain their diagnostic behavior. Rejection
logging is best effort, with no autonomous durability guarantee. See
[errors and outcome handling](error-handling.md) and [temporal history](temporal-audit.md).

## Validation and remaining limits

### Incremental workflow baseline (W1–W4, steps 1–2)

`WorkflowState`, `WorkflowTransition`, and `WorkflowTransitionRole` describe the
current lifecycle below. They are setup-administered reference metadata, with no
application write grants or mutation API. Step 3 now reads this policy for
appointment status changes; Steps 4A–4C add repair, estimate, and invoice status
operations as described below. All four workflows now use the shared validator.

`WorkflowState` reuses the entity's `IndicatorValue` status catalog and records
initial, terminal, and financial-lock flags. Terminal means no outgoing workflow
edge; it does not by itself mean every field is immutable. `WorkflowTransition`
identifies both the edge and its procedure operation, with a required-reason flag.
`WorkflowTransitionRole` references the existing role policy; its initial rows
agree with `RoleProcedurePermission`. Revoking a procedure entitlement remains
independent of these workflow rows. Procedure authorization and transition
authorization remain distinct gates. Metadata stores no executable SQL.

| Entity | From | To | Procedure operation | Roles / additional current checks |
| --- | --- | --- | --- | --- |
| ServiceAppointment | Scheduled | Checked In, Cancelled, No Show | `sp_SetServiceAppointmentStatus` | A, M; closure requires no unfinished repairs |
| ServiceAppointment | Checked In | In Progress | `sp_SetServiceAppointmentStatus` | A, M |
| ServiceAppointment | In Progress | Completed | `sp_SetServiceAppointmentStatus` | A, M; no unfinished repairs |
| Repair | Open | In Progress, Cancelled | `sp_SetRepairStatus` | T, M; technician must own assignment |
| Repair | In Progress | Cancelled | `sp_SetRepairStatus` | T, M; technician must own assignment |
| Repair | In Progress | Completed | `sp_OverrideRepairCompletion` | M; required recorded reason, in-progress appointment, inventory-free |
| Repair | In Progress | Completed | `sp_CompleteRepair` | T, M; in-progress appointment, assigned technician, validated parts and stock |
| RepairEstimate | Draft | Pending Approval | `sp_SubmitRepairEstimate` | A, M |
| RepairEstimate | Pending Approval | Approved, Rejected | `sp_DecideRepairEstimate` | M; records verified decision actor/time |
| RepairEstimate | Pending Approval | Expired | `sp_ExpireRepairEstimate` | A, M |
| RepairEstimate | Approved | Finalized | `sp_FinalizeRepairEstimate` | A, M; stored total equals lines |
| Invoice | Draft | Finalized | `sp_FinalizeInvoice` | A, M; completed appointment, verified finalizer, total equals lines |

Initial states are Scheduled, Open, Draft, and Draft respectively. Terminal states
are appointment Completed/Cancelled/No Show; repair Completed/Cancelled; estimate
Rejected/Expired/Finalized; and invoice Finalized. Approved estimates are not
terminal because finalization remains permitted.

The steps 1–2 baseline initially locked only Finalized financial documents.
[Approved Estimate Protection below](#approved-estimate-protection) now also locks Approved/Rejected/Expired
estimates and validates their totals before approval. The dedicated manager override
has `RequiresReason=1`; the other transitions retain `RequiresReason=0`.
[W4 below](#w4-manager-repair-override) enforces and records the override reason.

Acceptance checkpoints (W1, Approved Estimate Protection, and W3 scheduling/repair/financial concurrency, and W4 implemented):

- **W1:** use a controlled, actor-verified, transaction-aware transition procedure;
  changing an allowed edge or role in metadata changes authorization. Preserve
  specialized completion/decision/finalization checks, initial-state validation,
  terminal-state refusals, and authorized nonterminal no-ops without new success
  audit/history events. No-op requests still require ownership/authorization.
- **Approved Estimate Protection:** after Approved/Rejected/Expired/Finalized, reject estimate amount changes,
  all line mutations, and deletion; preserve decision attribution. Reject an
  inconsistent total before approval seals it, including simultaneous financial
  changes during the decision. Approved → Finalized must still succeed without
  changing approved financial content; rejected/expired estimates cannot finalize.
- **W3:** establish consistent lock order for booking/rescheduling, appointment
  closure, repair creation/completion/reassignment, and financial parents/lines.
  Competing operations must preserve schedule, stock, lifecycle, and total
  invariants; use current locking reads after acquiring their shared locks.
  Failures roll back business/success-history writes, clean protected contexts,
  and preserve native timeout/deadlock diagnostics.
- **W4:** require a verified manager and a nonblank recorded reason; validate repair
  state, parent appointment, and technician attribution. Correlate the manager and
  reason across audit, temporal event, and history. Close the old reason-free
  route; an inventory-free override must not invent parts usage or deduct stock.

Existing characterization tests in `test_procedure_operations.py` cover invalid
edges, authorized no-ops, concurrent booking and repair creation/closure, financial
parent locks, decided-estimate protection, and the dedicated manager override.
Approved Estimate Protection replaced the editable-estimate characterization with
immutability assertions; W4 replaced reason-free completion with reason/audit and
inventory-preservation assertions. `test_workflow_metadata.py` checks the independently
specified metadata matrix, constraint failures, restricted access, and that
all four workflows operate through their seeded policy.

Baseline evidence: all 49 tests in `test_procedure_operations.py` passed against
an isolated, unmodified snapshot of commit `15ecddd` on 2026-11-29, using Python
3.14.2 and MySQL Community Server 26.7.0. Each test used a private temporary
database/server; no installed project database was used.

### Step 3: controlled appointment transition validation

`sp_SetServiceAppointmentStatus` retains its signature, native grants, result ID,
verified-actor resolution, transaction ownership, protected context, and failure
handler. It locks the appointment as before, reads the locked current status, and
calls the private helper before performing the existing UPDATE:

```sql
sp_ValidateWorkflowTransition(EntityType VARCHAR(30), FromStatus VARCHAR(20),
                              ToStatus VARCHAR(20), Reason VARCHAR(500))
```

The helper is `SQL SECURITY DEFINER`, `READS SQL DATA`, and has no application
EXECUTE grant, procedure-catalog entry, or role entitlement. It derives the
operation and person from the current connection/session's `OperationContext`,
then verifies the person and their entitlement to the public operation with
`sp_ResolveActor`. Step 3 initially accepted only ServiceAppointment under the
protected `sp_SetServiceAppointmentStatus` operation; Steps 4A–4C add the repair,
estimate, and invoice operations listed below. It takes no caller-selected role,
actor, or procedure and performs no business UPDATE, context mutation, transaction
start, commit, or rollback. Mismatched or unsupported entity/operation pairs are refused.

It validates both states against `WorkflowState`, rejects terminal sources,
requires the exact operation's `WorkflowTransition`, and checks the verified
person's role in `WorkflowTransitionRole`. Removing an edge returns
`VSM_INVALID_TRANSITION`; removing its role returns `VSM_OPERATION_DENIED`.
Missing source/target metadata fails closed. NULL/unknown indicator values retain
`VSM_INVALID_INDICATOR`; terminal requests retain `VSM_FINAL_STATE_IMMUTABLE`.
If setup policy sets `RequiresReason=1`, the existing public cancellation-reason
argument supplies it; NULL/blank reasons return `VSM_REQUIRED_FIELD`. The seeded
reason requirements remain unchanged. This does not implement a manager override.

Authorized nonterminal no-ops do not require a self-edge or transition-role row.
They still require valid state metadata, native/public procedure permission, and
verified identity/delegation. The public UPDATE still runs: an unchanged request
creates no new audit/history event, while an actual reason-only edit preserves
its existing Update audit and temporal behavior. Terminal no-ops remain refused.

The appointment status trigger calls the same helper for actual status changes.
An accidental direct UPDATE grant or helper EXECUTE grant, even with forged
session variables, cannot manufacture protected operation context. Insert-time
Scheduled-state validation, provenance checks, terminal immutability, the existing
appointment transition graph, cancellation-date handling, unfinished-repair
closure checks, and scheduling guards remain in their existing triggers. This
Step 3 policy therefore restricts the existing graph: adding metadata alone cannot
allow a previously forbidden appointment stage change. Removing the remaining
hard-coded graph is deferred with the broader trigger-thinning work.

Both validation calls read within the public transaction; only the public
procedure commits or rolls it back. No new resource-lock protocol or concurrent
policy-edit guarantee is introduced. Callers must continue using a clean
connection with autocommit and no pending caller transaction. Setup-managed
workflow metadata still has no mirrored history. Step 3 left estimate editability
unchanged; Approved Estimate Protection below now seals financial content. W3 lock-order work and the W4
reason-free supervisor route were deferred at Step 3 and are addressed below.

`test_appointment_workflow.py` exercises every seeded edge for advisor/manager,
forbidden and terminal requests, exact state/edge/operation/role enforcement,
reason policy, authorized no-ops, actor/native/delegation gates, accidental grants,
existing business guards, late failure rollback, parent row-lock timeouts, and a
caller-owned transaction probe on helper success and failure.

Step 3 local verification on 2026-11-29 passed all 15 appointment tests, all six
metadata tests, the complete 225-test Python suite, and all 52 fresh-build SQL
assertions. The suite used only private disposable MySQL servers. This records
local verification, not a hosted CI run.

### Step 4A: metadata-driven repair transitions

`sp_SetRepairStatus` and `sp_CompleteRepair` keep their existing public signatures,
native grants, verified person/service identity, context lifetime, row-lock order,
transaction ownership, result IDs, and failure handlers. The internal validator
accepted the three protected entity/operation pairs below in Step 4A; Step 4B
adds four estimate operations, and Step 4C adds invoice finalization:

| Entity | Protected operation | Boundary |
| --- | --- | --- |
| ServiceAppointment | `sp_SetServiceAppointmentStatus` | Step 3 behavior remains unchanged |
| Repair | `sp_SetRepairStatus` | Assigned technician or authorized manager; generic completion is excluded for all roles |
| Repair | `sp_CompleteRepair` | In Progress → Completed only; existing parent, technician, parts, and stock checks remain mandatory |

The status setter reads the current status under its existing repair-row lock,
checks technician ownership even for no-ops, then validates the state/edge/role
metadata before UPDATE. Normal completion retains its existing state, parent,
assignment, and recording-role checks, then validates its own completion edge
before any parts usage or inventory writes. It cannot fall back to the manager's
status-setter edge. The final repair UPDATE revalidates the same policy through
the repair status trigger, within the same transaction.

The repair trigger's hard-coded transition list is replaced by the shared metadata
validator. With the seeded policy, the same transitions are permitted/refused.
Setup administration can explicitly add noncompletion edges and transition roles;
those changes now control repair transitions without editing procedure bodies.
Critical domain protections remain independent of editable policy:

- Inserted repairs start Open and cannot be added to a closed appointment.
- Repair identity, appointment binding, terminal immutability, and technician
  ownership remain protected by existing triggers. Completed/Cancelled repairs
  cannot be reopened even if an administrator clears the terminal flag.
- Completion provenance still requires the normal completion context or the
  existing manager route, verifies assigned-technician attribution, and supplies
  the real database completion clock. The status trigger separately requires an
  In Progress source for completion, even if policy adds Open → Completed.
- A technician's status-setter completion request retains
  `VSM_COMPLETION_ENTRY_REQUIRED`, including from Open/Cancelled or after an
  overbroad transition-role grant. This check precedes metadata edge lookup.
- `sp_CompleteRepair` alone performs normal parts validation, duplicate aggregation,
  inventory availability checks, captured price/cost usage, and stock deductions.
  Its existing non-In-Progress/repeated-completion error remains
  `VSM_RELATED_STATE_CONFLICT`; the generic setter retains its existing terminal,
  invalid-transition, indicator, and ownership identifiers.

Authorized Open/In Progress no-ops still require verified identity, the public
procedure entitlement, valid state metadata, and technician ownership; they need
no self-edge or transition-role permission and create no new success audit or
history event. Normal completion is never a no-op. Repair interfaces have no
reason parameter: the seeded `RequiresReason=0` is unchanged; setting it to 1
fails closed with `VSM_REQUIRED_FIELD`. No reasoned override API is introduced.

The manager's existing inventory-free status-completion route remains a distinct,
manager-only metadata operation with its existing audit/history attribution and
no fabricated parts usage. At Step 4A it required no reason; W4 below replaces that route with a dedicated reasoned procedure.
Step 4A did not include estimate/invoice migration, Approved Estimate Protection, W3
lock-order changes, or broader trigger refactoring. Step 4B below adds estimates.
Policy edits still have no mirrored history, and public transaction owners still require clean caller connections.

`test_repair_workflow.py` adds focused policy revocation, operation separation,
state/terminal/no-op, completion-entry, direct-DML, trigger revalidation, and
concurrent status/completion checks. Existing procedure, acceptance, identity, and
temporal tests are reused for baseline valid/invalid edges, role/assignment gates,
normal completion, captured parts values, inventory shortages, delegated actors,
and late rollback. The existing caller-transaction probe now covers both repair
operations as well as appointment validation.

Step 4A local verification on 2026-11-29 passed all 11 repair policy tests, all 15
appointment tests, and the complete 236-test Python suite. The focused runs also
reused existing repair/inventory/identity/rollback coverage and six metadata tests.
All 52 installation SQL assertions passed. Verification used private disposable
MySQL servers; no hosted CI run or persistent database deployment is implied.

### Step 4B: metadata-driven estimate transitions

The existing submit, approve/reject, expire, and finalize interfaces keep their
parameters, native grants, result IDs, actor/delegation checks, protected context,
parent-row locks, transaction ownership, rejection diagnostics, and audit/history
writers. Each reads the current estimate status under its existing row lock and
calls `sp_ValidateWorkflowTransition` before UPDATE. The estimate status trigger
revalidates actual status changes in the same transaction. The helper owns no
transaction and performs no business update.

| Protected operation | Target scope | Initial roles |
| --- | --- | --- |
| `sp_SubmitRepairEstimate` | Pending Approval | Advisor, Manager |
| `sp_DecideRepairEstimate` | Approved or Rejected | Manager |
| `sp_ExpireRepairEstimate` | Expired | Advisor, Manager |
| `sp_FinalizeRepairEstimate` | Finalized | Advisor, Manager |

The helper checks both workflow states and the exact source/target/procedure edge,
then the verified person's transition role. A row for a different operation does
not authorize the call. Target scopes remain fixed per typed procedure, so a
submit/expire operation cannot become an approval or finalization dispatcher.
Invalid decision arguments still return `VSM_REQUIRED_FIELD`, including requests
against a finalized estimate. Missing state/edge metadata fails closed with
`VSM_INVALID_TRANSITION`; missing transition roles return `VSM_OPERATION_DENIED`.
The helper remains private, with no application EXECUTE grant or catalog entry.

The repeated hard-coded estimate edge list is replaced by metadata validation.
Existing trigger guards remain for Draft creation, immutable identifiers,
appointment/creator binding, approval provenance, manager-only approval/rejection,
Finalized immutability, and line-total equality at finalization. Decision resolution
still requires Pending Approval; Approved can proceed only to Finalized; Rejected
and Expired cannot be reopened; finalization still requires prior approval. These
rules cannot be relaxed by adding metadata edges or overbroad role/native grants.
The verified manager and real UTC approval clock continue to be recorded by the
existing provenance trigger.

Estimate terminal states have their existing no-op semantics: repeated submission
in Pending Approval, repeated matching approval/rejection, and repeated expiration
succeed without changing approval fields or adding success audit/history events.
These calls require valid state metadata and public procedure authorization but
need no self-edge. Rejected/Expired workflow terminal flags deny outgoing changes
with `VSM_INVALID_TRANSITION`; matching no-ops remain permitted. Finalized calls,
including no-ops, retain `VSM_FINAL_STATE_IMMUTABLE`.

At Step 4B, financial content remained editable until finalization. Approved Estimate Protection below now
seals Approved/Rejected/Expired estimates and validates totals before approval.
Invoice transitions were unmigrated in Step 4B; Step 4C below adds finalization.
No W3 lock-order protocol, W4 repair override change, or broader trigger refactor
is included. Estimate APIs still
have no reason parameter; the unchanged seeded `RequiresReason=0` applies, and
setting it to 1 fails closed. Policy administration remains unversioned and the
public procedures continue to require clean caller connections.

`test_estimate_workflow.py` covers all five edge/role revocations, operation scope,
matching no-ops, protected decision boundaries, manager-only decisions after
fault grants, financial-scope preservation, direct-write/helper-call defenses,
policy and late-history rollback, missing state metadata, delegated services,
and concurrent decisions/retries. The shared transaction probe is extended to
all four estimate operations. Existing estimate financial, parent-lock,
provenance, appointment, and repair tests are reused.

Step 4B local verification on 2026-11-29 passed all 12 estimate policy tests, all
26 appointment/repair tests, the corrected approval-clock regression, and the
complete 248-test Python suite. Existing estimate financial, lock, no-op, and
provenance tests were reused. All 52 installation SQL assertions passed. These
are local results from private disposable MySQL servers, not a hosted CI run.

### Step 4C: metadata-driven invoice finalization

`sp_FinalizeInvoice` keeps its signature, native permissions, verified actor and
service-delegation checks, row-lock order, transaction owner, result ID, and error
handler. It reads the current status under its existing invoice-row lock, validates
`Invoice` / Draft → Finalized using the `sp_FinalizeInvoice` operation key, then
performs the existing UPDATE. The internal helper remains private and read-only,
without independent transaction control or a generic business-update API.

The invoice transition trigger also calls the shared validator. State/edge/role
metadata therefore governs finalization and is rechecked before the final row is
written. The operation's target is fixed to Finalized. Missing metadata returns
`VSM_INVALID_TRANSITION`; absent transition roles return `VSM_OPERATION_DENIED`.
The seeded advisor/manager roles and reason flags are unchanged. There is no new
reason parameter; a reason-required policy fails closed with `VSM_REQUIRED_FIELD`.

Existing domain protections remain: invoices start Draft, creation requires a
completed appointment, identifiers and appointment/creator binding are immutable,
only advisors/managers may finalize, and the verified finalizer plus real UTC
clock are captured by the provenance trigger. Finalization still checks stored
total against line totals. Finalized headers and lines remain immutable. Repeated
finalization returns `VSM_FINAL_STATE_IMMUTABLE`, including if an administrator
clears the terminal flag. The transition trigger's source guard prevents reopening
or voiding a finalized invoice through policy edits. Draft header and line no-ops
retain their existing audit/history behavior.

An accidental table UPDATE or internal-helper EXECUTE grant cannot forge protected
operation context. The existing clock regression now rejects raw SQL finalization
and verifies the real clock through the public API. A shared transaction probe
covers helper success, failure, finalized refusal, target scope, and wrong-entity
calls. `test_invoice_workflow.py` adds eight focused policy, permission, total,
provenance, rollback, delegation, and concurrency tests; existing financial and
prior-workflow tests are reused.

Step 4C did not change estimate financial editability, the repair override, or
the resource-lock protocol. Approved Estimate Protection is implemented below; W3, W4, and broader trigger
thinning remain deferred. Policy
administration is still unversioned; public transaction owners require clean
caller connections. The full Python suite was deliberately not run for Step 4C,
per the user's request; focused checks are recorded with the local results.

Step 4C local verification on 2026-11-29 passed 21 focused tests, including all
eight invoice tests, financial/clock regressions, shared transaction ownership,
prior-workflow smoke checks, and schema policy checks. All 52 installation SQL
assertions passed. The complete Python suite was not run. Native grants and the
280-object inventory remain unchanged; three routine/trigger definitions changed.

### Approved Estimate Protection

Approved, Rejected, Expired, and Finalized estimates now have
`LocksFinancialContent=1`. Their amounts, all line-item fields and keys, additions,
deletions, and parent deletion are protected with `VSM_FINAL_STATE_IMMUTABLE`
(54003). Core decision states remain protected even if an administrator clears
a flag; metadata can additionally lock earlier states, and missing state metadata
fails closed for financial mutations. There are no new objects, public interfaces,
role entitlements, or direct application write permissions.

The estimate header trigger checks both the old and resulting states, rejecting
a combined repricing and decision statement. It checks total/line equality before
approval seals the amount and rechecks at finalization, using the existing
`VSM_FINANCIAL_TOTAL_CONFLICT` (54007). Rejection and expiration can seal an
inconsistent draft without authorizing later edits. Existing manager-only decision,
actor/context, provenance, metadata-transition, and terminal guards remain.

The three line-item procedures retain their parent `FOR UPDATE` locks and check
the expanded financial policy. All three line validation triggers also read and
lock the current parent before accepting SQL writes; an older repeatable-read
snapshot cannot hide a committed decision. This extends estimate protection to
accidental SQL write grants using the existing parent coordination point. It does
not establish W3's broader lock order across scheduling, repairs, and documents.
Direct SQL has no supported application write interface and may still encounter
native deadlocks, which require rollback and whole-operation retry.

Approved → Finalized still uses the existing public procedure and metadata edge,
preserving amounts, lines, and approval actor/time. Rejected/Expired cannot
finalize or reopen. Matching decision/submission/expiration no-ops retain existing
audit/history semantics. Same-value header updates remain permitted before
Finalized, as do nonfinancial EstimateDate corrections; decided line writes are
rejected even when values match. Finalized headers retain full immutability.
Public procedures continue owning their transactions and rejection handlers;
failed writes leave no success audit, temporal versions, or protected contexts.

The new `test_estimate_protection.py` covers decided-state SQL defenses, empty
parent deletion, metadata lock flags, simultaneous repricing/decision, legacy
inconsistent data, preserved finalization/no-ops, old SQL snapshots, and approval
races. Existing estimate policy, financial, clock, and parent-lock tests are reused.
The 280-object contract fingerprints and the 52-assertion financial-lock catalog
expectation are updated from a reviewed fresh disposable build. Existing databases
need a separately reviewed deployment; this repository's build remains fresh-only.

Approved Estimate Protection local verification on 2026-11-29 passed 29 focused Python tests (28 in
133.370 seconds, plus the old-snapshot SQL regression in 8.674 seconds) and all
52 installation SQL assertions. This includes all 12 estimate workflow tests,
eight Approved Estimate Protection tests, existing financial/clock/parent-lock regressions,
metadata checks, shared transaction ownership, and an invoice regression. Python
syntax, pinned inputs, unchanged native grants/entitlements, object inventory,
and whitespace checks passed. The complete Python suite was not run, as requested.

### Scheduling concurrency

Booking retains its existing vehicle → technician → appointment locking order.
`sp_UpdateServiceAppointment` now uses that same order, locking both the old and
requested technicians in ascending ID order before the appointment. Resource locks
are held through validation, audit/history, and commit or rollback. There is no
global scheduling mutex; appointments using separate resources can proceed.

The update procedure first probes vehicle/technician identity without locking the
appointment, acquires resource locks, then rereads the appointment with
`FOR UPDATE`. A concurrent reassignment that invalidates that probe returns the
existing `VSM_SCHEDULE_CONFLICT` (54001); refresh state and resubmit the complete
operation. Date, duration, and status are read again under the appointment lock.
No procedure signature, actor/native/delegation permission, or transaction owner
changes. Caller connections still require autocommit with no pending transaction.

Vehicle and technician overlap checks now run in the update procedure with
current locking reads, excluding the appointment itself. They see bookings and
slot releases committed while the caller was waiting, even if the initial probe
established an older repeatable-read snapshot. Existing half-open time intervals
allow back-to-back bookings. Active-technician, duration, terminal, provenance,
workflow, no-op, and temporal/audit rules remain enforced.

The scheduling trigger requires protected `sp_UpdateServiceAppointment` context
for actual date, duration, or technician changes. The insertion trigger requires
protected `sp_CreateServiceAppointment` context. Direct SQL under an accidental
write grant and forged session variables therefore cannot bypass resource locks
or current overlap checks. This intentionally replaces the former fault-test
behavior that allowed raw rescheduling and recorded a NULL procedure context.
Description-only updates and same-value no-ops retain their previous behavior.
Only the overlap checks move out of the scheduling trigger: a trigger cannot take
a locking read of its own mutating appointment table. Other business triggers
remain in place, including the scheduling trigger's active-technician check.

Status operations retain their appointment lock and existing workflow/repair
closure guards. Current scheduling reads coordinate with those writes, including
cancellation and No Show slot release. This increment does not redesign repair,
closure, or financial-document lock ordering, and does not implement W4 or broader
trigger thinning. Native lock timeouts/deadlocks still propagate unchanged;
confirmed rollback is required before retry. Stale-assignment conflicts do not
have a new automatic retry mechanism. Trusted owners can still alter routines or
guards, and deployment to an existing database remains separately reviewed work.

`test_scheduling_concurrency.py` adds 12 focused regressions: booking/reschedule
and reschedule/reschedule competition, opposite technician moves, duration and
adjacent-slot boundaries, current reads
after competing bookings/moves/cancellations, stale-assignment retries, resource
ordering, timeout attribution, fault grants, no-ops, late-history rollback, and
independent resources. Deterministic pause points exist only in disposable test
procedure definitions; production routines contain no test hooks or sleeps.
The existing acceptance test now expects raw rescheduling to be denied.
The schema contract records three changed definitions; the 280-object inventory,
native grants, 55 entitlements, and 52 installation assertions are unchanged.

Local verification on 2026-11-29 passed 30 distinct focused Python tests,
including all 12 scheduling tests and existing appointment/workflow, native entry,
financial-protection, acceptance, and timeout checks. The final 14-test run passed
in 44.445 seconds, with the additional duration-boundary test verified separately.
All 52 installation SQL assertions, Python syntax,
input/definition contracts, unchanged grant checks, and whitespace checks passed.
The complete Python suite was not run, as requested.

### Repair and financial concurrency

Repair completion and status changes probe immutable repair/appointment identity,
then acquire vehicle → assigned technician → appointment → repair locks. They
reread parent assignment and repair status under those locks. A stale assignment
probe fails with the existing `VSM_RELATED_STATE_CONFLICT` (54005); refresh and
resubmit using the current technician. Technician authorization, including no-op
requests, uses the locked appointment assignment. This matches scheduling's
resource-before-appointment order and covers the technician FK written by both
normal completion and the existing manager status-completion route. Repair detail
updates lock the appointment before the repair and acquire no later scheduling
resources. Repair creation retains its appointment lock.

Appointment closure checks unfinished repairs with a current locking read while
holding the appointment. Repair rows receive exclusive locks; workflow-state rows
receive shared locks so unrelated closures do not contend for exclusive policy
locks or acquire those locks in opposing orders.
A repair is unfinished unless its `WorkflowState` row
for `EntityType='Repair'` has `IsTerminal=1`; missing state metadata blocks closure
with the existing `VSM_RELATED_STATE_CONFLICT` error. Ordinary states such as
`Waiting for Parts` can therefore be added through indicator, state, transition,
and role metadata without changing this closure check. Normal completion still
requires returning to `In Progress` and using `sp_CompleteRepair`.
A prior repeatable-read snapshot cannot hide a newly created repair or incorrectly
retain one that has since completed. The repair
creation trigger also locks and reads current parent state. Raw repair insertion
requires protected `sp_CreateRepair` context, so direct SQL cannot skip parent
coordination. The normal completion API, state/role policy, and existing manager
override were distinct in this increment; W4 below replaces generic manager completion with the dedicated reasoned operation.

`sp_CompleteRepair` still validates and combines JSON entries before use. It now
locks individual Part rows explicitly in ascending PartID order, independent of
input order and join plans. All requested parts are checked before usage or stock
writes, retaining missing-part → inactive-part → insufficient-stock error
precedence. Prices and costs are captured from those same current locked rows in
the private temporary table, then used for PartsUsage; snapshot reads cannot
restore old prices. Usage, deductions, completion, audit, and history remain one
transaction. The usage insertion trigger requires protected completion context.
Native deadlock/timeout diagnostics and rollback/rejection handling are retained.

Financial creation locks the appointment before inserting the estimate or invoice;
concurrent duplicate creation retains the native unique-key error. Invoice creation
now enforces the documented completed-appointment prerequisite against the current
locked parent. This was previously assumed by callers/fixtures rather than enforced
by the database. Premature creation returns `VSM_RELATED_STATE_CONFLICT` (54005);
missing parents retain native FK protection. Existing data is not rewritten.

Estimate line APIs already lock their header first. Invoice line update/delete now
use an unlocked lookup only to discover the parent, lock the invoice, enforce its
state, then lock and recheck the line's existence/binding. A line deleted while the
caller waits returns `VSM_RECORD_NOT_FOUND` rather than a successful empty write.
Initial missing-parent and finalized-parent precedence and rejection audit IDs
remain unchanged. Invoice line triggers now lock the current parent for insert,
update, and delete, matching Approved Estimate Protection's existing defenses.
Header-first public calls avoid the former line/header lock inversion; accidental
raw DML can still encounter a native deadlock and is not an application interface.

Estimate approval/finalization and invoice finalization now sum current locked
line rows under the header lock. Metadata and financial immutability guards remain
in place, including Approved → Finalized, matching permitted no-ops, and decision
provenance. No new public APIs, entitlements, grants, objects, or independent
transactions are added; the contract reviews seven changed procedures and eleven
changed triggers, with the same 280-object inventory and 52 SQL assertions.

The 16 new tests in `test_repair_financial_concurrency.py` cover real competing
locks and controlled old snapshots, closure/creation/completion/reassignment,
stock input order and last-unit contention, captured prices, line disappearance,
finalization/edit/delete races, duplicate documents, direct SQL defenses, and
invoice parent completion. Pause points are injected only into private disposable
test routines. Existing repair/invoice workflow, financial protection, native
error, and rollback tests are reused. There is no global scheduling or financial
mutex, no automatic replay or caller-transaction detector, and no guarantee against
all native engine deadlocks. Existing databases require separately reviewed
deployment and data validation; source installation remains fresh-only.

Repair/financial local verification on 2026-11-30 passed 47 focused Python tests:
16 new concurrency cases in 38.584 seconds and 31 existing regressions in
132.041 seconds. This includes all repair/invoice workflow tests, protected
financial edits, scheduling/closure compatibility, parent-error/audit precedence,
late rollback, and exact native deadlock diagnostics. All 52 installation SQL
assertions passed on a private disposable MySQL server. Python syntax, ordered
inputs, current fingerprints, unchanged grant/entitlement inventories, and
whitespace checks passed. The complete 292-test suite was not run, as requested.

### W4: Manager Repair Override

`sp_OverrideRepairCompletion(RepairID INT, Reason VARCHAR(500), ActorUserID INT)`
is the sole manager override interface. The actor is verified from the actual
registered login or exact service/person delegation. Only Manager receives seeded native
EXECUTE and procedure/transition entitlements, with an independent manager check
in both the public procedure and shared validator. Accidental extra grants or
weakened metadata cannot authorize an advisor or technician.

The procedure rejects NULL, empty, and whitespace-only reasons, trims surrounding
spaces, and stores the validated reason in protected `OperationContext.Reason`.
The override edge requires a reason in metadata; mandatory reason checks also
remain unconditional if an administrator clears that flag. The validator requires
its reason argument to match the protected value byte for byte. Caller session
variables cannot supply override authority or alter the reason used by triggers.

Locks follow vehicle → assigned technician → appointment → repair. The appointment
assignment and repair status are reread under lock; stale assignment returns the
existing related-state conflict and requires a fresh request. Both repair and
appointment must currently be In Progress. Open repairs and premature/closed
appointments fail with `VSM_RELATED_STATE_CONFLICT`; terminal repair requests fail
with `VSM_FINAL_STATE_IMMUTABLE`. Missing records retain `VSM_RECORD_NOT_FOUND`.
The provenance trigger records the assigned technician and real UTC completion
clock, keeping the responsible manager separately in audit/history identity.

`sp_SetRepairStatus` retains its signature and noncompletion operations, but all
roles now receive `VSM_COMPLETION_ENTRY_REQUIRED` for actual generic completion,
even if metadata adds that edge back. Completion triggers require protected
`sp_CompleteRepair` or `sp_OverrideRepairCompletion` context and revalidate the
metadata transition. Normal completion retains its inventory validation and
assigned-technician/manager authorization; it cannot fall back to override policy.
The shared validator remains read-only and never owns a transaction.

An override is explicitly inventory-free: Part, PartsUsage, and their histories
remain unchanged. Existing usage is not rewritten or reversed. Use normal
`sp_CompleteRepair` when recording consumed parts; normal completion may also
legitimately have no parts. Success AuditLog still uses Action=`Complete` and adds
Reason plus CompletionMode=`Manager Override` to NewValue. The same reason,
verified manager, session, and ContextID correlate the TemporalEvent, new
RepairHistory version, and closing history record. Normal repair changes retain
NULL reasons and no override marker, including subsequent calls on the same
connection. Failed operations roll back state, success audit/history, and context;
existing best-effort rejection logging preserves native diagnostics.

The new procedure adds one application object and one manager entitlement:
281 objects (43 procedures), 56 procedure entitlements, and 32 cataloged business
mutation APIs. There are still 41 tables, 187 triggers, 18 workflow states,
16 operation-specific transitions, 29 transition-role rows, and 52 installation
assertions. OperationContext gains one nullable transient Reason column; existing
public interfaces continue inserting explicit named columns. Durable reasons reuse
existing audit JSON, event, and history fields rather than adding a repair column.
The old generic completion edge is replaced by the dedicated reason-required edge.

`test_manager_override.py` covers mandatory reasons, identity/native/policy gates,
current source/parent states, generic/direct-SQL bypasses, protected reason matching,
helper transaction ownership, metadata revocation, inventory preservation,
concurrent override/normal completion/cancellation, stale assignment, native
timeouts, late rollback, same-session cleanup, and service delegation. Existing
supervisor, clock, metadata, role, and transaction tests are updated. W4 changes
no scheduling or financial workflow rules and does not perform broader trigger
thinning. Calls still require clean autocommit connections. Existing databases
need a separately reviewed deployment; historical reason-free completions are not
rewritten or assigned invented reasons.

W4 local verification on 2026-11-30 passed 55 distinct focused Python tests.
The first 15 override cases passed in 65.744 seconds; the additional protected
validator case, strengthened same-session check, two corrected legacy expectations,
and eight compatibility checks passed in a 12-test run (39.631 seconds). The
other 29 tests in the earlier 31-test regression run passed. All 52 installation
SQL assertions, syntax/input/fingerprint checks, native-grant/entitlement
inventories, and whitespace checks passed. The full 308-test suite was not run,
as requested. These are local disposable-server results, not hosted CI evidence.

PR readiness verification on 2026-11-30 passed the complete 308-test Python
suite with no failures, errors, or skips, plus all 52 fresh-install SQL assertions.
The review aligned CI with 281 objects, the demo with 47 routines, and a legacy
raw-status-DML expectation with the protected-operation authorization boundary.
W1–W4 were reviewed against main; no application DML grants were added. These
results are local validation, separate from hosted CI.

Fresh builds verify all 281 object definitions, developer definers, and 56 initial
application entitlements. Read-only validation compares current definitions and
preserves administrator-managed live policy. SQL and JSON expectations are reviewed
source; they are never regenerated from an untrusted deployed database during
validation. Native grant inventories and all API/role combinations are exercised
by [procedure tests](../tests/test_procedure_operations.py).

```bash
python3 -B -m unittest discover -s tests -p test_procedure_operations.py -v
```

Triggers still contain business/lifecycle validation. Thinner triggers, GUI/action discovery, caller-transaction detection, durable
rejection-audit redesign, new deletion/reversal rights, and administrative business
APIs are separate work. Decided estimate financial content is protected as
specified in Approved Estimate Protection above; finalized invoices cannot currently be voided. No extra direct grants should be
used to bypass these boundaries.
