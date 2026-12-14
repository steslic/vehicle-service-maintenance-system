# Technical Design Document

## 1. Project Identification

| Item           | Information                                       |
| -------------- | ------------------------------------------------- |
| Project title  | Vehicle Service and Maintenance Management System |
| Prepared by    | Sebastian Teslic                                  |
| Course/section | 01:198:437                                        |
| Date           | 10/25/2026                                        |
| Version        | 1.9                                               |

This document describes the current database while retaining the original 13 core entity specifications and requirement identifiers. The complete implementation contains **282 application objects: 41 tables, 44 procedures, 4 functions, 6 views, and 187 triggers**. The 41 tables include the 13 core tables, five durable reference/security tables, three workflow-policy tables, protected operation context, 17 mirrored histories, a temporal event directory, and protected temporal-write context.

Business mutations use 32 explicit stored-procedure interfaces (30 typed operations plus booking and repair completion). Native roles permit authorized EXECUTE and reads only. Verified session/person identity, reference-domain foreign keys, provenance validation, structured error diagnostics, append-only operational audit, and temporal versions remain part of the current design. The 57 initial role/procedure entitlements are checked during fresh installation; live policy is preserved by read-only validation.

Nine authoritative SQL files define the current schema, indexes, procedures, views/reports, triggers, reference/sample data, tests, and optional demo accounts. Git commits and tags preserve source versions. There are no historical SQL copies, upgrade runner, or database-version bookkeeping tables. Sections 4, 10, 12, and 13 document installation, object ownership, recovery boundaries, and current verification in detail. Business validation remains in triggers; the proposed thin-trigger redesign and caller-transaction detection are not implemented.

