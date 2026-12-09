-- DuckDB schema v3. PK/UNIQUE/CHECK constraints remain. Cross-table relationships
-- are checked by validate_relationships before commit so transactional deltas can
-- delete/update related rows despite DuckDB FK delete limitations.
CREATE SCHEMA analytics;

CREATE TABLE analytics.LoadState (
    LoadID UUID PRIMARY KEY,
    Singleton INTEGER NOT NULL UNIQUE CHECK (Singleton = 1),
    SchemaVersion INTEGER NOT NULL,
    DefinitionHash VARCHAR NOT NULL,
    CatalogHash VARCHAR NOT NULL,
    SourceServerUUID VARCHAR NOT NULL,
    SourceDatabase VARCHAR NOT NULL,
    SnapshotStartedUTC TIMESTAMP NOT NULL,
    SnapshotFinishedUTC TIMESTAMP NOT NULL,
    LoadedUTC TIMESTAMP NOT NULL,
    ExtractedCounts JSON NOT NULL,
    Reconciliation JSON NOT NULL
);

CREATE TABLE analytics.DimDate (
    DateKey INTEGER PRIMARY KEY,
    FullDate DATE UNIQUE,
    CalendarYear INTEGER,
    CalendarQuarter INTEGER,
    CalendarMonth INTEGER,
    DayOfMonth INTEGER,
    QuarterKey INTEGER NOT NULL,
    CHECK (DateKey >= 0),
    CHECK (CalendarQuarter BETWEEN 1 AND 4)
);

CREATE TABLE analytics.DimRegion (
    RegionKey INTEGER PRIMARY KEY,
    RegionCode VARCHAR NOT NULL UNIQUE,
    RegionName VARCHAR NOT NULL,
    AssignmentBasis VARCHAR NOT NULL
);

CREATE TABLE analytics.DimPart (
    PartKey BIGINT PRIMARY KEY,
    SourcePartID BIGINT UNIQUE,
    PartNumber VARCHAR,
    PartName VARCHAR
);

CREATE TABLE analytics.DimAppointment (
    AppointmentKey BIGINT PRIMARY KEY,
    SourceVehicleID BIGINT NOT NULL,
    SourceCustomerID BIGINT,
    AppointmentDateKey INTEGER NOT NULL,
    RegionKey INTEGER NOT NULL,
    AppointmentDateTime TIMESTAMP NOT NULL,
    SourceStatus VARCHAR NOT NULL
);

-- One row per finalized InvoiceID. Header value is never repeated per line/repair.
CREATE TABLE analytics.FactInvoice (
    InvoiceID BIGINT PRIMARY KEY,
    AppointmentKey BIGINT NOT NULL UNIQUE,
    InvoiceDateKey INTEGER NOT NULL,
    FinalizationDateKey INTEGER NOT NULL,
    RegionKey INTEGER NOT NULL,
    SourceStatus VARCHAR NOT NULL CHECK (SourceStatus = 'Finalized'),
    FinalizedAt TIMESTAMP,
    InvoiceAmount DECIMAL(18,2) NOT NULL CHECK (InvoiceAmount >= 0),
    SourceLineCount BIGINT NOT NULL,
    LoadID UUID NOT NULL
);

-- One row per completed RepairID. Hours are not a labor expense or labor revenue.
CREATE TABLE analytics.FactRepair (
    RepairID BIGINT PRIMARY KEY,
    AppointmentKey BIGINT NOT NULL,
    RepairDateKey INTEGER NOT NULL,
    CompletionDateKey INTEGER NOT NULL,
    RegionKey INTEGER NOT NULL,
    SourceTechnicianID BIGINT,
    RepairType VARCHAR NOT NULL,
    CompletedAt TIMESTAMP NOT NULL,
    LaborHours DECIMAL(7,2) CHECK (LaborHours >= 0),
    ActualLaborCost DECIMAL(28,2) CHECK (ActualLaborCost >= 0),
    LoadID UUID NOT NULL
);

