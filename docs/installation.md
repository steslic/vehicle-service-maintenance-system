> Regional financial schema changes are **fresh-build only**. Use a new private
> server, new database names and a new warehouse path. Existing installations
> receive no automatic update; existing-installation walkthroughs below do not
> upgrade them to this schema. See [regional implementation rules](regional-financial-reporting.md).

# Fresh installation: operational GUI, ODS, warehouse and reporting

This is the authoritative command sequence for a complete new development
installation. Run the numbered steps in order from the repository root. The
existing MySQL operational database is the ODS; the GUI and warehouse reader must
select that same database.

## GUI login prerequisite

> **Plan for external OIDC and Redis before installing the GUI.** Browser login
> requires an external identity provider, an application registered with that
> provider, a provider user mapped to an employee, and a running Redis 6.2+
> session store. Neither service is bundled. Seeded MySQL employees are **not
> automatically browser login accounts**; `GUI SETUP SUCCESS` completes database
> setup, not browser authentication.

[Step 4](#4-configure-and-start-the-gui-against-the-same-ods) walks through one
complete local setup using macOS/Homebrew, Auth0 and the seeded employee Amy.
It uses local HTTPS and requires access to create an Auth0 development tenant,
API, application and user. Allow time for that setup before a demonstration.
Other compatible OIDC providers can use the [detailed authentication guide](web-authentication.md).

These accounts serve different purposes, even when their names look alike:

| Account | Purpose and credentials |
| --- | --- |
| OIDC provider account | The external user's email/login and password authenticate in the provider's browser page. Its issuer and signed subject identify the user to this application. |
| MySQL `UserAccount` employee record | A row such as `sa_amy`, with an employee `UserID` and `RoleType`. It holds no browser password. A reviewed subject mapping connects the provider user to this row. |
| Native MySQL account | A server login such as `vsm_developer@localhost`, used by MySQL tools. Optional native demo-person logins belong to the separate SQL demo; fresh GUI setup does not create them. Their SQL passwords cannot sign into the browser. |
| `shop_service` | The GUI backend's restricted native MySQL service account, created in step 3. Its password belongs in server-side database configuration, never in the browser login form. It does not identify the employee. |

Already installed? Skip the fresh setup and use
[Demonstrating Reporting with an Existing Installation](#demonstrating-reporting-with-an-existing-installation).

| Setting | Value throughout this guide |
| --- | --- |
| Operational database / ODS | `vsm_dev_regional_ods` |
| GUI `MYSQL_DATABASE` | `vsm_dev_regional_ods` |
| Refresh `ODS_DATABASE` | `vsm_dev_regional_ods` |
| Reporting database | `vsm_dev_reporting_regional` |
| Local warehouse | `$WAREHOUSE_FILE` inside the new private server directory |
| MySQL socket / GUI `MYSQL_SOCKET_PATH` | `$DEV_SOCKET` inside that same directory |
| GUI database login | `shop_service` |
| Setup / prototype refresh login | `vsm_developer` |

## 1. Prepare a fresh server and tools

Use a new MySQL instance with **neither database nor any project accounts/roles
already present**. Do not run this fresh sequence on the installed local server
when it already hosts the project. A different database name on the same server
does not avoid server-wide account/role collisions.

The two setup logins are `vsm_admin@localhost` and `vsm_developer@localhost`.
GUI setup also requires these names unused at every host: `role_service_advisor`,
`role_technician`, `role_manager`, `sa_amy`, `tech_ben`, `mgr_mike`, `tech_carla`,
`shop_service`, and `shop_service_calls`. The setup accounts created in step 2 are
expected and are not GUI collisions. Human `UserAccount` fixture rows inside the
ODS are distinct from native MySQL logins.

Install Git, Python 3.11+ for the warehouse (the database tools alone support
3.9+), MySQL client/server 8.0.18+ and Node.js 24/npm. MySQL 26.7.0 and Python 3.14
are the CI targets; MariaDB is unsupported. The application also supports the
Node ranges in [web/package.json](../web/package.json).

### Install the Python dependency

```bash
python3 -m venv .venv-warehouse
.venv-warehouse/bin/python -m pip install -r requirements-warehouse.txt
```

### Start the private MySQL server

Run in a dedicated Terminal as your normal OS user, without `sudo`. Set the two
executable paths for your installation. `mktemp` creates a new owner-only directory
under `/tmp`; initialization never uses an installed server's data directory.
Keep this Terminal and its variables through shutdown in step 8.
Use a second Terminal for Redis in step 4a and a third for Next.js in step 4d;
keep the original Terminal available for setup, reporting and ETL commands.

```bash
MYSQL_BIN=/usr/local/mysql/bin/mysql
MYSQLD_BIN=/usr/local/mysql/bin/mysqld
ODS_DATABASE=vsm_dev_regional_ods
REPORTING_DATABASE=vsm_dev_reporting_regional

umask 077
DEV_MYSQL_DIR=$(mktemp -d /tmp/vsm-dec6.XXXXXX)
DEV_SOCKET="$DEV_MYSQL_DIR/mysql.sock"
WAREHOUSE_FILE="$DEV_MYSQL_DIR/appointments.duckdb"
mkdir "$DEV_MYSQL_DIR/data"

"$MYSQLD_BIN" --no-defaults --initialize-insecure \
  --datadir="$DEV_MYSQL_DIR/data" >"$DEV_MYSQL_DIR/initialize.log" 2>&1

"$MYSQLD_BIN" --no-defaults \
  --datadir="$DEV_MYSQL_DIR/data" \
  --socket="$DEV_SOCKET" --pid-file="$DEV_MYSQL_DIR/mysql.pid" \
  --log-error="$DEV_MYSQL_DIR/server.log" \
  --skip-networking --mysqlx=OFF --skip-log-bin \
  --default-time-zone=+00:00 --default-storage-engine=InnoDB \
  --transaction-isolation=REPEATABLE-READ --autocommit=ON \
  --innodb-flush-log-at-trx-commit=1 --innodb-buffer-pool-size=64M \
  --read-only=OFF --super-read-only=OFF --partial-revokes=OFF \
  --character-set-server=utf8mb4 --collation-server=utf8mb4_0900_ai_ci \
  --sql-mode=ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION \
  >"$DEV_MYSQL_DIR/console.log" 2>&1 &
DEV_MYSQL_PID=$!
printf 'Private directory: %s\nSocket: %s\nPID: %s\n' \
  "$DEV_MYSQL_DIR" "$DEV_SOCKET" "$DEV_MYSQL_PID"
```

Stop on any initialization/startup error and inspect `initialize.log`,
`server.log` and `console.log` in the printed directory. Do not continue to
account setup until the readiness check below succeeds. `--no-defaults` prevents
loading an installed server's configuration. Networking and the X protocol are
disabled, so this server can coexist with the installed server without taking
its ports or `/tmp/mysql.sock`. Its socket is protected by the 0700 directory.

The flags explicitly provide the build's required engine, isolation, durability,
writable state, charset, UTC and SQL-mode settings. Foreign-key and unique checks
use MySQL's enabled defaults, and setup verifies both are enabled before building.
Binary logging is disabled for this disposable instance, so no global
`log_bin_trust_function_creators` change is needed. Database setup scripts do not
start the server or change these global settings themselves.

### Wait for a real connection

This bounded check connects as the newly initialized root account on **only**
`DEV_SOCKET`; checking a socket file or accepting an authentication failure as
readiness would not prove a usable connection. The blank password is specific to
this fresh `--initialize-insecure` instance. No installed root credential is used.

```bash
DEV_MYSQL_READY=0
DEV_MYSQL_ATTEMPTS=0
while [ "$DEV_MYSQL_ATTEMPTS" -lt 100 ]; do
  if ! kill -0 "$DEV_MYSQL_PID" 2>/dev/null; then
    break
  fi
  if "$MYSQL_BIN" --no-defaults --no-login-paths --protocol=SOCKET \
      --socket="$DEV_SOCKET" --user=root --password= --connect-timeout=1 \
      --batch --skip-column-names --execute='SELECT 1;' >/dev/null 2>&1; then
    DEV_MYSQL_READY=1
    break
  fi
  DEV_MYSQL_ATTEMPTS=$((DEV_MYSQL_ATTEMPTS + 1))
  sleep 0.2
done
if [ "$DEV_MYSQL_READY" -eq 1 ]; then
  printf 'MYSQL READY: %s\n' "$DEV_SOCKET"
else
  printf 'MySQL is not ready; stop here and inspect %s\n' "$DEV_MYSQL_DIR" >&2
  false
fi
```

Continue only after `MYSQL READY` appears. All later commands reuse this
`DEV_SOCKET`; do not replace it with the installed server's socket. The warehouse
also stays inside this directory, preserving any existing local warehouse file.
Passwords for the new project accounts are entered at hidden prompts. Step 2
creates the admin/developer passwords; step 3 creates the service password.
[Account policy](build-accounts.md) documents the exact grants.

## 2. Create accounts with both database scopes

On the fresh server, bootstrap the project administrator, then create the
developer in a separate invocation. **Both commands include both database names.**
The commands authorize schema scopes; they do not create either database.

```bash
python3 -B scripts/accounts.py --mysql "$MYSQL_BIN" --socket "$DEV_SOCKET" \
  --database "$ODS_DATABASE" --database "$REPORTING_DATABASE" --bootstrap-admin

python3 -B scripts/accounts.py --mysql "$MYSQL_BIN" --socket "$DEV_SOCKET" \
  --database "$ODS_DATABASE" --database "$REPORTING_DATABASE" --create-developer
```

The first command requests the root connection password: **press Enter** for the
fresh server initialized above. Then choose a new `vsm_admin` password. The
second command requests that admin password and a new
`vsm_developer` password. Admin receives the exact two scopes with GRANT OPTION;
developer receives the standard schema-owner policy for those scopes without
GRANT OPTION. Underscores are escaped rather than treated as wildcard matches.
Existing account names cause failure; passwords are never reset.

## 3. Build the ODS and provision the GUI service

Use the wrapper directly on the still-absent ODS. Do **not** first run `build.py`,
`--with-application-security`, or `--with-demo-accounts`: the wrapper owns that
build, and pre-created databases/roles make its collision checks refuse.

```bash
# Optional read-only check; this does not install anything.
python3 -B scripts/setup_gui.py --mysql "$MYSQL_BIN" --socket "$DEV_SOCKET" \
  --database "$ODS_DATABASE" -p --admin-password --plan

python3 -B scripts/setup_gui.py --mysql "$MYSQL_BIN" --socket "$DEV_SOCKET" \
  --database "$ODS_DATABASE" -p --admin-password --service-password
```

The installation requests existing developer/admin passwords, then a new
`shop_service` password and confirmation. Save that service password privately
for step 4. Expect `GUI SETUP SUCCESS` and a result containing 362 GUI rows,
35 EXECUTE grants, 59 delegation pairs and `postApplyPlan: noop`. The wrapper's
build runs 77 SQL assertions and validates the 287-object ODS contract; it then
provisions the exact GUI read profiles and resolves employee IDs by username.
It creates application roles and the service login, **not native demo-person
logins**. No manual metadata seed, delegation manifest or later activation is
required. [GUI setup internals](gui-metadata.md#automated-fresh-database-setup)
describe the verified policy.

Fresh builds automatically include the larger fictional demonstration dataset:
40 customers, 41 vehicles, 240 appointments, 138 repairs, 36 estimates with 112
estimate lines, 84 invoices and three regions including Unknown. Estimates cover
all six supported statuses; see the [estimate walkthrough](demo-seed-data.md)
for ready-to-use examples. No separate seed command is required. The existing
reference data, employee accounts and test fixtures remain in
`sql/06_sample_data.sql`. The builder inserts deterministic additional records
from `scripts/demo_seed.py` at that file's `BEGIN INITIAL HISTORY SNAPSHOTS`
boundary, before its existing snapshot initialization and before triggers and
application security are installed. Initial rows in temporal tables retain the existing
Snapshot/unknown-origin history semantics.

The additional records use the current **UTC build day** as their date anchor,
including nonzero activity that day and future appointments over the following
eight days. For a repeatable presentation date, add `--seed-date 2026-12-09`
(substitute the intended UTC date) to the step 3 setup command on a **new**
installation. It affects only the generated records; original fixture dates and
observation clocks remain unchanged. `--seed-profile fixtures` deliberately
omits the additional data for regression tests and retains 54 assertions. These
options never refresh an existing database. See [dataset details](demo-seed-data.md)
for exact counts, fictional expense assumptions and regression commands.

Do not rerun setup to refresh data. An existing database or occupied project
principal causes refusal before the build. DDL/grants may survive a later failure;
retain partial state for inspection instead of deleting accounts or adding reset
flags. Existing installations use the [maintenance path](gui-metadata.md#existing-database-installation).

## 4. Configure and start the GUI against the same ODS

Use a fresh checkout/private web environment for this new GUI. If your checkout
already contains the installed GUI's `web/.env.local`, keep that file intact and
use a separate checkout for the new GUI rather than repointing the running one.
Install the web dependencies and create the private environment file only when
it is absent:

```bash
(cd web && npm ci)
test -f web/.env.local || cp web/.env.example web/.env.local
chmod 600 web/.env.local
```

Edit `web/.env.local` privately. Replace the template's database name with the
values below; do not leave `vehicle_service_maintenance` from `.env.example`.
Use the **same service password** chosen in step 3. Replace the password
placeholder and use dotenv quoting appropriate to the secret. Remove any stale
`MYSQL_SOCKET_PATH` line; the launch commands below pass the current `DEV_SOCKET`
directly as `MYSQL_SOCKET_PATH` instead of hardcoding a generated directory:

```dotenv
MYSQL_USER=shop_service
MYSQL_PASSWORD="REPLACE_WITH_THE_SERVICE_PASSWORD_FROM_STEP_3"
MYSQL_DATABASE=vsm_dev_regional_ods
MYSQL_HOST=
MYSQL_PORT=
MYSQL_SSL_CA=
MYSQL_POOL_SIZE=5
```

`MYSQL_DATABASE=vsm_dev_regional_ods` must equal `ODS_DATABASE` from step 1.
`MYSQL_PASSWORD` is the service credential, not the developer/admin credential.
Keep exactly the socket transport; a socket cannot be combined with TCP settings.
Setup does not read, write or repoint this environment file for you.

### 4a. Install and start a dedicated local Redis

The following local example uses macOS with [Homebrew](https://brew.sh/).
In a **second Terminal**, install Redis and check that it is version 6.2 or newer:

```bash
brew install redis
redis-server --version
```

For another OS, follow the [official Redis installation instructions](https://redis.io/docs/latest/install/install-redis/)
first, then continue with the private configuration below. Keep the original
Terminal open: it holds `DEV_SOCKET`, `MYSQL_BIN` and `ODS_DATABASE` for later
commands. Do not repoint an existing Redis service used by another application.

In the second Terminal, create a private, loopback-only Redis on port **16379**.
This generates a new Redis password and session encryption key directly into
owner-only files; it prints paths, not secret values. The server runs in the
foreground so you can see startup errors:

```bash
umask 077
FIRST_LOGIN_REDIS_DIR=$(mktemp -d "${TMPDIR:-/tmp}/vsm-redis.XXXXXX")
export FIRST_LOGIN_REDIS_DIR
python3 -B - <<'PY'
import os
import secrets
from pathlib import Path

directory = Path(os.environ["FIRST_LOGIN_REDIS_DIR"])
password = secrets.token_hex(32)
(directory / "redis.conf").write_text(
    "bind 127.0.0.1\nport 16379\nprotected-mode yes\n"
    f"requirepass {password}\n"
    'save ""\nappendonly no\ndaemonize no\n'
)
(directory / "browser-session.env").write_text(
    "OIDC_APP_URL=https://localhost:3000\n"
    f"OIDC_REDIS_URL=redis://default:{password}@127.0.0.1:16379/0\n"
    f"OIDC_SESSION_SECRET={secrets.token_hex(32)}\n"
)
for name in ("redis.conf", "browser-session.env"):
    (directory / name).chmod(0o600)
print(f"Redis config: {directory / 'redis.conf'}")
print(f"Private browser settings: {directory / 'browser-session.env'}")
PY
redis-server "$FIRST_LOGIN_REDIS_DIR/redis.conf"
```

Wait for Redis to report that it is ready. In another Terminal, check it:

```bash
redis-cli -h 127.0.0.1 -p 16379 --askpass PING
```

Open the printed `redis.conf` path privately in your editor and enter its
`requirepass` value at the masked prompt; expect `PONG`. Do not put passwords in
command arguments or paste the private files into chat. See the official
[Redis CLI password guidance](https://redis.io/docs/latest/develop/tools/cli/).
Keep Redis running while using the GUI. This local instance disables persistence;
stopping it clears sessions and requires signing in again. To restart it, reuse
the same config with `redis-server`; do not regenerate keys while Next.js runs.
Use Ctrl-C in its Terminal when finished. For deployed Redis, TLS and restricted
ACLs, follow [Redis and HTTPS](web-authentication.md#redis-and-https).

### 4b. Configure Auth0 and register the local application

Sign up for an Auth0 administrator account, then create a development tenant
with a unique name and a region using the [tenant setup instructions](https://auth0.com/docs/get-started/auth0-overview/create-tenants).
If you already administer a development tenant, select it in the dashboard.
Record its assigned domain; use the **Domain** shown in the application's
settings below rather than constructing a domain from the tenant name.
The administrator manages the tenant; you will create a separate application
user for Amy. This is an external service, not a provider bundled in the project.

1. In **Applications → APIs**, create an API named `CS437 VSM` with Identifier
   `https://vsm.example/api` and signing algorithm **RS256**. The Identifier is
   a logical audience; you do not need to host that URL. Under the API settings,
   set **Maximum Access Token Lifetime (Seconds)** to **900**. Under **Access
   Token Settings → JSON Web Token (JWT) Profile**, select **RFC 9068**, then
   save. The application requires `at+jwt` access tokens; the default Auth0
   profile is insufficient. See [API settings](https://auth0.com/docs/get-started/apis/api-settings)
   and [access-token profiles](https://auth0.com/docs/get-started/apis/configure-access-token-profile).
2. In **Applications → Applications**, create `CS437 VSM Local` as a **Regular
   Web Application**, not a Single Page Application. Save its **Client ID** and
   **Client Secret** privately. Enable the **Authorization Code** grant, use
   **RS256** ID-token signing and **Client Secret (Basic)** token endpoint
   authentication. See [application settings](https://auth0.com/docs/get-started/applications/application-settings)
   and [credentials](https://auth0.com/docs/get-started/applications/credentials).
3. In that application's settings, save these exact URLs:

   | Setting | Value |
   | --- | --- |
   | Allowed Callback URLs | `https://localhost:3000/api/auth/callback` |
   | Allowed Logout URLs | `https://localhost:3000/signed-out` |
   | Local `OIDC_APP_URL` | `https://localhost:3000` (origin only) |

4. Enable a database user connection, such as `Username-Password-Authentication`,
   for this application in its **Connections** settings. Under **User Management
   → Users → Create User**, select that connection and create a development user
   with an email address you control and a new private password. This user will
   represent Amy; its email need not equal `sa_amy`. Do not reuse a MySQL password.
   See [creating Auth0 users](https://auth0.com/docs/manage-users/user-accounts/create-users).
5. Open `https://YOUR_TENANT_DOMAIN/.well-known/openid-configuration` in a browser,
   replacing the domain with the application's Auth0 tenant domain. Copy the
   exact public **`issuer`** and **`jwks_uri`** values into your private settings.
   Preserve the issuer's trailing slash. Use this same tenant throughout; neither
   the local application URL nor the API Identifier is the issuer.
6. Open the new user's details and **Raw JSON** tab. For this Auth0 database user,
   copy the complete **`user_id`**, such as `auth0|...`; this is its token **`sub`**.
   Do not remove the prefix or substitute an email, Client ID or employee name.
   See [user details](https://auth0.com/docs/manage-users/user-accounts/view-user-details)
   and [Auth0 user identifiers](https://auth0.com/docs/manage-users/user-accounts/identify-users).

The [authentication reference](web-authentication.md#auth0-setup) covers the
complete provider contract, supported token profiles and deployment settings.

### 4c. Find Amy's employee ID and configure the mapping

In the **original Terminal**, run this read-only lookup against the ODS created
in step 3. Enter the developer's MySQL password at the prompt:

```bash
"$MYSQL_BIN" --no-defaults --no-login-paths --protocol=SOCKET \
  --socket="$DEV_SOCKET" --user=vsm_developer --password \
  --database="$ODS_DATABASE" \
  --execute="SELECT UserID, Username, RoleType FROM UserAccount WHERE Username='sa_amy';"
```

Expect one `sa_amy` row with `RoleType` equal to `Service Advisor`. Record its actual `UserID`;
do not assume a fixture ID. If the row is absent or different, check the selected
database and step 3's output before continuing. No employee insert or update is
needed. Fresh GUI setup already provisions Amy's reviewed access and delegations.

Edit the nine authentication settings in **`web/.env.local`**, preserving the
MySQL settings above. Replace existing entries rather than appending duplicate
keys. This is a **placeholder example**, not working credentials:

```dotenv
WORKFLOW_AUTH_ISSUER=https://YOUR_TENANT_DOMAIN/
WORKFLOW_AUTH_AUDIENCE=https://vsm.example/api
WORKFLOW_AUTH_JWKS_URL=https://YOUR_TENANT_DOMAIN/.well-known/jwks.json
WORKFLOW_AUTH_SUBJECTS_JSON='{"auth0|EXAMPLE_ONLY":903}'
OIDC_CLIENT_ID="REPLACE_WITH_REGULAR_WEB_APP_CLIENT_ID"
OIDC_CLIENT_SECRET="REPLACE_WITH_REGULAR_WEB_APP_CLIENT_SECRET"
OIDC_APP_URL=https://localhost:3000
OIDC_REDIS_URL="redis://default:REPLACE_WITH_GENERATED_PASSWORD@127.0.0.1:16379/0"
OIDC_SESSION_SECRET="REPLACE_WITH_GENERATED_64_HEX_KEY"
```

- Use the exact discovered issuer and `jwks_uri`, even if they differ from the
  example paths, and the API Identifier from step 4b as the audience.
- Replace `auth0|EXAMPLE_ONLY` with the complete provider subject and `903` with
  the integer returned by the lookup. `903` is illustrative, not Amy's assumed ID.
  JSON keys use double quotes; employee IDs are numbers, not quoted strings.
  The single quotes around the whole JSON value are dotenv quoting. Mapping
  only this one subject is enough for the first Amy login.
- Copy the three values from the private `browser-session.env` file into the
  corresponding settings. The generated session key is exactly 64 hex characters;
  the Redis URL contains the generated Redis password, not a MySQL password.
- The client secret belongs to the Regular Web Application; it is not the
  provider user's password. Keep all secrets server-side, outside `NEXT_PUBLIC_*`.
  Keep `.env.local` owner-only and ignored by Git. Do not publish it or screenshots
  of it; do not `source` it as a shell script.

The [required-variable reference](web-authentication.md#required-authentication-variables)
explains all nine settings. Provider roles and email addresses do not grant shop
permissions: the mapped employee's current database role and delegations do.

### 4d. Start Next.js and sign in as Amy

In the **original Terminal**, from the repository root:

```bash
(cd web && MYSQL_SOCKET_PATH="$DEV_SOCKET" npm run auth:check)
```

Before starting Next.js, expect all nine checker entries to be `ok` and a
nonempty subject map. `auth:check` checks syntax only; it does not contact the
provider, Redis or MySQL, or validate the employee mapping and grants.

Once the check passes, print the socket assignment in this original Terminal:

```bash
printf 'DEV_SOCKET=%s\n' "$DEV_SOCKET"
```

Open a **third Terminal**, change to the same repository root, and copy and run
the printed `DEV_SOCKET=...` assignment there. Shell variables are not shared
between Terminals. Confirm that the selected socket exists:

```bash
test -n "$DEV_SOCKET" && test -S "$DEV_SOCKET"
```

Continue only if this check succeeds (exit status 0); otherwise recopy the
assignment from the original Terminal. Start the application in this third
Terminal and leave it running there:

```bash
(cd web && MYSQL_SOCKET_PATH="$DEV_SOCKET" npm run dev -- --experimental-https)
```

Open `https://localhost:3000/dashboard` and trust the local development certificate
if prompted. Keep the exact `localhost` hostname and HTTPS scheme. Select **Sign
In** and enter the **provider user's email and password from step 4b** on Auth0's
page. The callback returns you to the dashboard as the mapped Amy employee.
Do not enter `sa_amy` or the `shop_service` password into that form.
Restart Next.js after environment changes. For other transports and operational
settings, use the [web configuration reference](../web/README.md#configuration).
If starting through an IDE or another launcher, supply the same printed
`DEV_SOCKET` as its `MYSQL_SOCKET_PATH`; never substitute `/tmp/mysql.sock`.

### First-login verification

- [ ] Redis returned `PONG` on port 16379 and is still running.
- [ ] The selected ODS contains Amy's `Service Advisor` row, and the map uses its
  actual integer ID and the new provider user's complete subject.
- [ ] `auth:check` reports all nine settings as `ok`; Next.js started over HTTPS.
- [ ] Sign in redirects to the intended tenant and returns to the registered
  callback on `https://localhost:3000` without an authentication error.
- [ ] In the same signed-in browser, opening
  `https://localhost:3000/api/auth/session` returns `authenticated: true`.
  This endpoint confirms a session; it does not return the employee's name/role.
- [ ] The dashboard and appointments page load their protected data successfully
  (check the browser Network panel for successful API responses). A session alone
  does not prove database access. Amy's Service Advisor role does not grant the
  manager-only audit/history readers; a denial there is expected.
- [ ] **Sign Out** clears the local session; revisiting a protected page requires
  authentication. The provider may retain its own login session and offer SSO.

These checks require no business-data changes. Continue with reporting in step 5
after first login works.

### First-login troubleshooting

| Symptom | Check |
| --- | --- |
| Redis cannot bind port 16379 | An existing process may own it. Do not stop someone else's service. Select another unused port in your new private `redis.conf` and matching `OIDC_REDIS_URL`, then restart your Redis and Next.js. |
| Redis connection refused, authentication failed or unsupported command | Confirm your Redis is running, version is 6.2+, port matches and `--askpass PING` returns `PONG` with its generated password. Recopy its private URL if needed. |
| Authentication unavailable / checker has missing or invalid entries | Complete all nine settings in `web/.env.local`, use exactly 64 hex characters for the session key, and restart Next.js. A syntax pass alone does not prove connectivity. |
| Auth0 callback or logout URL mismatch | Save the exact HTTPS URLs in step 4b. Use `localhost`, port 3000 and the same origin in the browser and `OIDC_APP_URL`; do not substitute HTTP or `127.0.0.1`. |
| Next.js starts on port 3001 instead | Port 3000 is occupied. Stop this newly started Next.js instance, make port 3000 available without interrupting another person's service, and restart. A different port requires updating the canonical origin and both provider URLs together. |
| Provider rejects the user or no connection is available | Enable the user's database connection for this Regular Web Application. Use the provider user's credentials, not SQL demo credentials. |
| Callback fails after provider login | Recheck the API Identifier/audience, RFC 9068 access-token profile, 900-second lifetime, RS256 ID tokens and Client Secret (Basic). Issuer and JWKS must match discovery from the same tenant; the audience is not the Client ID. |
| Login succeeds but employee access is denied | Verify the full subject prefix and numeric `UserID` against this ODS. An empty map authorizes nobody. Check setup's role/delegation results; provider email or groups do not provision employee permissions. |
| Session exists but dashboard data fails | Check `shop_service`'s step-3 password, the selected ODS and the original `DEV_SOCKET`. Redis/provider passwords do not authenticate MySQL. A valid browser session does not establish database authorization. |
| Redirect loop or missing session cookie | Trust the development HTTPS certificate, use the canonical origin, keep Redis running and restart Next.js after configuration changes. Secure cookies require HTTPS. |

For diagnostics that withhold secret values and the full session/security
contract, use the [authentication troubleshooting reference](web-authentication.md#check-configuration-and-troubleshoot-login).

## 5. Install the separate reporting database

Return to the **original Terminal** for steps 5–7. It retains `MYSQL_BIN`,
`DEV_SOCKET`, `ODS_DATABASE`, `REPORTING_DATABASE` and `WAREHOUSE_FILE` from
step 1. Keep Redis and Next.js running in their separate Terminals.

Step 2 already authorized both admin and developer for this scope. No extra
grant, bootstrap, ODS rebuild or service reprovisioning belongs here:

```bash
python3 -B scripts/setup_reporting.py --mysql "$MYSQL_BIN" --socket "$DEV_SOCKET" \
  --database "$REPORTING_DATABASE"
```

Enter the existing developer password. Expect `REPORTING SETUP SUCCESS:
vsm_dev_reporting_regional.AppointmentCounts (0 rows)` plus confirmation that financial
tables were installed. Fresh setup creates `AppointmentCounts`,
`QuarterlyFinancials` and `FinancialPublication`. The installer preflights
developer rights and creates the InnoDB report table from
[sql/reporting/setup.sql](../sql/reporting/setup.sql). It refuses an occupied
database, makes no grants and never modifies the ODS. For an existing installation
missing this scope, use [explicit scope authorization](build-accounts.md#existing-account-scope-authorization)
instead of repeating fresh account creation.

For an existing appointment reporting database, separately review/authorize the
additive financial DDL, then run this explicit extension instead of fresh setup:

```bash
python3 -B scripts/setup_reporting.py --mysql "$MYSQL_BIN" --socket "$DEV_SOCKET" \
  --database "$REPORTING_DATABASE" --add-financials
```

This creates only the two absent financial tables, changes no appointment rows
or grants, and refuses existing/partial financial setup. No installed database
is modified automatically by the sweep. Use the normal account authorization
process if the selected setup owner lacks the reporting scope; dedicated
publishers/readers require a separately approved grant plan.

## 6. Refresh the warehouse and report

### Appointment counts and MySQL publication

Run this command initially and after each new demo booking:

```bash
.venv-warehouse/bin/python -B scripts/refresh_warehouse.py \
  --mysql "$MYSQL_BIN" --socket "$DEV_SOCKET" \
  --ods-database "$ODS_DATABASE" --reporting-database "$REPORTING_DATABASE" \
  --warehouse "$WAREHOUSE_FILE"
```

The command separately prompts for the ODS and reporting passwords; both default
users are `vsm_developer`. It does not use `shop_service` or assume `MYSQL_PWD`.
For automation only, supply `VSM_WAREHOUSE_ODS_PASSWORD` and
`VSM_WAREHOUSE_REPORTING_PASSWORD` through a secret manager. All ODS data access
uses a read-only transaction. DuckDB holds one row per appointment, calculates
the date/status counts, and publishes a transactional MySQL reporting snapshot.

Keep the same warehouse file across refreshes; it records its source server UUID
and ODS name. Use a new file after rebuilding/changing the source. Add `--full`
to the same command for a complete reconciliation of updates/deletes. Default
incremental mode demonstrates sequential inserts only; see the
[watermark and recovery limits](warehouse-reporting.md#demo-limits).

### Intraday sweeps and financial publication

After reporting table installation, use this same command for both the initial
load/publication and every later sweep. A fresh file, or an appointment-only file,
initializes the current dimensional model directly; no separate initial loader
or migration flag is needed. Keep the same selected ODS, socket and file:

```bash
.venv-warehouse/bin/python -B scripts/sweep_warehouse.py \
  --mysql "$MYSQL_BIN" --socket "$DEV_SOCKET" \
  --ods-database "$ODS_DATABASE" --reporting-database "$REPORTING_DATABASE" \
  --warehouse "$WAREHOUSE_FILE"
```

Each run privately requests ODS/reporting credentials (default existing developer
for both). For unattended execution, use `--ods-password-file` and
`--reporting-password-file` with owner-only 0600/0400 files, or the existing
`VSM_WAREHOUSE_ODS_PASSWORD` / `VSM_WAREHOUSE_REPORTING_PASSWORD` secret variables.
Never put passwords in arguments. Add `--full` to the sweep command for a full
rebuild/rebaseline and publication using the same current model.

Before changing an installed warehouse, obtain approval for the exact change,
stop its writers and retain a closed-file backup. The internal model version is
3; older/incompatible or modified schemas are refused without changing their
data. There is no runtime compatibility, automatic migration, or reset mode.
Any incompatible file needs a separately reviewed data-preserving transition.
Existing appointment tables and unrelated schemas are preserved. See the
[implemented model and source gaps](warehouse-model.md) and
[warehouse ER diagram](warehouse-erd.md). Region assignments use appointment service geography and internal labor expense
uses approved repair snapshots. Original fixtures retain Unknown/NULL; additional
demonstration records have explicitly fictional Northeast/West assignments and
approved opening labor expenses. Managers record later corrections through
metadata forms. `ActivityContribution` is a
mixed-event-date contribution excluding overhead and other uncaptured expenses.
See [regional financial rules and examples](regional-financial-reporting.md).

The ODS is fully scanned in a consistent read-only snapshot; only changed target
rows are applied. The local checkpoint advances atomically with warehouse
changes. A zero-delta sweep still republishes financial aggregates, recovering
a previous publication failure without duplicating facts. Automatic periodic
execution is optional; see the [15-minute scheduling example](warehouse-sweeps.md#repeatable-scheduling).
The [change-source and recovery contract](warehouse-sweeps.md) explains
why source history IDs/timestamps are not used as commit-order watermarks and why
the model uses transactional relationship validation for related-row deltas.

### Offline full load (optional)

For extraction without MySQL publication, the existing offline command uses the
same current model. It is optional and is not a prerequisite for sweeps:

```bash
.venv-warehouse/bin/python -B scripts/load_warehouse.py \
  --mysql "$MYSQL_BIN" --socket "$DEV_SOCKET" \
  --ods-database "$ODS_DATABASE" --warehouse "$WAREHOUSE_FILE"
```

It privately requests the existing ODS developer password or reads
`VSM_WAREHOUSE_ODS_PASSWORD`; `--ods-user` selects an authorized reader. A full
load creates a new analytical generation. The next normal sweep detects it,
rebaselines safely and publishes. This command does not refresh the independent
appointment table or write any MySQL reporting rows.

## 7. Query the reporting database

Run these commands from the repository root in the same Terminal used for setup.
Define this connection helper once; it reuses the selected MySQL executable and
socket and privately prompts for the existing `vsm_developer` password on each call:

```bash
demo_mysql() {
  "$MYSQL_BIN" --no-defaults --no-login-paths --protocol=SOCKET \
    --socket="$DEV_SOCKET" --user=vsm_developer --password "$@"
}
```

Keep this Terminal open: the helper and connection variables belong to that shell
session. Both reporting commands below select `$REPORTING_DATABASE` explicitly,
format the results as tables and read each report in a consistent, read-only
transaction. They are the same commands used in the existing-installation walkthrough.

### Appointment reporting queries

Show the date/status counts from the standalone
[appointment pull](../sql/reporting/power_bi_pull.sql), plus their total:

```bash
demo_mysql --database="$REPORTING_DATABASE" --table --execute="
  START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY;
  SELECT AppointmentDate, Status, AppointmentCount, RefreshedAtUTC
    FROM AppointmentCounts ORDER BY AppointmentDate, Status;
  SELECT COALESCE(SUM(AppointmentCount),0) AS TotalAppointments FROM AppointmentCounts;
  COMMIT;"
```

The reporting database is the BI source; neither query reads the ODS or DuckDB.
This prototype uses a SQL pull rather than a configured Power BI connector.

### Dimensional warehouse queries

The dimensional queries can still run directly in DuckDB. The authoritative SQL is
[sql/warehouse/queries.sql](../sql/warehouse/queries.sql). From the repository root:

```bash
.venv-warehouse/bin/python -B - "$WAREHOUSE_FILE" <<'PY'
from pathlib import Path
import sys
import duckdb

with duckdb.connect(sys.argv[1], read_only=True) as warehouse:
    for statement in warehouse.extract_statements(Path('sql/warehouse/queries.sql').read_text()):
        result = warehouse.execute(statement)
        print([column[0] for column in result.description])
        print(result.fetchall())
PY
```

Invoice quarters use `InvoiceDate`; parts quarters use repair completion date.
The contextual quarterly view joins independently aggregated facts, so it does
not multiply invoice value by repairs or parts rows.

### Financial reporting queries

After a successful sweep, show the same financial columns as the standalone
[financial pull](../sql/reporting/financial_power_bi_pull.sql), followed by its
publication metadata in the same read-only snapshot:

```bash
demo_mysql --database="$REPORTING_DATABASE" --table --execute="
  START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY;
  SELECT CalendarYear, CalendarQuarter, RegionCode, RegionName, InvoiceCount,
         FinalizedInvoiceValue, PartsUsageCount, CapturedPartsCost, CapturedPartsSalesValue,
         CapturedPartsSalesValue-CapturedPartsCost AS CapturedPartsSpread,
         ActualLaborCost, CompletedRepairCount, MissingLaborCostCount,
         ActivityContribution, WarehouseRevision, PublishedUTC
    FROM QuarterlyFinancials ORDER BY QuarterKey, RegionKey;
  SELECT SourceDatabase, WarehouseInstanceID, Revision, SourceSnapshotStartedUTC,
         SourceSnapshotFinishedUTC, PublishedUTC FROM FinancialPublication;
  COMMIT;"
```

The first SELECT reads quarterly finalized invoice value and captured parts
cost/sales, recorded labor expense, missing-cost coverage and activity contribution
by appointment service region. Unknown/NULL remains visible where evidence is
missing. The second reads
publication revision/source-observation timestamps, including for an empty
snapshot. Both queries use only the separate reporting database. The SELECT's
parts spread is not total profit. The original appointment pull is unchanged.

## 8. Shut down the private server

Disable any optional scheduled sweeps before stopping this private server.
After the demo, stop the new GUI with Ctrl-C in its Terminal. From the original
server Terminal, send SIGTERM only to the process launched in step 1 and wait for
its graceful shutdown. The PID-file check ties the signal to this private data
directory; this does not stop a system MySQL service or need a SHUTDOWN grant.

```bash
if [ -f "$DEV_MYSQL_DIR/mysql.pid" ] &&
   [ "$(cat "$DEV_MYSQL_DIR/mysql.pid")" = "$DEV_MYSQL_PID" ]; then
  kill -TERM "$DEV_MYSQL_PID"
  wait "$DEV_MYSQL_PID"
  printf 'Private MySQL stopped; data and logs retained in %s\n' "$DEV_MYSQL_DIR"
else
  printf 'Private PID file is absent or mismatched; inspect %s before signaling anything.\n' \
    "$DEV_MYSQL_DIR" >&2
  false
fi
```

Shutdown retains this instance's data, logs and warehouse for inspection; do not
reinitialize that directory. A new rehearsal starts at step 1 with a new
`mktemp` directory and warehouse, while the installed instance stays intact.

## Demonstrating Reporting with an Existing Installation

Run from the repository root in one Terminal. Use the existing Python 3.11+
warehouse environment (`.venv-warehouse/bin/python`, with the DuckDB version in
[`requirements-warehouse.txt`](../requirements-warehouse.txt)); substitute its
actual path if different. Do not repeat fresh setup or shut down the installed server.

**Before class:** complete the [detailed read-only preflight](existing-installation-reporting-reference.md#2-locate-and-verify-the-existing-warehouse--read-only)
and [publication checks](existing-installation-reporting-reference.md#6-verify-existing-financial-publication-metadata--read-only).
Steps 1–4 below are read-only; steps 5–6 contain explicitly labeled optional writes.

### 1. Configure the existing MySQL connection — read-only

**Find the MySQL client executable.** `command -v` prints the path when `mysql`
is on your Terminal's PATH. The loop also checks common macOS installer and
Homebrew locations, including a client-only Homebrew installation:

```bash
command -v mysql
for mysql_candidate in /usr/local/mysql/bin/mysql /opt/homebrew/bin/mysql \
                       /opt/homebrew/opt/mysql-client/bin/mysql /usr/local/bin/mysql \
                       /usr/local/opt/mysql-client/bin/mysql; do
  if [ -x "$mysql_candidate" ]; then
    printf '%s\n' "$mysql_candidate"
  fi
done

printf 'MySQL client absolute executable path: '
IFS= read -r MYSQL_BIN
test -x "$MYSQL_BIN" && "$MYSQL_BIN" --no-defaults --no-login-paths --version
```

Paste the absolute path to the intended installation's `mysql` client, without
quotes or escapes; `mysqld` is the server executable and does not belong in
`MYSQL_BIN`. Confirm the version output identifies MySQL. If nothing is found,
check where the existing client was installed; do not install or start another
server for this demonstration.

**Find the server's socket.** Look for `--socket=...` and `--datadir=...` in the
running server command. An omitted `--socket` means the path may come from
configuration or a default; it does not mean the server has no socket. `lsof`
can help, but may show no results when the server runs as another OS user
(for example, `--user=mysql`). In that case, use the filesystem search below:

```bash
ps -ax -o pid=,command= | rg '[m]ysqld'
lsof -nP -a -U -c mysqld

# If no socket path appears above, search common locations and this checkout.
for socket_root in /private/tmp /private/var/mysql /usr/local/mysql \
                   /opt/homebrew/var/mysql /usr/local/var/mysql "$PWD"; do
  if [ -d "$socket_root" ]; then
    find -H "$socket_root" -type s -name '*.sock' -print
  fi
done | sort -u

# Paste a candidate path printed above, without quotes or escapes.
printf 'Existing MySQL socket absolute path: '
IFS= read -r DEV_SOCKET
test -S "$DEV_SOCKET"
```

On macOS, `/private/tmp` is the physical location behind `/tmp`; a result such as
`/private/tmp/mysql.sock` is only a candidate until the connection check below
succeeds. The search follows a starting-directory symlink such as
`/usr/local/mysql`, but does not bypass permissions. Keep permission errors
visible; they identify directories that could not be searched. A custom socket
outside these locations, or with a different filename suffix, must be located
through the server's saved configuration.

Match the socket to the intended server's PID/data directory and saved launch
configuration. If several sockets appear, choose its MySQL connection socket;
do not choose the first entry or the MySQL X Protocol socket (often
`mysqlx.sock`). If discovery is
inconclusive or access is denied, consult the installation owner/configuration
without changing permissions. Do not assume `/tmp/mysql.sock`.

**Verify a real connection.** A successful `test -S` only proves a socket file
exists. This SELECT proves the selected socket accepts the existing credentials
and identifies the server and ODS it actually reaches:

```bash
ODS_DATABASE=vsm_dev_regional_ods
REPORTING_DATABASE=vsm_dev_reporting_regional

# Reuse this connection for the SELECT commands below; password is prompted.
demo_mysql() {
  "$MYSQL_BIN" --no-defaults --no-login-paths --protocol=SOCKET \
    --socket="$DEV_SOCKET" --user=vsm_developer --password "$@"
}
demo_mysql --database="$ODS_DATABASE" --table --execute="
  SELECT @@server_uuid AS ServerUUID, @@socket AS ServerSocket,
         @@datadir AS DataDirectory, DATABASE() AS OperationalDatabase;"
```

Use the actual existing database names: separate lowercase identifiers, with
reporting named `vsm_dev_reporting_*`. Use the existing developer password (or an
already-authorized reader), not the GUI service password. Confirm the returned
UUID, socket, data directory and ODS match the intended installation; macOS
`/tmp` and `/private/tmp` can name the same location. Stop on any failed command,
authentication error or unexpected identity; do not start a server, reset a
password or change grants to make this check pass.

### 2. Locate and select the existing DuckDB file — read-only

```bash
for search_root in "$PWD" "$HOME/Developer" "$HOME/Projects" "$HOME/projects" \
                   "$HOME/src" "$HOME/Documents" "$HOME/Desktop" /private/tmp; do
  if [ -d "$search_root" ]; then
    find "$search_root" -type f -name 'appointments.duckdb' -print
  fi
done | sort -u

# Paste one absolute path from the results, without quotes or backslash escapes.
printf 'Existing warehouse absolute path: '
IFS= read -r WAREHOUSE_FILE
test -f "$WAREHOUSE_FILE" && test -r "$WAREHOUSE_FILE"
printf 'MYSQL_BIN=%s\nDEV_SOCKET=%s\nODS_DATABASE=%s\nREPORTING_DATABASE=%s\nWAREHOUSE_FILE=%s\n' \
  "$MYSQL_BIN" "$DEV_SOCKET" "$ODS_DATABASE" "$REPORTING_DATABASE" "$WAREHOUSE_FILE"
```

Choose the path recorded by the intended installation's `--warehouse` setting,
not the first/newest file. If no file is found, access is denied, or several
candidates remain ambiguous, stop and use the [discovery/recovery guidance](existing-installation-reporting-reference.md#2-locate-and-verify-the-existing-warehouse--read-only).
Do not create a file, change permissions or run ETL to resolve discovery.

### 3. Confirm the warehouse belongs to this MySQL ODS — read-only

This compares the recorded server UUID **and** database name with the live ODS.
Stop if either command fails. `read_only=True` prevents creating a missing DuckDB file.

```bash
ODS_IDENTITY=$(demo_mysql --database="$ODS_DATABASE" --batch --raw --skip-column-names \
  --execute="SELECT JSON_OBJECT('server_uuid', @@server_uuid, 'database', DATABASE());")

.venv-warehouse/bin/python -B - "$WAREHOUSE_FILE" "$ODS_IDENTITY" <<'PY'
import json
from pathlib import Path
import sys
import duckdb

path = Path(sys.argv[1])
expected = json.loads(sys.argv[2])
if not (path.is_absolute() and path.is_file()):
    raise SystemExit('STOP: select an existing absolute warehouse path')
with duckdb.connect(str(path), read_only=True) as warehouse:
    rows = warehouse.execute('SELECT Singleton, Identity FROM main.WarehouseSource').fetchall()
    if len(rows) != 1 or rows[0][0] != 1 or json.loads(rows[0][1]) != expected:
        raise SystemExit('STOP: warehouse source does not match this MySQL ODS')
    warehouse.execute('SELECT AppointmentID, AppointmentDateTime, Status '
                      'FROM main.ServiceAppointment LIMIT 0')
    print('Verified warehouse:', path)
    print('Verified source:', expected)
PY
```

A match identifies the source, not which copy is current. Use the configured path
and the [financial instance/generation checks](existing-installation-reporting-reference.md#6-verify-existing-financial-publication-metadata--read-only)
if copies share that source. On a mismatch or lock error, leave the file unchanged
and follow the reference; do not edit metadata or remove lock/WAL files.

### 4. Show appointment and quarterly financial reports — read-only

These are the same reporting commands used in fresh-installation step 7. They
show the [appointment pull](../sql/reporting/power_bi_pull.sql) plus its total and
all columns from the [financial pull](../sql/reporting/financial_power_bi_pull.sql),
using your selected reporting database. Each command reads a consistent,
read-only snapshot and formats its results as tables:

```bash
demo_mysql --database="$REPORTING_DATABASE" --table --execute="
  START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY;
  SELECT AppointmentDate, Status, AppointmentCount, RefreshedAtUTC
    FROM AppointmentCounts ORDER BY AppointmentDate, Status;
  SELECT COALESCE(SUM(AppointmentCount),0) AS TotalAppointments FROM AppointmentCounts;
  COMMIT;"

demo_mysql --database="$REPORTING_DATABASE" --table --execute="
  START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY;
  SELECT CalendarYear, CalendarQuarter, RegionCode, RegionName, InvoiceCount,
         FinalizedInvoiceValue, PartsUsageCount, CapturedPartsCost, CapturedPartsSalesValue,
         CapturedPartsSalesValue-CapturedPartsCost AS CapturedPartsSpread,
         ActualLaborCost, CompletedRepairCount, MissingLaborCostCount,
         ActivityContribution, WarehouseRevision, PublishedUTC
    FROM QuarterlyFinancials ORDER BY QuarterKey, RegionKey;
  SELECT SourceDatabase, WarehouseInstanceID, Revision, SourceSnapshotStartedUTC,
         SourceSnapshotFinishedUTC, PublishedUTC FROM FinancialPublication;
  COMMIT;"
```

Missing tables/access or no publication row requires inspection, not setup or
grants. For an appointment-only installation, show the appointment query and
report financial reporting as uninitialized. Unknown region and NULL labor cost
are intentional; captured parts spread is not total profit. See the reference for
[DuckDB comparisons](existing-installation-reporting-reference.md#5-display-existing-quarterly-financial-reports--read-only).

### 5. Optional ETL refresh — WRITES warehouse and reporting database

Skip this step for a read-only presentation. Before approved writes to these
exact targets, stop other writers, retain a closed-file warehouse backup and the
reporting database's normal backup, and complete the reference's
[write prerequisites](existing-installation-reporting-reference.md#7-optional-appointment-refresh-and-financial-sweep--writes).
This feature worktree supports only fresh version 3 warehouses and matching new
ODS/reporting definitions. Do not run its financial sweep against an older
installed version 2 model. That model requires its original compatible release
for ordinary operation; any future transition is outside this fresh-build task.
Recheck step 3 before refreshing an installation that already uses version 3.

```bash
# WRITES existing DuckDB appointment rows and MySQL AppointmentCounts; reads ODS only.
.venv-warehouse/bin/python -B scripts/refresh_warehouse.py \
  --mysql "$MYSQL_BIN" --socket "$DEV_SOCKET" \
  --ods-database "$ODS_DATABASE" --reporting-database "$REPORTING_DATABASE" \
  --warehouse "$WAREHOUSE_FILE"

# WRITES existing DuckDB analytics/etl and MySQL financial snapshots; reads ODS only.
.venv-warehouse/bin/python -B scripts/sweep_warehouse.py \
  --mysql "$MYSQL_BIN" --socket "$DEV_SOCKET" \
  --ods-database "$ODS_DATABASE" --reporting-database "$REPORTING_DATABASE" \
  --warehouse "$WAREHOUSE_FILE"
```

Stop if either command fails. Each prompts for existing ODS/reporting credentials
unless approved secret inputs are configured. Neither has a dry-run flag. Do not
add `--full`, run a loader, migrate, rebuild or change grants here. Appointment
refresh handles sequential new IDs, not prior edits/deletes; see
[appointment limits](warehouse-reporting.md#demo-limits) and
[financial recovery](warehouse-sweeps.md#reporting-snapshot-and-recovery).

### 6. Optional update and no-duplication demonstration — WRITES when repeating step 5

1. After the first successful step 5, rerun step 4 and record total **T** and the
   date/status groups. Keep other source activity and refresh writers paused.
2. **Optional ODS WRITE, requiring approval:** book exactly one appointment through
   the existing GUI as an authorized advisor/manager, using an available future
   UTC slot. This must be a new sequential ID above the warehouse watermark.
3. Repeat step 5 (**WRITES**), then step 4 (read-only). Expect `extracted_rows=1`,
   total **T+1**, and the selected `(date, Scheduled)` group increased by one.
   A booking alone need not change financial measures.
4. Without another source change, repeat step 5 (**WRITES**) and step 4 again.
   Expect `extracted_rows=0`, the same **T+1** total and groups, and financial
   `source_changed=0`, `source_deleted=0`, `warehouse_delta={}` with unchanged
   revision and measures. Refresh/publication timestamps may advance.

If source writes are not approved, omit the booking and demonstrate unchanged
results across two approved ETL runs. For exact saved-row comparisons, warehouse
key/count checks, recovery and disposable change demonstrations, use the
[detailed reference](existing-installation-reporting-reference.md#8-demonstrate-a-second-refresh-without-duplicate-report-data--optional-writes)
and [isolated integration tests](existing-installation-reporting-reference.md#9-demonstrate-changed-reporting-data-in-an-isolated-environment).

## Demo checklist and verification

1. Finish steps 1–7 and record the initial report total and chosen date/status
   group. Default fresh builds contain 240 appointments; the explicit
   fixture-only test profile contains 16.
2. Book exactly one appointment through the existing GUI New appointment form
   as an authorized advisor/manager, using an available future UTC slot.
3. Repeat step 6, then step 7: `extracted_rows=1`; the total and the selected
   `(date, Scheduled)` count increase by one.
4. Repeat steps 6–7 again: `extracted_rows=0`; grouped counts stay the same.
   Refresh timestamps change because each run republishes the snapshot.

Verification results and reproducible regression commands are recorded in
[warehouse verification](warehouse-reporting.md#verification). The disposable
walkthrough executes the documented initialization, startup, real-connection
readiness and guarded shutdown blocks, confirms the effective server settings,
and checks both account scopes, GUI service configuration, reporting installation,
booking, all three refreshes and collision refusal. Live OIDC/Redis
configuration and a real browser/provider login remain external requirements.

## Alternative: native SQL demonstration only

This is a separate installation path on another fresh server, not a prerequisite
for step 3. After steps 1–2, **replace** GUI setup with:

```bash
python3 -B scripts/build.py --mysql "$MYSQL_BIN" --socket "$DEV_SOCKET" \
  --database "$ODS_DATABASE" -u vsm_developer -p --admin-password --with-demo-accounts
python3 -B scripts/demo.py --mysql "$MYSQL_BIN" --socket "$DEV_SOCKET" \
  --database "$ODS_DATABASE"
```

This creates the native fictional Amy/Ben/Mike logins used by the SQL demo, plus
the application roles. Those principals collide with a subsequent fresh GUI
setup on the same server. Schema-only and existing-security maintenance options
are described in [account/security policy](build-accounts.md#required-application-security-provisioning);
they are not extra steps in the complete GUI installation.
