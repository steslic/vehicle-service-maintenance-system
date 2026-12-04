// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppointmentCreate, AppointmentCreateLink } from "../src/components/appointment-create";
import { AccessProvider } from "../src/components/access-provider";
import type { AppointmentCreation } from "../src/lib/appointment-creation";

const navigation = vi.hoisted(() => ({ replace: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => navigation }));
const metadata: AppointmentCreation = { resource: "appointments", title: "New appointment", availability: "ready", action: {
  id: "a".repeat(64), label: "Create appointment", target: "Scheduled", targetLabel: "Scheduled", confirmation: true,
  fields: [
    { key: "customerId", label: "Customer", kind: "record", reference: "customers", required: true, min:1,max:2147483647 },
    { key: "vehicleId", label: "Vehicle", kind: "record", reference: "vehicles", dependsOn: "customerId", required: true, min:1,max:2147483647 },
    { key: "technicianId", label: "Assigned technician", kind: "record", reference: "technicians", required: true, min:1,max:2147483647 },
    { key: "appointmentDateTime", label: "Appointment date and time (UTC)", kind: "datetime", required: true, future: true },
    { key: "serviceRequestDescription", label: "Service request", kind: "text", required: true, maxLength: 500 },
    { key: "estimatedDuration", label: "Estimated duration (minutes)", kind: "integer", required: true, min: 1, max: 1440 },
  ],
} };
let container: HTMLDivElement; let root: Root; let signedIn: boolean; let availability: string; let postStatus: number;
const fetch = vi.fn();
const settle = async () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
async function click(text: string) { await act(async () => [...container.querySelectorAll("button")].find(button => button.textContent === text)!.click()); }
async function mount() { await act(async () => root.render(<AccessProvider><AppointmentCreate /></AccessProvider>)); await settle(); await settle(); }
async function enter(name: string, value: string) {
  await act(async () => {
    const input = container.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(`[name="${name}"]`)!;
    const prototype = input.tagName === "SELECT" ? HTMLSelectElement.prototype : input.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true })); input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
async function fill() {
  await enter("customerId", "1"); await settle();
  const values = { vehicleId: "5", technicianId: "2", appointmentDateTime: new Date(Date.now() + 86400000).toISOString().slice(0, 16), serviceRequestDescription: "Brake inspection", estimatedDuration: "60" };
  for (const [name, value] of Object.entries(values)) await enter(name, value);
}
function optionResponse(path: string) {
  const query = new URL(path, "https://localhost").searchParams;
  const resource = query.get("resource");
  const records = resource === "customers" ? [{ value: 1, label: "Alicia (#1)" }, { value: 2, label: "Bob (#2)" }]
    : resource === "technicians" ? [{ value: 2, label: "Active technician (#2)" }]
    : query.get("parentId") === "1" ? [{ value: 5, label: "2022 Honda Civic (#5)" }] : [{ value: 6, label: "2023 Toyota Corolla (#6)" }];
  return Response.json({ records, total: records.length, page: 1, pageSize: 25 });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); signedIn = true; availability = "ready"; postStatus = 200;
  fetch.mockImplementation(async (path, options) => path === "/api/auth/session" ? Response.json({ authenticated: signedIn, expiresAt: Math.floor(Date.now()/1000)+300 })
    : options?.method === "POST" ? postStatus === 200 ? Response.json({ status: "completed", entityType: "ServiceAppointment", recordId: 42, warnings: false }) : Response.json({ error: { code: "WORKFLOW_CONFLICT", message: "private-driver-error" } }, { status: postStatus })
    : String(path).startsWith("/api/appointments/options?") ? optionResponse(String(path)) : Response.json(availability === "ready" ? metadata : { ...metadata, availability: "unavailable", action: null }));
  vi.stubGlobal("fetch", fetch); container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.resetAllMocks(); vi.unstubAllGlobals(); });
const writes = () => fetch.mock.calls.filter(([, options]) => options?.method === "POST");

