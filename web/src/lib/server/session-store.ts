import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { EncryptJWT, jwtDecrypt } from "jose";
import { createClient } from "redis";
import { ApiError } from "./api-errors";
import { authenticationUnavailable, checkSessionOrigin, sessionConfiguration } from "./oidc-config";

export const SESSION_COOKIE = "__Host-vsm-session";
export const TRANSACTION_COOKIE = "__Host-vsm-oidc";
export const COOKIE_OPTIONS = { httpOnly: true, secure: true, sameSite: "lax", path: "/" } as const;
export type LoginTransaction = { state: string; nonce: string; verifier: string };
export type ServerSession = { accessToken: string; expiresAt: number; subject: string };
type RecordTypes = { transaction: LoginTransaction; session: ServerSession };
type RedisConnection = ReturnType<typeof createClient>;
const processState = globalThis as typeof globalThis & {
  vsmSessionRedis?: { url: string; client: RedisConnection; ready: Promise<RedisConnection> };
};

async function connection() {
  const { redisUrl } = sessionConfiguration();
  const existing = processState.vsmSessionRedis;
  if (existing?.url === redisUrl && existing.client.isOpen) return existing.ready;
  if (existing?.client.isOpen) existing.client.destroy();
  const client = createClient({ url: redisUrl, socket: { connectTimeout: 3000, reconnectStrategy: false }, disableOfflineQueue: true });
  // Driver errors may contain credentials. Fail closed without logging them.
  client.on("error", () => {});
  const ready = client.connect();
  processState.vsmSessionRedis = { url: redisUrl, client, ready };
  try { return await ready; } catch { delete processState.vsmSessionRedis; authenticationUnavailable(); }
}

function key(kind: keyof RecordTypes, id: string) {
  const { origin } = sessionConfiguration();
  return `vsm:oidc:v1:${createHash("sha256").update(origin).digest("hex")}:${kind}:${createHash("sha256").update(id).digest("hex")}`;
}

export function cookieId(request: Request, name: string): string | undefined {
  const values = (request.headers.get("cookie") ?? "").split(";").map((item) => item.trim()).filter((item) => item.startsWith(`${name}=`));
  if (!values.length) return;
  const id = values[0].slice(name.length + 1);
  if (values.length !== 1 || !/^[A-Za-z0-9_-]{43}$/.test(id)) {
    throw new ApiError(401, "INVALID_SESSION", "Sign in again.");
  }
  return id;
}

export async function saveRecord<K extends keyof RecordTypes>(kind: K, data: RecordTypes[K], ttl: number): Promise<string> {
  const config = sessionConfiguration();
  if (!Number.isSafeInteger(ttl) || ttl < 1 || ttl > 900) throw new ApiError(401, "INVALID_SESSION", "Sign in again.");
  const id = randomBytes(32).toString("base64url");
  const value = await new EncryptJWT({ data, kind }).setProtectedHeader({ alg: "dir", enc: "A256GCM" })
    .setAudience(config.origin).setIssuedAt().setExpirationTime(Math.floor(Date.now() / 1000) + ttl).encrypt(config.secret);
  try {
    const client = await connection();
    await client.withCommandOptions({ abortSignal: AbortSignal.timeout(3000) }).set(key(kind, id), value, { EX: ttl });
    return id;
  } catch { authenticationUnavailable(); }
}

export async function loadRecord<K extends keyof RecordTypes>(kind: K, id: string, consume = false): Promise<RecordTypes[K] | undefined> {
  let value: string | null;
  try {
    const client = (await connection()).withCommandOptions({ abortSignal: AbortSignal.timeout(3000) });
    value = consume ? await client.getDel(key(kind, id)) : await client.get(key(kind, id));
  } catch { authenticationUnavailable(); }
  if (!value) return;
  try {
    const config = sessionConfiguration();
    const { payload } = await jwtDecrypt(value, config.secret, { audience: config.origin, keyManagementAlgorithms: ["dir"], contentEncryptionAlgorithms: ["A256GCM"] });
    if (payload.kind !== kind || !payload.data || typeof payload.data !== "object") return;
    return payload.data as RecordTypes[K];
  } catch { return; }
}

export async function deleteRecord(kind: keyof RecordTypes, id: string | undefined) {
  if (!id) return;
  try { await (await connection()).withCommandOptions({ abortSignal: AbortSignal.timeout(3000) }).del(key(kind, id)); }
  catch { authenticationUnavailable(); }
}

export async function serverSession(request: Request): Promise<ServerSession | undefined> {
  const id = cookieId(request, SESSION_COOKIE);
  if (!id) return;
  checkSessionOrigin(request);
  const session = await loadRecord("session", id);
  if (!session || typeof session.accessToken !== "string" || typeof session.subject !== "string"
      || !Number.isSafeInteger(session.expiresAt) || session.expiresAt <= Math.floor(Date.now() / 1000)) {
    throw new ApiError(401, "SESSION_EXPIRED", "Sign in again.");
  }
  return session;
}

export async function closeSessionStore() {
  const existing = processState.vsmSessionRedis;
  delete processState.vsmSessionRedis;
  if (existing?.client.isOpen) existing.client.destroy();
}
