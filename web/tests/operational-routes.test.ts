import { fixtureGuiCatalog } from "./support/gui-fixtures";
import * as guiMetadata from "../src/lib/server/gui-metadata";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => vi.fn());
vi.mock("../src/lib/server/read-access", () => ({ requireBusinessReadAccess: auth }));
const db = vi.hoisted(() => ({ getConnection: vi.fn(), query: vi.fn(), execute: vi.fn(), beginTransaction: vi.fn(), commit: vi.fn(), rollback: vi.fn(), release: vi.fn(), destroy: vi.fn() }));
vi.mock("../src/lib/server/db", () => ({ getDatabasePool: () => db }));
import { GET as appointments } from "../src/app/api/appointments/route";
import { GET as repairs } from "../src/app/api/repairs/route";
import { GET as parts } from "../src/app/api/parts/route";
import { GET as invoices } from "../src/app/api/invoices/route";
import { GET as dashboard } from "../src/app/api/dashboard/route";

let role: string;
beforeEach(() => {
  // Catalog transport is isolated here; filter-validation tests exercise its real SQL read.
  vi.spyOn(guiMetadata, "readGuiCatalog").mockResolvedValue(fixtureGuiCatalog());
  role = "Manager";
  auth.mockImplementation((_req, resource) => Promise.resolve({ userId: 1, resource }));
  db.getConnection.mockResolvedValue(db);
  db.query.mockImplementation(({ sql }) => Promise.resolve([sql.includes("FROM UserAccount") ? [{ userId: 1, roleType: role, technicianId: role === "Technician" ? 8 : null }] : [], []]));
  db.execute.mockResolvedValueOnce([[{ total: "7" }], []]).mockResolvedValueOnce([[], []]);
});
afterEach(() => { vi.resetAllMocks(); vi.restoreAllMocks(); });

describe("protected operational count/page queries", () => {
  it.each([
    ["appointments", appointments, "date=2026-12-02&status=Scheduled", "AppointmentDateTime", ["2026-12-02", "2026-12-02", "Scheduled"], "AppointmentDateTime ASC, AppointmentID ASC"],
    ["repairs", repairs, "date=2026-12-02&dateField=repair", "RepairDateTime", ["2026-12-02", "2026-12-02"], "RepairDateTime ASC, RepairID ASC"],
    ["repairs", repairs, "date=2026-12-02&dateField=completion&status=Completed", "CompletionDateTime", ["2026-12-02", "2026-12-02", "Completed"], "RepairDateTime ASC, RepairID ASC"],
    ["invoices", invoices, "date=2026-12-02&status=Finalized", "InvoiceDate", ["2026-12-02", "2026-12-02", "Finalized"], "InvoiceDate ASC, InvoiceID ASC"],
    ["parts", parts, "lowInventory=true", null, [], "PartNumber ASC, PartID ASC"],
  ] as const)("binds %s filters identically in count and page", async (path, get, filters, column, values, order) => {
    const response = await get(new Request(`https://app.invalid/api/${path}?${filters}&page=3&pageSize=2`));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ records: [], total: 7, page: 3, pageSize: 2 });
    const [[count, countValues], [page, pageValues]] = db.execute.mock.calls;
    expect(countValues).toEqual(values);
    expect(pageValues).toEqual([...values, 2, 4]);
    expect(page.sql.replace(/\s+/g," ")).toContain(`${count.sql.slice(count.sql.indexOf(" WHERE "))} ORDER BY`);
    if (column) expect(count.sql).toContain(`${column} >= ? AND ${column} < DATE_ADD(?, INTERVAL 1 DAY)`);
    else expect(count.sql).toContain("QuantityOnHand < MinimumInventoryLevel");
    expect(page.sql.replace(/\s+/g, " ")).toContain(`ORDER BY ${order} LIMIT ? OFFSET ?`);
    expect(db.getConnection).toHaveBeenCalledOnce();
    expect(db.commit).toHaveBeenCalledOnce();
  });
  it("intersects technician assignment with date/status in both queries, ignoring caller identity hints", async () => {
    role = "Technician";
    const response = await appointments(new Request("https://app.invalid/api/appointments?date=2026-12-02&status=Scheduled&technicianId=99&role=Manager"));
    expect(response.status).toBe(200);
    expect(db.execute.mock.calls[0][1]).toEqual([8, "2026-12-02", "2026-12-02", "Scheduled"]);
    expect(db.execute.mock.calls[1][1]).toEqual([8, "2026-12-02", "2026-12-02", "Scheduled", 25, 0]);
    expect(db.execute.mock.calls.every(([options]) => options.sql.includes("TechnicianID = ? AND AppointmentDateTime >= ?"))).toBe(true);
  });
  it("filters both repair count and page by the verified technician's assignment", async () => {
    role = "Technician";
    expect((await repairs(new Request("https://app.invalid/api/repairs"))).status).toBe(200);
    expect(db.execute.mock.calls[0][1]).toEqual([8]);
    expect(db.execute.mock.calls[1][1]).toEqual([8,25,0]);
    for (const [query] of db.execute.mock.calls) expect(query.sql).toContain("assigned.AppointmentID = Repair.AppointmentID AND assigned.TechnicianID = ?");
  });
  it.each([invoices, dashboard])("denies technician financial reads and aggregates before reading business data", async (get) => {
    role = "Technician";
    expect((await get(new Request("https://app.invalid/api/read"))).status).toBe(403);
    expect(db.execute).not.toHaveBeenCalled();
  });
  it.each([repairs, parts, invoices])("validates pagination before opening a connection", async (get) => {
    expect((await get(new Request("https://app.invalid/api/read?page=0"))).status).toBe(400);
    expect(db.getConnection).not.toHaveBeenCalled();
    expect(auth).toHaveBeenCalledOnce();
  });
  it.each([repairs, parts, invoices])("sanitizes native SELECT denial", async (get) => {
    db.execute.mockReset().mockRejectedValueOnce(Object.assign(new Error("private SQL"), { code: "ER_COLUMNACCESS_DENIED_ERROR" }));
    const response = await get(new Request("https://app.invalid/api/read"));
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: { code: "FORBIDDEN", message: "Access denied." } });
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(db.rollback).toHaveBeenCalledOnce();
  });
});
