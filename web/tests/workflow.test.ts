import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../src/lib/server/api-errors";

const authenticate = vi.hoisted(() => vi.fn());
vi.mock("../src/lib/server/workflow-auth", () => ({ authenticateWorkflowActor: authenticate }));
const database = vi.hoisted(() => ({ createConnection: vi.fn(), query: vi.fn(), execute: vi.fn(), end: vi.fn(), destroy: vi.fn() }));
vi.mock("mysql2/promise", () => ({ createConnection: database.createConnection }));
import { POST } from "../src/app/api/workflow/actions/route";
import { workflowCommand } from "../src/lib/server/workflow-contract";

const cases = [
  { procedure: "sp_SetServiceAppointmentStatus", entity: "ServiceAppointment", parameters: { status: "Checked In", cancellationReason: "Reviewed reason" }, values: [11, "Checked In", "Reviewed reason", 7], result: "AppointmentID" },
  { procedure: "sp_SetRepairStatus", entity: "Repair", parameters: { status: "In Progress" }, values: [11, "In Progress", 7], result: "RepairID" },
  { procedure: "sp_CompleteRepair", entity: "Repair", parameters: { technicianId: 2, parts: [{ partId: 1, qty: 2 }] }, values: [11, 2, 7, '[{"partId":1,"qty":2}]'], result: "CompletedRepairID" },
  { procedure: "sp_OverrideRepairCompletion", entity: "Repair", parameters: { reason: "Reviewed override" }, values: [11, "Reviewed override", 7], result: "RepairID" },
  { procedure: "sp_SubmitRepairEstimate", entity: "RepairEstimate", parameters: {}, values: [11, 7], result: "EstimateID" },
  { procedure: "sp_ExpireRepairEstimate", entity: "RepairEstimate", parameters: {}, values: [11, 7], result: "EstimateID" },
  { procedure: "sp_DecideRepairEstimate", entity: "RepairEstimate", parameters: { decision: "Approved" }, values: [11, "Approved", 7], result: "EstimateID" },
  { procedure: "sp_FinalizeRepairEstimate", entity: "RepairEstimate", parameters: {}, values: [11, 7], result: "EstimateID" },
  { procedure: "sp_FinalizeInvoice", entity: "Invoice", parameters: {}, values: [11, 7], result: "InvoiceID" },
];
const body = (test = cases[0]) => ({ entityType: test.entity, recordId: 11, procedureName: test.procedure, parameters: test.parameters });
const request = (value: unknown = body(), headers: Record<string, string> = {}) => new Request("https://app.example.invalid/api/workflow/actions", {
  method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(value),
});

beforeEach(() => {
  for (const name of ["MYSQL_HOST", "MYSQL_PORT", "MYSQL_SSL_CA"]) vi.stubEnv(name, "");
  vi.stubEnv("MYSQL_USER", "shop_service");
  vi.stubEnv("MYSQL_PASSWORD", "test-only-not-real");
  vi.stubEnv("MYSQL_DATABASE", "vsm_dev_test");
  vi.stubEnv("MYSQL_SOCKET_PATH", "/tmp/explicit-test.sock");
  vi.stubEnv("MYSQL_POOL_SIZE", "5");
  authenticate.mockResolvedValue({ userId: 7 });
  database.createConnection.mockResolvedValue(database);
  database.query.mockResolvedValue([[], []]);
  database.execute.mockResolvedValue([[[{ AppointmentID: 11 }], { warningStatus: 0 }], []]);
  database.end.mockResolvedValue(undefined);
});
afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); vi.restoreAllMocks(); });

