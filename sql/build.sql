-- Ordered current SQL inputs for scripts/build.py.
-- The runner phases table/index/foreign-key creation and stops on errors.
-- Direct SOURCE is deliberately refused before any DDL.

SIGNAL SQLSTATE '45000'
SET MESSAGE_TEXT = 'Use python3 scripts/build.py; direct SOURCE builds are disabled';

SOURCE 01_schema.sql
SOURCE 02_indexes.sql
SOURCE 04_procedures.sql
SOURCE 03_views_reports.sql
SOURCE 06_sample_data.sql
SOURCE 05_triggers_roles.sql
SOURCE 08_application_security.sql
SOURCE 08_demo_accounts.sql
SOURCE 07_tests.sql
