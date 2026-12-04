# Operational dashboard and application service

Next.js App Router, TypeScript, Tailwind CSS, and `mysql2/promise`. Provides
OIDC-protected appointments, dashboard metrics, workflow metadata, operational
audit and temporal version-history reads, plus the existing nine workflow actions.
The server read policy is implemented and tested against disposable MySQL.
Deployment still requires real OIDC settings, reviewed subject mappings and
independently provisioned native service grants. Day 4 adds a responsive operational
dashboard and filtered read-only lists. Sign In / Sign Out use Authorization Code
Flow with S256 PKCE through `openid-client`, with encrypted server-side Redis
sessions. Provider credentials and Redis must be configured before browser login.

## Local setup

Use Node.js 24 LTS and npm (also supported: Node 22.12+ in the 22.x line or 26+).
From this directory:

```bash
npm ci
cp .env.example .env.local
# Fill the server-only MySQL, OIDC and Redis variables described below.
npm run dev -- --experimental-https
```

Open `https://localhost:3000` with a locally trusted development certificate.
HTTPS is required for browser login even in development; cookies always use
Secure. Environment files containing credentials are ignored
by Git. Never send MySQL credentials to the browser or put secrets in command
arguments or `NEXT_PUBLIC_` variables. Workflow API callers send an issuer-provided
access token in the Authorization header; tokens must not be logged or placed in
URLs. Restart the server after changing configuration.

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
| `WORKFLOW_AUTH_ISSUER` | Exact trusted HTTPS issuer for workflow API access tokens. No discovery from browser/token URLs. |
| `WORKFLOW_AUTH_AUDIENCE` | Dedicated API audience issued by that provider, not an interactive login client ID. |
| `WORKFLOW_AUTH_JWKS_URL` | Reviewed HTTPS public signing-key endpoint from the provider's configuration. |
| `WORKFLOW_AUTH_SUBJECTS_JSON` | Server-only JSON object mapping exact verified `sub` strings to reviewed existing integer `UserAccount.UserID` values. No default subjects or fixture identities. Empty object maps nobody. |
| `OIDC_CLIENT_ID` | Confidential/Regular Web Application client ID, separate from the API audience. |
| `OIDC_CLIENT_SECRET` | That application’s existing client secret, used only server-side with `client_secret_basic`. |
| `OIDC_APP_URL` | Canonical HTTPS origin, e.g. `https://localhost:3000`; no path, credentials, query or fragment. |
| `OIDC_REDIS_URL` | Dedicated Redis 6.2+ connection URL. `rediss://` is required off loopback; `redis://` is accepted only for localhost/127.0.0.1/::1. No query options. |
| `OIDC_SESSION_SECRET` | Unique 32-byte encryption key as exactly 64 hexadecimal characters. Generate with `openssl rand -hex 32` and store through your secret manager. Share across replicas; rotation invalidates sessions. |

The repository's [installation instructions](../README.md#fresh-installation)
select a Unix socket explicitly. They do not establish a universal socket path or
confirm a locally installed database. `localhost` in the TCP setting means TCP;
mysql2 uses a socket only when `MYSQL_SOCKET_PATH` is set.

## Browser OIDC provider setup (external steps you must complete)

