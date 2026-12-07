# Employee workflow audit — 2026-12-06

Completed on `feature/gui-insert-update` against the current TDD v1.9, Section 10,
its explicit completion-override requirements, and the implemented SQL policy.
TDD SHA-256: `6be02c49f1b719894ae315df388e7611cd45de7091b54b61091d15fbb93ec59d`.
The TDD was not changed.

## Results and evidence

All 32 business mutation procedures were exercised: 56 authorized employee/procedure
pairs, expanded to 69 browser cases to cover every configured transition branch.
Amy has 22 procedures, Ben 2 (assigned work), and Mike 32. These totals include the
two permitted financial-line DELETE procedures; they are included for completeness.
The separate Manager audit reader is read-only and outside this mutation inventory.

The [detailed test matrix](workflow-audit.csv) contains every employee/resource/
operation/procedure combination, expected authorization, separate GUI/API/database
results, and final status. Its 110 rows comprise 69 authorized cases, 40 prohibited
role/procedure pairs, and one additional successful stock-failure recovery for Ben.
All matrix rows pass. The API checks also reject stale edit, transition and line
removal replays without new business temporal events.

The real-browser audit uses the production Next application over local HTTPS,
private OIDC code/PKCE authentication with explicit Amy/Ben/Mike selection, private
Redis, and a newly initialized socket-only MySQL server. It runs the actual
`scripts/setup_gui.py`; no extra service privileges/delegations are installed.
Application APIs are not mocked. Fixtures arrange prerequisites through protected
HTTP APIs, then each measured mutation is performed through its actual browser form.

Each allowed case checks visible metadata actions, required inputs and real record/
indicator choices, the submitted request, HTTP success, the exact prepared CALL in
a disposable MySQL log, committed row values, actor-attributed temporal events and
history, applicable operational AuditLog records, and visible success/refreshed
GUI data. Customer/Vehicle/Technician/catalog changes use temporal audit/history;
legacy AuditLog triggers additionally cover operational/financial entities and
stock adjustments. The audit does not invent an AuditLog requirement where the
current SQL design specifies temporal evidence.

Each restricted pair checks the real browser's hidden action or access-restricted
state, an independent HTTP 403, no procedure CALL, and unchanged temporal events.
For all 56 allowed pairs, malformed/forged fields are rejected and revoking the
exact delegation prevents execution and removes the action from API metadata.
Policy revocations and restorations are themselves audited in the disposable DB.

## Role-operation matrix

Allow/Deny is the expected authorization; PASS reports the verified browser, HTTP
and database outcome. State branches are expanded separately in the CSV. Record
assignment, lifecycle, financial and stock guards still apply to allowed cells.

| Resource | Operation / stored procedure | Amy — Advisor | Ben — Technician | Mike — Manager |
| --- | --- | --- | --- | --- |
| Customer | `sp_CreateCustomer` | Allow / PASS | Deny / PASS | Allow / PASS |
| Customer | `sp_UpdateCustomer` | Allow / PASS | Deny / PASS | Allow / PASS |
| Vehicle | `sp_CreateVehicle` | Allow / PASS | Deny / PASS | Allow / PASS |
| Vehicle | `sp_UpdateVehicle` | Allow / PASS | Deny / PASS | Allow / PASS |
| Technician | `sp_CreateTechnician` | Deny / PASS | Deny / PASS | Allow / PASS |
| Technician | `sp_UpdateTechnician` | Deny / PASS | Deny / PASS | Allow / PASS |
| Part | `sp_CreatePart` | Deny / PASS | Deny / PASS | Allow / PASS |
| Part | `sp_UpdatePart` | Deny / PASS | Deny / PASS | Allow / PASS |
| Part | `sp_AdjustPartInventory` | Deny / PASS | Deny / PASS | Allow / PASS |
| ServiceAppointment | `sp_UpdateServiceAppointment` | Allow / PASS | Deny / PASS | Allow / PASS |
| ServiceAppointment | `sp_SetServiceAppointmentStatus` | Allow / PASS | Deny / PASS | Allow / PASS |
| Repair | `sp_CreateRepair` | Allow / PASS | Deny / PASS | Allow / PASS |
| Repair | `sp_UpdateRepair` | Deny / PASS | Deny / PASS | Allow / PASS |
| Repair | `sp_OverrideRepairCompletion` | Deny / PASS | Deny / PASS | Allow / PASS |
| Repair | `sp_SetRepairStatus` | Deny / PASS | Allow / PASS | Allow / PASS |
| RepairEstimate | `sp_CreateRepairEstimate` | Allow / PASS | Deny / PASS | Allow / PASS |
| RepairEstimate | `sp_UpdateRepairEstimate` | Allow / PASS | Deny / PASS | Allow / PASS |
| RepairEstimate | `sp_FinalizeRepairEstimate` | Allow / PASS | Deny / PASS | Allow / PASS |
| Invoice | `sp_CreateInvoice` | Allow / PASS | Deny / PASS | Allow / PASS |
| Invoice | `sp_UpdateInvoice` | Allow / PASS | Deny / PASS | Allow / PASS |
| Invoice | `sp_FinalizeInvoice` | Allow / PASS | Deny / PASS | Allow / PASS |
| RepairEstimate | `sp_SubmitRepairEstimate` | Allow / PASS | Deny / PASS | Allow / PASS |
| RepairEstimate | `sp_ExpireRepairEstimate` | Allow / PASS | Deny / PASS | Allow / PASS |
| RepairEstimate | `sp_DecideRepairEstimate` | Deny / PASS | Deny / PASS | Allow / PASS |
| EstimateLineItem | `sp_CreateEstimateLineItem` | Allow / PASS | Deny / PASS | Allow / PASS |
| EstimateLineItem | `sp_UpdateEstimateLineItem` | Allow / PASS | Deny / PASS | Allow / PASS |
| EstimateLineItem | `sp_DeleteEstimateLineItem` | Allow / PASS | Deny / PASS | Allow / PASS |
| InvoiceLineItem | `sp_CreateInvoiceLineItem` | Allow / PASS | Deny / PASS | Allow / PASS |
| InvoiceLineItem | `sp_UpdateInvoiceLineItem` | Allow / PASS | Deny / PASS | Allow / PASS |
| InvoiceLineItem | `sp_DeleteInvoiceLineItem` | Allow / PASS | Deny / PASS | Allow / PASS |
| ServiceAppointment | `sp_CreateServiceAppointment` | Allow / PASS | Deny / PASS | Allow / PASS |
| Repair | `sp_CompleteRepair` | Deny / PASS | Allow / PASS | Allow / PASS |

