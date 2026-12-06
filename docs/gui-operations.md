# Operational creation and editing

Open **Business records** for customers, vehicles, technicians, parts,
appointments, repairs, estimates, invoices and financial lines. Existing
operational lists also link to Create, and record details link to Edit.
Appointment booking retains its existing customer/vehicle-dependent form.

Select a record or Create, choose an available action, edit the metadata-authored
fields, and confirm. Edit forms start with current values. Clearing an optional
contact or labor-hours field writes SQL NULL. Keys, creator/finalizer identity,
completion attribution, captured parts prices and calculated line totals are not
editable. Inventory changes require the separate reason-bearing action.

Foreign keys use authorized, searched, paginated record selections. Repair types
and active flags use the protected indicator catalogs. Dates remain UTC/MySQL
calendar values; DECIMAL inputs retain exact strings with at most two fractional
digits. Native procedures validate assignment, ownership, scheduling, state,
stock and financial constraints independently of form metadata.

The browser refreshes the record and viewport grid after success, retaining the
current search, sorting, filters and bookmarked paging parameters. Existing grids
retain their three-batch cache and viewport loading. After an uncertain write,
refresh and reconcile before deciding to submit again; no mutation is replayed.

## Role permissions

The current [TDD Section 10](tdd.md#10-database-objects-and-sql-design)
and its typed procedure table define the three application roles. The table below
uses **V** = view, **I** = insert, **U** = update, **D** = delete. All I/U/D work
means EXECUTE of the corresponding protected procedure, never direct table/view
DML. No customer login is supported. Setup administrator/developer accounts and
the shared service are infrastructure identities, not GUI employee roles.

| Resource | Manager | Service Advisor | Technician |
| --- | --- | --- | --- |
| Customers | V/I/U | V/I/U | — |
| Vehicles | V/I/U | V/I/U | V |
| Technician profiles | V/I/U | V | — |
| Appointments | V/I/U, lifecycle | V/I/U, lifecycle | V assigned only |
| Repairs | V/I/U, lifecycle/completion/override | V/I | V/U assigned; status/completion only |
| Parts/catalog and stock | V/I/U, reasoned adjustment | V | V |
| Parts usage | V; inserted by completion | V | V; inserted by assigned completion |
| Estimates | V/I/U, submit/expire/finalize, decide | V/I/U, submit/expire/finalize | — |
| Estimate lines | V/I/U/D before financial lock | V/I/U/D before financial lock | — |
| Invoices | V/I/U/finalize | V/I/U/finalize | — |
| Invoice lines | V/I/U/D before finalization | V/I/U/D before finalization | — |
| Completed vehicle service history | V | V | V |
| Dashboard/workload reports | V | V | — |
| User accounts | V | — | — |
| Operational log, temporal events/history | V | — | — |
| Security/reference policy, contexts, internal writers | — | — | — |

Completed/cancelled repairs and terminal appointments are immutable. Decided
estimate amounts/lines are sealed; before Finalized, the header date can still be
corrected without changing its stored total. Finalized invoices and lines are
immutable. There is no general business deletion, usage reversal, invoice voiding
or account/policy management. Native reference-list EXECUTE is read-only for all
three roles; the GUI reads the protected catalog through reviewed columns.

The GUI's former assigned-appointments-only Technician policy, empty Ben repair
delegations, missing line-removal adapters/reference readers, Advisor technician
read denial, and unconditional navigation/Create/Edit/audit links did not cover
these permissions. The resource policy and reviewed setup manifest now cover the
matrix. Native roles and procedure entitlements already matched it and remain
unchanged.

One sentence after the TDD's typed procedure table still describes Manager generic
status completion. The TDD's explicit override design, native guards and workflow
metadata forbid that path for every role. The GUI preserves the dedicated
`sp_OverrideRepairCompletion` with its mandatory reason and no stock changes.
This discrepancy needs an approved TDD correction; the TDD is unchanged.

## Procedure mapping

A = Service Advisor; T = Technician; M = Manager. All operations require the
person's current entitlement, the service's exact native EXECUTE, and an exact service/person/
procedure delegation. The [native procedure guide](procedure-operations.md) owns
parameter signatures and business rules.

| Record/work | INSERT | UPDATE / protected operation | Roles |
| --- | --- | --- | --- |
| Customer | `sp_CreateCustomer` | `sp_UpdateCustomer` | A, M |
| Vehicle | `sp_CreateVehicle` | `sp_UpdateVehicle` | A, M |
| Appointment | `sp_CreateServiceAppointment` (existing booking) | `sp_UpdateServiceAppointment`, `sp_SetServiceAppointmentStatus` | A, M |
| Repair | `sp_CreateRepair` | `sp_UpdateRepair` | Create A/M; edit M |
| Repair state | — | `sp_SetRepairStatus` | T (assigned), M |
| Parts usage / normal completion | `sp_CompleteRepair` creates usage and consumes stock atomically | `sp_CompleteRepair` completes repair | T (assigned), M |
| Manager completion override | — | `sp_OverrideRepairCompletion` (required reason, no stock changes) | M |
| Repair estimate | `sp_CreateRepairEstimate` | `sp_UpdateRepairEstimate` | A, M |
| Estimate line | `sp_CreateEstimateLineItem` | `sp_UpdateEstimateLineItem`, `sp_DeleteEstimateLineItem` | A, M |
| Estimate lifecycle | — | `sp_SubmitRepairEstimate`, `sp_ExpireRepairEstimate`, `sp_FinalizeRepairEstimate` | A, M |
| Estimate approval/rejection | — | `sp_DecideRepairEstimate` | M |
| Invoice | `sp_CreateInvoice` | `sp_UpdateInvoice`, `sp_FinalizeInvoice` | A, M |
| Invoice line | `sp_CreateInvoiceLineItem` | `sp_UpdateInvoiceLineItem`, `sp_DeleteInvoiceLineItem` | A, M |
| Technician | `sp_CreateTechnician` | `sp_UpdateTechnician` | M |
| Part catalog | `sp_CreatePart` | `sp_UpdatePart` | M |
| Stock adjustment | Initial stock through `sp_CreatePart` | `sp_AdjustPartInventory` (required reason) | M |

No SQL procedures, triggers, constraints or native application role entitlements
were changed. SQL changes extend the existing `IndicatorValue` catalog and fresh
installation assertions; `schema_contract.json` pins their reviewed hashes.

## API and setup

`GET /api/maintenance/<resource>` returns a bounded page. It supports `q`,
`sort`, `direction`, `page`, `pageSize`, and `parentId` for financial-line lists.
Search is literal text; sort columns and SQL projections are fixed bindings.
`GET ...?key=new` returns creation metadata; `GET ...?key=<id>` returns an editor.
Read-only reference grids use the same validated catalog and bounded readers.
`GET /api/auth/permissions` supplies advisory navigation and Create/Edit/remove
capabilities from the current employee profile, read policy, role entitlements,
exact delegations and active native EXECUTEs. It returns no actor IDs or grants.
The browser clears these capabilities with identity/expiry changes and rechecks on
focus. Backend readers and procedures independently recheck authority for every
request; cached UI capabilities never authorize a write. Record Edit links also
respect current native financial/terminal locks. The login destination is unchanged.

Estimate lines use the full `EstimateID:LineNumber` key, including signed/zero line
numbers. `GET /api/maintenance/options?resource=<lookup>` returns paginated labels.

`POST /api/maintenance/<resource>` accepts exactly
`{key, actionId, parameters}`. `key` is NULL for creation. The server reloads the
authorized record, catalog and capabilities, validates the opaque action and typed
fields, and sends one parameterized CALL on a fresh transaction-clean connection.
It supplies all identity, edit-key and estimate-decision arguments. Success returns
`status`, `recordId`, `key` and `warnings`, plus `deleted` for maintenance operations.
After removal the GUI returns to the list; removal always requires confirmation. Origin, authentication, body limits,
error sanitization and uncertain-outcome handling match the workflow API.
Reviewed error reasons explain scheduling conflicts, insufficient stock, locked
records, invalid transitions, duplicate values and financial-total mismatches;
raw SQL diagnostics are never rendered.

Fresh `setup_gui.py` installs 328 GUI rows, eight read profiles, 33 exact EXECUTEs
and 57 person/procedure delegations from the reviewed JSON policies. The
`maintenance` profile adds only the named editor columns; it grants no business
DML. Technician profile editing is Manager-only. Read-only business resources additionally expose parts usage, completed vehicle
service history, workload and Manager-only user accounts. Each resource has its
own role policy; native procedure entitlements never imply unrestricted reads. Fresh setup still refuses existing databases and
project accounts. Existing installations need an approved catalog/provisioning
plan; this change has not modified an installed database or credentials.

## Limits

Technician appointment and repair lists, counts, details and action execution
use the verified current TechnicianID. Other technicians' records return 404 to
avoid revealing their existence. Resource denials return 403; missing or invalid
authentication returns 401. Manager/Advisor reads retain their shop scope.

Financial totals are explicit editable document values. Update the total to match
lines before approval/finalization; the protected procedure verifies it. Decided
estimates and finalized invoices/lines expose no financial edit action. Only the two protected financial-line removal procedures are exposed. General
deletion, parts reversal, invoice voiding and security/reference administration
remain outside the GUI.

Opaque edit IDs detect changes observed before submission. There is no database
compare-and-swap version parameter: a concurrent edit after the server's reload
can still win last. Native locking and business invariants remain authoritative.
There is no multi-form transaction, idempotency key or exactly-once guarantee.
