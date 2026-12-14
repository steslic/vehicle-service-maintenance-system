import { fixtureGuiCatalog } from "./support/gui-fixtures";
import * as guiMetadata from "../src/lib/server/gui-metadata";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Identity verification and SQL responses are mocked; production policy runs normally.
const access = vi.hoisted(() => ({ metadata: vi.fn(), audit: vi.fn() }));
vi.mock("../src/lib/server/read-access", () => ({
  requireMetadataReadAccess: access.metadata,
  requireAuditReadAccess: access.audit,
}));
const database = vi.hoisted(() => ({
  getConnection: vi.fn(), query: vi.fn(), execute: vi.fn(), beginTransaction: vi.fn(),
  commit: vi.fn(), rollback: vi.fn(), release: vi.fn(), destroy: vi.fn(),
}));
vi.mock("../src/lib/server/db", () => ({ getDatabasePool: () => database }));

import { ApiError } from "../src/lib/server/api-errors";
import { GET as metadata } from "../src/app/api/metadata/route";
import { GET as audit } from "../src/app/api/audit/route";
import { parseAuditFilters } from "../src/lib/server/audit-filters";

beforeEach(() => {
  // Catalog transport is isolated here; filter-validation tests exercise its real SQL read.
  vi.spyOn(guiMetadata, "readGuiCatalog").mockResolvedValue(fixtureGuiCatalog());
  access.metadata.mockResolvedValue({ userId: 7, resource: "metadata" });
  access.audit.mockImplementation((_request, resource) => Promise.resolve({ userId: 7, resource }));
  database.getConnection.mockResolvedValue(database);
  database.query.mockImplementation((options, values) => Promise.resolve([
    options.sql.includes("FROM UserAccount") ? [{ userId: values[0], roleType: "Manager", technicianId: null }] : [], [],
  ]));
  database.beginTransaction.mockResolvedValue(undefined);
  database.commit.mockResolvedValue(undefined);
  database.rollback.mockResolvedValue(undefined);
});
afterEach(() => { vi.resetAllMocks(); vi.restoreAllMocks(); });

const auditRequest = (query = "") => new Request(`http://localhost/api/audit${query}`);

