# Web authentication and configuration

This guide covers the existing browser OIDC flow and its deployment settings.
Start with the [complete fresh-installation guide](installation.md). It owns
account/database creation, matching GUI/ODS configuration and startup order. This
guide owns provider, session-store and authentication settings; existing-database
maintenance is described in [service provisioning](build-accounts.md#separate-service-provisioning).

For a first local login, follow the [Redis/Auth0 walkthrough](installation.md#4-configure-and-start-the-gui-against-the-same-ods)
and its verification checklist. It maps one external provider user to seeded
employee Amy; this guide remains the detailed configuration and security reference.

## Required authentication variables

Use the server environment or private `web/.env.local`; the complete template is
[web/.env.example](../web/.env.example). All nine values below are required for
browser login. An empty subject map is valid configuration but authorizes nobody.

| Variable | Required value / source |
| --- | --- |
| `WORKFLOW_AUTH_ISSUER` | Exact trusted HTTPS issuer from provider discovery, retaining its published trailing slash. |
| `WORKFLOW_AUTH_AUDIENCE` | The registered API Identifier/audience, distinct from the web application's Client ID. |
| `WORKFLOW_AUTH_JWKS_URL` | Reviewed HTTPS `jwks_uri` from that issuer's discovery document. |
| `WORKFLOW_AUTH_SUBJECTS_JSON` | JSON object mapping exact provider `sub` strings, including prefixes, to verified existing integer `UserAccount.UserID` values. |
| `OIDC_CLIENT_ID` | Confidential/Regular Web Application Client ID. |
| `OIDC_CLIENT_SECRET` | That application's private client secret; token exchange uses `client_secret_basic`. |
| `OIDC_APP_URL` | Canonical HTTPS origin only, such as `https://localhost:3000`; no application path, query or fragment. |
| `OIDC_REDIS_URL` | Dedicated authenticated Redis 6.2+ connection URL. Use `rediss://` off loopback; `redis://` is accepted only for localhost/loopback. No query options. |
| `OIDC_SESSION_SECRET` | Unique 32-byte encryption key encoded as exactly 64 hexadecimal characters; share across replicas in one environment. |

Generate the session key with `openssl rand -hex 32` in a private terminal and
store it through your secret-management process. Do not paste secrets into chat,
commit them, expose them through `NEXT_PUBLIC_*`, or put tokens in command arguments.
Use separate Redis credentials and encryption keys for each environment.

Only the signed subject selects a person. Usernames, email addresses, provider
roles/groups and token `userId`/`technicianId` claims do not grant shop authority.
Use setup's verified username-to-ID result or an authorized database lookup;
never assume sample UserIDs. The current database role, active technician profile,
read policy and exact procedure delegations are checked separately at runtime.
See [identity boundaries](reference-and-identity.md#session-identity-and-acting-on-behalf-of-a-person).

## Auth0 setup

1. Create/select the shop API under **Applications → APIs**. Use its Identifier
   for `WORKFLOW_AUTH_AUDIENCE`, select RS256 signing, and set access-token and
   browser-flow expiration to at most 900 seconds.
2. In that API's **Access Token Settings → JSON Web Token (JWT) Profile**, select
   **RFC 9068**. Its dialect is `rfc9068_profile`, or `rfc9068_profile_authz` when
   provider permissions are included. The default Auth0 profile produces `JWT`
   instead of the required `at+jwt`. See [profile configuration](https://auth0.com/docs/get-started/apis/configure-access-token-profile)
   and [profile differences](https://auth0.com/docs/secure/tokens/access-tokens/access-token-profiles).
3. Create/select a **Regular Web Application**, enable Authorization Code, use
   RS256 ID tokens, and choose **Client Secret (Basic)** in its Credentials tab.
   Store its Client ID/Secret privately. See [Auth0 credential settings](https://auth0.com/docs/get-started/applications/credentials).
4. Enable the intended identity connection, authorize the real users, and map
   their exact subjects to verified database employees. Keep the issuer and JWKS
   configuration consistent with the tenant/custom domain used in discovery.
5. Register the exact callback and logout URLs below. The app requests `openid`
   and the API audience with S256 PKCE, state and nonce. It requests no offline
   access and stores no refresh tokens.
6. Ensure discovery publishes `end_session_endpoint` and allow the post-logout
   redirect. The app supplies `client_id` without an ID-token hint; complete any
   provider logout confirmation. See [Auth0 OIDC logout](https://auth0.com/docs/authenticate/login/logout/log-users-out-of-auth0).

| Provider setting | Local development | Production example; replace the origin |
| --- | --- | --- |
| `OIDC_APP_URL` | `https://localhost:3000` | `https://shop.example.com` |
| Allowed Callback URLs | `https://localhost:3000/api/auth/callback` | `https://shop.example.com/api/auth/callback` |
| Allowed Logout URLs | `https://localhost:3000/signed-out` | `https://shop.example.com/signed-out` |

Use exact allowlists, not wildcards. Do not mix localhost and 127.0.0.1 during
one login. Another provider must support the same confidential client method,
RS256 ID tokens, S256 PKCE, HTTPS discovery/JWKS and OIDC logout. The current
integration sends the `audience` authorization parameter and expects RFC 9068
API tokens. A different resource-selection convention needs a reviewed adapter;
do not relax verification to accommodate it.

## Redis and HTTPS

The Redis account needs `GET`, `GETDEL`, expiring `SET`, and `DEL` on the
`vsm:oidc:v1:*` namespace, plus normal client-handshake commands. Restrict network
access to app instances, use authentication/ACLs, and verify TLS off loopback.
It requires neither Redis administration nor MySQL access. Review its ACLs with
the infrastructure owner. There is no in-memory session fallback.

Redis stores AES-256-GCM encrypted session/transaction records. Key names contain
hashes of the origin and random browser identifiers. Rotating the encryption key
invalidates existing records; unavailable Redis fails session access closed.

Use the authoritative [GUI startup step](installation.md#4-configure-and-start-the-gui-against-the-same-ods)
to start HTTPS development, and trust the local certificate. To use an existing certificate, add
`--experimental-https-cert /absolute/localhost.pem` and
`--experimental-https-key /absolute/localhost-key.pem`. Keep private keys ignored.
Plain `npm run dev` does not enable HTTPS, and Secure cookies still require HTTPS
in development. Node-based local API clients must trust the development CA too;
do not disable certificate verification.

Production terminates HTTPS at a trusted hosting edge/reverse proxy. Preserve
the public scheme/host so the request origin matches `OIDC_APP_URL`. Callback and
logout destinations come from configuration, not arbitrary Host, forwarding or
`returnTo` values. Restart Next.js after environment changes.

## Check configuration and troubleshoot login

The [GUI configuration step](installation.md#4-configure-and-start-the-gui-against-the-same-ods)
owns the development `auth:check` command. For a production-mode configuration
check, run from `web/`:

```bash
npm run auth:check -- --production
```

The checker loads environment files using Next.js' selected mode and working
directory. Inherited variables win, followed by mode-specific `.local`,
`.env.local`, mode-specific `.env`, then `.env`. Test mode omits `.env.local`.
It prints variable names/status and fixed guidance, never values or subjects.
Exit 1 means missing/invalid configuration; exit 0 proves syntax only. It does
not contact the provider, Redis or MySQL, test credentials, or change files.

`AUTHENTICATION_UNAVAILABLE` alone does not identify a provider rejection.
Missing/invalid `OIDC_APP_URL`, for example, fails before discovery, Redis or
database access. Configure all nine variables before diagnosing provider behavior.

| Failure | Checks |
| --- | --- |
| Before provider redirect | Configuration check, exact discovery issuer/JWKS, trusted TLS/network access and Redis credentials/ACLs. |
| Provider rejects authorization | Confidential web app, enabled code grant/identity connection, Client ID, API audience and exact callback registration. |
| Callback fails | Client Secret (Basic), matching origin, HTTPS cookies, shared Redis/encryption key, and an unexpired, unused PKCE/state/nonce transaction. Start Sign In again after an expired callback. |
| API token fails verification | `typ=at+jwt`, allowed RS256/ES256 signature, exact issuer/audience, required `sub`/`iat`/`exp`, and maximum 15-minute age. ID tokens are not API tokens. |
| Signed in but access denied | Subject mapping and current database profile/read policy; for actions, native EXECUTE, role entitlement and exact person/procedure delegation. |
| Logout reports failure | Redis revocation must succeed. If only provider discovery/logout fails, local logout succeeds but the provider session may remain. |

HTML login requests with unavailable authentication setup go to the fixed local
`/auth/error?reason=unavailable` page. API callers retain sanitized errors, and
`/api/auth/session` stays unavailable until required configuration exists. No
error page exposes environment values, upstream errors or missing-secret details.
Database provisioning is not a remedy for missing authentication configuration.

## Session and verification contract

The implementation uses `openid-client` in Node.js App Router handlers:

- `POST /api/auth/login`: exact same-origin POST creates a 10-minute encrypted
  transaction containing state, nonce and PKCE verifier, then redirects to the
  provider. The transaction cookie contains only a random opaque identifier.
- `GET /api/auth/callback`: atomically consumes that transaction with `GETDEL`,
  validates the code exchange and ID token, verifies the access JWT and mapping,
  and requires matching ID/access-token subjects. Successful login revokes the
  old application session, rotates its identifier, and redirects to `/dashboard`.
- `GET /api/auth/session`: returns only authenticated status and session expiry;
  it returns no subject, user ID, role, token or credentials.
- `POST /api/auth/logout`: deletes session and pending transaction, clears cookies,
  then redirects to discovered provider logout and back to `/signed-out`.
  There is no automatic sign-in from that page.

`__Host-vsm-session` and `__Host-vsm-oidc` are HttpOnly, Secure, SameSite=Lax,
Path=/ cookies with no Domain. Their identifiers are 256-bit random values.
Session expiry is the earliest of access-token expiry, `iat + 15 minutes`, and
15 minutes after callback. Redis TTL and encrypted-record expiry are enforced.
There is no sliding expiry, silent refresh, browser token field or localStorage
token storage. Client views abort stale requests, clear old data on identity/
filter/expiry changes, and recheck sessions on focus/page restoration.

Every protected API request re-verifies the access JWT, even with a valid cookie.
JOSE accepts only RS256/ES256 `at+jwt` tokens from the configured HTTPS issuer and
JWKS, checks exact audience, `sub`/`iat`/`exp`, age, expiry and not-before with five
seconds of tolerance. Key fetch timeout is five seconds, refresh cooldown is
30 seconds, and key cache is five minutes. Token-supplied issuers or `jku` never
select keys. Invalid explicit bearer credentials cannot fall back to cookies.
Database permissions are not cached in the session. Provider introspection and
immediate provider-side token revocation are not implemented.

Login/logout and cookie-authenticated mutations require the exact configured
Origin; workflow requests also enforce JSON, body-size and cross-site checks.
SameSite is additional protection, not a replacement for Origin checks. No
credentialed cross-origin API access is enabled. Bearer-only nonbrowser callers
retain the same token verification and database authorization boundaries.

Never log tokens, code verifiers, credentials, Cookie/Authorization/Set-Cookie
headers, or callback query strings; standard callbacks contain authorization
codes. Local logout cannot promise logout from upstream providers/other apps or
revoke independently held bearer tokens. See the [API security contract](web-api.md#authorization-and-errors)
and implementation in [oidc-routes.ts](../web/src/lib/server/oidc-routes.ts),
[session-store.ts](../web/src/lib/server/session-store.ts) and
[workflow-auth.ts](../web/src/lib/server/workflow-auth.ts).
