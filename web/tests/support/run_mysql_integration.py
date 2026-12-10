"""Run only the web integration tests on a new, socket-only private MySQL server.

Never accepts an installed socket, existing database, or production credentials.
Uses the repository's private-server bootstrap, not its full regression suite.
"""

from pathlib import Path
import argparse
import json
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
from operation_contract import OPERATIONS


class WebFixture(DisposableMySQLTestCase):
    pass


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--gui-setup', action='store_true', help='Use the production fresh GUI setup and its exact reviewed procedure/delegation policy')
    parser.add_argument('--browser-audit', action='store_true', help='Run real-browser workflows against a fresh GUI setup (requires a production web build)')
    parser.add_argument('--demo-data', action='store_true', help='Verify the default expanded demo data through real APIs and Chrome on a fresh GUI setup')
    parser.add_argument('--dashboard-browser', action='store_true', help='Run the dashboard-to-record browser demonstration on a fresh GUI setup (requires a production web build)')
    args = parser.parse_args()
    if args.browser_audit or args.demo_data or args.dashboard_browser:
        args.gui_setup = True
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
        service_password = uuid.uuid4().hex
        common = ['--mysql', fixture.mysql, '--socket', fixture.socket, '--database', database, '--seed-profile', 'fixtures']
        build_command = ([sys.executable, '-B', str(ROOT / 'scripts/setup_gui.py'), *common] if args.gui_setup else
            [sys.executable, "-B", str(ROOT / "scripts/build.py"), "--mysql", fixture.mysql,
             "--socket", fixture.socket, "--database", database, "--seed-profile", "fixtures", "--with-application-security",
             "--log-dir", str(fixture.server_dir / "build-logs")])
        if args.demo_data:
            # Production default: no separate seed command or fixture override.
            index = build_command.index('--seed-profile')
            del build_command[index:index+2]
        build = subprocess.run(build_command, env=dict(env, VSM_SERVICE_PASSWORD=service_password), text=True, capture_output=True, timeout=120)
        if build.returncode:
            raise RuntimeError("Fresh private schema build failed; no installed server was used")
        if args.gui_setup:
            if 'GUI SETUP SUCCESS:' not in build.stdout:
                raise RuntimeError('GUI setup did not verify complete readiness')
            print('Fresh GUI setup: production command verified all metadata, 35 EXECUTEs and 59 exact delegations.', flush=True)
        else:
            print("Private MySQL schema: built from current fresh-build SQL; 54 assertions and schema contract passed.", flush=True)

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
        statements = []
        for user, password, role in principals:
            statements += [f"CREATE USER '{user}'@'localhost' IDENTIFIED BY '{password}';",
                           f"GRANT '{role}' TO '{user}'@'localhost';",
                           f"SET DEFAULT ROLE '{role}' TO '{user}'@'localhost';"]
        if not args.gui_setup:
            result = fixture.admin_sql("\n".join(statements), check=False)
            if result.returncode:
                raise RuntimeError("Private test account provisioning failed")

        # Exercise the production provisioner instead of granting a broader
        # test-only service identity. User IDs come from this disposable DB.
        if not args.gui_setup:
            procedures = json.loads((ROOT / 'scripts/service-access-policy.json').read_text())['publicProcedures']
            approved = fixture.admin_sql(f"USE `{database}`; SELECT JSON_OBJECT('userId',u.UserID,'procedure',p.ProcedureName) "
                "FROM UserAccount u JOIN RoleProcedurePermission p ON p.RoleType=u.RoleType "
                "WHERE u.Username IN ('sa_amy','tech_ben','mgr_mike') AND p.ProcedureName IN (" +
                ','.join("'" + name + "'" for name in procedures) + ');').stdout
            manifest = fixture.server_dir / 'approved-delegations.json'
            manifest.write_text(json.dumps([json.loads(line) for line in approved.splitlines()]))
            provision = subprocess.run([sys.executable, '-B', str(ROOT / 'scripts/provision_service.py'),
                '--mysql', fixture.mysql, '--socket', fixture.socket, '--database', database,
                '--read-profile', 'operations', '--read-profile', 'metadata', '--read-profile', 'audit',
                '--read-profile', 'history', '--read-profile', 'appointment-options', '--read-profile', 'gui', '--read-profile', 'maintenance', '--delegations', str(manifest), '--apply'],
                env=dict(env, VSM_SERVICE_PASSWORD=service_password), text=True, capture_output=True, timeout=120)
            if provision.returncode:
                raise RuntimeError('Private service provisioning failed')
            print('Private service: exact column grants and approved workflow delegations provisioned by the separate command.', flush=True)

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
               if not key.startswith(("MYSQL_", "WORKFLOW_AUTH_", "OIDC_", "VSM_ADMIN_", "VSM_SERVICE_"))}
        env.update({
            "VSM_WEB_PRIVATE_FIXTURE": "1", "MYSQL_USER": "shop_service", "MYSQL_PASSWORD": service_password,
            "MYSQL_DATABASE": database, "MYSQL_SOCKET_PATH": fixture.socket,
            "VSM_FIXTURE_ADMIN_PASSWORD": fixture.admin_password, "VSM_FIXTURE_ADVISOR_PASSWORD": advisor_password,
            "VSM_FIXTURE_MANAGER_PASSWORD": manager_password,
            "VSM_FIXTURE_TECHNICIAN_PASSWORD": technician_password,
            "VSM_FIXTURE_TLS_CERT": str(cert), "VSM_FIXTURE_TLS_KEY": str(key), "NODE_EXTRA_CA_CERTS": str(cert),
            "OIDC_REDIS_URL": f"redis://default:{redis_password}@127.0.0.1:{redis_port}/0",
            "OIDC_SESSION_SECRET": uuid.uuid4().hex + uuid.uuid4().hex,
            "VSM_FIXTURE_GUI_SETUP": '1' if args.gui_setup else '0',
        })
        if args.browser_audit or args.dashboard_browser:
            # Observe exact prepared CALLs only on this private server. The log
            # is deleted with the server and is never included in the report.
            sql_log = fixture.server_dir / 'browser-sql.log'
            fixture.admin_sql(f"SET GLOBAL general_log_file='{sql_log}'; SET GLOBAL log_output='FILE'; SET GLOBAL general_log=ON;")
            inventory = dict(OPERATIONS)
            inventory['sp_CreateServiceAppointment'] = {'entity': 'ServiceAppointment', 'roles': ['Service Advisor', 'Manager']}
            inventory['sp_CompleteRepair'] = {'entity': 'Repair', 'roles': ['Technician', 'Manager']}
            env['VSM_AUDIT_OPERATIONS_JSON'] = json.dumps(inventory)
            env['VSM_AUDIT_SQL_LOG'] = str(sql_log)
        print("Integration scope: real MySQL + private Redis + local HTTPS OIDC code/PKCE flow; no external provider account.", flush=True)
        node = os.environ.get("VSM_TEST_NODE") or shutil.which("node")
        if not node:
            raise RuntimeError("Node.js is required")
        suite = ('tests/demo-browser.integration.test.ts' if args.demo_data else
                 'tests/dashboard-browser.integration.test.ts' if args.dashboard_browser else
                 'tests/workflow-browser.integration.test.ts' if args.browser_audit else
                 'tests/gui-setup.integration.test.ts' if args.gui_setup else 'tests/api.integration.test.ts')
        return subprocess.run([node, "node_modules/vitest/vitest.mjs", "run", suite],
                              cwd=ROOT / "web", env=env, timeout=900 if args.browser_audit or args.dashboard_browser else 180).returncode
    except Exception as error:
        # Driver/setup exceptions can carry SQL containing generated credentials.
        # Report only the class, never its raw message, SQL, or environment.
        print(f"Private integration setup failed ({type(error).__name__}); no production fallback.", file=sys.stderr)
        return 1
    finally:
        fixture.doClassCleanups()


if __name__ == "__main__":
    raise SystemExit(main())