describe("workflow metadata read foundation", () => {
  it("returns database-defined states, eligible transitions and indicator labels without role matrices", async () => {
    database.execute
      .mockResolvedValueOnce([[
        { entityType: "Repair", status: "Catalog custom state", indicatorName: "repair_status", description: "Updated catalog label",
          displayOrder: 8, isInitial: 0, isTerminal: 1, locksFinancialContent: 1, RoleType: "not-for-clients" },
      ], []])
      .mockResolvedValueOnce([[
        { entityType: "Repair", fromStatus: "Source from policy", toStatus: "Target from policy", procedureName: "policy_selected_procedure",
          description: "Policy operation label", requiresReason: 1, RoleType: "not-for-clients" },
      ], []])
      .mockResolvedValueOnce([[
        { indicatorName: "repair_status", valueCode: "Catalog custom state", description: "Updated catalog label", displayOrder: 8 },
      ], []]);
    const response = await metadata(new Request("http://localhost/api/metadata"));
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual({
      states: [{ entityType: "Repair", status: "Catalog custom state", indicatorName: "repair_status", description: "Updated catalog label",
        displayOrder: 8, isInitial: false, isTerminal: true, locksFinancialContent: true }],
      transitions: [{ entityType: "Repair", fromStatus: "Source from policy", toStatus: "Target from policy",
        procedureName: "policy_selected_procedure", description: "Policy operation label", requiresReason: true }],
      indicatorValues: [{ indicatorName: "repair_status", valueCode: "Catalog custom state", description: "Updated catalog label", displayOrder: 8 }],
    });
    expect(access.metadata).toHaveBeenCalledBefore(database.getConnection);
    expect(database.execute).toHaveBeenCalledTimes(3);
    const [personQuery, personValues] = database.query.mock.calls[1];
    expect(personValues).toEqual([7]);
    expect(personQuery.sql).toContain("principal.SessionAccount = USER()");
    expect(personQuery.sql).toContain("UserRolePolicy");
    expect(personQuery.sql).toContain("technician.ActiveStatus = 1");
    const [transitionQuery, transitionValues] = database.execute.mock.calls[1];
    expect(transitionValues).toEqual([7]);
    expect(transitionQuery.sql).toContain("JOIN WorkflowTransitionRole");
    expect(transitionQuery.sql).toContain("JOIN UserAccount u ON u.RoleType = r.RoleType AND u.UserID = ?");
    expect(transitionQuery.sql).toContain("JOIN RoleProcedurePermission");
    expect(transitionQuery.sql).toContain("permission.ProcedureName = t.ProcedureName");
    expect(transitionQuery.sql).toContain("JOIN PrincipalDelegation");
    expect(transitionQuery.sql).toContain("delegation.SessionAccount = USER()");
    expect(transitionQuery.sql).toContain("delegation.ProcedureName = t.ProcedureName");
    expect(transitionQuery.sql).not.toMatch(/Manager|Technician'|Service Advisor|IN \(/);
    expect(database.execute.mock.calls[2][0].sql).toContain("WHERE EXISTS (SELECT 1 FROM WorkflowState");
    expect(database.commit).toHaveBeenCalledOnce();
    expect(database.release).toHaveBeenCalledOnce();
  });

  it("uses a newly mapped server subject and has no transition fallback when policy yields none", async () => {
    access.metadata.mockResolvedValueOnce({ userId: 12, resource: "metadata" });
    database.execute.mockResolvedValueOnce([[], []]).mockResolvedValueOnce([[], []]).mockResolvedValueOnce([[], []]);
    expect(await (await metadata(new Request("http://localhost/api/metadata"))).json()).toEqual({ states: [], transitions: [], indicatorValues: [] });
    expect(database.query.mock.calls[1][1]).toEqual([12]);
    expect(database.execute.mock.calls[1][1]).toEqual([12]);
  });

  it("denies missing/ineligible person or unregistered service without returning metadata", async () => {
    database.query.mockResolvedValue([[], []]);
    const response = await metadata(new Request("http://localhost/api/metadata"));
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: { code: "FORBIDDEN", message: "Access denied." } });
    expect(database.execute).not.toHaveBeenCalled();
    expect(database.rollback).toHaveBeenCalledOnce();
  });

  it.each([0, -1, 1.5, 2147483648, Number.NaN])("rejects invalid mapped subject %s before database access", async (userId) => {
    access.metadata.mockResolvedValueOnce({ userId, resource: "metadata" });
    expect((await metadata(new Request("http://localhost/api/metadata"))).status).toBe(403);
    expect(database.getConnection).not.toHaveBeenCalled();
  });
});

describe("audit filter parsing", () => {
  it("supports omitted, entity-only and entity-plus-ID filters", () => {
    expect(parseAuditFilters(new URLSearchParams())).toEqual({});
    expect(parseAuditFilters(new URLSearchParams("entityType=Repair"))).toEqual({ entityType: "Repair" });
    expect(parseAuditFilters(new URLSearchParams("entityType=Repair&entityId=2147483647")))
      .toEqual({ entityType: "Repair", entityId: 2147483647 });
  });

  it.each([
    "entityType=", "entityType=%20", `entityType=${"x".repeat(101)}`, "entityType=Repair&entityType=Part",
    "entityId=1", "entityType=Repair&entityId=", "entityType=Repair&entityId=0", "entityType=Repair&entityId=-1",
    "entityType=Repair&entityId=1.2", "entityType=Repair&entityId=1e2", "entityType=Repair&entityId=01",
    "entityType=Repair&entityId=2147483648", "entityType=Repair&entityId=1&entityId=2",
    "entityType=Repair&entityId=1%20OR%201=1",
  ])("rejects malformed filters %s", (query) => {
    expect(() => parseAuditFilters(new URLSearchParams(query))).toThrow(ApiError);
  });
});

