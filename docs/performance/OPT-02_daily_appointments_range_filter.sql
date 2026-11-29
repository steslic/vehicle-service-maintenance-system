-- Read-only daily report comparison on a day present in the selected database.
SET @ReportDate = (SELECT DATE(MIN(AppointmentDateTime)) FROM ServiceAppointment);
SELECT @ReportDate AS SelectedDay;
EXPLAIN ANALYZE
SELECT AppointmentID, AppointmentDateTime, Status FROM ServiceAppointment
WHERE DATE(AppointmentDateTime)=@ReportDate ORDER BY AppointmentDateTime;
EXPLAIN ANALYZE
SELECT AppointmentID, AppointmentDateTime, Status FROM ServiceAppointment
WHERE AppointmentDateTime>=@ReportDate AND AppointmentDateTime<@ReportDate+INTERVAL 1 DAY
ORDER BY AppointmentDateTime;
SELECT (SELECT COUNT(*) FROM ServiceAppointment WHERE DATE(AppointmentDateTime)=@ReportDate) AS FunctionCount,
       (SELECT COUNT(*) FROM ServiceAppointment WHERE AppointmentDateTime>=@ReportDate
        AND AppointmentDateTime<@ReportDate+INTERVAL 1 DAY) AS RangeCount;
