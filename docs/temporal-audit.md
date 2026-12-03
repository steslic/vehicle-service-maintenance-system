# Temporal history and audit trail

The current SQL preserves successful row versions separately from the append-only
`AuditLog`. Source definitions are [01_schema.sql](../sql/01_schema.sql),
[indexes](../sql/02_indexes.sql), [views](../sql/03_views_reports.sql),
[procedures](../sql/04_procedures.sql), [triggers](../sql/05_triggers_roles.sql),
and [initial fixtures/snapshots](../sql/06_sample_data.sql).

## Coverage and objects

Every ordinary source column retains its SQL type and collation in a corresponding
`<Table>History` table. Generated source columns are captured as ordinary values.

| Category | Source tables |
| --- | --- |
| Master data | Customer, Vehicle, Technician, Part, UserAccount |
| Transactions | ServiceAppointment, Repair, RepairEstimate, EstimateLineItem, Invoice, InvoiceLineItem, PartsUsage |
| Reference/security policy | IndicatorValue, UserRolePolicy, DatabasePrincipal, RoleProcedurePermission, PrincipalDelegation |

These 17 histories plus `TemporalEvent` and `TemporalWriteContext` are 19 of the
41 current tables. The three workflow-policy tables introduced in steps 1–2
have no mirrored histories. Steps 3 and 4A–4C read them for appointment, repair,
estimate, and invoice status transitions.
Three source triggers per entity, three protection triggers per history, and
three event protections give 105 temporal triggers within the total
187. `OperationContext` carries procedure authority; `TemporalWriteContext`
authorizes trigger maintenance. Neither is a business-history source. AuditLog
is not recursively versioned, and native MySQL accounts/grants are outside this
schema. The writer is `sp_BeginTemporalEvent`; the public reader is
`sp_ListAuditTrail`.

## Versions, validity, and initialization

History adds a surrogate HistoryID; per-key HistoryVersion; valid-from/to and
observation UTC times; Snapshot/Insert/Update origin; opening and closing actor,
session, reason, and context; event links; and generated HistoryIsCurrent.
Times use DATETIME(6). See file 01 for every column and constraint.

