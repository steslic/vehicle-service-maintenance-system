import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as guiMetadata from "../src/lib/server/gui-metadata";
import { fixtureGuiCatalog, fixtureGuiRows } from "./support/gui-fixtures";

// Identity verification is mocked here; production read policy and SQL scope run normally.
const access = vi.hoisted(() => vi.fn());
vi.mock("../src/lib/server/read-access", () => ({ requireBusinessReadAccess: access }));
const database = vi.hoisted(() => ({
  getConnection: vi.fn(), query: vi.fn(), execute: vi.fn(), beginTransaction: vi.fn(),
  commit: vi.fn(), rollback: vi.fn(), release: vi.fn(), destroy: vi.fn(),
}));
vi.mock("../src/lib/server/db", () => ({ getDatabasePool: () => database }));

import { GET as appointments } from "../src/app/api/appointments/route";
import { GET as dashboard } from "../src/app/api/dashboard/route";

beforeEach(() => {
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

const request = (query = "") => new Request(`http://localhost/api/appointments${query}`);

describe("appointments handler and query foundation", () => {
  beforeEach(() => { vi.spyOn(guiMetadata, "readGuiCatalog").mockResolvedValue(fixtureGuiCatalog()); });
  it("binds the authorized technician to BOTH count and page in the same snapshot", async () => {
    database.query.mockResolvedValueOnce([[], []]).mockResolvedValueOnce([[{ userId: 7, roleType: "Technician", technicianId: 8 }], []]);
    database.execute.mockResolvedValueOnce([[{ total: 4 }], []]).mockResolvedValueOnce([[], []]);
    const response = await appointments(request("?page=2&pageSize=2&technicianId=99"));
    expect(response.status).toBe(200);
    expect(database.execute.mock.calls[0][0].sql).toContain("WHERE TechnicianID = ?");
    expect(database.execute.mock.calls[0][1]).toEqual([8]);
    expect(database.execute.mock.calls[1][0].sql).toContain("WHERE TechnicianID = ?");
    expect(database.execute.mock.calls[1][1]).toEqual([8, 2, 2]);
    expect(database.getConnection).toHaveBeenCalledOnce();
    expect(database.beginTransaction).toHaveBeenCalledOnce();
    expect(database.commit).toHaveBeenCalledOnce();
  });

  it("counts on the server and fetches only the requested page with a stable tie-breaker", async () => {
    const record = {
      appointmentId: 9, vehicleId: 1, technicianId: 2,
      appointmentDateTime: "2026-11-30 10:00:00", status: "catalog-controlled-value", estimatedDuration: 60,
    };
    database.execute.mockResolvedValueOnce([[{ total: "51" }], []]).mockResolvedValueOnce([[record], []]);
    const response = await appointments(request("?page=3&pageSize=20"));
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual({ records: [record], total: 51, page: 3, pageSize: 20 });
    expect(access).toHaveBeenCalledBefore(database.getConnection);
    expect(database.execute).toHaveBeenCalledTimes(2);
    expect(database.execute.mock.calls[0][0].sql).toBe("SELECT COUNT(*) AS total FROM ServiceAppointment");
    const [options, values] = database.execute.mock.calls[1];
    expect(options.sql).toMatch(/ORDER BY AppointmentDateTime ASC, AppointmentID ASC\s+LIMIT \? OFFSET \?/);
    expect(options.sql).not.toContain("SELECT *");
    expect(values).toEqual([20, 40]);
    expect(database.commit).toHaveBeenCalledOnce();
    expect(database.release).toHaveBeenCalledOnce();
  });

  it.each(["0", "25"])("returns an empty page with total %s", async (total) => {
    database.execute.mockResolvedValueOnce([[{ total }], []]).mockResolvedValueOnce([[], []]);
    const response = await appointments(request("?page=50&pageSize=1"));
    expect(await response.json()).toEqual({ records: [], total: Number(total), page: 50, pageSize: 1 });
    expect(database.execute.mock.calls[1][1]).toEqual([1, 49]);
  });

  it("uses default pagination", async () => {
    database.execute.mockResolvedValueOnce([[{ total: 0 }], []]).mockResolvedValueOnce([[], []]);
    expect(await (await appointments(request())).json()).toEqual({ records: [], total: 0, page: 1, pageSize: 25 });
    expect(database.execute.mock.calls[1][1]).toEqual([25, 0]);
  });

  it.each(["?page=0", "?pageSize=101", "?page=1&page=2", "?page=1%3BDROP%20TABLE%20Repair"])(
    "returns 400 for %s without opening a connection", async (query) => {
      const response = await appointments(request(query));
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: { code: "INVALID_PAGINATION" } });
      expect(database.getConnection).not.toHaveBeenCalled();
    },
  );
});

