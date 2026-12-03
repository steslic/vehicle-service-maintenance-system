-- Current live demonstration. Run through scripts/demo.py; each @demo marker
-- names the real login for that step. This is not a single-login SOURCE script.
-- All business mutations use existing public procedures. Expected failures run
-- in separate fail-fast clients. The developer only inspects or proves denial.
-- The runner supplies a fixed demo VIN/name, one future slot, and starting audit ID.

-- @demo register-customer-and-vehicle sa_amy
CALL sp_CreateCustomer(@demo_name, '555-0205', 'live-demo@example.invalid', NULL);
SET @customer = (SELECT CustomerID FROM Customer WHERE Name=@demo_name);
CALL sp_CreateVehicle(@customer, @demo_vin, 'Hyundai', 'Elantra', 2022, NULL);
CALL sp_UpdateCustomer(@customer, @demo_name, '555-0299', 'live-demo@example.invalid', NULL);
SELECT CustomerID, Name, Phone FROM Customer WHERE CustomerID=@customer;
SELECT 'DEMO_CHECK', 'customer registered through advisor API', COUNT(*)=1 AND MIN(Phone)='555-0299'
FROM Customer WHERE CustomerID=@customer;

-- @demo schedule-appointment sa_amy
SET @vehicle = (SELECT VehicleID FROM Vehicle WHERE VIN=@demo_vin);
SET @customer = (SELECT CustomerID FROM Vehicle WHERE VehicleID=@vehicle);
CALL sp_CreateServiceAppointment(@customer, @vehicle, 1, NULL, @demo_slot, 'Live demonstration service', 60);
SELECT AppointmentID, AppointmentDateTime, Status, CreatedByUserID FROM ServiceAppointment WHERE VehicleID=@vehicle;
SELECT 'DEMO_CHECK', 'booking uses Amy identity', COUNT(*)=1 AND MIN(CreatedByUserID)=2 AND MIN(Status)='Scheduled'
FROM ServiceAppointment WHERE VehicleID=@vehicle;

-- @demo reject-overlapping-booking sa_amy error=54001/45000
SET @vehicle = (SELECT VehicleID FROM Vehicle WHERE VIN=@demo_vin);
SET @customer = (SELECT CustomerID FROM Vehicle WHERE VehicleID=@vehicle);
CALL sp_CreateServiceAppointment(@customer, @vehicle, 1, NULL, @demo_slot + INTERVAL 30 MINUTE, 'Overlapping demonstration', 60);

-- @demo reject-forged-person sa_amy error=52002/45000
CALL sp_CreateCustomer('Must not be inserted', NULL, NULL, 3);

-- @demo reject-premature-closing sa_amy error=54002/45000
SET @appointment = (SELECT sa.AppointmentID FROM ServiceAppointment sa JOIN Vehicle v USING(VehicleID) WHERE v.VIN=@demo_vin);
CALL sp_SetServiceAppointmentStatus(@appointment, 'Completed', NULL, NULL);

-- @demo check-in-and-open-repair sa_amy
SET @appointment = (SELECT sa.AppointmentID FROM ServiceAppointment sa JOIN Vehicle v USING(VehicleID) WHERE v.VIN=@demo_vin);
CALL sp_SetServiceAppointmentStatus(@appointment, 'Checked In', NULL, NULL);
CALL sp_SetServiceAppointmentStatus(@appointment, 'In Progress', NULL, NULL);
CALL sp_CreateRepair(@appointment, UTC_TIMESTAMP(), 'Oil Change', 'Live demonstration repair', 1.00, NULL);
SELECT 'DEMO_CHECK', 'repair starts Open', COUNT(*)=1 AND MIN(Status)='Open' FROM Repair WHERE AppointmentID=@appointment;

-- @demo advisor-cannot-complete sa_amy error=1370/42000
CALL sp_CompleteRepair(1, 1, NULL, NULL);

