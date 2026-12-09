INSERT INTO analytics.DimDate VALUES (0,NULL,NULL,NULL,NULL,NULL,0);
INSERT INTO analytics.DimDate
WITH observed AS (
    SELECT CAST(AppointmentDateTime AS DATE) AS d FROM dw_stage_appointment
    UNION SELECT InvoiceDate FROM dw_stage_invoice
    UNION SELECT CAST(FinalizedAt AS DATE) FROM dw_stage_invoice
    UNION SELECT CAST(RepairDateTime AS DATE) FROM dw_stage_repair
    UNION SELECT CAST(CompletedAt AS DATE) FROM dw_stage_repair
    UNION SELECT CAST(RecordedAt AS DATE) FROM dw_stage_usage
), bounds AS (SELECT MIN(d) AS lo, MAX(d) AS hi FROM observed)
SELECT CAST(strftime(day,'%Y%m%d') AS INTEGER), CAST(day AS DATE),
       year(day), quarter(day), month(day), dayofmonth(day), year(day)*10+quarter(day)
FROM bounds, generate_series(lo,hi,INTERVAL 1 DAY) AS series(day);

INSERT INTO analytics.DimRegion VALUES (0,'UNKNOWN','Unknown','Appointment service geography; missing assignment');
INSERT INTO analytics.DimRegion SELECT RegionID,RegionCode,RegionName,'Appointment service geography' FROM dw_stage_region WHERE RegionID<>0;
INSERT INTO analytics.DimPart VALUES (0,NULL,NULL,'Unknown');
INSERT INTO analytics.DimPart SELECT PartID,PartID,PartNumber,PartName FROM dw_stage_part;
INSERT INTO analytics.DimAppointment
SELECT a.AppointmentID,a.VehicleID,v.CustomerID,
       CAST(strftime(a.AppointmentDateTime,'%Y%m%d') AS INTEGER),a.RegionID,
       a.AppointmentDateTime,a.Status
FROM dw_stage_appointment a LEFT JOIN dw_stage_vehicle v ON v.VehicleID=a.VehicleID;

INSERT INTO analytics.FactInvoice
SELECT i.InvoiceID,i.AppointmentID,CAST(strftime(i.InvoiceDate,'%Y%m%d') AS INTEGER),
       COALESCE(CAST(strftime(i.FinalizedAt,'%Y%m%d') AS INTEGER),0),a.RegionKey,i.Status,
       i.FinalizedAt,i.TotalAmount,COALESCE(l.LineCount,0),s.LoadID
FROM dw_stage_invoice i
JOIN analytics.DimAppointment a ON a.AppointmentKey=i.AppointmentID
LEFT JOIN (SELECT InvoiceID,COUNT(*) AS LineCount FROM dw_stage_invoice_line GROUP BY InvoiceID) l
  ON l.InvoiceID=i.InvoiceID
CROSS JOIN analytics.LoadState s
WHERE i.Status='Finalized';

INSERT INTO analytics.FactRepair
SELECT r.RepairID,r.AppointmentID,CAST(strftime(r.RepairDateTime,'%Y%m%d') AS INTEGER),
       CAST(strftime(r.CompletedAt,'%Y%m%d') AS INTEGER),a.RegionKey,r.TechnicianID,
       r.RepairType,r.CompletedAt,r.LaborHours,r.ActualLaborCost,s.LoadID
FROM dw_stage_repair r JOIN analytics.DimAppointment a ON a.AppointmentKey=r.AppointmentID CROSS JOIN analytics.LoadState s WHERE r.Status='Completed';

INSERT INTO analytics.FactPartsUsage
SELECT u.PartsUsageID,r.RepairID,r.AppointmentKey,COALESCE(p.PartKey,0),u.PartID,
       r.CompletionDateKey,CAST(strftime(u.RecordedAt,'%Y%m%d') AS INTEGER),r.RegionKey,
       u.RecordedAt,u.QuantityUsed,u.UnitCost,u.UnitSellingPrice,
       CAST(CAST(u.QuantityUsed AS DECIMAL(12,0))*u.UnitCost AS DECIMAL(28,2)),
       CAST(CAST(u.QuantityUsed AS DECIMAL(12,0))*u.UnitSellingPrice AS DECIMAL(28,2)),s.LoadID
FROM dw_stage_usage u JOIN analytics.FactRepair r ON r.RepairID=u.RepairID
LEFT JOIN analytics.DimPart p ON p.SourcePartID=u.PartID
CROSS JOIN analytics.LoadState s;