describe("typed existing workflow procedure adapters", () => {
  it.each(cases)("calls $procedure with bound inputs and only the verified actor", async (test) => {
    database.execute.mockResolvedValueOnce([[[{ [test.result]: 11 }], { warningStatus: 0 }], []]);
    const response = await POST(request(body(test)));
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual({ status: "completed", entityType: test.entity, recordId: 11, procedureName: test.procedure, warnings: false });
    expect(database.execute).toHaveBeenCalledOnce();
    const [query, values] = database.execute.mock.calls[0];
    expect(query.sql).toBe(`CALL ${test.procedure}(${test.values.map(() => "?").join(", ")})`);
    expect(query.timeout).toBe(30000);
    expect(values).toEqual(test.values);
    expect(authenticate).toHaveBeenCalledBefore(database.createConnection);
    expect(database.query).toHaveBeenCalledBefore(database.execute);
    expect(database.query).toHaveBeenCalledWith({ sql: "SET SESSION autocommit = 1, completion_type = 0, time_zone = '+00:00'", timeout: 5000 });
    expect(database.end).toHaveBeenCalledOnce();
    expect(database.destroy).not.toHaveBeenCalled();
  });

  it("matches each public procedure's real parameter count and output column", () => {
    const sql = readFileSync(new URL("../../sql/04_procedures.sql", import.meta.url), "utf8");
    for (const test of cases) {
      const routine = sql.split(`CREATE PROCEDURE ${test.procedure}(`)[1].split("END //")[0];
      const signature = routine.split(")\n")[0];
      expect(signature.match(/\bIN p_/g)?.length).toBe(test.values.length);
      expect(routine).toContain(`AS ${test.result}`);
      expect(routine).toContain("CALL sp_ResolveActor(");
      expect(routine).toContain("CALL sp_ValidateWorkflowTransition(");
    }
  });

  it("does not hard-code allowable target states instead of letting the DB validate policy", () => {
    const command = workflowCommand({ ...body(cases[1]), parameters: { status: "Catalog new state" } }, { userId: 7 });
    expect(command.values).toEqual([11, "Catalog new state", 7]);
  });

  it("preserves SQL NULL parts and cancellation reason, and does not aggregate usage in the API", () => {
    expect(workflowCommand({ ...body(), parameters: { status: "Scheduled" } }, { userId: 7 }).values).toEqual([11, "Scheduled", null, 7]);
    expect(workflowCommand({ ...body(cases[2]), parameters: { technicianId: 2 } }, { userId: 7 }).values).toEqual([11, 2, 7, null]);
    const parts = [{ partId: 1, qty: 2 }, { partId: 1, qty: 3 }];
    expect(workflowCommand({ ...body(cases[2]), parameters: { technicianId: 2, parts } }, { userId: 7 }).values[3]).toBe(JSON.stringify(parts));
  });

  it.each([
    { ...body(), actorId: 1 }, { ...body(), role: "Manager" }, { ...body(), sql: "UPDATE Repair SET Status='Completed'" },
    { ...body(), procedureName: "sp_ResolveActor" }, { ...body(), procedureName: "constructor" },
    { ...body(), procedureName: "sp_SetServiceAppointmentStatus; DROP TABLE Repair" },
    { ...body(), entityType: "Invoice" }, { ...body(), recordId: 0 }, { ...body(), recordId: "11" },
    { ...body(), parameters: { status: "Checked In", actorUserId: 1 } },
    { ...body(cases[3]), parameters: { reason: " " } },
    { ...body(cases[2]), parameters: { technicianId: 2, parts: [{ partId: 1, qty: 0 }] } },
    { ...body(cases[2]), parameters: { technicianId: 2, parts: [{ partId: 1, qty: 1, unitPrice: 0 }] } },
    { ...body(cases[2]), parameters: { technicianId: 2, parts: Array(101).fill({ partId: 1, qty: 1 }) } },
  ])("rejects actor/privilege injection and malformed action data", async (value) => {
    const response = await POST(request(value));
    expect(response.status).toBe(400);
    expect(database.createConnection).not.toHaveBeenCalled();
  });
});

describe("workflow request security", () => {
  it.each([401, 403, 503])("stops before body processing or DB access on authentication status %s", async (status) => {
    authenticate.mockRejectedValueOnce(new ApiError(status, "DENIED", "Access unavailable."));
    const response = await POST(request());
    expect(response.status).toBe(status);
    if (status === 401) expect(response.headers.get("WWW-Authenticate")).toBe("Bearer");
    expect(database.createConnection).not.toHaveBeenCalled();
  });

  const origins: Record<string, string>[] = [{ Origin: "https://evil.example.invalid" }, { Origin: "null" }, { "Sec-Fetch-Site": "cross-site" }];
  it.each(origins)(
    "denies cross-origin browser mutation requests", async (headers) => {
      expect((await POST(request(body(), headers))).status).toBe(403);
      expect(authenticate).not.toHaveBeenCalled();
      expect(database.createConnection).not.toHaveBeenCalled();
    },
  );

  it("requires JSON and bounds the actual streamed request body", async () => {
    expect((await POST(request(body(), { "Content-Type": "text/plain" }))).status).toBe(415);
    expect((await POST(request({ ...body(), reason: "x".repeat(17000) }))).status).toBe(413);
    const malformed = new Request("https://app.example.invalid/api/workflow/actions", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: "{not json",
    });
    expect((await POST(malformed)).status).toBe(400);
    expect(database.createConnection).not.toHaveBeenCalled();
  });
});