-- @demo technician-filtered-reads tech_ben
SHOW GRANTS FOR CURRENT_USER USING 'role_technician';
SELECT AppointmentID, AppointmentDateTime, Status, VIN FROM vw_MyAppointments WHERE VIN=@demo_vin;
SET @appointment = (SELECT AppointmentID FROM vw_MyAppointments WHERE VIN=@demo_vin);
SELECT 'DEMO_CHECK', 'Ben can see assigned appointment', @appointment IS NOT NULL;
SET @repair = (SELECT RepairID FROM vw_MyRepairs WHERE AppointmentID=@appointment);
CALL sp_SetRepairStatus(@repair, 'In Progress', NULL);
SELECT PartID, PartName, QuantityOnHand FROM Part WHERE PartID IN (1,4);

-- @demo technician-cannot-write-customer tech_ben error=1142/42000
UPDATE Customer SET Phone='Forbidden' WHERE Name=@demo_name;

-- @demo technician-cannot-write-view tech_ben error=1142/42000
UPDATE vw_MyRepairs SET Status='Completed' WHERE RepairDescription='Live demonstration repair';

-- @demo reject-insufficient-stock tech_ben error=54004/45000
SET @appointment = (SELECT AppointmentID FROM vw_MyAppointments WHERE VIN=@demo_vin);
SET @repair = (SELECT RepairID FROM vw_MyRepairs WHERE AppointmentID=@appointment);
CALL sp_CompleteRepair(@repair, 1, NULL, '[{"partId":1,"qty":999999999}]');

-- @demo verify-failed-completion-rollback vsm_developer
SET @repair = (SELECT r.RepairID FROM Repair r JOIN ServiceAppointment sa USING(AppointmentID) JOIN Vehicle v USING(VehicleID) WHERE v.VIN=@demo_vin);
SELECT 'DEMO_CHECK', 'failed completion keeps In Progress state', Status='In Progress' FROM Repair WHERE RepairID=@repair;
SELECT 'DEMO_CHECK', 'failed completion records no parts usage', COUNT(*)=0 FROM PartsUsage WHERE RepairID=@repair;
SELECT 'DEMO_CHECK', 'stock failure has verified Ben diagnostic', COUNT(*)=1 AND MIN(UserID)=3 AND MIN(TransactionOutcome)='rolled_back'
FROM AuditLog WHERE Action='Rejected' AND AffectedEntity='Repair' AND AffectedRecordID=@repair AND ErrorNumber=54004;
SELECT 'DEMO_CHECK', 'forged customer was not inserted', COUNT(*)=0 FROM Customer WHERE Name='Must not be inserted';

-- @demo complete-repair-with-two-parts tech_ben
SET @appointment = (SELECT AppointmentID FROM vw_MyAppointments WHERE VIN=@demo_vin);
SET @repair = (SELECT RepairID FROM vw_MyRepairs WHERE AppointmentID=@appointment);
CALL sp_CompleteRepair(@repair, 1, NULL, '[{"partId":1,"qty":1},{"partId":4,"qty":1}]');
SELECT RepairID, Status, CompletedByTechnicianID, CompletionDateTime FROM vw_MyRepairs WHERE RepairID=@repair;
SELECT PartID, QuantityUsed, UnitSellingPriceAtTimeOfUse, UnitCostAtTimeOfUse FROM PartsUsage WHERE RepairID=@repair;
SELECT PartID, PartName, QuantityOnHand FROM Part WHERE PartID IN (1,4);
SELECT 'DEMO_CHECK', 'completion records both usage rows', COUNT(*)=2 AND SUM(QuantityUsed)=2 AND MIN(RecordedByUserID)=3
FROM PartsUsage WHERE RepairID=@repair;