Fresh builds load fixtures and one observed Snapshot per existing mirrored row
before installing the final triggers. The snapshot has HistoryVersion=1 and an
observation time. Its prior valid-from time, responsible actor/session/context,
and opening event are unknown and remain NULL. Initialization invents neither
prior changes nor temporal events. These row versions describe business records;
source versions are tracked separately by [Git](../README.md#source-versions-with-git).

For changes after deployment:

1. INSERT creates version 1, or the next version when a deleted key is reused.
2. UPDATE locks the current history row, closes it at the new event time, and inserts its successor with the same boundary. Byte-sensitive comparisons capture case-only string changes and NULL changes. A no-op creates neither a version nor an event.
3. DELETE closes the current version, records its closing person/system/context/time, and retains the mirrored values. There is no replacement current version for a deleted record.

Current locking reads, source InnoDB row locks, a unique `(source key, HistoryVersion)` index, and a unique `(source key, HistoryIsCurrent)` index serialize updates and prevent duplicate current versions. If history is missing, the business mutation fails instead of silently reconstructing it. The internal clock resets caller `SET timestamp` overrides and uses UTC independently of caller time zone. If database clock resolution or a backward clock adjustment would yield a non-increasing boundary, the boundary advances one microsecond beyond the previous known boundary, including across key reuse. These are database-derived logical event times, not caller timestamps or transaction commit timestamps.

For known state at a point in time, use observation time as the earliest known bound for Snapshot rows:

```sql
SELECT * FROM CustomerHistory
WHERE CustomerID = 1
  AND COALESCE(HistoryValidFrom, HistoryRecordedAt) <= '2026-12-01 12:00:00.000000'
  AND (HistoryValidTo IS NULL OR HistoryValidTo > '2026-12-01 12:00:00.000000');
```

This query makes no claim about state before the first observation.

## Identity, atomicity, and protection

Ordinary people and service calls use `sp_ActorForWrite` and protected `OperationContext`, defined in [sql/04_procedures.sql](../sql/04_procedures.sql) and [sql/01_schema.sql](../sql/01_schema.sql). History records `USER()` separately from the verified person. Service delegation remains bounded by person/operation permissions. Caller `@app_user_id`, `@context_id`, and timestamp overrides cannot manufacture attribution. See [reference values and session identity](reference-and-identity.md).

The exact local physical maintenance logins `vsm_developer@localhost` and `vsm_admin@localhost` may change master/reference/security metadata under their existing native privileges. Their history has NULL person and actual system login; a supplied person/context variable is ignored. This is explicit system-only maintenance attribution, not the old fallback allowing any unregistered login to impersonate a person. Other unregistered accounts fail identity validation even if accidentally granted source-table DML. These maintenance identities are not application logins.

`TemporalWriteContext` is a short-lived, per-connection/entity authorization row written inside the business trigger. History INSERT and closing UPDATE require this protected row; history DELETE always fails. Event UPDATE/DELETE always fail, and event INSERT also requires the protected maintenance context. No application role receives DML on histories, the event directory, or write context, or EXECUTE on the internal writer. Tests also grant history DML accidentally and verify that the guards still reject direct writes. Never grant application access to the protected context or internal writer.

The context, event, business row, and history changes all use InnoDB and the same statement/transaction. Temporal writer helpers never commit or start a transaction. A trigger failure rolls back the business statement's writes, including its temporal writes; rollback of a public procedure's owned business transaction also rolls back its history. The protected context is removed before a successful statement completes and cannot remain committed after normal trigger execution. See [MySQL trigger transaction behavior](https://dev.mysql.com/doc/refman/26.10/en/trigger-syntax.html).

Public business handlers capture original diagnostics, attempt rollback and a structured `Rejected` AuditLog write, and use bare `RESIGNAL`. Rejection logging is an attempt, not a durability guarantee: logger/storage failures and connection loss can prevent a row, and unknown commit outcomes require reconciliation. The audit reader's protected cleanup also preserves the original exception. History protection uses `VSM_HISTORY_WRITE_DENIED` (52008), missing-current-history failures use `VSM_HISTORY_INCONSISTENT` (59001), and invalid audit filters use `VSM_INVALID_AUDIT_QUERY` (51009). Native errors such as deadlocks retain their original diagnostics. See [standardized error handling](error-handling.md) for all classes, caller actions, rollback-outcome meanings, and remaining transaction-ownership limitations.

Native application roles have no history/event/context writes or internal-writer
EXECUTE. Optional file-08 provisioning grants the manager the audit view/reader;
fresh builds refuse existing fixture principals rather than changing their grants.
All schema objects remain developer-defined; account/role administration stays on
the separate admin connection. A trusted schema owner can still drop guards or
truncate tables with DDL; this is not cryptographic tamper resistance.

## Denormalized read interface and pagination

`TemporalEvent` is a compact global event directory: event ID, entity/key, operation, changed attribute names, verified actor/system/context/time, and reason. It stores no before/after row payloads. `vw_AuditTrail` in [sql/03_views_reports.sql](../sql/03_views_reports.sql) obtains those payloads from opening/closing history rows, producing one row per successful event even when several attributes changed. Inserts have NULL PreviousValue; deletes have NULL NewValue. The paginated read procedure is defined in [sql/04_procedures.sql](../sql/04_procedures.sql).

The view and reader expose EventID, EntityType, RecordIdentifier, OperationType, ChangedAttributes, PreviousValue, NewValue, ResponsibleUserID, SessionAccount, EventTimestamp, ContextID, and Reason. Identifiers are canonical JSON primary-key objects, including composite keys; updates use the resulting key, deletes the old key. A primary-key rename is visible in the before/after payloads and closes the old key's current history. Queries spanning a rename should consider both keys.

```sql
-- Run as a manager with native audit-reader permissions, or the schema owner.
CALL sp_ListAuditTrail(
    'Part', JSON_OBJECT('PartID', 1), NULL,
    NULL, NULL, NULL, 50
);

-- Next page: use the smallest EventID returned on the preceding page.
CALL sp_ListAuditTrail('Part', JSON_OBJECT('PartID', 1), NULL,
                      NULL, NULL, 123, 50);

-- Filter by responsible person and UTC date range [from, to).
CALL sp_ListAuditTrail(NULL, NULL, 2,
    '2026-11-01 00:00:00', '2026-12-01 00:00:00', NULL, 50);
```

The parameters are entity, JSON record key, responsible person ID, inclusive UTC from, exclusive UTC to, exclusive before-EventID cursor, and page size (1–200). NULL omits a filter. The reader rejects unknown entities, invalid sizes, and reversed/empty date ranges. NULL person means no person filter, including system-only events; direct view queries can explicitly filter `ResponsibleUserID IS NULL`.

Ordering is deterministic `EventID DESC`, using an exclusive cursor rather than OFFSET. The reader first selects at most 200 indexed event IDs into a private temporary page, then fetches the corresponding old/new payloads through indexed history links for each entity. It does not materialize or sort the entire UNION view to serve a page. The temporary tables are removed on success and error, and the reader does not commit a caller's transaction. For a consistent multi-page export under concurrent commits, the caller can keep an InnoDB consistent-read transaction around all page calls; moving independent reads are not a commit-ordered snapshot, and rolled-back event IDs may leave gaps.

Each history table has six indexes: HistoryID PK, unique start/end event links, unique current and record/version keys, and validity bounds. The event directory has its EventID PK plus `(EntityType, RecordHash, EventID)`, `(EntityType, EventID)`, `(ResponsibleUserID, EventID)`, and `(EventTimestamp, EventID)` indexes. The protected context has a connection/entity PK. This is **108 temporal persistent indexes** (17 × 6 + 5 + 1), a subset of the complete schema's indexes. Their current primary-key definitions are in file 01 and secondary-key definitions in file 02. The record hash indexes long composite JSON keys, while equality also compares the complete identifier to avoid treating a hash match as identity.

Storage grows with every real change: one closed old version, one new mirrored row, and one small event-directory row for an update. Extra indexes and trigger work add write overhead. The regression suite checks indexed pagination over 300 generated events and concurrent writers; this is functional/index evidence, not a production-scale benchmark or retention policy. Use the paginated procedure for application reads; broad ad hoc scans of the full UNION view can be expensive.

The shared web service uses `sp_ListAuditTrailForActor`, which checks the requesting
person through `sp_ResolveActor`, current Manager role and exact service delegation
before calling the unchanged reader. Native manager access remains intact.
`/api/audit-trail` uses EventID cursors and reviewed projections; `/api/history`
remains the version/snapshot interface and `/api/audit` the operational log. See
[installation and permissions](audit-reader-service-design.md).

## Estimate financial protection

Approved Estimate Protection seals estimate amounts and line items in Approved, Rejected, Expired, and
Finalized states. Rejected edits roll back business rows, success audit, and
history together; public procedures attempt their existing separate rejection
record. Raw SQL denials add no synthetic success event. Approval validates totals
before writing its version; approved finalization preserves finances and approval
attribution while recording the status change. Matching decision/header no-ops
before Finalized add no success history; permitted nonfinancial date corrections
still produce a normal attributed version. See [Approved Estimate Protection](procedure-operations.md#approved-estimate-protection).

## Scheduling concurrency

Booking and rescheduling retain their verified actor and protected call context.
Rescheduling now takes vehicle and ordered technician locks before appointment
rows, validates overlap with current reads, and writes its business row, success
audit, event, and history version in one transaction. No-ops add no success event;
late validation/history failures roll everything back, with the existing separate
best-effort public rejection record. Native resource-lock timeout diagnostics
retain appointment/person attribution. Raw booking and schedule changes now fail
without protected procedure context, including accidental direct-write grants;
they produce no synthetic success history. See [scheduling concurrency](procedure-operations.md#scheduling-concurrency).

## Repair and financial concurrency

Completion takes scheduling resources before the appointment and repair, then
stock by ascending PartID. Current locked stock rows supply both validation and
captured usage prices. Closure and approval/finalization use current locking
reads of repairs/lines; older snapshots cannot manufacture a successful close or
financial seal. Invoice line update/delete lock the header before the line and
recheck existence, preserving parent-error/audit-ID precedence. Usage, deductions,
state changes, success audits, temporal events, and versions remain atomic.
Existing rejection handlers preserve native diagnostics and do not invent success
history on failure. Direct repair/usage creation requires protected procedures.
See [repair and financial concurrency](procedure-operations.md#repair-and-financial-concurrency).

## Manager Repair Override

W4 uses `sp_OverrideRepairCompletion` to record a verified manager's mandatory
reason in protected OperationContext, without stock or usage changes. Generic
repair status completion is denied for every role. The existing Complete audit
record adds Reason and CompletionMode=`Manager Override`; the same reason appears
in TemporalEvent.Reason, the new RepairHistory.HistoryReason, and the old version's
HistoryCloseReason. Manager/session/context identity correlates all three forms
of evidence, while CompletedByTechnicianID retains the actual appointment assignment.

The reason comes from protected procedure context, not caller session variables.
The new procedure validates both current In Progress states under the existing
resource/parent/repair locks. Success commits state, audit, and history together;
late failures roll back all of them and clear the transient reason. Ordinary
repair changes still have NULL reasons and no override marker, including subsequent
normal completion on the same session. Historical unreasoned completions are not
rewritten. See [Manager Repair Override](procedure-operations.md#w4-manager-repair-override).

## Operational log and remaining limits

AuditLog preserves successful operational events and attempted public-procedure
rejections with numeric diagnostics. Master/reference/security changes have mirrored
temporal evidence rather than duplicate generic success events. Inventory adjustment
reasons are retained in the relevant generic and temporal records. Stale reasons
do not attach to unrelated price-only changes.

The temporal view contains successful changes only. Initial snapshots and rejected
requests are not invented success events; generic evidence remains independently
queryable in AuditLog. Rejection logging is best effort, and direct SQL/privilege
rejections, native account/grant operations, and trusted-owner DDL do not form a
complete server security audit. Retention/archival, tamper-evident external storage,
GUI/warehouse integration, and transaction/rejection-durability redesign are separate
work. Procedure-only business mutations are already implemented.

## Verification

```bash
python3 -B -m unittest discover -s tests -p test_temporal_history.py -v
python3 -B -m unittest discover -s tests -v
```

[Temporal tests](../tests/test_temporal_history.py) validate mirrored columns,
initial snapshots, all 17 source tables, opening/closing attribution, case-sensitive
changes, no-ops, deleted-key reuse, real UTC clocks, service delegation, system-only
maintenance, accidental-grant defenses, rollback, concurrent writers, and indexed
pagination over 300 generated events. [Current metadata](../tests/temporal_contract.py)
is test expectation data and generates no SQL. Full-build tests check schema
fingerprints and reproducible fixture/native JSON values, while read-only validation
and refused rebuild tests preserve every current row. All test databases and
credentials are private and disposable.
