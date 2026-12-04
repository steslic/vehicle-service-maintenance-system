import { fixtureGuiRows } from "./support/gui-fixtures";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => vi.fn());
vi.mock("../src/lib/server/workflow-auth", () => ({ authenticateWorkflowActor: auth }));
const db = vi.hoisted(() => ({ createConnection: vi.fn(), query: vi.fn(), execute: vi.fn(), end: vi.fn(), destroy: vi.fn() }));
vi.mock("mysql2/promise", () => ({ createConnection: db.createConnection }));
const nativeGrants = vi.hoisted(() => vi.fn());
vi.mock("../src/lib/server/metadata", () => ({ nativeExecutableProcedures: nativeGrants }));
const snapshot = vi.hoisted(() => vi.fn());
vi.mock("../src/lib/server/read-authorization", () => ({ authorizedReadSnapshot: snapshot }));
import { GET } from "../src/app/api/appointments/create/route";
import { POST } from "../src/app/api/workflow/actions/route";
import { getAppointmentCreation } from "../src/lib/server/appointment-creation";
import { validateActionValues, type InputField } from "../src/lib/record-contract";
import { appointmentCreationCommand } from "../src/lib/server/workflow-contract";
import { createAppointment } from "../src/lib/client-api";
import { ApiError } from "../src/lib/server/api-errors";

const catalog = { execute: vi.fn() };
const parameters = { customerId: 1, vehicleId: 5, technicianId: 2, appointmentDateTime: "2031-01-02T10:30", serviceRequestDescription: "Brake inspection", estimatedDuration: 60 };
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2030-01-01T00:00:00Z"));
  for (const [key, value] of Object.entries({ MYSQL_HOST: "localhost", MYSQL_DATABASE: "vsm_private_fixture", MYSQL_USER: "shop_service", MYSQL_PASSWORD: "fixture-secret", MYSQL_SOCKET_PATH: "" })) vi.stubEnv(key, value);
  auth.mockResolvedValue({ userId: 7 }); nativeGrants.mockResolvedValue(new Set(["sp_createserviceappointment"]));
  snapshot.mockImplementation((_resource, _access, read) => read(catalog, { userId: 7, scope: "shop", technicianId: null }));
  catalog.execute.mockImplementation(command => Promise.resolve([command.sql.includes("FROM IndicatorValue") ? fixtureGuiRows() : [{status:"Scheduled"}], []]));
  db.createConnection.mockResolvedValue(db); db.query.mockResolvedValue([[], []]); db.execute.mockResolvedValue([[[{ AppointmentID: 41 }], {}], []]);
});
afterEach(() => { vi.resetAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.useRealTimers(); });
const request = (value: unknown) => new Request("https://app.invalid/api/workflow/actions", { method: "POST", headers: { "Content-Type": "application/json", Origin: "https://app.invalid" }, body: JSON.stringify(value) });
async function command() { const data = await getAppointmentCreation({ userId: 7 }); return { intent: "create", resource: "appointments", actionId: data.action!.id, parameters }; }

