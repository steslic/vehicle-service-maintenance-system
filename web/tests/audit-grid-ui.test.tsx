import { fixtureGuiCatalog } from "./support/gui-fixtures";
// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuditGrid, AuditWorkspace, ChangeComparison, HistoryGrid } from "../src/components/audit-workspace";
import { FilterForm } from "../src/components/filter-form";
import { fixtureFilterMetadata } from "./support/filter-metadata-fixtures";
import { AccessProvider } from "../src/components/access-provider";
import type { AuditEvent, HistoryVersion } from "../src/lib/audit-contract";
import { auditedOperations, rejectionReasons } from "../src/lib/audit-rejections";

const navigation = vi.hoisted(() => ({ query: "", push: vi.fn() }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(navigation.query), useRouter: () => ({ push: navigation.push }) }));
const event: AuditEvent = { auditId: 44, actor: { userId: 2 }, action: "Update", timestamp: "2026-12-03 12:00:00", entityType: "Repair", entityId: 11, previousValue: { Status: "Open" }, newValue: { Status: "In Progress" } };
const version: HistoryVersion = { entityType: "Repair", recordId: { RepairID: 11 }, historyId: "9007199254740993", version: "2", origin: "Update", actor: { userId: 2 }, timestamp: "2026-12-03 12:00:00", validFrom: "2026-12-03 12:00:00", validTo: "2026-12-03 13:00:00", isCurrent: false,
  startEventId: "9007199254740994", endEventId: "9007199254740995", previousVersion: { historyId: "1", version: "1", validFrom: null, validTo: "2026-12-03 12:00:00" }, previousValue: { Status: "Open", CompletionDateTime: null }, newValue: { Status: "In Progress", CompletionDateTime: null }, closure: { operation: "Delete", actor: { userId: 1 }, timestamp: "2026-12-03 13:00:00" } };
let container: HTMLDivElement; let root: Root;
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); container = document.createElement("div"); document.body.append(container); root = createRoot(container); navigation.query = ""; });
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); vi.resetAllMocks(); });
const settle = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); }); };