describe("audit history read foundation", () => {
  const record = {
    auditId: 21, actorUserId: 7, actorCurrentName: "Current manager name", action: "Status Change", timestamp: "2026-12-01 10:00:00",
    entityType: "Repair", entityId: 11,
    previousValue: { Status: "Old catalog status", RepairDescription: "private prose" },
    newValue: { Status: "New catalog status", QuantityOnHand: 2, Email: "private", Error: "private error",
      Reason: "private reason", Unexpected: { Password: "private" }, CompletionMode: "Manager Override" },
    SessionAccount: "private-login", ErrorMessage: "private error", Name: "private name",
  };

  it("filters, counts and paginates in SQL, exposing only reviewed fields", async () => {
    database.execute.mockResolvedValueOnce([[{ ValueCode: "Repair" }], []])
      .mockResolvedValueOnce([[{ total: "61" }], []]).mockResolvedValueOnce([[record], []]);
    const response = await audit(auditRequest("?entityType=Repair&entityId=11&page=3&pageSize=20"));
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual({
      records: [{ auditId: 21, actor: { userId: 7, currentName: "Current manager name" }, action: "Status Change", timestamp: "2026-12-01 10:00:00",
        entityType: "Repair", entityId: 11, previousValue: { Status: "Old catalog status" },
        newValue: { Status: "New catalog status", QuantityOnHand: 2, CompletionMode: "Manager Override" } }],
      total: 61, page: 3, pageSize: 20,
    });
    expect(access.audit).toHaveBeenCalledBefore(database.getConnection);
    expect(database.execute.mock.calls[0][1]).toEqual(["audit_entity", "Repair"]);
    expect(database.execute.mock.calls[1][1]).toEqual(["Repair", 11]);
    const [pageQuery, pageValues] = database.execute.mock.calls[2];
    expect(pageValues).toEqual(["Repair", 11, 20, 40]);
    expect(pageQuery.sql).toContain("LEFT JOIN UserAccount actorUser ON actorUser.UserID = a.UserID");
    expect(pageQuery.sql).toContain("actorUser.Name AS actorCurrentName");
    expect(pageQuery.sql).toContain("WHERE a.AffectedEntity = ? AND a.AffectedRecordID = ?");
    expect(pageQuery.sql).toMatch(/ORDER BY a.Timestamp DESC, a.AuditLogID DESC LIMIT \? OFFSET \?/);
    expect(pageQuery.sql).toContain("JSON_EXTRACT(a.PreviousValue, '$.Status')");
    expect(pageQuery.sql).toContain("a.Action = 'Rejected'");
    expect(pageQuery.sql).toContain("AS rejectedOperation");
    expect(pageQuery.sql).toContain("AS rejectedReason");
    expect(pageQuery.sql).not.toMatch(/SELECT \*|SessionAccount|ErrorMessage|\$\.(Reason|Email|RepairDescription)/);
    expect(database.commit).toHaveBeenCalledOnce();
    expect(database.release).toHaveBeenCalledOnce();
  });

  it("supports unfiltered default pagination and preserves unknown historical actors", async () => {
    database.execute.mockResolvedValueOnce([[{ total: 1 }], []])
      .mockResolvedValueOnce([[{ ...record, actorUserId: null, entityId: null, previousValue: null, newValue: null }], []]);
    const body = await (await audit(auditRequest())).json();
    expect(body).toMatchObject({ records: [{ actor: null, entityId: null, previousValue: null, newValue: null }],
      total: 1, page: 1, pageSize: 25 });
    expect(database.execute).toHaveBeenCalledTimes(2);
    expect(database.execute.mock.calls[0][0].sql).toBe("SELECT COUNT(*) AS total FROM AuditLog a");
    expect(database.execute.mock.calls[1][1]).toEqual([25, 0]);
  });

  it("preserves a recorded UserID when its current user record is unavailable", async () => {
    database.execute.mockResolvedValueOnce([[{total:1}],[]])
      .mockResolvedValueOnce([[{...record,actorUserId:999,actorCurrentName:null}],[]]);
    const body=await(await audit(auditRequest())).json();
    expect(body.records[0].actor).toEqual({userId:999,currentName:null});
    expect(body.total).toBe(1);
  });

  it("supports an entity-only filter and empty pages beyond the total", async () => {
    database.execute.mockResolvedValueOnce([[{ ValueCode: "Part" }], []])
      .mockResolvedValueOnce([[{ total: 3 }], []]).mockResolvedValueOnce([[], []]);
    expect(await (await audit(auditRequest("?entityType=Part&page=99&pageSize=1"))).json())
      .toEqual({ records: [], total: 3, page: 99, pageSize: 1 });
    expect(database.execute.mock.calls[1][1]).toEqual(["Part"]);
    expect(database.execute.mock.calls[2][1]).toEqual(["Part", 1, 98]);
  });

  it("returns empty unfiltered history with an exact zero total", async () => {
    database.execute.mockResolvedValueOnce([[{ total: "0" }], []]).mockResolvedValueOnce([[], []]);
    expect(await (await audit(auditRequest())).json()).toEqual({ records: [], total: 0, page: 1, pageSize: 25 });
  });

  it("handles JSON strings from the driver and rejects nested or unreviewed details", async () => {
    database.execute.mockResolvedValueOnce([[{ total: 1 }], []])
      .mockResolvedValueOnce([[{ ...record, previousValue: "{}",
        newValue: JSON.stringify({ QuantityUsed: 0, Status: { private: "nested" }, Error: "private", QuantityOnHand: null }) }], []]);
    const body = await (await audit(auditRequest())).json();
    expect(body.records[0].previousValue).toEqual({});
    expect(body.records[0].newValue).toEqual({ QuantityUsed: 0 });
  });

  it.each([
    ["InvoiceLineItem", { InvoiceID: 17, Quantity: 2 }],
    ["EstimateLineItem", { EstimateID: 19, LineNumber: -1, Quantity: 2 }],
  ])("publishes approved %s line values from object and historical JSON-string payloads", async (entityType, details) => {
    database.execute.mockResolvedValueOnce([[{ total: 1 }], []]).mockResolvedValueOnce([[{
      ...record, entityType, action: "Update",
      previousValue: JSON.stringify({ ...details, Quantity: 1, Description: "private-before", UnitPrice: 25, LineTotal: 25 }),
      newValue: { ...details, Description: "private-after", UnitPrice: 25, LineTotal: 50, Error: "private SQL",
        Email: "private@example.invalid", Reason: "private-reason", Unexpected: { Quantity: 999 } },
    }], []]);
    const response = await audit(auditRequest());
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.records[0].previousValue).toEqual({ ...details, Quantity: 1 });
    expect(body.records[0].newValue).toEqual(details);
    expect(JSON.stringify(body)).not.toMatch(/private|Description|UnitPrice|LineTotal|Unexpected|Error|Email|Reason/);
    const sql = database.execute.mock.calls[1][0].sql;
    for (const field of Object.keys(details)) for (const column of ["PreviousValue", "NewValue"]) {
      expect(sql).toContain(`JSON_EXTRACT(a.${column}, '$.${field}')`);
    }
    expect(sql).not.toMatch(/\$\.(Description|UnitPrice|LineTotal|Email)/);
  });

  it("keeps missing historical line values empty and drops nested approved fields", async () => {
    database.execute.mockResolvedValueOnce([[{ total: 1 }], []]).mockResolvedValueOnce([[{
      ...record, entityType: "InvoiceLineItem", action: "Create", previousValue: null,
      newValue: JSON.stringify({ Description: "private legacy line", InvoiceID: { Error: "private" }, Quantity: [2] }),
    }], []]);
    const body = await (await audit(auditRequest())).json();
    expect(body.records[0]).toMatchObject({ previousValue: null, newValue: {} });
    expect(JSON.stringify(body)).not.toContain("private");
  });

  it("never returns change/request details for a rejected attempt or invents its actor", async () => {
    database.execute.mockResolvedValueOnce([[{ total: 1 }], []])
      .mockResolvedValueOnce([[{ ...record, action: "Rejected", actorUserId: null,
        newValue: { Status: "unvalidated secret", InvoiceID: 17, Quantity: 2, EstimateID: 19, LineNumber: 1,
          RequestedUserID: 1, Error: "private SQL" } }], []]);
    const body = await (await audit(auditRequest())).json();
    expect(body.records[0]).toMatchObject({ action: "Rejected", actor: null, previousValue: null, newValue: null });
    expect(JSON.stringify(body)).not.toMatch(/unvalidated|private|RequestedUserID/);
  });

  it("publishes only reviewed rejection codes while keeping all rejected change values null", async () => {
    database.execute.mockResolvedValueOnce([[{ total: 1 }], []]).mockResolvedValueOnce([[{ ...record,
      action: "Rejected", rejectedOperation: "sp_CompleteRepair", rejectedReason: "INSUFFICIENT_STOCK",
      previousValue: { Status: "private" }, newValue: { Procedure: "private-fake", Error: "private driver", Parts: [{ private: true }] },
    }], []]);
    const body = await (await audit(auditRequest())).json();
    expect(body.records[0]).toMatchObject({ action: "Rejected", previousValue: null, newValue: null,
      rejection: { operation: "sp_CompleteRepair", reason: "INSUFFICIENT_STOCK" } });
    expect(JSON.stringify(body)).not.toContain("private");
  });

  it.each([
    ["sp_ResolveActor", "INSUFFICIENT_STOCK", null, null],
    ["sp_CreateInvoice", "INSUFFICIENT_STOCK", null, null],
    ["sp_CompleteRepair", "private driver message", "sp_CompleteRepair", null],
    [null, "INSUFFICIENT_STOCK", null, null],
  ])("redacts malformed/unknown/mismatched rejection metadata %s / %s", async (operation, reason, expectedOperation, expectedReason) => {
    database.execute.mockResolvedValueOnce([[{ total: 1 }], []]).mockResolvedValueOnce([[{ ...record, action: "Rejected", rejectedOperation: operation, rejectedReason: reason }], []]);
    const body = await (await audit(auditRequest())).json();
    expect(body.records[0].rejection).toEqual({ operation: expectedOperation, reason: expectedReason });
    expect(JSON.stringify(body)).not.toContain("private driver");
  });

  it.each(["UnknownCatalogEntity", "Repair' OR '1'='1"])("rejects %s against the current catalog before querying audit records", async (entity) => {
    database.execute.mockResolvedValueOnce([[], []]);
    const response = await audit(auditRequest(`?entityType=${encodeURIComponent(entity)}`));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "INVALID_AUDIT_FILTER" } });
    expect(database.execute).not.toHaveBeenCalled();
    expect(database.rollback).toHaveBeenCalledOnce();
  });

  it.each(["?entityId=1", "?entityType=", "?entityType=Repair&entityId=0", "?page=0", "?pageSize=101", "?page=1&page=2"])(
    "returns structured 400 without a database connection for %s", async (query) => {
      const response = await audit(auditRequest(query));
      expect(response.status).toBe(400);
      expect((await response.json()).error.code).toMatch(/^INVALID_/);
      expect(database.getConnection).not.toHaveBeenCalled();
    },
  );
});

