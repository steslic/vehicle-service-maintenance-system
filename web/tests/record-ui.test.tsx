import { fixtureGuiCatalog } from "./support/gui-fixtures";
// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MetadataActionForm, RecordFields, RecordDetailApp } from "../src/components/record-detail";
import { AccessProvider } from "../src/components/access-provider";
import type { RecordDetail } from "../src/lib/record-contract";

vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams() }));
const action = { id: "a".repeat(64), label: "Finalize invoice", target: "Finalized", targetLabel: "Catalog final state", confirmation: true, fields: [] };
const detail: RecordDetail = { resource: "invoices", recordId: 5, title: "Invoice", entityType: "Invoice", record: { invoiceId: 5, status: "Draft", totalAmount: "9007199254740993.01" },
  fields: [{ key: "status", label: "Status", kind: "status", options: [{ value: "Draft", label: "Catalog draft" }] }, { key: "totalAmount", label: "Value", kind: "money" }],
  workflow: { availability: "ready", actions: [action] } };
let container: HTMLDivElement; let root: Root;
const fetchMock = vi.fn(); const success = vi.fn(); const expire = vi.fn(); const refresh = vi.fn();
async function settle() { await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); }); }
async function click(text: string) { const button = [...container.querySelectorAll("button")].find(button => button.textContent === text)!; expect(button).toBeTruthy(); await act(async () => button.click()); }
async function mountForm(value = detail) { await act(async () => root.render(<MetadataActionForm detail={value} action={value.workflow.actions[0]} onSuccess={success} onExpire={expire} onRefresh={refresh} />)); }
async function submit() { await act(async () => container.querySelector("form[aria-label]")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))); }
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockResolvedValue(Response.json({ status: "completed", recordId: 5, warnings: false }));
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); vi.resetAllMocks(); });

