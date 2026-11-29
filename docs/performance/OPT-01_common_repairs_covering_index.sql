-- Read-only comparison of RQ-03 access paths; no index is dropped or created.
SELECT 'Comparison: ignore the status/type index' AS Plan;
EXPLAIN ANALYZE
SELECT RepairType, COUNT(*) AS TotalRepairs
FROM Repair IGNORE INDEX (idx_Repair_Status_Type)
WHERE Status='Completed' GROUP BY RepairType ORDER BY TotalRepairs DESC;
SELECT 'Comparison: use the existing covering index' AS Plan;
EXPLAIN ANALYZE
SELECT RepairType, COUNT(*) AS TotalRepairs
FROM Repair FORCE INDEX (idx_Repair_Status_Type)
WHERE Status='Completed' GROUP BY RepairType ORDER BY TotalRepairs DESC;
SELECT RepairType, COUNT(*) AS TotalRepairs FROM Repair
WHERE Status='Completed' GROUP BY RepairType ORDER BY TotalRepairs DESC;
