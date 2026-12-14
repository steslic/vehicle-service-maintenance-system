import { fixtureGuiCatalog } from "./support/gui-fixtures";
import * as guiMetadata from "../src/lib/server/gui-metadata";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const access = vi.hoisted(() => vi.fn());
vi.mock("../src/lib/server/read-access", () => ({ requireAuditReadAccess: access }));
const db = vi.hoisted(() => ({ getConnection: vi.fn(), query: vi.fn(), execute: vi.fn(), beginTransaction: vi.fn(), commit: vi.fn(), rollback: vi.fn(), release: vi.fn(), destroy: vi.fn() }));
vi.mock("../src/lib/server/db", () => ({ getDatabasePool: () => db }));
import { GET } from "../src/app/api/audit-trail/route";
import { parseTemporalTrailFilters } from "../src/lib/server/temporal-trail";

let role: string;
beforeEach(() => {
  // Catalog transport is isolated here; filter-validation tests exercise its real SQL read.
  vi.spyOn(guiMetadata, "readGuiCatalog").mockResolvedValue(fixtureGuiCatalog());
  role = "Manager";
  access.mockResolvedValue({ userId: 7, resource: "audit" });
  db.getConnection.mockResolvedValue(db);
  db.query.mockImplementation(() => Promise.resolve([[{ userId: 7, roleType: role, technicianId: role === "Technician" ? 1 : null }], []]));
});
afterEach(() => { vi.resetAllMocks(); vi.restoreAllMocks(); });
const request = (query = "entityType=Repair") => new Request(`https://app.invalid/api/audit-trail?${query}`);
const event = { EventID: "9007199254740993", EntityType: "Repair", RecordIdentifier: { RepairID: 11 }, OperationType: "Update",
  ChangedAttributes: ["Status", "RepairDescription"], ResponsibleUserID: 2, EventTimestamp: "2026-12-03 12:00:00.000001",
  PreviousValue: { Status: "Open", CompletionDateTime: null, RepairDescription: "private-before" }, NewValue: { Status: "In Progress", CompletionDateTime: null, RepairDescription: "private-after" },
  Reason: "private-reason", SessionAccount: "private-login", ContextID: "private-context" };

describe("protected temporal cursor API", () => {
  it("binds the authenticated requester separately from actor search, dates, complete key and exact cursor", async () => {
    db.execute.mockResolvedValue([[[event], {}], []]);
    const response = await GET(request("entityType=Repair&recordId=11&actorUserId=2&from=2026-12-01&to=2026-12-03&beforeEventId=9007199254740994&pageSize=1"));
    expect(response.status).toBe(200);
    expect(db.execute).toHaveBeenCalledWith(expect.objectContaining({ sql: "CALL sp_ListAuditTrailForActor(?, ?, ?, ?, ?, ?, ?, ?)" }),
      [7, "Repair", '{"RepairID":11}', 2, "2026-12-01 00:00:00.000000", "2026-12-04 00:00:00.000000", "9007199254740994", 1]);
    const body = await response.json();
    expect(body.nextBeforeEventId).toBe("9007199254740993");
    expect(body.records[0]).toMatchObject({ actor: { userId: 2 }, changedFields: ["Status"], previousValue: { Status: "Open", CompletionDateTime: null }, newValue: { Status: "In Progress", CompletionDateTime: null } });
    expect(JSON.stringify(body)).not.toMatch(/private-|RepairDescription|SessionAccount|ContextID/);
    expect(body).not.toHaveProperty("total");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(db.commit).toHaveBeenCalledOnce();
    expect(db.query.mock.calls[0][0].sql).toBe("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ WRITE");
  });
  it.each(["Service Advisor", "Technician"])("denies %s before CALL", async current => {
    role = current;
    expect((await GET(request())).status).toBe(403);
    expect(db.execute).not.toHaveBeenCalled();
  });
  it.each([52001, 52002, 52003, 52004, 52005, 52006])("sanitizes native identity/delegation failure %i", async errno => {
    db.execute.mockRejectedValue({ errno, sqlMessage: "private-native-error" });
    const response = await GET(request());
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: { code: "FORBIDDEN", message: "Access denied." } });
    expect(db.rollback).toHaveBeenCalledOnce();
  });
  it("keeps native EXECUTE denial and missing installation fail-closed", async () => {
    db.execute.mockRejectedValue({ code: "ER_PROCACCESS_DENIED_ERROR" });
    expect((await GET(request())).status).toBe(403);
    db.execute.mockRejectedValue({ code: "ER_SP_DOES_NOT_EXIST", sqlMessage: "private-schema" });
    const response = await GET(request()); expect(response.status).toBe(503);
    expect(JSON.stringify(await response.json())).not.toContain("private-schema");
  });
  it.each(["Insert", "Delete"])("preserves %s NULL before/after values", async operation => {
    db.execute.mockResolvedValue([[[{ ...event, OperationType: operation, PreviousValue: operation === "Insert" ? null : event.PreviousValue, NewValue: operation === "Delete" ? null : event.NewValue }], {}], []]);
    const body = await (await GET(request())).json();
    expect(body.records[0][operation === "Insert" ? "previousValue" : "newValue"]).toBeNull();
    expect(body.nextBeforeEventId).toBeNull();
  });
  it("returns an empty terminal cursor page without inventing counts", async () => {
    db.execute.mockResolvedValue([[[], {}], []]);
    expect(await (await GET(request("entityType=Repair&beforeEventId=2"))).json()).toEqual({ records: [], pageSize: 25, nextBeforeEventId: null });
  });
});

describe("temporal query validation", () => {
  it.each(["", "entityType=UserAccount", "entityType=Repair&actorUserId=unknown", "entityType=Repair&requestingUserId=1", "entityType=Repair&userId=1", "entityType=Repair&sort=timestamp", "entityType=Repair&page=2", "entityType=Repair&pageSize=201", "entityType=Repair&pageSize=0", "entityType=Repair&beforeEventId=01", "entityType=Repair&beforeEventId=18446744073709551616", "entityType=Repair&beforeEventId=1&beforeEventId=2", "entityType=Repair&from=2026-02-30", "entityType=EstimateLineItem&recordId=1"])("rejects unsupported or malformed query %s", query => {
    expect(() => parseTemporalTrailFilters(new URLSearchParams(query))).toThrow();
  });
  it("accepts complete composite keys, maximum cursor, bounded size, and existing date filters", () => {
    const query = new URLSearchParams({ entityType: "EstimateLineItem", recordId: '{"LineNumber":-1,"EstimateID":8}', actorUserId: "2", from: "2026-12-01", to: "2026-12-03", beforeEventId: "18446744073709551615", pageSize: "200" });
    expect(parseTemporalTrailFilters(query)).toMatchObject({ recordId: { EstimateID: 8, LineNumber: -1 }, actorUserId: 2, beforeEventId: "18446744073709551615", pageSize: 200 });
  });
});