describe("dashboard handler and query foundation", () => {
  const catalogRows = () => [...fixtureGuiRows(),
    { indicatorName: "appointment_status", valueCode: "custom-appointment-state", description: "Custom appointment label", displayOrder: 7 },
    { indicatorName: "repair_status", valueCode: "custom-repair-state", description: "Custom repair label", displayOrder: 5 },
  ];
  function results(appointmentsScheduled = "3", repairsDated = "2", repairsCompleted = "1", lowInventoryParts = "4") {
    database.execute
      .mockResolvedValueOnce([[{ date: "2026-11-30" }], []])
      .mockResolvedValueOnce([catalogRows(), []])
      .mockResolvedValueOnce([[{ appointmentsScheduled, repairsDated, repairsCompleted, lowInventoryParts, revenue: "123.45" }], []])
      .mockResolvedValueOnce([[{ status: "custom-appointment-state", count: appointmentsScheduled }], []])
      .mockResolvedValueOnce([[{ status: "custom-repair-state", count: "5" }], []]);
  }

  it("returns date-bounded activity, database-defined status groups, and low-stock count", async () => {
    results();
    const response = await dashboard(new Request("http://localhost/api/dashboard"));
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const body = await response.json();
    expect(body).toMatchObject({
      date: "2026-11-30", timeZone: "UTC",
      daily: {
        appointmentsScheduled: 3,
        repairsDated: 2, repairsCompleted: 1, revenue: "123.45",
      },
      lowInventoryParts: 4,
    });
    expect(body.daily.appointmentsByStatus).toHaveLength(7);
    expect(body.daily.appointmentsByStatus.at(-1)).toEqual({status:"custom-appointment-state",label:"Custom appointment label",count:3});
    expect(body.repairsByStatus.at(-1)).toEqual({status:"custom-repair-state",label:"Custom repair label",count:5});
    expect(body.filters.fields).toEqual([{key:"date",label:"Report date (UTC)",kind:"date",min:"1000-01-01",max:"9999-12-30"}]);
    expect(access).toHaveBeenCalledBefore(database.getConnection);
    expect(database.execute).toHaveBeenCalledTimes(5);
    const [options, values] = database.execute.mock.calls[2];
    expect(options.sql).toContain("AppointmentDateTime >= ? AND AppointmentDateTime < DATE_ADD(?, INTERVAL 1 DAY)");
    expect(options.sql).toContain("RepairDateTime >= ? AND RepairDateTime < DATE_ADD(?, INTERVAL 1 DAY)");
    expect(options.sql).toContain("CompletionDateTime >= ? AND CompletionDateTime < DATE_ADD(?, INTERVAL 1 DAY)");
    expect(options.sql).toContain("QuantityOnHand < MinimumInventoryLevel");
    expect(values).toEqual(Array(8).fill("2026-11-30"));
    expect(options.sql).toContain("SUM(TotalAmount)");
    expect(options.sql).toContain("Status = 'Finalized' AND InvoiceDate >= ?");
    expect(database.execute.mock.calls[3][1]).toEqual(["2026-11-30", "2026-11-30"]);
    expect(database.execute.mock.calls[4][0].sql).toContain("GROUP BY Status ORDER BY Status ASC");
  });

  it("returns clickable catalog statuses with zero counts for an empty day", async () => {
    database.execute
      .mockResolvedValueOnce([[{ date: "2026-11-30" }], []])
      .mockResolvedValueOnce([fixtureGuiRows(), []])
      .mockResolvedValueOnce([[{ appointmentsScheduled: "0", repairsDated: "0", repairsCompleted: "0", lowInventoryParts: "0", revenue: "0.00" }], []])
      .mockResolvedValueOnce([[], []]).mockResolvedValueOnce([[], []]);
    const body = await (await dashboard(new Request("http://localhost/api/dashboard"))).json();
    expect(body.daily).toMatchObject({ appointmentsScheduled: 0, repairsDated: 0, repairsCompleted: 0, revenue: "0.00" });
    expect(body.daily.appointmentsByStatus).toHaveLength(6);
    expect(body.repairsByStatus).toHaveLength(4);
    expect([...body.daily.appointmentsByStatus,...body.repairsByStatus].every(group=>group.count===0)).toBe(true);
    expect(body.lowInventoryParts).toBe(0);
  });

  it("binds the selected day to every daily query", async () => {
    results();
    const body = await (await dashboard(new Request("http://localhost/api/dashboard?date=2024-02-29"))).json();
    expect(body.date).toBe("2024-02-29");
    expect(database.execute.mock.calls[2][1]).toEqual(Array(8).fill("2024-02-29"));
    expect(database.execute.mock.calls[3][1]).toEqual(["2024-02-29","2024-02-29"]);
  });

  it.each(["date=", "date=2026-02-29", "date=9999-12-31", "date=2026-12-01&date=2026-12-02"])("rejects malformed dashboard dates: %s", async query => {
    const response = await dashboard(new Request(`http://localhost/api/dashboard?${query}`));
    expect(response.status).toBe(400);
    expect(database.getConnection).not.toHaveBeenCalled();
  });

  it("fails closed when dashboard metadata is unavailable", async () => {
    database.execute.mockResolvedValueOnce([[{date:"2026-11-30"}],[]]).mockResolvedValueOnce([[],[]]);
    const response=await dashboard(new Request("http://localhost/api/dashboard"));
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({error:{code:"GUI_METADATA_UNAVAILABLE"}});
    expect(database.execute).toHaveBeenCalledTimes(2);
  });

  it("honors metadata date bounds on the server", async () => {
    const rows=fixtureGuiRows().map(row=>row.indicatorName==="gui_filter_appointments"&&row.valueCode==="date"
      ? {...row,description:JSON.stringify({...JSON.parse(row.description),min:"2026-01-01"})}:row);
    database.execute.mockResolvedValueOnce([[{date:"2026-11-30"}],[]]).mockResolvedValueOnce([rows,[]]);
    expect((await dashboard(new Request("http://localhost/api/dashboard?date=2024-02-29"))).status).toBe(400);
    expect(database.execute).toHaveBeenCalledTimes(2);
  });
});

