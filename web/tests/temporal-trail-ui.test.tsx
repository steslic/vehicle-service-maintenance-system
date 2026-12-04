import { fixtureGuiCatalog } from "./support/gui-fixtures";
// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TemporalTrail, TemporalTrailGrid } from "../src/components/temporal-trail";
import { AccessProvider } from "../src/components/access-provider";
import type { TemporalEventPage } from "../src/lib/audit-contract";
import { fixtureFilterMetadata } from "./support/filter-metadata-fixtures";

const navigation = vi.hoisted(() => ({ query: "", push: vi.fn() }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(navigation.query), useRouter: () => ({ push: navigation.push }) }));
const data: TemporalEventPage = { records: [{ eventId: "9007199254740993", entityType: "Repair", recordId: { RepairID: 11 }, operation: "Delete", changedFields: ["Status"],
  actor: { userId: 1 }, timestamp: "2026-12-03 12:00:00.000001", previousValue: { Status: "Open", CompletionDateTime: null }, newValue: null }], pageSize: 1, nextBeforeEventId: "9007199254740993" };
afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); navigation.query = ""; });

describe("temporal cursor UI", () => {
  it("renders exact event IDs, attribution, deletion values and filter-preserving cursor links", () => {
    const html = renderToStaticMarkup(<TemporalTrailGrid screen={fixtureGuiCatalog().screen("audit-trail")} data={data} params={new URLSearchParams("entityType=Repair&actorUserId=1&from=2026-12-01&beforeEventId=9007199254740994")} />);
    for (const text of ["9007199254740993", "User #1", "Delete", "Open", "NULL (cleared or unknown)", "No new row (delete)", "beforeEventId=9007199254740993", "actorUserId=1", 'href="/repairs/11"']) expect(html).toContain(text);
    expect(html).not.toContain("matching records");
    expect(html).not.toContain("Page 1 of");
  });
  it("handles an empty terminal page without inventing totals or an older cursor", () => {
    const html = renderToStaticMarkup(<TemporalTrailGrid screen={fixtureGuiCatalog().screen("audit-trail")} data={{ records: [], pageSize: 25, nextBeforeEventId: null }} params={new URLSearchParams("entityType=Repair&beforeEventId=2")} />);
    expect(html).toContain("No temporal events"); expect(html).toContain("Newest events");
    expect(html).not.toContain("beforeEventId=2"); expect(html).toContain('aria-disabled="true"');
  });
  it("resets the cursor when page size or filters change", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const container = document.createElement("div"); const root = createRoot(container);
    try {
      await act(async () => root.render(<TemporalTrailGrid screen={fixtureGuiCatalog().screen("audit-trail")} data={data} params={new URLSearchParams("entityType=Repair&actorUserId=1&beforeEventId=20")} />));
      await act(async () => { const select = container.querySelector("select")!; select.value = "50"; select.dispatchEvent(new Event("change", { bubbles: true })); });
      const href = new URL(navigation.push.mock.calls[0][0], "https://app.invalid");
      expect(href.searchParams.get("pageSize")).toBe("50"); expect(href.searchParams.get("actorUserId")).toBe("1"); expect(href.searchParams.has("beforeEventId")).toBe(false);
    } finally { await act(async () => root.unmount()); }
  });
  it("shows manager/delegation denial and clears data after session expiration", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const container = document.createElement("div"); const root = createRoot(container); let mode: "allowed" | "denied" | "expired" = "allowed";
    const fetch = vi.fn(async path => path === "/api/auth/session" ? Response.json({ authenticated: mode !== "expired", expiresAt: Math.floor(Date.now()/1000)+300 })
      : String(path).startsWith("/api/metadata/filters") ? Response.json(fixtureFilterMetadata("audit-trail")) : mode === "denied" ? Response.json({ error: { code: "FORBIDDEN", message: "private-delegation" } }, { status: 403 }) : String(path).startsWith("/api/metadata/screens") ? Response.json(fixtureGuiCatalog().screen("audit-trail")) : Response.json({...data,pageSize:Number(new URL(String(path),"https://app.invalid").searchParams.get("pageSize")),nextBeforeEventId:null}));
    vi.stubGlobal("fetch", fetch);
    const settle = async () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    try {
      await act(async () => root.render(<AccessProvider><TemporalTrail /></AccessProvider>)); await settle(); await settle();
      expect(container.textContent).toContain("User #1");
      mode = "denied";
      await act(async () => [...container.querySelectorAll("button")].find(button => button.textContent === "Refresh")!.click()); await settle();
      expect(container.textContent).toContain("Access restricted"); expect(container.textContent).toContain("approved service delegation"); expect(container.textContent).not.toContain("private-delegation"); expect(container.textContent).not.toContain("User #1");
      mode = "expired"; await act(async () => window.dispatchEvent(new Event("focus"))); await settle();
      expect(container.textContent).toContain("Sign in to view operations");
    } finally { await act(async () => root.unmount()); }
  });
});
