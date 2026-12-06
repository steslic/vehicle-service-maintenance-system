import { fixtureGuiRows, fixtureGuiCatalog } from "./support/gui-fixtures";
import { GuiCatalog } from "../src/lib/server/gui-metadata";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => vi.fn());
vi.mock("../src/lib/server/workflow-auth", () => ({ authenticateWorkflowActor: auth }));
const db = vi.hoisted(() => ({ getConnection: vi.fn(), query: vi.fn(), execute: vi.fn(), beginTransaction: vi.fn(), commit: vi.fn(), rollback: vi.fn(), release: vi.fn(), destroy: vi.fn() }));
vi.mock("../src/lib/server/db", () => ({ getDatabasePool: () => db }));
import { GET } from "../src/app/api/metadata/filters/route";
import { ApiError } from "../src/lib/server/api-errors";
import { buildFilterMetadata } from "../src/lib/server/filter-metadata";
import { filterDestination, initialFilterValues, type FilterField } from "../src/lib/filter-contract";
import { fixtureFilterMetadata } from "./support/filter-metadata-fixtures";

let role: string;
beforeEach(() => {
  role = "Manager"; auth.mockResolvedValue({ userId: 7 }); db.getConnection.mockResolvedValue(db);
  db.query.mockImplementation(options => Promise.resolve([options.sql.includes("FROM UserAccount") ? [{ userId: 7, roleType: role, technicianId: role === "Technician" ? 1 : null }] : [], []]));
  db.execute.mockResolvedValue([fixtureGuiRows().filter(row=>row.indicatorName!=="audit_action").concat([{indicatorName:"audit_action",valueCode:"Catalog Custom Action",description:"Catalog Custom Action",displayOrder:1}]), []]);
});
afterEach(() => vi.resetAllMocks());
const request = (query: string) => new Request(`https://app.invalid/api/metadata/filters?${query}`);

describe("authorized filter metadata", () => {
  it("loads validated GUI and reference metadata with exact catalog columns", async () => {
    const response = await GET(request("view=audit")); expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.fields.find((field: FilterField) => field.key === "action").options).toEqual([{ value: "Catalog Custom Action", label: "Catalog Custom Action" }]);
    expect(db.execute.mock.calls[0][0].sql).toContain("LIMIT 2049");
    expect(db.execute.mock.calls[0][0].sql).not.toMatch(/WorkflowState|PrincipalDelegation|COUNT|SELECT \*/);
    expect(db.query.mock.calls[0][0].sql).toContain("READ ONLY");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });
  it.each(["Service Advisor", "Technician"])("denies audit/history metadata to %s before catalog reads", async value => {
    role = value;
    for (const view of ["audit", "history", "audit-trail"]) expect((await GET(request(`view=${view}`))).status).toBe(403);
    expect(db.execute).not.toHaveBeenCalled();
  });
  it("permits assigned technicians to discover appointment states without exposing record data", async () => {
    role = "Technician"; db.execute.mockResolvedValue([fixtureGuiRows(), []]);
    expect((await GET(request("view=appointments"))).status).toBe(200);
    expect(db.execute.mock.calls[0][0].sql).toContain("FROM IndicatorValue");
    expect(db.execute.mock.calls[0][0].sql).not.toContain("ServiceAppointment");
    expect((await GET(request("view=repairs"))).status).toBe(200);
    expect((await GET(request("view=parts"))).status).toBe(200);
    expect((await GET(request("view=invoices"))).status).toBe(403);
  });
  it("combines catalog key controls with the reviewed history key whitelist", async () => {
    const response = await GET(request("view=history")); expect(response.status).toBe(200);
    const body = await response.json();
    const record = body.fields.find((field: FilterField) => field.kind === "record");
    expect(record.keys.EstimateLineItem).toEqual([{ key: "EstimateID", label: "Estimate ID", min: 1, max: 2147483647 }, { key: "LineNumber", label: "Line Number", min: -2147483648, max: 2147483647 }]);
    expect(Object.keys(record.keys)).toHaveLength(11); expect(record.keys).not.toHaveProperty("UserAccount");
    expect(db.execute).toHaveBeenCalledOnce();
  });
  it.each(["view=unknown", "view=audit&view=history", "view=audit&indicator=procedure_name", ""])("rejects unsupported metadata requests %s", async query => {
    expect((await GET(request(query))).status).toBe(400); expect(db.getConnection).not.toHaveBeenCalled();
  });
  it("authenticates before parsing and sanitizes unavailable catalog privileges", async () => {
    auth.mockRejectedValueOnce(new ApiError(401, "INVALID_AUTHENTICATION", "Invalid session."));
    expect((await GET(request("view=unknown"))).status).toBe(401); expect(db.getConnection).not.toHaveBeenCalled();
    db.execute.mockRejectedValue({ code: "ER_COLUMNACCESS_DENIED_ERROR", sqlMessage: "private-driver" });
    const response = await GET(request("view=audit")); expect(response.status).toBe(503); expect(await response.json()).toEqual({error:{code:"GUI_METADATA_UNAVAILABLE",message:"Screen metadata is unavailable. Ask the administrator to review the catalog."}});
    expect(db.rollback).toHaveBeenCalledOnce();
  });
  it("retains a role denial before checking the service's catalog configuration", async () => {
    role="Service Advisor";db.execute.mockRejectedValue({code:"ER_TABLEACCESS_DENIED_ERROR",sqlMessage:"private-driver"});
    const response=await GET(request("view=audit"));expect(response.status).toBe(403);expect((await response.json()).error.code).toBe("FORBIDDEN");expect(db.execute).not.toHaveBeenCalled();
  });
});

