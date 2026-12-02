import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Configuration } from "openid-client";
import { ApiError } from "../src/lib/server/api-errors";
const client = vi.hoisted(() => vi.fn());
const store = vi.hoisted(() => ({ save: vi.fn(), load: vi.fn(), remove: vi.fn(), session: vi.fn() }));
const auth = vi.hoisted(() => ({ authenticate: vi.fn(), verify: vi.fn() }));
vi.mock("../src/lib/server/oidc-client", () => ({ oidcClient: client }));
vi.mock("../src/lib/server/session-store", async (original) => ({
  ...await original<typeof import("../src/lib/server/session-store")>(),
  saveRecord: store.save, loadRecord: store.load, deleteRecord: store.remove, serverSession: store.session,
}));
vi.mock("../src/lib/server/workflow-auth", () => ({ authenticateWorkflowActor: auth.authenticate, verifyWorkflowAccessToken: auth.verify }));
import { login, logout, callback, sessionStatus } from "../src/lib/server/oidc-routes";
import { SESSION_COOKIE, TRANSACTION_COOKIE } from "../src/lib/server/session-store";

const id = "a".repeat(43);
const post = (path: string, headers: Record<string, string> = { Origin: "https://app.example.invalid" }) => new Request(`https://app.example.invalid/api/auth/${path}`, { method: "POST", headers });
function configuration(logoutEndpoint = true) {
  return new Configuration({ issuer: "https://issuer.example.invalid/", authorization_endpoint: "https://issuer.example.invalid/authorize", token_endpoint: "https://issuer.example.invalid/token", jwks_uri: "https://issuer.example.invalid/jwks",
    ...(logoutEndpoint ? { end_session_endpoint: "https://issuer.example.invalid/logout" } : {}) }, "private-client");
}
beforeEach(() => {
  for (const [key, value] of Object.entries({ OIDC_APP_URL: "https://app.example.invalid", OIDC_CLIENT_ID: "private-client", OIDC_CLIENT_SECRET: "test-only-secret",
    OIDC_SESSION_SECRET: "a1".repeat(32), OIDC_REDIS_URL: "redis://127.0.0.1:6379/0", WORKFLOW_AUTH_ISSUER: "https://issuer.example.invalid/",
    WORKFLOW_AUTH_JWKS_URL: "https://issuer.example.invalid/jwks", WORKFLOW_AUTH_AUDIENCE: "vsm-api" })) vi.stubEnv(key, value);
  client.mockResolvedValue(configuration());
  store.save.mockResolvedValue(id);
  store.remove.mockResolvedValue(undefined);
  store.load.mockResolvedValue(undefined);
  store.session.mockResolvedValue(undefined);
  auth.authenticate.mockResolvedValue({ userId: 7 });
});
afterEach(() => { vi.resetAllMocks(); vi.unstubAllEnvs(); });