-- One row per PartsUsageID whose repair is completed; prices come from usage.
CREATE TABLE analytics.FactPartsUsage (
    PartsUsageID BIGINT PRIMARY KEY,
    RepairID BIGINT NOT NULL,
    AppointmentKey BIGINT NOT NULL,
    PartKey BIGINT NOT NULL,
    SourcePartID BIGINT NOT NULL,
    CompletionDateKey INTEGER NOT NULL,
    RecordedDateKey INTEGER NOT NULL,
    RegionKey INTEGER NOT NULL,
    RecordedAt TIMESTAMP NOT NULL,
    QuantityUsed INTEGER NOT NULL CHECK (QuantityUsed > 0),
    UnitCostAtUse DECIMAL(18,2) NOT NULL CHECK (UnitCostAtUse >= 0),
    UnitSellingPriceAtUse DECIMAL(18,2) NOT NULL CHECK (UnitSellingPriceAtUse >= 0),
    CapturedPartsCost DECIMAL(28,2) NOT NULL CHECK (CapturedPartsCost >= 0),
    CapturedPartsSalesValue DECIMAL(28,2) NOT NULL CHECK (CapturedPartsSalesValue >= 0),
    LoadID UUID NOT NULL
);

CREATE VIEW analytics.QuarterlyInvoiceRevenue AS
SELECT d.QuarterKey, f.RegionKey, COUNT(*) AS InvoiceCount,
       SUM(f.InvoiceAmount) AS InvoiceRevenue
FROM analytics.FactInvoice f JOIN analytics.DimDate d ON d.DateKey=f.InvoiceDateKey
GROUP BY d.QuarterKey, f.RegionKey;

CREATE VIEW analytics.QuarterlyPartsActivity AS
SELECT d.QuarterKey, f.RegionKey, COUNT(*) AS UsageCount,
       SUM(f.CapturedPartsCost) AS CapturedPartsCost,
       SUM(f.CapturedPartsSalesValue) AS CapturedPartsSalesValue,
       SUM(f.CapturedPartsSalesValue-f.CapturedPartsCost) AS CapturedPartsSpread
FROM analytics.FactPartsUsage f JOIN analytics.DimDate d ON d.DateKey=f.CompletionDateKey
GROUP BY d.QuarterKey, f.RegionKey;

CREATE VIEW analytics.QuarterlyLaborActivity AS
SELECT d.QuarterKey, f.RegionKey, COUNT(*) AS CompletedRepairCount,
       COUNT(*)-COUNT(f.ActualLaborCost) AS MissingLaborCostCount,
       CASE WHEN COUNT(*)=COUNT(f.ActualLaborCost) THEN SUM(f.ActualLaborCost) END AS ActualLaborCost
FROM analytics.FactRepair f JOIN analytics.DimDate d ON d.DateKey=f.CompletionDateKey
GROUP BY d.QuarterKey, f.RegionKey;

-- Aggregate each fact independently before combining different grains/date bases.
-- These are contextual activity measures, NOT a matched revenue/profit statement.
CREATE VIEW analytics.QuarterlyActivity AS
WITH groups AS (
    SELECT QuarterKey,RegionKey FROM analytics.QuarterlyInvoiceRevenue
    UNION SELECT QuarterKey,RegionKey FROM analytics.QuarterlyPartsActivity
    UNION SELECT QuarterKey,RegionKey FROM analytics.QuarterlyLaborActivity
), activity AS (
    SELECT g.QuarterKey,g.RegionKey,
       COALESCE(i.InvoiceCount,0) AS InvoiceCount,
       COALESCE(i.InvoiceRevenue,0::DECIMAL(38,2)) AS InvoiceRevenue,
       COALESCE(p.UsageCount,0) AS UsageCount,
       COALESCE(p.CapturedPartsCost,0::DECIMAL(38,2)) AS CapturedPartsCost,
       COALESCE(p.CapturedPartsSalesValue,0::DECIMAL(38,2)) AS CapturedPartsSalesValue,
       COALESCE(l.CompletedRepairCount,0) AS CompletedRepairCount,
       COALESCE(l.MissingLaborCostCount,0) AS MissingLaborCostCount,
       CASE WHEN l.CompletedRepairCount IS NULL THEN 0::DECIMAL(38,2) ELSE l.ActualLaborCost END AS ActualLaborCost
    FROM groups g
    LEFT JOIN analytics.QuarterlyInvoiceRevenue i USING (QuarterKey,RegionKey)
    LEFT JOIN analytics.QuarterlyPartsActivity p USING (QuarterKey,RegionKey)
    LEFT JOIN analytics.QuarterlyLaborActivity l USING (QuarterKey,RegionKey)
)
SELECT *, CapturedPartsSalesValue-CapturedPartsCost AS CapturedPartsSpread,
       InvoiceRevenue-CapturedPartsCost-ActualLaborCost AS ActivityContribution
FROM activity;
