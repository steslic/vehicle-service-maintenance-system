import { readFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:https";
import { createConnection, type Connection, type RowDataPacket } from "mysql2/promise";
import { exportJWK, generateKeyPair, SignJWT, type JWTPayload } from "jose";
import { closeDatabasePool } from "../../src/lib/server/db";
import { closeSessionStore } from "../../src/lib/server/session-store";

let server: Server;
let signingKey: CryptoKey;
export let administrator: Connection;
export let advisor: Connection;
export let manager: Connection;
export let technician: Connection;
export let issuer: string;

export async function startFixture() { return startConfiguredFixture(); }
export async function startBrowserFixture(appUrl:string) { return startConfiguredFixture({appUrl,browserLogin:true}); }
async function startConfiguredFixture({appUrl = "https://app.example.invalid", browserLogin = false}: {appUrl?: string; browserLogin?: boolean} = {}) {
  if (process.env.VSM_WEB_PRIVATE_FIXTURE !== "1"
      || !/^vsm_dev_web_[a-f0-9]{12}$/.test(process.env.MYSQL_DATABASE ?? "")
      || !/^\/tmp\/vsm-tests-[^/]+\/mysql.sock$/.test(process.env.MYSQL_SOCKET_PATH ?? "")) {
    throw new Error("Use the private integration runner; installed databases are refused");
  }
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  signingKey = privateKey;
  process.env.OIDC_APP_URL = appUrl;
  process.env.OIDC_CLIENT_ID = "vsm-private-client";
  process.env.OIDC_CLIENT_SECRET = randomBytes(32).toString("hex");
  const jwk = { ...await exportJWK(publicKey), kid: "private-fixture", alg: "RS256", use: "sig" };
  const codes = new Map<string, { subject: string; challenge: string; nonce: string; mode: string }>();
  server = createServer({ key: readFileSync(process.env.VSM_FIXTURE_TLS_KEY!), cert: readFileSync(process.env.VSM_FIXTURE_TLS_CERT!) }, (request, response) => {
    void (async () => {
      const url = new URL(request.url!, issuer);
      const json = (value: unknown, status = 200) => response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));
      if (url.pathname === "/jwks") { json({ keys: [jwk] }); return; }
      if (url.pathname === "/.well-known/openid-configuration") {
        json({ issuer, authorization_endpoint: issuer + "authorize", token_endpoint: issuer + "token", jwks_uri: issuer + "jwks",
          end_session_endpoint: issuer + "oidc/logout", response_types_supported: ["code"], subject_types_supported: ["public"],
          id_token_signing_alg_values_supported: ["RS256"], token_endpoint_auth_methods_supported: ["client_secret_basic"],
          code_challenge_methods_supported: ["S256"] });
        return;
      }
      if (url.pathname === "/authorize") {
        const params = url.searchParams;
        if(browserLogin && !params.has("fixture_subject")){
          const escape=(value:string)=>value.replaceAll("&","&amp;").replaceAll('"',"&quot;").replaceAll("<","&lt;").replaceAll(">","&gt;");
          const hidden=[...params].map(([key,value])=>`<input type="hidden" name="${escape(key)}" value="${escape(value)}">`).join("");
          response.writeHead(200,{"Content-Type":"text/html"}).end(`<form action="/authorize">${hidden}<label>Test employee<select name="fixture_subject"><option value="advisor">Amy</option><option value="technician">Ben</option><option value="manager">Mike</option></select></label><button>Continue</button></form>`);return;
        }
        if (params.get("client_id") !== process.env.OIDC_CLIENT_ID || params.get("redirect_uri") !== process.env.OIDC_APP_URL + "/api/auth/callback"
            || params.get("response_type") !== "code" || params.get("code_challenge_method") !== "S256"
            || !params.get("nonce") || !params.get("state") || !params.get("code_challenge")) { json({ error: "invalid_request" }, 400); return; }
        const code = randomBytes(32).toString("base64url");
        codes.set(code, { subject: params.get("fixture_subject") ?? "advisor", mode: params.get("fixture_mode") ?? "",
          challenge: params.get("code_challenge")!, nonce: params.get("nonce")! });
        const callback = new URL(params.get("redirect_uri")!);
        callback.searchParams.set("code", code);
        callback.searchParams.set("state", params.get("state")!);
        response.writeHead(302, { Location: callback.href }).end();
        return;
      }
      if (url.pathname === "/token") {
        let body = "";
        for await (const chunk of request) body += chunk;
        const params = new URLSearchParams(body);
        const code = params.get("code") ?? "";
        const grant = codes.get(code);
        codes.delete(code);
        const suppliedAuth = request.headers.authorization ?? "";
        // OAuth client_secret_basic form-encodes each component before Base64.
        const [suppliedClient, suppliedSecret] = Buffer.from(suppliedAuth.slice(6), "base64").toString().split(":")
          .map((value) => decodeURIComponent(value.replace(/\+/g, " ")));
        const failure = !grant ? "unknown_code" : !suppliedAuth ? "missing_client_authentication"
          : suppliedClient !== process.env.OIDC_CLIENT_ID ? "client_id" : suppliedSecret !== process.env.OIDC_CLIENT_SECRET ? "client_secret"
          : !suppliedAuth.startsWith("Basic ") ? "client_authentication"
          : params.get("grant_type") !== "authorization_code" ? "grant_type"
          : params.get("redirect_uri") !== process.env.OIDC_APP_URL + "/api/auth/callback" ? "redirect_uri"
          : createHash("sha256").update(params.get("code_verifier") ?? "").digest("base64url") !== grant.challenge || grant.mode === "wrong_pkce" ? "pkce" : undefined;
        if (failure || !grant) { json({ error: "invalid_grant", error_description: failure }, 400); return; }
        const now = Math.floor(Date.now() / 1000);
        const idToken = await new SignJWT({ sub: grant.subject, iss: issuer, aud: process.env.OIDC_CLIENT_ID, iat: now, exp: now + 300,
          nonce: grant.mode === "wrong_nonce" ? "invalid-nonce" : grant.nonce })
          .setProtectedHeader({ alg: "RS256", typ: "JWT", kid: "private-fixture" }).sign(signingKey);
        const overrides = grant.mode === "invalid_access" ? { aud: "wrong-api" } : grant.mode === "expired_access" ? { exp: now - 60 } : {};
        json({ access_token: await token(grant.subject, overrides), id_token: idToken, token_type: "Bearer", expires_in: 300 });
        return;
      }
      if (url.pathname === "/oidc/logout") {
        if (url.searchParams.get("client_id") !== process.env.OIDC_CLIENT_ID || url.searchParams.get("post_logout_redirect_uri") !== process.env.OIDC_APP_URL + "/signed-out") {
          json({ error: "invalid_request" }, 400); return;
        }
        response.writeHead(302, { Location: process.env.OIDC_APP_URL + "/signed-out" }).end();
        return;
      }
      response.writeHead(503).end();
    })().catch(() => { response.writeHead(503).end(); });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Private HTTPS fixture failed");
  issuer = `https://127.0.0.1:${address.port}/`;
  process.env.WORKFLOW_AUTH_ISSUER = issuer;
  process.env.WORKFLOW_AUTH_AUDIENCE = "private-vsm-api";
  process.env.WORKFLOW_AUTH_JWKS_URL = issuer + "jwks";
  const options = { socketPath: process.env.MYSQL_SOCKET_PATH, database: process.env.MYSQL_DATABASE, dateStrings: true, multipleStatements: false };
  administrator = await createConnection({ ...options, user: "vsm_admin", password: process.env.VSM_FIXTURE_ADMIN_PASSWORD });
  const [people] = await administrator.query<RowDataPacket[]>("SELECT UserID,Username FROM UserAccount WHERE Username IN ('mgr_mike','sa_amy','tech_ben')");
  const peopleByName = Object.fromEntries(people.map(person => [person.Username,person.UserID]));
  if (people.length !== 3 || !['mgr_mike','sa_amy','tech_ben'].every(name => Number.isSafeInteger(peopleByName[name]))) throw new Error('Private employee mappings are incomplete');
  process.env.WORKFLOW_AUTH_SUBJECTS_JSON = JSON.stringify({manager:peopleByName.mgr_mike,advisor:peopleByName.sa_amy,technician:peopleByName.tech_ben});
  if (process.env.VSM_FIXTURE_GUI_SETUP !== "1") await connectNativeFixtureActors();
}

/** Only for native test-record arrangement; the fresh GUI suite first proves
 * its protected reads and booking work without any native person logins. */
export async function connectNativeFixtureActors() {
  const options = { socketPath: process.env.MYSQL_SOCKET_PATH, database: process.env.MYSQL_DATABASE, dateStrings: true, multipleStatements: false };
  advisor = await createConnection({ ...options, user: "sa_amy", password: process.env.VSM_FIXTURE_ADVISOR_PASSWORD });
  manager = await createConnection({ ...options, user: "mgr_mike", password: process.env.VSM_FIXTURE_MANAGER_PASSWORD });
  technician = await createConnection({ ...options, user: "tech_ben", password: process.env.VSM_FIXTURE_TECHNICIAN_PASSWORD });
}

export async function stopFixture() {
  await closeDatabasePool();
  await closeSessionStore();
  await Promise.all([administrator?.end(), advisor?.end(), manager?.end(), technician?.end()]);
  if (server) await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}

export async function token(subject = "advisor", overrides: JWTPayload = {}) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ sub: subject, iss: issuer, aud: "private-vsm-api", iat: now, exp: now + 300, ...overrides })
    .setProtectedHeader({ alg: "RS256", typ: "at+jwt", kid: "private-fixture" }).sign(signingKey);
}

export async function apiRequest(path: string, subject = "advisor", body?: unknown, overrides: JWTPayload = {}) {
  return new Request(`https://app.example.invalid/api/${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { Authorization: `Bearer ${await token(subject, overrides)}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

export async function scalar(sql: string, values: (string | number)[] = []) {
  const [rows] = await administrator.execute<RowDataPacket[]>(sql, values);
  return Object.values(rows[0])[0] as number | string | null;
}

export async function native(sql: string, values: (string | number | null)[], connection = advisor) {
  const [result] = await connection.execute(sql, values);
  if (!Array.isArray(result) || !Array.isArray(result[0])) throw new Error("Fixture procedure returned no record");
  return Object.values(result[0][0])[0] as number;
}

let day = 120;
export async function book(technicianId = 1) {
  day += 1;
  return native("CALL sp_CreateServiceAppointment(1,5,?,NULL,TIMESTAMP(UTC_DATE()+INTERVAL ? DAY,'08:00:00'),'API integration fixture',60)", [technicianId, day]);
}