describe.each([
  ["metadata", () => metadata(new Request("http://localhost/api/metadata")), access.metadata],
  ["audit", () => audit(auditRequest()), access.audit],
] as const)("%s security and failure responses", (_name, get, guard) => {
  it("returns 403 when its scoped gate rejects a verified but unauthorized person", async () => {
    guard.mockRejectedValueOnce(new ApiError(403, "FORBIDDEN", "Access denied."));
    expect((await get()).status).toBe(403);
    expect(database.getConnection).not.toHaveBeenCalled();
  });

  it.each([
    ["ER_TABLEACCESS_DENIED_ERROR", 403, "FORBIDDEN"],
    ["ER_COLUMNACCESS_DENIED_ERROR", 403, "FORBIDDEN"],
    ["ER_PROCACCESS_DENIED_ERROR", 403, "FORBIDDEN"],
    ["ER_ACCESS_DENIED_ERROR", 503, "DATABASE_UNAVAILABLE"],
    ["ETIMEDOUT", 503, "DATABASE_UNAVAILABLE"],
  ])("sanitizes %s and rolls back", async (code, status, publicCode) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    database.execute.mockRejectedValueOnce(Object.assign(new Error("secret-sentinel SQL account credential"), { code }));
    const response = await get();
    expect(response.status).toBe(status);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const body = await response.json();
    expect(body.error.code).toBe(publicCode);
    expect(JSON.stringify(body)).not.toContain("secret-sentinel");
    expect(log).not.toHaveBeenCalled();
    expect(database.rollback).toHaveBeenCalledOnce();
    expect(database.release).toHaveBeenCalledOnce();
  });
});
