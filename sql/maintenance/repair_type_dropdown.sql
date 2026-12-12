-- REVIEW AND APPROVE before running against an installed database.
-- Select the intended ODS explicitly in the mysql connection; no USE defaults.
-- Changes only the two original repair-type form descriptors, with normal
-- temporal history enabled. No schema, business data, accounts or grants change.
-- Stop if the result says REFUSED; inspect customized/partial metadata instead.
START TRANSACTION;

SELECT IndicatorName, ValueCode, Description, DisplayOrder
FROM IndicatorValue
WHERE IndicatorName IN ('gui_form_m45', 'gui_form_m51')
  AND ValueCode = 'repairType'
ORDER BY IndicatorName
FOR UPDATE;

SET @repair_type_text = '{"label":"Repair type","kind":"text","required":true,"maxLength":100}';
SET @repair_type_choice = '{"label":"Repair type","kind":"choice","required":true,"indicator":"repair_type"}';

-- Both rows must match the original metadata and order. A partial or
-- customized installation is refused as a unit, without changing either row.
SET @repair_type_legacy_rows = (
  SELECT COUNT(*) FROM IndicatorValue
  WHERE (IndicatorName, ValueCode, DisplayOrder) IN
        (('gui_form_m45', 'repairType', 3), ('gui_form_m51', 'repairType', 2))
    AND CAST(Description AS BINARY) = CAST(@repair_type_text AS BINARY)
);
SET @repair_type_choice_rows = (
  SELECT COUNT(*) FROM IndicatorValue
  WHERE (IndicatorName, ValueCode, DisplayOrder) IN
        (('gui_form_m45', 'repairType', 3), ('gui_form_m51', 'repairType', 2))
    AND CAST(Description AS BINARY) = CAST(@repair_type_choice AS BINARY)
);
SET @repair_type_values = (
  SELECT COUNT(*) FROM IndicatorValue WHERE IndicatorName = 'repair_type'
);

UPDATE IndicatorValue
SET Description = @repair_type_choice
WHERE @repair_type_legacy_rows = 2 AND @repair_type_values > 0
  AND (IndicatorName, ValueCode, DisplayOrder) IN
      (('gui_form_m45', 'repairType', 3), ('gui_form_m51', 'repairType', 2))
  AND CAST(Description AS BINARY) = CAST(@repair_type_text AS BINARY);

SET @repair_type_updated_rows = ROW_COUNT();
SELECT CASE
  WHEN @repair_type_updated_rows = 2 THEN 'APPLIED: two repair-type form rows updated'
  WHEN @repair_type_choice_rows = 2 AND @repair_type_values > 0 THEN 'NOOP: repair-type dropdowns already configured'
  ELSE 'REFUSED: missing, customized, or partial repair-type metadata; no rows changed'
END AS Result, @repair_type_updated_rows AS UpdatedRows;

SELECT IndicatorName, ValueCode, Description, DisplayOrder
FROM IndicatorValue
WHERE IndicatorName IN ('gui_form_m45', 'gui_form_m51')
  AND ValueCode = 'repairType'
ORDER BY IndicatorName;
COMMIT;
