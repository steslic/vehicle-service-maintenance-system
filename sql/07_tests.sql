-- Current-schema acceptance assertions. Read-only business checks; no actor impersonation.
-- Current Python integration tests cover workflows, actor identity, permissions, and rollback.
USE vehicle_service_maintenance;
CREATE TEMPORARY TABLE TestResult (Description VARCHAR(255), Result VARCHAR(4));
INSERT INTO TestResult SELECT 'AuditLog', IF((SELECT COUNT(*) FROM `AuditLog` WHERE `AuditLogID` < 1000) = 120, 'PASS', 'FAIL');
INSERT INTO TestResult SELECT 'Customer', IF((SELECT COUNT(*) FROM `Customer` WHERE `CustomerID` < 1000) = 5, 'PASS', 'FAIL');
INSERT INTO TestResult SELECT 'DatabasePrincipal', IF((SELECT COUNT(*) FROM `DatabasePrincipal`) = 4, 'PASS', 'FAIL');
INSERT INTO TestResult SELECT 'EstimateLineItem', IF((SELECT COUNT(*) FROM `EstimateLineItem` WHERE `EstimateID` < 1000) = 9, 'PASS', 'FAIL');
INSERT INTO TestResult SELECT 'IndicatorValue', IF((SELECT COUNT(*) FROM `IndicatorValue`) = 462, 'PASS', 'FAIL');
INSERT INTO TestResult SELECT 'Invoice', IF((SELECT COUNT(*) FROM `Invoice` WHERE `InvoiceID` < 1000) = 4, 'PASS', 'FAIL');
INSERT INTO TestResult SELECT 'InvoiceLineItem', IF((SELECT COUNT(*) FROM `InvoiceLineItem` WHERE `InvoiceLineItemID` < 1000) = 9, 'PASS', 'FAIL');
INSERT INTO TestResult SELECT 'Part', IF((SELECT COUNT(*) FROM `Part` WHERE `PartID` < 1000) = 6, 'PASS', 'FAIL');
INSERT INTO TestResult SELECT 'PartsUsage', IF((SELECT COUNT(*) FROM `PartsUsage` WHERE `PartsUsageID` < 1000) = 9, 'PASS', 'FAIL');
INSERT INTO TestResult SELECT 'PrincipalDelegation', IF((SELECT COUNT(*) FROM `PrincipalDelegation`) = 0, 'PASS', 'FAIL');
INSERT INTO TestResult SELECT 'Repair', IF((SELECT COUNT(*) FROM `Repair` WHERE `RepairID` < 1000) = 10, 'PASS', 'FAIL');
INSERT INTO TestResult SELECT 'RepairEstimate', IF((SELECT COUNT(*) FROM `RepairEstimate` WHERE `EstimateID` < 1000) = 4, 'PASS', 'FAIL');
INSERT INTO TestResult SELECT 'RoleProcedurePermission', IF((SELECT COUNT(*) FROM `RoleProcedurePermission`) = 59, 'PASS', 'FAIL');
INSERT INTO TestResult SELECT 'ServiceAppointment', IF((SELECT COUNT(*) FROM `ServiceAppointment` WHERE `AppointmentID` < 1000) = 16, 'PASS', 'FAIL');
INSERT INTO TestResult SELECT 'Technician', IF((SELECT COUNT(*) FROM `Technician` WHERE `TechnicianID` < 1000) = 3, 'PASS', 'FAIL');
INSERT INTO TestResult SELECT 'UserAccount', IF((SELECT COUNT(*) FROM `UserAccount`) = 4, 'PASS', 'FAIL');
INSERT INTO TestResult SELECT 'UserRolePolicy', IF((SELECT COUNT(*) FROM `UserRolePolicy`) = 3, 'PASS', 'FAIL');
INSERT INTO TestResult SELECT 'Vehicle', IF((SELECT COUNT(*) FROM `Vehicle` WHERE `VehicleID` < 1000) = 6, 'PASS', 'FAIL');
INSERT INTO TestResult SELECT 'initial temporal events', IF((SELECT COUNT(*) FROM TemporalEvent) = 0, 'PASS', 'FAIL');
INSERT INTO TestResult SELECT 'clean operation context', IF((SELECT COUNT(*) FROM OperationContext) = 0, 'PASS', 'FAIL');
INSERT INTO TestResult SELECT 'clean temporal context', IF((SELECT COUNT(*) FROM TemporalWriteContext) = 0, 'PASS', 'FAIL');
INSERT INTO TestResult SELECT 'stable error code', IF(fn_ApplicationErrorID(51001) = 'VSM_INVALID_APPOINTMENT', 'PASS', 'FAIL');
INSERT INTO TestResult SELECT 'native retry class', IF(fn_ErrorClass(1213, '40001', FALSE) = 'retryable', 'PASS', 'FAIL');
INSERT INTO TestResult SELECT 'unknown outcome', IF(fn_ErrorCallerAction(1213, '40001', FALSE, 'unknown', 1) = 'reconcile_outcome', 'PASS', 'FAIL');
INSERT INTO TestResult SELECT 'CustomerHistory snapshots', IF((SELECT COUNT(*) FROM `CustomerHistory` WHERE HistoryOrigin = 'Snapshot' AND HistoryVersion = 1 AND HistoryValidFrom IS NULL AND HistoryUserID IS NULL AND HistorySessionAccount IS NULL AND HistoryStartEventID IS NULL) = (SELECT COUNT(*) FROM `Customer`), 'PASS', 'FAIL');
INSERT INTO TestResult SELECT 'DatabasePrincipalHistory snapshots', IF((SELECT COUNT(*) FROM `DatabasePrincipalHistory` WHERE HistoryOrigin = 'Snapshot' AND HistoryVersion = 1 AND HistoryValidFrom IS NULL AND HistoryUserID IS NULL AND HistorySessionAccount IS NULL AND HistoryStartEventID IS NULL) = (SELECT COUNT(*) FROM `DatabasePrincipal`), 'PASS', 'FAIL');
INSERT INTO TestResult SELECT 'EstimateLineItemHistory snapshots', IF((SELECT COUNT(*) FROM `EstimateLineItemHistory` WHERE HistoryOrigin = 'Snapshot' AND HistoryVersion = 1 AND HistoryValidFrom IS NULL AND HistoryUserID IS NULL AND HistorySessionAccount IS NULL AND HistoryStartEventID IS NULL) = (SELECT COUNT(*) FROM `EstimateLineItem`), 'PASS', 'FAIL');
INSERT INTO TestResult SELECT 'IndicatorValueHistory snapshots', IF((SELECT COUNT(*) FROM `IndicatorValueHistory` WHERE HistoryOrigin = 'Snapshot' AND HistoryVersion = 1 AND HistoryValidFrom IS NULL AND HistoryUserID IS NULL AND HistorySessionAccount IS NULL AND HistoryStartEventID IS NULL) = (SELECT COUNT(*) FROM `IndicatorValue`), 'PASS', 'FAIL');
INSERT INTO TestResult SELECT 'InvoiceHistory snapshots', IF((SELECT COUNT(*) FROM `InvoiceHistory` WHERE HistoryOrigin = 'Snapshot' AND HistoryVersion = 1 AND HistoryValidFrom IS NULL AND HistoryUserID IS NULL AND HistorySessionAccount IS NULL AND HistoryStartEventID IS NULL) = (SELECT COUNT(*) FROM `Invoice`), 'PASS', 'FAIL');
INSERT INTO TestResult SELECT 'InvoiceLineItemHistory snapshots', IF((SELECT COUNT(*) FROM `InvoiceLineItemHistory` WHERE HistoryOrigin = 'Snapshot' AND HistoryVersion = 1 AND HistoryValidFrom IS NULL AND HistoryUserID IS NULL AND HistorySessionAccount IS NULL AND HistoryStartEventID IS NULL) = (SELECT COUNT(*) FROM `InvoiceLineItem`), 'PASS', 'FAIL');
INSERT INTO TestResult SELECT 'PartHistory snapshots', IF((SELECT COUNT(*) FROM `PartHistory` WHERE HistoryOrigin = 'Snapshot' AND HistoryVersion = 1 AND HistoryValidFrom IS NULL AND HistoryUserID IS NULL AND HistorySessionAccount IS NULL AND HistoryStartEventID IS NULL) = (SELECT COUNT(*) FROM `Part`), 'PASS', 'FAIL');
INSERT INTO TestResult SELECT 'PartsUsageHistory snapshots', IF((SELECT COUNT(*) FROM `PartsUsageHistory` WHERE HistoryOrigin = 'Snapshot' AND HistoryVersion = 1 AND HistoryValidFrom IS NULL AND HistoryUserID IS NULL AND HistorySessionAccount IS NULL AND HistoryStartEventID IS NULL) = (SELECT COUNT(*) FROM `PartsUsage`), 'PASS', 'FAIL');
INSERT INTO TestResult SELECT 'PrincipalDelegationHistory snapshots', IF((SELECT COUNT(*) FROM `PrincipalDelegationHistory` WHERE HistoryOrigin = 'Snapshot' AND HistoryVersion = 1 AND HistoryValidFrom IS NULL AND HistoryUserID IS NULL AND HistorySessionAccount IS NULL AND HistoryStartEventID IS NULL) = (SELECT COUNT(*) FROM `PrincipalDelegation`), 'PASS', 'FAIL');
INSERT INTO TestResult SELECT 'RepairEstimateHistory snapshots', IF((SELECT COUNT(*) FROM `RepairEstimateHistory` WHERE HistoryOrigin = 'Snapshot' AND HistoryVersion = 1 AND HistoryValidFrom IS NULL AND HistoryUserID IS NULL AND HistorySessionAccount IS NULL AND HistoryStartEventID IS NULL) = (SELECT COUNT(*) FROM `RepairEstimate`), 'PASS', 'FAIL');
INSERT INTO TestResult SELECT 'RepairHistory snapshots', IF((SELECT COUNT(*) FROM `RepairHistory` WHERE HistoryOrigin = 'Snapshot' AND HistoryVersion = 1 AND HistoryValidFrom IS NULL AND HistoryUserID IS NULL AND HistorySessionAccount IS NULL AND HistoryStartEventID IS NULL) = (SELECT COUNT(*) FROM `Repair`), 'PASS', 'FAIL');
INSERT INTO TestResult SELECT 'RoleProcedurePermissionHistory snapshots', IF((SELECT COUNT(*) FROM `RoleProcedurePermissionHistory` WHERE HistoryOrigin = 'Snapshot' AND HistoryVersion = 1 AND HistoryValidFrom IS NULL AND HistoryUserID IS NULL AND HistorySessionAccount IS NULL AND HistoryStartEventID IS NULL) = (SELECT COUNT(*) FROM `RoleProcedurePermission`), 'PASS', 'FAIL');
INSERT INTO TestResult SELECT 'ServiceAppointmentHistory snapshots', IF((SELECT COUNT(*) FROM `ServiceAppointmentHistory` WHERE HistoryOrigin = 'Snapshot' AND HistoryVersion = 1 AND HistoryValidFrom IS NULL AND HistoryUserID IS NULL AND HistorySessionAccount IS NULL AND HistoryStartEventID IS NULL) = (SELECT COUNT(*) FROM `ServiceAppointment`), 'PASS', 'FAIL');
INSERT INTO TestResult SELECT 'TechnicianHistory snapshots', IF((SELECT COUNT(*) FROM `TechnicianHistory` WHERE HistoryOrigin = 'Snapshot' AND HistoryVersion = 1 AND HistoryValidFrom IS NULL AND HistoryUserID IS NULL AND HistorySessionAccount IS NULL AND HistoryStartEventID IS NULL) = (SELECT COUNT(*) FROM `Technician`), 'PASS', 'FAIL');
INSERT INTO TestResult SELECT 'UserAccountHistory snapshots', IF((SELECT COUNT(*) FROM `UserAccountHistory` WHERE HistoryOrigin = 'Snapshot' AND HistoryVersion = 1 AND HistoryValidFrom IS NULL AND HistoryUserID IS NULL AND HistorySessionAccount IS NULL AND HistoryStartEventID IS NULL) = (SELECT COUNT(*) FROM `UserAccount`), 'PASS', 'FAIL');
INSERT INTO TestResult SELECT 'UserRolePolicyHistory snapshots', IF((SELECT COUNT(*) FROM `UserRolePolicyHistory` WHERE HistoryOrigin = 'Snapshot' AND HistoryVersion = 1 AND HistoryValidFrom IS NULL AND HistoryUserID IS NULL AND HistorySessionAccount IS NULL AND HistoryStartEventID IS NULL) = (SELECT COUNT(*) FROM `UserRolePolicy`), 'PASS', 'FAIL');
INSERT INTO TestResult SELECT 'VehicleHistory snapshots', IF((SELECT COUNT(*) FROM `VehicleHistory` WHERE HistoryOrigin = 'Snapshot' AND HistoryVersion = 1 AND HistoryValidFrom IS NULL AND HistoryUserID IS NULL AND HistorySessionAccount IS NULL AND HistoryStartEventID IS NULL) = (SELECT COUNT(*) FROM `Vehicle`), 'PASS', 'FAIL');
INSERT INTO TestResult SELECT 'revision 007 missing-record identifier', IF(fn_ApplicationErrorID(53007)='VSM_RECORD_NOT_FOUND','PASS','FAIL');
INSERT INTO TestResult SELECT 'revision 007 missing-record class', IF(fn_ErrorClass(53007,'45000',FALSE)='not_found','PASS','FAIL');
INSERT INTO TestResult SELECT 'procedure catalog matches routines', IF((SELECT COUNT(*) FROM IndicatorValue i JOIN information_schema.ROUTINES r ON r.ROUTINE_SCHEMA=DATABASE() AND r.ROUTINE_TYPE='PROCEDURE' AND r.ROUTINE_NAME=i.ValueCode WHERE i.IndicatorName='procedure_name')=35,'PASS','FAIL');
INSERT INTO TestResult SELECT 'technician has no customer mutation entitlement', IF(NOT EXISTS(SELECT 1 FROM RoleProcedurePermission WHERE RoleType='Technician' AND ProcedureName='sp_CreateCustomer'),'PASS','FAIL');
INSERT INTO TestResult SELECT 'workflow state catalog', IF((SELECT COUNT(*) FROM WorkflowState)=18 AND (SELECT COUNT(*) FROM WorkflowState WHERE IsInitial=1)=4 AND (SELECT COUNT(*) FROM WorkflowState WHERE IsTerminal=1)=9 AND (SELECT COUNT(*) FROM WorkflowState WHERE LocksFinancialContent=1)=5,'PASS','FAIL');
INSERT INTO TestResult SELECT 'workflow transition catalog', IF((SELECT COUNT(*) FROM WorkflowTransition)=16 AND NOT EXISTS(SELECT 1 FROM WorkflowTransition t JOIN WorkflowState s ON s.EntityType=t.EntityType AND s.Status=t.FromStatus WHERE s.IsTerminal=1),'PASS','FAIL');
INSERT INTO TestResult SELECT 'workflow role catalog', IF((SELECT COUNT(*) FROM WorkflowTransitionRole)=29 AND NOT EXISTS(SELECT 1 FROM WorkflowTransitionRole w LEFT JOIN RoleProcedurePermission p ON p.RoleType=w.RoleType AND p.ProcedureName=w.ProcedureName WHERE p.RoleType IS NULL) AND (SELECT COUNT(*) FROM WorkflowTransition WHERE EntityType='RepairEstimate')=5 AND (SELECT COUNT(*) FROM WorkflowTransitionRole WHERE EntityType='RepairEstimate')=8 AND NOT EXISTS(SELECT 1 FROM WorkflowTransitionRole WHERE EntityType='RepairEstimate' AND ProcedureName='sp_DecideRepairEstimate' AND RoleType<>'Manager') AND (SELECT COUNT(*) FROM WorkflowTransition WHERE EntityType='Invoice' AND FromStatus='Draft' AND ToStatus='Finalized' AND ProcedureName='sp_FinalizeInvoice')=1 AND (SELECT COUNT(*) FROM WorkflowTransitionRole WHERE EntityType='Invoice' AND ProcedureName='sp_FinalizeInvoice' AND RoleType IN ('Manager','Service Advisor'))=2,'PASS','FAIL');
INSERT INTO TestResult SELECT 'workflow current override boundary', IF((SELECT COUNT(*) FROM WorkflowTransition WHERE RequiresReason<>0)=1 AND EXISTS(SELECT 1 FROM WorkflowTransition WHERE EntityType='Repair' AND FromStatus='In Progress' AND ToStatus='Completed' AND ProcedureName='sp_OverrideRepairCompletion' AND RequiresReason=1) AND NOT EXISTS(SELECT 1 FROM WorkflowTransition WHERE EntityType='Repair' AND ToStatus='Completed' AND ProcedureName='sp_SetRepairStatus') AND (SELECT COUNT(*) FROM WorkflowTransitionRole WHERE EntityType='Repair' AND ToStatus='Completed' AND ProcedureName='sp_OverrideRepairCompletion')=1 AND EXISTS(SELECT 1 FROM WorkflowTransitionRole WHERE EntityType='Repair' AND ToStatus='Completed' AND ProcedureName='sp_OverrideRepairCompletion' AND RoleType='Manager') AND (SELECT COUNT(*) FROM WorkflowTransitionRole WHERE EntityType='Repair' AND FromStatus='In Progress' AND ToStatus='Completed' AND ProcedureName='sp_CompleteRepair' AND RoleType IN ('Manager','Technician'))=2 AND (SELECT COUNT(*) FROM RoleProcedurePermission WHERE ProcedureName='sp_OverrideRepairCompletion')=1 AND EXISTS(SELECT 1 FROM RoleProcedurePermission WHERE ProcedureName='sp_OverrideRepairCompletion' AND RoleType='Manager'),'PASS','FAIL');
INSERT INTO TestResult SELECT 'workflow covers status indicators', IF((SELECT COUNT(*) FROM IndicatorValue i JOIN WorkflowState s ON s.StatusIndicator=i.IndicatorName AND s.Status=i.ValueCode WHERE i.IndicatorName IN ('appointment_status','repair_status','estimate_status','invoice_status'))=(SELECT COUNT(*) FROM IndicatorValue WHERE IndicatorName IN ('appointment_status','repair_status','estimate_status','invoice_status')),'PASS','FAIL');
INSERT INTO TestResult SELECT 'controlled workflow validator', IF((SELECT COUNT(*) FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA=DATABASE() AND ROUTINE_NAME='sp_ValidateWorkflowTransition' AND ROUTINE_TYPE='PROCEDURE' AND SECURITY_TYPE='DEFINER' AND SQL_DATA_ACCESS='READS SQL DATA')=1,'PASS','FAIL');
INSERT INTO TestResult SELECT 'workflow validator is internal', IF(NOT EXISTS(SELECT 1 FROM RoleProcedurePermission WHERE ProcedureName='sp_ValidateWorkflowTransition') AND NOT EXISTS(SELECT 1 FROM IndicatorValue WHERE IndicatorName='procedure_name' AND ValueCode='sp_ValidateWorkflowTransition'),'PASS','FAIL');
INSERT INTO TestResult SELECT 'Unknown service attribution', IF((SELECT COUNT(*) FROM Region WHERE RegionID=0 AND RegionCode='UNKNOWN')=1 AND NOT EXISTS(SELECT 1 FROM ServiceAppointment WHERE AppointmentID<1000 AND RegionID<>0),'PASS','FAIL');
INSERT INTO TestResult SELECT 'No invented labor expense', IF(NOT EXISTS(SELECT 1 FROM Repair WHERE RepairID<1000 AND ActualLaborCost IS NOT NULL),'PASS','FAIL');
INSERT INTO TestResult SELECT 'generated Customer count', IF((SELECT COUNT(*) FROM `Customer` WHERE `CustomerID` >= 1000) = IF(@build_seed_profile='demo',35,0), 'PASS','FAIL') WHERE @build_seed_profile='demo';
INSERT INTO TestResult SELECT 'generated Vehicle count', IF((SELECT COUNT(*) FROM `Vehicle` WHERE `VehicleID` >= 1000) = IF(@build_seed_profile='demo',35,0), 'PASS','FAIL') WHERE @build_seed_profile='demo';
INSERT INTO TestResult SELECT 'generated Technician count', IF((SELECT COUNT(*) FROM `Technician` WHERE `TechnicianID` >= 1000) = IF(@build_seed_profile='demo',4,0), 'PASS','FAIL') WHERE @build_seed_profile='demo';
INSERT INTO TestResult SELECT 'generated Part count', IF((SELECT COUNT(*) FROM `Part` WHERE `PartID` >= 1000) = IF(@build_seed_profile='demo',18,0), 'PASS','FAIL') WHERE @build_seed_profile='demo';
INSERT INTO TestResult SELECT 'generated ServiceAppointment count', IF((SELECT COUNT(*) FROM `ServiceAppointment` WHERE `AppointmentID` >= 1000) = IF(@build_seed_profile='demo',224,0), 'PASS','FAIL') WHERE @build_seed_profile='demo';
INSERT INTO TestResult SELECT 'generated Repair count', IF((SELECT COUNT(*) FROM `Repair` WHERE `RepairID` >= 1000) = IF(@build_seed_profile='demo',128,0), 'PASS','FAIL') WHERE @build_seed_profile='demo';
INSERT INTO TestResult SELECT 'generated Invoice count', IF((SELECT COUNT(*) FROM `Invoice` WHERE `InvoiceID` >= 1000) = IF(@build_seed_profile='demo',80,0), 'PASS','FAIL') WHERE @build_seed_profile='demo';
INSERT INTO TestResult SELECT 'generated InvoiceLineItem count', IF((SELECT COUNT(*) FROM `InvoiceLineItem` WHERE `InvoiceLineItemID` >= 1000) = IF(@build_seed_profile='demo',240,0), 'PASS','FAIL') WHERE @build_seed_profile='demo';
INSERT INTO TestResult SELECT 'generated PartsUsage count', IF((SELECT COUNT(*) FROM `PartsUsage` WHERE `PartsUsageID` >= 1000) = IF(@build_seed_profile='demo',180,0), 'PASS','FAIL') WHERE @build_seed_profile='demo';
INSERT INTO TestResult SELECT 'generated AuditLog count', IF((SELECT COUNT(*) FROM `AuditLog` WHERE `AuditLogID` >= 1000) = IF(@build_seed_profile='demo',12,0), 'PASS','FAIL') WHERE @build_seed_profile='demo';
INSERT INTO TestResult SELECT 'fictional regions', IF((SELECT COUNT(*) FROM Region)=IF(@build_seed_profile='demo',3,1) AND NOT EXISTS(SELECT 1 FROM ServiceAppointment WHERE AppointmentID>=1000 AND RegionID NOT IN (10,20)), 'PASS','FAIL') WHERE @build_seed_profile='demo';
INSERT INTO TestResult SELECT 'approved demo labor coverage', IF(NOT EXISTS(SELECT 1 FROM Repair WHERE RepairID>=1000 AND ((Status='Completed' AND (ActualLaborCost IS NULL OR ActualLaborCost<=0)) OR (Status<>'Completed' AND ActualLaborCost IS NOT NULL))), 'PASS','FAIL') WHERE @build_seed_profile='demo';
INSERT INTO TestResult SELECT 'demo finalized invoice reconciliation', IF(NOT EXISTS(SELECT 1 FROM Invoice i LEFT JOIN InvoiceLineItem l ON i.InvoiceID=l.InvoiceID WHERE i.InvoiceID>=1000 GROUP BY i.InvoiceID,i.TotalAmount HAVING i.TotalAmount<>COALESCE(SUM(l.LineTotal),0)), 'PASS','FAIL') WHERE @build_seed_profile='demo';
INSERT INTO TestResult SELECT 'demo completion consistency', IF(NOT EXISTS(SELECT 1 FROM Repair r JOIN ServiceAppointment a USING(AppointmentID) WHERE r.RepairID>=1000 AND ((r.Status='Completed' AND (r.CompletionDateTime<r.RepairDateTime OR a.Status<>'Completed')) OR (r.Status='In Progress' AND a.Status<>'In Progress'))), 'PASS','FAIL') WHERE @build_seed_profile='demo';
INSERT INTO TestResult SELECT 'demo active scheduling', IF(NOT EXISTS(SELECT 1 FROM ServiceAppointment a JOIN ServiceAppointment b ON a.AppointmentID<b.AppointmentID AND (a.TechnicianID=b.TechnicianID OR a.VehicleID=b.VehicleID) AND a.AppointmentDateTime<TIMESTAMPADD(MINUTE,b.EstimatedDuration,b.AppointmentDateTime) AND b.AppointmentDateTime<TIMESTAMPADD(MINUTE,a.EstimatedDuration,a.AppointmentDateTime) WHERE a.Status NOT IN ('Cancelled','Completed') AND b.Status NOT IN ('Cancelled','Completed') AND (a.AppointmentID>=1000 OR b.AppointmentID>=1000)), 'PASS','FAIL') WHERE @build_seed_profile='demo';
INSERT INTO TestResult SELECT 'generated RepairEstimate count', IF((SELECT COUNT(*) FROM RepairEstimate WHERE EstimateID>=1000)=32,'PASS','FAIL') WHERE @build_seed_profile='demo';
INSERT INTO TestResult SELECT 'generated EstimateLineItem count', IF((SELECT COUNT(*) FROM EstimateLineItem WHERE EstimateID>=1000)=103,'PASS','FAIL') WHERE @build_seed_profile='demo';
INSERT INTO TestResult SELECT 'demo estimate workflow distribution', IF(
    (SELECT COUNT(DISTINCT e.Status)=6 AND SUM(e.Status='Draft')=6 AND SUM(e.Status='Pending Approval')=6
        AND SUM(e.Status='Approved')=6 AND SUM(e.Status='Rejected')=4 AND SUM(e.Status='Expired')=2
        AND SUM(e.Status='Finalized')=8 FROM RepairEstimate e JOIN WorkflowState w
        ON w.EntityType='RepairEstimate' AND w.Status=e.Status WHERE e.EstimateID>=1000),
    'PASS','FAIL') WHERE @build_seed_profile='demo';
