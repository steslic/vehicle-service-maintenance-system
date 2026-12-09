# Operational GUI and application service

Next.js App Router, React, TypeScript and Tailwind CSS provide the operational
workspace. Protected Node.js API routes use the existing MySQL service and stored
procedures. Sign In / Sign Out use OIDC Authorization Code with S256 PKCE and
encrypted server-side Redis sessions; users do not paste tokens into the GUI.

## Features

| Screen | Route | Behavior |
| --- | --- | --- |
| Dashboard | `/dashboard?date=YYYY-MM-DD` | Select a UTC report day; daily appointments, repairs/completions, finalized invoice value, low inventory and catalog status breakdowns (including zeros) open filtered lists. |
| Operational lists | `/appointments`, `/repairs`, `/parts`, `/invoices` | Authorized filters, sorting, paged virtual grids and record-detail links. |
| Record details | `/<resource>/<recordId>` | Metadata-driven fields and eligible status actions; parts are read-only. |
| New appointment | `/appointments/new` | Paged customer/vehicle/technician dropdowns, user-entered details, validation and confirmation. |
| Operational log | `/audit` | Manager-only events and safely published rejected-attempt summaries. |
| Record history | `/history` | Manager-only versions, snapshots, validity and before/after values. |
| Temporal trail | `/audit-trail` | Manager-only successful changes with EventID cursor navigation. |

