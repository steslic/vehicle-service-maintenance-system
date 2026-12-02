import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { errors, generateKeyPair, SignJWT, type JWTPayload } from "jose";

const jwks = vi.hoisted(() => ({ create: vi.fn(), resolve: vi.fn() }));
const database = vi.hoisted(() => ({ createConnection: vi.fn(), query: vi.fn(), execute: vi.fn(), end: vi.fn(), destroy: vi.fn() }));
vi.mock("jose", async (original) => ({ ...await original<typeof import("jose")>(), createRemoteJWKSet: jwks.create }));
vi.mock("mysql2/promise", () => ({ createConnection: database.createConnection }));
import { authenticateWorkflowActor } from "../src/lib/server/workflow-auth";
import { POST } from "../src/app/api/workflow/actions/route";

let rsa: Awaited<ReturnType<typeof generateKeyPair>>;
let other: Awaited<ReturnType<typeof generateKeyPair>>;
let ec: Awaited<ReturnType<typeof generateKeyPair>>;
let sequence = 0;
beforeAll(async () => {
  [rsa, other, ec] = await Promise.all([generateKeyPair("RS256"), generateKeyPair("RS256"), generateKeyPair("ES256")]);
});
beforeEach(() => {
  vi.stubEnv("WORKFLOW_AUTH_ISSUER", "https://issuer.example.invalid/");
  vi.stubEnv("WORKFLOW_AUTH_AUDIENCE", "vehicle-service-api");
  vi.stubEnv("WORKFLOW_AUTH_JWKS_URL", `https://issuer.example.invalid/jwks/${++sequence}`);
  vi.stubEnv("WORKFLOW_AUTH_SUBJECTS_JSON", '{"verified-subject":7}');
  jwks.create.mockReturnValue(jwks.resolve);
  jwks.resolve.mockResolvedValue(rsa.publicKey);
  for (const name of ["MYSQL_HOST", "MYSQL_PORT", "MYSQL_SSL_CA"]) vi.stubEnv(name, "");
  vi.stubEnv("MYSQL_USER", "shop_service");
  vi.stubEnv("MYSQL_PASSWORD", "test-only-not-real");
  vi.stubEnv("MYSQL_DATABASE", "vsm_dev_test");
  vi.stubEnv("MYSQL_SOCKET_PATH", "/tmp/explicit-test.sock");
  database.createConnection.mockResolvedValue(database);
  database.query.mockResolvedValue([[], []]);
  database.execute.mockResolvedValue([[[{ RepairID: 11 }], { warningStatus: 0 }], []]);
  database.end.mockResolvedValue(undefined);
});

describe("verified JWT through the real workflow HTTP handler", () => {
  const action = (signed: string) => new Request("https://app.example.invalid/api/workflow/actions", {
    method: "POST", headers: { Authorization: `Bearer ${signed}`, "Content-Type": "application/json" },
    body: JSON.stringify({ entityType: "Repair", recordId: 11, procedureName: "sp_SetRepairStatus", parameters: { status: "In Progress" } }),
  });

  it("binds the reviewed person to the real handler's CALL despite forged token privilege claims", async () => {
    const response = await POST(action(await token({ userId: 1, role: "Manager" })));
    expect(response.status).toBe(200);
    expect(database.execute.mock.calls[0][1]).toEqual([11, "In Progress", 7]);
  });

  it("rejects a forged signature before opening any SQL connection", async () => {
    expect((await POST(action(await token({}, "at+jwt", other.privateKey)))).status).toBe(401);
    expect(database.createConnection).not.toHaveBeenCalled();
  });

  it("keeps the default deployment closed even when the browser presents a token", async () => {
    vi.stubEnv("WORKFLOW_AUTH_ISSUER", "");
    const response = await POST(action(await token()));
    expect(response.status).toBe(503);
    expect((await response.json()).error.code).toBe("AUTHENTICATION_UNAVAILABLE");
    expect(database.createConnection).not.toHaveBeenCalled();
  });
});
afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); });

const request = (token?: string, headers: Record<string, string> = {}) => new Request("https://app.example.invalid/api/workflow/actions", {
  headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
});
async function token(claims: JWTPayload = {}, typ = "at+jwt", key = rsa.privateKey, alg = "RS256") {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ iss: "https://issuer.example.invalid/", aud: "vehicle-service-api", sub: "verified-subject",
    iat: now, exp: now + 300, ...claims }).setProtectedHeader({ alg, typ, kid: "test-only-key" }).sign(key);
}

