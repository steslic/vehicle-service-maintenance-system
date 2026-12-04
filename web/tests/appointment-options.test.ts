import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const auth = vi.hoisted(() => vi.fn());
vi.mock("../src/lib/server/workflow-auth", () => ({ authenticateWorkflowActor: auth }));
const eligibility = vi.hoisted(() => vi.fn());
vi.mock("../src/lib/server/appointment-creation", () => ({ appointmentCreationAction: eligibility }));
const snapshot = vi.hoisted(() => vi.fn());
vi.mock("../src/lib/server/read-authorization", () => ({ authorizedReadSnapshot: snapshot }));
import { GET } from "../src/app/api/appointments/options/route";
import { listAppointmentOptions, parseAppointmentOptions } from "../src/lib/server/appointment-options";
import { validateActionValues } from "../src/lib/record-contract";
import { scopeForRole } from "../src/lib/server/read-policy";
import { ApiError } from "../src/lib/server/api-errors";
const connection = { execute: vi.fn() };
beforeEach(() => {
  auth.mockResolvedValue({ userId: 7 }); eligibility.mockResolvedValue({ id: "approved" });
  snapshot.mockImplementation((_resource, _access, read) => read(connection, { userId: 7, scope: "shop" }));
  connection.execute.mockResolvedValueOnce([[{ total: "1" }], []]).mockResolvedValueOnce([[{ value: 5, label: "Existing record (#5)", Phone: "must not publish" }], []]);
});
afterEach(() => vi.resetAllMocks());
const request = (query: string) => new Request(`https://localhost/api/appointments/options?${query}`);
describe("booking record option API", () => {
  it.each([
    ["customers", "Customer", "CustomerID", ""],
    ["vehicles&parentId=9", "Vehicle", "VehicleID", "CustomerID = ?"],
    ["technicians", "Technician", "TechnicianID", "ActiveStatus = 1"],
  ])("uses fixed, minimal %s queries with authorized counts and deterministic pagination", async (query, table, id, where) => {
    const response = await GET(request(`resource=${query}&page=2&pageSize=2`));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ records: [{ value: 5, label: "Existing record (#5)" }], total: 1, page: 2, pageSize: 2 });
    expect(snapshot).toHaveBeenCalledWith("appointment-options", { userId: 7, resource: "appointment-options" }, expect.any(Function));
    expect(eligibility).toHaveBeenCalledWith(connection, 7);
    const count = connection.execute.mock.calls[0]; const page = connection.execute.mock.calls[1];
    expect(count[0].sql).toContain(`FROM ${table}`); expect(page[0].sql).toContain(`ORDER BY ${id} ASC LIMIT ? OFFSET ?`);
    if (where) { expect(count[0].sql).toContain(where); expect(page[0].sql).toContain(where); }
    expect(page[1]).toEqual(query.startsWith("vehicles") ? [9, 2, 2] : [2, 2]);
    expect(page[0].sql).not.toMatch(/\bVIN\b|\bPhone\b|\bEmail\b|SELECT \*/);
  });
  it("binds and escapes literal search text without changing SQL", async () => {
    await listAppointmentOptions(parseAppointmentOptions(new URLSearchParams({ resource: "customers", q: "50%_!' OR 1=1" })), { userId: 7 });
    const [command, values] = connection.execute.mock.calls[0];
    expect(command.sql).toContain("LIKE ? ESCAPE '!'"); expect(command.sql).not.toContain("OR 1=1");
    expect(values).toEqual(["%50!%!_!!' OR 1=1%", "50%_!' OR 1=1"]);
  });
  it.each(["", "resource=AuditLog", "resource=vehicles", "resource=vehicles&parentId=0", "resource=vehicles&parentId=2147483648", "resource=vehicles&parentId=1.5", "resource=customers&parentId=1", "resource=technicians&actorId=1", "resource=customers&resource=vehicles", "resource=customers&page=0", "resource=customers&pageSize=101", `resource=customers&q=${"x".repeat(101)}`, "resource=customers&q=%00"])("rejects invalid lookup parameters: %s", async query => {
    expect((await GET(request(query))).status).toBe(400); expect(snapshot).not.toHaveBeenCalled();
  });
  it("requires current native execution/role/delegation before reading any lookup data", async () => {
    eligibility.mockResolvedValue(null);
    expect((await GET(request("resource=customers"))).status).toBe(403); expect(connection.execute).not.toHaveBeenCalled();
  });
  it("denies assigned-only access before checking booking capability or data", async () => {
    snapshot.mockImplementation((_resource, _access, read) => read(connection, { userId: 7, scope: "assigned" }));
    expect((await GET(request("resource=customers"))).status).toBe(403);
    expect(eligibility).not.toHaveBeenCalled(); expect(connection.execute).not.toHaveBeenCalled();
  });
  it("authenticates before parsing invalid lookup parameters", async () => {
    auth.mockRejectedValue(new ApiError(401, "UNAUTHENTICATED", "Sign in."));
    expect((await GET(request("resource=private_table"))).status).toBe(401); expect(snapshot).not.toHaveBeenCalled();
  });
  it("grants the reviewed read scope only to advisors/managers", () => {
    expect(scopeForRole("Service Advisor", "appointment-options")).toBe("shop");
    expect(scopeForRole("Manager", "appointment-options")).toBe("shop");
    expect(() => scopeForRole("Technician", "appointment-options")).toThrow();
  });
  it("validates record selections as positive bounded IDs without accepting client labels", () => {
    const fields = [{ key: "customerId", label: "Customer", kind: "record" as const, required: true, reference: "customers" as const, min:1,max:2147483647 }];
    expect(validateActionValues(fields, { customerId: "5" }).values).toEqual({ customerId: 5 });
    for (const value of ["", 0, 1.5, "Existing customer", { value: 5, label: "Client supplied" }]) expect(validateActionValues(fields, { customerId: value }).errors.customerId).toBeTruthy();
  });
});