INSERT INTO TestResult SELECT 'demo estimate line reconciliation', IF(NOT EXISTS(
    SELECT 1 FROM RepairEstimate e LEFT JOIN EstimateLineItem l USING(EstimateID) WHERE e.EstimateID>=1000
    GROUP BY e.EstimateID,e.TotalAmount HAVING COUNT(l.LineNumber)<2 OR MIN(l.LineNumber)<>1
        OR MAX(l.LineNumber)<>COUNT(l.LineNumber) OR e.TotalAmount<>SUM(l.LineTotal)),
    'PASS','FAIL') WHERE @build_seed_profile='demo';
INSERT INTO TestResult SELECT 'demo estimate appointment consistency', IF(NOT EXISTS(
    SELECT 1 FROM RepairEstimate e JOIN ServiceAppointment a USING(AppointmentID) WHERE e.EstimateID>=1000 AND (
        a.AppointmentID<1000
        OR (e.Status='Draft' AND a.Status<>'Scheduled')
        OR (e.Status='Pending Approval' AND a.Status<>'Checked In')
        OR (e.Status='Approved' AND (a.Status<>'In Progress' OR NOT EXISTS(
            SELECT 1 FROM Repair r WHERE r.AppointmentID=a.AppointmentID AND r.Status='In Progress')))
        OR (e.Status='Finalized' AND (a.Status<>'Completed' OR NOT EXISTS(
            SELECT 1 FROM Repair r WHERE r.AppointmentID=a.AppointmentID AND r.Status='Completed')))
        OR (e.Status IN ('Rejected','Expired') AND a.Status<>'Cancelled')
        OR (e.Status IN ('Draft','Pending Approval','Rejected','Expired') AND EXISTS(
            SELECT 1 FROM Repair r WHERE r.AppointmentID=a.AppointmentID))
        OR (e.Status<>'Finalized' AND EXISTS(SELECT 1 FROM Invoice i WHERE i.AppointmentID=a.AppointmentID)))),
    'PASS','FAIL') WHERE @build_seed_profile='demo';
