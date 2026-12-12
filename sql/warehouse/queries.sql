-- DuckDB queries. Sweeps publish the quarterly aggregates to separate MySQL reporting.
SELECT q.QuarterKey,r.RegionName,q.InvoiceCount,q.InvoiceRevenue
FROM analytics.QuarterlyInvoiceRevenue q JOIN analytics.DimRegion r USING (RegionKey)
ORDER BY q.QuarterKey,r.RegionName;

-- Parts valuation uses repair completion quarters, independent of invoice dates.
SELECT q.QuarterKey,r.RegionName,q.UsageCount,q.CapturedPartsCost,
       q.CapturedPartsSalesValue,q.CapturedPartsSpread
FROM analytics.QuarterlyPartsActivity q JOIN analytics.DimRegion r USING (RegionKey)
ORDER BY q.QuarterKey,r.RegionName;

-- Independent aggregates preserve totals; do not join raw invoices to usage rows.
SELECT * FROM analytics.QuarterlyActivity ORDER BY QuarterKey,RegionKey;

SELECT COUNT(*) AS CompletedRepairs, SUM(LaborHours) AS RecordedLaborHours,
       COUNT(*) FILTER (WHERE LaborHours IS NULL) AS MissingLaborHours,
       SUM(ActualLaborCost) AS ActualLaborCost,
       COUNT(*) FILTER (WHERE ActualLaborCost IS NULL) AS MissingLaborCosts
FROM analytics.FactRepair;
