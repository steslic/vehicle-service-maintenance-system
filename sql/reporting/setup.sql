-- Run once through an already authorized schema owner on a selected dev server.
-- No IF NOT EXISTS: an occupied name requires inspection, never implicit reuse.
-- This file is separate from the canonical ODS build manifest.
CREATE DATABASE vsm_dev_reporting_dec6
  CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin;

CREATE TABLE vsm_dev_reporting_dec6.AppointmentCounts (
  AppointmentDate DATE NOT NULL,
  Status VARCHAR(20) NOT NULL,
  AppointmentCount BIGINT NOT NULL,
  RefreshedAtUTC DATETIME(6) NOT NULL,
  PRIMARY KEY (AppointmentDate, Status),
  CONSTRAINT chk_appointment_count_positive CHECK (AppointmentCount > 0)
) ENGINE=InnoDB;
