// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccessProvider, useAccessSession } from "../src/components/access-provider";
import { useProtectedRead } from "../src/components/read-state";
import { OperationsNav } from "../src/components/operations-nav";
import type { GuiPermissions } from "../src/lib/gui-permissions";

let container: HTMLDivElement;
let root: Root;
let signedIn: boolean;
let expiresAt: number;
let dataStatus: number;
let permissions: GuiPermissions;
const fetchMock = vi.fn();
function Probe() {
  const session = useAccessSession();
  const result = useProtectedRead<{ value: string }>("/api/dashboard", session.authenticated, session.generation, 0, session.expire);
  return <p>{result?.data?.value ?? "No protected data"}</p>;
}
async function settle() { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); }); }
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  signedIn = true; dataStatus = 200; expiresAt = Math.floor(Date.now() / 1000) + 300;
  permissions = {resources:["dashboard","appointments","audit"],maintenance:{}};
  fetchMock.mockImplementation(async (path) => path === "/api/auth/session" ? Response.json({ authenticated: signedIn, expiresAt })
    : path === "/api/auth/permissions" ? Response.json(permissions)
    : dataStatus === 200 ? Response.json({ value: "Authorized dashboard result" }) : Response.json({ error: { code: "INVALID_AUTHENTICATION" } }, { status: dataStatus }));
  vi.stubGlobal("fetch", fetchMock);
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); vi.resetAllMocks(); });
const mount = async () => { await act(async () => root.render(<AccessProvider><Probe /></AccessProvider>)); await settle(); };

describe("browser session lifecycle", () => {
  it("loads authorized data using cookies and offers POST sign-out without exposing tokens", async () => {
    await mount();
    expect(container.textContent).toContain("Signed in");
    expect(container.textContent).toContain("Authorized dashboard result");
    expect(container.querySelector('form[action="/api/auth/logout"]')?.getAttribute("method")).toBe("post");
    expect(container.querySelector("input")).toBeNull();
    const apiCall = fetchMock.mock.calls.find(([path]) => path === "/api/dashboard");
    expect(apiCall?.[1]).toMatchObject({ credentials: "same-origin", cache: "no-store" });
    expect(apiCall?.[1].headers).toBeUndefined();
  });
  it("does not fetch protected data until signed in and uses a provider sign-in form", async () => {
    signedIn = false;
    await mount();
    expect(container.querySelector('form[action="/api/auth/login"]')?.getAttribute("method")).toBe("post");
    expect(fetchMock.mock.calls.every(([path]) => path === "/api/auth/session")).toBe(true);
    expect(container.textContent).not.toContain("Authorized dashboard result");
  });
  it("hides data when the server session ends in another tab and focus rechecks it", async () => {
    await mount();
    expect(container.textContent).toContain("Authorized dashboard result");
    signedIn = false;
    await act(async () => window.dispatchEvent(new Event("focus")));
    await settle();
    expect(container.textContent).not.toContain("Authorized dashboard result");
    expect(container.textContent).toContain("Sign In");
  });
  it("clears data and offers sign-in on a protected API 401", async () => {
    dataStatus = 401;
    await mount();
    expect(container.textContent).toContain("Your session expired. Sign in again.");
    expect(container.textContent).not.toContain("Authorized dashboard result");
    expect(container.textContent).toContain("Sign In");
  });
  it("expires the client view at the server-provided expiry", async () => {
    expiresAt = Math.floor(Date.now() / 1000) - 1;
    await mount(); await settle();
    expect(container.textContent).toContain("Your session expired. Sign in again.");
    expect(container.textContent).not.toContain("Authorized dashboard result");
  });
  it("clears and reloads navigation capabilities after an authority change or sign-out", async () => {
    await act(async()=>root.render(<AccessProvider><OperationsNav view="dashboard"/></AccessProvider>));await settle();await settle();
    expect(container.querySelector('a[href="/audit"]')).not.toBeNull();
    permissions={resources:["appointments","repairs","parts"],maintenance:{}};
    await act(async()=>window.dispatchEvent(new Event("focus")));await settle();await settle();
    expect(container.querySelector('a[href="/audit"]')).toBeNull();
    expect(container.querySelector('a[href="/dashboard"]')).toBeNull();
    expect(container.querySelector('a[href="/repairs"]')).not.toBeNull();
    signedIn=false;
    await act(async()=>window.dispatchEvent(new Event("focus")));await settle();
    expect(container.querySelector('nav[aria-label="Operations"] a')).toBeNull();
  });
});
