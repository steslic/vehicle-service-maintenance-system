# Protected audit reader: implementation and installation review

Implemented and tested on disposable MySQL, then installed in the existing local
`vsm_dev_operational` database after explicit user approval on 2026-12-03.
No migration, additional deployment script, database rebuild or credential change
was used. Future schema/permission changes still require their own review.

## Identity and API contracts

`sp_ListAuditTrailForActor` in [04_procedures.sql](../sql/04_procedures.sql) is an
explicit `SQL SECURITY DEFINER` wrapper. It takes the requesting UserID followed
by the existing reader's seven entity/key/person/date/cursor/limit arguments.
It calls `sp_ResolveActor` with its own procedure name, then independently checks
the resolved person's current Manager role before calling `sp_ListAuditTrail`.
The resolver verifies native person association, or registered Service plus exact
person/procedure delegation, live entitlement and profile validity. An accidental
nonmanager entitlement/delegation cannot bypass the extra Manager check.

The server obtains the requester only from the verified OIDC session/JWT mapping
and current database read scope. The responsible-person search filter remains
separate. Requester/role/procedure overrides are rejected by the API. MySQL trusts
the authenticated server's assertion for the explicitly delegated manager;
MySQL does not itself verify Auth0 tokens. The service credential stays server-only.

The original reader, native manager grants, filters, exclusive descending EventID
cursor, bounded page and original before/after payloads remain unchanged. The
wrapper starts/commits no transaction. The service is never granted the original
reader or resolver. The provisioner grants EXECUTE only for procedures in an
explicit approved delegation manifest; its inventory now includes this wrapper.

| Page / API | Meaning and access |
| --- | --- |
| `/audit-trail`, `/api/audit-trail` | Successful temporal events; protected wrapper EXECUTE, approved manager delegation and existing common identity reads |
| `/audit`, `/api/audit` | Existing operational AuditLog, including rejected attempts; explicit `audit` column profile; existing offset/count/filter/sort contract |
| `/history`, `/api/history` | Existing 11 business version histories including snapshots/deletions; explicit `history` column profile; existing offset/count/filter/sort/validity contract |

The new event endpoint requires one of the existing 11 business `entityType`
values. Optional filters are complete `recordId` (integer or JSON key), positive
responsible `actorUserId`, inclusive UTC calendar `from`/`to`, exclusive
`beforeEventId` (unsigned BIGINT decimal string), and `pageSize` (1–200, default
25). Dates become `[from, next-day(to))`. Unknown/duplicate parameters, OFFSET,
arbitrary sorts/actions and `actorUserId=unknown` are rejected: the original
reader's NULL person means no filter, not unknown-only.

Responses contain `records`, `pageSize`, `nextBeforeEventId`, and no invented
totals. A full page offers its last EventID as the next cursor; the next page may
be empty. Event IDs remain strings. Complete keys, stored actor/time, operation,
reviewed changed-field names and before/after values are preserved. Inserts keep
NULL previous values; deletes keep NULL new values. Browser Back and Newest events
support cursor navigation. Version snapshots stay in the separate history view.

The API projects the same reviewed per-entity fields as `history-sources.ts`.
Raw contacts, VINs, financial values, descriptions, native sessions, contexts and
reasons never reach browser payloads or logs. It requests one reviewed business
entity before pagination rather than filtering returned rows. The native wrapper
retains the original 17-entity reader for approved managers: it is a requester
authorization gate, not a native JSON-field redactor.

MySQL rejects the reader's temporary-table DDL in a READ ONLY transaction. This
fixed procedure path therefore uses a separate repeatable-read READ WRITE
transaction with the same authorization/cleanup. Native grants still deny
persistent DML, permanent DDL, administration and internal routines. All ordinary
dashboard, AuditLog and version SELECT readers remain READ ONLY.

## Approved local installation and rerun procedure

The approved changes below have been applied on the existing `/tmp/mysql.sock`
server. The steps also document the scope and checks for future reviewed reruns.
Use
`vsm_dev_operational`, existing authorized `vsm_developer` owner and separate
`vsm_admin` setup account. Passwords remain private and unchanged.

