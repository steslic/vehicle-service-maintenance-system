import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { jwtDecrypt } from "jose";

const redis = vi.hoisted(() => ({ create: vi.fn(), on: vi.fn(), connect: vi.fn(), isOpen: false, destroy: vi.fn(), withCommandOptions: vi.fn(), set: vi.fn(), get: vi.fn(), getDel: vi.fn(), del: vi.fn() }));
vi.mock("redis", () => ({ createClient: redis.create }));
import { COOKIE_OPTIONS, SESSION_COOKIE, closeSessionStore, cookieId, loadRecord, saveRecord, serverSession } from "../src/lib/server/session-store";
import { oidcConfiguration, sessionConfiguration } from "../src/lib/server/oidc-config";

beforeEach(() => {
  vi.stubEnv("OIDC_APP_URL", "https://app.example.invalid");
  vi.stubEnv("OIDC_REDIS_URL", "redis://127.0.0.1:6379/0");
  vi.stubEnv("OIDC_SESSION_SECRET", "a1".repeat(32));
  redis.create.mockReturnValue(redis);
  redis.connect.mockImplementation(async () => { redis.isOpen = true; return redis; });
  redis.withCommandOptions.mockReturnValue(redis);
  redis.get.mockResolvedValue(null);
  redis.set.mockResolvedValue("OK");
});
afterEach(async () => { await closeSessionStore(); redis.isOpen = false; vi.useRealTimers(); vi.unstubAllEnvs(); vi.resetAllMocks(); });

const request = (cookie: string, options = {}) => new Request("https://app.example.invalid/api/dashboard", { headers: { Cookie: cookie }, ...options });

describe("opaque encrypted server sessions", () => {
  it("encrypts tokens at rest and stores a hash of the browser identifier with a bounded TTL", async () => {
    const data = { accessToken: "sensitive-sentinel-token", subject: "provider-user", expiresAt: Math.floor(Date.now()/1000) + 60 };
    const id = await saveRecord("session", data, 60);
    expect(id).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const [key, value, options] = redis.set.mock.calls[0];
    expect(key).not.toContain(id);
    expect(value).not.toContain(data.accessToken);
    expect(options).toEqual({ EX: 60 });
    const decrypted = await jwtDecrypt(value, sessionConfiguration().secret, { audience: "https://app.example.invalid" });
    expect(decrypted.payload.data).toEqual(data);
    redis.get.mockResolvedValue(value);
    expect(await serverSession(request(`${SESSION_COOKIE}=${id}`))).toEqual(data);
    expect(COOKIE_OPTIONS).toEqual({ httpOnly: true, secure: true, sameSite: "lax", path: "/" });
  });
  it("consumes login transactions atomically so callbacks cannot be replayed", async () => {
    const id = await saveRecord("transaction", { state: "state", nonce: "nonce", verifier: "verifier" }, 600);
    redis.getDel.mockResolvedValueOnce(redis.set.mock.calls[0][1]).mockResolvedValueOnce(null);
    expect(await loadRecord("transaction", id, true)).toEqual({ state: "state", nonce: "nonce", verifier: "verifier" });
    expect(await loadRecord("transaction", id, true)).toBeUndefined();
    expect(redis.getDel).toHaveBeenCalledTimes(2);
  });
  it("rejects expired encrypted records even if Redis returns them", async () => {
    vi.useFakeTimers();
    const id = await saveRecord("session", { accessToken: "token", subject: "person", expiresAt: Math.floor(Date.now()/1000) + 30 }, 30);
    redis.get.mockResolvedValue(redis.set.mock.calls[0][1]);
    vi.setSystemTime(Date.now() + 31000);
    await expect(serverSession(request(`${SESSION_COOKIE}=${id}`))).rejects.toMatchObject({ status: 401, code: "SESSION_EXPIRED" });
  });
  it("fails closed on forged ciphertext and secret rotation", async () => {
    const id = await saveRecord("session", { accessToken: "token", subject: "person", expiresAt: 1234 }, 60);
    redis.get.mockResolvedValueOnce("forged-ciphertext");
    expect(await loadRecord("session", id)).toBeUndefined();
    redis.get.mockResolvedValueOnce(redis.set.mock.calls[0][1]);
    vi.stubEnv("OIDC_SESSION_SECRET", "b2".repeat(32));
    expect(await loadRecord("session", id)).toBeUndefined();
  });
  it("does not touch Redis for an anonymous request", async () => {
    expect(await serverSession(request("userId=1; role=Manager"))).toBeUndefined();
    expect(redis.create).not.toHaveBeenCalled();
  });
  it.each([`${SESSION_COOKIE}=bad`, `${SESSION_COOKIE}=${"a".repeat(43)}; ${SESSION_COOKIE}=${"b".repeat(43)}`])("rejects malformed or ambiguous session cookies", (cookie) => {
    expect(() => cookieId(request(cookie), SESSION_COOKIE)).toThrow(expect.objectContaining({ status: 401 }));
  });
  it("requires exact Origin on cookie-authenticated mutations", async () => {
    await expect(serverSession(request(`${SESSION_COOKIE}=${"a".repeat(43)}`, { method: "POST" }))).rejects.toMatchObject({ status: 403 });
    expect(redis.create).not.toHaveBeenCalled();
  });
  it("sanitizes Redis failure without using a process-local session fallback", async () => {
    redis.connect.mockRejectedValueOnce(new Error("sentinel Redis password URL"));
    await expect(saveRecord("transaction", { state: "s", nonce: "n", verifier: "v" }, 600)).rejects.toMatchObject({ status: 503, code: "AUTHENTICATION_UNAVAILABLE", message: "Service temporarily unavailable." });
  });
  it.each([0, -1, 901, 1.5])("rejects invalid TTL %s", async (ttl) => {
    await expect(saveRecord("transaction", { state: "s", nonce: "n", verifier: "v" }, ttl)).rejects.toMatchObject({ status: 401 });
  });
});

