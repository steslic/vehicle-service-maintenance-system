-- Additive MySQL reporting DDL. No ODS or AppointmentCounts changes.
-- Installer substitutes the explicitly selected reporting database name.
CREATE TABLE vsm_dev_reporting_dec6.QuarterlyFinancials (
  QuarterKey INT NOT NULL,
  RegionKey INT NOT NULL,
  CalendarYear INT NULL,
  CalendarQuarter INT NULL,
  RegionCode VARCHAR(64) NOT NULL,
  RegionName VARCHAR(100) NOT NULL,
  InvoiceCount BIGINT NOT NULL CHECK (InvoiceCount >= 0),
  FinalizedInvoiceValue DECIMAL(38,2) NOT NULL CHECK (FinalizedInvoiceValue >= 0),
  PartsUsageCount BIGINT NOT NULL CHECK (PartsUsageCount >= 0),
  CapturedPartsCost DECIMAL(38,2) NOT NULL CHECK (CapturedPartsCost >= 0),
  CapturedPartsSalesValue DECIMAL(38,2) NOT NULL CHECK (CapturedPartsSalesValue >= 0),
  ActualLaborCost DECIMAL(38,2) NULL CHECK (ActualLaborCost IS NULL),
  WarehouseRevision BIGINT NOT NULL,
  PublishedUTC DATETIME(6) NOT NULL,
  PRIMARY KEY (QuarterKey,RegionKey)
) ENGINE=InnoDB;

CREATE TABLE vsm_dev_reporting_dec6.FinancialPublication (
  Singleton INT PRIMARY KEY CHECK (Singleton=1),
  WarehouseInstanceID CHAR(36) NOT NULL,
  SourceServerUUID VARCHAR(64) NOT NULL,
  SourceDatabase VARCHAR(64) NOT NULL,
  Revision BIGINT NOT NULL,
  WarehouseGenerationID CHAR(36) NOT NULL,
  PayloadHash CHAR(64) NOT NULL,
  SourceSnapshotStartedUTC DATETIME(6) NOT NULL,
  SourceSnapshotFinishedUTC DATETIME(6) NOT NULL,
  PublishedUTC DATETIME(6) NOT NULL
) ENGINE=InnoDB;