1. Through the owner, verify the existing 281 definitions/definers against the
   reviewed pre-wrapper contract, absence of the new routine and absence of
   conflicting policy/grants. Stop on any difference. The local service cannot
   inspect routine definitions. Live owner verification passed for all 281
   pre-existing objects before installation and all 282 afterward.
2. Install **only** the exact named `CREATE PROCEDURE sp_ListAuditTrailForActor`
   block from canonical `sql/04_procedures.sql` through the owner connection,
   using `database.BUILD_SQL_MODE`, UTF-8 and UTC settings. Extract it in memory;
   do not SOURCE the file or create another SQL deployment script. Do not drop,
   replace or execute other definitions. A matching existing wrapper is a no-op;
   a conflicting one stops the operation.
3. Add the following two policy rows in one setup transaction if absent. Verify
   matching existing rows without overwriting conflicts. Do not load sample data:

   ```sql
   INSERT INTO IndicatorValue (IndicatorName, ValueCode, Description, DisplayOrder)
   VALUES ('procedure_name', 'sp_ListAuditTrailForActor',
           'sp_ListAuditTrailForActor', 40);
   INSERT INTO RoleProcedurePermission (RoleType, ProcedureName)
   VALUES ('Manager', 'sp_ListAuditTrailForActor');
   ```

   Existing triggers record normal maintenance history/events for these additions.
4. Validate the complete new 282-object contract and unchanged owner definers.
   Every pre-existing object fingerprint must still match. No build/migration
   version row is fabricated or schema validation skipped.
5. Verify Mike's actual name-to-ID association through the owner:

   ```sql
   SELECT UserID, Username, RoleType, TechnicianID FROM UserAccount
   WHERE Username IN ('mgr_mike', 'sa_amy', 'tech_ben');
   ```

   The live owner lookup verified `mgr_mike` is UserID 1 / Manager / NULL,
   `sa_amy` is UserID 2 / Service Advisor / NULL, and `tech_ben` is UserID 3 /
   Technician / TechnicianID 1. Verify again for any other database or changed
   identity setup; these IDs must not be assumed from seed order.
6. The private approved delegation manifest contained only the verified Mike pair:

   ```json
   [{ "userId": 1, "procedure": "sp_ListAuditTrailForActor" }]
   ```

   This approves only Mike's wrapper, with no Amy/Ben or workflow delegation.
   Stop for review if other existing delegations are discovered.
7. After installation/validation, use the existing provisioner to preview:

   ```bash
   python3 -B scripts/provision_service.py \
     --mysql /usr/local/mysql/bin/mysql --socket /tmp/mysql.sock \
     --database vsm_dev_operational \
     --read-profile operations --read-profile audit --read-profile history \
     --delegations /private/path/approved-audit-delegations.json \
     -p --admin-password --service-password --plan
   ```

   Prompts request current owner/admin/service passwords privately. Review its
   exact missing grants, then replace `--plan` with `--apply` only when authorized.
   It preserves existing accounts/passwords/default role/operations reads and
   refuses unexpected grants/delegations; it never installs schema objects.

   The approved local plan contained 13 exact SELECT-column groups, one wrapper
   EXECUTE and Mike's single delegation. Apply passed and a subsequent plan was
   `noop`; no accounts, passwords, existing operations grants or native manager
   privileges were replaced.

The native EXECUTE delta is only:

```sql
GRANT EXECUTE ON PROCEDURE vsm_dev_operational.sp_ListAuditTrailForActor
TO 'shop_service_calls'@'%';
```

The metadata delta from provisioning is only the verified
`('shop_service@localhost', <Mike UserID>, 'sp_ListAuditTrailForActor')`
PrincipalDelegation row. Existing Service/NULL registration stays intact.

The **separately approved** SELECT delta enables the unchanged existing APIs:

- AuditLog: `AuditLogID`, `UserID`, `Action`, `Timestamp`, `AffectedEntity`,
  `AffectedRecordID`, `PreviousValue`, `NewValue`.