describe.each([
  ["appointments", () => appointments(request())],
  ["dashboard", () => dashboard(new Request("http://localhost/api/dashboard"))],
] as const)("%s failure responses", (name, get) => {
  beforeEach(() => {
    if (name === "appointments") vi.spyOn(guiMetadata, "readGuiCatalog").mockResolvedValue(fixtureGuiCatalog());
  });
  it.each([
    ["ER_TABLEACCESS_DENIED_ERROR", 403, "FORBIDDEN"],
    ["ER_COLUMNACCESS_DENIED_ERROR", 403, "FORBIDDEN"],
    ["ER_ACCESS_DENIED_ERROR", 503, "DATABASE_UNAVAILABLE"],
    ["ECONNREFUSED", 503, "DATABASE_UNAVAILABLE"],
    ["ETIMEDOUT", 503, "DATABASE_UNAVAILABLE"],
  ])("sanitizes %s", async (code, status, publicCode) => {
    database.execute.mockRejectedValueOnce(Object.assign(new Error("sensitive-sentinel SQL credentials grants"), { code }));
    const response = await get();
    expect(response.status).toBe(status);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const body = await response.json();
    expect(body.error.code).toBe(publicCode);
    expect(JSON.stringify(body)).not.toContain("sensitive-sentinel");
    expect(database.rollback).toHaveBeenCalledOnce();
    expect(database.release).toHaveBeenCalledOnce();
  });
});
