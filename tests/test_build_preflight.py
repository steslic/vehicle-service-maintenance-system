"""Privilege edge cases that must never authorize a destructive reset."""

import unittest

import mysql_test_support  # Adds the shared scripts path.
from accounts import verify_build_privileges


class BuildAuthorityTests(unittest.TestCase):
    class GrantSession:
        def __init__(self, grants):
            self.grants = grants

        def run(self, sql):
            return {'SELECT CURRENT_ROLE();': 'NONE',
                    'SHOW GRANTS FOR CURRENT_USER;': self.grants,
                    'SELECT @@partial_revokes;': '1'}[sql]

    def test_partial_global_revocation_cannot_authorize_a_reset(self):
        session = self.GrantSession("GRANT ALL PRIVILEGES ON *.* TO 'builder'@'localhost'\n"
            "REVOKE CREATE ON `vsm_dev_target`.* FROM 'builder'@'localhost'")
        with self.assertRaisesRegex(ValueError, 'missing privileges: CREATE'):
            verify_build_privileges(session, 'vsm_dev_target', {'CREATE', 'DROP'}, context='Developer')

    def test_static_all_privileges_cannot_imply_dynamic_role_authority(self):
        session = self.GrantSession("GRANT ALL PRIVILEGES ON *.* TO 'admin'@'localhost'")
        with self.assertRaisesRegex(ValueError, 'missing privileges: ROLE_ADMIN'):
            verify_build_privileges(session, 'vsm_dev_target', {'CREATE USER', 'ROLE_ADMIN'}, context='Demo administrator')

    def test_demo_grants_require_existing_delegation_authority(self):
        session = self.GrantSession("GRANT SELECT, EXECUTE ON `vsm_dev_target`.* TO 'admin'@'localhost'")
        with self.assertRaisesRegex(ValueError, 'WITH GRANT OPTION'):
            verify_build_privileges(session, 'vsm_dev_target', {'SELECT', 'EXECUTE'},
                                    context='Demo administrator', grantable=True)
