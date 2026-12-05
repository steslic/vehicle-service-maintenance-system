-- Simulate a Power BI import from the separate MySQL reporting database.
SELECT AppointmentDate, Status, AppointmentCount, RefreshedAtUTC
FROM vsm_dev_reporting_dec6.AppointmentCounts
ORDER BY AppointmentDate, Status;