Step 3 adds the internal `sp_ValidateWorkflowTransition` for appointment status
changes, called from the public status procedure and the appointment trigger.
The helper reads workflow metadata and protected context without owning a
transaction or updating a business row. Step 4A extends it to both repair status
operations, replaces the redundant repair transition list with metadata checks, and retains completion, assignment,
provenance, and terminal guards. Step 4B adds the four typed estimate operations,
retaining decision provenance, manager-only approval, finalization totals, and
permitted no-ops. Step 4C adds controlled invoice finalization with existing
role, provenance, total, and immutability guards. See the
[Step 3 design](procedure-operations.md#step-3-controlled-appointment-transition-validation),
[Step 4A design](procedure-operations.md#step-4a-metadata-driven-repair-transitions),
[Step 4B design](procedure-operations.md#step-4b-metadata-driven-estimate-transitions),
[Step 4C design](procedure-operations.md#step-4c-metadata-driven-invoice-finalization),
and [Approved Estimate Protection](procedure-operations.md#approved-estimate-protection).
Approved Estimate Protection locks decided estimate amounts and lines, checks totals before approval, and
preserves approved finalization, transaction ownership, and audit/history.
[Scheduling concurrency](procedure-operations.md#scheduling-concurrency) aligns
booking/rescheduling resource order, uses current overlap reads, and requires
protected procedure context for booking and schedule changes.
[Repair and financial concurrency](procedure-operations.md#repair-and-financial-concurrency)
adds parent-before-repair/line coordination, ordered stock locks with current
price capture, current closure/total checks, and current invoice-parent validation.
[Manager Repair Override](procedure-operations.md#w4-manager-repair-override) adds
`sp_OverrideRepairCompletion` with a protected mandatory reason, manager-only
native/policy gates, current In Progress source/parent validation, correlated
audit/history, and no inventory changes. Generic completion is blocked for all roles.

## 2. Design overview

This project implements a relational database for an independent auto repair shop. The database manages customers, vehicles, technicians, service appointments, repairs, repair estimates, estimate line items, parts, parts usage, invoices, invoice line items, user accounts, and audit records. It uses MySQL and supports service appointment scheduling, technician assignment, repair and parts recording, estimate and invoice management, maintenance history retrieval, audit logging, and reports on shop workload, common repairs, low parts inventory, and parts revenue. The core business design consists of 13 related tables, extended by reference/security, metadata-driven workflow policy, and temporal-history infrastructure to 41 tables. It enforces data integrity through primary keys, foreign keys, unique constraints, check constraints, triggers, stored procedures, and database transaction controls.

## 3. Technical environment

| Component                  | Selected technology/tool                            | Purpose                                          |
| -------------------------- | --------------------------------------------------- | ------------------------------------------------ |
| Database management system | MySQL 8.0.18 or later; CI pins 26.7.0, InnoDB | Store and manage relational data, transactions   |
| SQL client                 | MySQL command-line client; MySQL Workbench          | Build the schema, run scripts, and test SQL      |
| Editor                     | Visual Studio Code                                  | Write SQL scripts and Markdown documentation     |
| Modeling tool              | draw.io                                             | Create the ERD                                   |
| Source control             | Git and GitHub; commits and release tags                  | Version scripts and documentation; tagged builds |
| Documentation              | Markdown                                            | FRD, TDD, README, and performance records        |
| Operating environment      | macOS                                               | Development and testing environment              |

Python 3.9 or later (standard library only) runs build, account, demonstration, and unittest commands; CI pins Python 3.14. Git is also required by build provenance and clean-checkout tests. MariaDB is unsupported. CI runs on Ubuntu 22.04; local development uses macOS. Tests locate `mysql` and `mysqld` through `MYSQL_BIN` / `MYSQLD_BIN` or installed executable paths.

The database uses InnoDB, utf8mb4/utf8mb4_0900_ai_ci, REPEATABLE READ, autocommit, UTC creation-time settings, foreign-key/unique checks, and durable writes (`innodb_flush_log_at_trx_commit=1`). SQL mode includes STRICT_TRANS_TABLES and NO_ENGINE_SUBSTITUTION and excludes ANSI_QUOTES and NO_BACKSLASH_ESCAPES. Builds require a writable server; validation can run read-only. With binary logging enabled, function creation requires an administrator-approved `log_bin_trust_function_creators` setting; the builder never changes global settings or falls back to root.

## 4. Architecture and scope

The solution uses a relational database architecture. Users or a future application interface will submit data-entry, update, and reporting requests to the database. The database will store normalized records for customers, vehicles, technicians, service appointments, repairs, repair estimates, estimate line items, parts, parts usage, invoices, invoice line items, user accounts, and audit records. MySQL will enforce referential integrity and will return query results. A user interface is outside the scope unless specifically required.

The project uses a single MySQL database/schema. It will use fictional, non-sensitive sample data for development and testing. The project focuses on database implementation rather than the development of a website or mobile application. Real payment processing, external scheduling systems, AI diagnostics, and external vehicle history integrations are outside the scope. Production backup schedules and enterprise-scale performance tuning are outside the scope unless required.

### Source ownership and fresh installation

| Source | Responsibility |
| --- | --- |
| `sql/01_schema.sql` | Database and table definitions, primary keys, checks, foreign keys |
| `sql/02_indexes.sql` | Secondary and unique indexes |
| `sql/03_views_reports.sql` | Six views and six reporting queries |
| `sql/04_procedures.sql` | Business APIs, actor resolution, error contracts, audit helpers/readers |
| `sql/05_triggers_roles.sql` | Business, provenance, operational audit, temporal writer/protection triggers |
| `sql/06_sample_data.sql` | Reference domains, fictional fixtures, initial history snapshots |
| `sql/07_tests.sql` | 52 fixture/contract assertions and fail-fast failure gate |
| `sql/08_application_security.sql` | Required application roles and SELECT/EXECUTE grants |
| `sql/08_demo_accounts.sql` | Optional fictional logins and role/default-role assignments |

`scripts/build.py` uses shared `scripts/database.py` utilities and the ordered `sql/build.sql` manifest. Build phases are tables → indexes → foreign keys → procedures → views/reports → fixtures/snapshots → triggers → selected security/demo provisioning → SQL assertions → validation. Indexes precede foreign keys to avoid redundant implicit indexes. The manifest refuses direct sourcing; use the Python runner. `scripts/schema_validation.py` compares deployed definitions with reviewed `sql/schema_contract.json` fingerprints, signatures, security/definers, trigger order, constraints, indexes, and initial authorization expectations. That JSON is a validation contract, not an executable or consolidated SQL copy.

The [complete installation guide](installation.md) is authoritative for account
creation, both database scopes, the GUI/ODS build, web configuration, reporting,
refresh and queries. Its [native SQL demo alternative](installation.md#alternative-native-sql-demonstration-only)
replaces GUI setup on a separate fresh server; do not build demo roles/logins
before invoking the GUI wrapper. The operational database is consistently
`vsm_dev_operational`; the separate report database is `vsm_dev_reporting_dec6`.

Omit both `--with-application-security` and `--with-demo-accounts` for schema-only installation. Application-ready deployments must provision native roles/grants with `--with-application-security` or a separate `--provision-security` invocation; `--with-demo-accounts` implies security and adds optional fictional logins. Standalone provisioning validates existing definitions, preserves application/policy/history data, and performs no schema DDL or fixture/assertion execution. See [security provisioning](build-accounts.md#required-application-security-provisioning). Expected completion is `PASS 52`, `CURRENT SCHEMA: VERIFIED (282 objects)`, and `SUCCESS`. The default database name is `vehicle_service_maintenance`; explicit `vsm_dev_*` names identify disposable development databases. Account creation refuses existing principals and never resets their passwords. Even a build without demo provisioning checks fixture principal collisions through the administrator. Reset does not delete or reuse native users/roles; use a fresh disposable instance for repeat demo provisioning.

Existing databases are refused by default. An explicit development reset deletes business, audit, and history data only for a selected `vsm_dev_*` database. Before DROP, the runner checks all required inputs, manifest phases, reviewed contract, connection/server settings, credentials, principal collisions, and owner/admin privileges. It holds its build lock during account preflight, reset, and installation:

```bash
python3 -B scripts/build.py --mysql "$MYSQL_BIN" --socket "$DEV_SOCKET" \
    --database "$ODS_DATABASE" -p --admin-password --dev-reset
python3 -B scripts/build.py --mysql "$MYSQL_BIN" --socket "$DEV_SOCKET" \
    --database "$ODS_DATABASE" -u vsm_developer -p --validate-only
```

`--validate-only` opens read-only session transactions, uses the owning developer without an administrator connection, and performs no seed, assertion-script execution, account/grant changes, policy reset, or data mutation. It rejects extra, missing, changed, or hidden object definitions. Fresh-build entitlement expectations are not reapplied to live administrator-managed policy. It cannot be combined with reset, security/demo provisioning, or the administrator password prompt. SQL failures stop execution with a nonzero result; partial DDL is retained for inspection rather than silently replayed. Ignored build logs record source SHA/dirty status, inputs, environment, checks, and final status. The build advisory lock serializes cooperating builders but does not stop application traffic.

### Git source versions

Use tags to inspect or reproduce historical source in an isolated checkout:

```bash
git tag --list --sort=-creatordate
git show TAG:sql/01_schema.sql
git switch --detach TAG
# Inspect the files and use that tag's installation instructions on a separate instance.
git switch refactor/simplify-db-versioning
```

Replace `TAG` with an existing tag. Keep pending work safe before switching; a separate clone is suitable while this branch has uncommitted changes. A tag changes source files only: it does not upgrade or downgrade an existing database. Reproducing a tagged database requires its own fresh installation and compatible environment. Historical scripts remain in Git history rather than duplicated beside authoritative sources.

## 5. Entity-relationship design

The core 13-entity ER diagram is maintained in the project repository under the `docs/` directory as an editable draw.io file and exported SVG.

| Entity             | Purpose                                                           | Primary key             | Important relationships                                                                                                                                  |
| ------------------ | ----------------------------------------------------------------- | ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Customer           | Stores customer identity and contact information                  | CustomerID              | May own zero or more Vehicles                                                                                                                            |
| Vehicle            | Stores information about customer vehicles                        | VehicleID               | Belongs to one Customer, may have multiple ServiceAppointments                                                                                           |
| Technician         | Stores technician identity and contact information                | TechnicianID            | May be assigned to multiple ServiceAppointments, may be associated with one UserAccount                                                                  |
| ServiceAppointment | Stores schedule vehicle service information                       | AppointmentID           | Belongs to one Vehicle and one Technician. May have Repairs, a RepairEstimate, and an Invoice                                                            |
| Repair             | Stores information of work performed during a service appointment | RepairID                | Belongs to one ServiceAppointment, may be associated with multiple Parts through PartsUsage                                                              |
| RepairEstimate     | Stores the estimated cost and information for a proposed service  | EstimateID              | Belongs to one ServiceAppointment                                                                                                                        |
| Part               | Stores parts inventory and pricing information                    | PartID                  | May be used in multiple Repairs through PartsUsage                                                                                                       |
| PartsUsage         | Records a part used during a repair                               | PartsUsageID            | Links one Repair to one Part                                                                                                                             |
| Invoice            | Stores billing information for a service appointment              | InvoiceID               | Belongs to one ServiceAppointment                                                                                                                        |
| UserAccount        | Stores user identity and role                                     | UserID                  | May be associated with a Technician when applicable; may create, approve, finalize, or record operational records and may have multiple AuditLog records |
| AuditLog           | Records important database actions performed by users             | AuditLogID              | References one UserAccount for success; may have no verified person for rejection |
| EstimateLineItem   | Stores an individual charge/item on a repair estimate             | EstimateID + LineNumber | Belongs to one RepairEstimate                                                                                                                            |
| InvoiceLineItem    | Stores an individual charge/item on an invoice                    | InvoiceLineItemID       | Belongs to one Invoice                                                                                                                                   |

### Relationship narrative

- One Customer may be associated with zero, one, or many Vehicle records. Each Vehicle record must be associated with exactly one Customer.
- One Vehicle may be associated with zero, one, or many ServiceAppointment records. Each ServiceAppointment record must be associated with exactly one Vehicle.
- One Technician may be associated with zero, one, or many ServiceAppointment records. Each scheduled ServiceAppointment must be associated with exactly one primary Technician.
- One ServiceAppointment may be associated with zero, one, or many Repair records. Each Repair record must be associated with exactly one ServiceAppointment.
- One ServiceAppointment may be associated with zero or one RepairEstimate record. Each RepairEstimate record must be associated with exactly one ServiceAppointment.
- One ServiceAppointment may be associated with zero or one Invoice record. Each Invoice record must be associated with exactly one ServiceAppointment.
- One Repair may be associated with zero, one, or many PartsUsage records. Each PartsUsage record must be associated with exactly one Repair.
- One Part may be associated with zero, one, or many PartsUsage records. Each PartsUsage record must be associated with exactly one Part.
- PartsUsage resolves the many-to-many relationship between Repair and Part.
- One Technician may be associated with zero or one UserAccount. A UserAccount may be associated with zero or one Technician.
- One UserAccount may be associated with zero, one, or many AuditLog records. A successful operational AuditLog record identifies one UserAccount; a rejected request may have NULL UserID when identity resolution failed, while SessionAccount records the actual session.
- One RepairEstimate may contain zero or many EstimateLineItem records. Each EstimateLineItem belongs to exactly one RepairEstimate.
- EstimateLineItem is a weak entity identified by its owning RepairEstimate through the composite primary key (EstimateID, LineNumber).
- One Invoice may contain zero or many InvoiceLineItem records. Each InvoiceLineItem belongs to exactly one Invoice.
- One UserAccount may create zero or many ServiceAppointment records. Each ServiceAppointment is created by exactly one UserAccount.
- One UserAccount may create zero or many RepairEstimate records. Each RepairEstimate is created by exactly one UserAccount.
- One UserAccount may approve zero or many RepairEstimate records. A RepairEstimate may have zero or one approving UserAccount until approval occurs.
- One UserAccount may create zero or many Invoice records. Each Invoice is created by exactly one UserAccount.
- One UserAccount may finalize zero or many Invoice records. An Invoice may have zero or one finalizing UserAccount until finalization occurs.
- One UserAccount may record zero or many PartsUsage records. Each PartsUsage record is recorded by exactly one UserAccount.
- One Technician may complete zero or many Repair records. A Repair may have zero or one completed-by Technician until completion.

The core diagram is supplemented by the five reference/security tables, three workflow-policy tables, and 17 history relations described below; it does not depict every infrastructure table in the 41-table implementation. Person/service login mappings and operation delegation are explicit relations, rather than inferred from a username string or caller variable.

## 6. Relational schema

```text
Customer(CustomerID PK, Name, Phone, Email)

Vehicle(VehicleID PK, CustomerID FK -> Customer, VIN UNIQUE, Make, Model, Year)

Technician(TechnicianID PK, Name, Phone, Email UNIQUE, ActiveStatus)

UserAccount(UserID PK, TechnicianID FK -> Technician UNIQUE NULL, Username UNIQUE, Name, RoleType)

ServiceAppointment(AppointmentID PK, VehicleID FK -> Vehicle, TechnicianID FK -> Technician,
                   CreatedByUserID FK -> UserAccount, AppointmentDateTime, Status,
                   ServiceRequestDescription, EstimatedDuration, CreationTimestamp,
                   CancellationDate, CancellationReason)

Repair(RepairID PK, AppointmentID FK -> ServiceAppointment,
       CompletedByTechnicianID FK -> Technician NULL, RepairDateTime, RepairType,
       RepairDescription, LaborHours, Status, CompletionDateTime)

RepairEstimate(EstimateID PK, AppointmentID FK -> ServiceAppointment UNIQUE,
               CreatedByUserID FK -> UserAccount, ApprovedByUserID FK -> UserAccount NULL,
               EstimateDate, Status, TotalAmount, ApprovalDateTime)

EstimateLineItem((EstimateID FK -> RepairEstimate, LineNumber) PK,
                 Description, Quantity, UnitPrice, LineTotal)

Invoice(InvoiceID PK, AppointmentID FK -> ServiceAppointment UNIQUE,
        CreatedByUserID FK -> UserAccount, FinalizedByUserID FK -> UserAccount NULL,
        InvoiceDate, Status, TotalAmount, FinalizationDateTime)

InvoiceLineItem(InvoiceLineItemID PK, InvoiceID FK -> Invoice,
                Description, Quantity, UnitPrice, LineTotal)

Part(PartID PK, PartNumber UNIQUE, PartName, QuantityOnHand, UnitCost,
     UnitSellingPrice, MinimumInventoryLevel, ActiveStatus)

PartsUsage(PartsUsageID PK, RepairID FK -> Repair, PartID FK -> Part,
           RecordedByUserID FK -> UserAccount, QuantityUsed,
           UnitSellingPriceAtTimeOfUse, UnitCostAtTimeOfUse, RecordedDateTime)

AuditLog(AuditLogID PK, UserID FK -> UserAccount NULL, Timestamp, Action,
         AffectedEntity, AffectedRecordID NULL, PreviousValue NULL, NewValue NULL, ContextID NULL,
         SessionAccount NULL, ApplicationErrorID NULL, ErrorClass NULL, ErrorSQLSTATE NULL,
         ErrorNumber NULL, ErrorMessage NULL, TransactionOutcome NULL)
```

### ER-to-Relational Mapping Documentation

| ER Component                                          | Database Implementation                                    | Constraints Applied                                                    |
| ----------------------------------------------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------- |
| Customer strong entity                                | Customer table                                             | CustomerID primary key                                                 |
| Vehicle strong entity                                 | Vehicle table                                              | VehicleID primary key, CustomerID foreign key, VIN UNIQUE              |
| Customer-Vehicle 1:N relationship                     | CustomerID stored in Vehicle                               | Foreign key, NOT NULL, referential integrity                           |
| Technician strong entity                              | Technician table                                           | TechnicianID primary key, Email UNIQUE                                 |
| Technician-ServiceAppointment 1:N relationship        | TechnicianID stored in ServiceAppointment                  | Foreign key, NOT NULL                                                  |
| Vehicle-ServiceAppointment 1:N relationship           | VehicleID stored in ServiceAppointment                     | Foreign key, NOT NULL                                                  |
| ServiceAppointment-Repair 1:N relationship            | AppointmentID stored in Repair                             | Foreign key, NOT NULL                                                  |
| Repair-Part M:N relationship                          | PartsUsage junction table                                  | PartsUsageID primary key; foreign keys RepairID and PartID             |
| RepairEstimate weak-entity relationship               | EstimateLineItem table                                     | Composite primary key (EstimateID, LineNumber); EstimateID foreign key |
| ServiceAppointment-RepairEstimate 1:0..1 relationship | AppointmentID stored in RepairEstimate                     | Foreign key, UNIQUE                                                    |
| ServiceAppointment-Invoice 1:0..1 relationship        | AppointmentID stored in Invoice                            | Foreign key, UNIQUE                                                    |
| Invoice-InvoiceLineItem 1:N relationship              | InvoiceID stored in InvoiceLineItem                        | Foreign key, NOT NULL                                                  |
| Technician-UserAccount 1:0..1 relationship            | TechnicianID stored in UserAccount                         | Foreign key, UNIQUE, nullable                                          |
| UserAccount-AuditLog 1:N relationship | UserID stored in AuditLog | Nullable FK; CHECK requires a responsible person for non-Rejected rows |
| UserAccount-ServiceAppointment 1:N relationship       | CreatedByUserID stored in ServiceAppointment               | Foreign key, NOT NULL                                                  |
| UserAccount-RepairEstimate relationships              | CreatedByUserID, ApprovedByUserID stored in RepairEstimate | Foreign keys; approval FK nullable                                     |
| UserAccount-Invoice relationships                     | CreatedByUserID, FinalizedByUserID stored in Invoice       | Foreign keys; finalization FK nullable                                 |
| UserAccount-PartsUsage 1:N relationship               | RecordedByUserID stored in PartsUsage                      | Foreign key, NOT NULL                                                  |
| Technician-Repair relationship                        | CompletedByTechnicianID stored in Repair                   | Foreign key, nullable until completion                                 |

### Reference, security, and temporal mapping

| Relation | Key and important attributes | Mapping/integrity role |
| --- | --- | --- |
| `IndicatorValue` | PK (`IndicatorName`, `ValueCode`), Description, DisplayOrder | Central coded domains; foreign keys include a generated domain discriminator so a code from another domain cannot satisfy membership |
| `UserRolePolicy` | PK RoleType, RequiresTechnician, generated RoleIndicator | Role-domain FK; determines whether UserAccount must have a technician link |
| `DatabasePrincipal` | PK SessionAccount (binary comparison), PrincipalType, nullable UserID, generated TypeIndicator | Exact login/host identity; Person requires a user, Service requires NULL user; explicit principal-type domain |
| `RoleProcedurePermission` | PK (RoleType, ProcedureName), generated role/procedure domain discriminators | Person-role entitlement per procedure; seeded with 56 entries |
| `PrincipalDelegation` | PK (SessionAccount, UserID, ProcedureName), generated ProcedureIndicator | Specific service/person/operation delegation, with principal/user/domain foreign keys |
| `OperationContext` | PK ConnectionID, SessionAccount, UserID, ProcedureName, ContextID | Private per-connection verified authority installed by public procedures; application writes forbidden |
| `<Source>History` (17 tables) | PK HistoryID; source key/columns; HistoryVersion; validity/event/actor/session/context/reason and closure metadata | One mirrored relation for each of 12 core business tables other than AuditLog and each of the five durable reference/security tables; unique source-key/version and current-version indexes; no FK back to a deletable live source |
| `TemporalEvent` | PK EventID; entity/key, operation, changed attributes, responsible user/session/context/reason, UTC time | Compact successful-change directory; reader joins history start/end events to reconstruct before/after payloads |
| `TemporalWriteContext` | Per-connection/entity protected writer authorization | Allows only internal history insert/closing update; native roles cannot manufacture it |

The logical core notation above omits generated domain columns for readability; section 7 lists them explicitly. Technician and Part use ActiveIndicator/ActiveCode; ServiceAppointment, Repair, RepairEstimate, and Invoice use StatusIndicator; Repair also uses TypeIndicator; UserAccount uses RoleIndicator; AuditLog uses ActionIndicator/EntityIndicator. Composite domain foreign keys reference IndicatorValue. RoleType also participates in UserRolePolicy validation. Terminal-state and workflow-edge enforcement remains in triggers: adding a legal reference code does not invent a new transition.

## 7. Table and attribute specifications

### Table: Customer

**Purpose:** Stores one row for each customer of the repair shop.

| Column     | Data type    | Null allowed? | Key/constraint     | Description/example        |
| ---------- | ------------ | ------------- | ------------------ | -------------------------- |
| CustomerID | INT          | No            | PK, AUTO_INCREMENT | Unique customer identifier |
| Name       | VARCHAR(100) | No            | None               | Customer name              |
| Phone      | VARCHAR(25)  | Yes           | None               | Customer phone number      |
| Email      | VARCHAR(100) | Yes           | None               | Customer email address     |

#### Rules implemented by this table:

- FR-01 stores customer information.
- BR-01 requires every customer to have a unique identifier.

### Table: Vehicle

**Purpose:** Stores one row for each vehicle belonging to a customer.

| Column     | Data type   | Null allowed? | Key/constraint            | Description/example           |
| ---------- | ----------- | ------------- | ------------------------- | ----------------------------- |
| VehicleID  | INT         | No            | PK, AUTO_INCREMENT        | Unique vehicle identifier     |
| CustomerID | INT         | No            | FK → Customer(CustomerID) | Customer who owns the vehicle |
| VIN        | VARCHAR(17) | No            | UNIQUE                    | Vehicle identification number |
| Make       | VARCHAR(50) | No            | None                      | Vehicle manufacturer          |
| Model      | VARCHAR(50) | No            | None                      | Vehicle model                 |
| Year       | SMALLINT    | No            | None                      | Vehicle model year            |

#### Rules implemented by this table:

- FR-01 links vehicles to customers.
- FR-05 and BR-02 require every vehicle to belong to an existing customer.

### Table: Technician

**Purpose:** Stores one row for each technician who may be assigned to service appointments.

| Column       | Data type    | Null allowed? | Key/constraint     | Description/example          |
| ------------ | ------------ | ------------- | ------------------ | ---------------------------- |
| TechnicianID | INT          | No            | PK, AUTO_INCREMENT | Unique technician identifier |
| Name         | VARCHAR(100) | No            | None               | Technician name              |
| Phone        | VARCHAR(25)  | Yes           | None               | Technician phone number      |
| Email        | VARCHAR(100) | Yes           | UNIQUE             | Technician email address     |
| ActiveStatus | BOOLEAN | No | FK through generated ActiveIndicator/ActiveCode | Technician active status |
| ActiveIndicator | VARCHAR(64) | Generated | STORED domain discriminator | Constant active_status |
| ActiveCode | VARCHAR(100) | Generated | STORED CAST(ActiveStatus AS CHAR) | Composite domain FK with ActiveIndicator |

#### Rules implemented by this table:

- FR-02 supports assigning a technician to an appointment.
- BR-01 requires each technician to have a unique identifier.

### Table: ServiceAppointment

**Purpose:** Stores one row for each scheduled vehicle service appointment.

| Column                    | Data type    | Null allowed | Key/constraint                                                                                    | Description/example                  |
| ------------------------- | ------------ | ------------ | ------------------------------------------------------------------------------------------------- | ------------------------------------ |
| AppointmentID             | INT          | No           | PK, AUTO_INCREMENT                                                                                | Unique appointment identifier        |
| VehicleID                 | INT          | No           | FK → Vehicle(VehicleID)                                                                           | Vehicle being serviced               |
| TechnicianID              | INT          | No           | FK → Technician(TechnicianID)                                                                     | Assigned primary technician          |
| CreatedByUserID           | INT          | No           | FK → UserAccount(UserID)                                                                          | User who created the appointment     |
| AppointmentDateTime       | DATETIME     | No           | None                                                                                              | Scheduled appointment date/time      |
| Status | VARCHAR(20) | No | FK (StatusIndicator, Status) → IndicatorValue; lifecycle triggers | Current appointment status |
| ServiceRequestDescription | VARCHAR(500) | No           | None                                                                                              | Description of the requested service |
| EstimatedDuration | INT | No | CHECK > 0; booking/schedule validation bounds 1–1440 | Estimated duration in minutes |
| CreationTimestamp         | DATETIME     | No           | None                                                                                              | Date/time appointment was created    |
| CancellationDate          | DATE         | Yes          | None                                                                                              | Date appointment was cancelled       |
| CancellationReason        | VARCHAR(500) | Yes          | None                                                                                              | Reason for cancellation              |
| StatusIndicator | VARCHAR(64) | Generated | STORED domain discriminator | Constant appointment_status |

#### Rules implemented by this table:

- FR-02 supports creating, viewing, updating, rescheduling, and cancelling service appointments.
- FR-05 prevents appointments from referencing invalid vehicles.
- FR-14 allows non-completed appointments to be updated, rescheduled, or cancelled.
- FR-16 and BR-09 prevent technician scheduling conflicts.
- BR-04 prevents duplicate active appointments for the same vehicle/date/time.
- BR-05 restricts appointment status to valid reference-domain codes and explicit workflow transitions.
- trg_ServiceAppointment_Status_Validate_BU enforces valid status transitions (FR-14, FR-19). trg_ServiceAppointment_Audit_AI / trg_ServiceAppointment_Audit_AU / trg_ServiceAppointment_Audit_AD records important changes (FR-08).
- An appointment cannot be moved to another vehicle, because vehicle ownership is checked at booking (FR-15). Its ID cannot change.
- sp_UpdateServiceAppointment applies current locking overlap checks to rescheduling, duration changes, and technician reassignment of active appointments; trg_ServiceAppointment_Schedule_Validate_BU requires its protected context (FR-14, FR-16, BR-04, BR-09).

### Table: Repair

**Purpose:** Stores one row for each repair associated with a service appointment.

| Column                  | Data type    | Null allowed? | Key/constraint                                                                                         | Description/example                            |
| ----------------------- | ------------ | ------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------------------------- |
| RepairID                | INT          | No            | PK, AUTO_INCREMENT                                                                                     | Unique repair identifier                       |
| AppointmentID           | INT          | No            | FK → ServiceAppointment(AppointmentID)                                                                 | Appointment associated with the repair         |
| RepairType | VARCHAR(100) | No | FK (TypeIndicator, RepairType) → IndicatorValue | Type of repair |
| RepairDescription       | VARCHAR(500) | No            | None                                                                                                   | Description of repair work                     |
| Status | VARCHAR(20) | No | FK (StatusIndicator, Status) → IndicatorValue; chk_Repair_Completion | Repair status |
| CompletedByTechnicianID | INT          | Yes           | FK → Technician(TechnicianID); required when Status = 'Completed' (chk_Repair_Completion)              | Technician who completed the repair            |
| RepairDateTime          | DATETIME     | No            | None                                                                                                   | Date/time the repair was recorded or performed |
| LaborHours              | DECIMAL(5,2) | Yes           | CHECK (LaborHours \>= 0)                                                                               | Labor hours spent on the repair                |
| CompletionDateTime      | DATETIME     | Yes           | Required when Status = 'Completed' (chk_Repair_Completion)                                             | Date/time the repair was completed             |
| StatusIndicator | VARCHAR(64) | Generated | STORED domain discriminator | Constant repair_status |
| TypeIndicator | VARCHAR(64) | Generated | STORED domain discriminator | Constant repair_type |

#### Rules implemented by this table:

- FR-03 supports storing completed repair work.
- FR-04 supports retrieving the vehicle maintenance history.
- FR-20 requires repair completion and related updates to occur as one database transaction.
- BR-05 restricts repair status to valid reference-domain codes and explicit workflow transitions.
- chk_Repair_Completion: CHECK (Status <> 'Completed' OR (CompletedByTechnicianID IS NOT NULL AND CompletionDateTime IS NOT NULL)). Technicians can set completion fields only through sp_CompleteRepair. A Manager may use sp_OverrideRepairCompletion with a nonblank recorded reason; current repair/appointment states, assigned technician, and database completion clock are verified, and this override does not create parts usage (FR-20, T-38).
- trg_Repair_Status_Validate_BI / trg_Repair_Status_Validate_BU enforces valid status transitions (FR-19). trg_Repair_Audit_AI / trg_Repair_Audit_AU / trg_Repair_Audit_AD records creation, completion, and status changes (FR-08).

### Table: RepairEstimate

**Purpose:** Stores an estimate that is prepared for a service appointment.

| Column           | Data type     | Null allowed? | Key/constraint                                                                                  | Description/example                        |
| ---------------- | ------------- | ------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------ |
| EstimateID       | INT           | No            | PK, AUTO_INCREMENT                                                                              | Unique estimate identifier                 |
| AppointmentID    | INT           | No            | FK, UNIQUE → ServiceAppointment(AppointmentID)                                                  | Appointment that is receiving the estimate |
| CreatedByUserID  | INT           | No            | FK → UserAccount(UserID)                                                                        | User who created the estimate              |
| ApprovedByUserID | INT           | Yes           | FK → UserAccount(UserID)                                                                        | Manager/user who approved the estimate     |
| EstimateDate     | DATE          | No            | None                                                                                            | Date estimate was created                  |
| Status | VARCHAR(20) | No | FK (StatusIndicator, Status) → IndicatorValue; lifecycle triggers | Current estimate status |
| TotalAmount      | DECIMAL(10,2) | No            | CHECK (TotalAmount \>= 0)                                                                       | Total estimate amount                      |
| ApprovalDateTime | DATETIME      | Yes           | None                                                                                            | Date/time estimate was approved            |
| StatusIndicator | VARCHAR(64) | Generated | STORED domain discriminator | Constant estimate_status |

#### Rules implemented by this table:

- FR-10 supports service advisors creating estimates.
- UNIQUE(AppointmentID) enforces at most one repair estimate per appointment.
- FR-17 requires estimate line-item details.
- FR-18 prevents finalized estimates from being directly updated or deleted.
- FR-19 enforces valid estimate statuses and transitions.
- SEC-01 requires manager approval before finalization and protects finalized estimates from modification.
- trg_RepairEstimate_Validate_BI / trg_RepairEstimate_Validate_BU / trg_RepairEstimate_Validate_BD blocks updates and deletes after finalization (FR-18). trg_RepairEstimate_Audit_AI / trg_RepairEstimate_Audit_AU / trg_RepairEstimate_Audit_AD records approvals and status changes (FR-08). The acting user must be a Manager and must be the user recorded in ApprovedByUserID (SEC-01). An estimate cannot be moved to another appointment, and its ID cannot change.

### Table: EstimateLineItem

**Purpose:** Stores one row for each line item included in a repair estimate

| Column      | Data type     | Null allowed | Key/constraint                      | Description/example                       |
| ----------- | ------------- | ------------ | ----------------------------------- | ----------------------------------------- |
| LineNumber  | INT           | No           | PK                                  | Line number within the repair estimate    |
| EstimateID  | INT           | No           | PK, FK → RepairEstimate(EstimateID) | Repair estimate this line item belongs to |
| Description | VARCHAR(500)  | No           | None                                | Description of the labor, part, or charge |
| Quantity    | INT           | No           | CHECK (Quantity \> 0)               | Number of units                           |
| UnitPrice   | DECIMAL(10,2) | No           | CHECK (UnitPrice \>= 0)             | Price per unit                            |
| LineTotal | DECIMAL(10,2) | No | CHECK >= 0 and LineTotal = Quantity × UnitPrice | Total amount for this line item |

#### Rules implemented by this table:

- FR-17 requires repair estimates to store line-item details including description, quantity, unit price, and line total.
- Each EstimateLineItem must belong to exactly one RepairEstimate.
- trg_EstimateLineItem_Validate_BI / trg_EstimateLineItem_Validate_BU / trg_EstimateLineItem_Validate_BD blocks inserts, updates, and deletes once the parent estimate is finalized (FR-18).
- A line item cannot be moved to another estimate/invoice.
- trg_EstimateLineItem_Audit_AI / trg_EstimateLineItem_Audit_AU / trg_EstimateLineItem_Audit_AD records line-item creation, updates, and deletion (FR-08).

### Table: Part

**Purpose:** Stores one row for each part maintained in the shop inventory.

| Column                | Data type     | Null allowed | Key/constraint     | Description/example                           |
| --------------------- | ------------- | ------------ | ------------------ | --------------------------------------------- |
| PartID                | INT           | No           | PK, AUTO_INCREMENT | Unique part identifier                        |
| PartNumber            | VARCHAR(50)   | No           | UNIQUE             | Unique part number/SKU                        |
| PartName              | VARCHAR(100)  | No           | None               | Name of the part                              |
| QuantityOnHand        | INT           | No           | CHECK \>= 0        | Quantity currently available in the inventory |
| UnitCost              | DECIMAL(10,2) | No           | CHECK \>= 0        | Cost paid by the shop per unit                |
| UnitSellingPrice      | DECIMAL(10,2) | No           | CHECK \>= 0        | Selling price charged per unit                |
| MinimumInventoryLevel | INT           | No           | CHECK \>= 0        | Minimum desired inventory amount              |
| ActiveStatus | BOOLEAN | No | FK through generated ActiveIndicator/ActiveCode | Whether the part is active in inventory |
| ActiveIndicator | VARCHAR(64) | Generated | STORED domain discriminator | Constant active_status |
| ActiveCode | VARCHAR(100) | Generated | STORED CAST(ActiveStatus AS CHAR) | Composite domain FK with ActiveIndicator |

#### Rules implemented by this table:

- FR-03 supports recording parts used in repairs.
- FR-11 supports creating, viewing, and updating inventory records.
- FR-12 prevents parts usage from reducing inventory below zero.
- FR-13 requires inventory quantity to be reduced when parts usage is recorded.
- BR-10 prevents negative quantity on hand.
- RQ-04 compares quantity on hand with the minimum inventory level.
- trg_PartInventory_Audit_AU records quantity changes (FR-08, FR-13).

### Table: PartsUsage

**Purpose:** Resolves the many-to-many relationship between Repair and Part. One row represents a quantity of one part used for one repair.

| Column                      | Data type      | Null allowed? | Key/constraint           | Description/example               |
| --------------------------- | -------------- | ------------- | ------------------------ | --------------------------------- |
| PartsUsageID                | INT            | No            | PK, AUTO_INCREMENT       | Unique parts-usage identifier     |
| RepairID                    | INT            | No            | FK → Repair(RepairID)    | Repair that used the part         |
| PartID                      | INT            | No            | FK → Part(PartID)        | Part that was used                |
| RecordedByUserID            | INT            | No            | FK → UserAccount(UserID) | User who recorded the parts usage |
| QuantityUsed                | INT            | No            | CHECK \> 0               | Number of units used              |
| UnitSellingPriceAtTimeOfUse | DECIMAL(10, 2) | No            | CHECK \>= 0              | Selling price per unit when used  |
| UnitCostAtTimeOfUse         | DECIMAL(10,2)  | No            | CHECK \>= 0              | Shop cost per unit when used      |
| RecordedDateTime            | DATETIME       | No            | None                     | Date/time the usage was recorded  |

#### Rules implemented by this table:

- FR-03 supports recording parts used during repairs.
- FR-12 validates sufficient inventory before parts usage is recorded.
- FR-13 reduces inventory when parts usage is recorded.
- BR-03 resolves the Repair-to-Part many-to-many relationship through PartsUsage.
- BR-10 prevents parts usage from reducing quantity on hand below zero.
- The PartsUsage audit trigger family records source-row additions, updates, and deletion evidence (FR-08). Application roles have no parts-reversal or direct PartsUsage mutation interface; successful consumption is recorded through sp_CompleteRepair.

### Table: Invoice

**Purpose:** Stores one invoice associated with a service appointment.

| Column               | Data type     | Null allowed? | Key/constraint                                 | Description/example                 |
| -------------------- | ------------- | ------------- | ---------------------------------------------- | ----------------------------------- |
| InvoiceID            | INT           | No            | PK, AUTO_INCREMENT                             | Unique invoice identifier           |
| AppointmentID        | INT           | No            | FK, UNIQUE → ServiceAppointment(AppointmentID) | Appointment being invoiced          |
| CreatedByUserID      | INT           | No            | FK → UserAccount(UserID)                       | User who created the invoice        |
| FinalizedByUserID    | INT           | Yes           | FK → UserAccount(UserID)                       | User who finalized the invoice      |
| InvoiceDate          | DATE          | No            | None                                           | Date the invoice was created        |
| Status | VARCHAR(20) | No | FK (StatusIndicator, Status) → IndicatorValue; lifecycle triggers | Current invoice status |
| TotalAmount          | DECIMAL(10,2) | No            | CHECK \>= 0                                    | Invoice total                       |
| FinalizationDateTime | DATETIME      | Yes           | None                                           | Date/time the invoice was finalized |
| StatusIndicator | VARCHAR(64) | Generated | STORED domain discriminator | Constant invoice_status |

#### Rules implemented by this table:

- FR-10 supports creating invoices.
- UNIQUE(AppointmentID) enforces at most one invoice per appointment.
- SEC-01 protects finalized invoices from modification.
- FR-17 requires invoices to contain line-item details.
- FR-18 prevents finalized invoices from being directly updated or deleted.
- FR-19 enforces valid invoice status values and transitions.
- trg_Invoice_Validate_BI / trg_Invoice_Validate_BU / trg_Invoice_Validate_BD blocks updates and deletes after finalization (FR-18). trg_Invoice_Audit_AI / trg_Invoice_Audit_AU / trg_Invoice_Audit_AD records changes and finalization (FR-08). The acting user must be a Service Advisor or Manager and must be the user recorded in FinalizedByUserID. An invoice cannot be moved to another appointment, and its ID cannot change.

### Table: InvoiceLineItem

**Purpose:** Stores one row for each individual charge included on an invoice.

| Column            | Data type     | Null allowed | Key/constraint          | Description/example                       |
| ----------------- | ------------- | ------------ | ----------------------- | ----------------------------------------- |
| InvoiceLineItemID | INT           | No           | PK, AUTO_INCREMENT      | Unique invoice line item identifier       |
| InvoiceID         | INT           | No           | FK → Invoice(InvoiceID) | Invoice this line item belongs to         |
| Description       | VARCHAR(500)  | No           | None                    | Description of the labor, part, or charge |
| Quantity          | INT           | No           | CHECK (Quantity \> 0)   | Number of units                           |
| UnitPrice         | DECIMAL(10,2) | No           | CHECK (UnitPrice \>= 0) | Price per unit                            |
| LineTotal | DECIMAL(10,2) | No | CHECK >= 0 and LineTotal = Quantity × UnitPrice | Total amount for this line item |

#### Rules implemented by this table:

- FR-17 requires invoices to store line-item details including description, quantity, unit price, and line total.
- Each InvoiceLineItem must belong to exactly one invoice.
- trg_InvoiceLineItem_Validate_BI / trg_InvoiceLineItem_Validate_BU / trg_InvoiceLineItem_Validate_BD blocks inserts, updates, and deletes once the parent invoice is finalized (FR-18).
- A line item cannot be moved to another estimate/invoice.
- trg_InvoiceLineItem_Audit_AI / trg_InvoiceLineItem_Audit_AU / trg_InvoiceLineItem_Audit_AD records line-item creation, updates, and deletion (FR-08).

### Table: UserAccount

**Purpose:** Stores one human operational identity and its role; DatabasePrincipal separately maps an exact native login to this person.

| Column       | Data type    | Null allowed? | Key/constraint                                                   | Description/example                                 |
| ------------ | ------------ | ------------- | ---------------------------------------------------------------- | --------------------------------------------------- |
| UserID       | INT          | No            | PK, AUTO_INCREMENT                                               | Unique user identifier                              |
| Username     | VARCHAR(100) | No            | UNIQUE                                                           | User login name                                     |
| Name         | VARCHAR(100) | No            | None                                                             | User’s name                                         |
| RoleType | VARCHAR(30) | No | FK → UserRolePolicy and IndicatorValue; role/link validation | User’s system role |
| TechnicianID | INT          | Yes           | FK, UNIQUE → Technician(TechnicianID)                            | Technician associated with account, when applicable |
| RoleIndicator | VARCHAR(64) | Generated | STORED domain discriminator | Constant user_role |

#### Rules implemented by this table:

- FR-07 controls what users can view or modify based on their role.
- Username must be unique.
- The seeded RoleType domain is Service Advisor, Technician, or Manager, with membership and technician-link requirements validated through UserRolePolicy and IndicatorValue.
- TechnicianID is nullable for non-technician roles, unique when set, and required for the Technician role by UserRolePolicy/link validation.
- Customers do not have UserAccount records and do not directly access the system.

### Table: AuditLog

**Purpose:** Stores one row for each auditable database action performed by a user.

| Column           | Data type    | Null allowed? | Key/constraint           | Description/example                                                                             |
| ---------------- | ------------ | ------------- | ------------------------ | ----------------------------------------------------------------------------------------------- |
| AuditLogID       | INT          | No            | PK, AUTO_INCREMENT       | Unique audit entry identifier                                                                   |
| UserID | INT | Yes | FK → UserAccount; chk_AuditLog_ResponsiblePerson | Verified person; required except unresolved Rejected requests |
| Timestamp        | DATETIME     | No            | None                     | Date/time the action occurred                                                                   |
| Action           | VARCHAR(50)  | No            | None                     | Action performed, such as create, update, cancel, approve, or finalize                          |
| AffectedEntity   | VARCHAR(100) | No            | None                     | Type of record affected, such as Invoice or ServiceAppointment                                  |
| AffectedRecordID | INT          | Yes           | None                     | Identifier of the affected record; NULL for a rejected request that created no record           |
| PreviousValue    | JSON         | Yes           | None                     | Relevant values before the change                                                               |
| NewValue         | JSON         | Yes           | None                     | Relevant values after the change                                                                |
| ContextID | CHAR(36) | Yes | idx_AuditLog_Context | UUID correlating one procedure operation; direct maintenance has no procedure context |
| ActionIndicator | VARCHAR(64) | Generated | STORED domain discriminator | Constant audit_action |
| EntityIndicator | VARCHAR(64) | Generated | STORED domain discriminator | Constant audit_entity |
| SessionAccount | VARCHAR(288), utf8mb4_bin | Yes | Actual USER() login/host | Separate from responsible person; seeded legacy evidence may be NULL |
| ApplicationErrorID | VARCHAR(64) | Yes | Stable application identifier | Example VSM_INVALID_APPOINTMENT |
| ErrorClass | VARCHAR(16) | Yes | Structured classification | Validation, forbidden, not_found, conflict, retryable, or critical |
| ErrorSQLSTATE | CHAR(5) | Yes | Original SQLSTATE | Native and application diagnostics retained |
| ErrorNumber | INT | Yes | Original MYSQL_ERRNO | Numeric error identity, independent of wording |
| ErrorMessage | TEXT | Yes | Original message | Diagnostic text without replacing the native error |
| TransactionOutcome | VARCHAR(16) | Yes | Recorded outcome | rolled_back, not_started, or unknown |

#### Rules implemented by this table:

- FR-08 requires audit entries for important creates, updates, completions, cancellations, approvals, finalizations, status changes, technician reassignments, inventory adjustments, and parts-usage changes.
- Each audit entry records the responsible user when verified, actual session, timestamp, action, affected entity, affected record identifier, and relevant old/new values; rejection rows additionally retain the six structured error/outcome fields.
- SEC-03 requires important changes to service appointments, repairs, repair estimates, and invoices to be auditable.
- Every audit row written during one stored-procedure call shares the same ContextID, so the full effect of one operation can be retrieved together (T-47).
- On ordinary confirmed rollback, a failed procedure call attempts one separate Rejected audit row with the actual session, verified person if available, attempted request, original diagnostics, and transaction outcome (T-48). Logging is best effort: logger failure must not replace the original exception, and no autonomous durability guarantee is claimed.
- The AuditLog protection triggers reject all UPDATE and DELETE operations, so audit rows are append-only (BR-07, SEC-03).

## 8. Normalization Analysis

The database is designed to satisfy First Normal Form, Second Normal Form, and Third Normal Form.

| Normal Form              | Design check                                                     | Evidence in this project                                                                                                                                                                                                                     |
| ------------------------ | ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| First Normal Form (1NF)  | Columns contain atomic values and there are no repeating groups. | Each column stores a single value. Multiple parts used in a repair are stored as separate PartsUsage rows rather than repeating part fields in Repair.                                                                                       |
| Second Normal Form (2NF) | Every non-key attribute depends on the entire primary key.       | Most tables use a single-column primary key, so partial dependencies do not occur. EstimateLineItem uses the composite key (EstimateID, LineNumber) and its description, quantity, unit price, and total depend on that full key.            |
| Third Normal Form (3NF)  | Non-key attributes do not depend on other non-key attributes.    | Customer, technician, part, and user information are stored in their own tables. Related tables reference them using foreign keys instead of repeating descriptive information, which prevents transitive dependencies and update anomalies. |

LineTotal and document TotalAmount are intentionally stored financial values checked against their formulas/line sums; the design does not claim that a cached computed amount has no functional dependency. Captured PartsUsage sale/cost values represent the price at consumption, not the current Part price, so later catalog edits do not rewrite historical revenue. History tables intentionally repeat source payloads with validity/provenance metadata; they are evidence relations rather than the normalized live master records. JSON in audit payloads, event keys, and the completion request is confined to structured evidence/interface values; operational part usage remains normalized in PartsUsage.

## 9. Integrity, validation, and business-rule enforcement

| Business rule ID | Rule                                                                          | Technical implementation                                                                                                                                                                                                                                                                                                                                                               | Verification method                                                                                        |
| ---------------- | ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| BR-01            | Each major record must have a unique identifier.                              | PRIMARY KEY constraints on each table.                                                                                                                                                                                                                                                                                                                                                 | Attempt to insert a duplicate primary-key value and verify that MySQL rejects it (T-35).                   |
| BR-02            | Each vehicle must belong to exactly one customer.                             | Vehicle.CustomerID is NOT NULL and a foreign key to customer(CustomerID)                                                                                                                                                                                                                                                                                                               | Attempt to insert a vehicle with a nonexistent CustomerID and verify rejection.                            |
| BR-03            | Repairs and parts have a many-to-many relationship.                           | PartsUsage junction table with foreign keys to Repair and Part.                                                                                                                                                                                                                                                                                                                        | Insert multiple parts for one repair and the same part for multiple repairs, then query the relationships. |
| BR-04            | Duplicate active appointments for the same vehicle/date/time are not allowed. | sp_CreateServiceAppointment and sp_UpdateServiceAppointment use current locking vehicle overlap reads before inserting or rescheduling, after acquiring vehicle and ordered technician resource locks. The scheduling trigger requires protected update context.                                                                                                                                               | Attempt to create a duplicate active appointment and verify rejection.                                     |
| BR-05            | Status values must use allowed values.                                        | Composite foreign keys from status/discriminator columns to IndicatorValue enforce domain membership for ServiceAppointment, Repair, RepairEstimate, and Invoice. Status-validate triggers independently reject invalid workflow transitions.                                                                                                                                                                                                                               | Attempt to insert an invalid status value and verify rejection.                                            |
| BR-06 | Only authorized roles may create or modify protected records. | Native role SELECT/authorized EXECUTE grants, no application table/view DML; sp_ResolveActor validates exact session/person, delegation, and RoleProcedurePermission. Technicians mutate assigned work through sp_SetRepairStatus/sp_CompleteRepair, never writable views. | Real restricted-login permission cases (T-11, T-29, T-49); complete API/role matrix in ProcedureOperationTests. |
| BR-07 | Important changes must be auditable. | Operational audit trigger families append AuditLog; trg_AuditLog_Protect_BU and trg_AuditLog_Protect_BD forbid modification. Mirrored histories and TemporalEvent retain successful changes to 17 sources, including master/policy data, in the source transaction. | T-10, T-22, T-23, T-33, T-47, T-48; temporal snapshot, closure, no-op, rollback, and protection tests. |
| BR-08            | Multi-step repair completion must either fully succeed or fully roll back.    | Stored procedure using START TRANSACTION, COMMIT, and ROLLBACK.                                                                                                                                                                                                                                                                                                                        | Force one step to fail and verify that none of the earlier changes remain.                                 |
| BR-09            | A technician cannot be assigned to conflicting active appointments.           | sp_CreateServiceAppointment and sp_UpdateServiceAppointment check current technician/date/time conflicts after resource locks; reassignment locks old and new technicians in ID order. The scheduling trigger requires protected update context.                                                                                                                                                                                          | Attempt to assign one technician to two active appointments at the same time and verify rejection.         |
| BR-10            | Parts usage cannot reduce inventory below zero.                               | CHECK (QuantityOnHand >= 0) on Part rejects any update that would make inventory negative. sp_CompleteRepair also locks each requested part with SELECT ... FOR UPDATE and verifies that QuantityOnHand >= QuantityUsed for every part before recording any usage, so an insufficient part rolls back the whole operation.                                                             | Attempt to use more parts than are available and verify rejection with inventory unchanged.                |

## 10. Database objects and SQL design

The separate [service provisioning command](build-accounts.md#separate-service-provisioning)
validates an existing schema, plans read-only by default, and applies explicitly.
It reuses the current native roles/public procedure gates, protected service
registration and exact person/procedure delegations. Its dedicated default role
receives reviewed column SELECTs and only explicitly approved public EXECUTEs.
Credentials remain private; reruns preserve passwords and refuse conflicting or
broader authority. It does not invoke the build/reset path or change migrations,
production SQL, or existing `--provision-security` behavior. Disposable provisioning
and API integration tests verify the actual restricted grants and role policy.


| Object type      | Object name                                  | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Related requirements                            |
| ---------------- | -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| View             | `vw_VehicleServiceHistory`                   | Displays completed repairs and parts used for a selected vehicle.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | FR-04, RQ-02                                    |
| View             | `vw_TechnicianWorkload`                      | Displays service appointments assigned to each technician for workload reporting.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | FR-06, RQ-05                                    |
| View | `vw_MyAppointments` | Shows only appointments assigned to the verified person mapped by exact DatabasePrincipal.SessionAccount = USER(), joined to that person's TechnicianID. Definer execution permits the view without base ServiceAppointment access; session variables cannot widen its rows. | FR-07, SEC-02 |
| View | `vw_MyRepairs` | Shows only repairs on appointments assigned to the person mapped by DatabasePrincipal. WITH CHECK OPTION is retained in the definition, but application roles receive SELECT only. Status changes use sp_SetRepairStatus; completion uses sp_CompleteRepair. | FR-07, SEC-02, FR-19 |
| Stored procedure | `sp_CreateServiceAppointment`                | Validates required appointment data (future date/time, positive duration, non-empty description), confirms the vehicle belongs to the customer, the technician is active, and the creating user exists; rejects the appointment if it overlaps an active appointment for the same vehicle or technician, using each appointment's estimated duration; then inserts it with status Scheduled and returns the new AppointmentID, all in one transaction. All audit rows from one call share a ContextID. On failure, the procedure rolls back and then attempts one separate ‘Rejected’ audit row with original diagnostics before re-raising the error; logging remains best effort. | FR-02, FR-05, FR-15, FR-16, BR-04, BR-09        |
| Stored procedure | `sp_CompleteRepair`                          | Validates that the repair is In Progress, and validates the appointment, technician, and recording user; records usage for zero or more parts passed as a JSON array; reduces inventory; and marks the repair completed. All changes commit or roll back as one transaction. Audit records are written by the table triggers. All audit rows from one call share a ContextID. On failure, the procedure rolls back and then attempts one separate ‘Rejected’ audit row with original diagnostics before re-raising the error; logging remains best effort.                                                                                                                          | FR-03, FR-12, FR-13, FR-20, BR-03, BR-08, BR-10 |
| Stored procedure | `sp_WriteAuditLog` | Private audit helper uses verified actor/protected operation context and the actual session, not untrusted @app_user_id as authority. Inserts append-only operational evidence with before/after values and per-call context. Application roles have no EXECUTE on this helper. | FR-08, BR-07, SEC-03 |
| Trigger          | `trg_ServiceAppointment_Audit_AI / trg_ServiceAppointment_Audit_AU / trg_ServiceAppointment_Audit_AD`               | Automatically creates an AuditLog record when important service-appointment data is changed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | FR-08, SEC-03                                   |
| Trigger          | `trg_Invoice_Audit_AI / trg_Invoice_Audit_AU / trg_Invoice_Audit_AD`                          | Automatically records important invoice changes and finalization activity.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | FR-08, FR-18, SEC-03                            |
| Trigger          | `trg_RepairEstimate_Audit_AI / trg_RepairEstimate_Audit_AU / trg_RepairEstimate_Audit_AD`                   | Automatically records important repair-estimate changes, approvals, finalization, and status changes in AuditLog.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | FR-08, FR-18, SEC-03                            |
| Trigger          | `trg_PartInventory_Audit_AU`                    | Records inventory quantity changes in AuditLog, including previous/new quantity and required adjustment reason. sp_AdjustPartInventory accepts the reason as a verified Manager operation; sp_CompleteRepair supplies its consumption reason. Compatibility @adj_reason alone grants no write authority.                                                                                                                                                                                                                                                                                                                                                                                                                              | FR-08, FR-13, SEC-03                            |
| Trigger          | `trg_Repair_Audit_AI / trg_Repair_Audit_AU / trg_Repair_Audit_AD`                           | Automatically records repair creation, updates, completion, and status changes in AuditLog.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | FR-03, FR-08, SEC-03                            |
| Trigger          | `trg_PartsUsage_Audit_AI / trg_PartsUsage_Audit_AU / trg_PartsUsage_Audit_AD`                       | Automatically records PartsUsage source insert/update/delete evidence in AuditLog. No application parts-reversal API or direct usage DML is granted.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | FR-08, FR-12, FR-13, SEC-03                     |
| Trigger          | `trg_Invoice_Validate_BI / trg_Invoice_Validate_BU / trg_Invoice_Validate_BD`                       | Allows only the Draft to Finalized status transition. When an invoice is finalized, requires the acting user to be a Service Advisor or Manager and to be the recorded finalizer, and records the finalization date/time. Prevents finalized invoices from being modified or deleted, and blocks changing an invoice's ID or moving it to another appointment.                                                                                                                                                                                                                                                                           | FR-18, FR-19, SEC-01                            |
| Trigger          | `trg_RepairEstimate_Validate_BI / trg_RepairEstimate_Validate_BU / trg_RepairEstimate_Validate_BD`                | Allows only the status transitions Draft → Pending Approval, Pending Approval → Approved/Rejected/Expired, and Approved → Finalized. When an estimate is approved or rejected, requires the acting user to be a Manager and to be the recorded approver and records the approval date/time. Prevents finalized estimates from being modified or deleted, and blocks changing an estimate's ID or moving it to another appointment.                                                                                                                                                                                                       | FR-18, FR-19, SEC-01                            |
| Trigger          | `trg_Repair_Status_Validate_BI / trg_Repair_Status_Validate_BU`                 | Allows only the status transitions Open → In Progress, In Progress → Completed, and Open/In Progress → Cancelled; rejects all others, such as changing a completed repair back to In Progress. Locks completed and cancelled repairs against any further change. Blocks changing the repair ID or moving the repair to another appointment.                                                                                                                                                                                                                                                                                              | FR-19, BR-05                                    |
| Trigger          | `trg_ServiceAppointment_Status_Validate_BU`     | Allows only the status transitions Scheduled → Checked In → In Progress → Completed and Scheduled → Cancelled/No Show; rejects all others, such as changing a completed appointment back to Scheduled. Locks completed, cancelled and no-show appointments. Fills in CancellationDate when applicable. Blocks changing the appointment ID or its vehicle.                                                                                                                                                                                                                                                                                | FR-14, FR-19, BR-05                             |
| Trigger          | `trg_ServiceAppointment_Schedule_Validate_BU`   | Requires protected `sp_UpdateServiceAppointment` context for actual schedule changes and retains duration/active-technician validation. Current locking overlap checks run in the procedure after vehicle, ordered old/new technician, and appointment locks. Raw schedule changes are denied even under accidental grants. Runs after the status trigger (FOLLOWS).                                                                                                                                                                    | FR-14, FR-16, BR-04, BR-09                      |
| Trigger          | `trg_InvoiceLineItem_Validate_BI / trg_InvoiceLineItem_Validate_BU / trg_InvoiceLineItem_Validate_BD`               | Prevents invoice line items from being inserted, updated, or deleted after the associated invoice has been finalized. Blocks changing a line item's ID or moving it to another invoice.                                                                                                                                                                                                                                                                                                                                                                                                                                                  | FR-17, FR-18, SEC-01                            |
| Trigger          | `trg_EstimateLineItem_Validate_BI / trg_EstimateLineItem_Validate_BU / trg_EstimateLineItem_Validate_BD`              | Prevents estimate line items from being inserted, updated, or deleted after the associated repair estimate has been finalized. Blocks changing a line item's ID or moving it to another estimate.                                                                                                                                                                                                                                                                                                                                                                                                                                         | FR-17, FR-18, SEC-01                            |
| Trigger          | `trg_AuditLog_Protect_BU / trg_AuditLog_Protect_BD`                       | Prevents existing audit records from being updated or deleted, preserving audit history.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | FR-08, SEC-03, BR-07                            |
| Index            | `idx_ServiceAppointment_DateTime`            | Supports appointment queries filtered by date and time.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | RQ-01                                           |
| Index            | `idx_ServiceAppointment_Technician_DateTime` | Supports technician workload queries and scheduling-conflict checks using technician and appointment time.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | FR-06, FR-16, RQ-05                             |
| Index            | `idx_ServiceAppointment_Vehicle_DateTime`    | Supports duplicate/conflicting appointment checks for the same vehicle at the same date and time.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | FR-02, BR-04                                    |
| Index            | `idx_AuditLog_Entity_Record`                 | Supports audit-history lookups for a specific business record in chronological order.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | FR-08, SEC-03                                   |
| Index            | `idx_Repair_Status_Type`                     | Supports the common repairs report by filtering completed repairs and grouping them by repair type.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | FR-09, RQ-03                                    |
| Index            | `idx_AuditLog_Context`                       | Supports retrieving all audit log entries generated by a single stored procedure call using ContextID.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | FR-08, SEC-03                                   |
| Native role | `role_service_advisor` | SELECT/catalog/report access and authorized EXECUTE for customer/vehicle, appointments, repair creation, estimates/line items, and invoices/line items. May submit/expire/finalize estimates and finalize invoices; cannot decide estimates, complete repairs, mutate inventory, read AuditLog, or directly write tables/views. | FR-07, BR-06, SEC-01 |
| Native role | `role_technician` | SELECT on filtered own-appointment/repair views and permitted vehicle/part/usage/history reads; authorized EXECUTE for assigned repair status and atomic completion. No base ServiceAppointment/Repair reads, no writable-view grants, no other business DML, no internal writer access. | FR-07, BR-06, SEC-02 |
| Native role | `role_manager` | Broad permitted reads/reporting, SELECT on AuditLog and temporal audit, and authorized business EXECUTEs including technician/part maintenance, reasoned inventory adjustment, estimate decisions, and repair editing/completion. sp_OverrideRepairCompletion provides the reasoned, manager-only inventory-free override; generic status completion is forbidden. No direct business/view DML or protected writer access. | FR-07, BR-06, SEC-01, SEC-02 |

Each trigger object listed above is implemented as one MySQL trigger per event and timing, because MySQL triggers handle a single event. The table identifies these families by their concrete event objects. AI/AU/AD mean AFTER INSERT/UPDATE/DELETE; BI/BU/BD mean BEFORE INSERT/UPDATE/DELETE. A family need not implement every event: PartInventory audit has AU only, appointment status validation has BU only, and AuditLog protection has BU/BD.

Because MySQL stored procedures do not support array parameters, `sp_CompleteRepair` accepts parts as a JSON array, which is parsed with `JSON_TABLE` and stored as normalized PartsUsage rows.

EstimateLineItem and InvoiceLineItem each have concrete Audit_AI, Audit_AU, and Audit_AD triggers. They record description, quantity, unit price, and line total before/after values. Estimate-line evidence identifies the parent EstimateID and includes LineNumber in the JSON; invoice-line evidence identifies its InvoiceLineItemID. These objects implement FR-08, FR-17, and SEC-03.

### Current object extensions and procedure interfaces

| Object(s) | Responsibility and boundary |
| --- | --- |
| `vw_RepairReferenceLabels`, `fn_IndicatorDescription`, `sp_ListIndicatorValues` | Decode reference values and return ordered legal choices; unknown labels remain visible; membership does not create workflow edges |
| `sp_ResolveActor`, `sp_ActorForWrite`, `OperationContext` | Verify exact native session, responsible person, procedure entitlement, service delegation, and protected per-call identity; internal resolvers are not application entry points |
| `fn_ApplicationErrorID`, `fn_ErrorClass`, `fn_ErrorCallerAction` | 38 stable application error identifiers, native error classification, and rollback/outcome-sensitive caller actions independent of message wording |
| `sp_RecordRejectedAttempt`, `sp_RecordRejectedDiagnostic`, `sp_TryRecordRejectedDiagnostic` | Private best-effort structured rejection helpers; preserve original error if secondary logging fails |
| `sp_BeginTemporalEvent`, `TemporalWriteContext`, `TemporalEvent` | Private event/context support for atomic source/history changes; no application writer EXECUTE |
| `vw_AuditTrail`, `sp_ListAuditTrail` | Manager-authorized successful-change history reader, filters and bounded descending EventID pagination; no caller transaction commit |
| History guard/write trigger families | 105 concrete triggers protect and maintain 17 mirrors; sources, history, and events share one transaction; 108 persistent indexes support this subsystem |

The 30 typed interfaces below supplement the two original business procedures. A = Service Advisor, T = Technician, M = Manager. Every row has a final `p_ActorUserID INT` argument in addition to the listed typed arguments. NULL derives a registered human from the real login; a non-NULL value is an assertion. Services need explicit delegation for that person and exact operation, as well as native EXECUTE and the person's role entitlement. Updates replace editable fields; NULL is a real value, not a keep-existing marker. IDs and creation/decision provenance are not editable.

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
| `sp_OverrideRepairCompletion` | `RepairID INT`, `Reason VARCHAR(500)` | M; current In Progress repair/appointment, recorded reason, no inventory changes |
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

sp_DecideRepairEstimate accepts Approved or Rejected; sp_FinalizeRepairEstimate requires an approved parent and a stored total equal to its line sum. sp_FinalizeInvoice similarly validates totals and completed-appointment state. Line mutation locks the parent against simultaneous finalization. sp_CreateRepair locks its appointment, preventing creation from racing a successful close. Manager sp_SetRepairStatus(..., 'Completed', ...) preserves the assigned technician and database time without fabricating consumption; technicians complete only through sp_CompleteRepair.

The original booking signature is `sp_CreateServiceAppointment(CustomerID INT, VehicleID INT, TechnicianID INT, CreatedByUserID INT, AppointmentDateTime DATETIME, ServiceRequestDescription VARCHAR(500), EstimatedDuration INT)`. Completion is `sp_CompleteRepair(RepairID INT, TechnicianID INT, RecordedByUserID INT, Parts JSON)`. Actor arguments in these signatures are checked assertions, with NULL for a registered human. Completion parses each integer partId/positive integer qty via JSON_TABLE and stores normalized usage, captured sale/cost prices, and stock deductions. Typed create/update APIs return affected identifiers; line-item creation retains its owning/composite identifier.

There are no general business deletion, parts reversal, invoice voiding, policy-management, or account-management APIs. Native grants, identity metadata, temporal/rejection writers, and context rows remain protected setup/internal infrastructure. All 44 procedures, four functions, six views, 187 triggers, and 41 table definitions are validated against the current contract; temporary SQL assertion helpers do not remain installed.

## 11. Query and report design

| Query ID | Query/report               | Main tables                                           | Key SQL features                   | Expected result                                                                                                                               |
| -------- | -------------------------- | ----------------------------------------------------- | ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| RQ-01    | Daily Service Appointments | ServiceAppointment, Vehicle, Technician               | JOIN, WHERE, ORDER BY              | Service appointments for a selected day showing appointment date/time, vehicle, assigned technician, and status, ordered by appointment time. |
| RQ-02    | Vehicle Service History    | Vehicle, ServiceAppointment, Repair, PartsUsage, Part | Multiple JOINs, WHERE, ORDER BY    | Completed repairs for a selected vehicle, including repair description, completion date, parts used, and quantity used                        |
| RQ-03    | Common Repairs Report      | Repair                                                | WHERE, GROUP BY, COUNT(), ORDER BY | Repair types with the number of completed repairs, ordered from most common to least common.                                                  |
| RQ-04    | Low Parts Inventory Report | Part                                                  | WHERE, comparison                  | Parts whose QuantityOnHand is below MinimumInventoryLevel, showing part ID, part name, quantity available, and minimum level.                 |
| RQ-05    | Shop Workload Report       | Technician, ServiceAppointment                        | LEFT JOIN, COUNT(), GROUP BY       | Each technician with the number of active or scheduled appointments assigned to them.                                                         |
| RQ-06    | Parts Revenue Report       | Part, PartsUsage, Repair                              | JOIN, SUM(), GROUP BY              | Part name, total quantity used, and captured-price revenue from completed repairs; later Part price changes do not rewrite usage prices.                                                       |

Daily appointments use a half-open date/time range; back-to-back booking boundaries do not overlap. Workload counts active appointment statuses while retaining technicians with no active work. Low inventory uses strictly less than MinimumInventoryLevel (equality is not low). Parts revenue uses UnitSellingPriceAtTimeOfUse rather than the current Part catalog price. Report definitions remain in sql/03_views_reports.sql; test_acceptance.CurrentAcceptanceTests verifies selected-day boundaries, completed-only history/common repairs, idle technicians, strict inventory boundaries, and captured-price revenue after a catalog edit. Section 13 supplies the concrete method names and retained test IDs.

## 12. Security, privacy, and backup assumptions

- Access to the database will be limited to authorized project users through MySQL database credentials.
- Role-based permissions will be used to restrict actions for Service Advisor, Technician, and Manager users according to the project’s entitlement requirements.
- Customers do not have direct database or system access.
- The project will use fictional sample data only and will not include real credit-card numbers, passwords, Social Security numbers, or other highly sensitive information.
- Audit logging will be used to record important changes to protected operational records.
- Verified identity uses the full USER() login/host matched through DatabasePrincipal. Human actor arguments are checked assertions; services need explicit PrincipalDelegation for the person/operation plus the person's RoleProcedurePermission. @app_user_id is a compatibility hint, not authority. Protected OperationContext rows are installed only by trusted public procedure code. Native role/EXECUTE and person-operation policy are separate gates.
- AuditLog is append-only: operational triggers and private rejection helpers write with definer privileges; managers have SELECT only, other application roles have no direct access, and trg_AuditLog_Protect_BU and trg_AuditLog_Protect_BD reject UPDATE and DELETE. Native roles cannot write histories, TemporalEvent, reference/security policy, or protected contexts, or execute internal writers.
- Foreign keys on audited tables use the default RESTRICT behavior instead of ON DELETE CASCADE, because MySQL cascades do not fire triggers and cascaded deletes would leave no audit record.
- In a production environment, the database would use encrypted connections, stronger credential management, scheduled backups, access monitoring, and a documented backup and recovery process.
- Production-grade security hardening, automated backup scheduling, disaster recovery, and enterprise-scale security monitoring are outside the scope of this course implementation unless specifically required.
- Inventory quantity changes require a reason. Managers supply it to sp_AdjustPartInventory, which passes the protected operation through existing inventory audit validation. sp_CompleteRepair supplies its consumption reason automatically and clears compatibility state afterward. Setting @adj_reason does not authorize application table DML.

### Account ownership and procedure-only permissions

| Account or role | Allowed work | Security boundary |
| --- | --- | --- |
| `root` | One initial account-bootstrap connection | Not an ordinary builder or application identity; tests lock private-server root immediately after setup |
| `vsm_admin` | Provision scoped developer privileges, inspect fixture-principal collisions, explicitly create native application roles/grants and optional demo logins | Separate connection; not schema object definer or routine business actor |
| `vsm_developer` | Create/own/validate objects within explicitly granted schemas; trusted setup maintenance | No permanent GRANT OPTION, account creation, or global administration; cannot impersonate an operational person |
| `role_service_advisor` / `sa_amy` | Permitted reads and authorized customer/vehicle/appointment/repair-create/estimate/invoice procedures | No direct table/view mutation, manager decisions/inventory, repair completion, or AuditLog reads |
| `role_technician` / `tech_ben` | Filtered own appointments/repairs, permitted reference reads, assigned status/completion APIs | No base appointment/repair reads, writable view access, other-person mutation, customer mutation, or invoice reads |
| `role_manager` / `mgr_mike` | Permitted broad reads, audit/history readers, authorized business/manager procedures | No direct business/view DML, protected history/policy/context writes, or private writer execution |

All operational procedures resolve the real login. The technician views use exact DatabasePrincipal mappings, not Username-only matching or session variables. Definers, native grants, the complete role/API matrix, and setup-account restrictions have executable regressions. Demo passwords are fictional local fixtures, not production secrets: sa_amy / Advisor#2026, tech_ben / Tech#2026, mgr_mike / Manager#2026. Optional account installation is explicit and refuses existing names rather than changing them.

### Performance and index design

Indexes were chosen from the common access paths: appointments by date (RQ-01), by technician and date (workload report and scheduling-conflict checks), and by vehicle and date (vehicle conflict checks); completed repairs grouped by type (RQ-03); and audit history for one record (`idx_AuditLog_Entity_Record`). InnoDB indexes foreign-key columns automatically, which supports the joins in every report.

Each index adds a small cost to inserts and updates on its table. ServiceAppointment and Repair rows change status only a few times, while reports and conflict checks read them constantly, so the read benefit outweighs the write cost. AuditLog is write-heavy. Its record-history and context indexes support operational correlation; domain and responsible-person foreign-key indexes are also present. Every history adds source-key/version/current and event-join access paths; the temporal subsystem has 108 persistent indexes. These costs must be assessed on the current schema rather than inferred from an earlier two-index design.

Earlier EXPLAIN/EXPLAIN ANALYZE measurements are retained as captured evidence, not measurements of the current 282-object schema or a current throughput guarantee. The three optimization records in docs/performance/ document their data volumes and query shapes:

| Record                           | Change                                           | Result                                                                       |
| -------------------------------- | ------------------------------------------------ | ---------------------------------------------------------------------------- |
| OPT-01 (RQ-03, aggregate report) | Covering index on Repair (Status, RepairType)    | Full scan of 20,008 rows → index lookup of 10,004 entries; 7.84 ms → 2.21 ms |
| OPT-02 (RQ-01)                   | `DATE(AppointmentDateTime)` rewritten as a range | Full scan of 20,010 rows → index range scan of 25 rows; 7.23 ms → 0.06 ms    |
| OPT-03 (audit extract)           | OFFSET paging replaced with keyset paging        | 50,020 rows read → 20; 24.2 ms → 0.16 ms                                     |

The earlier bulk-load timing (70,000 inserts/updates in about 2.5 seconds) describes its captured test environment, not a supported current loading path. Current perf_data.sql only inventories rows/indexes, and the three optimization SQL examples compare query shapes read-only without dropping installed indexes or forging actor variables. Automated DemonstrationTests execute these examples in a read-only session, compare paired results, preserve every row, and revalidate definitions. Large authorized loads/extracts should use bounded batches and account for temporal/event/audit write amplification.

### Resiliency, recovery, and data integrity

**Atomic operations.** sp_CreateServiceAppointment, sp_CompleteRepair, and the typed business mutations own their business transactions. Successful source changes and their temporal/generic audit evidence commit together; failures roll back the owned work. Handlers capture original stacked diagnostics before cleanup, distinguish rolled_back/not_started/unknown outcomes, attempt a best-effort rejection record, and RESIGNAL the original error. Rejection or cleanup failure cannot replace it. Calls require clean connections with autocommit enabled, completion_type=0, and no caller-owned transaction. No ambient-transaction detector exists; START TRANSACTION can implicitly commit caller work if that contract is violated. sp_ListAuditTrail is a reader and leaves the caller's transaction open.

**Duplicate submissions and conflicting updates.** Booking locks the vehicle and technician before current overlap reads. Rescheduling locks the vehicle, old/new technicians in ascending ID order, then the appointment before current locking overlap checks. A stale assignment probe is rejected with VSM_SCHEDULE_CONFLICT; conflicting bookings and reschedules cannot both claim one slot. Triggers require protected procedure context for schedule changes and booking, preventing direct-SQL bypass. `sp_CompleteRepair` locks vehicle, technician, appointment, repair, then requested Part rows in ascending PartID order; stock checks and captured prices use those current rows. Closure reads current unfinished repairs under its appointment lock. Financial line changes lock the header before the line; approval/finalization sum current locked lines. Financial creation first locks the appointment, and invoice creation checks its current Completed state. `UNIQUE(AppointmentID)` on RepairEstimate and Invoice prevents a second estimate or invoice for one appointment.

**Invalid state transitions.** Validation triggers allow only the FRD status transitions for appointments, repairs, estimates, and invoices; anything else is rejected before the row changes (T-06, T-19, T-24).

**History preservation.** Business records are closed by status changes (Cancelled, No Show, Rejected, Expired, Finalized) rather than deleted. Foreign keys use RESTRICT, so referenced parent rows cannot be removed; mirrored history itself has no live-source FK and remains after an otherwise permitted source deletion. Finalized estimates, finalized invoices, their line items, and audit rows cannot be updated or deleted.

**Cancellation and expiration.** Appointments move Scheduled → Cancelled with CancellationDate and CancellationReason, or to No Show. Repairs can be cancelled from Open or In Progress. Estimates move from Pending Approval to Rejected or Expired. Expiration is a status update made by staff; an automatic expiry job is outside the scope.

**Failure and retry.** Native deadlocks (1213/40001) and lock timeouts (1205/HY000) retain their numbers and messages. A timeout can roll back only a statement; the public handler must confirm full rollback before a retry is eligible. Future callers may retry the entire operation at most three total attempts with bounded backoff only after confirmed rollback. Never replay unknown commit/connection outcomes automatically; reconcile first. Existing workflow checks do not provide general idempotency. Completed operations with warnings are accepted with their warning diagnostics. No production retry loop or new business-warning behavior is introduced.

**Correction.** Draft records can be edited through typed procedures. A Manager corrects stock through sp_AdjustPartInventory with a required reason; the real manager/session, old/new quantity, and reason are audited. Approved, Rejected, and Expired estimate amounts and line items are sealed; Approved estimates may still finalize without changing those finances. Finalized invoices cannot be changed; separate credit/void/adjustment records are not implemented.

**Recovery.** InnoDB redo preserves committed work and crash recovery rolls back uncommitted work. Production backup scheduling and point-in-time recovery are not implemented. Preserve verified data backups including audit/temporal evidence, routines/triggers, account/grant configuration, and the source commit/tag; test restoration on a separate server before relying on it. scripts/build.py creates a fresh database only. Existing databases are refused unless an explicitly authorized vsm_dev_* reset passes all preflight. Reset destroys the selected database's data and is not a production recovery method. Failed DDL may already be committed; keep the partial database/build log for diagnosis rather than assuming SQL rollback restores the schema. Source-tag checkout changes files only and does not transform an existing database.

### Audit and traceability design

**Temporal versions.** Each of Customer, Vehicle, Technician, Part, UserAccount, ServiceAppointment, Repair, RepairEstimate, EstimateLineItem, Invoice, InvoiceLineItem, and PartsUsage has a matching history table with every source column. IndicatorValue, UserRolePolicy, DatabasePrincipal, RoleProcedurePermission, and PrincipalDelegation also have histories. Source generated discriminators are copied as ordinary snapshot values. History has no foreign keys back to the live business or identity rows, so deleting an original record does not delete or invalidate its evidence.

**Validity and initialization.** AFTER INSERT opens a history version. A real UPDATE closes the previous version and inserts the next, with equal boundaries. DELETE closes the version and preserves its closing actor, session, context, and time. No-op updates produce no event or version. Unique current/version indexes and current locking reads serialize each record's timeline. All event/validity timestamps have microsecond precision and come from a database-owned UTC clock. Freshly seeded records receive one current Snapshot version with a real observation time but NULL historical start/actor fields; initialization invents no past changes or validity periods.

**Verified attribution.** Ordinary changes use the verified session/person resolver and protected OperationContext; caller identity/context/timestamp variables cannot manufacture provenance. Each version and closure records the actual USER() separately from the verified responsible UserID. Physical vsm_developer/vsm_admin maintenance records the actual session and NULL person, ignoring any claimed on-behalf-of identity. Inventory quantity adjustment reasons are retained. Application roles cannot call the internal writer or write its short-lived TemporalWriteContext.

**Atomicity and protection.** Source rows, history versions, and the compact TemporalEvent directory participate in the same InnoDB statement/transaction. History maintenance never starts or commits a transaction. A later failure rolls back successful history as well as business writes. History INSERT/closing UPDATE require a protected per-connection/entity context; history DELETE and event UPDATE/DELETE are rejected. Native roles receive no direct history DML. Trusted schema owners retain DDL privileges and are not claimed to be cryptographically unable to tamper.

**Denormalized audit reader.** vw_AuditTrail combines all 17 histories with the event directory to expose one row per successful change: entity, JSON record identifier, operation, changed attributes, before/after values, responsible person, session, UTC event time, context, and reason. sp_ListAuditTrail filters by entity, key, person and date interval, seeks by descending EventID, bounds pages to 1–200 events, and hydrates only those event payloads. It leaves the caller's transaction open. Manager read grants are assigned through the separate admin connection; application history writes remain forbidden. No GUI or service is included.

```sql
CALL sp_ListAuditTrail('Repair', JSON_OBJECT('RepairID', 6), NULL,
                      NULL, NULL, NULL, 50);
```

**Existing generic log.** AuditLog remains append-only, with all original records, operational success triggers, and procedure rejection handling preserved. New master/reference/security coverage uses temporal history rather than adding duplicate generic success rows. Existing operational counts and inventory-reason JSON remain compatible with baseline reports/tests. The temporal view excludes initial observation snapshots and generic rejections; older generic evidence remains independently available.

```sql
SELECT AuditLogID, UserID, SessionAccount, Action, AffectedEntity,
       AffectedRecordID, `Timestamp`, ContextID, NewValue,
       ApplicationErrorID, ErrorClass, ErrorSQLSTATE, ErrorNumber,
       ErrorMessage, TransactionOutcome
FROM AuditLog
WHERE Action = 'Rejected'
ORDER BY AuditLogID DESC;
```

**Limits and evolution.** Native account/GRANT changes, privileged DDL, and rejected direct SQL/privilege operations require separate server-level auditing or additional controlled interfaces. Changes preceding the initial snapshot cannot be reconstructed from present rows. Fresh installation seeds fixtures and Snapshot versions before enabling normal history triggers. Future source-column changes must update the corresponding history relation, writer/guard triggers, reader projections, tests, and reviewed schema contract together in the authoritative sources, with Git preserving earlier definitions. The temporal extension comprises 19 tables (17 mirrors plus event/context), 105 triggers, 108 indexes, two procedures, and the audit view; no generator or installed-version table is required.

### Known limitations

- **Session identity fails closed.** Exact USER() mapping, service delegation, role/procedure permission, and protected per-call context prevent arbitrary actor claims. Audit and history retain both session and responsible person; old fictional evidence with unknown source sessions remains NULL rather than invented.
- **Managers have a dedicated reasoned completion override.** sp_OverrideRepairCompletion requires a verified Manager, nonblank reason, and current In Progress repair/appointment. The assigned technician and database clock are recorded; manager/session/context and reason correlate audit, event, and history. No parts usage or stock changes occur. sp_SetRepairStatus cannot complete repairs for any role; use sp_CompleteRepair for normal completion and parts consumption.
- **Rejection auditing is bounded.** Public handlers attempt structured rejection evidence with the actual session and NULL human if no person was verified. Direct SQL/native privilege rejection and privileged DDL lack complete server-level coverage. Rejection durability and caller-transaction detection remain limitations; secondary logging failures preserve the original exception.
- **Technicians can read all vehicles, parts, and parts usage.** Row-level filtering covers appointments and repairs (`vw_MyAppointments`, `vw_MyRepairs`); the other tables contain no customer information.
- **Master data and policy have temporal coverage.** Histories retain Customer, Vehicle, technician activation, all Part attributes, UserAccount role/profile changes, domains, principal mappings, role permissions, and delegations. Their generic AuditLog success coverage is intentionally unchanged.
- **Decided estimate finances are protected.** Approved Estimate Protection rejects amount changes, all line mutations, and deletion after Approved, Rejected, Expired, or Finalized. Approval checks total/line equality; approved finalization rechecks totals and preserves approval identity/time. Same-value header no-ops and nonfinancial date corrections remain permitted before Finalized. Financial corrections require a separate future revision/reapproval design; no unlocking API is provided.
- **Finalized invoices cannot be voided or corrected.** Invoices have only Draft and Finalized statuses, and each appointment can have one invoice, so a finalized error cannot be reversed.

### Error diagnostics and safe caller decisions

Fatal application errors use stable MYSQL_ERRNO plus SQLSTATE 45000; classifiers publish 38 identifiers independent of message wording. Native errors retain their own number/state/message. Rejected AuditLog entries store ApplicationErrorID, ErrorClass, ErrorSQLSTATE, ErrorNumber, ErrorMessage, and TransactionOutcome together with verified person/session/context. Tests compare exact native deadlock/timeout diagnostics and deliberately fail the logger to ensure it cannot replace the original exception.

| Class/outcome | Caller action |
| --- | --- |
| validation / not_found / forbidden / conflict | Correct input, refresh state, or authenticate/authorize appropriately; do not blindly retry the same rejected request |
| native deadlock 1213/40001 or timeout 1205/HY000 | Retry the whole operation only after confirmed full rollback, with bounded backoff and at most three total attempts |
| unknown commit/rollback/connection outcome | Reconcile actual business state first; no automatic replay or general idempotency guarantee |
| warning / completed operation | Accept the completed result and retain warning diagnostics; do not replay successful writes |
| critical internal inconsistency | Stop and report original diagnostics for investigation |

A timeout can roll back one statement without rolling back the entire transaction; the handler's confirmed outcome matters. The classifier is a decision helper, not an automatic retry engine. VSM_NOTICE reserves a warning protocol but current business procedures introduce no automatic warning feature.

## 13. Test plan and acceptance criteria

Verification has three layers: 52 current SQL installation assertions, independent schema/security validation against all 282 definitions, and the Python unittest suite exercising real workflows under restricted native accounts. Historical T-01–T-57 identifiers remain below so requirements can be traced without retaining historical SQL fixtures. T-12 is the original duplicate of T-15/T-16 and is retained as an alias, not counted as a new test.

### Current SQL assertions

sql/07_tests.sql reads the freshly installed business/policy state, records 52 PASS/FAIL results in temporary TestResult, prints every description/result and a grouped summary, and calls temporary tst_FailIfNeeded. A FAIL raises SQLSTATE 45000 and stops the build with a nonzero result before following SQL. The helper procedure and temporary table are dropped on success and are not application objects. These assertions do not create workflow data, impersonate actors, or change native permissions. They are a fresh-fixture gate, not a substitute for live --validate-only or for Python business/security tests; business activity can legitimately change their seeded counts.

| Assertion group | Count | Required result |
| --- | --- | --- |
| Seeded business/reference/security row counts | 18 | AuditLog 120; Customer 5; DatabasePrincipal 4; EstimateLineItem 9; IndicatorValue 219 (99 reference + 120 GUI catalog); Invoice 4; InvoiceLineItem 9; Part 6; PartsUsage 9; PrincipalDelegation 0; Repair 10; RepairEstimate 4; RoleProcedurePermission 57; ServiceAppointment 16; Technician 3; UserAccount 4; UserRolePolicy 3; Vehicle 6 |
| Initial event/context cleanliness | 3 | TemporalEvent, OperationContext, TemporalWriteContext empty |
| Stable error / native retry / unknown-outcome decisions | 3 | 51001 maps to VSM_INVALID_APPOINTMENT; 1213/40001 classifies retryable; unknown outcome requests reconcile_outcome |
| Initial mirrored snapshots | 17 | Each durable source has HistoryVersion 1 Snapshot rows; unknown past validity/person/session/start event remain NULL; snapshot count equals source count |
| Missing-record error contract | 2 | 53007 maps to VSM_RECORD_NOT_FOUND and class not_found |
| Procedure catalog and least-privilege policy | 2 | All 32 business mutation procedures and the protected audit reader exist; Technician has no sp_CreateCustomer entitlement |
| Workflow metadata policy | 5 | 18 states, 16 procedure-specific transitions, 29 role permissions; terminal-source, override, entitlement, and status-catalog consistency |
| Controlled workflow validator | 2 | Internal definer/read-only helper exists; no application procedure catalog entry or entitlement |
| **Total** | **52** | **PASS 52, no FAIL; helper removed after success** |

### Test harness

The Python harness starts private disposable mysqld instances with networking disabled and a private socket, UTC clocks, generated setup credentials, and isolated temporary repositories. The only root connection provisions the administrator and immediately locks root. Builds/DDL use the scoped developer, account work uses the separate administrator, and business tests authenticate as registered people or explicitly delegated services. It never connects to an installed project database. Accidental-grant tests deliberately grant a narrow right inside the test and restore it, verifying trigger/identity defenses beneath native permissions without changing delivered role rights.

| Harness/support | Verification responsibility |
| --- | --- |
| tests/mysql_test_support.py | Private server lifecycle, account bootstrap, isolated current-source fixtures, SQL execution, failure reporting, teardown |
| tests/current_build_support.py | Current fresh-build invocation, reviewed definition/security contract, scoped privileges, complete application snapshots |
| tests/actor_test_support.py | Real registered actor connections, typed calls, exact diagnostics, temporary fault grants, all-41-table before/after comparisons |
| tests/acceptance_coverage.json | 88 historical SQL sites (66 result sites plus 22 successful setup sites), six original real-login permission cases, and their current executable replacements |
| tests/test_acceptance_coverage.py | Checks every mapped target exists, is discoverable once, is a disposable-database test, and is not skipped; verifies map completeness |
| tests/error_contract.py, tests/operation_contract.py, tests/temporal_contract.py | Explicit expected error IDs, typed-operation/role contracts, and 17 mirrored source/history mappings |

Run from the repository root with installed mysql/mysqld binaries; set MYSQL_BIN and MYSQLD_BIN to explicit executable paths when needed:

```bash
python3 -B -m unittest discover -s tests -v
python3 -B -m unittest discover -s tests -p test_acceptance.py -v
python3 -B -m unittest discover -s tests -p test_acceptance_coverage.py -v
```

### Python regression inventory

| Module | Tests | Coverage |
| --- | --- | --- |
| tests/test_acceptance.py | 18 | Reports, booking limits/overlap, completion/stock, financial/provenance, immutable records, audit identity and context |
| tests/test_acceptance_coverage.py | 3 | All historical result/setup/manual permission cases mapped to executable current tests |
| tests/test_build.py | 19 | Fresh/refused/reset builds, fail-fast assertions/SQL, input safety, permission checks, complete installation |
| tests/test_security_provisioning.py | 9 | Independent roles/grants, optional demo logins, standalone setup, live-policy preservation, permissions/internal denials, inspection-only schema builds, preflight collisions and locks, and pinned input integrity |
| tests/test_build_accounts.py | 15 | Developer/admin separation, exact schema scope, definers, grant preservation, optional accounts and binary-log behavior |
| tests/test_build_preflight.py | 3 | Partial revocations, dynamic ROLE_ADMIN authority, demo grant-delegation preflight |
| tests/test_current_build_cli.py | 14 | Fresh-only options, preflight-before-reset, read-only validation of data/policy/definers without admin or build lock |
| tests/test_demonstration.py | 4 | Clean-checkout installation and 52 assertions; real-user demo and nine expected denials; read-only performance/validation; preflight refusal |
| tests/test_error_handling.py | 20 | Stable identifiers, exact native diagnostics, warning/retry/outcome decisions, rejection logger faults, complete rollback |
| tests/test_procedure_operations.py | 49 | Every typed API/role combination, service delegation, manager override, transactions/concurrency/faults, current contract/build security |
| tests/test_reference_identity.py | 23 | Domains, exact session/person mapping, service delegation, provenance/database clocks, no forged authority, atomic failure |
| tests/test_schema_validation.py | 12 | Current object/input/security contracts, shared utilities, hidden/drifted definitions and initial policy rejection |
| tests/test_temporal_history.py | 24 | 17 mirrored snapshots; insert/update/delete/no-op; clocks, attribution, concurrent versions, fault rollback, guards, audit paging |
| tests/test_workflow_metadata.py | 6 | Exact state/edge/role matrix, financial-lock flags, constraints, application write denials, four metadata-driven workflows, independent procedure revocation |
| tests/test_appointment_workflow.py | 15 | Appointment policy enforcement, permissions/delegation, no-ops, direct-call/write defenses, existing guards, audit/history rollback, and helper transaction ownership |
| tests/test_repair_workflow.py | 11 | Repair metadata policy, operation-specific completion gates, no-ops, direct-call/write defenses, late policy-fault rollback, and concurrent completion/cancellation |
| tests/test_estimate_workflow.py | 12 | Estimate policy and typed-operation scopes, decision/provenance guards, financial/no-op preservation, direct-write defenses, rollback, delegation, and concurrent decisions |
| tests/test_invoice_workflow.py | 8 | Invoice policy, finalization roles/provenance/totals, direct-write defenses, immutability, rollback, delegation, and concurrent finalization/line changes |
| tests/test_estimate_protection.py | 8 | Decided financial immutability, SQL/old-snapshot defenses, metadata flags, approval totals, preserved finalization/no-ops, legacy inconsistency rollback, and approval/edit races |
| tests/test_scheduling_concurrency.py | 12 | Resource-before-appointment order, competing bookings/reschedules, opposite technician moves, stale reads/assignment retries, slot release, SQL defenses, no-ops, native timeouts, and atomic audit/history rollback |
| tests/test_repair_financial_concurrency.py | 16 | Parent-before-repair/line locks, current closure/total/assignment reads, ordered shared-stock contention and prices, stale line deletion, native duplicate errors, protected SQL paths, and completed invoice-parent validation |
| tests/test_repair_closure_metadata.py | 5 | Metadata-only repair states block all appointment closure paths, missing state metadata fails closed, terminal flags permit closure, waiting-state no-ops/resolution retain completion guards and audit/history, and old snapshots cannot hide waiting repairs |
| tests/test_manager_override.py | 16 | Dedicated manager-only completion, protected mandatory reason, current states/assignment, generic/SQL defenses, inventory preservation, audit/history correlation, helper transactions, delegation, concurrent decisions, rollback, and native timeouts |

The current inventory contains 322 tests. Step 3 local verification passed all
225 tests and all 52 fresh-build SQL assertions; its focused runs also passed all
15 appointment tests and six metadata tests. No hosted CI result is implied.

Step 4A local verification passed the complete 236-test suite and all 52 SQL
installation assertions, plus the 11 focused repair policy tests and all 15
appointment tests. Existing repair, inventory, identity, and rollback tests were
reused in the focused validation.

Step 4B local verification passed the complete 248-test suite and all 52 SQL
installation assertions. Focused verification passed all 12 estimate policy
tests and all 26 appointment/repair tests; existing financial/provenance checks
were reused and the approval-clock test now uses the controlled decision API.

Step 4C local verification passed 21 focused tests (including eight invoice
tests) and all 52 SQL installation assertions. The full Python suite was
deliberately not run for this increment, as requested.

Approved Estimate Protection local verification on 2026-11-29 passed 29 focused tests: a 28-test run
covering all estimate policy tests, seven new protection tests, financial/clock
regressions, parent locks, shared transaction ownership, metadata, and an invoice
regression, plus the added old-snapshot SQL defense test. All 52 SQL installation
assertions passed on disposable MySQL servers. Python syntax, pinned inputs,
280-object inventory, unchanged grants/entitlements, and whitespace checks passed.
The full 264-test suite was not run, as requested.

Scheduling concurrency local verification on 2026-11-29 passed 30 distinct
focused tests, including all 12 new scheduling regressions and existing native
entry, appointment/workflow, acceptance, timeout, and financial-protection checks.
All 52 installation assertions and syntax/input/definition/unchanged-grant checks
passed. The full 276-test suite was not run. See [scheduling concurrency](procedure-operations.md#scheduling-concurrency).

Repair/financial concurrency local verification on 2026-11-30 passed 47 focused
tests: all 16 new concurrency tests plus 31 existing repair/invoice workflow,
financial protection, closure/scheduling, native-error, and rollback regressions.
All 52 installation SQL assertions, syntax/input/fingerprint checks, unchanged
grants/entitlements, and whitespace checks passed. The full 292-test suite was
not run. See [repair and financial concurrency](procedure-operations.md#repair-and-financial-concurrency).

W4 local verification on 2026-11-30 passed 55 distinct focused Python tests:
16 dedicated override cases, updated repair/metadata/identity/role/helper tests,
contract and grant checks, and normal repair/stock/closure/financial regressions.
Two legacy expectations for the removed generic completion edge and diagnostic
were updated and passed on rerun. All 52 installation SQL assertions and current
syntax/input/definition checks passed. The full 308-test suite was not run, as
requested. See [Manager Repair Override](procedure-operations.md#w4-manager-repair-override).

PR readiness verification on 2026-11-30 passed the complete 308-test Python
suite with no failures, errors, or skips, plus all 52 fresh-install SQL assertions.
The review aligned CI with 281 objects, the demo with 47 routines, and a legacy
raw-status-DML expectation with the protected-operation authorization boundary.
W1–W4 were reviewed against main; no application DML grants were added. These
results are local validation, separate from hosted CI.

The completed Stage 7 implementation run passed its then-current 197 tests with no failures, errors, or skips. Workflow metadata coverage is added in `test_workflow_metadata.py`; see the [steps 1–2 baseline](procedure-operations.md#incremental-workflow-baseline-w1w4-steps-12) for its behavior boundary and subsequent acceptance checkpoints. A fresh build must pass all 52 SQL assertions, current definition/definer validation, and 57 initial entitlements. --validate-only must preserve all 41 application tables and native grants, including changed live policy. Tests prove SQL failures stop execution, all destructive preflight precedes DROP, native role rights remain procedure-only, and historical source files are unnecessary.

GitHub Actions runs the full suite on Ubuntu 22.04 with pinned MySQL 26.7.0 and Python 3.14. Its preceding check parses Python files in scripts/ and tests/ with ast, loads the ordered current inputs and pinned hashes, checks the 282-object contract, and runs git diff --check. A local suite pass does not assert a hosted CI run occurred.

### Acceptance scenarios and current executable evidence

Reviewed December 8, 2026 by static inspection of the current SQL, Python test
bodies/helpers, web tests, and [Testing Plan](testing-plan.md). After the
corrections and supplements below, the 57 parent identifiers are preserved:
**50 have direct automated evidence for the stated
current behavior, six have partial evidence (T-03, T-14, T-15, T-17, T-48, T-57),
and T-12 is the historical alias for T-15/T-16**, inheriting their evidence limits.
All 38 distinct original module/class/method references resolve; no stale or missing
callable target was found. Resolving a target alone does not establish semantic
coverage: narrower targets were supplemented or qualified below. **Direct** and
**Partial** describe assertion coverage, not a current pass. No runtime suite or
demonstration was executed for this update. Historical local passes remain
separate evidence in [Testing Plan Section 7](testing-plan.md#7-test-results);
manual demonstrations and planned supplements are explicitly distinguished.

The [acceptance map](../tests/acceptance_coverage.json) retains 88 historical
SQL sites (66 result sites and 22 successful setup sites) and six originally
manual T-11 permissions, now exercised automatically with real native logins.
SQL-001–SQL-088 are historical site identifiers, not today's 52 installation
assertions. The exact split labels **T-13a/T-13b, T-20a/T-20b,
T-21a/T-21b, T-22a/T-22b, and T-28a/T-28b** remain in the map; the parent rows
below group their update/delete, line, audit, and reason subcases without renumbering them.
T-12 has no separate mapped SQL site. The
[map validation tests](../tests/test_acceptance_coverage.py) check map retention,
callability/discoverability, and skip flags; discovery is not execution or a
proof that every historical description has a matching assertion.

All ordinary mutations use authorized procedures. Direct SQL in these tests
reaches a lower-level guard only through a temporary grant on a disposable
server; it does not confer a delivered application privilege. The
[actor helper](../tests/actor_test_support.py) checks real-login error outcomes;
`application_snapshot` compares all application columns/rows, and
`assert_only_rejection_added` proves unchanged non-audit state plus exactly one
new Rejected row under the fixture logger. A failed stock precheck is not itself
a demonstrated late rollback; T-09 injects a late fault after prior work.
Rejection logging is best effort generally. Historical variable-based identity
(T-25), context-free direct rescheduling (T-47), and spoofed approval (T-55) are
adapted to current native permissions, verified identity, and protected contexts.
The JSON's old descriptions and its unconditional rejection-count adaptation
remain historical wording; this section states the current boundary without
modifying the map or tests.

| Test ID | Requirement/rule | Test action | Expected result | Current executable evidence (static review) |
| --- | --- | --- | --- | --- |
| T-01 | FR-01 | Create a valid customer and vehicle through sp_CreateCustomer/sp_CreateVehicle. | Unique IDs are returned; the vehicle references the created customer. | **Direct:** `test_acceptance.CurrentAcceptanceTests.test_provenance_and_financial_constraints_survive_accidental_grants` |
| T-02 | FR-05 / BR-02 | Attempt to insert a vehicle with a CustomerID that does not exist. | Insert is rejected by the foreign key constraint. | **Direct:** `test_acceptance.CurrentAcceptanceTests.test_provenance_and_financial_constraints_survive_accidental_grants` |
| T-03 | FR-02 | Create a valid service appointment for an existing vehicle and active technician. | Appointment is created with status Scheduled and correct vehicle, technician, creating user, and timestamp. | `test_acceptance.CurrentAcceptanceTests.test_vehicle_technician_overlap_and_exact_back_to_back_boundary`<br>**Partial:** vehicle, technician, creator, and Scheduled state are asserted; appointment/creation timestamp values are not directly asserted by this target. |
| T-04 | FR-16 / BR-04 | Attempt an exact duplicate booking for the same vehicle/technician/start time, and overlapping active intervals, through `sp_CreateServiceAppointment`. | Appointment creation is rejected by `sp_CreateServiceAppointment`. | **Direct:** `test_acceptance.CurrentAcceptanceTests.test_vehicle_technician_overlap_and_exact_back_to_back_boundary`<br>`test_error_handling.ErrorHandlingTests.test_scheduling_and_workflow_conflicts_use_conflict_identifiers`<br>The diagnostic test repeats the same slot; the acceptance test covers overlapping intervals and adjacency. |
| T-05 | FR-16 / BR-09 | Attempt to assign the same technician to two conflicting active appointments. | Second assignment is rejected. | **Direct:** `test_acceptance.CurrentAcceptanceTests.test_vehicle_technician_overlap_and_exact_back_to_back_boundary` |
| T-06 | BR-05 / FR-19 | Request an invalid appointment status through sp_SetServiceAppointmentStatus. | The domain validator rejects the request with VSM_INVALID_INDICATOR; no status change survives. | **Direct:** `test_acceptance.CurrentAcceptanceTests.test_provenance_and_financial_constraints_survive_accidental_grants`<br>`test_appointment_workflow.AppointmentWorkflowTests.test_forbidden_edges_and_terminal_requests_keep_existing_errors` |
| T-07 | FR-12 / BR-10 | Record more parts usage than inventory allows. | Operation is rejected and inventory stays unchanged. | **Direct:** `test_acceptance.CurrentAcceptanceTests.test_completion_rejections_keep_inventory_history_and_audit_atomic` |
| T-08 | FR-13 | Record valid parts usage. | PartsUsage is created and inventory decreases. | **Direct:** `test_acceptance.CurrentAcceptanceTests.test_second_assigned_technician_completes_repair_with_own_attribution` |
| T-09 | FR-20 / BR-08 | Force repair completion to fail midway. | Entire transaction rolls back. | **Direct:** `test_reference_identity.ReferenceIdentityTests.test_late_repair_failure_rolls_back_context_stock_and_success_audits`<br>`test_temporal_history.TemporalHistoryTests.test_late_procedure_failure_rolls_back_history_but_retains_existing_rejection_log` |
| T-10 | FR-08 / SEC-03 | Perform an audited update. | A Reschedule AuditLog row for the affected appointment records the advisor, native session, and non-NULL procedure context. | **Direct:** `test_acceptance.CurrentAcceptanceTests.test_reschedule_audit_records_identity_and_direct_context_boundary` |
| T-11 | SEC-02 / FR-07 | Log in as tech_ben and attempt to update a customer and view invoices; log in as sa_amy and attempt to call sp_CompleteRepair and view AuditLog. | Each restricted operation is denied by MySQL privileges; permitted reads (tech_ben on Part, sa_amy on Customer) succeed. | **Direct:** `test_build.SafeBuildTests.test_current_sql_assertions_and_six_real_login_permission_cases` |
| T-12 | FR-04 / FR-06; RQ-02 / RQ-05 | Run service-history and workload queries (original duplicate case). | Covered by T-15 and T-16; retained as an identifier alias. | `test_acceptance.CurrentAcceptanceTests.test_vehicle_history_and_common_repair_reports_exclude_uncompleted_repairs`<br>`test_acceptance.CurrentAcceptanceTests.test_workload_report_counts_active_work_and_keeps_idle_technicians`<br>**Alias:** no independent execution; inherits T-15’s report-detail gap and T-16’s workload evidence. |
| T-13 | FR-18 / SEC-01 | Use a finalized invoice (seeded or finalized through `sp_FinalizeInvoice`), then attempt a protected update and a direct DELETE under a temporary grant. Historical subcases: T-13a UPDATE; T-13b DELETE. | Modification or deletion is rejected and the finalized record remains unchanged. | **Direct:** `test_error_handling.ErrorHandlingTests.test_scheduling_and_workflow_conflicts_use_conflict_identifiers`<br>`test_acceptance.CurrentAcceptanceTests.test_finalized_invoice_and_append_only_audit_guards_survive_direct_grants`<br>`test_procedure_operations.ProcedureOperationTests.test_invoice_line_items_and_finalization_preserve_immutability_and_totals`<br>Public update/finalization and fault-granted DELETE are covered across separate disposable fixtures. |
| T-14 | FR-02; RQ-01 | Run the Daily Service Appointments query for a selected date. | Query returns appointments for that date with vehicle, technician, status, and appointment time. | `test_acceptance.CurrentAcceptanceTests.test_daily_appointment_report_uses_the_selected_day`<br>**Partial:** selected-day membership/order is asserted through appointment IDs; the projected vehicle/technician/status/time values are not individually asserted. |
| T-15 | FR-04; RQ-02 | Run the Vehicle Service History query for a selected vehicle. | Query returns completed repairs and parts used for that vehicle. | `test_acceptance.CurrentAcceptanceTests.test_vehicle_history_and_common_repair_reports_exclude_uncompleted_repairs`<br>**Partial:** completed/unfinished repair IDs are asserted, but the new completion uses no parts; returned part names/quantities are not reconciled. The same test separately asserts the RQ-03 common-repair count delta. |
| T-16 | FR-06; RQ-05 | Run the Shop Workload report. | Active appointment counts are correct for a busy technician; an idle technician remains with zero appointments. RQ-05 counts Scheduled, Checked In, and In Progress work. | **Direct:** `test_acceptance.CurrentAcceptanceTests.test_workload_report_counts_active_work_and_keeps_idle_technicians` |
| T-17 | FR-09; RQ-06 | Run the Parts Revenue Report. | Results show part names, total quantity used, and calculated parts revenue. Uses captured usage prices for completed repairs, independent of later catalog edits. | `test_acceptance.CurrentAcceptanceTests.test_revenue_report_uses_captured_prices_after_current_prices_change`<br>**Partial:** part ID, quantity, and exact captured-price revenue are asserted after repricing; the projected part name is not asserted. |
| T-18 | FR-03 / FR-20 | Complete a valid repair with valid parts usage. | Repair is completed, two PartsUsage rows are recorded, inventory decreases for both parts, audit triggers create AuditLog rows, and the transaction commits. | **Direct:** `test_acceptance.CurrentAcceptanceTests.test_two_part_completion_preserves_usage_prices_audit_and_shared_context` |
| T-19 | FR-19 | Attempt an invalid status transition, such as changing a Completed repair back to In Progress. | Operation is rejected and the record remains unchanged. | **Direct:** `test_acceptance.CurrentAcceptanceTests.test_two_part_completion_preserves_usage_prices_audit_and_shared_context` |
| T-20 | FR-18 / SEC-01 | Finalize an invoice, then attempt INSERT, UPDATE, and DELETE of its lines through public APIs or controlled direct-grant fault checks. Historical subcases: T-20a INSERT; T-20b DELETE. UPDATE is additional parent-scenario coverage, not a new subcase ID. | Operation is rejected and the invoice line items remain unchanged. | **Direct:** `test_procedure_operations.ProcedureOperationTests.test_invoice_line_items_and_finalization_preserve_immutability_and_totals`<br>`test_invoice_workflow.InvoiceWorkflowTests.test_totals_draft_noops_and_finalized_content_protection_remain`<br>`test_repair_financial_concurrency.RepairFinancialConcurrencyTests.test_raw_invoice_line_writes_cannot_hide_finalization_in_an_old_snapshot`<br>The original target checks line DELETE; added targets check UPDATE and all three direct operations, including old-snapshot bypass attempts and unchanged snapshots. |
| T-21 | FR-18 / SEC-01 | Finalize a repair estimate, then attempt to update or delete it or one of its line items. Historical subcases: T-21a header UPDATE; T-21b line UPDATE. Header/line DELETE coverage supplements the parent scenario. | Operation is rejected and the estimate and its line items remain unchanged. | **Direct:** `test_acceptance.CurrentAcceptanceTests.test_finalized_invoice_and_append_only_audit_guards_survive_direct_grants`<br>`test_procedure_operations.ProcedureOperationTests.test_estimate_line_items_decisions_totals_and_finalization`<br>`test_estimate_protection.EstimateProtectionTests.test_raw_amount_and_line_writes_and_deletion_are_blocked_in_all_decided_states`<br>The added protection test covers finalized header UPDATE/DELETE and line INSERT/UPDATE/DELETE with complete before/after snapshots. |
| T-22 | FR-08 / BR-07 / SEC-03 | Attempt to update or delete an existing AuditLog record. Historical subcases: T-22a UPDATE; T-22b DELETE. | Operation is rejected and the audit record remains unchanged. | **Direct:** `test_acceptance.CurrentAcceptanceTests.test_finalized_invoice_and_append_only_audit_guards_survive_direct_grants` |
| T-23 | FR-08 | Update an audited record without changing any of its values. | No new AuditLog record is created. Temporal no-op version/event behavior is independently covered by TemporalHistoryTests. | **Direct:** `test_acceptance.CurrentAcceptanceTests.test_invoice_noops_and_draft_line_edits_keep_the_audit_contract`<br>`test_temporal_history.TemporalHistoryTests.test_noop_updates_create_neither_versions_nor_events` |
| T-24 | FR-14 / FR-19 | Attempt to change a Completed appointment back to Scheduled. | Operation is rejected and the appointment remains unchanged. | **Direct:** `test_acceptance.CurrentAcceptanceTests.test_two_part_completion_preserves_usage_prices_audit_and_shared_context` |
| T-25 | FR-07 / FR-08 | Attempt booking from an unmapped native login or developer setup account while setting a claimed `@app_user_id` and responsible-person argument. | No operational person fallback exists; authority fails closed. Registered human calls may legitimately pass NULL actor assertions. | **Direct:** `test_build_accounts.BuildAccountTests.test_developer_setup_account_has_no_operational_person_fallback`<br>`test_reference_identity.ReferenceIdentityTests.test_unmapped_login_and_invalid_responsible_actor_fail_closed` |
| T-26 | FR-20 / BR-08 | Complete a repair with two parts where one lacks sufficient stock. | Stock validation rejects the call; durable business rows, usage, inventory, success audits, history, events, and contexts remain unchanged. The normal test logger appends one Rejected attempt; logging is best effort generally. | **Direct:** `test_acceptance.CurrentAcceptanceTests.test_completion_rejections_keep_inventory_history_and_audit_atomic` |
| T-27 | FR-07 / FR-19 / SEC-01 | Attempt to approve a repair estimate as a user who does not have the Manager role. | Operation is rejected and the estimate status remains unchanged. | **Direct:** `test_procedure_operations.ProcedureOperationTests.test_estimate_line_items_decisions_totals_and_finalization`<br>`test_estimate_workflow.EstimateWorkflowTests.test_approval_remains_manager_only_after_overbroad_grants_and_policy` |
| T-28 | FR-13 / SEC-03 | As Manager, call sp_AdjustPartInventory first without a reason, then with a reason. Historical subcases: T-28a missing reason; T-28b valid reasoned adjustment. | Missing reason is rejected; valid adjustment records the manager/session, old/new quantity, and supplied reason in audit/history. | **Direct:** `test_acceptance.CurrentAcceptanceTests.test_inventory_adjustment_requires_and_records_the_reason`<br>`test_procedure_operations.ProcedureOperationTests.test_inventory_operations_are_manager_only_and_preserve_reasons_and_constraints`<br>The acceptance target checks audit old/new quantity and reason; the added target checks manager/session/reason in current PartHistory. |
| T-29 | FR-07 / SEC-02 | As a Technician, change the status of a repair on an appointment assigned to a different technician. | Operation is rejected and the repair status remains unchanged. | **Direct:** `test_procedure_operations.ProcedureOperationTests.test_technician_cannot_modify_another_repair_even_with_noop_status` |
| T-30 | FR-12 / BR-10 | Call sp_CompleteRepair with a parts list where a negative quantity is offset by a duplicate entry for the same part. | Operation is rejected; no PartsUsage rows are added and inventory is unchanged. | **Direct:** `test_acceptance.CurrentAcceptanceTests.test_completion_rejections_keep_inventory_history_and_audit_atomic` |
| T-31 | FR-03 / FR-07 / SEC-02 | Attempt repair completion as an unauthorized Advisor, and attempt service escalation to an unauthorized responsible person. | Native EXECUTE and person/operation checks remain distinct gates; neither an asserted user nor delegation grants the person new rights. | **Direct:** `test_error_handling.ErrorHandlingTests.test_unauthorized_person_and_native_permission_errors_remain_distinct`<br>`test_reference_identity.ReferenceIdentityTests.test_service_delegation_is_scoped_and_cannot_escalate_person_permissions` |
| T-32 | FR-15 | Create an appointment for a vehicle that belongs to a different customer. | Operation is rejected because the vehicle does not belong to the customer. | **Direct:** `test_acceptance.CurrentAcceptanceTests.test_vehicle_technician_overlap_and_exact_back_to_back_boundary` |
| T-33 | BR-07 / FR-08 | Compare all source/history/event/context and operational success-audit values around rejected/rolled-back operations. | No successful data-change evidence survives rollback; separate structured Rejected attempt evidence is retained when logging succeeds. | **Direct:** `test_error_handling.ErrorHandlingTests.test_failed_operation_preserves_every_existing_data_history_and_audit_value`<br>`test_temporal_history.TemporalHistoryTests.test_transaction_rollback_removes_business_history_and_event_changes` |
| T-34 | FR-11; RQ-04 | Run the Low Parts Inventory report. | Parts below their configured minimum are listed; a part at exactly its minimum is excluded. | **Direct:** `test_acceptance.CurrentAcceptanceTests.test_low_inventory_report_uses_the_strict_minimum_boundary` |
| T-35 | FR-01 / BR-01 | Insert a customer with an existing CustomerID. | Insert is rejected by the primary key constraint. | **Direct:** `test_error_handling.ErrorHandlingTests.test_native_constraint_errors_are_not_replaced` |
| T-36 | FR-01 | Insert a vehicle with a VIN that already exists. | Insert is rejected by the UNIQUE constraint on VIN. | **Direct:** `test_error_handling.ErrorHandlingTests.test_native_constraint_errors_are_not_replaced` |
| T-37 | FR-01 | Create a customer with a missing or blank required name. | NULL Name is rejected by NOT NULL (1048); a whitespace-only name is rejected as VSM_REQUIRED_FIELD. No invalid customer is created. | **Direct:** `test_reference_identity.ReferenceIdentityTests.test_role_technician_links_and_required_text_are_validated`<br>`test_procedure_operations.ProcedureOperationTests.test_missing_records_invalid_inputs_and_original_diagnostics_are_stable`<br>The previous message-localization fault test did not submit a missing name; the added target submits SQL NULL and checks the unchanged customer count. |
| T-38 | FR-03 / FR-20 | As Technician, try the generic status API and ordinary direct UPDATE; separately use a temporary UPDATE grant to reach the completion-entry trigger guard. | Native DML is denied; technician status-only completion is rejected by VSM_COMPLETION_ENTRY_REQUIRED; stock-linked completion uses sp_CompleteRepair. | **Direct:** `test_acceptance.CurrentAcceptanceTests.test_parent_workflow_blocks_open_repair_closure_and_premature_completion`<br>`test_procedure_operations.ProcedureOperationTests.test_technician_completion_requires_existing_completion_entry_point`<br>`test_procedure_operations.ProcedureOperationTests.test_direct_writes_are_denied_on_every_business_table_for_every_role`<br>Ordinary DML is denied; the granted-DML test reaches the trigger, and the added API test checks VSM_COMPLETION_ENTRY_REQUIRED and unchanged In Progress state. |
| T-39 | FR-02 | Create an appointment with a duration of 1441 minutes (one over the maximum). | Procedure rejects the appointment. | **Direct:** `test_acceptance.CurrentAcceptanceTests.test_appointment_duration_boundaries_preserve_success_and_rejection` |
| T-40 | FR-02 | Create an appointment with a duration of 0 minutes (one under the minimum). | Procedure rejects the appointment. | **Direct:** `test_acceptance.CurrentAcceptanceTests.test_appointment_duration_boundaries_preserve_success_and_rejection` |
| T-41 | FR-12 / BR-10 | Complete a repair with a part quantity of 0. | Procedure rejects the parts list; business/usage/inventory/history remain unchanged. A separate Rejected attempt may be recorded. | **Direct:** `test_acceptance.CurrentAcceptanceTests.test_completion_rejections_keep_inventory_history_and_audit_atomic` |
| T-42 | FR-02 | Create an appointment with a duration of 1 minute (the minimum). | Appointment is created as Scheduled. | **Direct:** `test_acceptance.CurrentAcceptanceTests.test_appointment_duration_boundaries_preserve_success_and_rejection` |
| T-43 | FR-02 | Create an appointment with a duration of 1440 minutes (the maximum). | Appointment is created as Scheduled. | **Direct:** `test_acceptance.CurrentAcceptanceTests.test_appointment_duration_boundaries_preserve_success_and_rejection` |
| T-44 | FR-16 / BR-04 / BR-09 | Book the same vehicle and technician starting 1 minute before an existing appointment ends. | Procedure rejects the overlapping appointment. | **Direct:** `test_acceptance.CurrentAcceptanceTests.test_vehicle_technician_overlap_and_exact_back_to_back_boundary` |
| T-45 | FR-16 / BR-04 / BR-09 | Book the same vehicle and technician starting exactly when the existing appointment ends. | Back-to-back appointment is accepted (end time equal to start time is not an overlap). | **Direct:** `test_acceptance.CurrentAcceptanceTests.test_vehicle_technician_overlap_and_exact_back_to_back_boundary` |
| T-46 | FR-12 / BR-10 | Complete a repair using exactly the selected part's quantity on hand. | Repair is completed, usage is recorded, and inventory goes to 0. | **Direct:** `test_acceptance.CurrentAcceptanceTests.test_completion_accepts_exact_available_stock_and_leaves_zero` |
| T-47 | FR-08 / SEC-03 | Complete through sp_CompleteRepair and reschedule through sp_UpdateServiceAppointment; separately fault-test a granted direct statement. | One completion has one shared context for repair/usage/stock audit rows; public reschedule has a context; direct SQL rescheduling under a fault grant is rejected without success audit/history. | **Direct:** `test_acceptance.CurrentAcceptanceTests.test_two_part_completion_preserves_usage_prices_audit_and_shared_context`<br>`test_acceptance.CurrentAcceptanceTests.test_reschedule_audit_records_identity_and_direct_context_boundary`<br>`test_scheduling_concurrency.SchedulingConcurrencyTests.test_fault_grants_and_session_variables_cannot_bypass_controlled_scheduling` |
| T-48 | FR-08 / SEC-03 | Complete a repair requesting more of a part than is in stock, then check the audit log. | With the fixture logger available, the failed call leaves durable workflow data unchanged and appends exactly one Rejected audit row with actor, repair ID, context, and VSM_INSUFFICIENT_STOCK. Production logging remains best effort; the original error message is expected to be retained. | `test_acceptance.CurrentAcceptanceTests.test_completion_rejections_keep_inventory_history_and_audit_atomic`<br>`test_error_handling.ErrorHandlingTests.test_failed_completion_preserves_all_business_and_temporal_records`<br>**Partial:** rejection count/actor/repair/context/error ID and unchanged state are asserted; this stock-failure path does not compare stored ErrorMessage with the original diagnostic. |
| T-49 | FR-07 / SEC-02 | Inspect native technician grants and authenticate as tech_ben; read both filtered views and attempt table/view mutation. | No base appointment/repair access or view DML; SELECT shows assigned work only. Mutations require authorized assigned-work procedures. | **Direct:** `test_acceptance.CurrentAcceptanceTests.test_filtered_technician_reads_include_only_assigned_work`<br>`test_procedure_operations.ProcedureOperationTests.test_all_native_grants_are_read_or_authorized_execute_only`<br>`test_procedure_operations.ProcedureOperationTests.test_filtered_writable_view_cannot_bypass_procedure_only_access` |
| T-50 | FR-14 / FR-19 | Complete an appointment whose repair is still In Progress. | Update is rejected; an appointment cannot close while a repair is open. | **Direct:** `test_acceptance.CurrentAcceptanceTests.test_parent_workflow_blocks_open_repair_closure_and_premature_completion` |
| T-51 | FR-03 / FR-20 | Complete an In Progress repair whose appointment is only Checked In. | Procedure rejects the call; a repair can be completed only while its appointment is In Progress. | **Direct:** `test_acceptance.CurrentAcceptanceTests.test_parent_workflow_blocks_open_repair_closure_and_premature_completion` |
| T-52 | FR-16 / BR-09 | Reschedule an appointment into a time when its technician already has an active appointment. | Update is rejected with the same conflict check as a new booking. | **Direct:** `test_procedure_operations.ProcedureOperationTests.test_appointment_updates_preserve_overlap_reassignment_and_cancellation_rules` |
| T-53 | FR-17 | Insert a line item on a draft invoice whose LineTotal does not equal Quantity × UnitPrice. | Insert is rejected by the line-total CHECK constraint. | **Direct:** `test_acceptance.CurrentAcceptanceTests.test_provenance_and_financial_constraints_survive_accidental_grants` |
| T-54 | FR-08 / SEC-03 | Change the unit price of a line item on a draft invoice. | Update succeeds and one AuditLog row records the line-item change. | **Direct:** `test_acceptance.CurrentAcceptanceTests.test_invoice_noops_and_draft_line_edits_keep_the_audit_contract` |
| T-55 | FR-07 / SEC-01 | As Advisor, attempt `sp_DecideRepairEstimate`; separately, under a temporary RepairEstimate UPDATE grant, set `@app_user_id=1` and forge Manager approval with direct SQL. | The ordinary decision CALL is denied by native EXECUTE (1370). The fault-granted SQL approval rejects the forged actor with VSM_ACTOR_MISMATCH; naming a Manager supplies no authority. | **Direct:** `test_reference_identity.ReferenceIdentityTests.test_forged_person_is_rejected_and_real_session_is_audited`<br>These are two distinct entry gates; the test does not show an ordinarily unauthorized procedure CALL reaching its actor check. |
| T-56 | FR-15 | Move an appointment to a different vehicle. | Update is rejected; an appointment's vehicle is fixed when it is booked. | **Direct:** `test_acceptance.CurrentAcceptanceTests.test_provenance_and_financial_constraints_survive_accidental_grants` |
| T-57 | FR-08 / BR-01 | Change an appointment's ID, and change an invoice's creating user. | Both updates are rejected; record IDs and the creating user cannot change. | `test_acceptance.CurrentAcceptanceTests.test_provenance_and_financial_constraints_survive_accidental_grants`<br>**Partial:** appointment ID and appointment creator mutations are rejected. No direct test of changing an existing Invoice.CreatedByUserID was found; its immutable-creator guard exists in `sql/05_triggers_roles.sql`. Invoice creator spoofing on INSERT is a separate test, not equivalent UPDATE evidence. |

#### Relationship to the final Testing Plan

T-01–T-57 are detailed historical acceptance scenarios; TC-001–TC-040 are broader
final-plan scenarios. The following is a many-to-many cross-reference, not a
renumbering or a claim that each T case verifies its entire TC group.

| Acceptance scenario(s) | Testing Plan reference | Relationship and coverage boundary |
| --- | --- | --- |
| T-01, T-02, T-35, T-36, T-37, T-53 | TC-001–TC-002 | Master data, required fields, keys, VIN, parent integrity, and line-total formulas. TC-001’s three-customer/three-vehicle demonstration remains planned; T-01 creates one pair. |
| T-03, T-39, T-40, T-42, T-43 | TC-004 | Booking/creator and 0/1/1440/1441-minute boundaries; retain T-03’s timestamp assertion gap. |
| T-04, T-05, T-44, T-45, T-52 | TC-005–TC-007 | Duplicate/interval conflict, reassignment/reschedule, and exact adjacency. These T cases are sequential; TC-007 adds separate real concurrency tests. |
| T-06, T-19, T-24 | TC-003, TC-008 | Domain membership, forbidden transitions, and terminal-state protection; the broader TC also exercises revoked metadata and other workflow edges. |
| T-07, T-26, T-30, T-41, T-46 | TC-010–TC-011 | Invalid/insufficient/exact stock and duplicate-part normalization. TC-011 adds competing-consumer/locking cases beyond these sequential scenarios. |
| T-08, T-18 | TC-009 | Assigned completion, captured usage prices, stock deduction, and shared audit context. No manager override is implied. |
| T-09, T-33 | TC-010, TC-024–TC-025 | Injected late failure, transaction rollback, success-evidence cleanup, and separate rejection evidence. |
| T-10, T-22, T-23, T-47, T-48, T-54 | TC-016, TC-024–TC-025 | Reschedule, audit protection/no-op/context, draft invoice-line audit, and failed attempts. T-48’s stored-message comparison remains missing. |
| T-11, T-29, T-31, T-49 | TC-021–TC-022, TC-031 | Native permissions, assigned work, and delegated person/operation gates. OIDC and real-browser authorization have separate TC coverage below. |
| T-12 | TC-018–TC-019 | Alias for the selected-vehicle history and workload reports; no independent test or pass is added. |
| T-13, T-20, T-21, T-27 | TC-015–TC-017, TC-021 | Document finalization, manager decisions, header/line immutability. TC-017 includes additional financial races and snapshot defenses. |
| T-14, T-16 | TC-019 | Daily appointments and technician workload/idle counts; T-14’s projected-field values remain partially asserted. |
| T-15 | TC-018, TC-020 | Selected-vehicle history is partial for parts details; the same executable separately checks the common completed-repair count. |
| T-17, T-34 | TC-020 | Captured-price parts revenue and strict below-minimum inventory; T-17’s part-name assertion remains missing. |
| T-25, T-55 | TC-021–TC-022 | Setup/unmapped identity, real actor versus claimed Manager, and independent native EXECUTE denial. |
| T-28 | TC-014, TC-024 | Reasoned Manager stock adjustment and audit/history evidence; TC-014 also covers part create/edit, which this T case does not. |
| T-32, T-56, T-57 | TC-002, TC-004, TC-022, TC-024 | Booking ownership, fixed appointment vehicle, identifiers, and creator provenance; T-57 lacks a direct existing-invoice creator UPDATE test. |
| T-38, T-50, T-51 | TC-008–TC-009, TC-012, TC-021 | Dedicated completion entry, unfinished-repair closure prevention, and In Progress appointment prerequisite; closure is a separate procedure. |

Newer test areas have no equivalent legacy T case and must not be credited to a
native report or permission check simply to complete the mapping:

| Testing Plan reference | Separate current evidence and scope |
| --- | --- |
| TC-013 | [test_manager_override.py](../tests/test_manager_override.py): reasoned, manager-only, inventory-free override. Generic status completion remains prohibited. |
| TC-023, TC-028–TC-032 | [API/OIDC integration](../web/tests/api.integration.test.ts), [fresh GUI integration](../web/tests/gui-setup.integration.test.ts), [real browser audit](../web/tests/workflow-browser.integration.test.ts), and unit/component suites cover authentication, provisioning, forms, grids, drill-down, and role/assignment limits. [Playwright specs](../web/e2e) intercept API transport; they are rendering evidence, not real database authorization. T-11 native passwords do not establish browser authentication. |
| TC-026–TC-027 | [Build](../tests/test_build.py), [current CLI](../tests/test_current_build_cli.py), and [schema validation](../tests/test_schema_validation.py) tests cover fresh-only installation, read-only validation, drift and retired-upgrade refusal. They are not a current migration mechanism. |
| TC-033 | [test_warehouse_reporting.py](../tests/test_warehouse_reporting.py): disposable ODS → DuckDB appointments → MySQL AppointmentCounts, repeat/full refresh and recovery; not the technician-assignment report itself. |
| TC-034–TC-038 | [test_warehouse_model.py](../tests/test_warehouse_model.py), [test_warehouse_sweeps.py](../tests/test_warehouse_sweeps.py): dimensional grains/Unknowns, exact amounts, snapshots, full-source snapshot-diff sweeps, checkpoint rollback, and financial publication retry. T-17’s native parts report does not prove this pipeline. |
| TC-039 | [test_reporting_setup.py](../tests/test_reporting_setup.py) and additive financial setup in [test_warehouse_sweeps.py](../tests/test_warehouse_sweeps.py): separate reporting scope, guarded installation, and preservation. |
| TC-040 | [Read-only performance regression](../tests/test_demonstration.py) and [viewport specs](../web/e2e/viewport.spec.ts) exist. Current full-system large-dataset measurements remain planned; retained timing outputs are historical observations. |

**Requirement/traceability qualifications.** These associations retain the FRD’s
IDs and the Section 14 matrix. T-01 does not satisfy the full FR-01 three-record
acceptance volume. T-15 inherits the FR-04 report-level parts gap already recorded
in TC-018. T-03/T-14 and T-17 expose additional field-level assertion limits within
the broader FR-02 and FR-09 coverage. T-57 exposes an additional FR-08/BR-01
provenance evidence gap: the current acceptance map points to appointment-creator
checks, not an existing-invoice creator UPDATE. These are qualifications to review
alongside Section 14’s **Covered / not rerun** entries; that matrix is not modified
by this task. FR-15 remains booking validation plus inherited descendant association;
no independent customer/vehicle pair is supplied to repair/estimate/invoice creation.
FR-20’s repair/usage/stock/history/audit transaction is atomic; UC-02 appointment
closure is a later guarded call. No requirement is silently expanded to include
geographic assignment, actual labor expense/profit, production-scale CDC, or real
BI verification. Unknown-region/NULL-labor and cross-engine recovery limitations
remain those documented by the Testing Plan.

### Demonstration acceptance

For a **separate fresh disposable server**, follow the installation guide’s
[native SQL demonstration alternative](installation.md#alternative-native-sql-demonstration-only).
It replaces fresh GUI setup; do not install native demo roles/logins and then run
fresh GUI setup on the same server. With that guide’s verified executable, private
socket, and selected new ODS variables, run from the repository root:

```bash
python3 -B scripts/demo.py --mysql "$MYSQL_BIN" --socket "$DEV_SOCKET" \
  --database "$ODS_DATABASE"
```

[scripts/demo.py](../scripts/demo.py) authenticates the developer, Amy, Ben, and
Mike separately, verifies active default roles and current definitions, checks a
writable server and disposable naming, and refuses already-present demo records
before the first business write. Passwords come from private prompts or the four
`VSM_DEMO_*_PASSWORD` environment variables documented in the runner; no administrator
password or OIDC session is used. A `vsm_dev_*` name alone is not isolation, and
this review did not run the command against any database. Demo execution creates
business data but no objects, accounts, or grants.

Static inspection of [sql/demo.sql](../sql/demo.sql) confirms **20 labeled steps,
18 DEMO_CHECK checks, and nine expected rejections**. Each step runs under its
named native user; expected failures require the exact numeric error/SQLSTATE in
an independent fail-fast client. The advisor registers a customer/vehicle pair,
updates customer contact details, books/checks in/starts work, and opens a repair.
Ben reads assigned-work
views, starts/completes the repair with parts 1 and 4, and the advisor closes the
appointment separately. An estimate is created with a line, submitted, approved
by Mike, and finalized by Amy; Amy creates/finalizes a matching invoice. Mike
records a reasoned inventory delivery and reads protected temporal audit. The
checks cover attribution/shared context, usage, stock deductions, failed-completion
state, three repair history versions, empty protected contexts, and unchanged
object inventory (41 tables, six views, 48 routines, 187 triggers).

The nine rejection steps exercise overlap, forged identity, premature closing,
advisor completion/approval denial, technician customer/view DML denial,
insufficient stock, and the developer’s lack of an operational person. Native
report SELECTs display daily appointments, selected-vehicle history with parts,
common completed repairs, workload, low stock, and finalized invoice value by date.
Displayed report values are not all independently asserted DEMO_CHECK results;
the native parts-revenue RQ-06 has separate T-17 evidence. This demo performs no
DuckDB ETL, MySQL reporting publication, browser/OIDC login, or Power BI import.
Use the separate [GUI/warehouse checklist](installation.md#demo-checklist-and-verification)
and TC-023/TC-028–TC-039 for those distinct scopes; external-provider deployment
and actual BI verification remain manual/unverified.

[test_demonstration.py](../tests/test_demonstration.py),
`DemonstrationTests.test_clean_checkout_build_demo_permissions_inventory_history_and_read_only_validation`,
executes the production build/demo in an isolated cloned fixture, expects
`DEMO PASSED: 20 steps; 18 checks; 9 expected rejections`, compares stock/grants,
checks printed audit completeness, and proves read-only validation and repeated-demo
refusal preserve all rows. Other tests verify all-account authentication before
writes and non-disposable-name refusal. These are existing automated assertions,
not newly executed results; historical results remain attributed in the Testing
Plan. No demonstration was run as part of this documentation update.

## 14. Requirement traceability

Updated December 14, 2026 against the current repository and the [Testing Plan](testing-plan.md).
The Requirement column reproduces [FRD Section 5](FRD.md#5-functional-requirements)
verbatim; original IDs and scope are preserved. Each requirement appears once in
this matrix. TC identifiers refer to the existing Testing Plan scenarios, whose
suite references provide further detail. T-IDs in Section 13 remain historical
acceptance identifiers; RQ-IDs in Section 11 identify the current reporting SQL.
Neither replaces the Testing Plan's TC identifiers.

**Verification status:** **Covered / not rerun** means implementation and relevant
automated assertions were inspected, not that a fresh execution passed.
**Partial / not rerun** identifies an explicit acceptance-evidence gap.
**Review / not rerun** identifies an unresolved requirement interpretation.
No runtime tests or database operations were executed for this update. Previously
reported local results and documented demonstrations are attributed in
[Testing Plan Section 7](testing-plan.md#7-test-results); planned supplements and
manual deployment checks are not counted as executed verification.

**Shared implementation paths.** ODS table/FK/check definitions are in
[01_schema.sql](../sql/01_schema.sql), unique/secondary indexes in
[02_indexes.sql](../sql/02_indexes.sql), procedures in
[04_procedures.sql](../sql/04_procedures.sql), business/audit/history triggers in
[05_triggers_roles.sql](../sql/05_triggers_roles.sql), and views/RQ-01–RQ-06 in
[03_views_reports.sql](../sql/03_views_reports.sql). Trigger spellings below match
current SQL declarations. Native privileges are defined in
[08_application_security.sql](../sql/08_application_security.sql).
The shared GUI maintenance path is [the resource page](../web/src/app/manage/[resource]/page.tsx)
→ [MaintenanceApp](../web/src/components/maintenance-app.tsx) /
[MetadataForm](../web/src/components/metadata-form.tsx) →
[maintenance API](../web/src/app/api/maintenance/[resource]/route.ts) →
[maintenance service](../web/src/lib/server/maintenance.ts) / fixed
[bindings](../web/src/lib/server/maintenance-bindings.ts) → authorized procedure.
Primary operational routes retain these editors through their Record fields view.
Status/completion forms also use the [workflow API](../web/src/app/api/workflow/actions/route.ts);
read grids use [ViewportGrid](../web/src/components/viewport-grid.tsx) with
server-side filtering, bounded paging, and record drill-down.
Additional shared GUI coverage includes indicator-backed repair-type dropdowns,
part names beside Part IDs in Parts usage, and current directory names beside
stored audit UserIDs: [catalog tests](../web/tests/gui-metadata.test.ts) and
[demo browser tests](../web/tests/demo-browser.integration.test.ts). Audit names
are current labels, not historical snapshots; stored attribution is unchanged.

| Requirement ID | Requirement | Implementation | Test Case(s) | Verification Status |
| --- | --- | --- | --- | --- |
| FR-01 | The system shall store customer information and the vehicles that belong to each customer. | `Customer`, `Vehicle`; `Vehicle.CustomerID` FK and unique VIN; `sp_CreateCustomer`, `sp_UpdateCustomer`, `sp_CreateVehicle`, `sp_UpdateVehicle`. GUI customer/vehicle editors use the shared maintenance path. | TC-001, TC-002, TC-029, TC-032; [test_procedure_operations.py](../tests/test_procedure_operations.py), `test_customer_vehicle_and_technician_interfaces_preserve_full_editable_fields`; [gui-setup.integration.test.ts](../web/tests/gui-setup.integration.test.ts). | **Partial / not rerun.** CRUD coverage exists; the explicit three-customer/three-vehicle acceptance sequence remains planned in TC-001. |
| FR-02 | The system shall allow a Service Advisor to create, view, update, reschedule, and cancel a service appointment for an existing customer-owned vehicle. Each appointment shall record the appointment date and time, appointment status, service request description, assigned primary technician, vehicle, and the user who created the appointment. | `ServiceAppointment` links `Vehicle`, `Technician`, and creator `UserAccount`; `sp_CreateServiceAppointment`, `sp_UpdateServiceAppointment`, `sp_SetServiceAppointmentStatus`. [Booking page](../web/src/app/appointments/new/page.tsx), [creation service](../web/src/lib/server/appointment-creation.ts), [appointments API](../web/src/app/api/appointments/route.ts), and shared record actions. | TC-004–TC-007, TC-019, TC-029–TC-030, TC-032; [test_acceptance.py](../tests/test_acceptance.py), [test_appointment_workflow.py](../tests/test_appointment_workflow.py), [test_scheduling_concurrency.py](../tests/test_scheduling_concurrency.py), [api.integration.test.ts](../web/tests/api.integration.test.ts). | **Covered / not rerun.** Booking, reads, edits, rescheduling/cancellation, provenance, and conflicts have automated coverage. |
| FR-03 | The system shall allow technicians to record completed vehicle repairs and the parts used for the repair. | `Repair`, `PartsUsage`, `Part`; `sp_CreateRepair`, `sp_SetRepairStatus`, `sp_CompleteRepair`; `chk_Repair_Completion`, `trg_Repair_Status_Validate_bu`. [Repair page](../web/src/app/repairs/page.tsx) and shared workflow API/forms. Manager override uses only `sp_OverrideRepairCompletion` with a reason and consumes no parts. | TC-009, TC-011–TC-013, TC-029, TC-031–TC-032; [test_acceptance.py](../tests/test_acceptance.py), [test_repair_workflow.py](../tests/test_repair_workflow.py), [test_manager_override.py](../tests/test_manager_override.py), [workflow-browser.integration.test.ts](../web/tests/workflow-browser.integration.test.ts). | **Covered / not rerun.** Assigned completion/usage and the distinct override path are covered; generic status completion is forbidden. |
| FR-04 | The system shall allow authorized users to view a vehicle’s previous repairs and maintenance history. | `vw_VehicleServiceHistory` joins vehicle → appointment → completed repair → usage/part; RQ-02. [Maintenance bindings](../web/src/lib/server/maintenance-bindings.ts) expose read-only `service-history`; [record detail service](../web/src/lib/server/record-detail.ts) supplies authorized repair/parts detail. | TC-009, TC-018, TC-030–TC-031; [test_acceptance.py](../tests/test_acceptance.py), `test_vehicle_history_and_common_repair_reports_exclude_uncompleted_repairs`; [gui-setup.integration.test.ts](../web/tests/gui-setup.integration.test.ts). | **Partial / not rerun.** Report eligibility and GUI detail/access are covered; post-completion history-report part-name/quantity reconciliation remains a planned supplement. |
| FR-05 | The system shall prevent a service appointment from being created for a customer or vehicle that does not exist in the system, and every vehicle must belong to an existing customer. | `Vehicle.CustomerID` and `ServiceAppointment.VehicleID` FKs; `sp_CreateVehicle` and `sp_CreateServiceAppointment` check/preserve existing parents. Customer is resolved through the vehicle; an appointment has no separate CustomerID column. [Appointment lookup service](../web/src/lib/server/appointment-options.ts) restricts selections. | TC-002, TC-004; [test_acceptance.py](../tests/test_acceptance.py), provenance/constraint test; [test_error_handling.py](../tests/test_error_handling.py), `test_unknown_business_records_have_stable_not_found_codes`; [api.integration.test.ts](../web/tests/api.integration.test.ts). | **Covered / not rerun.** Nonexistent parents and invalid booking selections have rejection coverage. |
| FR-06 | The system shall provide a workload report showing scheduled appointments and technician assignments. | `vw_TechnicianWorkload` and RQ-05 retain technician assignments and idle technicians; RQ-01 lists scheduled work by date. GUI `workload` uses [maintenance bindings](../web/src/lib/server/maintenance-bindings.ts). Reporting extension: [refresh_warehouse.py](../scripts/refresh_warehouse.py) publishes date/status `AppointmentCounts` from DuckDB appointments; counts supplement the assignment report. | TC-019, TC-030, TC-033; [test_acceptance.py](../tests/test_acceptance.py), `test_workload_report_counts_active_work_and_keeps_idle_technicians`; [test_warehouse_reporting.py](../tests/test_warehouse_reporting.py); GUI/API tests under TC-030. | **Covered / not rerun.** Native workload/assignment report is covered. Appointment ETL defaults to increasing-ID inserts; updates/deletes require full mode. |
| FR-07 | The system shall restrict what users can view or change based on their role. | `UserAccount`, `UserRolePolicy`, `DatabasePrincipal`, `RoleProcedurePermission`, `PrincipalDelegation`, `sp_ResolveActor`; native roles allow SELECT/authorized EXECUTE, no business DML. [OIDC routes](../web/src/lib/server/oidc-routes.ts), [workflow authentication](../web/src/lib/server/workflow-auth.ts), [encrypted Redis sessions](../web/src/lib/server/session-store.ts), [read authorization](../web/src/lib/server/read-authorization.ts), and [service provisioner](../scripts/provision_service.py) enforce independent gates. | TC-021–TC-023, TC-027–TC-028, TC-030–TC-032, TC-039; [test_procedure_operations.py](../tests/test_procedure_operations.py), [test_service_provisioning.py](../tests/test_service_provisioning.py), [api.integration.test.ts](../web/tests/api.integration.test.ts), [test_reporting_setup.py](../tests/test_reporting_setup.py). | **Covered / not rerun.** Native/API/browser restrictions exist. External deployment certification and dedicated financial publisher/BI permissions remain unverified. |
| FR-08 | The system shall create an audit-log entry for creates, updates, completions, cancellations, approvals, finalizations, status changes, technician reassignments, inventory adjustments, and parts-usage changes involving protected operational records. Each entry shall include the responsible user, timestamp, action, affected entity, affected record identifier, and relevant old and new values. | `AuditLog` operational triggers, 17 mirrored histories, `TemporalEvent`, protected operation/temporal contexts; `vw_AuditTrail`, `sp_ListAuditTrail`, service wrapper `sp_ListAuditTrailForActor`. [Audit API](../web/src/app/api/audit/route.ts), [history API](../web/src/app/api/history/route.ts), [temporal API](../web/src/app/api/audit-trail/route.ts), [audit workspace](../web/src/components/audit-workspace.tsx), and [temporal UI](../web/src/components/temporal-trail.tsx). | TC-013, TC-022, TC-024–TC-025, TC-027–TC-028, TC-030, TC-032; [test_temporal_history.py](../tests/test_temporal_history.py), [test_error_handling.py](../tests/test_error_handling.py), [test_acceptance.py](../tests/test_acceptance.py), [api.integration.test.ts](../web/tests/api.integration.test.ts). | **Covered / not rerun.** Successful changes have transactional evidence. Rejected-attempt logging is best effort; snapshot unknowns remain unknown; master/policy changes use temporal history. |
| FR-09 | The system shall provide reports showing common repairs and revenue from parts. | RQ-03 counts completed repairs; RQ-06 sums captured `PartsUsage.UnitSellingPriceAtTimeOfUse`. [DuckDB model](../sql/warehouse/schema.sql): `analytics.FactInvoice`, `FactRepair`, `FactPartsUsage`, `DimAppointment`, `DimPart`, `DimDate`, `DimRegion`; independent quarterly aggregates. `ServiceAppointment.RegionID` and `Repair.ActualLaborCost` supply service geography and recorded labor expense through Manager-only `sp_SetAppointmentRegion` / `sp_RecordRepairLaborCost`. [warehouse_model.py](../scripts/warehouse_model.py), [load_warehouse.py](../scripts/load_warehouse.py), [sweep_warehouse.py](../scripts/sweep_warehouse.py), and [warehouse_sweeps.py](../scripts/warehouse_sweeps.py) reconcile/load/publish `QuarterlyFinancials` and `FinancialPublication` in separate [MySQL reporting](../sql/reporting/financial.sql). | TC-020, TC-034–TC-038; [test_acceptance.py](../tests/test_acceptance.py), `test_revenue_report_uses_captured_prices_after_current_prices_change`; [test_warehouse_model.py](../tests/test_warehouse_model.py), [test_warehouse_sweeps.py](../tests/test_warehouse_sweeps.py), [test_regional_financials.py](../tests/test_regional_financials.py), [test_demo_seed.py](../tests/test_demo_seed.py). | **Covered / not rerun.** Core reports, regional/labor-cost corrections, missing-cost coverage, and reconciled changed/no-op publication have tests. Unknown/NULL remains explicit when source evidence is missing; actual BI and current scale verification are pending. |
| FR-10 | The system shall allow service advisors to create repair estimates and invoices for vehicle service appointments. | `RepairEstimate`, `Invoice` reference `ServiceAppointment` and creating `UserAccount`; unique AppointmentID per document type; `sp_CreateRepairEstimate`, `sp_CreateInvoice`. [Estimates page](../web/src/app/estimates/page.tsx), [invoices page](../web/src/app/invoices/page.tsx), and shared maintenance create/read actions; invoices require a completed appointment. | TC-015–TC-016, TC-029, TC-032; [test_procedure_operations.py](../tests/test_procedure_operations.py), estimate/invoice lifecycle methods; [test_estimate_workflow.py](../tests/test_estimate_workflow.py), [test_invoice_workflow.py](../tests/test_invoice_workflow.py), [gui-setup.integration.test.ts](../web/tests/gui-setup.integration.test.ts). | **Covered / not rerun.** Advisor creation/retrieval, valid parents, uniqueness, and provenance have coverage. |
| FR-11 | The system shall allow authorized users to create, view, and update part inventory records, including part number, part name, quantity on hand, unit cost, unit selling price, and minimum inventory level. | `Part` has unique PartNumber and nonnegative stock/cost/price/minimum checks; Manager `sp_CreatePart`, `sp_UpdatePart`, `sp_AdjustPartInventory`. [Parts page](../web/src/app/parts/page.tsx) and shared metadata editor expose role-appropriate fields/actions; adjustment requires a reason. | TC-014, TC-020, TC-029, TC-032; [test_procedure_operations.py](../tests/test_procedure_operations.py), `test_inventory_operations_are_manager_only_and_preserve_reasons_and_constraints`; [gui-setup.integration.test.ts](../web/tests/gui-setup.integration.test.ts). | **Covered / not rerun.** Manager writes and advisor reads follow the FRD current-procedure clarification; original role-list wording is not a grant of advisor inventory writes. |
| FR-12 | The system shall validate available inventory before recording parts usage and shall prevent parts usage from creating a negative quantity on hand. | `sp_CompleteRepair` validates positive usage and locks current `Part` stock in PartID order before consumption; `PartsUsage` FKs/quantity checks and `Part.QuantityOnHand >= 0` guard integrity. Shared repair form/API delegates authoritative stock checks to MySQL. | TC-010–TC-011, TC-032; [test_acceptance.py](../tests/test_acceptance.py), exact-stock/rejected-completion tests; [test_repair_financial_concurrency.py](../tests/test_repair_financial_concurrency.py), shared-last-stock test; [workflow-browser.integration.test.ts](../web/tests/workflow-browser.integration.test.ts), stock-failure recovery. | **Covered / not rerun.** Insufficient/exact stock, invalid quantities, and concurrent consumption are covered. |
| FR-13 | The system shall reduce inventory quantity when parts usage is recorded and shall record authorized inventory adjustments in the audit log. | `sp_CompleteRepair` writes `PartsUsage` and deducts `Part.QuantityOnHand` in one transaction; `trg_PartsUsage_Audit_ai`, `trg_PartInventory_Audit_au`, and temporal writers retain evidence. `sp_AdjustPartInventory` is Manager-only with mandatory reason. | TC-009, TC-011, TC-014, TC-032; [test_acceptance.py](../tests/test_acceptance.py), two-part completion and inventory-reason tests; [test_procedure_operations.py](../tests/test_procedure_operations.py), inventory maintenance; [test_repair_financial_concurrency.py](../tests/test_repair_financial_concurrency.py). | **Covered / not rerun.** Deduction, captured prices, audited adjustments, concurrency, and rollback have coverage. |
| FR-14 | The system shall allow service advisors to view, update, reschedule, and cancel non-completed service appointments. | `sp_UpdateServiceAppointment`, `sp_SetServiceAppointmentStatus`; `trg_ServiceAppointment_Status_Validate_bu`, `trg_ServiceAppointment_Schedule_Validate_bu`; terminal/unfinished-repair guards and reasoned cancellation. [Appointments page](../web/src/app/appointments/page.tsx), list/detail API, and shared record forms/actions. | TC-005, TC-007, TC-012, TC-032; [test_procedure_operations.py](../tests/test_procedure_operations.py), appointment update/reassignment/cancellation test; [test_appointment_workflow.py](../tests/test_appointment_workflow.py), [test_scheduling_concurrency.py](../tests/test_scheduling_concurrency.py), [test_repair_closure_metadata.py](../tests/test_repair_closure_metadata.py). | **Covered / not rerun.** Reads/edits/rescheduling/cancellation and terminal-state/concurrent closure defenses have coverage. |
| FR-15 | The system shall validate that the selected vehicle belongs to the selected customer before a service appointment, estimate, repair, or invoice is created. | `Vehicle.CustomerID` FK and ownership check in `sp_CreateServiceAppointment`; appointment VehicleID is immutable. `sp_CreateRepair`, `sp_CreateRepairEstimate`, and `sp_CreateInvoice` reference the existing AppointmentID, deriving vehicle/customer context rather than accepting another customer/vehicle pair. | TC-002, TC-004, TC-015–TC-016, TC-032; [test_acceptance.py](../tests/test_acceptance.py), ownership-conflict and immutable-provenance tests; [test_procedure_operations.py](../tests/test_procedure_operations.py), descendant creation; [api.integration.test.ts](../web/tests/api.integration.test.ts). | **Review / not rerun.** Booking rejection and inherited association are covered; confirm that inheritance satisfies the FRD wording for each descendant creation. |
| FR-16 | The system shall prevent a technician from being assigned to conflicting active appointments, based on the defined appointment scheduling rule. | `sp_CreateServiceAppointment`, `sp_UpdateServiceAppointment`; vehicle/ordered technician resource locks and current overlap reads; `trg_ServiceAppointment_Schedule_Validate_bu`; `idx_ServiceAppointment_Technician_DateTime`. Active intervals exclude exact end/start adjacency; released terminal slots are reusable. | TC-006–TC-007, TC-032; [test_acceptance.py](../tests/test_acceptance.py), `test_vehicle_technician_overlap_and_exact_back_to_back_boundary`; [test_scheduling_concurrency.py](../tests/test_scheduling_concurrency.py); [gui-setup.integration.test.ts](../web/tests/gui-setup.integration.test.ts). | **Covered / not rerun.** Booking/reschedule/reassignment conflicts, boundaries, stale snapshots, and competing writers have coverage. |
| FR-17 | The system shall store line-item details for repair estimates and invoices, including description, quantity, unit price, and line total. | `EstimateLineItem` composite key and `InvoiceLineItem` key/parent FKs; `chk_EstimateLineItem_LineTotal`, `chk_InvoiceLineItem_LineTotal`. `sp_CreateEstimateLineItem`, `sp_UpdateEstimateLineItem`, `sp_DeleteEstimateLineItem` and corresponding InvoiceLineItem procedures; shared line editors preserve keys and exact decimals. | TC-002, TC-015–TC-017, TC-029, TC-032; [test_procedure_operations.py](../tests/test_procedure_operations.py), estimate/invoice line tests; [test_estimate_protection.py](../tests/test_estimate_protection.py), [gui-setup.integration.test.ts](../web/tests/gui-setup.integration.test.ts). | **Covered / not rerun.** Descriptions, quantities, prices, formulas, multiple lines, and protected mutations have coverage. |
| FR-18 | The system shall prevent finalized estimates and invoices from being directly updated or deleted. | `trg_RepairEstimate_Validate_bu`, `trg_RepairEstimate_Validate_bd`, `trg_Invoice_Validate_bu`, `trg_Invoice_Validate_bd`, and line-item validation triggers; parent locks, `sp_FinalizeRepairEstimate`, `sp_FinalizeInvoice`. GUI [maintenance service](../web/src/lib/server/maintenance.ts) suppresses edits to locked content; native guards remain authoritative. | TC-017, TC-032; [test_estimate_protection.py](../tests/test_estimate_protection.py), [test_invoice_workflow.py](../tests/test_invoice_workflow.py), [test_repair_financial_concurrency.py](../tests/test_repair_financial_concurrency.py), [test_acceptance.py](../tests/test_acceptance.py), direct-grant finalized-record guards. | **Covered / not rerun.** Finalized header/line update/delete defenses, old snapshots, and concurrent edits have coverage; delivered roles have no direct DML. |
| FR-19 | The system shall maintain controlled status values and enforce valid status transitions for appointments, repairs, estimates, and invoices. | `IndicatorValue` domain FKs; `WorkflowState`, `WorkflowTransition`, `WorkflowTransitionRole`; internal `sp_ValidateWorkflowTransition` plus lifecycle triggers. Typed appointment/repair/estimate/invoice operations and GUI [metadata service](../web/src/lib/server/metadata.ts), [action presentation](../web/src/lib/server/workflow-presentation.ts), and [record-detail forms](../web/src/components/record-detail.tsx) enforce eligible actions. | TC-003, TC-008, TC-012–TC-013, TC-015–TC-016, TC-032; [test_reference_identity.py](../tests/test_reference_identity.py), [test_workflow_metadata.py](../tests/test_workflow_metadata.py), four [appointment](../tests/test_appointment_workflow.py)/[repair](../tests/test_repair_workflow.py)/[estimate](../tests/test_estimate_workflow.py)/[invoice](../tests/test_invoice_workflow.py) policy suites. | **Covered / not rerun.** Domain membership, exact edges/roles, revoked/missing policy, no-ops, terminal states, and protected completion paths have coverage. |
| FR-20 | The system shall process repair completion, parts usage, inventory deduction, maintenance-history availability, and audit creation as a single database transaction. | `sp_CompleteRepair` owns START TRANSACTION/COMMIT/ROLLBACK; parent/repair/ordered-stock locks; `Repair`, `PartsUsage`, `Part`, operational audit, mirrored histories, and `TemporalEvent` share commit/rollback. [workflow-write.ts](../web/src/lib/server/workflow-write.ts) uses a fresh write connection without a caller transaction. | TC-009–TC-011, TC-025, TC-032; [test_reference_identity.py](../tests/test_reference_identity.py), `test_late_repair_failure_rolls_back_context_stock_and_success_audits`; [test_temporal_history.py](../tests/test_temporal_history.py), [test_error_handling.py](../tests/test_error_handling.py), [workflow-browser.integration.test.ts](../web/tests/workflow-browser.integration.test.ts). | **Covered / not rerun.** Atomic normal completion and late-failure rollback are covered. Appointment closure is separate; UC-02 wording needs clarification, and override does not consume inventory. |

### Shared prerequisites, extensions, and evidence limits

- **Installation/validation:** [accounts.py](../scripts/accounts.py),
  [build.py](../scripts/build.py), [schema_validation.py](../scripts/schema_validation.py),
  [setup_gui.py](../scripts/setup_gui.py), and the reviewed
  [schema contract](../sql/schema_contract.json) support every operational row.
  TC-026–TC-028 link to fresh-build, validation, and GUI-provisioning suites;
  [07_tests.sql](../sql/07_tests.sql) supplies 77 default-demo installation assertions
  (54 with the fixtures-only profile) alongside 287-object verification. These
  are prerequisites, not proof of each workflow.
  Current builds are fresh-only; retired upgrade options are rejected, not
  current migration implementations.
- **Warehouse/reporting extensions:** TC-033 supplements appointment reporting;
  TC-034–TC-038 cover dimensional transforms, exact-decimal reconciliation,
  consistent snapshots, incremental application, and publication recovery.
  [setup_reporting.py](../scripts/setup_reporting.py) creates separate
  [appointment reporting](../sql/reporting/setup.sql) and financial tables;
  its explicit additive financial installation is covered by TC-039. Financial
  sweeps use `etl.SourceRows` / `etl.SweepState` from
  [sweep_state.sql](../sql/warehouse/sweep_state.sql), scan all supported source
  projections, and apply deltas transactionally. They are distinct from the
  appointment insert-watermark pipeline. [publish_financials](../scripts/warehouse_sweeps.py)
  commits reporting separately after DuckDB; retry is recoverable, not a
  distributed transaction. DuckDB relationships are validated before commit;
  PK/UNIQUE/CHECK constraints are physical. The [regional financial extension](regional-financial-reporting.md)
  implements reasoned Manager region/labor-expense corrections; missing evidence
  remains Unknown/NULL. No automatic warehouse migration, cash-receipt ledger,
  or net-profit calculation is implied. These extensions have no independent FRD IDs.
- **Evidence boundaries:** TC-001's three-record demonstration and TC-018's
  report-level parts reconciliation are planned supplements. The real-browser
  TC-032 audit has [previously reported local evidence](workflow-audit.md), whereas
  [web/e2e](../web/e2e) browser rendering tests intercept API transport. Private
  OIDC/Redis tests do not certify external deployment. The
  [installation checklist](installation.md#demo-checklist-and-verification)
  and [SQL demo](../sql/demo.sql) define manual demonstrations, not a current pass.
  Actual Power BI, a single real-browser-to-ETL-to-BI run, dedicated financial
  publisher/BI privileges, and current large-data capacity remain unverified.
  TC-040 includes existing read-only plan/viewport regressions and historical
  measurements; current full-system load testing is still planned. A complete
  mapping does not mean complete acceptance verification.

### Confirmed wording discrepancies retained for review

The [Testing Plan coverage findings](testing-plan.md#8-coverage-gaps) retain an
earlier source baseline. Its Unknown/NULL-only regional/labor-cost statements
predate the extension now traced under FR-09. Other TDD sections and the Testing
Plan are preserved by this matrix-only update:

- Section 4's single-schema/UI-outside-scope wording predates the implemented
  GUI, DuckDB, and separate MySQL reporting architecture. The matrix includes
  those extensions without changing the FRD's intended operational scope.
- Section 10's paragraph after the typed-interface table describes Manager
  generic status completion; current SQL and tests prohibit it. The dedicated
  reasoned override and normal atomic completion are the current paths.
- The FRD's final current-procedure clarification reserves inventory writes for
  Managers and gives advisors parts reads. Original direct INSERT/UPDATE
  acceptance examples denote business effects, not delivered native DML rights.
  Interval overlap and exact adjacency, rather than only equal start times,
  determine scheduling conflicts.
- The descendant-ownership and UC-02 appointment-closure interpretations remain
  explicitly flagged in the matrix. The normal repair transaction satisfies the
  listed atomic repair/usage/stock/history/audit boundary; it does not close its
  appointment automatically. Rejection logging is best effort, and repeated
  non-unique creates have no general idempotency guarantee.
- Section 13's 322-test inventory, 12 schema-validation tests, and 219
  IndicatorValue fixture rows are stale: source inspection identifies 414 Python
  test-method definitions, 14 schema-validation tests, and a current SQL assertion
  of 463 indicator rows. Earlier GUI setup counts are historical; current setup
  has 362 GUI catalog rows, 35 service EXECUTEs, and 59 delegations. Counts describe inventory/configuration,
  not new execution results; the matrix uses the Testing Plan's attributed evidence.

### Security and cross-cutting verification

| Requirement | Current schema/object enforcement | Executable evidence |
| --- | --- | --- |
| SEC-01: Decisions/final records | sp_DecideRepairEstimate manager gate; verified approver/finalizer; immutable finalized parent/lines | T-13, T-20, T-21, T-27, T-55; `test_procedure_operations.ProcedureOperationTests.test_estimate_line_items_decisions_totals_and_finalization`; `test_procedure_operations.ProcedureOperationTests.test_invoice_line_items_and_finalization_preserve_immutability_and_totals` |
| SEC-02: Technician restrictions | Native read/EXECUTE role, own-work views via DatabasePrincipal, assigned-work procedure checks; no direct table/view DML | T-11, T-29, T-31, T-38, T-49; `test_procedure_operations.ProcedureOperationTests.test_all_native_grants_are_read_or_authorized_execute_only` |
| SEC-03 / BR-07: Auditability | AuditLog success/rejection evidence; immutable logs; mirrored source histories and TemporalEvent; verified person/session/context | T-10, T-22, T-33, T-47, T-48, T-54; `test_temporal_history.TemporalHistoryTests.test_history_is_protected_even_after_accidental_direct_dml_grants` |
| Reference/identity/provenance | IndicatorValue domain FKs; UserRolePolicy; DatabasePrincipal; PrincipalDelegation; RoleProcedurePermission; OperationContext | `test_reference_identity.ReferenceIdentityTests.test_unknown_and_wrong_domain_codes_are_rejected`; `test_reference_identity.ReferenceIdentityTests.test_service_context_cannot_be_forged_with_variables_or_direct_writes`; `test_reference_identity.ReferenceIdentityTests.test_creators_and_premature_completion_metadata_cannot_be_forged` |
| Error/rollback contract | fn_ApplicationErrorID, fn_ErrorClass, fn_ErrorCallerAction; private structured rejection helpers; original RESIGNAL | `test_error_handling.ErrorHandlingTests.test_every_application_identifier_is_unique_and_classified_without_message_text`; `test_error_handling.ErrorHandlingTests.test_real_deadlock_in_public_procedure_retains_exact_rejection_diagnostics`; `test_procedure_operations.ProcedureOperationTests.test_secondary_logger_failure_preserves_original_error_and_rollback` |
| Installation/definition safety | Fresh builder, preflight-before-DROP, sql/schema_contract.json, read-only schema validation; no installed-version machinery | `test_build.SafeBuildTests.test_existing_database_preserves_business_and_audit_rows`; `test_current_build_cli.CurrentBuildCLITests.test_validation_preserves_all_data_runtime_policy_principals_and_grants`; `test_demonstration.DemonstrationTests.test_clean_checkout_build_demo_permissions_inventory_history_and_read_only_validation` |
