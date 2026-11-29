# Procedure-only business operations

The current database exposes 31 business mutation interfaces: 29 typed procedures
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
| `sp_SetRepairStatus` | `RepairID INT`, `Status VARCHAR(20)` | T, M |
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

Manager `sp_SetRepairStatus(..., 'Completed', ...)` retains the previous direct supervisor override, including the assigned technician and verified manager audit identity. It does not invent parts usage or deduct stock; use `sp_CompleteRepair` when the operation includes inventory. Technician completion through the status API remains rejected by the unchanged trigger.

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

[08_demo_accounts.sql](../sql/08_demo_accounts.sql) optionally provisions the
complete current native grants. Existing fixture principals are refused before a
fresh build or reset, even when demo provisioning is omitted. They are never
silently reused or granted new rights. The separate admin performs inspection and
optional provisioning; the developer owns schema objects and receives no grant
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
appointment status changes as described below.
Repair, estimate, and invoice policy remains descriptive; their current
procedure/trigger rules are unchanged.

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
| Repair | In Progress | Completed | `sp_SetRepairStatus` | M; current inventory-free supervisor override |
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

The initial metadata deliberately preserves the current gaps: only Finalized
financial documents have `LocksFinancialContent=1`, and all existing transitions
have `RequiresReason=0`. W2 will also lock Approved/Rejected/Expired estimates and
validate their totals before approval. W4 will replace the reason-free manager
status-completion route with a dedicated reasoned override. Do not treat this
metadata and appointment increment as enforcement of either requirement.

Acceptance checkpoints for subsequent increments:

- **W1:** use a controlled, actor-verified, transaction-aware transition procedure;
  changing an allowed edge or role in metadata changes authorization. Preserve
  specialized completion/decision/finalization checks, initial-state validation,
  terminal-state refusals, and authorized nonterminal no-ops without new success
  audit/history events. No-op requests still require ownership/authorization.
- **W2:** after Approved/Rejected/Expired/Finalized, reject estimate amount changes,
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
parent locks, editable decided estimates, and the reason-free manager override.
The last two tests intentionally assert current behavior and must be replaced
when W2/W4 enforcement lands. `test_workflow_metadata.py` checks the independently
specified metadata matrix, constraint failures, restricted access, and that
repair, estimate, and invoice metadata edits still do not change runtime behavior.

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
`sp_ResolveActor`. It accepts only ServiceAppointment under the protected
`sp_SetServiceAppointmentStatus` operation. It takes no caller-selected role,
actor, or procedure and performs no business UPDATE, context mutation, transaction
start, commit, or rollback. Repair, estimate, and invoice callers are refused.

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
workflow metadata still has no mirrored history. The W2 estimate editability,
W3 lock-order work, and W4 reason-free supervisor route remain unchanged.

`test_appointment_workflow.py` exercises every seeded edge for advisor/manager,
forbidden and terminal requests, exact state/edge/operation/role enforcement,
reason policy, authorized no-ops, actor/native/delegation gates, accidental grants,
existing business guards, late failure rollback, parent row-lock timeouts, and a
caller-owned transaction probe on helper success and failure.

Step 3 local verification on 2026-11-29 passed all 15 appointment tests, all six
metadata tests, the complete 225-test Python suite, and all 52 fresh-build SQL
assertions. The suite used only private disposable MySQL servers. This records
local verification, not a hosted CI run.

Fresh builds verify all 280 object definitions, developer definers, and 55 initial
application entitlements. Read-only validation compares current definitions and
preserves administrator-managed live policy. SQL and JSON expectations are reviewed
source; they are never regenerated from an untrusted deployed database during
validation. Native grant inventories and all API/role combinations are exercised
by [procedure tests](../tests/test_procedure_operations.py).

```bash
python3 -B -m unittest discover -s tests -p test_procedure_operations.py -v
```

Triggers still contain business/lifecycle validation. Thinner triggers, a generic
workflow migration for repairs/estimates/invoices, GUI/action discovery, caller-transaction detection, durable
rejection-audit redesign, new deletion/reversal rights, and administrative business
APIs are separate work. Approved estimates remain editable until Finalized;
finalized invoices cannot currently be voided. No extra direct grants should be
used to bypass these boundaries.