-- @demo close-appointment-and-submit-estimate sa_amy
SET @appointment = (SELECT sa.AppointmentID FROM ServiceAppointment sa JOIN Vehicle v USING(VehicleID) WHERE v.VIN=@demo_vin);
CALL sp_SetServiceAppointmentStatus(@appointment, 'Completed', NULL, NULL);
CALL sp_CreateRepairEstimate(@appointment, CURDATE(), 150.00, NULL);
SET @estimate = (SELECT EstimateID FROM RepairEstimate WHERE AppointmentID=@appointment);
CALL sp_CreateEstimateLineItem(@estimate, 1, 'Demonstration service', 1, 150.00, NULL);
CALL sp_SubmitRepairEstimate(@estimate, NULL);
SELECT EstimateID, Status, TotalAmount FROM RepairEstimate WHERE EstimateID=@estimate;

-- @demo advisor-cannot-approve-estimate sa_amy error=1370/42000
CALL sp_DecideRepairEstimate(1, 'Approved', NULL);

-- @demo manager-approval-and-inventory mgr_mike
SHOW GRANTS FOR CURRENT_USER USING 'role_manager';
SET @appointment = (SELECT sa.AppointmentID FROM ServiceAppointment sa JOIN Vehicle v USING(VehicleID) WHERE v.VIN=@demo_vin);
SET @estimate = (SELECT EstimateID FROM RepairEstimate WHERE AppointmentID=@appointment);
CALL sp_DecideRepairEstimate(@estimate, 'Approved', NULL);
SET @stock = (SELECT QuantityOnHand+5 FROM Part WHERE PartID=2);
CALL sp_AdjustPartInventory(2, @stock, 'Live demonstration delivery', NULL);
SELECT 'DEMO_CHECK', 'estimate approved by Mike', Status='Approved' AND ApprovedByUserID=1 FROM RepairEstimate WHERE EstimateID=@estimate;
CALL sp_ListAuditTrail('Part', JSON_OBJECT('PartID',2), NULL, NULL, NULL, NULL, 5);

-- @demo finalize-estimate-and-invoice sa_amy
SET @appointment = (SELECT sa.AppointmentID FROM ServiceAppointment sa JOIN Vehicle v USING(VehicleID) WHERE v.VIN=@demo_vin);
SET @estimate = (SELECT EstimateID FROM RepairEstimate WHERE AppointmentID=@appointment);
CALL sp_FinalizeRepairEstimate(@estimate, NULL);
CALL sp_CreateInvoice(@appointment, CURDATE(), 150.00, NULL);
SET @invoice = (SELECT InvoiceID FROM Invoice WHERE AppointmentID=@appointment);
CALL sp_CreateInvoiceLineItem(@invoice, 'Demonstration service', 1, 150.00, NULL);
CALL sp_FinalizeInvoice(@invoice, NULL);
SELECT 'DEMO_CHECK', 'invoice finalized by Amy', Status='Finalized' AND FinalizedByUserID=2 AND TotalAmount=150.00
FROM Invoice WHERE InvoiceID=@invoice;

-- @demo developer-is-not-a-person vsm_developer error=52001/45000
CALL sp_CreateCustomer('Developer must not impersonate Amy', NULL, NULL, 2);

-- @demo audit-history-and-reports mgr_mike
SET @vehicle = (SELECT VehicleID FROM Vehicle WHERE VIN=@demo_vin);
SET @appointment = (SELECT AppointmentID FROM ServiceAppointment WHERE VehicleID=@vehicle);
SET @repair = (SELECT RepairID FROM Repair WHERE AppointmentID=@appointment);
SELECT 'DEMO_CHECK', 'appointment and repair completed', sa.Status='Completed' AND r.Status='Completed' AND r.CompletedByTechnicianID=1
FROM ServiceAppointment sa JOIN Repair r USING(AppointmentID) WHERE r.RepairID=@repair;
SET @completion_context = (SELECT ContextID FROM AuditLog WHERE AffectedEntity='Repair' AND AffectedRecordID=@repair AND Action='Complete'
    AND JSON_UNQUOTE(JSON_EXTRACT(NewValue,'$.Status'))='Completed' ORDER BY AuditLogID DESC LIMIT 1);
