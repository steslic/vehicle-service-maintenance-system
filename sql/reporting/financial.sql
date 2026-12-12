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
  ActualLaborCost DECIMAL(38,2) NULL CHECK (ActualLaborCost >= 0),
  CompletedRepairCount BIGINT NOT NULL CHECK (CompletedRepairCount >= 0),
  MissingLaborCostCount BIGINT NOT NULL CHECK (MissingLaborCostCount >= 0),
  CapturedPartsSpread DECIMAL(38,2) NOT NULL,
  ActivityContribution DECIMAL(38,2) NULL,
  CONSTRAINT chk_Financial_CostCoverage CHECK ((MissingLaborCostCount=0 AND ActualLaborCost IS NOT NULL AND ActivityContribution IS NOT NULL) OR (MissingLaborCostCount>0 AND ActualLaborCost IS NULL AND ActivityContribution IS NULL)),
  WarehouseRevision BIGINT NOT NULL,
  PublishedUTC DATETIME(6) NOT NULL,
  CONSTRAINT chk_Financial_MissingCount CHECK (MissingLaborCostCount <= CompletedRepairCount),
  CONSTRAINT chk_Financial_Spread CHECK (CapturedPartsSpread = CapturedPartsSalesValue-CapturedPartsCost),
  CONSTRAINT chk_Financial_Contribution CHECK (ActivityContribution = FinalizedInvoiceValue-CapturedPartsCost-ActualLaborCost),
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
