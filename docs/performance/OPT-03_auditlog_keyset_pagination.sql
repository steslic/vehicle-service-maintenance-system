-- Read-only pagination comparison. The small page works on current fixtures.
-- Use an actual prior page key; do not subtract one from an ID (gaps are valid).
SET @last_seen_id = (SELECT AuditLogID FROM AuditLog ORDER BY AuditLogID LIMIT 1 OFFSET 4);
EXPLAIN ANALYZE
SELECT AuditLogID, UserID, Action, AffectedEntity, AffectedRecordID, `Timestamp`
FROM AuditLog ORDER BY AuditLogID LIMIT 5 OFFSET 5;
EXPLAIN ANALYZE
SELECT AuditLogID, UserID, Action, AffectedEntity, AffectedRecordID, `Timestamp`
FROM AuditLog WHERE AuditLogID>@last_seen_id ORDER BY AuditLogID LIMIT 5;
SELECT (SELECT AuditLogID FROM AuditLog ORDER BY AuditLogID LIMIT 1 OFFSET 5) AS FirstID_Offset,
       (SELECT AuditLogID FROM AuditLog WHERE AuditLogID>@last_seen_id ORDER BY AuditLogID LIMIT 1) AS FirstID_Keyset;
