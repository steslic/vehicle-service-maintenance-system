# Application service — review stage 2

Next.js App Router, TypeScript, Tailwind CSS, and `mysql2/promise`. Includes the
connection/health foundation and appointments/dashboard read foundations.
**Both business routes remain disabled** until trusted server-side identity and
authorized database reads are available. No workflow controls, audit history,
mutations, or dashboard GUI are exposed yet.

## Local setup

Use Node.js 24 LTS and npm (also supported: Node 22.12+ in the 22.x line or 26+).
From this directory:

```bash
npm ci
cp .env.example .env.local
# Edit .env.local with your confirmed database settings and existing service secret.
npm run dev
```

Open `http://localhost:3000`. Environment files containing credentials are ignored
by Git. Do not put secrets in command arguments, browser requests, or variables
prefixed with `NEXT_PUBLIC_`. Restart the server after changing configuration.

| Variable | Meaning |
| --- | --- |
| `MYSQL_USER` | Required: `shop_service`, the intended native service login. Other logins, including setup/admin/demo users, are rejected. |
| `MYSQL_PASSWORD` | Required: the existing service account's nonempty password. No fallback. |
| `MYSQL_DATABASE` | Required: explicitly select the installed schema; the repository default is `vehicle_service_maintenance`. Disposable builds can have a `vsm_dev_*` name. |
| `MYSQL_SOCKET_PATH` | Absolute path to the explicitly confirmed Unix socket. Configure this or `MYSQL_HOST`, never both. |
| `MYSQL_HOST` | TCP hostname, only when not using a socket. There is no implicit host. |
| `MYSQL_PORT` | TCP port, default `3306`; leave empty for a socket. |
| `MYSQL_SSL_CA` | PEM CA certificate for verified TLS; required for non-loopback TCP, optional for loopback, empty for a socket. Use a quoted multiline value in the env file. |
| `MYSQL_POOL_SIZE` | Optional maximum per process: `1`–`20`, default `5`. Account for all worker processes/replicas when sizing MySQL capacity. |

The repository's [installation instructions](../README.md#fresh-installation)
select a Unix socket explicitly. They do not establish a universal socket path or
confirm a locally installed database. `localhost` in the TCP setting means TCP;
mysql2 uses a socket only when `MYSQL_SOCKET_PATH` is set.

## Service account and current setup blocker