describe("real JWT cryptography and trusted subject mapping", () => {
  it("verifies a signed access token and ignores token/browser role and actor claims", async () => {
    const signed = await token({ userId: 1, actorId: 1, role: "Manager", groups: ["administrators"] });
    expect(await authenticateWorkflowActor(request(signed, { "X-User-ID": "1", "X-Role": "Manager" }))).toEqual({ userId: 7 });
    expect(jwks.create).toHaveBeenCalledWith(new URL(process.env.WORKFLOW_AUTH_JWKS_URL!),
      { timeoutDuration: 5000, cooldownDuration: 30000, cacheMaxAge: 300000 });
  });

  it("supports an ES256 signature from the configured key resolver", async () => {
    jwks.resolve.mockResolvedValueOnce(ec.publicKey);
    expect(await authenticateWorkflowActor(request(await token({}, "at+jwt", ec.privateKey, "ES256")))).toEqual({ userId: 7 });
  });

  it("rejects a token signed by a different private key", async () => {
    await expect(authenticateWorkflowActor(request(await token({}, "at+jwt", other.privateKey))))
      .rejects.toMatchObject({ status: 401, code: "INVALID_AUTHENTICATION" });
  });

  it.each([
    { iss: "https://attacker.example.invalid/" }, { aud: "different-api" }, { sub: undefined },
    { exp: undefined }, { iat: undefined }, { sub: "" },
  ])("rejects invalid or missing claims %j", async (claims) => {
    await expect(authenticateWorkflowActor(request(await token(claims))))
      .rejects.toMatchObject({ status: 401, code: "INVALID_AUTHENTICATION" });
  });

  it.each(["expired", "stale", "future", "not-yet-valid"])("rejects a %s token", async (scenario) => {
    const now = Math.floor(Date.now() / 1000);
    const claims = scenario === "expired" ? { exp: now - 60 }
      : scenario === "stale" ? { iat: now - 1000 }
      : scenario === "future" ? { iat: now + 120 } : { nbf: now + 120 };
    await expect(authenticateWorkflowActor(request(await token(claims)))).rejects.toMatchObject({ status: 401 });
  });

  it("rejects an ID-token profile even with a valid signature and matching audience", async () => {
    await expect(authenticateWorkflowActor(request(await token({}, "JWT")))).rejects.toMatchObject({ status: 401 });
  });

  it("rejects a symmetric algorithm rather than treating a public key as an HMAC secret", async () => {
    const now = Math.floor(Date.now() / 1000);
    const signed = await new SignJWT({ iss: "https://issuer.example.invalid/", aud: "vehicle-service-api",
      sub: "verified-subject", iat: now, exp: now + 300 }).setProtectedHeader({ alg: "HS256", typ: "at+jwt" })
      .sign(new Uint8Array(32).fill(1));
    await expect(authenticateWorkflowActor(request(signed))).rejects.toMatchObject({ status: 401 });
  });

  it("denies a cryptographically valid but unmapped subject", async () => {
    await expect(authenticateWorkflowActor(request(await token({ sub: "unmapped-subject", userId: 7 }))))
      .rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });
  });

  it("honors mapping changes without caching a previous person", async () => {
    const signed = await token();
    expect(await authenticateWorkflowActor(request(signed))).toEqual({ userId: 7 });
    vi.stubEnv("WORKFLOW_AUTH_SUBJECTS_JSON", "{}");
    await expect(authenticateWorkflowActor(request(signed))).rejects.toMatchObject({ status: 403 });
  });

  it("does not trust user/role cookies or identity headers", async () => {
    await expect(authenticateWorkflowActor(request(undefined, { Cookie: "userId=7; role=Manager", "X-User-ID": "7" })))
      .rejects.toMatchObject({ status: 401, code: "AUTHENTICATION_REQUIRED" });
    expect(jwks.resolve).not.toHaveBeenCalled();
  });

  it.each(["Basic dXNlcjpwYXNz", "Bearer abc", "Bearer e30.e30.", `Bearer ${"a".repeat(13000)}`])(
    "rejects malformed bearer credentials", async (Authorization) => {
      await expect(authenticateWorkflowActor(request(undefined, { Authorization }))).rejects.toMatchObject({ status: 401 });
    },
  );

  it.each([
    ["WORKFLOW_AUTH_ISSUER", ""], ["WORKFLOW_AUTH_AUDIENCE", ""], ["WORKFLOW_AUTH_JWKS_URL", ""],
    ["WORKFLOW_AUTH_SUBJECTS_JSON", ""], ["WORKFLOW_AUTH_SUBJECTS_JSON", "[]"],
    ["WORKFLOW_AUTH_SUBJECTS_JSON", '{"subject":0}'], ["WORKFLOW_AUTH_SUBJECTS_JSON", '{"subject":"7"}'],
    ["WORKFLOW_AUTH_ISSUER", "http://issuer.example.invalid/"],
    ["WORKFLOW_AUTH_JWKS_URL", "https://user:secret@issuer.example.invalid/jwks"],
  ])("fails closed for invalid server configuration %s", async (name, value) => {
    vi.stubEnv(name, value);
    await expect(authenticateWorkflowActor(request())).rejects.toMatchObject({ status: 503, code: "AUTHENTICATION_UNAVAILABLE" });
    expect(jwks.resolve).not.toHaveBeenCalled();
  });

  it.each([new errors.JWKSTimeout("private timeout"), new errors.JWKSInvalid("private JWKS"),
    new errors.JOSEError("private upstream HTTP failure"), new errors.JWKInvalid("private provider key"), new TypeError("private network error")])(
    "sanitizes an unavailable verification source", async (failure) => {
      jwks.resolve.mockRejectedValueOnce(failure);
      await expect(authenticateWorkflowActor(request(await token())))
        .rejects.toMatchObject({ status: 503, code: "AUTHENTICATION_UNAVAILABLE", message: "Service temporarily unavailable." });
    },
  );
});