describe("reusable record fields and action forms", () => {
  it("renders field descriptors, live indicator labels and exact decimals", () => {
    const html = renderToStaticMarkup(<RecordFields detail={detail} />);
    expect(html).toContain("Catalog draft"); expect(html).toContain("9,007,199,254,740,993.01");
  });
  it.each(["Unknown","Northeast","West"])("renders appointment region %s using catalog detail fields",regionName=>{
    const value:RecordDetail={resource:"appointments",recordId:42,title:"Appointment",entityType:"ServiceAppointment",
      record:{appointmentId:42,vehicle:"2024 Honda Civic",status:"Scheduled",regionName},
      fields:fixtureGuiCatalog().screen("appointments").fields,workflow:{availability:"ready",actions:[]}};
    const html=renderToStaticMarkup(<RecordFields detail={value}/>);
    expect(html).toContain(">Region<");expect(html).toContain(regionName);
    expect(html).not.toContain("Region ID");
  });
  it("renders metadata-authored parts usage and empty states in record details",()=>{
    const metadata=fixtureGuiCatalog().repairPartsCollection();
    const value={...detail,collections:[{...metadata,records:[{partNumber:"FILTER-10",partName:"Oil filter",quantityUsed:2,recordedDateTime:"2026-12-06 12:00:00"}],truncated:false}]};
    const html=renderToStaticMarkup(<RecordFields detail={value}/>);
    expect(html).toContain('aria-label="Parts used"');expect(html).toContain("FILTER-10");expect(html).toContain("Oil filter");expect(html).toContain("Quantity used");
    const empty=renderToStaticMarkup(<RecordFields detail={{...value,collections:[{...value.collections[0],records:[]}]}}/>);
    expect(empty).toContain(metadata.emptyLabel);
  });
  it("requires explicit confirmation and sends only an opaque action and validated values", async () => {
    await mountForm(); await submit(); expect(fetchMock).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Confirm finalize invoice");
    await click("Confirm action"); await settle();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [path, options] = fetchMock.mock.calls[0]; expect(path).toBe("/api/workflow/actions");
    expect(options).toMatchObject({ method: "POST", credentials: "same-origin", cache: "no-store" });
    expect(JSON.parse(options.body)).toEqual({ resource: "invoices", recordId: 5, actionId: action.id, expectedStatus: "Draft", parameters: {} });
    expect(options.body).not.toMatch(/procedureName|actorId|userId/); expect(success).toHaveBeenCalledWith(false);
  });
  it("validates required fields before confirmation or a network request", async () => {
    await mountForm({ ...detail, workflow: { availability: "ready", actions: [{ ...action, fields: [{ key: "reason", label: "Reason", kind: "text", required: true, maxLength: 500 }] }] } });
    await submit(); expect(container.textContent).toContain("Enter reason."); expect(fetchMock).not.toHaveBeenCalled();
  });
  it("renders a reusable parts collection from field metadata", async () => {
    fetchMock.mockResolvedValue(Response.json({ records: [{ value: 1, label: "Filter" }], total: 1, page: 1, pageSize: 25 }));
    await mountForm({ ...detail, workflow: { availability: "ready", actions: [{ ...action, fields: [{ key: "parts", label: "Parts used", kind: "parts", required: false, maxItems: 2, items: fixtureGuiCatalog().form("gui_form_parts_item", ["partId", "qty"]) }] }] } });
    await click("Add row"); expect(container.querySelectorAll('input[type="number"]')).toHaveLength(1);
    await submit(); expect(container.textContent).toContain("Enter quantity."); expect(fetchMock.mock.calls.some(([, options]) => options?.method === "POST")).toBe(false);
    await click("Remove row 1"); expect(container.querySelectorAll('input[type="number"]')).toHaveLength(0);
  });
  it("prevents duplicate submissions while a request is pending", async () => {
    let resolve!: (response: Response) => void; fetchMock.mockImplementation(() => new Promise<Response>(done => { resolve = done; }));
    await mountForm(); await submit(); await click("Confirm action"); await click("Applying…");
    expect(fetchMock).toHaveBeenCalledTimes(1); expect(container.textContent).toContain("Keep this page open");
    await act(async () => resolve(Response.json({ status: "completed", recordId: 5 }))); expect(success).toHaveBeenCalledOnce();
  });
  it.each([403, 409, 503])("shows sanitized %s feedback and requires a refresh without replaying", async status => {
    fetchMock.mockResolvedValue(Response.json({ error: { code: "WORKFLOW_OUTCOME_UNCONFIRMED", message: "private SQL sentinel" } }, { status }));
    await mountForm(); await submit(); await click("Confirm action"); await settle();
    expect(container.textContent).not.toContain("private SQL sentinel"); expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(container.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true);
    await click("Refresh record"); expect(refresh).toHaveBeenCalledOnce(); expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it("expires the browser session after a workflow 401", async () => {
    fetchMock.mockResolvedValue(Response.json({ error: { code: "INVALID_SESSION" } }, { status: 401 }));
    await mountForm(); await submit(); await click("Confirm action"); expect(expire).toHaveBeenCalledOnce();
  });
  it("treats transport failure as unconfirmed and never retries automatically", async () => {
    fetchMock.mockRejectedValue(new TypeError("private network sentinel"));
    await mountForm(); await submit(); await click("Confirm action");
    expect(container.textContent).toContain("outcome could not be confirmed"); expect(fetchMock).toHaveBeenCalledTimes(1); expect(success).not.toHaveBeenCalled();
  });
});

describe("detail page refresh and session boundaries", () => {
  it("refetches the record and available actions after successful execution", async () => {
    let updated = false;
    fetchMock.mockImplementation(async (path, options) => path === "/api/auth/session" ? Response.json({ authenticated: true, expiresAt: Math.floor(Date.now()/1000)+300 })
      : options?.method === "POST" ? (updated = true, Response.json({ status: "completed", recordId: 5 }))
      : Response.json(updated ? { ...detail, record: { ...detail.record, status: "Finalized" }, workflow: { availability: "ready", actions: [] } } : detail));
    await act(async () => root.render(<AccessProvider><RecordDetailApp resource="invoices" recordId={5} /></AccessProvider>)); await settle(); await settle();
    const select = container.querySelector<HTMLSelectElement>("#record-action")!;
    await act(async () => { select.value = action.id; select.dispatchEvent(new Event("change", { bubbles: true })); });
    await submit(); await click("Confirm action"); await settle(); await settle();
    expect(container.textContent).toContain("Action completed"); expect(container.textContent).toContain("Finalized");
    expect(container.textContent).toContain("No configured actions"); expect(fetchMock.mock.calls.filter(([path]) => path === "/api/records/invoices/5")).toHaveLength(2);
  });
  it("shows record data with a clear provisioning state when workflow metadata is unavailable", async () => {
    fetchMock.mockImplementation(async path => path === "/api/auth/session" ? Response.json({ authenticated: true, expiresAt: Math.floor(Date.now()/1000)+300 })
      : Response.json({ ...detail, workflow: { availability: "unavailable", actions: [] } }));
    await act(async () => root.render(<AccessProvider><RecordDetailApp resource="invoices" recordId={5} /></AccessProvider>)); await settle(); await settle();
    expect(container.textContent).toContain("Catalog draft"); expect(container.textContent).toContain("review workflow metadata access");
    expect(container.querySelector("#record-action")).toBeNull();
  });
  it("hides data and cancels pending UI work when a session ends, ignoring late success", async () => {
    let authenticated = true; let resolve!: (response: Response) => void; let signal!: AbortSignal;
    fetchMock.mockImplementation(async (path, options) => path === "/api/auth/session" ? Response.json({ authenticated, expiresAt: Math.floor(Date.now()/1000)+300 })
      : options?.method === "POST" ? new Promise<Response>(done => { resolve = done; signal = options.signal; }) : Response.json(detail));
    await act(async () => root.render(<AccessProvider><RecordDetailApp resource="invoices" recordId={5} /></AccessProvider>)); await settle(); await settle();
    const select = container.querySelector<HTMLSelectElement>("#record-action")!;
    await act(async () => { select.value = action.id; select.dispatchEvent(new Event("change", { bubbles: true })); });
    await submit(); await click("Confirm action");
    authenticated = false; await act(async () => window.dispatchEvent(new Event("focus"))); await settle();
    expect(signal.aborted).toBe(true); expect(container.textContent).not.toContain("Catalog draft");
    await act(async () => resolve(Response.json({ status: "completed", recordId: 5 }))); await settle();
    expect(container.textContent).not.toContain("Action completed"); expect(container.textContent).toContain("Sign in to view operations");
  });
});