The repository does **not** automatically provision `shop_service`. Its native
login, restricted role, principal registration, and delegation appear only in the
[service setup example](../docs/reference-and-identity.md#service-setup-example).
The optional demo accounts are people, not service accounts. No local environment
file was present when this stage was implemented. Live service-account connectivity
and grants therefore remain unverified; a socket's existence does not prove either.

Before live validation:

1. Confirm the intended existing MySQL instance, its socket (or TCP address), and
   exact schema name. Fill in those values in `.env.local`.
2. Obtain the existing `shop_service` secret through your local secret-management
   process and put it only in `.env.local` or server runtime environment variables.
3. Connect **as the service**, using a password prompt, to inspect its own identity
   and native/default-role grants. Substitute the confirmed socket and schema:

   ```bash
   /usr/local/mysql/bin/mysql --no-defaults --protocol=SOCKET \
     --socket=/absolute/confirmed/mysql.sock --user=shop_service -p \
     --database=vehicle_service_maintenance
   ```

   ```sql
   SELECT USER(), CURRENT_USER(), CURRENT_ROLE(), DATABASE();
   SHOW GRANTS;
   SELECT 1 AS ok;
   ```

4. If the login, default role, or service registration is missing, have the database
   owner review and perform the linked **explicit service setup** for the selected
   database and exact session host. The documented example creates `shop_service`,
   `shop_service_calls`, assigns/defaults that role, grants only its three named
   public procedure EXECUTEs, registers a `DatabasePrincipal` of type `Service`
   with NULL `UserID`, and adds separately reviewed per-person/per-operation
   `PrincipalDelegation` rows. Replace its sample database/password and review
   actor mappings; do not copy fixture actor IDs into a real deployment. Do not
   rerun CREATE statements against existing principals or silently broaden grants.
5. Verify effective role grants with the database owner. No global/admin privileges,
   grant options, business-table DML, internal routine EXECUTE, or policy/context/
   audit/history writes are appropriate. The health probe needs no table SELECT
   and invokes no stored procedure; the login must be permitted to select the
   configured schema. The example's schema-scoped routine grants provide access.
6. Run `npm run test:db`, then request `/api/health` from the running app.

No account, grant, delegation, or database SQL was changed by this application.
The application never uses root, admin, developer, or a demo-person login as a
fallback. Do not add business/audit SELECT grants just to make later endpoints work;
their authorization design needs review first.

## Endpoints

### `GET /api/health`

```bash
curl -i http://localhost:3000/api/health
```

`GET /api/health` is an intentionally unauthenticated, minimal readiness check.
Each request runs `SELECT 1 AS ok` against the configured database through the
service pool. It returns `200` with `{"status":"ok"}` only after a successful
probe. Configuration, login, connection, timeout, and pool-capacity failures return
`503` with:

```json
{"error":{"code":"DATABASE_UNAVAILABLE","message":"Service temporarily unavailable."}}
```

Both responses include `Cache-Control: no-store`. No SQL errors, grants, accounts,
hostnames, schema names, or credentials are returned or logged. Health success
proves connectivity to the configured schema, not application schema compatibility,
actor registration, business authorization, or least-privilege grant correctness.

### `GET /api/appointments?page=1&pageSize=25`

```bash
curl -i 'http://localhost:3000/api/appointments?page=2&pageSize=25'
```

Current production behavior is **503**, before any database access, with:

```json
{"error":{"code":"AUTHENTICATION_UNAVAILABLE","message":"Service temporarily unavailable."}}
```

The server-side read implementation is ready for an authorized shop-wide scope;
its success path is exercised only through test-local mocks of the access gate.
It does not currently expose records to HTTP callers. Its contract is:

| Field | Meaning |
| --- | --- |
| `records` | Requested page only: `appointmentId`, `vehicleId`, `technicianId`, `appointmentDateTime`, `status`, `estimatedDuration`. No customer contact/provenance details. |
| `total` | Exact row count from MySQL `COUNT(*)`, converted without integer precision loss. |
| `page` | Positive integer, default `1`. |
| `pageSize` | Positive integer from `1` to `100`, default `25`. |

Pagination rejects zero, negative, fractional, empty, nonnumeric, repeated, unsafe
integer, and overflowing offset values with structured `400 INVALID_PAGINATION`
**after access is authorized**. An unavailable identity integration always takes
precedence, including for invalid pagination. Pages beyond the total return an
empty array with the actual total. MySQL applies prepared `LIMIT ? OFFSET ?`;
ordering is `AppointmentDateTime ASC, AppointmentID ASC`, including a unique tie
breaker. No complete table is loaded into application memory. Count and page
queries share one read-only repeatable-read transaction. Separate HTTP requests
can observe later data changes and shifted offsets; this is not a cursor API.

`appointmentDateTime` preserves the stored MySQL DATETIME string, without inventing
an offset or converting scheduled wall-clock values.

### `GET /api/dashboard`

```bash
curl -i http://localhost:3000/api/dashboard
```

Current production behavior is the same **503 AUTHENTICATION_UNAVAILABLE**, with
no database access. After reviewed authentication and shop-wide read authorization,
the implemented success contract is:

| Field | Database definition |
| --- | --- |
| `date`, `timeZone` | One captured MySQL `UTC_DATE()` formatted `YYYY-MM-DD`; report calendar is `UTC`. |
| `daily.appointmentsScheduled` | Appointments whose `AppointmentDateTime` falls in the report day, including every status. This is the scheduled day, not the booking/creation day. |
| `daily.appointmentsByStatus` | Counts for that day grouped by the stored appointment `Status`, ordered by status. |
| `daily.repairsDated` | Repairs whose `RepairDateTime` falls in the report day. The schema has no repair creation timestamp, so this metric does not claim creation time. |
| `daily.repairsCompleted` | Repairs with `CompletionDateTime` in the report day. |
| `repairsByStatus` | All-time repair counts grouped by stored `Status`, ordered by status. |
| `lowInventoryParts` | Parts with `QuantityOnHand < MinimumInventoryLevel`, matching existing report RQ-04, including inactive parts. |

All day ranges are half-open (`>= date`, `< date + 1 day`) and bind the captured
date as parameters. No `DATE(column)` filter obscures the appointment date index.
The same captured date is used even if midnight passes between queries. The
report compares stored DATETIME values against UTC calendar bounds; it does not
reinterpret existing local scheduling data. Confirm the deployment's scheduling
time convention before enabling the report. Statuses come from database grouping,
with no workflow-state or role-permission lists embedded in the API. Empty data
produces zero counts and empty status arrays. All metrics share one snapshot;
no individual repairs, parts, customer details, or financial amounts are returned.

Both business routes disable caching and use the Node runtime. Failed reads roll
back; a connection whose setup or rollback fails is destroyed rather than returned
to the pool. Native table/column/procedure access denials return sanitized
`403 FORBIDDEN`; connection/login/query failures return sanitized
`503 DATABASE_UNAVAILABLE`. Driver errors are neither serialized nor logged.

## Connection and security boundaries

`src/lib/server/db-config.ts` and `db.ts` import `server-only`, which makes an
accidental Client Component import fail in Next.js. Credentials are read only at
runtime on the server; the Next config does not inject env values into bundles.
No database connection is needed for TypeScript checks or builds.

The lazy process-wide pool survives development hot reloads. Connections have a
five-second connect timeout; the health query has a five-second query timeout.
Overload fails immediately instead of creating an unbounded queue. mysql2 returns
connections after pool queries. Multiple SQL statements are disabled. The probe
is fixed SQL and accepts no browser input. Future input-dependent SQL must use
bound values. Remote TCP requires certificate verification; socket connections
use the selected local instance. This is a Node server application, not an Edge
or static-export application.

There is **no web authentication integration in the existing repository**. A
service credential is not an authenticated human. Before business endpoints can
return protected data, a trusted server-side session/identity provider must verify
the user and map that subject to a reviewed database person. Browser actor IDs,
role headers, and privilege claims cannot establish identity. Native grants,
`DatabasePrincipal`, `PrincipalDelegation`, `UserRolePolicy`,
`RoleProcedurePermission`, and the existing actor/context procedures remain the
authorization boundaries. Do not call internal resolvers with elevated credentials,
set actor session variables to impersonate users, or give all users a manager role.
The `USER()`-filtered technician views cannot scope a shared service connection
to a human technician.

The stage 2 `read-access.ts` gate deliberately denies every request; there is no
environment switch, browser-header shortcut, sample session, or default person.
Before replacing this gate, integrate a real verified server session, map its
subject to a database person, and determine authorized read scope from trusted
database policy. The current queries are **shop-wide** and must never be enabled
for every authenticated person. Technician-scoped access needs a separate reviewed
read design; the existing `USER()` views identify native person logins, not people
behind the shared service pool. `PrincipalDelegation` only bounds named procedure
calls; it does not authorize direct SELECT on behalf of a person.

An independent blocker is the native read path: the documented service role has
EXECUTE only. Stage 2 queries read `ServiceAppointment`, `Repair`, and `Part`, but
no service grants were added. An owner must approve a read interface and its scope,
then provision least-privilege access separately before deployment. Do not grant
the service a broad human role or bypass database authorization. Production SQL
also does not expose workflow-policy tables to application roles, and audit access
is manager-only; those remain stage 3 concerns. No existing SQL is changed here.

## Validation

```bash
npm test             # Focused config/pool/health/pagination/metrics/access tests
npm run typecheck
npm run build
npm run test:db      # Explicit live read-only test; requires configured real service
npm run start       # Serve the production build locally
```

Unit tests exercise configuration validation, administrative-login rejection,
transport/TLS requirements, pool limits/reuse, real handler response construction,
query execution, transient recovery, and sanitized failure handling. The opt-in
live test uses the real driver and configured account; it asserts the selected
database and original service login, and never creates accounts or test data.
It fails when setup is missing rather than skipping or inventing credentials.

Stage 2 tests cover pagination boundaries, MySQL LIMIT/OFFSET binding, stable
ordering, count/page snapshots, dashboard response structure and field semantics,
database-defined status groups, empty results, sanitized errors, transaction
cleanup, and real-gate rejection of spoofed headers/cookies/actor/role claims.
Success-path handler tests mock the closed gate **only in the test runner**;
production has no mock authentication or mock data. No live business reads are
claimed while identity integration and native service read access are unresolved.

The Node test runner alone aliases `server-only` to an empty module so server code
can execute outside Next.js; the application build uses the real guard. No full
Python database regression run is required or performed for this stage.

The production build uses Next.js's supported Webpack compiler. Turbopack's CSS
worker required an additional local port that this execution environment denied;
the Webpack production build passed without database credentials.

Stage 1 validation under Node 24.22.3: **27 focused tests passed**, TypeScript passed,
and the Webpack production build passed. Production HTTP checks confirmed home
`200`, unconfigured health `503` with the sanitized JSON/no-store header, and
unsupported health POST `405`. Server connection markers were absent from client
JavaScript bundles. The live `test:db` was not run because service credentials and
the intended instance were not configured; no successful MySQL connection is claimed.

Stage 2 validation under Node 24.22.3: **92 focused tests passed**, TypeScript passed,
and the production build passed. Production HTTP checks confirmed both business
routes reject absent/forged identity claims with sanitized uncached `503`, even
with invalid pagination; both POSTs returned `405`. Client JavaScript excludes
server connection/query markers. These checks do not validate live SQL execution:
the identity integration, native service read grants, and local connection setup
remain unresolved.

Framework references: [Next.js App Router setup](https://nextjs.org/docs/app/getting-started/installation),
[Route Handlers](https://nextjs.org/docs/app/getting-started/route-handlers), and
[mysql2 pools](https://sidorares.github.io/node-mysql2/docs/examples/connections/create-pool).