SELECT 'DEMO_CHECK', 'completion audits share Ben identity and one context', COUNT(*)=5 AND MIN(UserID)=3 AND MAX(UserID)=3
    AND COUNT(DISTINCT ContextID)=1 AND MIN(SessionAccount)='tech_ben@localhost' AND MAX(SessionAccount)='tech_ben@localhost'
FROM AuditLog WHERE ContextID=@completion_context;
SELECT 'DEMO_CHECK', 'both stock deductions are one unit', COUNT(*)=2 AND MIN(JSON_EXTRACT(PreviousValue,'$.QuantityOnHand')-JSON_EXTRACT(NewValue,'$.QuantityOnHand'))=1
    AND MAX(JSON_EXTRACT(PreviousValue,'$.QuantityOnHand')-JSON_EXTRACT(NewValue,'$.QuantityOnHand'))=1
FROM AuditLog WHERE ContextID=@completion_context AND AffectedEntity='Part';
SELECT AuditLogID, Action, AffectedEntity, AffectedRecordID, UserID, SessionAccount, ContextID, ErrorNumber, TransactionOutcome
FROM AuditLog WHERE AuditLogID>@demo_audit_start ORDER BY AuditLogID;
SELECT sa.AppointmentID, sa.AppointmentDateTime, sa.Status, v.VIN, t.Name AS TechnicianName
FROM ServiceAppointment sa JOIN Vehicle v USING(VehicleID) JOIN Technician t USING(TechnicianID)
WHERE sa.AppointmentDateTime>=DATE(@demo_slot) AND sa.AppointmentDateTime<DATE(@demo_slot)+INTERVAL 1 DAY
ORDER BY sa.AppointmentDateTime;
SELECT * FROM vw_VehicleServiceHistory WHERE VehicleID=@vehicle;
SELECT RepairType, COUNT(*) AS TotalRepairs FROM Repair WHERE Status='Completed' GROUP BY RepairType ORDER BY TotalRepairs DESC;
SELECT * FROM vw_TechnicianWorkload WHERE AppointmentID=@appointment;
SELECT PartID, PartName, QuantityOnHand, MinimumInventoryLevel FROM Part WHERE QuantityOnHand<MinimumInventoryLevel ORDER BY QuantityOnHand;
SELECT InvoiceDate, SUM(TotalAmount) AS Revenue FROM Invoice WHERE Status='Finalized' GROUP BY InvoiceDate ORDER BY InvoiceDate;
CALL sp_ListAuditTrail('Repair', JSON_OBJECT('RepairID',@repair), NULL, NULL, NULL, NULL, 20);

-- @demo inspect-protected-history vsm_developer
SET @appointment = (SELECT sa.AppointmentID FROM ServiceAppointment sa JOIN Vehicle v USING(VehicleID) WHERE v.VIN=@demo_vin);
SET @repair = (SELECT RepairID FROM Repair WHERE AppointmentID=@appointment);
SELECT 'DEMO_CHECK', 'repair has three history versions and one current version', COUNT(*)=3 AND SUM(HistoryIsCurrent)=1
FROM RepairHistory WHERE RepairID=@repair;
SELECT 'DEMO_CHECK', 'no operation context leaked', COUNT(*)=0 FROM OperationContext;
SELECT 'DEMO_CHECK', 'no temporal write context leaked', COUNT(*)=0 FROM TemporalWriteContext;
SELECT 'DEMO_CHECK', 'no schema objects were added',
    (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_TYPE='BASE TABLE')=41
    AND (SELECT COUNT(*) FROM information_schema.VIEWS WHERE TABLE_SCHEMA=DATABASE())=6
    AND (SELECT COUNT(*) FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA=DATABASE())=48
    AND (SELECT COUNT(*) FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA=DATABASE())=187;
