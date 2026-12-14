import { fixtureGuiCatalog } from "./support/gui-fixtures";
import * as guiMetadata from "../src/lib/server/gui-metadata";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const access = vi.hoisted(() => vi.fn());
vi.mock("../src/lib/server/read-access", () => ({ requireAuditReadAccess: access }));
const database = vi.hoisted(() => ({
  getConnection: vi.fn(), query: vi.fn(), execute: vi.fn(), beginTransaction: vi.fn(),
  commit: vi.fn(), rollback: vi.fn(), release: vi.fn(), destroy: vi.fn(),
}));
vi.mock("../src/lib/server/db", () => ({ getDatabasePool: () => database }));

import { GET } from "../src/app/api/history/route";
import { ApiError } from "../src/lib/server/api-errors";
import { parseHistoryFilters } from "../src/lib/server/history-filters";
import { historySources } from "../src/lib/server/history-sources";

beforeEach(() => {
  // Catalog transport is isolated here; filter-validation tests exercise its real SQL read.
  vi.spyOn(guiMetadata, "readGuiCatalog").mockResolvedValue(fixtureGuiCatalog());
  // Mocked identity and SQL responses; production policy and query projections run normally.
  access.mockImplementation((_request, resource) => Promise.resolve({ userId: 7, resource }));
  database.getConnection.mockResolvedValue(database);
  database.query.mockImplementation((options, values) => Promise.resolve([
    options.sql.includes("FROM UserAccount") ? [{ userId: values[0], roleType: "Manager", technicianId: null }] : [], [],
  ]));
  database.beginTransaction.mockResolvedValue(undefined);
  database.commit.mockResolvedValue(undefined);
  database.rollback.mockResolvedValue(undefined);
});
afterEach(() => { vi.resetAllMocks(); vi.restoreAllMocks(); });

const request = (query = "?entityType=Repair") => new Request(`http://localhost/api/history${query}`);
const snapshot = {
  historyId: "1", version: "1", origin: "Snapshot", timestamp: "2026-11-01 12:00:00.000001",
  actorUserId: null, validFrom: null, validTo: null, isCurrent: 1,
  startEventId: null, endEventId: null, closedByUserId: null, closeOperation: null,
  previousHistoryId: null, previousVersion: null, previousValidFrom: null, previousValidTo: null,
  recordId: { RepairID: 11 }, previousValue: null,
  newValue: { RepairID: 11, AppointmentID: 5, Status: "Open", CompletionDateTime: null },
};