describe("OIDC/session configuration", () => {
  it.each([
    ["OIDC_APP_URL", "http://localhost:3000"], ["OIDC_APP_URL", "https://app.example.invalid/other"],
    ["OIDC_APP_URL", "https://user:password@app.example.invalid"], ["OIDC_APP_URL", "https://app.example.invalid?redirect=evil"],
    ["OIDC_SESSION_SECRET", ""], ["OIDC_SESSION_SECRET", "short"],
    ["OIDC_REDIS_URL", ""], ["OIDC_REDIS_URL", "redis://remote.example.invalid:6379/0"],
    ["OIDC_REDIS_URL", "redis://127.0.0.1:6379/0?rejectUnauthorized=false"],
  ])("fails closed for invalid %s", (name, value) => {
    vi.stubEnv(name, value);
    expect(() => sessionConfiguration()).toThrow(expect.objectContaining({ status: 503 }));
  });
  it("permits verified TLS for remote Redis and fixes callback/logout URLs", () => {
    vi.stubEnv("OIDC_REDIS_URL", "rediss://default:fixture-secret@redis.example.invalid:6379/0");
    vi.stubEnv("WORKFLOW_AUTH_ISSUER", "https://issuer.example.invalid/");
    vi.stubEnv("WORKFLOW_AUTH_JWKS_URL", "https://issuer.example.invalid/jwks");
    vi.stubEnv("WORKFLOW_AUTH_AUDIENCE", "vsm-api");
    vi.stubEnv("OIDC_CLIENT_ID", "private-client");
    vi.stubEnv("OIDC_CLIENT_SECRET", "test-only-secret");
    expect(oidcConfiguration()).toMatchObject({ callbackUrl: "https://app.example.invalid/api/auth/callback", logoutUrl: "https://app.example.invalid/signed-out" });
  });
});
