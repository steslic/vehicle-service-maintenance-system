-- Current workload inventory; read-only. Select the database with mysql --database.
-- This script does not create synthetic records or bypass application procedures.
SELECT 'ServiceAppointment' AS TableName, COUNT(*) AS RowsNow FROM ServiceAppointment
UNION ALL SELECT 'Repair', COUNT(*) FROM Repair
UNION ALL SELECT 'PartsUsage', COUNT(*) FROM PartsUsage
UNION ALL SELECT 'AuditLog', COUNT(*) FROM AuditLog
UNION ALL SELECT 'TemporalEvent', COUNT(*) FROM TemporalEvent;
SELECT Status, COUNT(*) AS RepairRows FROM Repair GROUP BY Status;
SELECT TABLE_NAME, INDEX_NAME, GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) AS IndexColumns
FROM information_schema.STATISTICS
WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN ('Repair','ServiceAppointment','AuditLog','TemporalEvent')
GROUP BY TABLE_NAME,INDEX_NAME ORDER BY TABLE_NAME,INDEX_NAME;
