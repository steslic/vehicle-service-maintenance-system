// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FilterForm, MetadataFilters } from "../src/components/filter-form";
import { AccessProvider } from "../src/components/access-provider";
import { fixtureFilterMetadata } from "./support/filter-metadata-fixtures";

const navigation = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: navigation.push }) }));
let container: HTMLDivElement; let root: Root;
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); container = document.createElement("div"); document.body.append(container); root = createRoot(container); });
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); vi.resetAllMocks(); });
const settle = async () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
const submit = async () => act(async () => { container.querySelector("form[aria-label]")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });

describe("metadata-driven filter controls", () => {
  it("reuses the catalog date control for the dashboard without grid paging parameters", async () => {
    const metadata=fixtureFilterMetadata("appointments");metadata.fields=metadata.fields.filter(field=>field.key==="date");
    await act(async()=>root.render(<FilterForm metadata={metadata} params={new URLSearchParams("date=2026-12-02&pageSize=100&sort=status")} path="/dashboard" pagination={false}/>));
    expect(container.querySelector('form[aria-label="dashboard filters"]')).not.toBeNull();
    expect(container.querySelector<HTMLInputElement>('input[name="date"]')!.value).toBe("2026-12-02");
    expect(container.querySelector('select[name="status"]')).toBeNull();
    await submit();expect(navigation.push).toHaveBeenCalledWith("/dashboard?date=2026-12-02");
    expect(container.querySelector('a[href="/dashboard"]')).not.toBeNull();
  });
  it("uses selects for categories and bounded number inputs for known IDs", () => {
    const html = renderToStaticMarkup(<FilterForm metadata={fixtureFilterMetadata("audit")} params={new URLSearchParams("entityType=Repair&actorUserId=3&auditId=44&entityId=11")} />);
    container.innerHTML = html;
    expect(container.querySelector('select[name="entityType"]')).not.toBeNull(); expect(container.querySelector('select[name="action"]')).not.toBeNull();
    for (const name of ["entityId:entityId", "auditId", "actorUserId"]) {
      const input = container.querySelector(`input[name="${name}"]`)!;
      expect(input.getAttribute("type")).toBe("number"); expect(input.getAttribute("min")).toBe("1"); expect(input.getAttribute("max")).toBe("2147483647"); expect(input.getAttribute("step")).toBe("1");
    }
    expect(container.querySelector('input[name="action"]')).toBeNull();
  });
  it("renders one numeric field per composite key and preserves negative signed LineNumber values", async () => {
    await act(async () => root.render(<FilterForm metadata={fixtureFilterMetadata("history")} params={new URLSearchParams({ entityType: "EstimateLineItem", recordId: '{"EstimateID":8,"LineNumber":-1}' })} />));
    const line = container.querySelector<HTMLInputElement>('input[name="recordId:LineNumber"]')!;
    expect(line.type).toBe("number"); expect(line.min).toBe("-2147483648"); expect(line.value).toBe("-1");
    expect(container.querySelector('input[name="recordId"]')).toBeNull();
    await submit(); const url = new URL(navigation.push.mock.calls[0][0], "https://app.invalid");
    expect(JSON.parse(url.searchParams.get("recordId")!)).toEqual({ EstimateID: 8, LineNumber: -1 });
  });
  it("changes key shapes and clears stale IDs when the selected entity changes", async () => {
    await act(async () => root.render(<FilterForm metadata={fixtureFilterMetadata("history")} params={new URLSearchParams("entityType=Repair&recordId=11")} />));
    await act(async () => { const select = container.querySelector<HTMLSelectElement>('select[name="entityType"]')!; select.value = "EstimateLineItem"; select.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(container.querySelector('input[name="recordId:RepairID"]')).toBeNull();
    expect(container.querySelector<HTMLInputElement>('input[name="recordId:EstimateID"]')!.value).toBe("");
    expect(container.querySelector<HTMLInputElement>('input[name="recordId:LineNumber"]')!.value).toBe("");
    await submit(); expect(navigation.push.mock.calls[0][0]).not.toContain("recordId");
  });
  it("requires an explicit actor choice and serializes unknown attribution without a text field", async () => {
    await act(async () => root.render(<FilterForm metadata={fixtureFilterMetadata("audit")} params={new URLSearchParams()} />));
    await act(async () => { const select = container.querySelector<HTMLSelectElement>('select[name="actorUserId:mode"]')!; select.value = "unknown"; select.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(container.querySelector('input[name="actorUserId"]')).toBeNull();
    await submit(); expect(navigation.push.mock.calls[0][0]).toContain("actorUserId=unknown");
    const html = renderToStaticMarkup(<FilterForm metadata={fixtureFilterMetadata("audit-trail")} params={new URLSearchParams()} />);
    expect(html).not.toContain("Unknown / not attributed");
  });
  it("blocks malformed bookmarked keys and stale categories instead of silently changing them", async () => {
    await act(async () => root.render(<FilterForm metadata={fixtureFilterMetadata("history")} params={new URLSearchParams('entityType=Repair&recordId=invalid')} />));
    expect(container.textContent).toContain("record key in this link is invalid"); await submit(); expect(navigation.push).not.toHaveBeenCalled();
    await act(async () => { const select = container.querySelector<HTMLSelectElement>('select[name="actorUserId:mode"]')!; select.value = "unknown"; select.dispatchEvent(new Event("change", { bubbles: true })); });
    await submit(); expect(navigation.push).not.toHaveBeenCalled(); expect(container.textContent).toContain("record key in this link is invalid");
    await act(async () => root.render(<FilterForm key="new" metadata={fixtureFilterMetadata("invoices")} params={new URLSearchParams("status=RemovedCatalogValue")} />));
    expect(container.textContent).toContain("Unavailable selection"); await submit(); expect(navigation.push).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')!.textContent).toContain("valid status");
  });
  it("retries missing metadata and hides controls after sign-out without losing URL filters", async () => {
    let signedIn = true; let available = false;
    const fetch = vi.fn(async path => path === "/api/auth/session" ? Response.json({ authenticated: signedIn, expiresAt: Math.floor(Date.now()/1000)+300 })
      : available ? Response.json(fixtureFilterMetadata("audit")) : Response.json({ error: { code: "FORBIDDEN", message: "private-metadata" } }, { status: 403 }));
    vi.stubGlobal("fetch", fetch);
    await act(async () => root.render(<AccessProvider><MetadataFilters view="audit" params={new URLSearchParams("entityType=Repair&entityId=11")} /></AccessProvider>)); await settle(); await settle();
    expect(container.textContent).toContain("existing filters and results are preserved"); expect(container.textContent).not.toContain("private-metadata");
    available = true;
    await act(async () => [...container.querySelectorAll("button")].find(button => button.textContent === "Retry filter options")!.click()); await settle();
    expect(container.querySelector<HTMLInputElement>('input[name="entityId:entityId"]')!.value).toBe("11");
    signedIn = false; await act(async () => window.dispatchEvent(new Event("focus"))); await settle();
    expect(container.querySelector('select[name="entityType"]')).toBeNull();
  });
});