## Defect corrected

Amy could submit Mike's opaque estimate approval action and receive HTTP 409
instead of 403 because she could edit the same estimate header. The operation
was already blocked; no approval was committed. The backend now recognizes an
unavailable configured transition solely to classify the denial as 403. This
internal recognition cannot authorize execution or expose an unavailable action.
Stale field-editor requests retain their 409 behavior. A fresh-setup integration
regression and the real-browser/API denial case both verify the correction.

The change is confined to `web/src/lib/server/maintenance.ts` and `metadata.ts`.
There were no SQL procedure, schema, role, grant, delegation, provisioning-policy
or post-login behavior changes for this audit. Existing unrelated working-tree
changes were preserved. New test infrastructure is in `workflow-browser.integration.test.ts`,
`tests/support/workflow-audit.ts` and the private integration runner. `test:audit`
and the CI step keep the audit reproducible.

## Automated validation

| Suite | Result | Evidence boundary |
| --- | --- | --- |
| `npm run test:audit` | 169 passed | 69 normal authorized browser workflows, 40 browser/HTTP denials, 56 API validation/delegation cases, inventory check and 3 boundary tests |
| `npm run test:integration` | 151 passed | Actual API handlers, MySQL, Redis and HTTPS OIDC; no browser |
| `npm run test:gui-setup` | 28 passed | Fresh production provisioning and authorized/unauthorized API workflows |
| `test_procedure_operations.py` | 49 passed | Native SQL authorization, all table DML denials, auditing, rollback, concurrency and business validation |
| `test_*_workflow.py` | 46 passed | Native appointment/repair/estimate/invoice transitions, state/role revocation, locking, rollback and repeated decisions |
| `npm test` | 831 passed | Unit/component tests, including mocked UI transport; not end-to-end browser evidence |
| `npm run test:browser` | 17 passed | Actual browser rendering/navigation/viewport tests with mocked application APIs; separate from the real audit |
| Production build / TypeScript | Passed | Compilation and generated routes |

The native suites additionally cover scheduling conflicts and concurrent bookings,
invalid foreign keys/inputs, manager-only maintenance, financial totals/locks,
negative stock, audit/history failure rollback, transaction cleanup, direct table/
view DML denials and private/internal routine protection. No failed mutation is
claimed to roll back solely from an HTTP result: native and API tests inspect the
committed business/history state. Ben's real browser stock-failure test verifies
unchanged repair/stock/usage/temporal state before a successful refreshed completion.
Normal completion consumes the requested part and records the responsible actor;
Mike's reasoned override records its reason and consumes no parts.

Fresh setup reproduces all 349 GUI catalog rows, eight read profiles, 33 exact
service EXECUTEs and 57 exact employee delegations. The 56 mutation entitlements
and delegations were independently compared with the TDD-derived operation contract.
No installed database, including `vsm_dev_operational`, was read, modified or reset
by these tests. No existing credentials were used or changed.

## Confirmed limitations and unresolved wording

- **Non-idempotent creates:** replaying a valid non-unique customer CREATE through
  HTTP commits another customer with a new ID. This was executed and verified.
  The GUI prevents duplicate in-flight submissions and automatic retry, and stale
  edit/state/delete requests are rejected, but the API has no idempotency key or
  exactly-once guarantee. A lost CREATE response therefore requires reconciliation;
  blindly replaying it is not guaranteed safe. This existing contract is documented
  in the [GUI operations guide](gui-operations.md#limits), rather than reported as
  universally replay-safe. An exactly-once claim remains unsupported.
- **TDD contradiction:** one sentence below Section 10's typed table describes
  Manager generic status completion. The TDD's explicit override design, native
  guards and metadata require `sp_CompleteRepair` or the dedicated reasoned
  `sp_OverrideRepairCompletion`; generic `sp_SetRepairStatus(...,'Completed',...)`
  remains forbidden. Those protected paths were verified; no TDD edit was made.
- **Environment boundary:** browser authentication used the private test identity
  provider. External provider configuration, deployed proxy behavior, and the
  contents/permissions of an existing installed database were not audited.
  This proves fresh provisioning from the current feature-branch source.

## Reproduce

From `web/`, run `npm run build` followed by `npm run test:audit`. Install Playwright
Chromium first, or use `VSM_BROWSER_CHANNEL=chrome npm run test:audit` with installed
Chrome. The runner accepts executable overrides for test binaries, never an
installed database/socket. It creates private services and generated credentials,
and deletes the database/server, credentials and SQL log after execution.

Results are regenerated as `web/test-results/workflow-audit.json` and `.csv`.
The CSV next to this report is the reviewed snapshot for this run. The CI workflow
runs the real audit after installing Chromium and building the production app.
Nothing was merged into `main`.