`/` redirects to `/dashboard`. Technicians use their assigned Appointments/Repairs
and authorized Parts inventory; the dashboard and financial/audit pages remain
restricted. See the [workspace fields](../docs/gui-operations.md#technician-workspace). Service Advisors and Managers can use
operational screens; audit/history require a Manager. Actions additionally depend
on current workflow state, role entitlement, native EXECUTE and exact delegation.

Screens and validation come from the existing workflow and INDICATOR/VALUE
catalogs. Grids fetch viewport-sized API pages, render visible rows and keep a
bounded cache; they never preload a business table. URL filters/bookmarks, refresh,
loading/empty/error states and responsive layouts are shared components. Writes
require confirmation where appropriate and are never automatically retried.
See [metadata, supported forms and grid behavior](../docs/gui-metadata.md).

## Getting started

Follow the [complete fresh-installation guide](../docs/installation.md) from the
repository root. It is the authoritative sequence for accounts and both database
scopes, GUI/ODS setup, private web configuration, reporting installation, warehouse
refresh and reporting queries. In particular,
[GUI configuration](../docs/installation.md#4-configure-and-start-the-gui-against-the-same-ods)
sets `MYSQL_DATABASE=vsm_dev_operational`, matching the refresh's `ODS_DATABASE`.
It also owns dependency-install, authentication-check and HTTPS startup commands.

Fresh GUI setup builds the ODS and creates its native roles/service itself.
Do not build a demo database first or assume a different schema name avoids
server-wide principal collisions. Existing installations use the separately
approved [maintenance procedure](../docs/gui-metadata.md#existing-database-installation),
not a fresh rebuild. Runtime configuration details remain below; real OIDC/Redis
provider setup is authoritative in the [authentication guide](../docs/web-authentication.md).

## Configuration

[.env.example](.env.example) is the variable template. Keep `.env.local` and private
keys ignored; never commit credentials or use `NEXT_PUBLIC_*` for service secrets.
The application accepts only `MYSQL_USER=shop_service`, with no admin, owner or
native-person fallback.

| MySQL setting | Requirement |
| --- | --- |
| `MYSQL_PASSWORD`, `MYSQL_DATABASE` | Current private service password and the exact installed schema. Select the new name after fresh setup; the template name is not proof of a local database. |
| `MYSQL_SOCKET_PATH` or `MYSQL_HOST` | Choose exactly one transport. Use a confirmed absolute Unix socket for local development. `localhost` as HOST still means TCP. |
| `MYSQL_PORT`, `MYSQL_SSL_CA` | TCP port defaults to 3306. Non-loopback TCP requires a trusted PEM CA with certificate/hostname verification. Leave TCP settings empty for a socket. |
| `MYSQL_POOL_SIZE` | 1–20, default 5 per Node process; budget separately for pooled reads and fresh concurrent writes across replicas. |

For the nine `OIDC_*`/`WORKFLOW_AUTH_*` variables, exact Auth0 settings, callback/
logout URLs, Redis ACLs and HTTPS deployment, follow the
[authentication configuration guide](../docs/web-authentication.md). The API audience
is not the web Client ID; provider subjects must map to verified database employees,
not assumed sample IDs. `auth:check` checks syntax only, not connectivity, credentials
or grants. For production-mode environment selection use
`npm run auth:check -- --production`.

## Architecture and security

The request path is: React components → protected App Router API → verified
OIDC subject/current database read scope → parameterized service queries or an
allowlisted public stored procedure. Database modules are `server-only`; the browser
receives neither MySQL credentials nor access tokens.

Read policy comes from [read-policy.json](src/lib/server/read-policy.json). Current
roles, active technician profiles and Service registration are resolved with the
data/count snapshot; signed role claims and client-selected actor IDs have no
authority. Stored procedures independently enforce native permissions, exact
person/procedure delegation, protected actor context and business rules.

Screen definitions cannot expand fixed SQL/privacy projections or select arbitrary
procedures. HttpOnly/Secure/SameSite cookies contain opaque identifiers; Redis
holds encrypted tokens. Origin checks protect cookie writes. Secret/header/callback
logging must be redacted. Missing configuration and authorization fail closed.

The [API reference](../docs/web-api.md) covers all endpoints, filters, pagination,
response fields, roles and errors. In particular:

- Daily revenue is **finalized invoice value by InvoiceDate**, not cash receipts;
  no currency or accounting policy is invented.
- AuditLog, record versions and successful temporal events remain separate, with
  reviewed privacy projections and unknown attribution preserved.
- The temporal API calls only the protected audit wrapper; its Manager delegation
  does not grant unrestricted history access.
- A timeout or lost mutation response may follow a committed operation. Refresh
  and reconcile before resubmission; browser cancellation does not prove rollback.

Authoritative references: [GUI setup/catalog](../docs/gui-metadata.md),
[account/grant boundaries](../docs/build-accounts.md),
[identity/delegation](../docs/reference-and-identity.md),
[protected audit reader](../docs/audit-reader-service-design.md), and
[native procedure/error contracts](../docs/procedure-operations.md).

## Development and testing

Run npm commands from `web/`. Disposable integration tests need Python 3, MySQL
client/server binaries, Redis and OpenSSL. Browser tests need Playwright Chromium.
On a clean checkout, build before checking TypeScript to generate Next route types.

| Command | Scope |
| --- | --- |
| `npm test` | Unit/component tests; mocks are identified in test files. |
| `npm run test:integration` | Real disposable MySQL/Redis/HTTPS OIDC tests of the wider existing API. |
| `npm run test:gui-setup` | The production fresh-setup command followed by GUI readiness and authorized/unauthorized API operations with the exact reviewed procedure/delegation policy. |
| `npm run build`, then `npm run test:audit` | Real browser INSERT/UPDATE/state-transition audit of Amy, Ben and Mike against a fresh disposable GUI database, private Redis/OIDC and the production HTTPS app. No application APIs are mocked. |
| `npm run build`, then `npm run test:dashboard` | Real browser dashboard → selected-day metric → separate bounded grid requests → ODS record, plus empty and unauthorized states on a fresh GUI setup. Inspects actual SQL LIMITs; no application APIs are mocked. |
| `npm run build` | Production Webpack build; no live database/provider credentials required. |
| `npm run typecheck` | TypeScript, including generated routes. |
| `npx playwright install chromium`, then `npm run test:browser` | Real browser rendering/scrolling tests with mocked UI transport and deployment settings blanked. |
| `npm run test:db` | Optional **live, read-only** connectivity check using the configured service and `.env.local`; not a schema/authorization audit. |

The integration runners accept executable overrides `MYSQL_BIN`, `MYSQLD_BIN`,
`REDIS_SERVER_BIN` and `VSM_TEST_NODE`, not an installed socket/database or production
credentials. They create and clean up private services and ephemeral credentials.
Tests verify local protocol behavior, not an external provider or deployed proxy.
Browser suites support `VSM_BROWSER_CHANNEL=chrome` to use installed Chrome instead
of Playwright Chromium. See the [daily dashboard report](../docs/dashboard-drilldowns.md)
for metric rules and verification. The workflow audit's detailed matrix is written to
`test-results/workflow-audit.json` and `.csv`. The private MySQL CALL log is deleted
with its server. See the [audit report](../docs/workflow-audit.md) for scope and limits.
See [database tests and CI](../README.md#tests-and-ci), the
[integration runner](tests/support/run_mysql_integration.py) and
[CI workflow](../.github/workflows/database-ci.yml) for full coverage and tooling.

## Deployment

Deploy a Node server behind trusted HTTPS; this application is not an Edge or
static-export service. From `web/`:

```bash
npm ci
npm run build
npm run typecheck
npm run auth:check -- --production
npm run start
```

Provide private runtime MySQL/OIDC/Redis configuration, preserve the canonical
external origin at the proxy, and register exact callback/logout URLs. Replicas
must share the environment's Redis store/encryption key. Size both read and write
connection capacity for all workers. The running web app never provisions database
accounts, grants or delegations; use the reviewed setup/maintenance tools first.

## Troubleshooting

`npm run dev` uses Webpack, matching the production build, to avoid a Turbopack
hot-reload loop observed in local development. Start the authenticated GUI with
`npm run dev -- --experimental-https` and open `https://localhost:3000`.

| Symptom | First checks |
| --- | --- |
| Authentication unavailable / no provider redirect | Run `auth:check`, verify all nine auth variables, then provider discovery/TLS and Redis. See [login troubleshooting](../docs/web-authentication.md#check-configuration-and-troubleshoot-login). |
| Callback or Secure cookie fails | Trusted HTTPS, identical origin throughout, exact provider allowlists, correct Client Secret (Basic), unexpired PKCE state and shared session settings. |
| Access restricted | Current employee role/profile, subject mapping and resource policy. A Technician's dashboard denial is expected; use Appointments. Action access also needs exact delegation/EXECUTE. |
| Screen configuration unavailable | GUI catalog rows and approved catalog column reads. Fresh setup installs them; existing databases require the reviewed maintenance path. Do not replace metadata with hardcoded forms. |
| Unable to load / database unavailable | Selected schema/socket or verified TCP TLS, existing service password, Service registration, grants and pool capacity. Health proves connectivity only. |
| Appointment/action unavailable | Current state, read scope, native EXECUTE, entitlement and exact employee delegation; dropdowns also need their lookup profile. |
| Rejected reason unavailable | The reason was absent or not in the safe publication allowlist; do not expose raw errors/request values. See [audit publication](../docs/web-api.md#operational-auditlog). |
| Mutation result unconfirmed | Inspect current records/audit evidence before another attempt; never automatically replay it. |
| Fresh setup refuses the target | Existing database/project principals or missing setup authority; inspect the reported stage. Do not reset/repoint the current installation to bypass the refusal. |

## Project map

| Location | Responsibility |
| --- | --- |
| [src/app](src/app) | Pages and [API route handlers](src/app/api). |
| [src/components](src/components) | Shared session, metadata form, filter, detail and virtual-grid UI. |
| [src/lib/server](src/lib/server) | Authentication/session store, read policy/snapshots, fixed SQL projections and workflow adapters. |
| [src/lib](src/lib) | Shared public DTOs, validation and client helpers. |
| [tests](tests), [e2e](e2e) | Unit/integration fixtures and browser regressions. |
| [GUI guide](../docs/gui-metadata.md) | Automated database setup, supported forms, catalog rules and viewport behavior. |
| [Authentication guide](../docs/web-authentication.md) | Provider/environment setup, secure sessions and login troubleshooting. |
| [API reference](../docs/web-api.md) | Endpoint index, response contracts, revenue and audit semantics. |

Create/Edit actions, the shared sidebar and compatible resource routes are documented in the
[operational GUI guide](../docs/gui-operations.md), including exact procedures,
permissions, financial locks and deployment limits.
