-- Review and approve before changing an installed ODS.
-- Deploy the matching operational-audit reader/renderer with this metadata.
-- UserAccount names are current labels, not names recorded at event time.
-- AuditLog and all business rows are read-only throughout this update.
START TRANSACTION;
SELECT IndicatorName, ValueCode, Description, DisplayOrder FROM IndicatorValue
WHERE (IndicatorName,ValueCode) IN (('gui_grid_audit','actorUserId'),('gui_screen','audit'))
ORDER BY IndicatorName,ValueCode FOR UPDATE;
SET @audit_actor_old_label = '{"label":"Who","kind":"text"}';
SET @audit_actor_new_label = '{"label":"Who (current name / UserID)","kind":"text"}';
SET @audit_actor_old_screen = '{"title":"Operational audit log","listTitle":"Operational audit log","help":"Search authorized history by who, what and when."}';
SET @audit_actor_new_screen = '{"title":"Operational audit log","listTitle":"Operational audit log","help":"Search authorized history by who, what and when. Names come from current user records and may have changed since the event."}';
SET @audit_actor_old_matches = (
  SELECT COUNT(*) FROM IndicatorValue WHERE
    (IndicatorName='gui_grid_audit' AND ValueCode='actorUserId' AND DisplayOrder=2
      AND CAST(Description AS BINARY)=CAST(@audit_actor_old_label AS BINARY))
    OR (IndicatorName='gui_screen' AND ValueCode='audit' AND DisplayOrder=0
      AND CAST(Description AS BINARY)=CAST(@audit_actor_old_screen AS BINARY))
);
SET @audit_actor_new_matches = (
  SELECT COUNT(*) FROM IndicatorValue WHERE
    (IndicatorName='gui_grid_audit' AND ValueCode='actorUserId' AND DisplayOrder=2
      AND CAST(Description AS BINARY)=CAST(@audit_actor_new_label AS BINARY))
    OR (IndicatorName='gui_screen' AND ValueCode='audit' AND DisplayOrder=0
      AND CAST(Description AS BINARY)=CAST(@audit_actor_new_screen AS BINARY))
);
UPDATE IndicatorValue SET Description=CASE IndicatorName
  WHEN 'gui_grid_audit' THEN @audit_actor_new_label ELSE @audit_actor_new_screen END
WHERE @audit_actor_old_matches=2
  AND (IndicatorName,ValueCode) IN (('gui_grid_audit','actorUserId'),('gui_screen','audit'));
SET @audit_actor_updates = ROW_COUNT();
SELECT CASE
  WHEN @audit_actor_updates=2 THEN 'APPLIED: current actor name label and provenance help updated'
  WHEN @audit_actor_new_matches=2 THEN 'NOOP: current actor name metadata already configured'
  ELSE 'REFUSED: missing, customized, or partial audit metadata; no rows changed'
END AS Result, @audit_actor_updates AS UpdatedRows;
SELECT IndicatorName, ValueCode, Description, DisplayOrder FROM IndicatorValue
WHERE (IndicatorName,ValueCode) IN (('gui_grid_audit','actorUserId'),('gui_screen','audit'))
ORDER BY IndicatorName,ValueCode;
COMMIT;