describe("new appointment GUI", () => {
  it("filters vehicles by customer, clears dependent selection and ignores late responses for a previous customer", async () => {
    let oldResponse: (response: Response) => void = () => {};
    const original = fetch.getMockImplementation()!;
    fetch.mockImplementation((path, options) => String(path).includes("resource=vehicles") && String(path).includes("parentId=1")
      ? new Promise<Response>(resolve => { oldResponse = resolve; }) : original(path, options));
    await mount();
    expect(container.querySelector<HTMLSelectElement>('select[name="vehicleId"]')!.disabled).toBe(true);
    expect(fetch.mock.calls.some(([path]) => String(path).includes("resource=vehicles"))).toBe(false);
    await enter("customerId", "1"); await settle();
    await enter("customerId", "2"); await settle();
    expect(container.querySelector('select[name="vehicleId"]')!.textContent).toContain("Toyota");
    await enter("vehicleId", "6");
    await act(async () => oldResponse(optionResponse("/api/appointments/options?resource=vehicles&parentId=1"))); await settle();
    expect(container.querySelector('select[name="vehicleId"]')!.textContent).not.toContain("Honda");
    await enter("customerId", "1");
    expect(container.querySelector<HTMLSelectElement>('select[name="vehicleId"]')!.value).toBe("");
    expect(container.querySelector('select[name="vehicleId"]')!.textContent).not.toContain("Toyota");
  });
  it("supports searching and paging without losing a selected record, then clears lookup data on sign-out", async () => {
    const original = fetch.getMockImplementation()!;
    fetch.mockImplementation((path, options) => {
      if (!String(path).includes("resource=customers")) return original(path, options);
      const params = new URL(String(path), "https://localhost").searchParams;
      return Response.json({ records: params.get("q") ? [] : params.get("page") === "2" ? [{value:26,label:"Later customer (#26)"}] : [{value:1,label:"Alicia (#1)"}], total: params.get("q") ? 0 : 26, page:Number(params.get("page")), pageSize:25 });
    });
    await mount(); await enter("customerId", "1"); await settle();
    await click("Next customer page"); await settle();
    expect(container.querySelector('select[name="customerId"]')!.textContent).toContain("Later customer");
    expect(container.querySelector<HTMLSelectElement>('select[name="customerId"]')!.value).toBe("1");
    await act(async () => {
      const search = container.querySelector<HTMLInputElement>('#workflow-customerId-search')!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(search,"No match");
      search.dispatchEvent(new Event("input",{bubbles:true}));
    }); await settle();
    expect(fetch.mock.calls.some(([path]) => String(path).includes("page=1") && String(path).includes("q=No+match"))).toBe(true);
    expect(container.textContent).toContain("No matching records.");
    expect(container.querySelector<HTMLSelectElement>('select[name="customerId"]')!.value).toBe("1");
    signedIn = false; await act(async () => window.dispatchEvent(new Event("focus"))); await settle();
    expect(container.textContent).not.toContain("Alicia"); expect(container.querySelector('select[name="customerId"]')).toBeNull();
  });
  it("shows lookup failures with retry and no raw-ID fallback", async () => {
    let denied = true; const original = fetch.getMockImplementation()!;
    fetch.mockImplementation((path, options) => String(path).includes("resource=customers") && denied
      ? Response.json({error:{code:"FORBIDDEN",message:"private-driver-error"}}, {status:403}) : original(path, options));
    await mount(); expect(container.textContent).toContain("Options are unavailable.");
    expect(container.textContent).not.toContain("private-driver-error");
    expect(container.querySelector<HTMLSelectElement>('select[name="customerId"]')!.disabled).toBe(true);
    expect(container.querySelector('input[name="customerId"]')).toBeNull();
    denied = false; await click("Retry customer options"); await settle();
    expect(container.querySelector<HTMLSelectElement>('select[name="customerId"]')!.disabled).toBe(false);
    expect(container.querySelector('select[name="customerId"]')!.textContent).toContain("Alicia");
  });
  it("renders metadata-defined record dropdowns and user-entered duration/time without a creator field", async () => {
    await mount();
    for (const name of ["customerId", "vehicleId", "technicianId"]) { expect(container.querySelector(`select[name="${name}"]`)).not.toBeNull(); expect(container.querySelector(`input[name="${name}"]`)).toBeNull(); }
    expect(container.querySelector<HTMLInputElement>('input[name="estimatedDuration"]')!.type).toBe("number");
    expect(container.querySelector<HTMLInputElement>('input[name="estimatedDuration"]')!.max).toBe("1440");
    expect(container.querySelector<HTMLInputElement>('input[name="appointmentDateTime"]')!.type).toBe("datetime-local");
    expect(container.querySelector("textarea")!.maxLength).toBe(500); expect(container.textContent).toContain("UTC");
    expect(container.querySelector('[name="createdByUserId"]')).toBeNull(); expect(container.textContent).not.toContain("sp_CreateServiceAppointment");
    await click("Review action"); expect(container.querySelectorAll('[role="alert"]').length).toBeGreaterThan(0); expect(writes()).toHaveLength(0);
  });
  it("requires confirmation, sends one request and opens the confirmed created record", async () => {
    await mount(); await fill(); await click("Review action"); expect(container.textContent).toContain("Confirm create appointment"); expect(writes()).toHaveLength(0);
    await click("Confirm action"); await settle();
    expect(writes()).toHaveLength(1); const body = JSON.parse(writes()[0][1].body);
    expect(body).toMatchObject({ intent: "create", resource: "appointments", parameters: { customerId: 1, vehicleId: 5, technicianId: 2, estimatedDuration: 60 } });
    expect(body).not.toHaveProperty("recordId"); expect(body.parameters).not.toHaveProperty("createdByUserId");
    expect(navigation.replace).toHaveBeenCalledWith("/appointments/42"); expect(navigation.refresh).toHaveBeenCalledOnce(); expect(container.textContent).toContain("Appointment #42 created");
    expect(container.querySelector('form[aria-label="Create appointment"]')).toBeNull();
  });
  it("prevents duplicate in-flight submissions and clears completed controls on sign-out", async () => {
    let resolve: (response: Response) => void = () => {};
    const original = fetch.getMockImplementation()!;
    fetch.mockImplementation((path, options) => options?.method === "POST" ? new Promise<Response>(done => { resolve = done; }) : original(path, options));
    await mount(); await fill(); await click("Review action");
    const confirm = [...container.querySelectorAll("button")].find(button => button.textContent === "Confirm action")!;
    await act(async () => { confirm.click(); confirm.click(); }); expect(writes()).toHaveLength(1);
    await act(async () => resolve(Response.json({ status: "completed", entityType: "ServiceAppointment", recordId: 44 }))); await settle();
    expect(container.textContent).toContain("Appointment #44 created");
    signedIn = false; await act(async () => window.dispatchEvent(new Event("focus"))); await settle(); expect(container.textContent).not.toContain("Appointment #44");
  });
  it("sanitizes conflicts and requires refresh before a manual retry", async () => {
    postStatus = 409; await mount(); await fill(); await click("Review action"); await click("Confirm action"); await settle();
    expect(container.textContent).toContain("record or workflow conditions changed"); expect(container.textContent).not.toContain("private-driver-error");
    expect(container.querySelector<HTMLButtonElement>('form[aria-label="Create appointment"] button[type="submit"]')!.disabled).toBe(true); expect(writes()).toHaveLength(1);
    await click("Refresh creation form"); await settle(); expect(container.querySelector<HTMLSelectElement>('select[name="customerId"]')!.value).toBe("");
  });
  it("requires checking the appointment list after an unconfirmed outcome without replaying the write", async () => {
    postStatus = 503; await mount(); await fill(); await click("Review action"); await click("Confirm action"); await settle();
    expect(container.textContent).toContain("Check the Appointments list before trying again");
    expect(container.textContent).toContain("may already have been created");
    expect(container.querySelector<HTMLButtonElement>('form[aria-label="Create appointment"] button[type="submit"]')!.disabled).toBe(true);
    expect(writes()).toHaveLength(1); expect(navigation.replace).not.toHaveBeenCalled();
  });
  it("provides an explicit setup state and hides the link for a forbidden reader", async () => {
    availability = "unavailable"; await mount(); expect(container.textContent).toContain("Appointment creation is unavailable"); expect(container.querySelector('form[aria-label="Create appointment"]')).toBeNull();
    fetch.mockImplementation(async path => path === "/api/auth/session" ? Response.json({ authenticated: true, expiresAt: Math.floor(Date.now()/1000)+300 }) : Response.json({ error: { code: "FORBIDDEN" } }, { status: 403 }));
    await act(async () => root.render(<AccessProvider><AppointmentCreateLink /></AccessProvider>)); await settle(); expect(container.querySelector('a[href="/appointments/new"]')).toBeNull();
  });
});
