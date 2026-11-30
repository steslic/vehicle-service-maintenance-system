-- Optional fictional local logins, role membership, and default-role activation only.
-- Application roles/grants must already be installed by 08_application_security.sql.
-- scripts/build.py --with-demo-accounts installs security first, then these logins.
-- Usernames match the fixture UserAccount and DatabasePrincipal identities.
-- Existing principals are refused; these passwords are for local demonstrations only.

CREATE USER 'sa_amy'@'localhost'   IDENTIFIED BY 'Advisor#2026';
CREATE USER 'tech_ben'@'localhost' IDENTIFIED BY 'Tech#2026';
CREATE USER 'mgr_mike'@'localhost' IDENTIFIED BY 'Manager#2026';
GRANT 'role_service_advisor' TO 'sa_amy'@'localhost';
GRANT 'role_technician'      TO 'tech_ben'@'localhost';
GRANT 'role_manager'         TO 'mgr_mike'@'localhost';
SET DEFAULT ROLE 'role_service_advisor' TO 'sa_amy'@'localhost';
SET DEFAULT ROLE 'role_technician'      TO 'tech_ben'@'localhost';
SET DEFAULT ROLE 'role_manager'         TO 'mgr_mike'@'localhost';
