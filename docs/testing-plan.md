# Testing Plan

**Vehicle Service and Maintenance Management System**

**Rutgers CS437 — 01:198:437 · Sebastian Teslic**

**Prepared:** December 7, 2026 · **Version:** 1.0 · **Status:** Ready for review

Source baseline: local `main`, commit `5cb07c525ce7b8a82bbeba68e099f7be29dac05d`.
This plan defines 40 representative scenarios with stable `TC-001`–`TC-040`
identifiers. References identify existing coverage; they do not assert a current
test pass. No application, database, ETL, or browser tests were executed while
preparing this document, and no existing database was accessed or changed.

## 1. Introduction

### Purpose and system overview

Testing establishes whether the system satisfies [FR-01–FR-20](FRD.md#5-functional-requirements),
preserves database integrity, and enforces the responsibilities of Service
Advisors, Technicians, and Managers. The MySQL operational data store (ODS)
manages customers, vehicles, appointments, repairs, inventory, estimates,
invoices, and audit/history records. A Next.js GUI and protected API call
authorized stored procedures. DuckDB holds appointment data and dimensional
financial facts; a separate MySQL reporting database publishes appointment
counts and quarterly financial activity.

### Objectives and scope

Verify normal workflows, invalid inputs, boundary values, role restrictions,
concurrent operations, atomic rollback, accurate reports, reproducible builds,
and recoverable ETL. Evaluate every functional requirement and expose incomplete
evidence rather than equating a test-file reference with full acceptance.

Scope includes the implemented GUI/API, native MySQL interfaces, reference and
workflow metadata, temporal history, DuckDB transformations, and MySQL reporting.
GUI and warehouse extensions have no separate FRD requirement IDs; their cases
identify the related operational requirement and the applicable design document.

Following the FRD, real payment processing, external scheduling, supplier ordering,
AI diagnostics, external vehicle-history integrations, and customer portal access
are excluded. Production recovery certification, unrestricted administrator tamper
resistance, and enterprise-scale capacity certification are not claimed. Geographic
classification, actual labor expense, total profit, and selective log-based CDC
are not implemented features; their limitations are evaluated in Section 8.

## 2. Testing Strategy

Use layered verification: installation assertions and schema contracts;
unit/component tests; real restricted-account database/API integration tests;
browser workflow tests; and documented manual checks. Compare committed database
state, stock, financial values, audit, and history before/after failures. An HTTP
error alone does not establish rollback. Exercise concurrent writers through
independent connections and distinguish native permissions from application policy.

| Category | Approach and representative cases |
| --- | --- |
| Database integrity and constraints | Primary/foreign keys, uniqueness, required text, domain membership, nonnegative quantities, and financial formulas; TC-001–TC-003. |
| Procedures, triggers, and business rules | Typed public APIs, valid transitions, protected contexts, lifecycle and provenance guards, no-op behavior; TC-004–TC-017, TC-025. |
| Appointment scheduling and overlap prevention | Ownership, active technicians, duration limits, overlapping intervals, adjacent appointments, reassignment, and concurrent scheduling; TC-004–TC-008. |
| Repair completion and inventory | Assigned work, captured prices, exact stock boundaries, concurrent consumption, rollback, closure, and reasoned override; TC-009–TC-014. |
| Customer, vehicle, technician, and part management | Authorized create/read/update, complete editable fields, activation, lookup restrictions, and reasoned stock adjustment; TC-001, TC-014, TC-029, TC-031. |
| Invoice and estimate workflows | Headers and multiple lines, manager decisions, totals, finalization, immutable content, and competing edits; TC-015–TC-017. |
| GUI functionality | Metadata forms, dependent lookups, validation/confirmation, filtering, sorting, pagination, bounded viewport caches, navigation, and drill-down; TC-028–TC-032. |
| Authentication, authorization, and roles | Native role/API matrix, verified employee mapping, exact delegation, OIDC/PKCE, Redis sessions, origin checks, and revocation; TC-021–TC-023, TC-031–TC-032. |
| Auditing and history | Append-only operational audit, 17 mirrored histories, attribution, snapshots, temporal cursors, privacy, and failure cleanup; TC-024–TC-025. |
| Builds and migration boundaries | Fresh builds, fail-fast assertions, contract/definer checks, collision/refusal safety, read-only validation, and rejection of retired upgrade options; TC-026–TC-028, TC-039. There is no general in-place ODS migration runner. |
| DuckDB facts and dimensions | Grain/key correctness, Unknown members, calendar dates, exact decimals, relationship validation, and safe joins; TC-034–TC-036. |
| Incremental ETL and idempotency | Appointment insert watermark versus financial snapshot-diff sweeps; repeats, changes/deletes, late-visible keys, checkpoints, rollback, and rebaseline; TC-033, TC-036–TC-038. |
| MySQL reporting and aggregation | Date/status appointment counts and independent quarterly invoice/parts aggregates; reconciliation and publication recovery; TC-019–TC-020, TC-033, TC-035, TC-038–TC-039. |
| Performance and large datasets | Read-only query plans, current pagination bounds, and historical scale observations; current full-system load certification remains pending; TC-030, TC-040. |

### Existing suite inventory

Static inspection of the current source found **395 Python `test_` methods in
32 `test_*.py` modules**, **52 SQL `TestResult` insertions**, **40 web test files**
(36 unit/component files and four integration files), and **four Playwright spec
files**. Python subtests and parameterized web cases expand assertions/cases;
these counts must not be added into a single pass total. Web runtime counts in
Section 7 are historical execution reports, not counts verified by running here.

| Suite group | Source and coverage |
| --- | --- |
| SQL installation | [07_tests.sql](../sql/07_tests.sql): fixture/reference counts, clean contexts, error classification, snapshots, procedure/workflow policy, and fail-fast gate. [Schema contract](../sql/schema_contract.json): 282 reviewed objects. |
| Python acceptance and public operations — 74 methods | [acceptance](../tests/test_acceptance.py), [coverage-map validation](../tests/test_acceptance_coverage.py), [procedure operations](../tests/test_procedure_operations.py), [demonstration](../tests/test_demonstration.py): reports, APIs/roles, workflows, original acceptance replacements, and clean-checkout demo. |
| Python lifecycle policy — 73 methods | [appointment](../tests/test_appointment_workflow.py), [repair](../tests/test_repair_workflow.py), [estimate](../tests/test_estimate_workflow.py), [invoice](../tests/test_invoice_workflow.py), [workflow metadata](../tests/test_workflow_metadata.py), [repair closure](../tests/test_repair_closure_metadata.py), [manager override](../tests/test_manager_override.py). |
| Python concurrency and financial protection — 36 methods | [scheduling concurrency](../tests/test_scheduling_concurrency.py), [repair/financial concurrency](../tests/test_repair_financial_concurrency.py), [estimate protection](../tests/test_estimate_protection.py). |
| Python identity, diagnostics, and history — 67 methods | [reference/identity](../tests/test_reference_identity.py), [error handling](../tests/test_error_handling.py), [temporal history](../tests/test_temporal_history.py). |
| Python build/security — 74 methods | [build](../tests/test_build.py), [accounts](../tests/test_build_accounts.py), [preflight](../tests/test_build_preflight.py), [current CLI](../tests/test_current_build_cli.py), [schema validation](../tests/test_schema_validation.py), [security provisioning](../tests/test_security_provisioning.py). |
| Python GUI/service setup — 43 methods | [GUI metadata](../tests/test_gui_metadata.py), [GUI setup](../tests/test_gui_setup.py), [GUI setup policy](../tests/test_gui_setup_policy.py), [service provisioning](../tests/test_service_provisioning.py), [service policy](../tests/test_service_provisioning_policy.py). |
| Python warehouse/reporting — 28 methods | [appointment warehouse](../tests/test_warehouse_reporting.py): 6; [dimensional model](../tests/test_warehouse_model.py): 8; [sweeps/publication](../tests/test_warehouse_sweeps.py): 9; [reporting setup](../tests/test_reporting_setup.py): 5. Includes in-memory DuckDB and real disposable MySQL integration. |
| Web unit/component | [web/tests](../web/tests), controlled by [Vitest configuration](../web/vitest.config.ts) and [package scripts](../web/package.json): validation, metadata, routes, read policy/snapshots, auth/session, forms, grids, navigation, audit/privacy, and workflow adapters. SQL/UI dependencies are often mocked. |
| Web integration | [API/OIDC](../web/tests/api.integration.test.ts), [fresh GUI setup](../web/tests/gui-setup.integration.test.ts), and [real browser workflow audit](../web/tests/workflow-browser.integration.test.ts) use the [private integration runner](../web/tests/support/run_mysql_integration.py). [db.integration.test.ts](../web/tests/db.integration.test.ts) is a separate opt-in live read-only connection check. |
| Browser rendering/navigation | [web/e2e](../web/e2e): `viewport.spec.ts`, `maintenance.spec.ts`, `navigation.spec.ts`, and `technician-workspace.spec.ts`. Application API responses are intercepted; these tests establish browser behavior, not real database authorization. |

## 3. Test Environment

### Software and dependencies

Use Git, MySQL client/server **8.0.18+**, InnoDB, and Python **3.11+** for the
complete warehouse suite. Database-only tooling supports Python 3.9+. The checked-in
CI targets Ubuntu 22.04, Python **3.14**, MySQL Community Server **26.7.0**, Node.js
**24**, and Redis **7.4.7**. These are repository configuration values, not a new
certification of all supported versions; MariaDB is unsupported.

[requirements-warehouse.txt](../requirements-warehouse.txt) pins DuckDB **2.0.1**.
[web/package.json](../web/package.json) and its lockfile define Next.js, React,
TypeScript, mysql2, Redis/OIDC libraries, Vitest/happy-dom, and Playwright.
Integration tests also need OpenSSL, Redis 6.2+ (CI pins 7.4.7), and browser tests
need Chromium. Select binaries through `MYSQL_BIN`, `MYSQLD_BIN`,
`REDIS_SERVER_BIN`, and, for the integration runner, `VSM_TEST_NODE` when needed.

### Isolated data environments

| Environment | Setup, boundaries, and cleanup |
| --- | --- |
| MySQL ODS | [mysql_test_support.py](../tests/mysql_test_support.py) initializes private temporary data directories and socket-only servers with networking disabled and UTC clocks. Root bootstraps the separate administrator and is immediately locked. Scoped developers own definitions; registered people/services exercise business APIs. Unique `vsm_dev_*` test schemas and temporary source repositories isolate fixtures. Cleanup drops generated schemas, stops servers, and removes temporary directories. |
| DuckDB warehouse | Unit fixtures use in-memory connections; integration fixtures use temporary `.duckdb` files bound to a source server UUID/database. `analytics` contains `FactInvoice`, `FactRepair`, `FactPartsUsage`, `DimAppointment`, `DimPart`, `DimDate`, `DimRegion`, and `LoadState`; `etl` contains sweep baseline/checkpoint tables. Existing appointment tables are tested for preservation. Connections/files belong to the fixture, not the installed warehouse. |
| MySQL reporting | Private test servers create a separate reporting schema containing `AppointmentCounts`, `QuarterlyFinancials`, and `FinancialPublication`. Fixtures test scoped setup, restricted appointment reader/publisher/BI accounts, and financial publication. Generated credentials and private password files are cleaned up with the fixture. |
| GUI/API | Unit/component tests use mocks. Integration runners create fresh MySQL, loopback Redis, generated secrets, and a local HTTPS OIDC issuer; they accept executable overrides rather than an existing socket/database. The real workflow audit starts the production HTTPS app. Playwright rendering tests use port 3107, a production build, blanked deployment configuration, and intercepted API transport. |

ODS builds require REPEATABLE READ, autocommit, enabled foreign-key/unique checks,
utf8mb4, the reviewed SQL mode, and durable commits. The harness/build preflight
enforces these settings. Binary-logging tests use a separate private configuration;
the build does not silently alter server settings.

### Test data and safe execution

Use fictional [sample data](../sql/06_sample_data.sql), generated unique identifiers,
and explicit boundary fixtures. Exercise zero/exact/insufficient stock, missing and
inactive entities, empty results, terminal states, quarter/year/leap-day boundaries,
Unknown dimensions, late-visible source keys, and deliberately injected failures.
Mutations use authorized public procedures; temporary direct grants exist only
inside isolated defense tests and do not describe delivered application rights.

Run write-capable tests only through the disposable harnesses. Do not source
`sql/build.sql` or run `07_tests.sql` against an active ODS: the manifest refuses
direct sourcing, and installation assertions assume fresh fixtures and create
temporary/helper objects. A `vsm_dev_*` name alone does not prove isolation.
Do not substitute an installed socket, credentials, reporting schema, or warehouse
file for fixture-owned resources. Interrupted manual rehearsals require inspection
before cleanup; do not infer that an installed resource is disposable.

## 4. Test Cases

Each row groups related automated tests rather than documenting every assertion.
Python references identify actual modules and, where useful, exact method names;
web references use actual files and their described scenario groups. An expected
result is an acceptance target, not execution evidence. **Planned supplement**
means the referenced automation covers only part of the stated scenario.

### Master data, integrity, and appointments

| Test ID | FRD Requirement | Test Scenario | Expected Result | Automated Test Reference | Test Type |
| --- | --- | --- | --- | --- | --- |
| TC-001 | FR-01 | Create, retrieve, and update customer/vehicle records; maintain technician fields/activation. Supplement with the FRD's explicit three-customer/three-vehicle demonstration. | Editable fields round-trip, IDs remain unique, and each vehicle retains a valid owner. Three complete customer/vehicle examples are retained for acceptance. | [test_procedure_operations.py](../tests/test_procedure_operations.py), `test_customer_vehicle_and_technician_interfaces_preserve_full_editable_fields`; [gui-setup.integration.test.ts](../web/tests/gui-setup.integration.test.ts), master-data maintenance. Three-record demonstration: planned supplement. | Database/API integration; manual supplement |
| TC-002 | FR-01, FR-05, FR-15, FR-17; BR-01, BR-02 | Attempt duplicate keys/VIN, nonexistent parents, mismatched ownership, missing required names, and invalid line formulas. | Constraints/procedures reject invalid data; committed business values remain unchanged. Descendants inherit the validated appointment/vehicle association. | [test_acceptance.py](../tests/test_acceptance.py), `test_provenance_and_financial_constraints_survive_accidental_grants`; [test_error_handling.py](../tests/test_error_handling.py), `test_native_constraint_errors_are_not_replaced`; [test_reference_identity.py](../tests/test_reference_identity.py). | Negative database integration |
| TC-003 | FR-19; BR-05 | Use valid, unknown, and wrong-domain indicator codes; add a reference value without granting a workflow edge. | Valid codes/labels remain usable; invalid domains fail; adding a status does not authorize a transition. | [test_reference_identity.py](../tests/test_reference_identity.py), `test_unknown_and_wrong_domain_codes_are_rejected`, `test_new_status_membership_does_not_create_a_workflow_edge`. | Database integration |
| TC-004 | FR-02, FR-05, FR-15 | Book an owned vehicle with active technician, request, time, duration, and authenticated creator; reject invalid lookup/input choices. | Valid booking returns its ID and Scheduled state with correct provenance; nonexistent/inactive/mismatched selections and invalid durations are rejected. | [test_acceptance.py](../tests/test_acceptance.py), `test_appointment_duration_boundaries_preserve_success_and_rejection`; [appointment-create.test.ts](../web/tests/appointment-create.test.ts); [api.integration.test.ts](../web/tests/api.integration.test.ts), authoritative booking checks. | Boundary/database/API integration |
| TC-005 | FR-02, FR-14 | Update request/duration, reschedule/reassign, and cancel a non-completed appointment; attempt to reopen a terminal appointment. | Authorized edits persist, cancellation records its reason/date, terminal changes fail, and successful changes have audit/history evidence. | [test_procedure_operations.py](../tests/test_procedure_operations.py), `test_appointment_updates_preserve_overlap_reassignment_and_cancellation_rules`; [test_appointment_workflow.py](../tests/test_appointment_workflow.py). | Database integration |
| TC-006 | FR-16; BR-04, BR-09 | Book/reschedule overlapping vehicle or technician intervals, including one minute before end and exactly back-to-back. | Active overlaps are rejected; an appointment starting exactly at the prior end is permitted; released slots can be reused. | [test_acceptance.py](../tests/test_acceptance.py), `test_vehicle_technician_overlap_and_exact_back_to_back_boundary`; [test_scheduling_concurrency.py](../tests/test_scheduling_concurrency.py). | Boundary/database integration |
| TC-007 | FR-02, FR-14, FR-16 | Race bookings, destination reschedules, duration extensions, and opposite technician moves; test stale snapshots and lock timeouts. | Conflicting reservations cannot both commit; unrelated schedules avoid a global lock; failed calls preserve state and native diagnostics. | [test_scheduling_concurrency.py](../tests/test_scheduling_concurrency.py), including `test_competing_reschedules_cannot_take_one_destination`. | Concurrency integration |
| TC-008 | FR-19 | Exercise appointment/repair/estimate/invoice edges, revoked edges/roles, missing states, terminal flags, and no-op requests. | Only permitted procedure-specific transitions succeed; metadata cannot bypass lifecycle guards; authorized no-ops add no successful change evidence. | [test_workflow_metadata.py](../tests/test_workflow_metadata.py); [test_appointment_workflow.py](../tests/test_appointment_workflow.py), [test_repair_workflow.py](../tests/test_repair_workflow.py), [test_estimate_workflow.py](../tests/test_estimate_workflow.py), [test_invoice_workflow.py](../tests/test_invoice_workflow.py). | Policy/database integration |

### Repairs, inventory, and financial documents

| Test ID | FRD Requirement | Test Scenario | Expected Result | Automated Test Reference | Test Type |
| --- | --- | --- | --- | --- | --- |
| TC-009 | FR-03, FR-04, FR-13, FR-20 | Assigned technician completes an In Progress repair with multiple parts. | Repair, usage, captured prices, stock deduction, history, and successful audit commit together under the verified actor/context. Appointment closure is a separate guarded operation. | [test_acceptance.py](../tests/test_acceptance.py), `test_two_part_completion_preserves_usage_prices_audit_and_shared_context`; [test_procedure_operations.py](../tests/test_procedure_operations.py), complete repair workflow. | Transaction/database integration |
| TC-010 | FR-12, FR-20; BR-08, BR-10 | Request zero/excess/missing parts, use exactly available stock, and inject a late history failure. | Invalid requests do not change business/stock/success history; exact stock reaches zero; late failure rolls back owned work. Separate best-effort Rejected evidence may remain. | [test_acceptance.py](../tests/test_acceptance.py), completion boundary/rejection methods; [test_reference_identity.py](../tests/test_reference_identity.py), `test_late_repair_failure_rolls_back_context_stock_and_success_audits`. | Boundary/fault integration |
| TC-011 | FR-03, FR-12, FR-13, FR-20 | Race repairs consuming shared last stock and requests listing parts in opposite orders; change catalog prices while waiting. | Stock is locked consistently, cannot be spent twice, and usage captures prices from current locked rows. | [test_repair_financial_concurrency.py](../tests/test_repair_financial_concurrency.py), `test_two_completions_cannot_spend_the_last_unit_twice`, `test_stock_and_captured_prices_come_from_current_locked_rows`. | Concurrency integration |
| TC-012 | FR-03, FR-14, FR-19 | Attempt appointment closure with open/nonterminal repairs; race repair creation, completion, cancellation, and closure. | Closure sees current repair states and fails while unfinished work exists; stale snapshots and metadata changes cannot hide blocking repairs. | [test_repair_closure_metadata.py](../tests/test_repair_closure_metadata.py); [test_repair_financial_concurrency.py](../tests/test_repair_financial_concurrency.py); [test_repair_workflow.py](../tests/test_repair_workflow.py). | Lifecycle/concurrency integration |
| TC-013 | FR-03, FR-07, FR-08, FR-19 | Manager invokes dedicated repair-completion override with/without a reason; try generic completion and unauthorized callers. | Only the dedicated manager path succeeds with nonblank reason, valid states, assigned-technician attribution, and audit/history correlation; stock/usage stay unchanged. | [test_manager_override.py](../tests/test_manager_override.py), including `test_success_records_one_reason_and_manager_context_without_inventory_changes`. | Security/database integration |
| TC-014 | FR-11, FR-13 | Manager creates/edits part attributes and adjusts quantity with a reason; try negative stock and advisor writes. | Inventory fields persist within constraints; adjustment reason is audited; advisor reads remain allowed and inventory writes are denied under current FRD clarification. | [test_procedure_operations.py](../tests/test_procedure_operations.py), `test_inventory_operations_are_manager_only_and_preserve_reasons_and_constraints`; [test_acceptance.py](../tests/test_acceptance.py), inventory-reason test. | Database/security integration |
| TC-015 | FR-10, FR-17, FR-19 | Create/edit estimate and multiple lines; submit, approve/reject, expire, and finalize with role/total validation. | Permitted lifecycle paths preserve creator/decision/finalizer provenance; approval/finalization requires matching totals; advisor cannot approve. | [test_procedure_operations.py](../tests/test_procedure_operations.py), `test_estimate_line_items_decisions_totals_and_finalization`; [test_estimate_workflow.py](../tests/test_estimate_workflow.py). | Financial/database integration |
| TC-016 | FR-10, FR-17, FR-19 | Create invoice after completed service, maintain multiple lines, and finalize; try incomplete parent and inconsistent totals. | One invoice per appointment, valid line calculations, and correct totals are enforced; invalid parent state/finalization fails atomically. | [test_procedure_operations.py](../tests/test_procedure_operations.py), `test_invoice_line_items_and_finalization_preserve_immutability_and_totals`; [test_invoice_workflow.py](../tests/test_invoice_workflow.py); [test_repair_financial_concurrency.py](../tests/test_repair_financial_concurrency.py). | Financial/database integration |
| TC-017 | FR-17, FR-18 | Attempt decided/finalized header/line updates/deletes, including accidental grants and old snapshots; race line edits against decisions/finalization. | Locked financial content cannot change; approved estimates can finalize with content preserved; competing writes serialize without stale-state bypass. | [test_estimate_protection.py](../tests/test_estimate_protection.py); [test_invoice_workflow.py](../tests/test_invoice_workflow.py); [test_repair_financial_concurrency.py](../tests/test_repair_financial_concurrency.py); [test_acceptance.py](../tests/test_acceptance.py), finalized-record guards. | Immutability/concurrency integration |

### Operational reports, security, audit, and builds

| Test ID | FRD Requirement | Test Scenario | Expected Result | Automated Test Reference | Test Type |
| --- | --- | --- | --- | --- | --- |
| TC-018 | FR-04 | Retrieve selected vehicle maintenance history, completed repairs, and recorded parts with authorized visibility. | Completed repairs are included and unfinished work excluded; vehicle/repair/part relationships and allowed projections remain correct. Explicit post-completion report parts-value reconciliation remains a supplement. | [test_acceptance.py](../tests/test_acceptance.py), `test_vehicle_history_and_common_repair_reports_exclude_uncompleted_repairs`; [gui-setup.integration.test.ts](../web/tests/gui-setup.integration.test.ts), service-history/resource access and repair parts. | Report/API integration; supplement |
| TC-019 | FR-02, FR-06; RQ-01, RQ-05 | Run selected-day appointments and technician workload, including an idle technician. | Daily rows respect the selected date; active-work counts and assigned technicians are correct; idle technicians remain with zero workload. | [test_acceptance.py](../tests/test_acceptance.py), `test_daily_appointment_report_uses_the_selected_day`, `test_workload_report_counts_active_work_and_keeps_idle_technicians`; [api.integration.test.ts](../web/tests/api.integration.test.ts), day/metric checks. | Report/database/API integration |
| TC-020 | FR-09, FR-11; RQ-03, RQ-04, RQ-06 | Query common completed repairs, below-minimum stock, and parts revenue after catalog repricing. | Only eligible completed repairs contribute; exactly-minimum stock is excluded; revenue uses captured usage prices rather than current catalog prices. | [test_acceptance.py](../tests/test_acceptance.py), common-repair, minimum-boundary, and captured-price revenue methods. | Report/database integration |
| TC-021 | FR-07 | Exercise native role/API matrix, own-work views, direct table/view writes, protected logs/context, and internal routines. | Each allowed operation retains its business guards; unauthorized reads/writes/EXECUTEs fail, including other-technician mutations. | [test_procedure_operations.py](../tests/test_procedure_operations.py), native-grant/API matrix and direct-write tests; [test_build.py](../tests/test_build.py), `test_current_sql_assertions_and_six_real_login_permission_cases`. | Security/database integration |
| TC-022 | FR-07, FR-08 | Resolve real native identity and delegated service actor; attempt spoofing, inactive profiles, revoked policy/EXECUTE/delegation, and unsafe provisioning. | No asserted role/user grants authority; all independent permission gates are enforced; restricted provisioning preserves credentials/data and refuses conflicts. | [test_reference_identity.py](../tests/test_reference_identity.py); [test_service_provisioning.py](../tests/test_service_provisioning.py); [test_service_provisioning_policy.py](../tests/test_service_provisioning_policy.py); [api.integration.test.ts](../web/tests/api.integration.test.ts). | Security/unit/database/API integration |
| TC-023 | FR-07 | Authenticate via OIDC code/PKCE and Redis sessions; try invalid tokens, callback replay/state mismatch, expired/forged cookies, cross-origin writes, and logout replay. | Valid mapped employees sign in; invalid identity/origin/session fails closed; logout revokes the session and sensitive tokens/errors are not exposed. | [workflow-auth.test.ts](../web/tests/workflow-auth.test.ts), [oidc-routes.test.ts](../web/tests/oidc-routes.test.ts), [session-store.test.ts](../web/tests/session-store.test.ts), [session-ui.test.tsx](../web/tests/session-ui.test.tsx), [api.integration.test.ts](../web/tests/api.integration.test.ts). | Auth unit/component/API integration |
| TC-024 | FR-08 | Inspect operational audit and all 17 mirrored histories after creates/updates/deletes/no-ops; query filtered/cursor pages and attempt tampering. | Correct actor/session/UTC/action/key/old-new evidence is retained; initial unknown snapshot provenance stays unknown; logs are protected, no-ops do not invent versions, and private fields are redacted. | [test_temporal_history.py](../tests/test_temporal_history.py); [history.test.ts](../web/tests/history.test.ts), [metadata-audit.test.ts](../web/tests/metadata-audit.test.ts), [audit-grid-ui.test.tsx](../web/tests/audit-grid-ui.test.tsx), [temporal-trail.test.ts](../web/tests/temporal-trail.test.ts), [api.integration.test.ts](../web/tests/api.integration.test.ts). | Audit/database/API/component integration |
| TC-025 | FR-08, FR-20 | Inject business/history/logger failures, deadlocks, and timeouts; reconcile an unknown mutation outcome. | Original stable/native diagnostics survive cleanup; failed work leaves no success evidence or leaked contexts; rejection logging is best effort and an unknown commit requires reconciliation. | [test_error_handling.py](../tests/test_error_handling.py); [test_procedure_operations.py](../tests/test_procedure_operations.py), logger-fault/transaction tests; [workflow.test.ts](../web/tests/workflow.test.ts), unconfirmed output. | Fault/concurrency/database/API tests |
| TC-026 | FR-01–FR-20, installation prerequisite | Build from a clean disposable checkout using scoped accounts; inject assertion/SQL/input/preflight failures. | Fresh build passes 52 SQL assertions and the 282-object contract; errors stop later phases; unsafe input fails before destructive work; partial installations are retained for inspection. | [test_build.py](../tests/test_build.py), [test_build_accounts.py](../tests/test_build_accounts.py), [test_build_preflight.py](../tests/test_build_preflight.py), [test_demonstration.py](../tests/test_demonstration.py); [07_tests.sql](../sql/07_tests.sql). | Build/database integration |
| TC-027 | FR-07, FR-08; TDD source-version/build design | Validate live definitions read-only; detect missing/changed/extra/hidden objects and definers; reject retired upgrade options and unsafe reset/provisioning combinations. | Validation preserves all application/history/policy rows and grants; unsupported upgrades do not mutate data; security provisioning remains explicit and scoped. | [test_current_build_cli.py](../tests/test_current_build_cli.py), `test_removed_upgrade_options_refuse_before_connecting_or_changing_data`; [test_schema_validation.py](../tests/test_schema_validation.py); [test_security_provisioning.py](../tests/test_security_provisioning.py). | Contract/unit/database integration |

### GUI and browser workflows

| Test ID | FRD Requirement | Test Scenario | Expected Result | Automated Test Reference | Test Type |
| --- | --- | --- | --- | --- | --- |
| TC-028 | FR-02, FR-07, FR-08; GUI setup design | Plan/apply fresh GUI setup; verify metadata, exact grants/delegations, and refusal of occupied schemas/principals or failed stages. | Readiness is reported only after all setup checks; plan is read-only; reruns/collisions preserve existing data/credentials; authorized APIs work immediately. | [test_gui_setup.py](../tests/test_gui_setup.py), [test_gui_setup_policy.py](../tests/test_gui_setup_policy.py), [test_gui_metadata.py](../tests/test_gui_metadata.py), [gui-setup.integration.test.ts](../web/tests/gui-setup.integration.test.ts). | Provisioning/database/API integration |
| TC-029 | FR-01, FR-02, FR-03, FR-10, FR-11, FR-17 | Create/edit through metadata forms, customer-dependent vehicle lookups, validation, confirmation, and stale-action handling; interrupt a response/sign out. | Current metadata governs fields; one confirmed request is sent; returned record opens; invalid/stale requests fail; session end clears protected data; transport failure is shown as unconfirmed without automatic replay. | [appointment-create-ui.test.tsx](../web/tests/appointment-create-ui.test.tsx), [record-ui.test.tsx](../web/tests/record-ui.test.tsx), [maintenance.test.ts](../web/tests/maintenance.test.ts), [maintenance.spec.ts](../web/e2e/maintenance.spec.ts), [gui-setup.integration.test.ts](../web/tests/gui-setup.integration.test.ts). | Unit/component/browser/API integration |
| TC-030 | FR-02, FR-04, FR-06, FR-07, FR-08; GUI read design | Filter/sort/page operational and audit/history grids, resize/scroll, follow metric/record links, preserve bookmarks, and expire authorization. | SQL counts match filtered pages; stable tie-breaks/cursors avoid fabricated totals; viewport requests/DOM/cache stay bounded; drill-down preserves identifiers; revoked access clears cached rows. | [grid-search.test.ts](../web/tests/grid-search.test.ts), [grid-window.test.ts](../web/tests/grid-window.test.ts), [pagination.test.ts](../web/tests/pagination.test.ts), [filter-form-ui.test.tsx](../web/tests/filter-form-ui.test.tsx), [viewport.spec.ts](../web/e2e/viewport.spec.ts), [api.integration.test.ts](../web/tests/api.integration.test.ts). | Unit/component/browser/API integration |
| TC-031 | FR-03, FR-04, FR-07 | Open technician appointments/repairs/parts, assigned record details and recorded parts; try financial/audit pages, other work, and forged role hints. | Current policy controls navigation and rows/counts; assigned mutation limits and privacy projections hold; permitted business labels link to correct records. | [gui-permissions-ui.test.tsx](../web/tests/gui-permissions-ui.test.tsx), [gui-setup.integration.test.ts](../web/tests/gui-setup.integration.test.ts), [technician-workspace.spec.ts](../web/e2e/technician-workspace.spec.ts), [navigation.spec.ts](../web/e2e/navigation.spec.ts). | Role/component/browser/API integration |
| TC-032 | FR-01–FR-03, FR-07–FR-08, FR-10–FR-20 | Exercise employee workflows in the real browser against fresh production GUI setup, including prohibited role/procedure pairs, invalid fields, revoked delegation, stock failure, and repeated creates. | Authorized forms issue the exact protected CALL and commit attributed state; denials produce no unauthorized CALL/change; failed stock use rolls back. Replayed non-unique creates can create another record: no general API idempotency guarantee. | [workflow-browser.integration.test.ts](../web/tests/workflow-browser.integration.test.ts), [workflow audit evidence](workflow-audit.md); [workflow-audit.csv](workflow-audit.csv). | End-to-end browser/database/security |

### Warehouse, reporting, and performance

| Test ID | FRD Requirement | Test Scenario | Expected Result | Automated Test Reference | Test Type |
| --- | --- | --- | --- | --- | --- |
| TC-033 | FR-02, FR-06; appointment reporting extension | Refresh appointment counts, book a new appointment, refresh twice, replay rows, reconcile updates/deletes with full mode, and fail publication. | Counts follow 16 → 17 → 17 in the fixture; grain stays one row/AppointmentID; full mode reconciles source state; failed publication preserves the previous report and zero-new-row retry republishes. Default increment covers increasing-ID inserts only. | [test_warehouse_reporting.py](../tests/test_warehouse_reporting.py), `test_three_refresh_demo_and_publication_recovery`, full/empty/upsert tests. | DuckDB/MySQL ETL integration |
| TC-034 | FR-09; dimensional model extension | Load eligible invoice/repair/usage facts and conformed dimensions; exercise Unknown members, absent optional dates/hours, empty source, quarter/year edges, and leap day. | Fact grains/unique keys and relationships hold; only finalized invoices/completed repairs contribute; dates use documented roles; unknown region/optional data remain explicit and labor cost stays NULL. | [test_warehouse_model.py](../tests/test_warehouse_model.py), `test_current_model_preserves_appointments_reruns_exact_money_and_safe_joins`, `test_quarter_year_leap_boundaries_and_missing_optional_date`, empty-source test. | DuckDB transformation/unit tests |
| TC-035 | FR-09; quarterly financial reporting extension | Reconcile exact invoice amounts, captured parts cost/sales, labor hours, and independent quarterly aggregates; compare safe dimensional joins with an inflating raw fact join. | Source/warehouse/report counts and decimals match without tolerance or fan-out; invoice date and repair completion date control their own quarters; parts spread is not total profit or additional invoice revenue. | [test_warehouse_model.py](../tests/test_warehouse_model.py); [test_warehouse_sweeps.py](../tests/test_warehouse_sweeps.py), `test_initial_later_transitions_noop_publication_failure_retry_and_appointments`. | Reconciliation/unit/ETL integration |
| TC-036 | FR-09; full-load/source-isolation design | Repeat full loads, finalize an invoice during extraction, inject late reconciliation failure, and select incompatible/wrong-source files. | A single read-only ODS snapshot reconciles consistently; later commits appear next load; failure preserves prior facts/LoadState; source mismatch/drift refuses without data loss; appointment/unrelated tables survive. | [test_warehouse_model.py](../tests/test_warehouse_model.py), snapshot-isolation, late-failure, source/schema-refusal, and appointment-compatibility methods. | Snapshot/fault/ETL integration |
| TC-037 | FR-09; incremental financial sweep extension | Apply first/changed/no-change sweeps, late lower IDs, same-ID updates, eligibility/deletes, related dimensions, empty snapshots, full rebaseline, and checkpoint-write failure. | Facts, baseline, and revision commit atomically; unchanged sweep writes no business delta or revision; late-visible keys are not missed; failure restores the old checkpoint/facts. Extraction still scans the complete source projection. | [test_warehouse_sweeps.py](../tests/test_warehouse_sweeps.py), `WarehouseSweepTests`, including `test_failure_after_checkpoint_write_rolls_back_facts_baseline_and_revision`. | DuckDB incremental/fault tests |
| TC-038 | FR-09; financial publication extension | Publish changed/empty quarterly snapshots, inject MySQL insert failure, retry with zero source delta, and attempt stale/foreign publication. | MySQL readers retain an old or new complete snapshot; warehouse commit survives report failure; retry converges without duplicate groups; ownership/revision checks reject stale or unrelated writers. | [test_warehouse_sweeps.py](../tests/test_warehouse_sweeps.py), `FinancialSweepIntegrationTests`, publication recovery and empty/stale/foreign-writer tests. | Cross-engine recovery integration |
| TC-039 | FR-07; reporting installation extension | Install reporting in its authorized scope; refuse occupied targets/insecure secret files; add financial tables to appointment-only reporting. | No implicit reset or grant broadening; secrets stay private; additive financial installation preserves appointment rows/grants and refuses partial/repeated setup. | [test_reporting_setup.py](../tests/test_reporting_setup.py); [test_warehouse_sweeps.py](../tests/test_warehouse_sweeps.py), `test_additive_reporting_install_preserves_appointment_rows_and_grants`. | Setup/security/database integration |
| TC-040 | FR-02, FR-06, FR-08, FR-09; TDD performance design | Compare common-repair index plans, daily half-open range filters, and audit keyset/offset paging; assess current large-data GUI/ETL throughput separately. | Read-only examples preserve rows/definitions and return equivalent results. Capture plan/rows/timing with dataset/hardware; current-system capacity targets require a new approved benchmark and measured results. | [test_demonstration.py](../tests/test_demonstration.py), `test_performance_examples_are_read_only_and_preserve_schema_and_data`; [performance scripts/evidence](performance/README.md); [viewport.spec.ts](../web/e2e/viewport.spec.ts). Full-system scale test: planned supplement. | Query-plan/browser regression; planned load test |

## 5. Test Execution

### Prerequisites and safe automated commands

Commands below come from the checked-in README, package scripts, CI, and test
runners. Run Python commands from the repository root and npm commands from
`web/`. Install binaries/dependencies first; no installed project database, real
OIDC credentials, or production Redis is required by disposable suites. These
commands are instructions for later execution; they were not run for this task.

```bash
# Repository root: prepare dependencies if not already installed.
python3 -m venv .venv-warehouse
.venv-warehouse/bin/python -m pip install -r requirements-warehouse.txt

# Full Python discovery: unit tests plus disposable database/integration tests.
.venv-warehouse/bin/python -B -m unittest discover -s tests -v

# Optional focused runs; these overlap full discovery.
.venv-warehouse/bin/python -B -m unittest discover -s tests -p test_acceptance.py -v
.venv-warehouse/bin/python -B -m unittest discover -s tests -p test_acceptance_coverage.py -v
.venv-warehouse/bin/python -B -m unittest discover -s tests -p test_demonstration.py -v
.venv-warehouse/bin/python -B -m unittest discover -s tests -p 'test_warehouse*.py' -v
.venv-warehouse/bin/python -B -m unittest discover -s tests -p test_reporting_setup.py -v
```

If MySQL binaries are not discoverable, set `MYSQL_BIN` and `MYSQLD_BIN` to
their installed **executable paths**. They do not select a running database.
The SQL assertion suite runs inside fresh-build tests; it is not a separate live
database acceptance command.

```bash
# From web/: use the warehouse environment's Python for the Python-backed runners.
export PATH="$PWD/../.venv-warehouse/bin:$PATH"
npm ci
npm test
npm run test:integration
npm run test:gui-setup
npm run build
npx playwright install chromium
npm run test:browser
npm run test:audit
npm run test:dashboard
npm run typecheck
```

`npm test` excludes `*.integration.test.ts`. The four integration scripts each
select their intended suite and manage private services; invoking Vitest over
all integration files bypasses that lifecycle. Build before browser/audit tests
and TypeScript checks so the production app and generated route types exist.
CI uses `npx playwright install --with-deps chromium`; an installed Chrome can be
selected for browser suites with `VSM_BROWSER_CHANNEL=chrome`.
The [dashboard suite](../web/tests/dashboard-browser.integration.test.ts) uses
the fresh GUI setup, real OIDC/Redis/HTTPS APIs and ODS queries. It verifies date
selection, metric navigation, separate page/sort requests, SQL LIMITs, details,
zero results, and employee denials. See the [dashboard report](dashboard-drilldowns.md).
Unit tests are isolated; integration commands perform writes and fault injections
only on their private servers/files. Builds/tests may create local ignored caches,
build output, logs, and browser artifacts.

### Live checks and demonstrations outside the default run

`npm run test:db` explicitly loads configured service credentials/`.env.local`
and performs a live read-only connection/health check. It is **not** part of
disposable CI and was not run here. Likewise, `build.py --validate-only` and
the four SQL files linked by the [performance guide](performance/README.md)
require a deliberately selected database and are read-only checks, not fresh
workflow demonstrations.

The [installation guide](installation.md#demo-checklist-and-verification) owns
manual GUI/warehouse/reporting setup and demonstration commands. Rehearse them
on a separate private server with unused accounts, a new warehouse path, and the
same selected ODS as the GUI. Builds, `setup_gui.py`, `setup_reporting.py`,
`demo.py`, warehouse refresh/full loads/sweeps, and `--add-financials` write data
or definitions. They are not authorized for an existing operational database by
this plan. Native demo setup is an alternative to fresh GUI setup, not a preceding
step on the same server. No scheduled job is installed as part of testing.

### Recording execution

For a future run retain source SHA/dirty status, date, OS/tool versions, exact
command, fixture configuration, exit status, discovered/executed/pass/fail/skip
counts, and failure output with secrets removed. Link results to the applicable
TC IDs without renumbering them. Retain before/after reconciliation and failure
recovery evidence. The real audit generates `web/test-results/workflow-audit.json`
and `.csv`; build logs and browser artifacts supplement the console results.
No secrets, installed database dumps, or private SQL CALL logs belong in submission.

## 6. Acceptance Criteria

Testing is accepted when the following measurable conditions hold for the reviewed
source revision. Partial coverage or unexecuted criteria must remain visible.

1. All FR-01–FR-20 have reviewed evidence linked to TC IDs; representative normal,
   invalid, and relevant boundary paths behave as specified. FR-01 additionally
   shows insert/retrieve/update for at least three customers and three vehicles.
2. Required primary/foreign/unique/check/domain constraints and lifecycle guards
   reject every exercised invalid operation; permitted operations persist exactly
   the intended values and provenance.
3. Every role/procedure pair and relevant read scope has the expected allow/deny
   result. Unauthorized writes leave no business/success-history changes;
   revoked native permissions, role policy, and delegation each independently deny.
4. Scheduling races never commit overlapping active reservations for the same
   resource. Repair completion never produces negative stock or partial usage,
   stock, audit, or history; induced late failures restore the prior state.
5. Estimate/invoice line formulas and finalization totals match exactly; locked
   financial headers/lines remain unchanged after attempted modifications.
6. GUI forms validate current metadata, require applicable confirmation, prevent
   duplicate in-flight requests, and expose unconfirmed outcomes for reconciliation.
   Filtered/sorted page totals and drill-down targets are correct; viewport tests
   meet their bounded request/cache/DOM assertions; sign-out/denial clears data.
7. Audit/history evidence has the expected actor, UTC time, action, entity/key,
   relevant before/after values, and context; no-op/rollback paths invent no
   successful changes. Unknown snapshot provenance and redaction remain intact.
8. DuckDB fact counts/keys, relationships, date roles, and exact-decimal metrics
   reconcile to the same source snapshot with **zero difference**. Joining approved
   dimensions or combining independent aggregates does not inflate amounts.
9. Incremental financial sweeps capture exercised updates/deletes/late-visible
   keys; failed application preserves the previous facts/baseline/checkpoint.
   Repeats add no duplicate facts; unchanged sweeps do not advance revision.
   Appointment updates/deletes reconcile through its documented full mode.
10. Published MySQL groups/counts/amounts exactly match their DuckDB aggregate;
    publication failure preserves the prior report, and retry with no new source
    changes publishes the current complete snapshot without duplicate groups.
11. Full Python discovery, web unit/component, API integration, fresh GUI setup,
    browser rendering, and real-browser audit suites exit successfully with no
    unexplained failures/errors/skips. Fresh builds show **PASS 52** and
    **282-object verification**; production build and TypeScript checks succeed.
12. Every known material defect or scope discrepancy has an explicit disposition.
    Missing production/scale measurements cannot be replaced with historical
    timings or a blanket performance-pass statement.

## 7. Test Results

### Verification performed for this document

Repository inspection verified the suite structure/counts in Section 2, actual
test references, command definitions, and source-level coverage. Documentation
checks validate links, FRD identifiers, scenario IDs, and whitespace. These are
document/source checks only. **No new runtime pass/fail result is claimed.**

### Previously documented execution evidence

The following evidence is retained in the repository. Its dates, source context,
and scope matter; none establishes a fresh complete pass of the present baseline.

| Evidence source | Previously reported result | Qualification |
| --- | --- | --- |
| [TDD Section 13](tdd.md#13-test-plan-and-acceptance-criteria) | November 30, 2026 PR-readiness run: 308 Python tests, no failures/errors/skips, plus 52 SQL assertions. Earlier focused/full milestones are recorded separately. | Historical local execution; source inventory now contains 395 Python methods. No hosted CI pass is inferred. |
| [Warehouse model verification](warehouse-model.md#disposable-verification) and [sweep verification](warehouse-sweeps.md#disposable-verification) | December 5, 2026: 23 warehouse tests plus 5 reporting-setup tests reported passing. Initial reconciliation: 3 finalized invoices / 491.94; 7 completed repairs; 9 usages; parts cost 221.50 and sales 526.84. | Recorded private fixtures and exact monetary values, not measurements of an installed/current database. |
| [Sweep recovery evidence](warehouse-sweeps.md#disposable-verification) | Later eligible changes produced invoice value 612.90, cost 230.50, sales 546.82; publication failure retained the old report, and zero-delta retry published 614.13 invoice value. | Demonstrates staged snapshot/recovery behavior; no distributed cross-engine transaction is claimed. |
| [Employee workflow audit](workflow-audit.md#automated-validation), December 6, 2026 | Reported: real audit 169, API/OIDC 151, GUI setup 28, unit/component 831, mocked-transport browser 17, native procedure 49, lifecycle 46; build/TypeScript passed. The retained [CSV](workflow-audit.csv) has 110 measured workflow rows. | Feature-branch local evidence. Runtime parameterization and suite overlap prevent summing these into unique coverage. CSV rows and test-run counts measure different things. |
| [Appointment verification](warehouse-reporting.md#verification) | December 5 private installation rehearsal: reporting counts 16 → 17 → 17; reruns/collisions refused safely; GUI service matched the selected ODS/socket. | Booking procedure/service configuration were exercised; this report explicitly does not establish a real external-provider login or Power BI connection. |
| [Performance evidence](performance/README.md#retained-measurement-evidence) | Retained query-plan/timing output, including synthetic common-repair scale measurements. | Earlier schema/workload/hardware observations; not current-system throughput, current ETL scale, or a performance acceptance pass. |

### Manual demonstrations, pending work, and failures

The [native SQL demonstration](../sql/demo.sql) and [installation checklist](installation.md#demo-checklist-and-verification)
define reproducible demonstrations, but a checklist's existence is not evidence
that it was performed. Existing manual/private-server observations are attributed
above. A current FR-01 three-record acceptance demonstration, external OIDC/proxy
deployment checks, actual Power BI import/refresh, and current large-dataset
benchmark results remain unverified here.

No new test failure was observed because runtime suites were not executed. The
December 6 audit documents an advisor estimate-approval denial previously returning
409 rather than 403, corrected and reported passing on rerun. It also verifies
the continuing limitation that replaying a non-unique customer CREATE can insert
another customer. Do not describe that API as universally idempotent. Known
documentation mismatches and coverage limitations follow.

## 8. Coverage Gaps

### Requirement assessment

**No FR-01–FR-20 requirement is entirely without a corresponding automated test
group.** Section 4 evaluates each requirement through representative cases, but
these specific acceptance gaps remain:

| Requirement / area | Existing evidence and remaining gap | Planned verification / case |
| --- | --- | --- |
| FR-01, literal acceptance volume | Native and GUI tests create/read/update customer and vehicle fields, but the reviewed representative tests do not demonstrate one explicit acceptance sequence inserting, retrieving, and updating at least three of each. Seed counts alone do not prove that sequence. | Retain three complete customer/vehicle examples on a disposable setup; TC-001. |
| FR-04, report-level parts detail | The native selected-vehicle report test completes a repair without parts and checks included/excluded repair IDs. Other tests verify completion usage/captured prices and GUI parts details; those do not explicitly assert the selected history report's part name/quantity after a new parts-consuming completion. | Add a future integration assertion/manual capture of history rows for a vehicle with multiple parts; TC-009, TC-018. |
| FR-15, descendant ownership interpretation | Booking rejects wrong ownership; appointment vehicle identity and descendant parent provenance are protected. Estimates/repairs/invoices derive vehicle/customer context from AppointmentID rather than accepting independent customer/vehicle fields. | Review that interpretation against the FRD wording; do not invent separate input validators. Retain rejection/provenance evidence across the chain; TC-002, TC-004, TC-015–TC-016. |
| FR-07, deployed authentication | Private OIDC/Redis/browser tests cover real protocol/session/permission behavior. External provider tenant configuration, TLS proxy/cookie behavior, production Redis ACLs, and existing installation permissions are outside that fixture. | Manual deployment smoke test in an approved environment; TC-021–TC-023, TC-032. |
| FR-08, rejected attempts | Successful changes have transactional audit/history tests. Rejected-attempt logging is best effort; logger failure or an uncertain outcome cannot guarantee a durable rejection entry. | Retain explicit logger-fault and reconciliation evidence; TC-024–TC-025. Do not promise autonomous rejection logging. |
| FR-20 / UC-02 | Normal repair/usage/stock/audit/history completion is atomic. Appointment completion is a separate call after unfinished-repair checks; the manager's explicit override consumes no parts. | Demonstrate both boundaries and obtain review of the UC-02 wording; TC-009–TC-013. |

### Integration, reporting, and scale limitations

| Area | Coverage boundary and remaining work |
| --- | --- |
| Whole pipeline | Native/API/browser workflows and warehouse/reporting integration are strong separate layers. No single real-browser test was found that books/completes/finalizes through the GUI, refreshes both pipelines, and verifies a real BI consumer end to end. The appointment ETL fixture uses the same protected booking procedure, not a browser. A combined disposable rehearsal remains useful. |
| Appointment incremental refresh | Default `AppointmentID > watermark` extraction misses updates/deletes and can miss lower IDs committed after higher IDs. Existing tests demonstrate older-ID status invisibility and full reconciliation. This is a documented implementation limit, not reliable CDC; use `--full` for complete appointment reconciliation. |
| Financial sweeps | Full-source read-only snapshots with incremental warehouse application cover late-visible keys, updates/deletes, no-op runs, rollback, and publication recovery. O(source size) scanning/in-memory transformation, lost commit acknowledgments, process termination at every boundary, overlapping writers, and sustained scheduling need broader workload/failure testing. Existing late-key fixtures are not exhaustive real multi-transaction commit-order tests. |
| Financial reporting privileges | Restricted reader/publisher/BI identities are explicitly tested in the appointment pipeline, and dimensional extraction uses column-restricted ODS reads. The financial end-to-end fixture publishes with the scoped developer. A dedicated least-privilege financial publisher and BI account need their own integration demonstration. |
| Geography and labor expense | Unknown region and NULL actual labor cost are tested. No geographic mapping, labor pay-rate/expense source, region assignment workflow, or actual-profit calculation exists. Testing genuine regional totals or labor expense awaits an approved data/model addition; these are source/feature gaps, not failed current functionality. |
| Accounting semantics | Invoice value is finalized header value by InvoiceDate; parts activity uses completed repair dates and captured prices. No payment ledger, tax/discount breakdown, currency metadata, invoice-to-usage allocation, or overhead supports cash/profit claims. Cross-engine publication is recoverable but not atomic with ODS/DuckDB. |
| Large datasets and performance | Mocked browser fixtures test bounded viewport behavior, and historical outputs include millions of synthetic repairs. Current native guards, full GUI/API writes, audit growth, complete ETL memory/runtime, and multi-user throughput lack a current representative load benchmark and approved latency/capacity thresholds. Rehearse on disposable datasets, recording hardware, distributions, plans, memory, duration, concurrency, and reconciliation. |
| Manual usability and external tooling | Keyboard/focus/accessibility, supported browser/device combinations, external provider deployment, real Power BI connectivity, and OS scheduler operation require explicit manual evidence. Playwright Chromium and private OIDC tests do not certify these environments. |
| Migrations/recovery | Current ODS builds are fresh-only with read-only validation; retired upgrade options are rejected. Warehouse loaders refuse incompatible models rather than automatically migrating them. Reporting `--add-financials` has additive preservation coverage. No general production upgrade/downgrade or backup-restore certification is implied. |

### Documentation and implementation discrepancies

These observations are review findings, not instructions to modify the FRD/TDD in
this task:

- TDD Section 4 retains single-schema/UI-outside-scope language, while current
  installation, code, and tests include the GUI, DuckDB, and separate reporting
  schema. This plan tests the implemented extensions and uses their technical
  guides without inventing new FRD IDs.
- TDD Section 10's paragraph following the typed-interface table describes Manager
  `sp_SetRepairStatus(..., 'Completed', ...)`. Its explicit override design,
  implementation, and tests forbid generic completion and require
  `sp_CompleteRepair` or reasoned `sp_OverrideRepairCompletion` instead.
- FR-11's original role list includes Service Advisors, but the FRD's current
  procedure clarification and native/API tests allow advisors to read parts and
  reserve inventory writes for Managers. Broad original role descriptions must
  be read with that clarification.
- The FRD still includes direct INSERT/UPDATE examples and time-slot phrasing;
  current application rights require procedures, and scheduling uses interval
  overlap with explicit duration/back-to-back behavior. The FRD's final procedure
  clarification and current TDD/tests establish those execution boundaries.
- TDD Section 13 says 322 tests and lists 12 schema-validation tests; static
  inspection now finds 395 Python methods and 14 in `test_schema_validation.py`.
  Its fixture table says 219 IndicatorValue rows, whereas current
  `07_tests.sql` asserts **448**. Earlier GUI setup evidence reports 120 catalog
  rows/7 EXECUTEs/10 delegations; December 6 evidence reports **349 GUI catalog
  rows/33 EXECUTEs/57 delegations**. These are historical snapshots, not current
  acceptance constants to copy into new tests.

The TC identifiers remain stable for a later requirements traceability matrix.
This document groups coverage and gaps; it does not create that separate deliverable.

## 9. References

- Requirements/design: [FRD](FRD.md), [TDD](tdd.md), [ODS ERD](erd.md),
  [warehouse ERD](warehouse-erd.md), [installation guide](installation.md).
- SQL implementation: [schema/constraints](../sql/01_schema.sql),
  [indexes](../sql/02_indexes.sql), [reports/views](../sql/03_views_reports.sql),
  [procedures](../sql/04_procedures.sql), [triggers](../sql/05_triggers_roles.sql),
  [fixtures](../sql/06_sample_data.sql), [assertions](../sql/07_tests.sql),
  [security](../sql/08_application_security.sql), [build manifest](../sql/build.sql).
- Build/security contracts: [builder](../scripts/build.py),
  [schema validator](../scripts/schema_validation.py), [accounts](build-accounts.md),
  [procedure operations](procedure-operations.md), [reference/identity](reference-and-identity.md),
  [error handling](error-handling.md), [temporal history](temporal-audit.md).
- Test execution: [README tests/CI](../README.md#tests-and-ci),
  [CI workflow](../.github/workflows/database-ci.yml), [Python suites](../tests),
  [acceptance replacement map](../tests/acceptance_coverage.json),
  [web testing instructions](../web/README.md#development-and-testing),
  [package commands](../web/package.json), [web tests](../web/tests),
  [browser specs](../web/e2e), [Playwright configuration](../web/playwright.config.ts).
- GUI/authentication: [GUI operations](gui-operations.md), [metadata](gui-metadata.md),
  [API](web-api.md), [authentication](web-authentication.md),
  [workflow audit report](workflow-audit.md), [retained workflow evidence](workflow-audit.csv).
- Warehouse/reporting: [model/metrics](warehouse-model.md), [sweeps/recovery](warehouse-sweeps.md),
  [appointment prototype](warehouse-reporting.md), [DuckDB schema](../sql/warehouse/schema.sql),
  [transformations](../sql/warehouse/load.sql), [sweep state](../sql/warehouse/sweep_state.sql),
  [reporting setup](../sql/reporting/setup.sql), [financial schema](../sql/reporting/financial.sql),
  [appointment reporting query](../sql/reporting/power_bi_pull.sql),
  [financial reporting query](../sql/reporting/financial_power_bi_pull.sql).
- Performance: [method and retained evidence](performance/README.md).
