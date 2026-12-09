# Implemented DuckDB warehouse ER diagram

This diagram describes the one supported logical `analytics` model.
The [DDL](../sql/warehouse/schema.sql) is authoritative. Its internal schema
version is 3. PK/UNIQUE/CHECK constraints are physical; cross-table relationships
are validated transactionally for every managed load or sweep. FK labels in
the diagram denote those logical relationships. The
[metric/grain definitions](warehouse-model.md) specify eligibility and date roles.
It is separate from the [ODS ERD](erd.md), with the [regional extensions](regional-financial-reporting.md).

```mermaid
erDiagram
    DimDate {
        INTEGER DateKey PK
        DATE FullDate UK
        INTEGER CalendarYear
        INTEGER CalendarQuarter
        INTEGER QuarterKey
    }
    DimRegion {
        INTEGER RegionKey PK
        VARCHAR RegionCode UK
        VARCHAR RegionName
        VARCHAR AssignmentBasis
    }
    DimPart {
        BIGINT PartKey PK
        BIGINT SourcePartID UK
        VARCHAR PartNumber
        VARCHAR PartName
    }
    DimAppointment {
        BIGINT AppointmentKey PK
        BIGINT SourceVehicleID
        BIGINT SourceCustomerID
        INTEGER AppointmentDateKey FK
        INTEGER RegionKey FK
        TIMESTAMP AppointmentDateTime
        VARCHAR SourceStatus
    }
    FactInvoice {
        BIGINT InvoiceID PK
        BIGINT AppointmentKey FK,UK
        INTEGER InvoiceDateKey FK
        INTEGER FinalizationDateKey FK
        INTEGER RegionKey FK
        DECIMAL_18_2 InvoiceAmount
        BIGINT SourceLineCount
        UUID LoadID FK
    }
    FactRepair {
        BIGINT RepairID PK
        BIGINT AppointmentKey FK
        INTEGER RepairDateKey FK
        INTEGER CompletionDateKey FK
        INTEGER RegionKey FK
        DECIMAL_7_2 LaborHours
        DECIMAL_28_2 ActualLaborCost
        UUID LoadID FK
    }
    FactPartsUsage {
        BIGINT PartsUsageID PK
        BIGINT RepairID FK
        BIGINT AppointmentKey FK
        BIGINT PartKey FK
        BIGINT SourcePartID
        INTEGER CompletionDateKey FK
        INTEGER RecordedDateKey FK
        INTEGER RegionKey FK
        DECIMAL_18_2 UnitCostAtUse
        DECIMAL_18_2 UnitSellingPriceAtUse
        DECIMAL_28_2 CapturedPartsCost
        DECIMAL_28_2 CapturedPartsSalesValue
        UUID LoadID FK
    }
    LoadState {
        UUID LoadID PK
        INTEGER SchemaVersion
        VARCHAR SourceServerUUID
        VARCHAR SourceDatabase
        TIMESTAMP SnapshotStartedUTC
        TIMESTAMP SnapshotFinishedUTC
        JSON Reconciliation
    }
    DimDate ||--o{ DimAppointment : booking_date
    DimDate ||--o{ FactInvoice : invoice_and_finalization_dates
    DimDate ||--o{ FactRepair : repair_and_completion_dates
    DimDate ||--o{ FactPartsUsage : completion_and_recorded_dates
    DimRegion ||--o{ DimAppointment : unknown_until_supported
    DimRegion ||--o{ FactInvoice : region
    DimRegion ||--o{ FactRepair : region
    DimRegion ||--o{ FactPartsUsage : region
    DimPart ||--o{ FactPartsUsage : captured_usage
    DimAppointment ||--o| FactInvoice : at_most_one_invoice
    DimAppointment ||--o{ FactRepair : completed_repairs
    DimAppointment ||--o{ FactPartsUsage : usage_context
    FactRepair ||--o{ FactPartsUsage : completed_repair_usage
    LoadState ||--o{ FactInvoice : loaded_in
    LoadState ||--o{ FactRepair : loaded_in
    LoadState ||--o{ FactPartsUsage : loaded_in
```

`DECIMAL_18_2` denotes SQL `DECIMAL(18,2)` (similarly for the other decimal types).
Dates use one physical dimension with distinct FK roles. No fact-to-invoice-line
join is modeled: source line items have no repair/part key. The fact-to-repair
relationship supports trace/drilldown, not summing repair hours after usage joins.
All region keys currently reference Unknown 0; actual labor cost remains NULL.
The main-schema appointment tables and MySQL `AppointmentCounts` are preserved.

For incremental execution, the separate [ETL state DDL](../sql/warehouse/sweep_state.sql)
adds `etl.SourceRows` (one composite source-table/key payload) and
`etl.SweepState` (one instance/revision/generation/digest checkpoint). Checkpoint
and target deltas commit atomically; see the [sweep contract](warehouse-sweeps.md).
The separate MySQL [financial DDL](../sql/reporting/financial.sql) stores one
`QuarterlyFinancials` row per quarter/region and a singleton
`FinancialPublication` revision/ownership record. These do not change fact grains.