describe("metadata-shaped query values", () => {
  it("round trips a composite numeric key and preserves sort/page size while resetting the page", () => {
    const params = new URLSearchParams({ entityType: "EstimateLineItem", recordId: '{"EstimateID":8,"LineNumber":-1}', actorUserId: "unknown", sort: "version", direction: "desc", page: "9", pageSize: "50" });
    const metadata = fixtureFilterMetadata("history"); const { values, error } = initialFilterValues(metadata, params);
    expect(error).toBeUndefined(); expect(values["recordId:LineNumber"]).toBe("-1");
    const next = new URL(filterDestination(metadata, params, values), "https://app.invalid");
    expect(JSON.parse(next.searchParams.get("recordId")!)).toEqual({ EstimateID: 8, LineNumber: -1 });
    for (const [key, value] of Object.entries({ actorUserId: "unknown", sort: "version", direction: "desc", page: "1", pageSize: "50" })) expect(next.searchParams.get(key)).toBe(value);
  });
  it("uses integer IDs for one-key entities, accepts existing JSON-key links and resets cursors", () => {
    const params = new URLSearchParams({ entityType: "Repair", recordId: '{"RepairID":11}', beforeEventId: "9007199254740993", pageSize: "100" });
    const metadata = fixtureFilterMetadata("audit-trail");
    const next = new URL(filterDestination(metadata, params, initialFilterValues(metadata, params).values), "https://app.invalid");
    expect(next.searchParams.get("recordId")).toBe("11"); expect(next.searchParams.get("pageSize")).toBe("100"); expect(next.searchParams.has("beforeEventId")).toBe(false);
  });
  it("does not send dateField without a report date", () => {
    const metadata = fixtureFilterMetadata("repairs");
    const next = filterDestination(metadata, new URLSearchParams(), initialFilterValues(metadata, new URLSearchParams()).values);
    expect(next).not.toContain("dateField");
  });
  it("rejects incomplete keys, unsafe/fractional IDs, stale categories and unknown-only temporal search", () => {
    const metadata = fixtureFilterMetadata("history");
    const invalidValues: Record<string, string>[] = [{ entityType: "EstimateLineItem", "recordId:EstimateID": "8" }, { entityType: "Repair", "recordId:RepairID": "2147483648" }, { entityType: "Repair", "recordId:RepairID": "1.5" }, { entityType: "Repair", actorUserId: "private" }];
    for (const values of invalidValues) expect(() => filterDestination(metadata, new URLSearchParams(), values)).toThrow();
    expect(() => filterDestination(fixtureFilterMetadata("audit-trail"), new URLSearchParams(), { entityType: "Repair", actorUserId: "unknown" })).toThrow();
    expect(() => filterDestination(fixtureFilterMetadata("audit"), new URLSearchParams(), { action: "NotInCatalog" })).toThrow();
    expect(initialFilterValues(metadata, new URLSearchParams("entityType=__proto__&recordId=1")).error).toContain("invalid");
  });
  it("allows new reference values without changing the renderer or inventing category defaults", () => {
    const metadata = buildFilterMetadata("invoices", new GuiCatalog(fixtureGuiRows().filter(row=>row.indicatorName!=="invoice_status").concat([{indicatorName:"invoice_status",valueCode:"Reviewed catalog state",description:"Reviewed catalog state",displayOrder:1}])));
    expect(filterDestination(metadata, new URLSearchParams(), { status: "Reviewed catalog state" })).toContain("status=Reviewed+catalog+state");
  });
});