describe("database authorization, failures and connection cleanup", () => {
  it.each([
    [51004, 400, "WORKFLOW_VALIDATION_FAILED"], [52004, 403, "FORBIDDEN"], [52006, 403, "FORBIDDEN"],
    [52010, 403, "FORBIDDEN"], [1370, 403, "FORBIDDEN"], [53007, 404, "RECORD_NOT_FOUND"],
    [54002, 409, "WORKFLOW_CONFLICT"], [54004, 409, "WORKFLOW_CONFLICT"],
    [54007, 409, "WORKFLOW_CONFLICT"], [1213, 409, "WORKFLOW_CONFLICT"],
    [1264, 400, "WORKFLOW_VALIDATION_FAILED"],
    [2013, 503, "WORKFLOW_OUTCOME_UNCONFIRMED"], [59001, 500, "WORKFLOW_FAILED"],
  ])("maps errno %s without leaking SQL or replaying an operation", async (errno, status, code) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    database.execute.mockRejectedValueOnce(Object.assign(new Error("private credentials SQL context"), { errno }));
    const response = await POST(request());
    expect(response.status).toBe(status);
    expect((await response.json()).error.code).toBe(code);
    expect(database.execute).toHaveBeenCalledOnce();
    expect(database.destroy).toHaveBeenCalledOnce();
    expect(database.end).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });

  it("does not create a caller transaction or use the read pool", async () => {
    await POST(request());
    expect(database.query).toHaveBeenCalledTimes(1);
    expect(database.query.mock.calls[0][0].sql).not.toMatch(/START TRANSACTION|BEGIN|COMMIT|@app_user_id|OperationContext/);
  });

  it("reports setup failure before CALL and discards a failed connection", async () => {
    database.query.mockRejectedValueOnce(new Error("setup failed"));
    const response = await POST(request());
    expect(response.status).toBe(503);
    expect((await response.json()).error.code).toBe("DATABASE_UNAVAILABLE");
    expect(database.execute).not.toHaveBeenCalled();
    expect(database.destroy).toHaveBeenCalledOnce();
  });

  it("does not conceal a successful mutation when connection shutdown fails", async () => {
    database.end.mockRejectedValueOnce(new Error("shutdown failed"));
    database.destroy.mockImplementationOnce(() => { throw new Error("destroy failed"); });
    expect((await POST(request())).status).toBe(200);
    expect(database.execute).toHaveBeenCalledOnce();
    expect(database.destroy).toHaveBeenCalledOnce();
  });

  it("retains a successful operation with a nonfatal warning without replay or diagnostic disclosure", async () => {
    database.execute.mockResolvedValueOnce([[[{ AppointmentID: 11 }], { warningStatus: 1 }], []]);
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect((await response.json()).warnings).toBe(true);
    expect(database.execute).toHaveBeenCalledOnce();
  });

  it("treats unexpected CALL output as unconfirmed rather than inventing success or retrying", async () => {
    database.execute.mockResolvedValueOnce([[[{ AppointmentID: 999 }]], []]);
    const response = await POST(request());
    expect(response.status).toBe(503);
    expect((await response.json()).error.code).toBe("WORKFLOW_OUTCOME_UNCONFIRMED");
    expect(database.execute).toHaveBeenCalledOnce();
  });

  it("bounds concurrent write sessions per process and frees the slot after completion", async () => {
    vi.stubEnv("MYSQL_POOL_SIZE", "1");
    let finish!: (value: unknown) => void;
    database.execute.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const first = POST(request());
    await vi.waitFor(() => expect(database.execute).toHaveBeenCalledOnce());
    expect((await POST(request())).status).toBe(503);
    expect(database.createConnection).toHaveBeenCalledOnce();
    finish([[[{ AppointmentID: 11 }]], []]);
    expect((await first).status).toBe(200);
    expect((await POST(request())).status).toBe(200);
    expect(database.createConnection).toHaveBeenCalledTimes(2);
  });
});