The provider remains responsible for passwords, MFA, account recovery, and login
policy. The application uses the maintained
[openid-client library](https://github.com/panva/openid-client) in Node.js App Router
handlers, not a browser OAuth client. The five `OIDC_*` variables above are needed
in addition to the existing four `WORKFLOW_AUTH_*` variables. There is no default
provider, generated production identity, or token-entry field.

For **Auth0**, use the tenant dashboard with these settings:

1. Under **Applications → APIs**, create/select the shop API and record its exact
   Identifier as `WORKFLOW_AUTH_AUDIENCE`. Use **RS256** signing. Set the API’s
   access-token expiration and browser-flow expiration to **900 seconds or less**.
   The existing API verifier requires `typ=at+jwt`, `sub`, `iat`, `exp`, the exact
   issuer/audience, and a maximum age of 15 minutes. For the selected API, open
   **Access Token Settings → JSON Web Token (JWT) Profile**, select **RFC 9068**,
   and save. Its token dialect is `rfc9068_profile` (or `rfc9068_profile_authz`
   when including provider permissions). Verify that the API issues `at+jwt`;
   the default Auth0 `JWT` profile is rejected. This is a provider setting, not an
   application verification exception. See [Configure Access Token Profile](https://auth0.com/docs/get-started/apis/configure-access-token-profile)
   and [profile differences](https://auth0.com/docs/secure/tokens/access-tokens/access-token-profiles).
2. Under **Applications → Applications**, create/select a **Regular Web
   Application**. Enable the **Authorization Code** grant. Under the application’s
   **Credentials / Application Authentication** settings select **Client Secret
   (Basic)** (`client_secret_basic`), then save. See [Credential Settings](https://auth0.com/docs/get-started/applications/credentials).
   Configure RS256 ID tokens. Copy its Client
   ID and Client Secret into `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET` using your
   server secret-management process. This application requests `openid` plus the
   configured API audience; it always sends S256 PKCE, state, and nonce. It does
   not request offline access or store refresh tokens.
3. Enable the intended database/enterprise/social connection for that web
   application and create/authorize your actual demo users at the provider.
   Record each person’s exact provider subject (`sub`, including its prefix) and
   map it to that person’s existing `UserAccount.UserID` in
   `WORKFLOW_AUTH_SUBJECTS_JSON`. Usernames, email addresses, provider roles and
   groups do not grant application roles. Review database profiles and existing
   procedure delegations separately; this change provisions none of them.
4. Set `WORKFLOW_AUTH_ISSUER` to the exact HTTPS issuer, including its trailing
   slash when published. Review its `/.well-known/openid-configuration` metadata
   and set `WORKFLOW_AUTH_JWKS_URL` to that metadata’s exact `jwks_uri` (commonly
   `https://YOUR_TENANT.auth0.com/.well-known/jwks.json`). The discovered issuer
   and JWKS must match configured values. Use the same tenant/custom-domain
   convention for discovery and access tokens.
5. Set `OIDC_APP_URL` to your canonical HTTPS origin and register the exact URLs
   below in the web application. Do not use wildcards. Add production URLs only
   for the actual production origin. This server-rendered flow needs no
   browser-to-provider token endpoint CORS or credentialed cross-origin API access.
6. Make sure discovery publishes `end_session_endpoint` and configure its
   RP-Initiated Logout redirect allowlist. The app uses `client_id` and the fixed
   post-logout URI; no ID/access token is put in the logout URL. Auth0 may ask for
   logout confirmation without an `id_token_hint`; complete that prompt. See
   [Auth0 OIDC logout](https://support.auth0.com/center/s/article/OIDC-vs-V2-Logout-Whats-the-difference).

| Provider setting | Local HTTPS demonstration | Production example (replace origin) |
| --- | --- | --- |
| App origin / `OIDC_APP_URL` | `https://localhost:3000` | `https://shop.example.com` |
| Allowed Callback URLs | `https://localhost:3000/api/auth/callback` | `https://shop.example.com/api/auth/callback` |
| Allowed Logout URLs / post-logout redirect URIs | `https://localhost:3000/signed-out` | `https://shop.example.com/signed-out` |

For another OIDC provider, register the same confidential-client code flow,
`client_secret_basic`, S256 PKCE and RS256 ID-token profile; publish HTTPS
discovery/JWKS and an RP-Initiated Logout endpoint. It must accept the API
`audience` authorization parameter and issue the existing RFC 9068 API-token
profile. Providers using a different resource-selection convention need a
reviewed integration change; do not weaken token verification to make them fit.

### Sign-in troubleshooting

`AUTHENTICATION_UNAVAILABLE` is a fail-closed response, not a provider login
rejection by itself. With no env file or inherited authentication variables,
`POST /api/auth/login` first calls `sessionConfiguration()`: missing
`OIDC_APP_URL` fails its HTTPS URL check before provider discovery, Redis,
PKCE/callback handling, JWT verification or database access. All nine auth
variables are required; setting only the web-client ID/secret is insufficient.
No provider is selected when the issuer is absent, so provider compatibility
cannot be inferred from this response.

From **web/** run:

```bash
npm run auth:check
# For next build/start environment-file selection:
npm run auth:check -- --production
```

The command uses Next.js env-file loading for the current working directory and
selected mode. Inherited variables take precedence, followed by the matching
`.env.development.local`/`.env.production.local`, `.env.local`, mode-specific env
file, then `.env`. In test mode Next.js omits `.env.local`. The checker reports
only known variable names, status, and fixed guidance; no values, subjects,
credentials or raw parser errors are printed. Exit code 1 means a required value
is missing or invalid. Exit code 0 validates syntax only, not the provider's
client credentials, token profile, Redis availability or database permissions.
It makes no network requests and writes no files.

To complete an unconfigured installation:

1. If absent, copy `web/.env.example` to **web/.env.local**, not the repository
   root. Fill the values locally through your normal secret-management process;
   do not paste secrets into chat. The complete authentication variable set is:
   `OIDC_APP_URL`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, `OIDC_REDIS_URL`,
   `OIDC_SESSION_SECRET`, `WORKFLOW_AUTH_ISSUER`, `WORKFLOW_AUTH_AUDIENCE`,
   `WORKFLOW_AUTH_JWKS_URL`, and `WORKFLOW_AUTH_SUBJECTS_JSON`.
2. Complete the Auth0 web-application/API steps above, using **Client Secret
   (Basic)**, RS256 ID tokens and the API's **RFC 9068** access-token profile.
   Set the API Identifier as `WORKFLOW_AUTH_AUDIENCE`; the web application’s
   Client ID is a different setting. Use the exact issuer and its reviewed
   discovery `jwks_uri`. Configure the actual provider subjects to existing
   reviewed UserAccount IDs; an empty mapping object denies every user.
3. For a local demo set `OIDC_APP_URL=https://localhost:3000`. Register exactly
   `https://localhost:3000/api/auth/callback` in **Allowed Callback URLs**, and
   `https://localhost:3000/signed-out` in **Allowed Logout URLs**. Match scheme,
   hostname and port; do not mix localhost and 127.0.0.1 during the flow.
4. Supply a reachable dedicated Redis 6.2+ URL and a fresh 64-hex-character
   session encryption key. See Redis/HTTPS setup below. Do not change MySQL
   accounts/grants to address an authentication-configuration failure.
5. Run `npm run auth:check`, stop/restart Next.js with
   `npm run dev -- --experimental-https`, trust the local certificate, and open
   **https://localhost:3000/dashboard**. Starting the app using plain
   `npm run dev` does not enable HTTPS. In production use the actual canonical
   HTTPS origin and a correctly configured trusted proxy.

| Where it fails | What to check after local syntax passes |
| --- | --- |
| Before the provider redirect | Exact HTTPS issuer/JWKS metadata, network/TLS reachability, and Redis connection/ACLs. A syntax check does not test these services. |
| Provider rejects the login request | Confidential Regular Web Application, enabled Authorization Code grant/connection, correct client ID, API audience and exact callback registration. |
| Browser returns from provider but sign-in fails | Correct client secret and Basic method; HTTPS cookies and identical origin throughout the flow; shared Redis/encryption key across instances; unexpired state/nonce/PKCE transaction. Start a fresh Sign In after an expired/consumed callback. |
| Access-token verification fails | RS256/ES256 API access token with `typ=at+jwt`, exact issuer/API audience, valid `sub`/`iat`/`exp`, maximum age 15 minutes. An ID token or Auth0's default `JWT` access-token profile is rejected. |
| Access denied after login | Reviewed subject mapping, current UserAccount role/technician profile and existing service delegations/read grants. Provider roles/groups cannot override these. |

Browser form submissions that encounter unavailable setup/services now redirect
only to the fixed local `/auth/error?reason=unavailable` page. They never receive
an authenticated session. JSON/API callers retain the sanitized `503` response,
and `/api/auth/session` remains `503` until required configuration is present.
The browser is not given env values, missing-variable inventories, upstream
errors, or a returnTo/Host-selected redirect. Origin/CSRF checks remain enforced.

### Redis and HTTPS setup

Provision a dedicated, private **Redis 6.2+** session store before enabling browser
login. Redis is separate from MySQL: no production SQL, tables or grants change.
Use Redis authentication/ACLs, verified TLS for any non-loopback connection, and
network access restricted to app instances. The app needs `GET`, `GETDEL`, `SET`
with expiry, and `DEL` on `vsm:oidc:v1:*` keys (and normal client connection
handshake commands). It does not require Redis administration or MySQL access.
Review the Redis account with the infrastructure owner rather than copying broad
admin permissions. Set its URL only in `OIDC_REDIS_URL`, and a fresh encryption
key in `OIDC_SESSION_SECRET`. Redis records contain encrypted tokens/PKCE secrets;
keys contain hashes of the origin and random browser identifiers. Use a separate
store/credentials/key per environment. There is no in-memory fallback: an
unavailable store denies session-authenticated access with a sanitized `503`.

For local HTTPS, prepare a trusted localhost certificate and run
`npm run dev -- --experimental-https`. You can pass your own certificate/key with
`--experimental-https-cert /absolute/localhost.pem` and
`--experimental-https-key /absolute/localhost-key.pem`. See the
[Next.js HTTPS CLI documentation](https://nextjs.org/docs/app/api-reference/cli/next#using-https-during-development).
Keep keys/env files ignored. In production terminate HTTPS at the trusted hosting
edge/reverse proxy, preserve the canonical request origin, forward the proper
external host/scheme, and set `OIDC_APP_URL` to that external origin. Session
requests must match it; arbitrary Host/forwarding/returnTo values cannot choose
callback or logout destinations. Restart the app after changing environment.

### Session and API behavior

- **Sign In:** same-origin `POST /api/auth/login` redirects to the provider.
  A 10-minute encrypted server transaction holds state, nonce and the verifier;
  the HttpOnly transaction cookie holds only a random opaque ID. The provider
  returns a code to `GET /api/auth/callback`. `openid-client` validates the
  response and performs the PKCE exchange with client authentication. ID-token
  signatures/issuer/client audience/time/nonce are checked, then the existing
  API verifier validates the access JWT and subject mapping. Subjects in the ID
  and access tokens must agree. An unmapped user gets an access-denied page.
- **Session:** successful login revokes any old application session, rotates its
  identifier and redirects to `/dashboard`. Both `__Host-vsm-session` and
  `__Host-vsm-oidc` use **HttpOnly, Secure, SameSite=Lax, Path=/** with no Domain.
  Redis holds AES-256-GCM encrypted records; the browser holds only an opaque
  256-bit random identifier. Transactions are consumed atomically with `GETDEL`.
  Sessions expire at the earlier of access-token expiry, `iat + 15 minutes`, or
  15 minutes from callback. There is no sliding expiry or silent token refresh;
  expired users select Sign In again. Redis TTL and encrypted-record expiry are
  both enforced. Encryption-key rotation invalidates old sessions/transactions.
- **Protected APIs:** every request still performs the original JWT verification
  and subject mapping. Cookie sessions resolve the token on the server; no token,
  credentials, raw claims, role or user ID are returned by
  `GET /api/auth/session` (only authenticated status and expiry). Existing
  explicit bearer clients remain supported. An invalid explicit Authorization
  header cannot fall back to cookies. Database role/profile and read scope still
  resolve in the same data snapshot, and stored procedures still enforce service
  delegation and action permissions. No role/permission is cached in a session.
- **CSRF:** login/logout accept POST only and require the exact configured Origin.
  Cookie-authenticated workflow writes also require that Origin plus the existing
  JSON/body and cross-site checks. SameSite cookies are an additional layer;
  bearer-only nonbrowser clients retain their existing behavior. No credentialed
  cross-origin API access is enabled.
- **Sign Out:** same-origin `POST /api/auth/logout` deletes the Redis session and
  pending transaction and clears both cookies before redirecting to the discovered
  provider logout endpoint. A copied old cookie can no longer authenticate.
  The provider returns to `/signed-out`, which does not automatically sign in.
  If provider logout is unavailable, local logout succeeds and the page explains
  that the provider session may still be active. Redis revocation failure is
  reported as an error, not a successful logout. Provider logout does not promise
  logout from upstream identity providers, other apps, or revocation of separately
  held API tokens; those retain their existing expiry/verification boundaries.

Access tokens, ID tokens, secrets and code verifiers are never placed in browser
storage, frontend state, URLs, props or logs. The client aborts old requests and
hides old results on session/identity/filter changes, rechecks sessions on focus
and page restoration, and clears its view at expiry or API `401`. `403` preserves
the distinction between sign-in and shop authorization. Configure infrastructure
logs to redact callback query strings, Authorization/Cookie headers and Set-Cookie;
authorization codes appear in the standard callback URL. Error pages expose only
fixed messages, never provider error descriptions or driver details.

## Explicit service account setup

The local operational environment uses `vsm_dev_operational` on the existing
MySQL server through `/tmp/mysql.sock`. Keep the service password in private,
ignored `.env.local`; the application uses no second MySQL instance.

The application uses `shop_service`; it never falls back to an administrator,
owner, or demo-person connection. Use the separate
[provisioning instructions](../docs/build-accounts.md#separate-service-provisioning)
to configure an **existing** database without rebuilding it. Builds, migrations,
and `build.py --provision-security` do not automatically create this service.

For the dashboard and operational lists, select `--read-profile operations`.
The command validates the current schema, displays a read-only `--plan`, and
requires explicit `--apply` to create the login/default role, grant exact SELECT
columns, and register `DatabasePrincipal` as `Service` with NULL `UserID`.
A new password is entered privately; no existing password is reset. Set that same
password in ignored `web/.env.local` as `MYSQL_PASSWORD`, together with
`MYSQL_USER=shop_service`, the confirmed socket, and selected database. Restart
Next.js after changing its environment.

Additional API profiles (`metadata`, `audit`, `history`, `appointment-create`,
`appointment-options`, `gui`) are explicit opt-ins.
Workflow execution also requires a reviewed `--delegations` JSON file of actual
target-database user IDs and approved public procedure names. Omitted delegations
mean read-only service provisioning. The existing TypeScript read policy and
MySQL authorization checks still restrict every authenticated person's access.
The machine-readable [column inventory](../scripts/service-access-policy.json)
is shared with the real API integration fixture.

After provisioning, inspect the service from an interactive local terminal. Use
the same verified database selected during provisioning; the standard project
database name may differ from your local build target:

```bash
/usr/local/mysql/bin/mysql --no-defaults --protocol=SOCKET \
  --socket=/tmp/mysql.sock --user=shop_service -p \
  --database="$VSM_DATABASE"
```

```sql
SELECT USER(), CURRENT_USER(), CURRENT_ROLE(), DATABASE();
SHOW GRANTS;
SHOW GRANTS FOR CURRENT_USER USING 'shop_service_calls'@'%';
SELECT 1 AS ok;
```

Then run `npm run test:db`, start the configured HTTPS app, and sign in.
Health alone does not verify business read authorization. `npm run test:db` is an
explicit, read-only check of the configured local service account. The full
`npm run test:integration` suite uses private disposable servers and never mutates
the configured local database.

## Metadata-driven record details and forms

Open a record identifier in Appointments, Repairs, Parts, or Invoices. The shared
detail page at `/<resource>/<recordId>` reads
`GET /api/records/<resource>/<recordId>` using the existing HttpOnly session. The
endpoint projects only the columns already permitted by the operational APIs.
Technicians retain assigned-appointment details only; their repair, inventory,
invoice, and dashboard reads remain denied by the current policy. Unassigned
appointments and missing records both return 404. Parts are read-only because the
existing workflow action API has no inventory-adjustment adapter.

One record-field renderer and one action-form renderer handle every supported
resource. Namespaced `gui_*` rows in `IndicatorValue` now define screen titles,
field order/types, labels, dropdown domains, dependencies, required flags and
validation bounds. The same validated descriptors generate controls and validate
submissions on the server. Fixed SQL projections and typed procedure bindings remain
reviewed security allowlists; metadata cannot expand them. Live
`WorkflowState`/`WorkflowTransition`/`WorkflowTransitionRole`, indicator labels,
`RoleProcedurePermission`, exact person/procedure delegations, and active native
EXECUTE grants determine which supported actions are presented. No new SQL schema,
stored procedure or migration is introduced by these transition forms.

See [database-authored GUI metadata](../docs/gui-metadata.md) for the catalog
contract, supported primitives, existing-database installation and tests. The seed
adds 120 GUI definitions to the existing reference catalog. Existing databases need
the separately approved data-only installation and `gui` read profile; there is no
fallback to coded field definitions when configuration is missing or invalid.

| Existing adapter exposed by this milestone | Rendered inputs |
| --- | --- |
| `sp_SetServiceAppointmentStatus` | Target supplied by the selected transition; optional reason becomes required when metadata requires it |
| `sp_SetRepairStatus` | Target supplied by the selected transition |
| `sp_CompleteRepair` | Optional parts-used rows; technician assignment is resolved by the server from the protected appointment |
| `sp_OverrideRepairCompletion` | Required reason |
| `sp_FinalizeInvoice` | Confirmation; no editable financial amounts |

Estimate adapters remain available in the existing workflow API, but this GUI
does not add an estimate read scope or detail resource. Unknown adapters, terminal
source states, mismatched entities, and unsupported required parameters produce
no action form. Existing typed-API and stored-procedure checks remain authoritative.

The browser posts an opaque `actionId`, resource, record ID, expected current
status, and validated form values to `/api/workflow/actions`. It cannot choose a
procedure, SQL identifier, actor, assignment, or target status through this form
contract. The server re-reads the authorized record and current eligible metadata,
resolves the action, validates its fields, binds trusted values, and invokes the
existing allowlisted adapter. Action IDs identify a presentation choice and are
not authorization tokens. Legacy typed workflow requests retain their existing
allowlist and database checks. Database transactions/locks perform the final
concurrent-state, assignment, stock, and financial validation.

Terminal/financial-locking actions and reason-required actions require explicit
confirmation. The UI validates required reasons, length bounds, positive integer
part IDs/quantities, and collection limits; disables duplicate submissions and
action switching during writes; and refetches the detail and available actions
after success. Raw provider/driver errors are never shown. Conflicts, lost access,
and unconfirmed outcomes require a refresh before another attempt. No write is
automatically replayed. Session changes clear protected details, form values, and
late responses. Aborting a browser request does not establish database rollback.

### Appointment creation

Use **New appointment** on the Appointments list to open `/appointments/new`.
The shared metadata form renders dropdowns for existing customers, their vehicles,
and active technicians. Date/time, service request and duration remain user-entered
inputs: a future **UTC** date/time, up to 500 characters, and 1–1440 whole minutes.
Record selectors support search and page navigation, preserve a choice while
browsing, and reset the vehicle when its customer changes. These field descriptors follow the existing
`sp_CreateServiceAppointment` signature; creation eligibility comes from the
live initial `WorkflowState`, current role entitlement, native EXECUTE and exact
service/person delegation. Creation has no source-state transition. The protected
`GET /api/appointments/options` endpoint exposes only ID/label pairs. Customer and
technician labels use names; vehicle labels use make/model/year. Phone, email and
VIN are excluded. The explicit `appointment-options` read scope permits Service
Advisors and Managers, with current booking entitlement/delegation/native EXECUTE
checked again in the same snapshot as filtered counts and records. Vehicles require
a selected customer and return only that customer's records; inactive technicians
are excluded. Queries use deterministic ID ordering and LIMIT/OFFSET pagination
(25 per UI page, API maximum 100), with parameterized literal search text.

The form requires confirmation. It posts an opaque creation action to the existing
`/api/workflow/actions` endpoint, which rechecks eligibility and binds the creator
from the authenticated session. The browser cannot supply `CreatedByUserID`, a
procedure name, initial status, or new appointment ID. The existing procedure
validates ownership, active technicians and scheduling conflicts, commits its own
transaction, and returns the allocated ID. Success opens that appointment's detail
page. Technicians cannot use this shop-scoped creation feature.

Neither booking nor a failed request is automatically retried. If the outcome is
unconfirmed, check the Appointments list before trying again: a lost response does
not prove rollback, and this procedure has no request-idempotency parameter.

#### Narrow booking permission setup

The local service has the approved booking EXECUTE, capability reads, and exact
delegations for Amy (Service Advisor) and Mike (Manager). Existing operational,
audit/history reads and Mike's protected audit-reader delegation are preserved.
Other installations display an unavailable state until an authorized administrator
reviews and applies their own permissions. The optional `appointment-create`
profile adds only these SELECT columns:

| Table | Columns |
| --- | --- |
| `WorkflowState` | `EntityType`, `Status`, `IsInitial` |
| `RoleProcedurePermission` | `RoleType`, `ProcedureName` |
| `PrincipalDelegation` | `SessionAccount`, `UserID`, `ProcedureName` |

Record dropdowns additionally require the optional `appointment-options` profile:

| Table | Columns |
| --- | --- |
| `Customer` | `CustomerID`, `Name` |
| `Vehicle` | `VehicleID`, `CustomerID`, `Make`, `Model`, `Year` |
| `Technician` | `TechnicianID`, `Name`, `ActiveStatus` |

`TechnicianID` and `ActiveStatus` are already common authentication reads, so the
local service required eight additional columns. These dropdown grants were
separately approved and applied locally through a verified plan. Missing lookup access
produces an explicit options error with retry rather than a raw-ID input fallback.

Prepare a private delegation manifest containing the **complete existing approved
delegations**, including the protected manager audit reader, plus
`sp_CreateServiceAppointment` for each separately approved creator. Verify each
UserID and current Service Advisor/Manager role in the target database; do not
copy fixture IDs. The provisioner grants EXECUTE only for procedures in that
reviewed manifest, and reuses the existing Service principal/default role.

From the repository root, inspect the plan with the existing private password
prompts:

```bash
python3 -B scripts/provision_service.py \
  --mysql /usr/local/mysql/bin/mysql --socket /tmp/mysql.sock \
  --database vsm_dev_operational \
  --read-profile operations --read-profile audit --read-profile history \
  --read-profile appointment-create \
  --read-profile appointment-options \
  --delegations /private/path/reviewed-delegations.json \
  -p --admin-password --service-password --plan
```

Preserve any other previously approved profiles and delegation pairs. After
approval, repeat with `--apply` instead of `--plan`, using the **existing** service
password; no credential reset is needed. See the
[provisioning safety and credential instructions](../docs/build-accounts.md#separate-service-provisioning).
No business-table DML, contact/VIN SELECT, history expansion, database rebuild,
SQL installation or fingerprint change is needed: the procedure already exists.
The broader `metadata` profile is still required for the separate transition forms
below; booking alone does not require it.

### Required service configuration for transition forms

The local service has the approved operations/audit/history and booking reads,
booking EXECUTE/delegations, and Mike's protected audit-reader delegation. It
still has no transition-procedure EXECUTEs or full `metadata` read profile.
The narrow booking profile reads only initial-state and entitlement/delegation
columns; it does not grant `WorkflowTransition` access. The approved local repair
installed the 120 `gui_*` rows and added the `gui` read profile: only the two
previously missing IndicatorValue columns, `Description` and `DisplayOrder`.
All screen/filter metadata, operational details, audit/history readers and booking
discovery passed protected live Manager checks. The repeat provisioning plan is a
no-op. No transition EXECUTEs or delegation pairs were added; transition actions
still require their separate reviewed setup. Other databases must follow the
[data-only installation procedure](../docs/gui-metadata.md#existing-database-installation).

An authorized administrator must review the actual target `UserAccount` records
and prepare a private JSON array of exact `{ "userId": <verified integer>,
"procedure": <approved public procedure name> }` pairs. Include only the approved
actions for each person; do not copy fixture IDs or grant every role by default.
Then follow [the existing provisioning procedure](../docs/build-accounts.md#separate-service-provisioning),
selecting both read profiles and the complete approved delegation manifest:

```bash
python3 -B scripts/provision_service.py \
  --mysql /usr/local/mysql/bin/mysql --socket /tmp/mysql.sock \
  --database vsm_dev_operational \
  --read-profile operations --read-profile audit --read-profile history \
  --read-profile appointment-create --read-profile appointment-options \
  --read-profile gui --read-profile metadata \
  --delegations /private/path/reviewed-delegations.json \
  -p --admin-password --service-password --plan
```

Review the proposed exact SELECT columns, public EXECUTEs, and delegation pairs;
repeat the same command with `--apply` replacing `--plan`. Prompts request the
existing schema-owner, administrator, and **current** service passwords privately.
The documented private-file/secret-environment options also apply. Reruns preserve
credentials and refuse unexpected existing grants/delegations. Missing native
EXECUTE or revoked delegation suppresses actions, including previously displayed
forms when they are submitted. Do not assign a human role to the service or grant
internal procedure EXECUTE to make the GUI work. `metadata` enables discovery;
an empty approved delegation list grants no workflow execution.

New coverage in `record-presentation.test.ts`, `record-ui.test.tsx`, and the private
API integration suite verifies generic field rendering, confirmation, validation,
session expiry, opaque action execution, stale forms, role/assignment restrictions,
native privilege revocation, and actual repair/invoice transactions. All write
integration fixtures run on disposable MySQL/Redis, never the local operational DB.

## Read-authorization policy

[read-policy.json](src/lib/server/read-policy.json) is the versioned, server-only
role/scope matrix. It follows the existing native role boundaries in
`sql/08_application_security.sql`: technician assignment views, advisor/manager
business reads, shared indicator discovery, and manager-only audit access.
It grants no write authority. Policy changes require source review and deployment;
there is no browser policy input, runtime enable-all flag, or default role.

| Current database role | Appointments | Dashboard / repairs / parts / invoices | Workflow metadata | Audit events | Temporal history |
| --- | --- | --- | --- | --- | --- |
| Service Advisor | Shop-wide | Shop-wide | Filtered transitions | Denied | Denied |
| Technician | Assigned technician only | Denied | Filtered transitions | Denied | Denied |
| Manager | Shop-wide | Shop-wide | Filtered transitions | Shop-wide | Shop-wide |
| Unknown/unlisted | Denied | Denied | Denied | Denied | Denied |

Every protected read has two independent checks:

1. Verify the OIDC access token and map its exact subject through the server-only
   subject map. For browser requests the server resolves the access token from
   the opaque session cookie first. Raw user/role cookies, query parameters,
   identity headers and signed role/user/technician claims cannot select authority.
2. In the **same read-only REPEATABLE READ transaction as the data**, resolve the
   mapped `UserAccount` through `UserRolePolicy` and require the actual SQL
   `USER()` to be a registered `DatabasePrincipal` of type `Service` with NULL
   `UserID`. Apply the policy to the canonical database role. Profiles requiring
   a technician must have a currently active linked technician; other profiles
   must have NULL `TechnicianID`. Missing, ineligible or unlisted profiles deny.

The functions in `read-access.ts` return an identity context, not a permission
grant. Every reader requires that context and uses `authorizedReadSnapshot` to
check its resource and resolve scope before selecting data. There is no database
role/profile cache. The next request observes committed role/profile changes even
with the same valid token; an in-flight transaction retains its consistent
snapshot. Short JWT lifetime and server mapping removal apply separately to
provider identity revocation; there is no token introspection.

Technician appointment queries bind the resolved technician ID into **both** the
count and page WHERE clauses. They never accept a browser-selected technician.
The `USER()`-filtered `vw_MyAppointments` identifies a native person login, so
querying it as the shared service cannot identify the OIDC person. The explicit
filter implements its assignment boundary; integration tests compare returned IDs
and counts against that native view using a separate technician fixture login.
Shop-wide dashboard metrics remain denied to technicians.

Workflow metadata admits all three roles but intersects transitions with current
`WorkflowTransitionRole`, `RoleProcedurePermission` and exact service/person/
procedure `PrincipalDelegation` rows. These mutation delegations restrict action
discovery; they do **not** independently grant business, audit or history SELECT.
Missing delegations can yield an empty transition array without revoking otherwise
authorized reads. Workflow procedures remain authoritative for writes.

### Native service read dependencies

The separate service provisioner grants these explicit column dependencies to
`shop_service_calls` in the selected schema. Select the required read profiles
after reviewing the matrix. No schema-wide SELECT or human role membership is
granted:

| Reader | Required SELECT objects in addition to the common profile check |
| --- | --- |
| Common profile check | `UserAccount` (`UserID`, `RoleType`, `TechnicianID`), `UserRolePolicy` (`RoleType`, `RequiresTechnician`), `Technician` (`TechnicianID`, `ActiveStatus`), `DatabasePrincipal` (`SessionAccount`, `PrincipalType`, `UserID`) |
| Appointments | `ServiceAppointment`: projected IDs, date/time, status, duration; technician predicate column |
| Dashboard | `ServiceAppointment` date/status; `Repair` date/completion/status; `Part` inventory/minimum columns; `Invoice` (`InvoiceDate`, `Status`, `TotalAmount`) |
| Repair list | `Repair` (`RepairID`, `AppointmentID`, `RepairDateTime`, `CompletionDateTime`, `Status`) |
| Parts list | `Part` (`PartID`, `PartNumber`, `PartName`, `QuantityOnHand`, `MinimumInventoryLevel`, `ActiveStatus`) |
| Invoice list | `Invoice` (`InvoiceID`, `AppointmentID`, `InvoiceDate`, `Status`, `TotalAmount`) |
| Metadata | `WorkflowState`, `WorkflowTransition`, `WorkflowTransitionRole`, `IndicatorValue`, `RoleProcedurePermission`, `PrincipalDelegation`, and the common `UserAccount` columns |
| Audit | `AuditLog` projected actor/action/time/entity/change columns; `IndicatorValue` catalog lookup |
| History | The 11 business `<Table>History` tables listed below; version/validity/event-link/actor fields, record keys and the reviewed projections in `history-sources.ts` |

No raw policy table, full user list, SQL account/session details, contact fields,
free text or arbitrary history/audit JSON is returned. Native SELECT is checked
independently by MySQL: missing table/column rights yield sanitized `403`, without
retries under an elevated identity. Existing manager rights on `vw_AuditTrail`
do not grant the service direct history SELECT. No new schema, SQL routine,
privileged helper, native grant, user or production data is installed by this
change. Configure only the read resources intended for the deployment; denied or
unprovisioned resources stay unavailable.

| Read request state | Response |
| --- | --- |
| Missing/unavailable provider configuration | `503 AUTHENTICATION_UNAVAILABLE` |
| Configured provider, missing/invalid/expired token | `401` with `WWW-Authenticate: Bearer` |
| Unmapped subject, invalid profile/service registration, denied role/scope, or native read denial | `403 FORBIDDEN` |
| Malformed policy document | `503 READ_AUTHORIZATION_UNAVAILABLE` |
| Authorized request with invalid filters/pagination | Structured `400 INVALID_*` |
| Connection/login/query failure | `503 DATABASE_UNAVAILABLE` |
| Authorized request with configured native SELECT | `200` with projected data |

OIDC verification precedes all input parsing and database access. Pure syntax
validation follows verified identity and can return `400` before database role
resolution. Catalog validation and data queries occur after the snapshot policy
check. All read responses are uncached. SQL, secrets and internal grant details
are never serialized or logged.

## Endpoints

Except for health, examples require a real API access token. To keep it out of
command arguments, make `WORKFLOW_ACCESS_TOKEN` available through your local secret
process and use this example from `web/` (change the path/query as needed):

```bash
node --input-type=module - <<'JS'
const token = process.env.WORKFLOW_ACCESS_TOKEN;
if (!token) throw new Error('Supply a real API access token through the environment.');
const response = await fetch('http://localhost:3000/api/appointments?page=2&pageSize=25', {
  headers: { Authorization: `Bearer ${token}` },
});
console.log(response.status, await response.json());
JS
```

The curl examples below illustrate URLs only; without a token they receive `401`
when authentication is configured, or `503` when it is not. Use HTTPS outside
local development.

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

### `GET /api/appointments?page=1&pageSize=25&date=YYYY-MM-DD&status=...`

```bash
curl -i 'http://localhost:3000/api/appointments?page=2&pageSize=25'
```

Advisors and managers receive shop-wide records; technicians receive only their
currently assigned appointments. The success contract is:

| Field | Meaning |
| --- | --- |
| `records` | Requested page only: `appointmentId`, `vehicleId`, `technicianId`, `appointmentDateTime`, `status`, `estimatedDuration`. No customer contact/provenance details. |
| `total` | Exact row count from MySQL `COUNT(*)`, converted without integer precision loss. |
| `page` | Positive integer, default `1`. |
| `pageSize` | Positive integer from `1` to `100`, default `25`. |

Pagination rejects zero, negative, fractional, empty, nonnumeric, repeated, unsafe
integer, and overflowing offset values with structured `400 INVALID_PAGINATION`
after identity verification. An unavailable identity integration always takes
precedence, including for invalid pagination. Pages beyond the total return an
empty array with the actual total. MySQL applies prepared `LIMIT ? OFFSET ?`;
ordering is `AppointmentDateTime ASC, AppointmentID ASC`, including a unique tie
breaker. No complete table is loaded into application memory. Count and page
queries share one read-only repeatable-read transaction with the profile check. Separate HTTP requests
can observe later data changes and shifted offsets; this is not a cursor API.

`appointmentDateTime` preserves the stored MySQL DATETIME string, without inventing
an offset or converting scheduled wall-clock values. Optional `date` selects the
scheduled day with half-open bounds; optional `status` is a bound stored status
value. Both filters intersect the resolved technician assignment for restricted
users, identically in the count and page queries.

### `GET /api/dashboard`

```bash
curl -i http://localhost:3000/api/dashboard
```

Advisors and managers may read these shop-wide metrics. Technicians receive
`403`; there is no partial dashboard that could leak shop-wide aggregates.
The success contract is:

| Field | Database definition |
| --- | --- |
| `date`, `timeZone` | One captured MySQL `UTC_DATE()` formatted `YYYY-MM-DD`; report calendar is `UTC`. |
| `daily.appointmentsScheduled` | Appointments whose `AppointmentDateTime` falls in the report day, including every status. This is the scheduled day, not the booking/creation day. |
| `daily.appointmentsByStatus` | Counts for that day grouped by the stored appointment `Status`, ordered by status. |
| `daily.repairsDated` | Repairs whose `RepairDateTime` falls in the report day. The schema has no repair creation timestamp, so this metric does not claim creation time. |
| `daily.repairsCompleted` | Repairs with `CompletionDateTime` in the report day. |
| `daily.revenue` | Exact DECIMAL string: sum of `Invoice.TotalAmount` for `Status = Finalized` and `InvoiceDate` on the report day; empty sum is `"0.00"`. See the revenue definition below. |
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
no individual repairs, parts, or customer details are returned. Only the aggregate
invoice value is added to the existing dashboard response.

All protected routes disable caching and use the Node runtime. Failed reads roll
back; a connection whose setup or rollback fails is destroyed rather than returned
to the pool. Native table/column/procedure access denials return sanitized
`403 FORBIDDEN`; connection/login/query failures return sanitized
`503 DATABASE_UNAVAILABLE`. Driver errors are neither serialized nor logged.

### Revenue definition and limits

The [FRD](../docs/FRD.md) defines invoice finalization and parts revenue (RQ-06), but no daily
revenue-recognition, payment, refund, tax, or currency policy. The Day 4 label is
**Daily revenue — finalized invoice value**. It reports the stored total of
completed invoice documents; it does not establish an accounting rule or claim
that money was received. Specifically:

- Include only `Invoice.Status = 'Finalized'`; exclude `Draft`.
- Select the captured report day using **InvoiceDate**, not
  `FinalizationDateTime`, appointment date, or repair completion date. A backdated
  invoice finalized today belongs to its invoice date in this report.
- Sum `TotalAmount` once per invoice, without joining line items. Existing
  finalization validates line-item totals; the dashboard adds no financial logic.
- Preserve MySQL DECIMAL arithmetic and return a string, including zero. The UI
  formats the string without floating-point conversion. No currency symbol is
  invented because the schema has no currency field.

### Protected operational drill-down APIs

All lists return the appointments pagination envelope (`records`, `total`,
`page`, `pageSize`), use bound filters and server-side `LIMIT ? OFFSET ?`, and
perform policy resolution, count and page in one read-only repeatable-read
snapshot. Advisors/managers can read repairs, parts and invoices; technicians
are denied those shop-wide lists. This extends the TypeScript matrix within the
existing native advisor/manager SELECT boundaries; no MySQL grant is installed.

| Endpoint | Optional filters | Projection | Deterministic order |
| --- | --- | --- | --- |
| `/api/appointments` | `date`, `status` | Existing appointment fields | `AppointmentDateTime ASC, AppointmentID ASC` |
| `/api/repairs` | `date`, `dateField=repair` (default) or `completion`, `status` | IDs, repair/completion times, status | `RepairDateTime ASC, RepairID ASC` |
| `/api/parts` | `lowInventory=true` (below minimum), `false` (no restriction) | ID, part number/name, on-hand/minimum quantity, active flag | `PartNumber ASC, PartID ASC` |
| `/api/invoices` | `date` (InvoiceDate), `status` | IDs, invoice date/status, exact total string | `InvoiceDate ASC, InvoiceID ASC` |

Date/status filters intersect. Date bounds are inclusive midnight and exclusive
next midnight. Date syntax must be a real `YYYY-MM-DD` between `1000-01-01` and
`9999-12-30`, allowing the exclusive upper bound in MySQL. `dateField` requires a
date. Repeated, empty, malformed or resource-inapplicable known filters return
`400 INVALID_FILTER`. Status text is bound, never interpolated; an unmatched
stored status returns an empty list. Identity/role/technician hints grant no
scope. Pagination validation and authentication precedence remain unchanged.
Low-inventory includes inactive parts, matching RQ-04 and the dashboard.

### Day 4 workspace and live class demonstration

`/` redirects to `/dashboard`. `/appointments`, `/repairs`, `/parts` and
`/invoices` provide filter forms and Previous/Next navigation. All five metric
cards and every status count link to matching filters using the dashboard's
captured report date. Filters are kept in the URL, pagination preserves them,
and applying filters resets to page one. A Refresh button reads current data;
there is no automatic polling. Changes between requests may alter totals/pages.

The UI fetches protected same-origin APIs using the server-managed session and
`cache: no-store`. It never imports database/server modules or holds access tokens.
Loading/filter/refresh/session changes hide old results and abort outstanding
requests. The workspace includes signed-out, loading, zero/empty, 401, 403,
unavailable and retry states. Technicians can select Appointments after dashboard
access denial. Tables scroll on narrow screens; navigation, cards and filters wrap.

For a real demonstration:

1. Complete the provider/Redis/HTTPS setup above and configure the existing
   server-only MySQL credentials and reviewed subject mappings.
2. Open `/dashboard`, select **Sign In**, and authenticate at the provider. The
   successful callback returns automatically to the dashboard.
3. Select cards/statuses, paginate, change filters, and Refresh after existing
   workflows change real records. Zero daily activity is valid; no demo numbers
   replace it. Reload preserves the server session until it expires.
4. Select **Sign Out** and complete any provider logout confirmation. Sign in with
   a technician account to demonstrate denied shop metrics and assigned appointments.

External provider configuration, Redis, subject mappings and the installed service
identity/grants remain deployment prerequisites. Test provider identities work
only inside the disposable integration fixture.

## Day 6 grids and audit trail

Operational, audit and history grids now use the shared measured `ViewportGrid`.
It fetches only the visible range plus small overscan, renders virtual rows, and
retains at most three bounded record pages. Large scrollbar jumps load the target
offset directly; evicted pages reload when revisited. Expanded audit/history rows
are remeasured. Batch sizes adapt to viewport height and remain within API limits.
Sortable headers, authorized totals, filters and Previous/Next links remain.
Bookmarks retain their starting record offset, and filter/sort changes discard
old caches. Role/session failures clear records and totals. The temporal trail
keeps exact EventID cursors and exposes no fabricated total. See
[viewport behavior and limitations](../docs/gui-metadata.md#viewport-loading).

### Metadata-driven search controls

All operational lists, the operational audit log, version history and temporal
audit trail use one filter renderer. `GET /api/metadata/filters?view=<view>` returns
the field descriptors for the requested view after the same session/JWT mapping,
registered-service check and current read-policy authorization as that view.
Supported views are `appointments`, `repairs`, `parts`, `invoices`, `audit`,
`history` and `audit-trail`; callers cannot request arbitrary indicator domains.

Filter layout, labels, controls, bounds, defaults and date dependencies now come
from the GUI catalog. Entity/action/status choices use the reference descriptions
and `DisplayOrder`. History key controls combine catalog-authored labels/bounds
with the existing reader's approved key inventory. Inventory/date-field modes are
reference choices within the existing API contract. This needs the four-column
`gui` catalog read profile; it grants no workflow execution or metadata writes.

Known categories render as dropdowns. Record IDs, event IDs and specific user IDs
render as whole-number controls bounded to their existing SQL INT ranges. A
composite key renders one numeric field per key part, including the existing
signed `LineNumber` range. Complete composite keys are still serialized into the
existing JSON query parameter, and older numeric/JSON-key bookmarks still load.
Changing entity clears stale record IDs. Unknown attribution is an explicit
choice only for APIs that support it; the temporal-event reader does not.

Changing filters preserves sort/page size and resets the page or EventID cursor.
The existing APIs still independently validate and authorize all filters. Stale
categories, malformed bookmarks, incomplete keys and invalid IDs receive clear
validation feedback. Loading/unavailable metadata never substitutes fabricated
choices or silently changes URL filters; existing results remain usable and
filter discovery can be retried. Catalog initialization and any additional native
SELECT/EXECUTE/delegation provisioning require separate approval; no grants are
automatically changed by loading a screen.

`/audit` searches operational events by entity/record, event ID, action, actor
and UTC dates. Expand an event for its published before/after values. `/history`
searches the existing 11 supported business histories by entity, complete record
key, recording actor and dates. Expand a version for its previous version,
published values, validity bounds, event links and separate closing actor/action.
Deleted records remain searchable without a live entity row. Supported entities
link back to the existing operational details, which also link into these views.
Snapshot attribution and earlier validity remain unknown where not recorded.

Who means the stored application UserID, displayed as `User #<id>`; no identity
is inferred from browser claims or database login names. `actorUserId=unknown`
finds NULL attribution. Private fields, free text and rejected-attempt payloads
remain redacted by the existing APIs. These are operational events and observed
business versions, with the existing coverage limits described below.

All six grid APIs accept `sort=<key>&direction=asc|desc`; the direction defaults
to `asc` when a sort key is supplied. With neither parameter, existing default
ordering is retained. Unknown keys, duplicate parameters, direction without a
sort, and invalid directions return `400 INVALID_SORT`. Supported keys:

| API | Sort keys |
| --- | --- |
| Appointments | `appointmentId`, `appointmentDateTime`, `vehicleId`, `technicianId`, `status`, `estimatedDuration` |
| Repairs | `repairId`, `appointmentId`, `repairDateTime`, `completionDateTime`, `status` |
| Parts | `partId`, `partNumber`, `partName`, `quantityOnHand`, `minimumInventoryLevel`, `active` |
| Invoices | `invoiceId`, `appointmentId`, `invoiceDate`, `status`, `totalAmount` |
| Audit | `auditId`, `timestamp`, `actorUserId`, `action`, `entityType`, `entityId` |
| History | `historyId`, `version`, `timestamp`, `actorUserId`, `validFrom`, `validTo` |

SQL uses a fixed column allowlist, native numeric/decimal sorting and a unique
primary-key tie-breaker in the selected direction. NULLs follow native MySQL
ordering. Filters are bound in matching count/page queries within the existing
authorization-aware read snapshot. `LIMIT/OFFSET`, size limits and live role
checks remain in place. Assigned-only technicians cannot request shop totals.

Audit/history also accept `actorUserId=<positive INT>|unknown`, `from=YYYY-MM-DD`
and `to=YYYY-MM-DD`. Dates are inclusive UTC calendar days, implemented with an
exclusive next-midnight upper bound. History searches `HistoryUserID` and
`HistoryRecordedAt`, not the closing actor/date. Audit additionally accepts an
exact positive `auditId` and catalog-validated `action`. For example:

```text
/audit?entityType=Repair&action=Update&actorUserId=3&from=2026-12-01&to=2026-12-03&sort=timestamp&direction=desc
/history?entityType=Repair&recordId=11&sort=version&direction=desc&pageSize=25
```

These IDs illustrate URL syntax only; use verified records from your database.

### Enable audit/history reads in an existing database

The new [protected temporal reader](../docs/audit-reader-service-design.md) uses
`sp_ListAuditTrailForActor` rather than direct history SELECT. Its `/audit-trail`
page and `/api/audit-trail` endpoint show successful temporal events with EventID
cursors. `/audit` remains the operational log (including rejected attempts), and
`/history` remains the unchanged version/snapshot API and UI. Their separate
column profiles below are still needed for those existing APIs. The local wrapper,
policy rows, Mike-only delegation and column grants were applied after explicit
approval on 2026-12-03; the final provisioning plan reports `noop`.

Both screens require a current **Manager** read entitlement and native service
SELECT permissions. Local `shop_service` has the approved `operations`, `audit`
and `history` profiles. Manager reads passed live verification; Amy/Ben remain
denied manager-only views. Existing dashboard/list permissions are preserved.
Other deployments require their own reviewed provisioning.

Follow [the separate provisioning procedure](../docs/build-accounts.md#separate-service-provisioning)
against the existing database. For an operations-only service with no workflow
delegations, preview:

```bash
python3 -B scripts/provision_service.py \
  --mysql /usr/local/mysql/bin/mysql --socket /tmp/mysql.sock \
  --database vsm_dev_operational \
  --read-profile operations --read-profile audit --read-profile history \
  --read-profile gui \
  -p --admin-password --service-password --plan
```

Privately enter the existing schema-owner, administrator and current service
passwords when prompted; never place them in command arguments or committed
files. Review the exact column grants, then replace `--plan` with `--apply` only
when authorized. If other profiles/delegations already exist, include their
reviewed profiles and complete private manifest as documented; do not discard or
silently expand them. These read-only screens require no procedure EXECUTEs or
delegations. The provisioner preserves credentials and rejects unexpected grants.
No rebuild, SQL migration, grant bypass or OIDC mapping change is needed.
The metadata-driven screen also requires the approved GUI catalog rows described
in the [existing-database installation](../docs/gui-metadata.md#existing-database-installation);
the `gui` profile adds only the four catalog read columns.

Day 6 tests cover grid/navigation state, safe sorting, combined search counts,
UTC dates, composite/deleted-record history, redaction, role/assignment boundaries,
session expiry and native SELECT denial. Database-backed tests run only against
the existing disposable MySQL/Redis/local OIDC fixture.

### `GET /api/metadata`

```bash
curl -i http://localhost:3000/api/metadata
```

All three supported roles may read this catalog; available transitions are
filtered to the verified person's current database permissions and delegation.
There are no supported query parameters, and none select a role or user.
The success contract is:

| Field | Meaning |
| --- | --- |
| `states` | Workflow states with `entityType`, `status`, `indicatorName`, catalog `description`/`displayOrder`, and boolean `isInitial`, `isTerminal`, `locksFinancialContent`. Ordered by entity, catalog display order, then status. |
| `transitions` | Eligible policy edges with `entityType`, `fromStatus`, `toStatus`, `procedureName`, catalog `description`, and boolean `requiresReason`. Ordered by entity, source, destination, procedure. |
| `indicatorValues` | `indicatorName`, `valueCode`, `description`, and `displayOrder` from the status domains referenced by `WorkflowState.StatusIndicator`. Ordered by indicator, display order, then code. |

States and status-domain values are descriptive catalogs; transitions are filtered
to the mapped person's database role. A profile check uses `UserRolePolicy` and
active technician requirements, and verifies the original SQL session is a
registered service. Transition discovery intersects `WorkflowTransitionRole`,
`UserAccount`, `RoleProcedurePermission`, and the exact service/person/procedure
`PrincipalDelegation`. An ineligible person or unregistered service gets `403`;
an eligible person with no matching transitions gets an empty transition array.
The frontend receives neither the full role matrix nor other users' identity data.
All reads share one read-only snapshot, and no catalog or identity is cached.

Workflow states and transition edges come from SQL. Read permissions are declared
in the separate server policy; transition permissions remain database-driven. The metadata query derives relevant indicator domains from the database
rather than dumping `user_role`, `principal_type`, or all procedure codes. This
endpoint currently supplies workflow **status** catalogs, not every reference
domain such as repair types. A frontend can match a record's current state to the
returned source states, render catalog labels, and request a reason where required.
The nine workflow actions are documented below. Discovery is advisory: native EXECUTE,
record ownership/current state, protected procedure context, independent W1–W4
rules, and business prerequisites must still be checked by the operation. Metadata
does not prove that a particular action will succeed or authorize a write.

### `GET /api/audit`

```bash
curl -i 'http://localhost:3000/api/audit?entityType=Repair&entityId=11&page=1&pageSize=25'
curl -i 'http://localhost:3000/api/audit?entityType=Part&page=2&pageSize=25'
```

This resource requires a current manager profile, separately from business or
metadata access. A shared service credential alone grants no human audit scope.

This endpoint reads the existing **operational `AuditLog`**, including recorded
rejected attempts. Its success contract is `records`, `total`, `page`, `pageSize`:

| Record field | Meaning |
| --- | --- |
| `auditId` | Existing `AuditLogID`. |
| `actor` | `{ "userId": <verified stored UserID> }`, or NULL when attribution is unknown/unverified. No actor is inferred from request payloads or sessions. |
| `action`, `timestamp` | Stored operation and database UTC DATETIME string. |
| `entityType`, `entityId` | Stored `AffectedEntity` and `AffectedRecordID`; record ID can be NULL when unknown. |
| `previousValue`, `newValue` | Limited change projection, or NULL for absent payloads/rejected attempts. |
| `rejection` | Only on `Rejected` events: reviewed operation/reason codes, each nullable when missing, unknown or unsafe to publish. |

`entityType` is optional; when supplied it must be a nonblank value of at most
100 characters and exist in `IndicatorValue`'s `audit_entity` domain. No entity
allowlist is hard-coded. `entityId` is optional but requires `entityType`; it must
be a positive integer up to `2147483647`, matching the operational log's SQL INT.
Repeated filters, malformed IDs, and unknown entity types return structured
`400 INVALID_AUDIT_FILTER` after identity verification (catalog membership is checked after authorization). IDs are interpreted within their
entity type, not as global record keys. Omitting both filters lists the authorized
operational log. Valid filters with no records return an empty page with total 0.
Composite temporal identifiers are not accepted by this operational endpoint.

Pagination uses the shared defaults (`page=1`, `pageSize=25`), maximum page size
100, positive safe integers, overflow checks, and structured validation errors.
Filters are bound parameters in both the MySQL count and page queries. Data rows
use `LIMIT ? OFFSET ?`, defaulting to `Timestamp DESC, AuditLogID DESC` with a unique
tie breaker. Count and page share one read-only repeatable-read snapshot; no full
log is loaded before pagination. Independent requests can observe new records and
shifted offsets. The existing entity/record/time index is preserved; unfiltered
counts and deep offsets can still be costly. No new indexes or SQL changes are made.

Change fields are restricted to the existing structured audit keys `Status`,
`AppointmentDateTime`, `EstimatedDuration`, `CompletionDateTime`, `QuantityOnHand`,
`QuantityUsed`, and `CompletionMode`. SQL projects only these keys, then the server
enforces the same response field boundary. Unavailable/NULL keys are omitted;
an existing payload with no permitted fields becomes `{}`. This is a partial
projection and does not distinguish missing fields from fields cleared to NULL.
Before/after details for action `Rejected` remain NULL because request values may
be unvalidated. The loggers merge their fixed `Procedure` and captured `Error`
fields after request data, so request keys cannot override them. The API projects
only exact, case-sensitive procedure/entity pairs from the reviewed business
inventory, and a small allowlist of exact procedure/error-message pairs into fixed
public codes. Raw errors, procedures outside that inventory, malformed fields and
all other rejected JSON stay suppressed. No extra columns or grants are needed;
the JSON paths are already in the permitted `NewValue` column. The separate
structured diagnostic columns are not newly read or exposed.

For rejected events, What displays a reviewed attempted-operation label, Rejection
status displays `Rejected`, and expanded Details shows a fixed public reason when
available. Missing or withheld information is labeled unavailable; the client does
not infer an operation from the entity or mistake the business action `Reject`
for a failed attempt. Sorting/filtering by action still uses the stored `Action`.
No customer contacts, names, login/session identifiers, free-text descriptions or
reasons, financial values, raw diagnostic messages, request bodies, or arbitrary
JSON properties are returned. Raw evidence remains in the database.

The separate [temporal audit reader](../docs/temporal-audit.md#denormalized-read-interface-and-pagination)
(`sp_ListAuditTrail`) returns successful row-version changes with composite JSON
keys and cursor pagination. It is intentionally not merged with operational log
entries, initial observations, or rejected attempts. This endpoint does not provide
complete temporal history, point-in-time reconstruction, or a full security audit.

### Audit Trail requirements review

Against the professor's requirements supplied for this task, `/api/audit` alone
is insufficient: it reports operational/security events rather than the mirrored
record versions required for the Audit Trail screen. It remains available for
that operational purpose. The new `/api/history` is the separate data foundation
for a future temporal Audit Trail screen; Day 4 does not build that screen.

| Requirement | Existing database evidence and endpoint behavior |
| --- | --- |
| Mirrored core business records | The SQL has 17 `<Table>History` tables preserving original source columns. `/api/history` reads 11 core business histories, not `AuditLog`. |
| Preserved record versions | `HistoryID`, `HistoryVersion`, `HistoryOrigin`, and start/end event links identify observed or changed versions. The endpoint returns versions, including initial snapshots and subsequently deleted records. |
| Validity periods | Each history has nullable `HistoryValidFrom`, nullable `HistoryValidTo`, and required `HistoryRecordedAt`. All are preserved without inventing unknown initial validity. |
| Actor/timestamp | Version opening and closing person IDs and timestamps are returned when stored. Unknown/system person attribution stays NULL. Private SQL login/session details are withheld. |
| Previous/new values | Prior and current history rows provide limited before/after values, linked through actual event IDs. NULL-valued fields remain NULL, so an explicit cleared value is distinguishable from an omitted private field. |
| Search and server pagination | Required entity type, optional complete record key, SQL count and bounded page in one read-only snapshot. |

The inspected `vw_AuditTrail` already denormalizes successful temporal events into
before/after payloads, and `sp_ListAuditTrail` paginates those events. They do not
expose version-validity columns or initial observation rows. Selecting the mirror
tables directly lets this endpoint return both without creating a new view, table,
procedure, or migration. The event view's raw payloads also contain personal data,
so it must not simply be serialized into a web response.

### `GET /api/history`

```bash
curl -i 'http://localhost:3000/api/history?entityType=Repair&recordId=11&page=1&pageSize=25'
# Browse an entity's recorded versions without restricting the record key:
curl -i 'http://localhost:3000/api/history?entityType=Part&page=1&pageSize=25'
# A composite key requires all components, not just its parent estimate ID:
curl -i --get http://localhost:3000/api/history \
  --data-urlencode 'entityType=EstimateLineItem' \
  --data-urlencode 'recordId={"EstimateID":8,"LineNumber":2}'
```

This manager-only resource reuses the verified OIDC identity, resource-specific
snapshot policy check, error, no-store and pagination helpers. Browser-supplied
roles and actors cannot grant access.

`entityType` is required and case-sensitive. Supported entities/record keys are:

| Entity | Record key |
| --- | --- |
| `Customer` | `CustomerID` |
| `Vehicle` | `VehicleID` |
| `Technician` | `TechnicianID` |
| `Part` | `PartID` |
| `ServiceAppointment` | `AppointmentID` |
| `Repair` | `RepairID` |
| `RepairEstimate` | `EstimateID` |
| `EstimateLineItem` | `{EstimateID, LineNumber}` |
| `Invoice` | `InvoiceID` |
| `InvoiceLineItem` | `InvoiceLineItemID` |
| `PartsUsage` | `PartsUsageID` |

`recordId` is optional. Single-column keys accept a positive SQL INT up to
`2147483647` or a JSON object containing exactly that key and a numeric value.
Composite keys require the complete JSON object with no extra fields. IDs must
be positive; `LineNumber` accepts the signed SQL INT range because the actual
schema has no positivity check on that column. Malformed/duplicate parameters,
unsupported entities, wrong key names/types, excessive input, and incomplete
composite keys return `400 INVALID_HISTORY_FILTER` after identity verification.
Entity names select only fixed, reviewed table/column definitions in
[history-sources.ts](src/lib/server/history-sources.ts); browser input is never
interpolated as a SQL identifier. All record-key values and page bounds are bound
parameters. This registry describes schema and privacy scope, not role permissions.

The success envelope is `records`, `total`, `page`, and `pageSize`. The existing
defaults are page 1/size 25, with maximum size 100 and safe-integer/overflow checks.
`total` counts **versions**, not operations or distinct business records. A
missing record or page beyond the result set returns an empty array with the
actual total. Record fields are:

| Field | Stored meaning |
| --- | --- |
| `entityType`, `recordId` | Business entity and complete stored primary-key object. |
| `historyId`, `version`, `origin` | Mirrored version ID, per-key version number, and `Snapshot`/`Insert`/`Update` origin. BIGINT values are decimal strings to preserve precision. |
| `actor`, `timestamp` | `{userId}` from `HistoryUserID`, or NULL; timestamp is the stored `HistoryRecordedAt` UTC DATETIME(6) string. For Snapshot this is an observation time, not a fabricated creation event. |
| `validFrom`, `validTo`, `isCurrent` | Stored half-open validity bounds and current-version flag. NULL `validFrom` is unknown; NULL `validTo` means the version has not been closed. |
| `startEventId`, `endEventId` | Available temporal event links as decimal strings, or NULL. No context/session identifiers are returned. |
| `previousVersion` | Prior history ID, version, and validity bounds if an actual event-linked predecessor exists; otherwise NULL. |
| `previousValue`, `newValue` | Privacy-limited predecessor and stored version contents. Initial observations and insertions have no predecessor. SQL NULL column values are preserved in the selected fields. |
| `closure` | NULL while open; otherwise stored closing operation, `HistoryValidTo` timestamp, and closing `{userId}` or NULL. |

The endpoint returns a **version timeline**, not one row per mutation event.
Deletion closes the last version rather than inserting a synthetic empty version:
its contents remain in `newValue`, `isCurrent` becomes false, and
`closure.operation` is `Delete` with the available deleting actor/time. An update
can close an earlier Snapshot without inventing that Snapshot's original actor
or start time. An insertion after deletion has no predecessor even when its
version number continues the old key's sequence. Before/after links use
`previous.HistoryEndEventID = current.HistoryStartEventID`, rather than assuming
version minus one or joining by the current primary key; this preserves evidence
when a key changes. Key filters match the stored key exactly. A search spanning a
rename should consider both keys; the response does not automatically follow an
entire renamed-key lineage.

SQL first counts matching versions, then selects at most `pageSize` history IDs
using the selected safe sort (default `HistoryRecordedAt DESC, HistoryID DESC`). Only that bounded page is joined
to the mirrored rows and their indexed predecessors. All queries use one
read-only repeatable-read transaction. Independent requests can observe later
changes and shifted offsets; entity-wide sorting and deep offsets can still cost
database work. This does not materialize the full history in application memory
or sort the full denormalized UNION view to serve a page.

Privacy projections cover business keys, relevant state/date/quantity fields,
vehicle make/model/year, and repair category/labor hours. The exact projection
is in `history-sources.ts`, checked against the authoritative SQL by focused tests.
Contacts, names, VINs, personal login information, free-text descriptions/reasons,
financial amounts, and arbitrary JSON fields are not selected into payloads or
returned. Customer values therefore show only their record key; other changes
remain redacted. User/security/reference histories are intentionally outside this
endpoint's current scope; they are not missing from the database.

The database supports the described core temporal requirement, with explicit
limits: initial snapshots cannot recover pre-observation values, original actors,
or unknown prior validity; there are no mirrored histories for the three workflow
policy tables; and native account/grant changes are outside the temporal model.
This endpoint does not fabricate those records or claim a complete security audit.
Authenticated reads require the deployment settings and native grants described
above. Current manager grants
on `vw_AuditTrail`/`sp_ListAuditTrail` do not grant `shop_service` direct SELECT on
these history tables. A database owner must review least-privilege access
separately. No grants, procedures, views, histories, triggers, or production SQL
were changed to make the endpoint work.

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

Reads and writes use the same verified OIDC subject mapping. Missing configuration
fails closed. Read authorization is described above; native procedure grants,
`DatabasePrincipal`, `PrincipalDelegation`, `UserRolePolicy`,
`RoleProcedurePermission` and the protected actor-context procedures continue to
authorize writes. The read policy does not replace or weaken any mutation check.
Do not grant internal resolvers/context routines, impersonate native people, use
actor session variables, or add manager role membership as a workaround.

## Task 2 — authenticated workflow actions

### `POST /api/workflow/actions`

This API accepts a verified provider JWT from an explicit bearer client or the
server-managed browser session described above. It creates no issuer/password
store, mints no production tokens, and never treats fictional MySQL demo people
as web identities. Both request paths use the same verifier and user mapping.

Set the four `WORKFLOW_AUTH_*` variables only from your real provider and a reviewed
subject-to-person registration. The issuer and public key endpoint must be HTTPS,
without URL credentials, query strings, or fragments. Verification uses JOSE with
an explicit RS256/ES256 algorithm allowlist, exact issuer and API audience,
required `sub`/`iat`/`exp`, token type `at+jwt`, maximum age 15 minutes, expiration
and not-before checks, and five seconds of clock tolerance. The `at+jwt` header is
required to distinguish this access-token profile from ID tokens. If your provider
does not issue this profile, its integration needs explicit review; do not disable
signature/type/audience checks just to accept a token. The implementation follows
[JOSE verification options](https://github.com/panva/jose/blob/main/docs/jwt/verify/interfaces/JWTVerifyOptions.md),
[trusted remote key resolution](https://github.com/panva/jose/blob/main/docs/jwks/remote/functions/createRemoteJWKSet.md),
and [JWT audience/algorithm guidance](https://www.rfc-editor.org/rfc/rfc8725.html).

The key resolver uses only the configured URL, with a five-second fetch timeout,
30-second refresh cooldown, and five-minute key cache. No token-provided issuer,
`jku`, role, group, `userId`, or actor claim selects keys or grants authority.
Only the signed, verified subject is mapped, within the single configured issuer,
to the server's reviewed person ID. Usernames/emails are not implicit fallback
identifiers. A valid but unmapped subject gets `403`. JWTs are bearer credentials:
the browser holds no tokens or private signing keys. Server sessions hold
encrypted access tokens in Redis; no private provider signing key is stored. The
app does not provide immediate provider-side token revocation/introspection. Short token age, mapping removal,
and current database delegation/permission checks bound continuing access. Treat
tokens as secrets and serve the deployed API over HTTPS.

The JSON request contract is:

```json
{
  "entityType": "Repair",
  "recordId": 11,
  "procedureName": "sp_SetRepairStatus",
  "parameters": { "status": "In Progress" }
}
```

IDs in examples identify request shape, not records installed by this task.
The top-level object accepts only `entityType`, `recordId`, `procedureName`, and
optional `parameters`. IDs must be positive SQL INTs. The procedure is a requested
action, not a permission claim: it must match one of the fixed typed adapters below
and the matching entity. Arbitrary routine/table/column dispatch is forbidden.
Actor IDs, roles, captured prices, and SQL supplied in the body are rejected,
including extra fields inside `parameters` or parts entries.

| Entity | Procedure | Parameters |
| --- | --- | --- |
| `ServiceAppointment` | `sp_SetServiceAppointmentStatus` | `status` (nonblank, max 20), optional `cancellationReason` (NULL or nonblank, max 500) |
| `Repair` | `sp_SetRepairStatus` | `status` (nonblank, max 20) |
| `Repair` | `sp_CompleteRepair` | `technicianId`, optional `parts` (NULL or array of `{partId, qty}`); maximum 100 entries, positive integer IDs/quantities |
| `Repair` | `sp_OverrideRepairCompletion` | `reason` (nonblank, max 500) |
| `RepairEstimate` | `sp_SubmitRepairEstimate` | No parameters |
| `RepairEstimate` | `sp_ExpireRepairEstimate` | No parameters |
| `RepairEstimate` | `sp_DecideRepairEstimate` | `decision` (nonblank, max 20) |
| `RepairEstimate` | `sp_FinalizeRepairEstimate` | No parameters |
| `Invoice` | `sp_FinalizeInvoice` | No parameters |

The adapter registry is an interface/signature boundary, not a hard-coded
workflow-state, transition, or role-permission matrix. Status and decision codes
are checked by the database's existing indicator/workflow policy, and the public
procedure remains authoritative. Duplicate part entries stay intact for the
procedure's validation, aggregation, locking, price capture, and stock deduction.
`technicianId` is a claimed business assignment, not authenticated identity: the
database verifies it against the current assignment and the responsible person.
Generic repair status completion still fails; normal completion and reasoned
manager override retain their dedicated paths and all W1–W4 checks.

Example request without placing the access token in process arguments or printing
it: make `WORKFLOW_ACCESS_TOKEN` available through your local secret process, then
run from `web/` while the app is serving. For nonlocal use, use the HTTPS app URL.

```bash
node --input-type=module - <<'JS'
const token = process.env.WORKFLOW_ACCESS_TOKEN;
if (!token) throw new Error('Supply a real API access token through the environment.');
const response = await fetch('http://localhost:3000/api/workflow/actions', {
  method: 'POST',
  headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ entityType: 'Repair', recordId: 11,
    procedureName: 'sp_SetRepairStatus', parameters: { status: 'In Progress' } }),
});
console.log(response.status, await response.json());
JS
```

The endpoint authenticates before reading/parsing the body or opening MySQL.
Only JSON is accepted, and the streamed body is bounded to 16 KiB regardless of
claimed Content-Length. Cross-site browser requests or a mismatching Origin are
denied; no credentialed CORS is enabled. Session-authenticated writes require an
explicit same-origin Origin. Nonbrowser requests without Origin still require a
valid bearer token. Responses use `no-store`.

Each authorized action opens a **fresh `shop_service` connection**, sets session
autocommit=1, completion_type=0, and UTC, then executes exactly one fixed,
parameterized public `CALL`. The mapped person is supplied in the procedure's
actual actor parameter position, including the distinct repair-completion
signature. The application does not begin/commit its own transaction, set actor
session variables, write context/business tables directly, or call internal
resolvers. Native EXECUTE, exact service `DatabasePrincipal` registration,
`PrincipalDelegation`, current `RoleProcedurePermission`/profile, protected
OperationContext, ownership, and workflow/business checks remain in the database.

Write connections are separate from the existing read pool, with concurrent
write sessions bounded per Node process by `MYSQL_POOL_SIZE`. Budget for both
read-pool and write-session limits across workers/replicas. Setup has a five-second
query timeout; the one CALL has a 30-second timeout. Success closes the fresh
session; failure destroys it, so no user hint or uncertain transaction state can
return to a shared pool. Cleanup errors do not overwrite the known operation
result. No action is automatically retried.

A `200` response contains `status: "completed"`, `entityType`, `recordId`,
`procedureName`, and boolean `warnings`. Here `completed` means the procedure
returned its expected record ID; it is not a fabricated business workflow state.
Nonfatal server warnings retain success with `warnings: true`; raw diagnostics
are not returned. Never replay a completed action just to clear a warning.

| Status | Meaning |
| --- | --- |
| `400` | Invalid request/parameters, invalid indicator or business data. |
| `401` | With configured authentication, missing/invalid/expired/wrong-profile access token; includes a Bearer challenge. |
| `403` | Unmapped person, cross-site request, native EXECUTE/delegation/role/ownership denial, or protected-entry violation. |
| `404` | A required business record no longer exists. |
| `409` | Current lifecycle, schedule, stock, financial-total, lock, or other published conflict. Refresh and resolve before resubmitting. |
| `413` / `415` | Oversized body / non-JSON content type. |
| `500` | Published internal consistency failure, with no internal details exposed. |
| `503` | Missing/unavailable provider setup, unavailable database/capacity, or an unconfirmed mutation outcome. |

Connection loss, timeout, unexpected CALL output, and other unclassified failures
after CALL begins return `WORKFLOW_OUTCOME_UNCONFIRMED`. The database may already
have committed. Refresh/reconcile the record before any resubmission; there is no
idempotency key or exactly-once execution guarantee. Even a numeric conflict is
not an instruction for automatic replay. Public errors contain neither SQL,
credentials, tokens, actor context, server messages, nor grant details.

### Remaining Task 2 setup and validation limits

No real provider endpoints, access-token audience/profile, reviewed subject map,
service credentials, or target records were supplied/configured locally. The
default new POST therefore remains `503 AUTHENTICATION_UNAVAILABLE`; configuring
real issuer/mapping values enables actual verification rather than a hard-coded
successful identity. Review and set the four auth variables through server-only
deployment configuration. Do not use test signing keys, test tokens, sample
subjects, or fixture actor IDs as production authentication.

The documented service example grants only booking, repair completion, and
indicator reading, with limited example delegations. It does not grant all nine
actions. A database owner must independently verify the service registration,
appropriate native EXECUTEs and exact person/operation delegations, and each
person's current permissions, for the actions actually intended. Application
deployment creates no SQL accounts, grants, person records, delegations,
migrations or production data. Missing authority produces a denial, never an
admin/root/person fallback.

Read policy is now implemented, but installed service SELECT grants and real
provider configuration remain deployment prerequisites. No installed database or
external provider was connected during verification.

## Integration and verification

### Reproduce the focused disposable integration suite

Requirements: the recommended Node.js 24 runtime, Python 3, installed MySQL
client/server binaries, Redis 6.2+ (`redis-server`), and OpenSSL. Run from `web/`:

```bash
npm test
npm run test:integration
npm run typecheck
npm run build
npx playwright install chromium  # One-time browser test dependency
npm run test:browser      # Real viewport/metadata rendering; mocked UI transport
```

`MYSQL_BIN`/`MYSQLD_BIN` can select executable files as in the existing Python
harness. `VSM_TEST_NODE` can select the Node executable. `REDIS_SERVER_BIN` can select an
installed Redis executable (it is not a connection URL). The integration runner
does **not** accept a database name, installed socket, production password, or
reset option. It creates a fresh `/tmp/vsm-tests-*` data directory and a unique
`vsm_dev_web_*` schema, starts MySQL with networking disabled, and builds the
unchanged production SQL with the existing contract/assertion gate. It does not
run Python unittest discovery or make Git commits.

The existing private-server bootstrap uses root once on that newly initialized
server, provisions separate fixture admin/developer identities, and immediately
locks root. Administration is used only for isolated fixture setup/inspection and
negative tests. Application calls always use the restricted `shop_service`
identity. Test people receive generated native secrets and the existing native
roles. The fixture service gets the nine transition workflow EXECUTEs, appointment
creation, and the protected audit reader (Manager delegation only), selected
test read grants, a Service principal registration, and delegations matching the
fixture people's current role/procedure policy. It gets no business DML, grant
options, system-table access, or internal helper EXECUTE.

Database secrets and JWT signing keys remain in process environment or memory;
no app `.env.local` is generated or printed. The disposable TLS private key is confined to the private
temporary directory. A local HTTPS test provider supplies discovery, one-time
authorization codes, PKCE validation, authenticated token exchange, JWKS and logout
using ephemeral signing keys. A fresh password-protected Redis server on loopback
holds actual encrypted session records. Its generated password is supplied through
stdin and child environment, never command arguments. No installed Redis is used. TLS certificate verification stays enabled, with a generated test CA trusted
only by the child test process via `NODE_EXTRA_CA_CERTS`. The test does not disable
TLS, install a global CA, create a production issuer, or mint production tokens.
The Node test closes its HTTPS/server/database connections, and the runner stops
MySQL/Redis and removes temporary data and credentials on exit.

### Verification scope and results

| Layer | Verification | Result |
| --- | --- | --- |
| Focused unit tests | Mocked identity or SQL/JWKS transport where documented; real policy and cryptographic tests | **499 passed** |
| Disposable integration | Real MySQL schema/grants/procedures/policy, Redis session store and HTTPS OIDC code flow | **64 passed** |
| Local token verification | Real HTTPS JWKS fetch, trusted test CA, signed JWTs and issuer/audience/time/signature checks | Passed with a local test issuer |
| Fresh database build | Existing 52 SQL assertions and 281-object schema contract | Passed |
| TypeScript / production Webpack build | No database or provider credentials required | Passed |
| External OIDC provider / installed service account | No real settings, subject map or service credentials available | **Not verified** |

Integration tests have **no read-authorization substitute** and no SQL-driver,
stored-procedure or JWT-verifier mock. Route handlers run in process using real
`Request`/`Response` objects; local HTTPS OIDC/JWKS, Redis and MySQL connections are real. This
does not claim external provider login, deployed HTTP/proxy verification, or
provisioned production grants. Unit tests remain separate from those results.

Read coverage includes all role/resource combinations, ignored signed/browser
privilege claims, valid/invalid profiles, actual service registration, technician
assignment/count/page equality with the native view, inactive technicians, role
changes with a previously issued token, native profile/history SELECT revocation,
metadata role/procedure/delegation filtering, all 11 mirrored histories,
Snapshot unknowns, before/after validity, deletion/key reuse, scalar/composite
filters, ordering ties, LIMIT/OFFSET, exact totals, empty pages, invalid input,
privacy projections, and database login/permission failures. Day 4 adds exact
finalized-invoice sums (drafts, backdating, fractional amounts and empty sums),
metric/status drill-down equality, inclusive/exclusive day boundaries, assigned
filtered totals, strict inventory thresholds including inactive parts, new-list
pagination and Invoice SELECT revocation. Authorization and
data use the same transaction and connection.

Workflow coverage retains every permitted action plus independent native EXECUTE,
delegation, role-entitlement, protected principal, generic-completion and manager
override denials. It verifies stock effects, mandatory reasons, invalid
transitions, unchanged versions on rejection, context cleanup and actual actor/
session/context evidence in audit/history. Appointment creation additionally tests
session-bound creators, ownership, active technicians, UTC time/duration validation,
overlap conflicts, native grant/delegation/entitlement revocation, and returned IDs.
The legacy nine-procedure request allowlist and all production SQL remain unchanged;
creation uses a separate opaque action on the same protected endpoint.

## Validation commands and remaining setup

```bash
npm test                 # Focused unit tests; mocked dependencies documented per file
npm run test:integration  # Fresh isolated MySQL + local HTTPS issuer; production policy
npm run typecheck
npm run build
npm run test:db           # Optional live read-only health test; requires real service config
npm run start
```

The Node test runner alone aliases `server-only` to an empty module. Next.js uses
the real boundary for application builds. The build uses the supported Webpack
compiler. [GitHub Actions](../.github/workflows/database-ci.yml) runs the full Python
database suite followed by `npm ci`, unit/component tests, isolated API/OIDC tests,
the production build, Chromium viewport/metadata regressions, and TypeScript checks. It uses Node.js 24, the pinned MySQL
binaries, and a checksum-verified Redis 7.4.7 executable. No local `.env.local` or
deployment secrets are required. The live read-only `test:db` command is an optional
local check and is not part of CI.

Before deployment, complete the confidential OIDC web-client setup, HTTPS callback/
logout allowlists, Redis/encryption-key configuration, real issuer/JWKS/API audience
and reviewed subject mappings. Confirm the database/socket or TLS connection and have the
database owner verify/provision the restricted service registration, referenced
SELECT columns, public EXECUTEs and exact per-person procedure delegations. Review
the policy matrix and data projections for that deployment. Missing configuration
or grants remain errors or denials, without an administrative fallback. No
production data, schema, native grants or accounts were changed. The Day 4 GUI
is implemented; changes are left uncommitted for review.
