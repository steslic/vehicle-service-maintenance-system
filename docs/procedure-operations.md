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

Fresh builds verify all 276 object definitions, developer definers, and 55 initial
application entitlements. Read-only validation compares current definitions and
preserves administrator-managed live policy. SQL and JSON expectations are reviewed
source; they are never regenerated from an untrusted deployed database during
validation. Native grant inventories and all API/role combinations are exercised
by [procedure tests](../tests/test_procedure_operations.py).

```bash
python3 -B -m unittest discover -s tests -p test_procedure_operations.py -v
```

Triggers still contain business/lifecycle validation. Thinner triggers, a generic
workflow engine, GUI/action discovery, caller-transaction detection, durable
rejection-audit redesign, new deletion/reversal rights, and administrative business
APIs are separate work. Approved estimates remain editable until Finalized;
finalized invoices cannot currently be voided. No extra direct grants should be
used to bypass these boundaries.