describe("OIDC route boundaries", () => {
  it("redirects to the configured provider with PKCE and a fixed callback, ignoring returnTo", async () => {
    const response = await login(post("login?returnTo=https://attacker.invalid"));
    expect(response.status).toBe(303);
    const url = new URL(response.headers.get("Location")!);
    expect(url.origin).toBe("https://issuer.example.invalid");
    expect(url.searchParams.get("redirect_uri")).toBe("https://app.example.invalid/api/auth/callback");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.has("code_verifier")).toBe(false);
    expect(url.searchParams.has("client_secret")).toBe(false);
    expect(store.save).toHaveBeenCalledWith("transaction", expect.objectContaining({ state: url.searchParams.get("state"), nonce: url.searchParams.get("nonce"), verifier: expect.any(String) }), 600);
    const cookies = response.headers.getSetCookie().join(";");
    expect(cookies).toContain(`${TRANSACTION_COOKIE}=${id}`);
    expect(cookies).toContain("HttpOnly"); expect(cookies).toContain("Secure"); expect(cookies).toMatch(/SameSite=lax/i);
  });
  it.each<Record<string, string>>([{}, { Origin: "null" }, { Origin: "https://evil.invalid" }, { Origin: "https://app.example.invalid", "Sec-Fetch-Site": "cross-site" }])("rejects cross-site login and logout requests %j", async (headers) => {
    for (const handler of [login, logout]) expect((await handler(post("request", headers))).status).toBe(403);
    expect(store.save).not.toHaveBeenCalled(); expect(store.remove).not.toHaveBeenCalled(); expect(client).not.toHaveBeenCalled();
  });
  it("rejects GET login/logout so link prefetch cannot create or end sessions", async () => {
    expect((await login(new Request("https://app.example.invalid/api/auth/login"))).status).toBe(403);
    expect((await logout(new Request("https://app.example.invalid/api/auth/logout"))).status).toBe(403);
  });
  it("fails closed with sanitized unavailable provider configuration", async () => {
    vi.stubEnv("OIDC_CLIENT_SECRET", "");
    const response = await login(post("login"));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: { code: "AUTHENTICATION_UNAVAILABLE", message: "Service temporarily unavailable." } });
  });
  it("shows the browser error page when all setup is missing, without choosing a Host or returnTo redirect", async () => {
    for (const name of ["OIDC_APP_URL", "OIDC_CLIENT_ID", "OIDC_CLIENT_SECRET", "OIDC_REDIS_URL", "OIDC_SESSION_SECRET",
      "WORKFLOW_AUTH_ISSUER", "WORKFLOW_AUTH_AUDIENCE", "WORKFLOW_AUTH_JWKS_URL", "WORKFLOW_AUTH_SUBJECTS_JSON"]) vi.stubEnv(name, "");
    const response = await login(post("login?returnTo=https://attacker.invalid", { Accept: "text/html", Host: "attacker.invalid", Origin: "https://app.example.invalid" }));
    expect(response.status).toBe(303);
    expect(response.headers.get("Location")).toBe("/auth/error?reason=unavailable");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(client).not.toHaveBeenCalled();
    expect(store.save).not.toHaveBeenCalled();
  });
  it("shows the browser error page on provider/Redis unavailability without exposing the cause", async () => {
    store.save.mockRejectedValueOnce(new ApiError(503, "AUTHENTICATION_UNAVAILABLE", "private-secret-sentinel"));
    const response = await login(post("login", { Origin: "https://app.example.invalid", Accept: "text/html,application/xhtml+xml" }));
    expect(response.headers.get("Location")).toBe("/auth/error?reason=unavailable");
    expect(await response.text()).not.toContain("private-secret-sentinel");
    expect(response.headers.getSetCookie()).toEqual([]);
  });
  it("preserves structured 503 responses when the caller refuses HTML", async () => {
    vi.stubEnv("OIDC_CLIENT_SECRET", "");
    const response = await login(post("login", { Origin: "https://app.example.invalid", Accept: "text/html;q=0,application/json" }));
    expect(response.status).toBe(503);
    expect((await response.json()).error.code).toBe("AUTHENTICATION_UNAVAILABLE");
  });
  it("preserves the origin check for browser form submissions", async () => {
    const response = await login(post("login", { Origin: "https://evil.invalid", Accept: "text/html" }));
    expect(response.status).toBe(403);
    expect(response.headers.get("Location")).toBeNull();
    expect(client).not.toHaveBeenCalled();
  });
  it("shows the callback error page if configuration disappears during a browser login", async () => {
    vi.stubEnv("OIDC_APP_URL", "");
    const response = await callback(new Request("https://app.example.invalid/api/auth/callback?code=private-code", { headers: { Accept: "text/html" } }));
    expect(response.status).toBe(303);
    expect(response.headers.get("Location")).toBe("/auth/error?reason=unavailable");
    expect(store.load).not.toHaveBeenCalled();
  });
  it("rejects an expired transaction before exchanging a code", async () => {
    const response = await callback(new Request("https://app.example.invalid/api/auth/callback?code=old&state=old", { headers: { Cookie: `${TRANSACTION_COOKIE}=${id}` } }));
    expect(response.headers.get("Location")).toContain("reason=sign_in_failed");
    expect(store.load).toHaveBeenCalledWith("transaction", id, true);
    expect(client).not.toHaveBeenCalled();
    expect(response.headers.getSetCookie().join(";")).toContain("Max-Age=0");
  });
  it.each([false, true])("revokes the application session even when provider logout is unavailable (%s)", async (throws) => {
    if (throws) client.mockRejectedValueOnce(new Error("private provider error"));
    else client.mockResolvedValueOnce(configuration(false));
    const response = await logout(post("logout", { Origin: "https://app.example.invalid", Cookie: `${SESSION_COOKIE}=${id}` }));
    expect(store.remove).toHaveBeenCalledWith("session", id);
    expect(store.remove).toHaveBeenCalledBefore(client);
    expect(response.status).toBe(303);
    expect(response.headers.get("Location")).toBe("https://app.example.invalid/signed-out?provider=unavailable");
    expect(response.headers.getSetCookie().join(";")).toContain("Max-Age=0");
  });
  it("allows local logout if provider client settings have been removed", async () => {
    vi.stubEnv("OIDC_CLIENT_SECRET", "");
    const response = await logout(post("logout", { Origin: "https://app.example.invalid", Cookie: `${SESSION_COOKIE}=${id}` }));
    expect(store.remove).toHaveBeenCalledWith("session", id);
    expect(response.headers.get("Location")).toBe("https://app.example.invalid/signed-out?provider=unavailable");
    expect(response.headers.getSetCookie().join(";")).toContain("Max-Age=0");
  });
  it("returns only session status and expiry to the browser", async () => {
    store.session.mockResolvedValue({ accessToken: "sensitive-sentinel", subject: "private-subject", expiresAt: 12345 });
    const response = await sessionStatus(new Request("https://app.example.invalid/api/auth/session"));
    expect(await response.json()).toEqual({ authenticated: true, expiresAt: 12345 });
    expect(auth.authenticate).toHaveBeenCalledOnce();
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });
  it("does not authenticate an anonymous request and returns 401 for an invalid token", async () => {
    expect(await (await sessionStatus(new Request("https://app.example.invalid/api/auth/session"))).json()).toEqual({ authenticated: false });
    expect(auth.authenticate).not.toHaveBeenCalled();
    store.session.mockResolvedValue({ accessToken: "bad", subject: "person", expiresAt: 12345 });
    auth.authenticate.mockRejectedValueOnce(new ApiError(401, "INVALID_AUTHENTICATION", "Sign in again."));
    expect((await sessionStatus(new Request("https://app.example.invalid/api/auth/session"))).status).toBe(401);
  });
});