- IndicatorValue: `IndicatorName`, `ValueCode` for AuditLog filter validation.
- The 11 business history tables: exact reviewed keys/business fields plus the
  12 version/validity/event/actor columns enumerated by the `history` profile in
  [service-access-policy.json](../scripts/service-access-policy.json). Each exact
  column is printed by `--plan`; no whole-table, view, event-directory or
  schema-wide SELECT is granted. Grants go to the existing service role.

Every history table below receives these same 12 metadata columns:
`HistoryID`, `HistoryVersion`, `HistoryOrigin`, `HistoryRecordedAt`, `HistoryUserID`,
`HistoryValidFrom`, `HistoryValidTo`, `HistoryIsCurrent`, `HistoryStartEventID`,
`HistoryEndEventID`, `HistoryClosedByUserID`, `HistoryCloseOperation`.
The only additional columns per table are:

| History table | Record/business columns |
| --- | --- |
| CustomerHistory | CustomerID |
| VehicleHistory | VehicleID, Make, Model, Year |
| TechnicianHistory | TechnicianID, ActiveStatus |
| PartHistory | PartID, QuantityOnHand, MinimumInventoryLevel, ActiveStatus |
| ServiceAppointmentHistory | AppointmentID, VehicleID, TechnicianID, AppointmentDateTime, Status, EstimatedDuration, CancellationDate |
| RepairHistory | RepairID, AppointmentID, RepairDateTime, RepairType, LaborHours, Status, CompletionDateTime |
| RepairEstimateHistory | EstimateID, AppointmentID, EstimateDate, Status, ApprovalDateTime |
| EstimateLineItemHistory | EstimateID, LineNumber, Quantity |
| InvoiceHistory | InvoiceID, AppointmentID, InvoiceDate, Status, FinalizationDateTime |
| InvoiceLineItemHistory | InvoiceLineItemID, InvoiceID, Quantity |
| PartsUsageHistory | PartsUsageID, RepairID, PartID, QuantityUsed, RecordedDateTime |

The wrapper needs none of these additional SELECTs. Existing common identity
reads remain. AuditLog JSON columns contain wider data, so its existing server
projection remains essential. No native session/reason/private history fields,
manager-role membership, internal EXECUTE or administrative privileges are added.
After approved setup, smoke-test Mike through Auth0, Amy/Ben denials, dashboard,
snapshots, rejected attempts, and temporal cursor navigation.

## Compatibility and regression evidence

The current contract now has 282 objects (44 procedures) and 57 initial procedure
entitlements. Only the wrapper fingerprint is added; every existing fingerprint
and native manager grant stays unchanged. Pinned seed/assertion checksums reflect
one catalog entry and Manager entitlement. The 52 SQL assertions retain their
checks with updated exact counts. `build.py`, `build.sql` and migrations are
unchanged. An old database intentionally fails provisioning with
`PROCEDURE=43/44` until its approved wrapper installation; no partial-contract
acceptance switch is added.

Disposable tests cover fresh builds, CREATE-only incremental installation and
unchanged existing definitions/data, provisioning plan/apply/reruns, native-person
impersonation denial, manager-only delegation, role/entitlement/delegation
revocation, unrestricted-reader denial, cursor/key/actor/date filters, before/after
NULLs, privacy projection, real OIDC sessions, and existing operational/version
APIs. Fault grants exist only on disposable MySQL servers.

## Completed local verification

After approved installation, 28 read-only checks against the actual local database
passed: dashboard/lists and deterministic pages, the manager event API, all 11
version readers and snapshots, operational-log filters/counts, Amy/Ben denials,
missing authentication, rejected requester overrides, direct-reader EXECUTE
denial, and native event-key/cursor/INSERT payload semantics. This used real
production JWT verification and API handlers with a temporary HTTPS test issuer
in an isolated process; the running app's Auth0 configuration was not changed.
No business mutations or live privilege revocations were used for verification.

Final owner inspection confirmed both readers are DEFINER routines owned by
`vsm_developer@localhost`, Mike is the sole wrapper delegate, the original native
manager reader grant remains, all 282 definitions match, and hashes of all 85 rows
across the 12 business tables match their pre-installation values. Temporary
setup credentials, test private key and the one-time test file were removed.
