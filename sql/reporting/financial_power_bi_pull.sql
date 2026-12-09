-- Power BI-style pulls read only the separate MySQL reporting database.
SELECT CalendarYear,CalendarQuarter,RegionCode,RegionName,InvoiceCount,
       FinalizedInvoiceValue,PartsUsageCount,CapturedPartsCost,CapturedPartsSalesValue,
       CapturedPartsSpread,
       ActualLaborCost,CompletedRepairCount,MissingLaborCostCount,ActivityContribution,WarehouseRevision,PublishedUTC
FROM vsm_dev_reporting_dec6.QuarterlyFinancials
ORDER BY QuarterKey,RegionKey;

-- This row records successful publication even when the financial snapshot is empty.
SELECT SourceDatabase,WarehouseInstanceID,Revision,SourceSnapshotStartedUTC,
       SourceSnapshotFinishedUTC,PublishedUTC
FROM vsm_dev_reporting_dec6.FinancialPublication;