INSERT INTO TestResult SELECT 'demo estimate decision provenance', IF(NOT EXISTS(
    SELECT 1 FROM RepairEstimate e LEFT JOIN UserAccount u ON u.UserID=e.ApprovedByUserID
    WHERE e.EstimateID>=1000 AND (e.CreatedByUserID<>2
        OR (e.Status IN ('Approved','Rejected','Finalized') AND
            (e.ApprovedByUserID IS NULL OR e.ApprovalDateTime IS NULL OR u.RoleType<>'Manager'))
        OR (e.Status NOT IN ('Approved','Rejected','Finalized') AND
            (e.ApprovedByUserID IS NOT NULL OR e.ApprovalDateTime IS NOT NULL)))),
    'PASS','FAIL') WHERE @build_seed_profile='demo';
INSERT INTO TestResult SELECT 'demo estimate business dates', IF(NOT EXISTS(
    SELECT 1 FROM RepairEstimate e JOIN ServiceAppointment a USING(AppointmentID) WHERE e.EstimateID>=1000 AND (
        e.EstimateDate<DATE(a.CreationTimestamp) OR e.EstimateDate>DATE(a.AppointmentDateTime)
        OR e.ApprovalDateTime<e.EstimateDate OR e.ApprovalDateTime<a.CreationTimestamp
        OR e.ApprovalDateTime>a.AppointmentDateTime
        OR (e.Status='Rejected' AND DATE(e.ApprovalDateTime)>a.CancellationDate)
        OR (e.Status='Finalized' AND EXISTS(SELECT 1 FROM Repair r
            WHERE r.AppointmentID=a.AppointmentID AND r.RepairDateTime<e.ApprovalDateTime)))),
    'PASS','FAIL') WHERE @build_seed_profile='demo';
INSERT INTO TestResult SELECT 'demo finalized estimate billing', IF(NOT EXISTS(
    SELECT 1 FROM RepairEstimate e LEFT JOIN Invoice i USING(AppointmentID)
    WHERE e.EstimateID>=1000 AND e.Status='Finalized' AND
        (i.InvoiceID IS NULL OR i.Status<>'Finalized' OR i.TotalAmount<>e.TotalAmount
            OR i.InvoiceDate<e.EstimateDate OR i.FinalizationDateTime<e.ApprovalDateTime)),
    'PASS','FAIL') WHERE @build_seed_profile='demo';
SELECT Description, Result FROM TestResult;
SELECT Result, COUNT(*) AS Checks FROM TestResult GROUP BY Result;
DELIMITER //
CREATE PROCEDURE tst_FailIfNeeded()
BEGIN
    IF EXISTS (SELECT 1 FROM TestResult WHERE Result = 'FAIL') THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Test suite failed; see FAIL rows above';
    END IF;
END //
DELIMITER ;
CALL tst_FailIfNeeded();
DROP PROCEDURE tst_FailIfNeeded;
DROP TEMPORARY TABLE TestResult;