describe("temporal source and filter contract", () => {
  it("uses existing mirrored history columns and indexed event links from the authoritative SQL", () => {
    const schema = readFileSync(new URL("../../sql/01_schema.sql", import.meta.url), "utf8");
    const indexes = readFileSync(new URL("../../sql/02_indexes.sql", import.meta.url), "utf8");
    for (const source of Object.values(historySources)) {
      const declaration = schema.split(`CREATE TABLE \`${source.table}\` (`)[1]?.split(") ENGINE=")[0];
      expect(declaration, source.table).toBeDefined();
      for (const column of [...source.keys, ...source.fields, "HistoryID", "HistoryVersion", "HistoryOrigin",
        "HistoryRecordedAt", "HistoryUserID", "HistoryValidFrom", "HistoryValidTo", "HistoryIsCurrent",
        "HistoryStartEventID", "HistoryEndEventID", "HistoryClosedByUserID", "HistoryCloseOperation"]) {
        expect(declaration, `${source.table}.${column}`).toContain(`\`${column}\``);
      }
      expect(indexes).toContain(`ALTER TABLE \`${source.table}\` ADD UNIQUE KEY \`HistoryEndEventID\` (\`HistoryEndEventID\`);`);
    }
  });

  it("accepts entity browsing and numeric or structured single-column keys", () => {
    expect(parseHistoryFilters(new URLSearchParams("entityType=Repair"))).toEqual({ entityType: "Repair" });
    expect(parseHistoryFilters(new URLSearchParams("entityType=Repair&recordId=11")))
      .toEqual({ entityType: "Repair", recordId: { RepairID: 11 } });
    expect(parseHistoryFilters(new URLSearchParams({ entityType: "Repair", recordId: '{"RepairID":2147483647}' })))
      .toEqual({ entityType: "Repair", recordId: { RepairID: 2147483647 } });
  });

  it("requires the complete composite estimate-line key and respects the SQL LineNumber range", () => {
    for (const LineNumber of [-2147483648, 0, 1, 2147483647]) {
      expect(parseHistoryFilters(new URLSearchParams({ entityType: "EstimateLineItem", recordId: JSON.stringify({ EstimateID: 8, LineNumber }) })))
        .toEqual({ entityType: "EstimateLineItem", recordId: { EstimateID: 8, LineNumber } });
    }
  });

  it.each([
    "", "entityType=", "entityType=Unknown", "entityType=DatabasePrincipal", "entityType=UserAccount",
    "entityType=constructor", "entityType=__proto__", "entityType=Repair&entityType=Part",
    "entityType=Repair%60%3BDROP%20TABLE%20Repair", "entityType=Repair&recordId=",
    "entityType=Repair&recordId=0", "entityType=Repair&recordId=-1", "entityType=Repair&recordId=1.5",
    "entityType=Repair&recordId=1e2", "entityType=Repair&recordId=01", "entityType=Repair&recordId=2147483648",
    "entityType=Repair&recordId=1&recordId=2", "entityType=Repair&recordId=null",
    "entityType=Repair&recordId=[]", "entityType=Repair&recordId=%7B%7D",
    "entityType=Repair&recordId=1%20OR%201=1", "entityType=EstimateLineItem&recordId=8",
  ])("rejects unsupported entities and malformed keys: %s", (query) => {
    expect(() => parseHistoryFilters(new URLSearchParams(query))).toThrow(ApiError);
  });

  it.each([
    { entityType: "EstimateLineItem", recordId: '{"EstimateID":8}' },
    { entityType: "EstimateLineItem", recordId: '{"EstimateID":8,"LineNumber":1,"Role":"Manager"}' },
    { entityType: "EstimateLineItem", recordId: '{"EstimateID":8,"LineNumber":2147483648}' },
    { entityType: "Repair", recordId: '{"AppointmentID":11}' },
    { entityType: "Repair", recordId: '{"RepairID":"11"}' },
    { entityType: "Repair", recordId: '{"RepairID":11,"__proto__":{}}' },
    { entityType: "Repair", recordId: "1".repeat(257) },
  ])("rejects incomplete, excessive or incorrectly typed keys: %j", (query) => {
    expect(() => parseHistoryFilters(new URLSearchParams(query))).toThrow(ApiError);
  });
});