describe("audit and version grids", () => {
  it("renders the current actor name with UserID through the metadata-selected Who column", () => {
    const screen=fixtureGuiCatalog().screen("audit");
    const html=renderToStaticMarkup(<AuditGrid screen={screen} data={{records:[{...event,actor:{userId:2,currentName:"Amy <current>"}}],total:1,page:1,pageSize:25}} params={new URLSearchParams()}/>);
    expect(html).toContain("Amy &lt;current&gt; · User #2");
    expect(html).toContain("Who (current name / UserID)");
    expect(screen.help).toContain("current user records");
    expect(screen.help).toContain("may have changed since the event");
    expect(html).not.toContain("Amy <current>");
  });
  it.each([null,undefined,""])("retains the ID and a readable fallback for unavailable name %s",currentName=>{
    const html=renderToStaticMarkup(<AuditGrid screen={fixtureGuiCatalog().screen("audit")} data={{records:[{...event,actor:{userId:999,currentName}}],total:1,page:1,pageSize:25}} params={new URLSearchParams()}/>);
    expect(html).toContain("Name unavailable · User #999");
  });
  it("renders who/what/when, safe entity links, and before/after values", () => {
    const html = renderToStaticMarkup(<AuditGrid screen={fixtureGuiCatalog().screen("audit")} data={{ records: [event], total: 3, page: 2, pageSize: 1 }} params={new URLSearchParams("entityType=Repair&actorUserId=2&sort=timestamp&direction=asc&page=2&pageSize=1")} />);
    for (const text of ["User #2", "Update", "2026-12-03 12:00:00", "Open", "In Progress", 'href="/repairs/11"', "/history?entityType=Repair", "page=1", 'aria-sort="ascending"']) expect(html).toContain(text);
    expect(html).toContain("actorUserId=2"); expect(html).toContain("Sort by Who");
  });
  it("does not render rejected payloads or arbitrary private keys", () => {
    const html = renderToStaticMarkup(<AuditGrid screen={fixtureGuiCatalog().screen("audit")} data={{ records: [{ ...event, action: "Rejected", actor: null, previousValue: { Status: "private-before" }, newValue: { Status: "private-after" } }], total: 1, page: 1, pageSize: 25 }} params={new URLSearchParams()} />);
    expect(html).toContain("Unknown / not attributed"); expect(html).toContain("Request values and change details are withheld"); expect(html).not.toMatch(/private-before|private-after/);
    const changes = renderToStaticMarkup(<ChangeComparison before={{ Status: "Open" }} after={{ Status: "Closed", Email: "private@example.invalid", Error: "private-driver" }} />);
    expect(changes).not.toMatch(/private@example|private-driver/);
  });
  it.each([
    ["Create", null, { InvoiceID: 17, Quantity: 2 }],
    ["Update", { InvoiceID: 17, Quantity: 2 }, { InvoiceID: 17, Quantity: 3 }],
    ["Delete", { InvoiceID: 17, Quantity: 3 }, null],
  ] as const)("displays safe invoice-line %s values with readable labels", (action, previousValue, newValue) => {
    const html = renderToStaticMarkup(<AuditGrid screen={fixtureGuiCatalog().screen("audit")}
      data={{ records: [{ ...event, entityType: "InvoiceLineItem", action, previousValue, newValue }], total: 1, page: 1, pageSize: 25 }} params={new URLSearchParams()} />);
    container.innerHTML = html;
    const rows = [...container.querySelectorAll("details tbody tr")].map(row => [...row.children].map(cell => cell.textContent));
    expect(rows).toContainEqual(["Invoice ID", previousValue ? "17" : "Not included", newValue ? "17" : "Not included"]);
    expect(rows).toContainEqual(["Quantity", previousValue ? String(previousValue.Quantity) : "Not included", newValue ? String(newValue.Quantity) : "Not included"]);
    expect(html).not.toContain("No approved before/after details");
  });
  it.each([[null, null], [{}, {}], [{ Description: "private prose", UnitPrice: 25 }, { Error: "private driver error" }]])(
    "uses an accurate fallback when a historical entry has no approved details", (before, after) => {
      const html = renderToStaticMarkup(<ChangeComparison before={before} after={after} />);
      expect(html).toContain("No approved before/after details are available for this entry.");
      expect(html).not.toMatch(/private|were published|<table/);
    },
  );
  it("separates the recorded attempted operation, rejection status and reviewed reason", () => {
    const html = renderToStaticMarkup(<AuditGrid screen={fixtureGuiCatalog().screen("audit")} data={{ records: [{ ...event, action: "Rejected", rejection: { operation: "sp_CompleteRepair", reason: "INSUFFICIENT_STOCK" }, previousValue: null, newValue: null }], total: 1, page: 1, pageSize: 25 }} params={new URLSearchParams()} />);
    for (const text of ["Complete repair", "Rejection status", "Rejected", "Insufficient parts inventory."]) expect(html).toContain(text);
    expect(html).not.toContain("sp_CompleteRepair");
  });
  it("does not invent missing metadata or render unknown, mismatched or untrusted rejection descriptions", () => {
    for (const rejection of [undefined, { operation: "private-attempt", reason: "private-error" }, { operation: "sp_CreateCustomer", reason: "INSUFFICIENT_STOCK" }]) {
      const html = renderToStaticMarkup(<AuditGrid screen={fixtureGuiCatalog().screen("audit")} data={{ records: [{ ...event, action: "Rejected", rejection, previousValue: null, newValue: null }], total: 1, page: 1, pageSize: 25 }} params={new URLSearchParams()} />);
      expect(html).toContain("Attempted operation unavailable"); expect(html).toContain("A specific rejection reason is unavailable for this recorded attempt."); expect(html).not.toMatch(/private-attempt|private-error|Insufficient parts inventory/);
    }
  });
  it.each(Object.entries(rejectionReasons))("renders the fixed reviewed reason %s without request values", (reason, definition) => {
    const html = renderToStaticMarkup(<AuditGrid screen={fixtureGuiCatalog().screen("audit")} data={{records:[{
      ...event, action:"Rejected", entityType:auditedOperations[definition.operation][0],
      rejection:{operation:definition.operation,reason},previousValue:{Status:"private-before"},newValue:{Error:"private-error"},
    }],total:1,page:1,pageSize:25}} params={new URLSearchParams()} />);
    container.innerHTML=html;
    expect(container.textContent).toContain(`Reason: ${definition.label}`);
    expect(container.textContent).not.toMatch(/private-|Not available for publication|A specific rejection reason is unavailable/);
  });
  it("keeps a business Reject action distinct from a rejected attempt", () => {
    const html = renderToStaticMarkup(<AuditGrid screen={fixtureGuiCatalog().screen("audit")} data={{ records: [{ ...event, action: "Reject", rejection: { operation: "sp_CompleteRepair", reason: "INSUFFICIENT_STOCK" } }], total: 1, page: 1, pageSize: 25 }} params={new URLSearchParams()} />);
    expect(html).toContain("Reject"); expect(html).not.toContain("Complete repair"); expect(html).not.toContain("Insufficient parts inventory");
  });
  it("preserves exact BIGINT strings, NULLs, version linkage, and deletion attribution", () => {
    const html = renderToStaticMarkup(<HistoryGrid screen={fixtureGuiCatalog().screen("history")} data={{ records: [version], total: 1, page: 1, pageSize: 25 }} params={new URLSearchParams("entityType=Repair&recordId=11")} />);
    for (const text of ["9007199254740993", "9007199254740994", "Previous version 1", "NULL (cleared or unknown)", "Delete", "User #1", "2026-12-03 13:00:00"]) expect(html).toContain(text);
  });
  it("does not invent snapshot actors, prior versions, or validity", () => {
    const html = renderToStaticMarkup(<HistoryGrid screen={fixtureGuiCatalog().screen("history")} data={{ records: [{ ...version, origin: "Snapshot", actor: null, previousVersion: null, previousValue: null, validFrom: null, validTo: null, closure: null }], total: 1, page: 1, pageSize: 25 }} params={new URLSearchParams("entityType=Repair")} />);
    expect(html).toContain("Initial observed snapshot"); expect(html).toContain("Not recorded"); expect(html).toContain("Unknown / not attributed");
  });
  it("resets the page but preserves search and sorting when page size changes", async () => {
    await act(async () => root.render(<AuditGrid screen={fixtureGuiCatalog().screen("audit")} data={{ records: [event], total: 100, page: 3, pageSize: 25 }} params={new URLSearchParams("actorUserId=2&from=2026-12-01&sort=action&direction=desc&page=3")} />));
    const select = container.querySelector("select")!;
    await act(async () => { select.value = "50"; select.dispatchEvent(new Event("change", { bubbles: true })); });
    const url = new URL(navigation.push.mock.calls[0][0], "https://app.example.invalid");
    expect(url.searchParams.get("page")).toBe("1"); expect(url.searchParams.get("pageSize")).toBe("50"); expect(url.searchParams.get("actorUserId")).toBe("2"); expect(url.searchParams.get("sort")).toBe("action");
  });
  it("submits who/what/when search while keeping sort and resetting pagination", async () => {
    await act(async () => root.render(<FilterForm metadata={fixtureFilterMetadata("audit")} params={new URLSearchParams("entityType=Repair&actorUserId=2&action=Update&from=2026-12-01&sort=timestamp&direction=desc&page=9&pageSize=50")} />));
    await act(async () => container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    const url = new URL(navigation.push.mock.calls[0][0], "https://app.example.invalid");
    for (const [key, value] of Object.entries({ entityType: "Repair", actorUserId: "2", action: "Update", from: "2026-12-01", sort: "timestamp", page: "1", pageSize: "50" })) expect(url.searchParams.get(key)).toBe(value);
  });
  it("shows empty results with a filtered first-page link", () => {
    const html = renderToStaticMarkup(<AuditGrid screen={fixtureGuiCatalog().screen("audit")} data={{ records: [], total: 3, page: 99, pageSize: 25 }} params={new URLSearchParams("actorUserId=2")} />);
    expect(html).toContain("No records on this page"); expect(html).toContain("actorUserId=2&amp;page=1");
  });
});

describe("protected audit workspace states", () => {
  it("shows native/read-policy denial without exposing cached event data", async () => {
    vi.stubGlobal("fetch", vi.fn(async path => path === "/api/auth/session" ? Response.json({ authenticated: true, expiresAt: Math.floor(Date.now()/1000)+300 }) : Response.json({ error: { code: "FORBIDDEN", message: "private-native-details" } }, { status: 403 })));
    await act(async () => root.render(<AccessProvider><AuditWorkspace view="audit" /></AccessProvider>)); await settle(); await settle();
    expect(container.textContent).toContain("Access restricted"); expect(container.textContent).toContain("audit/history service read profiles"); expect(container.textContent).not.toContain("private-native-details");
  });
  it("clears the grid on session expiry and does not reload audit data anonymously", async () => {
    let signedIn = true;
    const fetch = vi.fn(async path => path === "/api/auth/session" ? Response.json({ authenticated: signedIn, expiresAt: Math.floor(Date.now()/1000)+300 }) : String(path).startsWith("/api/metadata/filters") ? Response.json(fixtureFilterMetadata("audit")) : String(path).startsWith("/api/metadata/screens") ? Response.json(fixtureGuiCatalog().screen("audit")) : Response.json({ records: [event], total: 1, page: Number(new URL(String(path),"https://app.invalid").searchParams.get("page")), pageSize: Number(new URL(String(path),"https://app.invalid").searchParams.get("pageSize")) })); vi.stubGlobal("fetch", fetch);
    await act(async () => root.render(<AccessProvider><AuditWorkspace view="audit" /></AccessProvider>)); await settle(); await settle();
    expect(container.textContent).toContain("User #2"); const calls = fetch.mock.calls.filter(([path]) => path !== "/api/auth/session").length;
    signedIn = false; await act(async () => window.dispatchEvent(new Event("focus"))); await settle();
    expect(container.textContent).not.toContain("User #2"); expect(container.textContent).toContain("Sign in to view operations"); expect(fetch.mock.calls.filter(([path]) => path !== "/api/auth/session")).toHaveLength(calls);
  });
});
