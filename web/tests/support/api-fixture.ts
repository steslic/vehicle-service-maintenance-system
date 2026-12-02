import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:https";
import { createConnection, type Connection, type RowDataPacket } from "mysql2/promise";
import { exportJWK, generateKeyPair, SignJWT, type JWTPayload } from "jose";
import { closeDatabasePool } from "../../src/lib/server/db";

let server: Server;
let signingKey: CryptoKey;
export let administrator: Connection;
export let advisor: Connection;
export let manager: Connection;
export let technician: Connection;
export let issuer: string;

export async function startFixture() {
  if (process.env.VSM_WEB_PRIVATE_FIXTURE !== "1"
      || !/^vsm_dev_web_[a-f0-9]{12}$/.test(process.env.MYSQL_DATABASE ?? "")
      || !/^\/tmp\/vsm-tests-[^/]+\/mysql.sock$/.test(process.env.MYSQL_SOCKET_PATH ?? "")) {
    throw new Error("Use the private integration runner; installed databases are refused");
  }
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  signingKey = privateKey;
  const jwk = { ...await exportJWK(publicKey), kid: "private-fixture", alg: "RS256", use: "sig" };
  server = createServer({ key: readFileSync(process.env.VSM_FIXTURE_TLS_KEY!), cert: readFileSync(process.env.VSM_FIXTURE_TLS_CERT!) }, (request, response) => {
    if (request.url !== "/jwks") { response.writeHead(503).end(); return; }
    response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ keys: [jwk] }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Private HTTPS fixture failed");
  issuer = `https://127.0.0.1:${address.port}/`;
  process.env.WORKFLOW_AUTH_ISSUER = issuer;
  process.env.WORKFLOW_AUTH_AUDIENCE = "private-vsm-api";
  process.env.WORKFLOW_AUTH_JWKS_URL = issuer + "jwks";
  process.env.WORKFLOW_AUTH_SUBJECTS_JSON = JSON.stringify({ manager: 1, advisor: 2, technician: 3 });
  const options = { socketPath: process.env.MYSQL_SOCKET_PATH, database: process.env.MYSQL_DATABASE, dateStrings: true, multipleStatements: false };
  administrator = await createConnection({ ...options, user: "vsm_admin", password: process.env.VSM_FIXTURE_ADMIN_PASSWORD });
  advisor = await createConnection({ ...options, user: "sa_amy", password: process.env.VSM_FIXTURE_ADVISOR_PASSWORD });
  manager = await createConnection({ ...options, user: "mgr_mike", password: process.env.VSM_FIXTURE_MANAGER_PASSWORD });
  technician = await createConnection({ ...options, user: "tech_ben", password: process.env.VSM_FIXTURE_TECHNICIAN_PASSWORD });
}

export async function stopFixture() {
  await closeDatabasePool();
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
