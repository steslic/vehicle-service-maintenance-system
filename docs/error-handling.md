# Standardized database errors

Clients use MySQL error numbers and SQLSTATE, not human-readable message matching.
The 38 stable application identifiers and meaningful native exceptions are defined
by [04_procedures.sql](../sql/04_procedures.sql) and
[05_triggers_roles.sql](../sql/05_triggers_roles.sql). Current business interfaces
are listed in [the procedure catalog](procedure-operations.md).

## Current sources and installation

File 04 contains classifiers, public handlers, protected diagnostic writers,
`sp_TryRecordRejectedDiagnostic`, the compatibility writer
`sp_RecordRejectedAttempt`, and audit-reader cleanup. File 05 raises stable
MYSQL_ERRNO values from validation, authorization, provenance, and history guards.
File 01 owns the audit columns. [Fresh installation](../README.md#fresh-installation)
loads these current definitions once and runs all 50 SQL assertions.
[Read-only validation](../README.md#read-only-schema-validation) does not run
error-producing business tests or rewrite application data.

## Classification and caller actions

| Class | Meaning | Expected caller action |
| --- | --- | --- |
| `validation` | Invalid input, domain membership, or business data | Correct the input; do not retry unchanged input. |
| `forbidden` | Identity, entitlement, native privilege, or protected-write failure | Stop; authenticate/authorize correctly. Do not retry unchanged credentials or forge attribution. |
| `not_found` | Required business record absent | Refresh the record selection and tell the user what is missing. |
| `conflict` | Scheduling, lifecycle, financial, or related-state conflict | Refresh current business state and resolve the conflict before resubmitting. |
| `retryable` | Native deadlock or lock timeout | Retry the entire transaction only after confirmed full rollback and within the retry budget. |
| `warning` | Completed operation with a nonfatal condition | Accept the completed result and retain/display the warning; do not replay successful writes. |
| `critical` | Unexpected failure or inconsistent internal state | Stop and report the original diagnostics for investigation. Unknown transaction outcomes require reconciliation. |

The three deterministic `NO SQL` functions in [sql/04_procedures.sql](../sql/04_procedures.sql) are:

```sql
SELECT fn_ApplicationErrorID(51001);                 -- VSM_INVALID_APPOINTMENT
SELECT fn_ErrorClass(51001, '45000', FALSE);          -- validation
SELECT fn_ErrorCallerAction(1213, '40001', FALSE,
                           'rolled_back', 1);      -- retry_transaction
```

`fn_ApplicationErrorID(number)` returns NULL for native/unrecognized numbers. `fn_ErrorClass(number, sqlstate, is_warning)` classifies by explicit number/state/severity. Both missing inputs, or normal success 0/00000 without a warning, produce NULL rather than an invented failure. Unknown failures default to `critical`. `fn_ErrorCallerAction(number, sqlstate, is_warning, outcome, attempt)` is a conservative decision helper; it does not execute or retry a business operation.

These are developer/authorized diagnostic interfaces. Existing application roles receive no new function EXECUTE privileges. A future application adapter can implement the same published numeric contract locally; it should not need another database request after connection loss. Diagnostic functions and internal writers remain protected by the existing native privilege model.

## Stable identifiers

Fatal application errors use SQLSTATE `45000` with an explicit `MYSQL_ERRNO`. Numeric allocations are permanent. Multiple sites enforcing the same invariant share an identifier. Explanatory text may change or be localized without changing the wire contract.

| Number | Identifier | Class |
| --- | --- | --- |
| 51001 | `VSM_INVALID_APPOINTMENT` | validation |
| 51002 | `VSM_INVALID_INDICATOR` | validation |
| 51003 | `VSM_UNKNOWN_INDICATOR` | validation |
| 51004 | `VSM_REQUIRED_FIELD` | validation |
| 51005 | `VSM_INVALID_PROFILE` | validation |
| 51006 | `VSM_INVALID_PARTS_DOCUMENT` | validation |
| 51007 | `VSM_INVALID_PART_ITEM` | validation |
| 51008 | `VSM_PREMATURE_PROVENANCE` | validation |
| 51009 | `VSM_INVALID_AUDIT_QUERY` | validation |
| 51010 | `VSM_INVENTORY_REASON_REQUIRED` | validation |
| 52001 | `VSM_UNREGISTERED_SESSION` | forbidden |
| 52002 | `VSM_ACTOR_MISMATCH` | forbidden |
| 52003 | `VSM_LOGIN_MAPPING_MISMATCH` | forbidden |
| 52004 | `VSM_DELEGATION_DENIED` | forbidden |
| 52005 | `VSM_ACTOR_INACTIVE` | forbidden |
| 52006 | `VSM_OPERATION_DENIED` | forbidden |
| 52007 | `VSM_PROVENANCE_IMMUTABLE` | forbidden |
| 52008 | `VSM_HISTORY_WRITE_DENIED` | forbidden |
| 52009 | `VSM_AUDIT_IMMUTABLE` | forbidden |
| 52010 | `VSM_COMPLETION_ENTRY_REQUIRED` | forbidden |
| 53001 | `VSM_REPAIR_NOT_FOUND` | not_found |
| 53002 | `VSM_VEHICLE_NOT_FOUND` | not_found |
| 53003 | `VSM_TECHNICIAN_NOT_FOUND` | not_found |
| 53004 | `VSM_PART_NOT_FOUND` | not_found |
| 53005 | `VSM_CUSTOMER_NOT_FOUND` | not_found |
| 53006 | `VSM_USER_NOT_FOUND` | not_found |
| 53007 | `VSM_RECORD_NOT_FOUND` | not_found |
| 54001 | `VSM_SCHEDULE_CONFLICT` | conflict |
| 54002 | `VSM_INVALID_TRANSITION` | conflict |
| 54003 | `VSM_FINAL_STATE_IMMUTABLE` | conflict |
| 54004 | `VSM_INSUFFICIENT_STOCK` | conflict |
| 54005 | `VSM_RELATED_STATE_CONFLICT` | conflict |
| 54006 | `VSM_ROLE_POLICY_CONFLICT` | conflict |
| 54007 | `VSM_FINANCIAL_TOTAL_CONFLICT` | conflict |
| 55001 | `VSM_NOTICE` | warning |
| 59001 | `VSM_HISTORY_INCONSISTENT` | critical |
| 59002 | `VSM_PARENT_INCONSISTENT` | critical |
| 59003 | `VSM_PRINCIPAL_INCONSISTENT` | critical |

`VSM_NOTICE` reserves a consistent nonfatal protocol using SQLSTATE `01000`. The current interfaces introduce no automatic business warning; a test-only procedure demonstrates a continuing warning handler. Future nonfatal notices must use a warning SQLSTATE and be treated as warnings by the client.

Native classifications include:

| Native numbers/state | Class |
| --- | --- |
| 1213 / 40001; 1205 / HY000 | retryable |
| 1044, 1045, 1142, 1143, 1227, 1370, 1698, 3118 | forbidden |
| 1062, 1169, 1451 | conflict |
| 1048, 1264, 1265, 1292, 1364, 1452, 3140, 3141, 3143, 3146, 3819; SQLSTATE class 22 or 23 | validation |
| Explicit warning severity or SQLSTATE class 01 | warning |
| Other failures | critical |

Explicit warning severity takes precedence. Some native conditions, such as 1292/22007, can be a warning or a fatal strict-mode error. Supply the connector's condition severity, a `SQLWARNING` handler result, or `SHOW WARNINGS` Level; do not infer severity solely from a numeric code or assume every warning uses SQLSTATE 01. Inspect warnings immediately after the operation, before another statement replaces their diagnostics. Native number/state/message are never rewritten to fit the classification.

## Rejection diagnostics and propagation

The current `AuditLog` in [01_schema.sql](../sql/01_schema.sql) includes six nullable diagnostic columns:

| Column | Type | Meaning |
| --- | --- | --- |
| `ApplicationErrorID` | VARCHAR(64) | Stable symbolic identifier; NULL for native/unknown errors. |
| `ErrorClass` | VARCHAR(16) | Classification of the captured failure. |
| `ErrorSQLSTATE` | CHAR(5) | Original returned SQLSTATE. |
| `ErrorNumber` | INT | Original MYSQL_ERRNO. |
| `ErrorMessage` | TEXT | Original MESSAGE_TEXT, without a generic replacement. |
| `TransactionOutcome` | VARCHAR(16) | `rolled_back`, `not_started`, or `unknown` as observed by the public handler. |

Fresh installations preserve the fictional fixture audit records' unknown diagnostics rather than inventing them. Historical diagnostic values are never inferred from old message strings. Existing AuditLog JSON, temporal histories, event records, and person/session attribution remain intact.

In [sql/04_procedures.sql](../sql/04_procedures.sql), `sp_CreateServiceAppointment` and `sp_CompleteRepair` capture stacked diagnostics before rollback or cleanup, then pass them to the internal `sp_RecordRejectedDiagnostic`. That writer retains the existing verified attribution checks and rejection payload, separately recording USER() and the verified person. The original seven-argument `sp_RecordRejectedAttempt` remains in the same file for compatibility; it does not invent diagnostic fields.

MySQL can append warnings about temporary-table rollback after a native deadlock. The handlers scan the stacked conditions, ignoring success/no-data/warning SQLSTATE classes and native rollback-warning numbers 1196/1751/1752 when selecting the exception; they retain the last exception candidate, with condition 1 as a defensive fallback. This avoids recording temporary-table warning 1751 instead of the actual 1213 deadlock. The real concurrent public-procedure test compares all three saved diagnostic fields to the native client error. See [GET DIAGNOSTICS](https://dev.mysql.com/doc/refman/8.0/en/get-diagnostics.html) and the [native rollback warning definitions](https://dev.mysql.com/doc/mysql-errors/8.0/en/server-error-reference.html).

Rollback, temporary-table cleanup, and rejection logging are protected from secondary failures. Bare `RESIGNAL` rethrows the original exception; logger failures cannot replace it. If rollback raises an exception, no rejection commit is attempted, avoiding a commit of partial business work. The audit-reader cleanup is similarly protected. These protections do not guarantee that a rejection record can always be written.

```sql
SELECT AuditLogID, ApplicationErrorID, ErrorClass, ErrorSQLSTATE,
       ErrorNumber, ErrorMessage, TransactionOutcome, UserID, SessionAccount
FROM AuditLog
WHERE Action = 'Rejected'
ORDER BY AuditLogID DESC;
```

This query requires existing AuditLog read authority. Structured rejections are separate from `vw_AuditTrail`, which continues to report successful temporal changes.

## Retry, unknown outcomes, and warnings

`rolled_back` means the public handler successfully rolled back its owned business transaction before any commit attempt. `not_started` means its own transaction had not begun; it makes no claim about a caller's ambient transaction. A failed rollback or any exception after the main COMMIT was attempted leaves the outcome `unknown`, even if a later rollback succeeds. Native connection failures can prevent a response or audit record altogether.

The caller-action function applies these rules in order:

1. Missing/unrecognized/unknown outcome, SQLSTATE class 08, or connection errors 2006/2013/2055: `reconcile_outcome`. Do not automatically replay the operation.
2. Warning plus confirmed `completed`/`committed`: `accept_with_warning`.
3. Other diagnostics after confirmed `completed`/`committed`: `review_completed_result`; do not resubmit writes.
4. Retryable failure without `rolled_back`: `confirm_full_rollback`.
5. Retryable failure with confirmed rollback: valid attempts 1 and 2 yield `retry_transaction`; attempt 3 or later yields `stop_retry_budget`; missing/invalid attempts yield `review_retry_state`.
6. Permanent failures yield the class-specific action: `correct_input`, `stop_and_authorize`, `refresh_record`, `refresh_state`, or `stop_and_report`.

Future callers should count the original execution as attempt 1, use at most three total attempts, wait approximately 100 ms and 200 ms before attempts 2 and 3 with jitter and a 1-second delay cap, and re-execute the entire business transaction after reopening any broken connection. A lock timeout may roll back only the failing statement; the whole business transaction must be explicitly rolled back before retry. InnoDB deadlocks normally roll back the transaction. See [MySQL InnoDB error handling](https://dev.mysql.com/doc/refman/8.0/en/innodb-error-handling.html).

No production application retry loop, request deduplication architecture, or automatic outcome reconciliation is introduced here. The functions expose a contract for a future adapter and permit regression coverage now.

## Procedure examples

As an authorized registered advisor, an invalid duration produces error 51001/45000:

```sql
CALL sp_CreateServiceAppointment(1, 5, 1, NULL,
    TIMESTAMP(CURDATE() + INTERVAL 120 DAY, '08:00:00'), 'Oil change', 0);
```

The application should associate 51001 with `VSM_INVALID_APPOINTMENT`, show the explanation, and request corrected input. A missing customer is 53005/45000; a conflicting appointment is 54001/45000. A claimed actor different from the authenticated person is 52002/45000. A native missing EXECUTE grant remains 1370/42000 and may be rejected before any procedure handler executes.

An authorized technician completing a nonexistent repair receives 53001/45000:

```sql
CALL sp_CompleteRepair(999999, 1, NULL, NULL);
```

The caller refreshes the record selection rather than repeating the same request. A missing requested part has its own 53004 code; an existing inactive part remains a business-state conflict. Successful business responses and procedure parameters retain their existing format.

## Installation and account safety

Missing inputs, wrong hashes, invalid phases/environment/credentials/authority,
and fixture-principal collisions fail before database reset. SQL errors stop the
client; partial DDL remains for inspection because DDL can commit. Repeating a
normal build refuses the existing database. Only explicit `--dev-reset` on a
`vsm_dev_*` name permits deletion after preflight. See [failure handling](../README.md#existing-databases-failures-and-explicit-reset).

Separate developer/admin connections preserve privilege boundaries. Application
roles cannot execute internal writers or mutate audit/history/context tables.
No root fallback, grant repair, or implicit replay occurs.

## Extending and testing the contract

Allocate new wire numbers explicitly and retain existing meanings. Update reviewed
current SQL, the current schema contract, protocol expectations under `tests/`, and
meaningful positive/negative tests together. Human message edits must not reclassify
errors. Do not generate expected fingerprints from the database being checked.

```bash
python3 -B -m unittest discover -s tests -p test_error_handling.py -v
python3 -B -m unittest discover -s tests -v
```

Coverage checks all 38 identifiers, native constraint/permission errors, exact
wire/audit diagnostics, lock timeout, deadlock, warning continuation, rollback,
logging failures, and context cleanup under real restricted identities. Captured
fixture diagnostics with unknown origins remain NULL.

## Remaining limitations and next work

Call transaction-owning procedures on clean connections with autocommit,
`completion_type=0`, and no caller transaction. There is no caller-transaction
detector; START TRANSACTION can commit ambient work. `not_started` is not proof
about an ambient caller transaction. The read-only audit reader does not own or
commit the caller's transaction.

Rejection logging is best effort. Direct SQL/privilege failures outside handlers,
connection loss, and logger/storage failures may have no durable rejection row.
Unknown write outcomes require reconciliation; there is no general idempotency
key or safe automatic retry for uncertain non-idempotent writes. Trusted schema
owners retain DDL powers. Server-level security auditing and durable rejection
boundaries remain separate work; none of these limits permits broad application
grants or invented success/rollback evidence.
