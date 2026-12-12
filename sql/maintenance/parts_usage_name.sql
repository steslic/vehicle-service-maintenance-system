-- Review and approve before changing an installed ODS.
-- Deploy the matching application projection with this metadata update.
-- Uses the selected connection database; changes only the parts-usage layout.
START TRANSACTION;
SELECT ValueCode, Description, DisplayOrder FROM IndicatorValue
WHERE IndicatorName = 'gui_manage_parts-usage'
ORDER BY DisplayOrder, ValueCode FOR UPDATE;
SET @usage_layout_rows = (SELECT COUNT(*) FROM IndicatorValue WHERE IndicatorName = 'gui_manage_parts-usage');
SET @usage_old_matches = (
  SELECT COUNT(*) FROM IndicatorValue WHERE IndicatorName = 'gui_manage_parts-usage' AND (
    (ValueCode = 'partsUsageId' AND CAST(Description AS BINARY) = CAST('{"label":"Parts usage id","kind":"integer"}' AS BINARY) AND DisplayOrder = 1)
    OR (ValueCode = 'repairId' AND CAST(Description AS BINARY) = CAST('{"label":"Repair id","kind":"integer"}' AS BINARY) AND DisplayOrder = 2)
    OR (ValueCode = 'partId' AND CAST(Description AS BINARY) = CAST('{"label":"Part id","kind":"integer"}' AS BINARY) AND DisplayOrder = 3)
    OR (ValueCode = 'quantityUsed' AND CAST(Description AS BINARY) = CAST('{"label":"Quantity used","kind":"integer"}' AS BINARY) AND DisplayOrder = 4)
    OR (ValueCode = 'unitSellingPriceAtUse' AND CAST(Description AS BINARY) = CAST('{"label":"Unit selling price at use","kind":"money"}' AS BINARY) AND DisplayOrder = 5)
    OR (ValueCode = 'unitCostAtUse' AND CAST(Description AS BINARY) = CAST('{"label":"Unit cost at use","kind":"money"}' AS BINARY) AND DisplayOrder = 6)
    OR (ValueCode = 'usedDateTime' AND CAST(Description AS BINARY) = CAST('{"label":"Used date time","kind":"datetime"}' AS BINARY) AND DisplayOrder = 7)
  )
);
SET @usage_new_matches = (
  SELECT COUNT(*) FROM IndicatorValue WHERE IndicatorName = 'gui_manage_parts-usage' AND (
    (ValueCode = 'partsUsageId' AND CAST(Description AS BINARY) = CAST('{"label":"Parts usage id","kind":"integer"}' AS BINARY) AND DisplayOrder = 1)
    OR (ValueCode = 'repairId' AND CAST(Description AS BINARY) = CAST('{"label":"Repair id","kind":"integer"}' AS BINARY) AND DisplayOrder = 2)
    OR (ValueCode = 'partId' AND CAST(Description AS BINARY) = CAST('{"label":"Part id","kind":"integer"}' AS BINARY) AND DisplayOrder = 3)
    OR (ValueCode = 'quantityUsed' AND CAST(Description AS BINARY) = CAST('{"label":"Quantity used","kind":"integer"}' AS BINARY) AND DisplayOrder = 5)
    OR (ValueCode = 'unitSellingPriceAtUse' AND CAST(Description AS BINARY) = CAST('{"label":"Unit selling price at use","kind":"money"}' AS BINARY) AND DisplayOrder = 6)
    OR (ValueCode = 'unitCostAtUse' AND CAST(Description AS BINARY) = CAST('{"label":"Unit cost at use","kind":"money"}' AS BINARY) AND DisplayOrder = 7)
    OR (ValueCode = 'usedDateTime' AND CAST(Description AS BINARY) = CAST('{"label":"Used date time","kind":"datetime"}' AS BINARY) AND DisplayOrder = 8)
    OR (ValueCode = 'partName' AND CAST(Description AS BINARY) = CAST('{"label":"Part name","kind":"text"}' AS BINARY) AND DisplayOrder = 4)
  )
);
SET @usage_apply = (@usage_layout_rows = 7 AND @usage_old_matches = 7);
UPDATE IndicatorValue SET DisplayOrder = DisplayOrder + 1
WHERE @usage_apply AND IndicatorName = 'gui_manage_parts-usage'
  AND ValueCode IN ('quantityUsed', 'unitSellingPriceAtUse', 'unitCostAtUse', 'usedDateTime');
SET @usage_reordered = ROW_COUNT();
INSERT INTO IndicatorValue (IndicatorName, ValueCode, Description, DisplayOrder)
SELECT 'gui_manage_parts-usage', 'partName', '{"label":"Part name","kind":"text"}', 4
WHERE @usage_apply;
SET @usage_inserted = ROW_COUNT();
SELECT CASE
  WHEN @usage_reordered = 4 AND @usage_inserted = 1 THEN 'APPLIED: part name added and four layout positions updated'
  WHEN @usage_layout_rows = 8 AND @usage_new_matches = 8 THEN 'NOOP: parts-usage name layout already configured'
  ELSE 'REFUSED: missing, customized, or partial parts-usage layout; no rows changed'
END AS Result, @usage_inserted AS InsertedRows, @usage_reordered AS ReorderedRows;
SELECT ValueCode, Description, DisplayOrder FROM IndicatorValue
WHERE IndicatorName = 'gui_manage_parts-usage' ORDER BY DisplayOrder, ValueCode;
COMMIT;