describe("appointment creation adapter and capability checks", () => {
  it("describes the existing procedure with opaque metadata and authenticated creator binding", async () => {
    const response = await GET(new Request("https://app.invalid/api/appointments/create")); expect(response.status).toBe(200);
    const metadata = await response.json(); expect(metadata.action.id).toMatch(/^[a-f0-9]{64}$/);
    expect(metadata.action.fields.find((field: InputField) => field.key === "estimatedDuration")).toMatchObject({ kind: "integer", min: 1, max: 1440 });
    expect(JSON.stringify(metadata)).not.toMatch(/sp_CreateServiceAppointment|CreatedByUserID|userId|sql/);
    const response2 = await POST(request({ intent: "create", resource: "appointments", actionId: metadata.action.id, parameters }));
    expect(response2.status).toBe(200); expect(await response2.json()).toEqual({ status: "completed", entityType: "ServiceAppointment", recordId: 41, warnings: false });
    expect(db.execute).toHaveBeenCalledWith(expect.objectContaining({ sql: "CALL sp_CreateServiceAppointment(?, ?, ?, ?, ?, ?, ?)", timeout: 30000 }), [1, 5, 2, 7, "2031-01-02 10:30:00", "Brake inspection", 60]);
    expect(db.end).toHaveBeenCalledOnce(); expect(db.execute).toHaveBeenCalledOnce();
    const source = readFileSync(new URL("../../sql/04_procedures.sql", import.meta.url), "utf8").split("CREATE PROCEDURE sp_CreateServiceAppointment(")[1].split("END //")[0];
    expect(source.split(")\n")[0].match(/\bIN p_/g)).toHaveLength(7); expect(source).toContain("AS AppointmentID");
  });
  it.each(["native", "delegation", "initial", "columns"])("fails closed when %s access/state is unavailable", async missing => {
    if (missing === "native") nativeGrants.mockResolvedValue(new Set());
    if (missing === "delegation") catalog.execute.mockImplementation(command => Promise.resolve([command.sql.includes("FROM IndicatorValue") ? fixtureGuiRows() : [], []]));
    if (missing === "initial") catalog.execute.mockImplementation(command => Promise.resolve([command.sql.includes("FROM IndicatorValue") ? fixtureGuiRows() : [{status:"Other state"}], []]));
    if (missing === "columns") catalog.execute.mockImplementation(command => command.sql.includes("FROM IndicatorValue") ? Promise.resolve([fixtureGuiRows(), []]) : Promise.reject({code:"ER_COLUMNACCESS_DENIED_ERROR"}));
    const metadata = await (await GET(new Request("https://app.invalid/api/appointments/create"))).json(); expect(metadata).toMatchObject({ availability: "unavailable", action: null });
    expect((await POST(request({ intent: "create", resource: "appointments", actionId: "a".repeat(64), parameters }))).status).toBe(403); expect(db.createConnection).not.toHaveBeenCalled();
  });
  it("reports missing shared catalog access as setup failure and never executes a write",async()=>{
    catalog.execute.mockRejectedValue({code:"ER_COLUMNACCESS_DENIED_ERROR",sqlMessage:"private-driver"});
    const response=await GET(new Request("https://app.invalid/api/appointments/create"));expect(response.status).toBe(503);expect((await response.json()).error.code).toBe("GUI_METADATA_UNAVAILABLE");
    expect((await POST(request({intent:"create",resource:"appointments",actionId:"a".repeat(64),parameters}))).status).toBe(503);expect(db.createConnection).not.toHaveBeenCalled();
  });
  it("rejects assigned-only readers even with an accidental native permission", async () => {
    snapshot.mockImplementation((_resource, _access, read) => read(catalog, { userId: 7, scope: "assigned", technicianId: 1 }));
    expect((await GET(new Request("https://app.invalid/api/appointments/create"))).status).toBe(403); expect(catalog.execute).not.toHaveBeenCalled();
  });
  it.each(["creatorUserId", "actorId", "procedureName", "recordId", "status"])("rejects injected %s before execution", async key => {
    const base = await command(); expect((await POST(request({ ...base, [key]: 1 }))).status).toBe(400);
    expect((await POST(request({ ...base, parameters: { ...parameters, [key]: 1 } }))).status).toBe(400); expect(db.createConnection).not.toHaveBeenCalled();
  });
  it.each([401, 403])("authenticates before body processing: %i", async status => {
    auth.mockRejectedValue(new ApiError(status, "FORBIDDEN", "Denied."));
    expect((await GET(new Request("https://app.invalid/api/appointments/create"))).status).toBe(status);
    expect((await POST(request({ intent: "create" }))).status).toBe(status); expect(snapshot).not.toHaveBeenCalled(); expect(db.createConnection).not.toHaveBeenCalled();
  });
  it("rejects cross-origin creation and a lost/invalid returned ID without replaying", async () => {
    const base = await command();
    const cross = new Request("https://app.invalid/api/workflow/actions", { method: "POST", headers: { "Content-Type": "application/json", Origin: "https://evil.invalid" }, body: JSON.stringify(base) });
    expect((await POST(cross)).status).toBe(403); expect(db.createConnection).not.toHaveBeenCalled();
    db.execute.mockResolvedValue([[[{ AppointmentID: 0 }], {}], []]);
    expect((await POST(request(base))).status).toBe(503); expect(db.execute).toHaveBeenCalledOnce(); expect(db.destroy).toHaveBeenCalledOnce();
  });
});

describe("shared numeric/time validation and creation response", () => {
  it.each([{ customerId: 0 }, { vehicleId: 1.5 }, { technicianId: "private" }, { estimatedDuration: 0 }, { estimatedDuration: 1441 }, { appointmentDateTime: "2029-01-01T10:00" }, { appointmentDateTime: "2031-02-30T10:00" }, { appointmentDateTime: "2031-01-02T10:00-05:00" }, { serviceRequestDescription: " " }, { serviceRequestDescription: "x".repeat(501) }])("validates invalid booking fields %j", async values => {
    const metadata = await getAppointmentCreation({ userId: 7 }); expect(Object.keys(validateActionValues(metadata.action!.fields, { ...parameters, ...values }).errors).length).toBeGreaterThan(0);
  });
  it("normalizes UTC without using the browser timezone and validates adapter input separately", async () => {
    const metadata = await getAppointmentCreation({ userId: 7 }); const result = validateActionValues(metadata.action!.fields, parameters);
    expect(result.values.appointmentDateTime).toBe("2031-01-02 10:30:00"); expect(result.errors).toEqual({});
    expect(appointmentCreationCommand(result.values, { userId: 9 }).values[3]).toBe(9);
    expect(() => appointmentCreationCommand({ ...result.values, createdByUserId: 1 }, { userId: 9 })).toThrow();
  });
  it("accepts only a confirmed allocated ID from the existing protected endpoint", async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ status: "completed", entityType: "ServiceAppointment", recordId: 99, warnings: false })); vi.stubGlobal("fetch", fetch);
    expect(await createAppointment("a".repeat(64), parameters)).toEqual({ recordId: 99, warnings: false });
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ intent: "create", resource: "appointments", actionId: "a".repeat(64), parameters });
    fetch.mockResolvedValue(Response.json({ status: "completed", entityType: "ServiceAppointment", recordId: "99" }));
    await expect(createAppointment("a".repeat(64), parameters)).rejects.toMatchObject({ code: "WORKFLOW_OUTCOME_UNCONFIRMED" });
  });
});