describe("version history endpoint foundation", () => {
  function results(rows: unknown[], total: number | string = rows.length) {
    database.execute.mockResolvedValueOnce([[{ total }], []]).mockResolvedValueOnce([rows, []]);
  }

  it("includes an initial observed version without inventing prior actors, events, or validity", async () => {
    results([snapshot]);
    const response = await GET(request("?entityType=Repair&recordId=11"));
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual({
      records: [{ entityType: "Repair", recordId: { RepairID: 11 }, historyId: "1", version: "1", origin: "Snapshot",
        actor: null, timestamp: snapshot.timestamp, validFrom: null, validTo: null, isCurrent: true,
        startEventId: null, endEventId: null, previousVersion: null, previousValue: null,
        newValue: snapshot.newValue, closure: null }],
      total: 1, page: 1, pageSize: 25,
    });
    expect(access).toHaveBeenCalledBefore(database.getConnection);
    expect(database.commit).toHaveBeenCalledOnce();
  });

  it("returns linked before/after versions, validity periods, actors and exact BIGINT strings", async () => {
    const time = "2026-12-01 14:00:00.123456";
    results([{ ...snapshot, historyId: "9007199254740993", version: "2", origin: "Update", actorUserId: 3,
      timestamp: time, validFrom: time, startEventId: "9007199254740994",
      previousHistoryId: "1", previousVersion: "1", previousValidFrom: null, previousValidTo: time,
      previousValue: JSON.stringify({ RepairID: 11, Status: "Open", CompletionDateTime: null }),
      newValue: JSON.stringify({ RepairID: 11, Status: "In Progress", CompletionDateTime: null }),
    }]);
    const body = await (await GET(request())).json();
    expect(body.records[0]).toMatchObject({
      historyId: "9007199254740993", version: "2", actor: { userId: 3 }, timestamp: time,
      startEventId: "9007199254740994", validFrom: time,
      previousVersion: { historyId: "1", version: "1", validFrom: null, validTo: time },
      previousValue: { RepairID: 11, Status: "Open", CompletionDateTime: null },
      newValue: { RepairID: 11, Status: "In Progress", CompletionDateTime: null },
    });
  });

  it("preserves a deleted record's last version and returns its closing actor/time separately", async () => {
    const deletedAt = "2026-12-01 15:00:00.000001";
    results([{ ...snapshot, validTo: deletedAt, isCurrent: null, closeOperation: "Delete", closedByUserId: 7,
      endEventId: "44" }]);
    const row = (await (await GET(request())).json()).records[0];
    expect(row).toMatchObject({ version: "1", origin: "Snapshot", actor: null, validFrom: null,
      validTo: deletedAt, isCurrent: false, endEventId: "44", newValue: snapshot.newValue,
      closure: { operation: "Delete", timestamp: deletedAt, actor: { userId: 7 } } });
  });

  it("does not fabricate a predecessor for an insertion that reuses a deleted key", async () => {
    results([{ ...snapshot, version: "5", origin: "Insert", startEventId: "51", actorUserId: 3 }]);
    const row = (await (await GET(request())).json()).records[0];
    expect(row).toMatchObject({ version: "5", origin: "Insert", previousVersion: null, previousValue: null });
  });

  it("uses an exact count, bounds version IDs in MySQL before joins, and follows event links across key changes", async () => {
    results([], "150");
    const key = JSON.stringify({ EstimateID: 8, LineNumber: 2 });
    const response = await GET(request(`?entityType=EstimateLineItem&recordId=${encodeURIComponent(key)}&page=3&pageSize=20`));
    expect(await response.json()).toEqual({ records: [], total: 150, page: 3, pageSize: 20 });
    expect(database.execute).toHaveBeenCalledTimes(2);
    const [countQuery, countValues] = database.execute.mock.calls[0];
    expect(countQuery.sql).toBe("SELECT COUNT(*) AS total FROM `EstimateLineItemHistory` h WHERE h.`EstimateID` = ? AND h.`LineNumber` = ?");
    expect(countValues).toEqual([8, 2]);
    const [pageQuery, pageValues] = database.execute.mock.calls[1];
    expect(pageValues).toEqual([8, 2, 20, 40]);
    expect(pageQuery.sql).toMatch(/FROM \(SELECT h.HistoryID FROM `EstimateLineItemHistory` h[\s\S]*LIMIT \? OFFSET \?\) selected\s+JOIN/);
    expect(pageQuery.sql).toContain("previous.HistoryEndEventID = h.HistoryStartEventID");
    expect(pageQuery.sql).not.toMatch(/HistoryVersion\s*-\s*1|FROM AuditLog|vw_AuditTrail|SELECT \*|previous\.EstimateID = h\.EstimateID/);
    expect(pageQuery.sql).toMatch(/ORDER BY h.HistoryRecordedAt DESC, h.HistoryID DESC$/);
    expect(pageQuery.sql).not.toMatch(/HistorySessionAccount|HistoryContextID|HistoryReason|UnitPrice|LineTotal|Description/);
  });

  it("keeps both old and new composite keys when an update renames a key", async () => {
    results([{ ...snapshot, recordId: { EstimateID: 8, LineNumber: 2 }, origin: "Update",
      previousHistoryId: "6", previousVersion: "2", previousValidTo: snapshot.timestamp,
      previousValue: { EstimateID: 8, LineNumber: 1, Quantity: 2 },
      newValue: { EstimateID: 8, LineNumber: 2, Quantity: 3 } }]);
    const row = (await (await GET(request("?entityType=EstimateLineItem"))).json()).records[0];
    expect(row.recordId).toEqual({ EstimateID: 8, LineNumber: 2 });
    expect(row.previousValue).toEqual({ EstimateID: 8, LineNumber: 1, Quantity: 2 });
    expect(row.newValue).toEqual({ EstimateID: 8, LineNumber: 2, Quantity: 3 });
  });

  it.each([0, 8])("returns an empty page with the exact total %s", async (total) => {
    results([], total);
    expect(await (await GET(request("?entityType=Repair&page=99&pageSize=100"))).json())
      .toEqual({ records: [], total, page: 99, pageSize: 100 });
    expect(database.execute.mock.calls[0][1]).toEqual([]);
    expect(database.execute.mock.calls[1][1]).toEqual([100, 9800]);
  });

  it("preserves NULL fields but strips private data and unexpected nested JSON", async () => {
    results([{ ...snapshot, recordId: { RepairID: 11, SessionAccount: "private" },
      newValue: { RepairID: 11, CompletionDateTime: null, Status: "Open", RepairDescription: "private prose",
        LaborHours: { secret: "private" }, SessionAccount: "private", Reason: "private", TotalAmount: 999 },
      HistorySessionAccount: "private", HistoryReason: "private", Username: "private" }]);
    const body = await (await GET(request())).json();
    expect(body.records[0].newValue).toEqual({ RepairID: 11, Status: "Open", CompletionDateTime: null });
    expect(JSON.stringify(body)).not.toContain("private");
  });

  it("redacts personal master-record fields in SQL and at the response boundary", async () => {
    results([{ ...snapshot, recordId: { CustomerID: 8 }, newValue: { CustomerID: 8, Name: "private", Email: "private", Phone: "private" } }]);
    const body = await (await GET(request("?entityType=Customer&recordId=8"))).json();
    expect(body.records[0].newValue).toEqual({ CustomerID: 8 });
    expect(database.execute.mock.calls[1][0].sql).not.toMatch(/h\.`(Name|Email|Phone)`|previous\.`(Name|Email|Phone)`/);
  });

  it.each(["", "?entityType=Repair%60%3BDROP", "?entityType=Repair&recordId=1%20OR%201=1", "?entityType=Repair&pageSize=101", "?entityType=Repair&page=0"])(
    "rejects invalid filters/pagination before any database connection: %s", async (query) => {
      expect((await GET(request(query))).status).toBe(400);
      expect(database.getConnection).not.toHaveBeenCalled();
    },
  );

  it("returns a scoped authorization denial before any database connection", async () => {
    access.mockRejectedValueOnce(new ApiError(403, "FORBIDDEN", "Access denied."));
    expect((await GET(request())).status).toBe(403);
    expect(database.getConnection).not.toHaveBeenCalled();
  });

  it.each([
    ["ER_TABLEACCESS_DENIED_ERROR", 403], ["ER_COLUMNACCESS_DENIED_ERROR", 403],
    ["ER_ACCESS_DENIED_ERROR", 503], ["ETIMEDOUT", 503],
  ])("sanitizes %s and rolls back a failed read", async (code, status) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    database.execute.mockRejectedValueOnce(Object.assign(new Error("private SQL credentials"), { code }));
    const response = await GET(request());
    expect(response.status).toBe(status);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.text()).not.toContain("private");
    expect(database.rollback).toHaveBeenCalledOnce();
    expect(database.release).toHaveBeenCalledOnce();
    expect(log).not.toHaveBeenCalled();
  });

  it("rejects malformed or lossy BIGINT identifiers instead of emitting an inaccurate version", async () => {
    results([{ ...snapshot, historyId: 9007199254740992 }]);
    expect((await GET(request())).status).toBe(503);
    expect(database.rollback).toHaveBeenCalledOnce();
  });
});
