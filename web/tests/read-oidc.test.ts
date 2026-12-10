import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../src/lib/server/api-errors";
import { fixtureGuiRows } from "./support/gui-fixtures";

// Unit tests: only the token verifier and SQL transport are mocked. The identity
// context, policy, transaction boundary and all five route handlers are real.
const verify = vi.hoisted(() => vi.fn());
const db = vi.hoisted(() => ({ getConnection: vi.fn(), query: vi.fn(), execute: vi.fn(), beginTransaction: vi.fn(),
  commit: vi.fn(), rollback: vi.fn(), release: vi.fn(), destroy: vi.fn() }));
vi.mock("../src/lib/server/workflow-auth", () => ({ authenticateWorkflowActor: verify }));
vi.mock("../src/lib/server/db", () => ({ getDatabasePool: () => db }));
import { GET as appointments } from "../src/app/api/appointments/route";
import { GET as dashboard } from "../src/app/api/dashboard/route";
import { GET as metadata } from "../src/app/api/metadata/route";
import { GET as audit } from "../src/app/api/audit/route";
import { GET as history } from "../src/app/api/history/route";
import { authorizedReadSnapshot } from "../src/lib/server/read-authorization";

let roleType: string;
let technicianId: number | null;
beforeEach(() => {
  roleType = "Manager";
  technicianId = null;
  verify.mockResolvedValue({ userId: 1 });
  db.getConnection.mockResolvedValue(db);
  db.query.mockImplementation((options) => Promise.resolve([
    options.sql.includes("FROM UserAccount") ? [{ userId: 1, roleType, technicianId }] : [], [],
  ]));
  db.execute.mockImplementation((options) => {
    const sql = options.sql as string;
    if (sql.includes("AS indicatorName")) return Promise.resolve([fixtureGuiRows(), []]);
    if (sql.includes("SELECT ValueCode")) return Promise.resolve([[{ ValueCode: "Repair" }], []]);
    if (sql.includes("DATE_FORMAT")) return Promise.resolve([[{ date: "2026-12-01" }], []]);
    if (sql.includes("AS appointmentsScheduled")) return Promise.resolve([[{
      appointmentsScheduled: 0, repairsDated: 0, repairsCompleted: 0, lowInventoryParts: 0,
    }], []]);
    return Promise.resolve([sql.includes("COUNT(*) AS total") ? [{ total: 0 }] : [], []]);
  });
});
afterEach(() => vi.resetAllMocks());
const routes = [["appointments", appointments], ["dashboard", dashboard], ["metadata", metadata], ["audit", audit], ["history", history]] as const;
const request = () => new Request("https://app.example.invalid/api/read?entityType=Repair&role=Manager&userId=1&technicianId=2", {
  headers: { Authorization: "Bearer test-only-verifier-input" },
});

describe.each(routes)("%s read identity and authorization pipeline", (resource, get) => {
  it.each([
    ["Service Advisor", null, ["appointments", "dashboard", "metadata"]],
    ["Technician", 8, ["appointments", "metadata"]],
    ["Manager", null, ["appointments", "dashboard", "metadata", "audit", "history"]],
    ["Unknown Role", null, []],
  ] as const)("enforces current database role %s, ignoring browser claims", async (role, tech, allowed) => {
    roleType = role;
    technicianId = tech;
    const req = request();
    const response = await get(req);
    expect(verify).toHaveBeenCalledWith(req);
    const permitted = (allowed as readonly string[]).includes(resource);
    expect(response.status).toBe(permitted ? 200 : 403);
    expect(db.beginTransaction.mock.invocationCallOrder[0]).toBeLessThan(db.query.mock.invocationCallOrder[1]);
    expect(db.query.mock.calls[0][0].sql).toContain("REPEATABLE READ, READ ONLY");
    expect(db.query.mock.calls[1][1]).toEqual([1]);
    if (permitted) {
      expect(db.query).toHaveBeenCalledBefore(db.execute);
      expect(db.commit).toHaveBeenCalledOnce();
    } else {
      expect(db.execute).not.toHaveBeenCalled();
      expect(db.rollback).toHaveBeenCalledOnce();
      expect(await response.json()).toEqual({ error: { code: "FORBIDDEN", message: "Access denied." } });
    }
    expect(db.release).toHaveBeenCalledOnce();
  });

  it.each([401, 403, 503])("preserves identity failure %s without any database work", async (status) => {
    verify.mockRejectedValueOnce(new ApiError(status, "IDENTITY_DENIED", "Access unavailable."));
    const response = await get(request());
    expect(response.status).toBe(status);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    if (status === 401) expect(response.headers.get("WWW-Authenticate")).toBe("Bearer");
    expect(db.getConnection).not.toHaveBeenCalled();
  });

  it("denies an unregistered service or invalid person profile before reading business data", async () => {
    db.query.mockResolvedValue([[], []]);
    expect((await get(request())).status).toBe(403);
    expect(db.execute).not.toHaveBeenCalled();
    expect(db.rollback).toHaveBeenCalledOnce();
  });

  it("sanitizes native SELECT denial during authorization without data fallback", async () => {
    db.query.mockResolvedValueOnce([[], []]).mockRejectedValueOnce(Object.assign(new Error("private SQL credentials"), { code: "ER_TABLEACCESS_DENIED_ERROR" }));
    const response = await get(request());
    expect(response.status).toBe(403);
    expect(JSON.stringify(await response.json())).not.toContain("private");
    expect(db.execute).not.toHaveBeenCalled();
  });
});

it.each([null, 0, -1, 1.5, Number.NaN])("denies assigned scope with invalid technician id %s", async (id) => {
  roleType = "Technician";
  technicianId = id;
  expect((await appointments(request())).status).toBe(403);
  expect(db.execute).not.toHaveBeenCalled();
});
it("rejects a resource-mismatched context before connecting", async () => {
  await expect(authorizedReadSnapshot("history", { userId: 1, resource: "audit" } as never, vi.fn())).rejects.toMatchObject({ status: 403 });
  expect(db.getConnection).not.toHaveBeenCalled();
});
