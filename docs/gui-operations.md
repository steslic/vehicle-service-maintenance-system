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

## Procedure mapping

A = Service Advisor; M = Manager. All operations require the person's current
entitlement, the service's exact native EXECUTE, and an exact service/person/
procedure delegation. The [native procedure guide](procedure-operations.md) owns
parameter signatures and business rules.

| Record/work | INSERT | UPDATE / protected operation | Roles |
| --- | --- | --- | --- |
| Customer | `sp_CreateCustomer` | `sp_UpdateCustomer` | A, M |
| Vehicle | `sp_CreateVehicle` | `sp_UpdateVehicle` | A, M |
| Appointment | `sp_CreateServiceAppointment` (existing booking) | `sp_UpdateServiceAppointment`, `sp_SetServiceAppointmentStatus` | A, M |
| Repair | `sp_CreateRepair` | `sp_UpdateRepair` | Create A/M; edit M |
| Repair state | — | `sp_SetRepairStatus` | M in the current GUI policy |
| Parts usage / normal completion | `sp_CompleteRepair` creates usage and consumes stock atomically | `sp_CompleteRepair` completes repair | M in the current GUI policy |
| Manager completion override | — | `sp_OverrideRepairCompletion` (required reason, no stock changes) | M |
| Repair estimate | `sp_CreateRepairEstimate` | `sp_UpdateRepairEstimate` | A, M |
| Estimate line | `sp_CreateEstimateLineItem` | `sp_UpdateEstimateLineItem` | A, M |
| Estimate lifecycle | — | `sp_SubmitRepairEstimate`, `sp_ExpireRepairEstimate`, `sp_FinalizeRepairEstimate` | A, M |
| Estimate approval/rejection | — | `sp_DecideRepairEstimate` | M |
| Invoice | `sp_CreateInvoice` | `sp_UpdateInvoice`, `sp_FinalizeInvoice` | A, M |
| Invoice line | `sp_CreateInvoiceLineItem` | `sp_UpdateInvoiceLineItem` | A, M |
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
Estimate lines use the full `EstimateID:LineNumber` key, including signed/zero line
numbers. `GET /api/maintenance/options?resource=<lookup>` returns paginated labels.

`POST /api/maintenance/<resource>` accepts exactly
`{key, actionId, parameters}`. `key` is NULL for creation. The server reloads the
authorized record, catalog and capabilities, validates the opaque action and typed
fields, and sends one parameterized CALL on a fresh transaction-clean connection.
It supplies all identity, edit-key and estimate-decision arguments. Success returns
`status`, `recordId`, `key` and `warnings`. Origin, authentication, body limits,
error sanitization and uncertain-outcome handling match the workflow API.
Reviewed error reasons explain scheduling conflicts, insufficient stock, locked
records, invalid transitions, duplicate values and financial-total mismatches;
raw SQL diagnostics are never rendered.

Fresh `setup_gui.py` installs 290 GUI rows, eight read profiles, 31 exact EXECUTEs
and 51 person/procedure delegations from the reviewed JSON policies. The
`maintenance` profile adds only the named editor columns; it grants no business
DML. Technician profile editing is Manager-only. Contact/VIN information is
published only through the authorized editor resource, not the existing narrow
operational/audit projections. Fresh setup still refuses existing databases and
project accounts. Existing installations need an approved catalog/provisioning
plan; this change has not modified an installed database or credentials.

## Limits

The current GUI delegation/read policy intentionally retains Technician access to
assigned appointments only. Native technician repair procedures and assignment
checks remain available to separately authorized clients; this change does not
expand that policy. Manager completion remains available in the GUI.

Financial totals are explicit editable document values. Update the total to match
lines before approval/finalization; the protected procedure verifies it. Decided
estimates and finalized invoices/lines expose no financial edit action. Line
removal, general deletion, parts reversal, invoice voiding and security/reference
administration are outside these INSERT/UPDATE screens.

Opaque edit IDs detect changes observed before submission. There is no database
compare-and-swap version parameter: a concurrent edit after the server's reload
can still win last. Native locking and business invariants remain authoritative.
There is no multi-form transaction, idempotency key or exactly-once guarantee.
