# Application service — review stage 1

Next.js App Router, TypeScript, Tailwind CSS, and `mysql2/promise`. This stage
provides the connection foundation and health endpoint. No business records,
workflow controls, audit history, mutations, or dashboard GUI are exposed yet.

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

## Endpoint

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

Later stages also need an authorized read path: the documented service role has
EXECUTE only; production SQL grants do not expose workflow-policy tables to
application roles. Audit access is manager-only. Resolve these access requirements
without bypassing native authorization or modifying production SQL in this task.

## Validation

```bash
npm test             # Focused config/pool/health tests; mocked driver only in tests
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

Framework references: [Next.js App Router setup](https://nextjs.org/docs/app/getting-started/installation),
[Route Handlers](https://nextjs.org/docs/app/getting-started/route-handlers), and
[mysql2 pools](https://sidorares.github.io/node-mysql2/docs/examples/connections/create-pool).
