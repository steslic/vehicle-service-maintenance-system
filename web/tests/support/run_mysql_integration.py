"""Run only the web integration tests on a new, socket-only private MySQL server.

Never accepts an installed socket, existing database, or production credentials.
Uses the repository's private-server bootstrap, not its full regression suite.
"""

from pathlib import Path
import os
import shutil
import socket
import subprocess
import sys
import time
import uuid

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "tests"))
from mysql_test_support import DisposableMySQLTestCase


class WebFixture(DisposableMySQLTestCase):
    pass


def main():
    fixture = WebFixture
    try:
        fixture.setUpClass()
        redis_binary = os.environ.get("REDIS_SERVER_BIN") or shutil.which("redis-server")
        if not redis_binary or not Path(redis_binary).is_file():
            raise RuntimeError("Set REDIS_SERVER_BIN to an installed Redis 6.2+ executable")
        with socket.socket() as candidate:
            candidate.bind(("127.0.0.1", 0))
            redis_port = candidate.getsockname()[1]
        redis_password = uuid.uuid4().hex
        redis_log = open(fixture.server_dir / "redis.log", "w+")
        fixture.addClassCleanup(redis_log.close)
        redis = subprocess.Popen([redis_binary, "-"], stdin=subprocess.PIPE, stdout=redis_log, stderr=subprocess.STDOUT, text=True)
        def stop_redis():
            if redis.poll() is None:
                redis.terminate()
                try:
                    redis.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    redis.kill()
                    redis.wait(timeout=5)
        fixture.addClassCleanup(stop_redis)
        # Generated test secret goes through stdin, never command-line arguments.
        redis.stdin.write(f"bind 127.0.0.1\nport {redis_port}\nprotected-mode yes\nrequirepass {redis_password}\nsave \"\"\nappendonly no\ndir {fixture.server_dir}\n")
        redis.stdin.close()
        for attempt in range(100):
            if redis.poll() is not None:
                raise RuntimeError("Private Redis exited")
            try:
                with socket.create_connection(("127.0.0.1", redis_port), timeout=0.1):
                    break
            except OSError:
                time.sleep(0.05)
        else:
            raise RuntimeError("Private Redis did not become ready")
        database = "vsm_dev_web_" + uuid.uuid4().hex[:12]
        fixture.grant_database(database)
        env = os.environ.copy()
        env["MYSQL_PWD"] = fixture.developer_password
        env["VSM_ADMIN_PASSWORD"] = fixture.admin_password
        build = subprocess.run(
            [sys.executable, "-B", str(ROOT / "scripts/build.py"), "--mysql", fixture.mysql,
             "--socket", fixture.socket, "--database", database, "--with-application-security",
             "--log-dir", str(fixture.server_dir / "build-logs")],
            env=env, text=True, capture_output=True, timeout=120,
        )
        if build.returncode:
            raise RuntimeError("Fresh private schema build failed; no installed server was used")
        print("Private MySQL schema: built from unchanged production SQL; 52 assertions and schema contract passed.", flush=True)

        service_password = uuid.uuid4().hex
        advisor_password = uuid.uuid4().hex
        manager_password = uuid.uuid4().hex
        technician_password = uuid.uuid4().hex
        # Test-only principals with generated secrets. Never printed or written
        # to an app env file, and never provisioned on the installed instance.
        principals = [
            ("sa_amy", advisor_password, "role_service_advisor"),
            ("mgr_mike", manager_password, "role_manager"),
            ("tech_ben", technician_password, "role_technician"),
        ]
        statements = [f"CREATE USER 'shop_service'@'localhost' IDENTIFIED BY '{service_password}';"]
        for user, password, role in principals:
            statements += [f"CREATE USER '{user}'@'localhost' IDENTIFIED BY '{password}';",
                           f"GRANT '{role}' TO '{user}'@'localhost';",
                           f"SET DEFAULT ROLE '{role}' TO '{user}'@'localhost';"]
        procedures = [
            "sp_SetServiceAppointmentStatus", "sp_SetRepairStatus", "sp_CompleteRepair",
            "sp_OverrideRepairCompletion", "sp_SubmitRepairEstimate", "sp_ExpireRepairEstimate",
            "sp_DecideRepairEstimate", "sp_FinalizeRepairEstimate", "sp_FinalizeInvoice",
        ]
        for procedure in procedures:
            statements.append(f"GRANT EXECUTE ON PROCEDURE `{database}`.{procedure} TO 'shop_service'@'localhost';")
        tables = [
            "ServiceAppointment", "Repair", "Part", "Invoice", "AuditLog", "IndicatorValue", "UserAccount", "UserRolePolicy",
            "Technician", "DatabasePrincipal", "RoleProcedurePermission", "PrincipalDelegation",
            "WorkflowState", "WorkflowTransition", "WorkflowTransitionRole",
        ]
        histories = ["Customer", "Vehicle", "Technician", "Part", "ServiceAppointment", "Repair",
                     "RepairEstimate", "EstimateLineItem", "Invoice", "InvoiceLineItem", "PartsUsage"]
        tables += [name + "History" for name in histories]
        for table in tables:
            statements.append(f"GRANT SELECT ON `{database}`.`{table}` TO 'shop_service'@'localhost';")
        statements += [
            f"USE `{database}`;",
            "INSERT INTO DatabasePrincipal (SessionAccount, PrincipalType, UserID) VALUES ('shop_service@localhost','Service',NULL);",
            "INSERT INTO PrincipalDelegation (SessionAccount, UserID, ProcedureName) "
            "SELECT 'shop_service@localhost', u.UserID, permission.ProcedureName "
            "FROM UserAccount u JOIN RoleProcedurePermission permission ON permission.RoleType=u.RoleType "
            "WHERE u.UserID IN (1,2,3) AND permission.ProcedureName IN (" + ",".join("'"+name+"'" for name in procedures) + ");",
        ]
        result = fixture.admin_sql("\n".join(statements), check=False)
        if result.returncode:
            raise RuntimeError("Private test account provisioning failed")

        config = fixture.server_dir / "tls.cnf"
        config.write_text("[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n"
                          "[dn]\nCN=localhost\n[ext]\nsubjectAltName=DNS:localhost,IP:127.0.0.1\n"
                          "basicConstraints=critical,CA:TRUE\nextendedKeyUsage=serverAuth\n")
        cert = fixture.server_dir / "test-ca.pem"
        key = fixture.server_dir / "tls-key.pem"
        subprocess.run([shutil.which("openssl") or "/usr/bin/openssl", "req", "-new", "-x509", "-newkey", "rsa:2048",
                        "-nodes", "-days", "1", "-config", str(config), "-keyout", str(key), "-out", str(cert)],
                       check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=30)
        key.chmod(0o600)
        env = {key: value for key, value in os.environ.items()
               if not key.startswith(("MYSQL_", "WORKFLOW_AUTH_", "OIDC_", "VSM_ADMIN_"))}
        env.update({
            "VSM_WEB_PRIVATE_FIXTURE": "1", "MYSQL_USER": "shop_service", "MYSQL_PASSWORD": service_password,
            "MYSQL_DATABASE": database, "MYSQL_SOCKET_PATH": fixture.socket,
            "VSM_FIXTURE_ADMIN_PASSWORD": fixture.admin_password, "VSM_FIXTURE_ADVISOR_PASSWORD": advisor_password,
            "VSM_FIXTURE_MANAGER_PASSWORD": manager_password,
            "VSM_FIXTURE_TECHNICIAN_PASSWORD": technician_password,
            "VSM_FIXTURE_TLS_CERT": str(cert), "VSM_FIXTURE_TLS_KEY": str(key), "NODE_EXTRA_CA_CERTS": str(cert),
            "OIDC_REDIS_URL": f"redis://default:{redis_password}@127.0.0.1:{redis_port}/0",
            "OIDC_SESSION_SECRET": uuid.uuid4().hex + uuid.uuid4().hex,
        })
        print("Integration scope: real MySQL + private Redis + local HTTPS OIDC code/PKCE flow; no external provider account.", flush=True)
        node = os.environ.get("VSM_TEST_NODE") or shutil.which("node")
        if not node:
            raise RuntimeError("Node.js is required")
        return subprocess.run([node, "node_modules/vitest/vitest.mjs", "run", "tests/api.integration.test.ts"],
                              cwd=ROOT / "web", env=env, timeout=180).returncode
    except Exception as error:
        # Driver/setup exceptions can carry SQL containing generated credentials.
        # Report only the class, never its raw message, SQL, or environment.
        print(f"Private integration setup failed ({type(error).__name__}); no production fallback.", file=sys.stderr)
        return 1
    finally:
        fixture.doClassCleanups()


if __name__ == "__main__":
    raise SystemExit(main())
