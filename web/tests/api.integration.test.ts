import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import type { RowDataPacket } from "mysql2/promise";

// Real SQL, production read policy and real JWT verification against a local HTTPS
// issuer. No authentication, authorization, SQL driver or stored procedure mocks.
import { GET as appointments } from "../src/app/api/appointments/route";
import { GET as appointmentCreate } from "../src/app/api/appointments/create/route";
import { GET as appointmentOptions } from "../src/app/api/appointments/options/route";
import { GET as dashboard } from "../src/app/api/dashboard/route";
import { GET as repairs } from "../src/app/api/repairs/route";
import { GET as parts } from "../src/app/api/parts/route";
import { GET as invoices } from "../src/app/api/invoices/route";
import { GET as recordDetail } from "../src/app/api/records/[resource]/[recordId]/route";
import type { RecordDetail, RecordAction } from "../src/lib/record-contract";
import type { RecordOptionPage } from "../src/lib/record-options";
import { dashboardLinks } from "../src/lib/operational-contract";
import { GET as metadata } from "../src/app/api/metadata/route";
import { GET as filterMetadata } from "../src/app/api/metadata/filters/route";
import { GET as screenMetadata } from "../src/app/api/metadata/screens/route";
import { GET as history } from "../src/app/api/history/route";
import { GET as audit } from "../src/app/api/audit/route";
import { GET as temporalTrail } from "../src/app/api/audit-trail/route";
import { listTemporalTrail, parseTemporalTrailFilters } from "../src/lib/server/temporal-trail";
import { POST as workflow } from "../src/app/api/workflow/actions/route";
import { POST as login } from "../src/app/api/auth/login/route";
import { GET as callback } from "../src/app/api/auth/callback/route";
import { POST as logout } from "../src/app/api/auth/logout/route";
import { GET as sessionStatus } from "../src/app/api/auth/session/route";
import { SESSION_COOKIE, TRANSACTION_COOKIE, cookieId, loadRecord, saveRecord } from "../src/lib/server/session-store";
import * as oidc from "openid-client";
import { oidcClient } from "../src/lib/server/oidc-client";
import { getDatabasePool, closeDatabasePool } from "../src/lib/server/db";
import { historySources } from "../src/lib/server/history-sources";
import { recordedReasonRules } from "../src/lib/server/audit-rejections";
import { auditedOperations } from "../src/lib/audit-rejections";
import { administrator, apiRequest, book, issuer, manager, native, scalar, startFixture, stopFixture, technician, token } from "./support/api-fixture";


import {GET as maintenanceRead,POST as maintenanceWrite} from "../src/app/api/maintenance/[resource]/route";
import {GET as regionOptions} from "../src/app/api/maintenance/options/route";
import type {MaintenanceScreen} from "../src/lib/maintenance-contract";

const servicePolicy = JSON.parse(readFileSync(new URL("../../scripts/service-access-policy.json", import.meta.url), "utf8")) as {
  common: Record<string, string[]>; profiles: Record<string, Record<string, string[]>>;
};
function serviceColumns(table: string) {
  const columns = new Set([servicePolicy.common, ...Object.values(servicePolicy.profiles)].flatMap((profile) => profile[table] ?? []));
  return [...columns].map((column) => "`" + column + "`").join(",");
}

beforeAll(startFixture, 30000);
afterAll(stopFixture, 15000);

async function action(procedureName: string, entityType: string, recordId: number, parameters = {}, subject = "advisor") {
  return workflow(await apiRequest("workflow/actions", subject, { procedureName, entityType, recordId, parameters }));
}
async function applied(procedure: string, entity: string, id: number, parameters = {}, subject = "advisor") {
  const response = await action(procedure, entity, id, parameters, subject);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ status: "completed", recordId: id });
}
async function openRepair() {
  const appointment = await book();
  await applied("sp_SetServiceAppointmentStatus", "ServiceAppointment", appointment, { status: "Checked In" });
  await applied("sp_SetServiceAppointmentStatus", "ServiceAppointment", appointment, { status: "In Progress" });
  const repair = await native("CALL sp_CreateRepair(?,UTC_TIMESTAMP(),'Diagnostic','Private API fixture',1,NULL)", [appointment]);
  await applied("sp_SetRepairStatus", "Repair", repair, { status: "In Progress" }, "technician");
  return { appointment, repair };
}

describe("real MySQL stored procedures and protected identity", () => {
  it("uses a registered restricted service without DML, grant options or internal EXECUTE", async () => {
    const [grants] = await getDatabasePool().query<RowDataPacket[]>("SHOW GRANTS");
    const text = grants.map((row) => Object.values(row).join(" ")).join("\n");
    expect(text).not.toMatch(/ALL PRIVILEGES|WITH GRANT OPTION|GRANT (?:INSERT|UPDATE|DELETE)|sp_ResolveActor|sp_ActorForWrite|sp_ValidateWorkflowTransition/);
    expect(await scalar("SELECT PrincipalType FROM DatabasePrincipal WHERE SessionAccount='shop_service@localhost'" )).toBe("Service");
    await expect(getDatabasePool().query("CALL sp_ResolveActor(1,'sp_CompleteRepair',@actor)")).rejects.toMatchObject({ errno: 1370 });
    await expect(getDatabasePool().query("UPDATE Part SET QuantityOnHand=QuantityOnHand WHERE PartID=1")).rejects.toMatchObject({ errno: 1142 });
    expect(await scalar("SELECT COUNT(*) FROM OperationContext")).toBe(0);
  });

  it("completes repair/stock, estimate approval/finalization, invoice finalization and expiration through real APIs", async () => {
    const { appointment, repair } = await openRepair();
    const stock = Number(await scalar("SELECT QuantityOnHand FROM Part WHERE PartID=1"));
    await applied("sp_CompleteRepair", "Repair", repair, { technicianId: 1, parts: [{ partId: 1, qty: 1 }] }, "technician");
    expect(await scalar("SELECT Status FROM Repair WHERE RepairID=?", [repair])).toBe("Completed");
    expect(Number(await scalar("SELECT QuantityOnHand FROM Part WHERE PartID=1"))).toBe(stock - 1);
    expect(await scalar("SELECT HistoryUserID FROM RepairHistory WHERE RepairID=? AND HistoryIsCurrent=1", [repair])).toBe(3);
    expect(await scalar("SELECT SessionAccount FROM AuditLog WHERE AffectedEntity='Repair' AND AffectedRecordID=? AND Action='Complete' ORDER BY AuditLogID DESC LIMIT 1", [repair])).toBe("shop_service@localhost");
    expect(await scalar("SELECT COUNT(*) FROM AuditLog a JOIN RepairHistory h ON h.HistoryContextID=a.ContextID WHERE a.AffectedEntity='Repair' AND a.AffectedRecordID=? AND a.Action='Complete' AND a.UserID=3 AND h.RepairID=? AND h.HistoryUserID=3", [repair, repair])).toBe(1);
    await applied("sp_SetServiceAppointmentStatus", "ServiceAppointment", appointment, { status: "Completed" });
    const estimate = await native("CALL sp_CreateRepairEstimate(?,UTC_DATE(),25,NULL)", [appointment]);
    await native("CALL sp_CreateEstimateLineItem(?,1,'Private fixture line',1,25,NULL)", [estimate]);
    await applied("sp_SubmitRepairEstimate", "RepairEstimate", estimate);
    await applied("sp_DecideRepairEstimate", "RepairEstimate", estimate, { decision: "Approved" }, "manager");
    await applied("sp_FinalizeRepairEstimate", "RepairEstimate", estimate);
    const invoice = await native("CALL sp_CreateInvoice(?,UTC_DATE(),25,NULL)", [appointment]);
    await native("CALL sp_CreateInvoiceLineItem(?,'Private fixture line',1,25,NULL)", [invoice]);
    await applied("sp_FinalizeInvoice", "Invoice", invoice);
    const expiredAppointment = await book();
    const expired = await native("CALL sp_CreateRepairEstimate(?,UTC_DATE(),25,NULL)", [expiredAppointment]);
    await native("CALL sp_CreateEstimateLineItem(?,1,'Private fixture line',1,25,NULL)", [expired]);
    await applied("sp_SubmitRepairEstimate", "RepairEstimate", expired);
    await applied("sp_ExpireRepairEstimate", "RepairEstimate", expired);
    expect(await scalar("SELECT Status FROM RepairEstimate WHERE EstimateID=?", [estimate])).toBe("Finalized");
    expect(await scalar("SELECT Status FROM Invoice WHERE InvoiceID=?", [invoice])).toBe("Finalized");
    expect(await scalar("SELECT Status FROM RepairEstimate WHERE EstimateID=?", [expired])).toBe("Expired");
    expect(await scalar("SELECT COUNT(*) FROM OperationContext")).toBe(0);
    expect(await scalar("SELECT COUNT(*) FROM TemporalWriteContext")).toBe(0);
  });

  it("enforces generic-completion denial, mandatory override reason and manager-only override", async () => {
    const { repair } = await openRepair();
    expect((await action("sp_SetRepairStatus", "Repair", repair, { status: "Completed" }, "technician")).status).toBe(403);
    expect((await action("sp_OverrideRepairCompletion", "Repair", repair, { reason: " " }, "manager")).status).toBe(400);
    expect((await action("sp_OverrideRepairCompletion", "Repair", repair, { reason: "Unprivileged request" }, "technician")).status).toBe(403);
    const stock = await scalar("SELECT QuantityOnHand FROM Part WHERE PartID=1");
    await applied("sp_OverrideRepairCompletion", "Repair", repair, { reason: "Verified private fixture override" }, "manager");
    expect(await scalar("SELECT QuantityOnHand FROM Part WHERE PartID=1")).toBe(stock);
    expect(await scalar("SELECT HistoryUserID FROM RepairHistory WHERE RepairID=? AND HistoryIsCurrent=1", [repair])).toBe(1);
    expect(await scalar("SELECT HistoryReason FROM RepairHistory WHERE RepairID=? AND HistoryIsCurrent=1", [repair])).toBe("Verified private fixture override");
    expect(await scalar("SELECT COUNT(*) FROM OperationContext")).toBe(0);
  });

  it("rejects invalid transitions without changing version history", async () => {
    const id = await book();
    const versions = await scalar("SELECT COUNT(*) FROM ServiceAppointmentHistory WHERE AppointmentID=?", [id]);
    expect((await action("sp_SetServiceAppointmentStatus", "ServiceAppointment", id, { status: "Completed" })).status).toBe(409);
    expect(await scalar("SELECT COUNT(*) FROM ServiceAppointmentHistory WHERE AppointmentID=?", [id])).toBe(versions);
    expect(await scalar("SELECT Status FROM ServiceAppointment WHERE AppointmentID=?", [id])).toBe("Scheduled");
  });

  it("rechecks service delegation for every call instead of trusting a valid token", async () => {
    const id = await book();
    await administrator.execute("DELETE FROM PrincipalDelegation WHERE SessionAccount='shop_service@localhost' AND UserID=2 AND ProcedureName='sp_SetServiceAppointmentStatus'");
    try {
      expect((await action("sp_SetServiceAppointmentStatus", "ServiceAppointment", id, { status: "Checked In" })).status).toBe(403);
      expect(await scalar("SELECT Status FROM ServiceAppointment WHERE AppointmentID=?", [id])).toBe("Scheduled");
    } finally {
      await administrator.execute("INSERT INTO PrincipalDelegation (SessionAccount,UserID,ProcedureName) VALUES ('shop_service@localhost',2,'sp_SetServiceAppointmentStatus')");
    }
  });

  it("preserves native EXECUTE denial independently of delegation", async () => {
    const id = await book();
    await administrator.query(`REVOKE EXECUTE ON PROCEDURE \`${process.env.MYSQL_DATABASE}\`.sp_SetServiceAppointmentStatus FROM 'shop_service_calls'@'%'`);
    try {
      expect((await action("sp_SetServiceAppointmentStatus", "ServiceAppointment", id, { status: "Checked In" })).status).toBe(403);
    } finally {
      await administrator.query(`GRANT EXECUTE ON PROCEDURE \`${process.env.MYSQL_DATABASE}\`.sp_SetServiceAppointmentStatus TO 'shop_service_calls'@'%'`);
    }
  });

  it("enforces current role entitlement even when native EXECUTE and delegation still exist", async () => {
    const id = await book();
    await administrator.execute("DELETE FROM RoleProcedurePermission WHERE RoleType='Service Advisor' AND ProcedureName='sp_SetServiceAppointmentStatus'");
    try {
      expect((await action("sp_SetServiceAppointmentStatus", "ServiceAppointment", id, { status: "Checked In" })).status).toBe(403);
    } finally {
      await administrator.execute("INSERT INTO RoleProcedurePermission (RoleType,ProcedureName) VALUES ('Service Advisor','sp_SetServiceAppointmentStatus')");
    }
  });

  it("rejects a misregistered service principal rather than treating it as a human fallback", async () => {
    const id = await book();
    await administrator.execute("UPDATE DatabasePrincipal SET PrincipalType='Person',UserID=1 WHERE SessionAccount='shop_service@localhost'");
    try {
      expect((await action("sp_SetServiceAppointmentStatus", "ServiceAppointment", id, { status: "Checked In" }, "manager")).status).toBe(403);
      expect((await metadata(await apiRequest("metadata", "manager"))).status).toBe(403);
    } finally {
      await administrator.execute("UPDATE DatabasePrincipal SET PrincipalType='Service',UserID=NULL WHERE SessionAccount='shop_service@localhost'");
    }
  });

  it("keeps the verified mapped actor despite signed role/user claims and caller session hints", async () => {
    const id = await book();
    const response = await workflow(await apiRequest("workflow/actions", "advisor", {
      entityType: "ServiceAppointment", recordId: id, procedureName: "sp_SetServiceAppointmentStatus", parameters: { status: "Checked In" },
    }, { userId: 1, actorId: 1, role: "Manager" }));
    expect(response.status).toBe(200);
    const connection = await getDatabasePool().getConnection();
    try {
      await connection.query("SET @app_user_id=1");
      await connection.execute("CALL sp_SetServiceAppointmentStatus(?,'In Progress',NULL,2)", [id]);
    } finally { connection.destroy(); }
    expect(await scalar("SELECT UserID FROM AuditLog WHERE AffectedEntity='ServiceAppointment' AND AffectedRecordID=? ORDER BY AuditLogID DESC LIMIT 1", [id])).toBe(2);
    expect(await scalar("SELECT COUNT(*) FROM OperationContext")).toBe(0);
  });

  it("never expands the nine-procedure API allowlist", async () => {
    expect((await action("sp_CreateRepair", "Repair", 1)).status).toBe(400);
    expect((await action("sp_ResolveActor", "Repair", 1)).status).toBe(400);
  });
});

describe("real JWT verification against local HTTPS JWKS, not an external OIDC login", () => {
  it.each([
    ["advisor", { aud: "wrong-api" }, 401], ["advisor", { exp: 1 }, 401],
    ["unmapped", {}, 403],
  ] as const)("rejects subject %s with invalid claims or mapping", async (subject, claims, status) => {
    const response = await workflow(await apiRequest("workflow/actions", subject, {}, claims));
    expect(response.status).toBe(status);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });

  it("challenges missing credentials on reads and writes when authentication is configured", async () => {
    const response = await workflow(new Request("https://app.example.invalid/api/workflow/actions", { method: "POST" }));
    expect(response.status).toBe(401);
    expect(response.headers.get("WWW-Authenticate")).toBe("Bearer");
  });

  it("rejects a tampered signature using the real remote JWKS verifier", async () => {
    const parts = (await token()).split(".");
    parts[2] = (parts[2][0] === "A" ? "B" : "A") + parts[2].slice(1);
    const response = await workflow(new Request("https://app.example.invalid/api/workflow/actions", {
      method: "POST", headers: { Authorization: `Bearer ${parts.join(".")}` },
    }));
    expect(response.status).toBe(401);
  });

  it("returns a sanitized provider failure without attempting a workflow", async () => {
    process.env.WORKFLOW_AUTH_JWKS_URL = issuer + "unavailable";
    try {
      const response = await workflow(await apiRequest("workflow/actions", "advisor", {}));
      expect(response.status).toBe(503);
      expect((await response.json()).error.code).toBe("AUTHENTICATION_UNAVAILABLE");
    } finally { process.env.WORKFLOW_AUTH_JWKS_URL = issuer + "jwks"; }
  });

  it("reports a real database login failure without exposing credentials", async () => {
    const original = process.env.MYSQL_PASSWORD;
    await closeDatabasePool();
    process.env.MYSQL_PASSWORD = "deliberately-invalid-private-fixture-password";
    try {
      const response = await action("sp_SetRepairStatus", "Repair", 1, { status: "In Progress" }, "technician");
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ error: { code: "DATABASE_UNAVAILABLE", message: "Service temporarily unavailable." } });
      expect((await metadata(await apiRequest("metadata", "manager"))).status).toBe(503);
    } finally { process.env.MYSQL_PASSWORD = original; await closeDatabasePool(); }
  });

  it("requires a verified bearer token on every protected read", async () => {
    for (const get of [appointments, dashboard, metadata, audit, history]) {
      expect((await get(new Request("https://app.example.invalid/api/read?entityType=Repair"))).status).toBe(401);
    }
  });
});

describe("real MySQL reads under the production authorization policy", () => {
  it("matches technician native-view visibility for both page rows and total, ignoring signed scope claims", async () => {
    const excluded = await book(2);
    await book(1);
    const [reference] = await technician.query<RowDataPacket[]>(
      "SELECT AppointmentID FROM vw_MyAppointments ORDER BY AppointmentDateTime ASC, AppointmentID ASC",
    );
    expect(reference.length).toBeGreaterThan(2);
    expect(reference.map((row) => row.AppointmentID)).not.toContain(excluded);
    const response = await appointments(await apiRequest("appointments?page=2&pageSize=2&technicianId=2&role=Manager", "technician", undefined,
      { role: "Manager", userId: 1, technicianId: 2 }));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.total).toBe(reference.length);
    expect(body.records.map((row: { appointmentId: number }) => row.appointmentId)).toEqual(reference.slice(2, 4).map((row) => row.AppointmentID));
    expect(body.records.every((row: { technicianId: number }) => row.technicianId === 1)).toBe(true);
    const empty = await (await appointments(await apiRequest("appointments?page=999&pageSize=1", "technician"))).json();
    expect(empty.records).toEqual([]);
    expect(empty.total).toBe(reference.length);
  });

  it("enforces every role/resource combination using production policy", async () => {
    const reads = [["appointments", appointments], ["dashboard", dashboard], ["metadata", metadata],
      ["audit", audit], ["history?entityType=Repair", history], ["repairs", repairs], ["parts", parts], ["invoices", invoices]] as const;
    for (const [subject, allowed] of [["advisor", [200, 200, 200, 403, 403, 200, 200, 200]],
      ["technician", [200, 403, 200, 403, 403, 200, 200, 403]], ["manager", [200, 200, 200, 200, 200, 200, 200, 200]]] as const) {
      for (let index = 0; index < reads.length; index++) {
        const [path, get] = reads[index];
        expect((await get(await apiRequest(path, subject))).status, `${subject} ${path}`).toBe(allowed[index]);
      }
    }
  });

  it("rechecks database role changes even with the same previously issued manager token", async () => {
    const bearer = await token("manager");
    const req = () => new Request("https://app.example.invalid/api/audit", { headers: { Authorization: `Bearer ${bearer}` } });
    expect((await audit(req())).status).toBe(200);
    await administrator.execute("UPDATE UserAccount SET RoleType='Service Advisor' WHERE UserID=1");
    try {
      expect((await audit(req())).status).toBe(403);
      expect((await history(await apiRequest("history?entityType=Repair", "manager"))).status).toBe(403);
      expect((await appointments(await apiRequest("appointments", "manager"))).status).toBe(200);
    } finally {
      await administrator.execute("UPDATE UserAccount SET RoleType='Manager' WHERE UserID=1");
    }
    expect((await audit(req())).status).toBe(200);
  });

  it("denies inactive technicians before metadata or assigned appointment reads", async () => {
    await administrator.execute("UPDATE Technician SET ActiveStatus=0 WHERE TechnicianID=1");
    try {
      expect((await metadata(await apiRequest("metadata", "technician"))).status).toBe(403);
      expect((await appointments(await apiRequest("appointments", "technician"))).status).toBe(403);
    } finally { await administrator.execute("UPDATE Technician SET ActiveStatus=1 WHERE TechnicianID=1"); }
  });

  it("requires native SELECT on authorization profiles independently of JWT and application grants", async () => {
    await administrator.query(`REVOKE SELECT (${serviceColumns("UserAccount")}) ON \`${process.env.MYSQL_DATABASE}\`.UserAccount FROM 'shop_service_calls'@'%'`);
    try {
      for (const [path, get] of [["appointments", appointments], ["dashboard", dashboard], ["metadata", metadata],
        ["audit", audit], ["history?entityType=Repair", history]] as const) {
        const response = await get(await apiRequest(path, "manager"));
        expect(response.status).toBe(403);
        expect(await response.json()).toEqual({ error: { code: "FORBIDDEN", message: "Access denied." } });
      }
    } finally {
      await administrator.query(`GRANT SELECT (${serviceColumns("UserAccount")}) ON \`${process.env.MYSQL_DATABASE}\`.UserAccount TO 'shop_service_calls'@'%'`);
    }
  });

  it("filters metadata by the mapped person's current role/procedure/delegation policy", async () => {
    const tech = await metadata(await apiRequest("metadata", "technician"));
    expect(tech.status).toBe(200);
    const body = await tech.json();
    expect(body.states.length).toBe(Number(await scalar("SELECT COUNT(*) FROM WorkflowState WHERE EntityType IN ('Repair','ServiceAppointment')")));
    expect(body.transitions.some((row: { procedureName: string }) => row.procedureName === "sp_CompleteRepair")).toBe(true);
    expect(body.transitions.some((row: { procedureName: string }) => row.procedureName === "sp_OverrideRepairCompletion")).toBe(false);
    expect(body.transitions.some((row: { procedureName: string }) => row.procedureName === "sp_DecideRepairEstimate")).toBe(false);
    const manager = await (await metadata(await apiRequest("metadata", "manager"))).json();
    expect(manager.transitions.some((row: { procedureName: string }) => row.procedureName === "sp_OverrideRepairCompletion")).toBe(true);
  });

  it("does not cache a revoked workflow permission in metadata", async () => {
    await administrator.execute("DELETE FROM RoleProcedurePermission WHERE RoleType='Technician' AND ProcedureName='sp_SetRepairStatus'");
    try {
      const body = await (await metadata(await apiRequest("metadata", "technician"))).json();
      expect(body.transitions.some((row: { procedureName: string }) => row.procedureName === "sp_SetRepairStatus")).toBe(false);
    } finally {
      await administrator.execute("INSERT INTO RoleProcedurePermission (RoleType,ProcedureName) VALUES ('Technician','sp_SetRepairStatus')");
    }
  });

  it("executes real MySQL LIMIT/OFFSET, ordering and exact total counts", async () => {
    const [reference] = await administrator.query<RowDataPacket[]>("SELECT AppointmentID,AppointmentDateTime FROM ServiceAppointment");
    reference.sort((a, b) => String(a.AppointmentDateTime).localeCompare(String(b.AppointmentDateTime)) || a.AppointmentID - b.AppointmentID);
    const response = await appointments(await apiRequest("appointments?page=2&pageSize=3"));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.total).toBe(reference.length);
    expect(body.records.map((row: { appointmentId: number }) => row.appointmentId)).toEqual(reference.slice(3, 6).map((row) => row.AppointmentID));
    expect(body.page).toBe(2);
    expect(body.pageSize).toBe(3);
    const empty = await (await appointments(await apiRequest("appointments?page=999&pageSize=1"))).json();
    expect(empty.records).toEqual([]);
    expect(empty.total).toBe(reference.length);
    expect((await appointments(await apiRequest("appointments?pageSize=101"))).status).toBe(400);
    expect((await dashboard(await apiRequest("dashboard", "manager"))).status).toBe(200);
  });

  it.each(Object.keys(historySources))("reads existing %s mirrored versions with validity/actor metadata", async (entityType) => {
    const response = await history(await apiRequest(`history?entityType=${entityType}&pageSize=2`, "manager"));
    expect(response.status).toBe(200);
    const body = await response.json();
    const source = historySources[entityType as keyof typeof historySources];
    expect(body.total).toBe(Number(await scalar(`SELECT COUNT(*) FROM \`${source.table}\``)));
    expect(body.records.length).toBeLessThanOrEqual(2);
    for (const row of body.records) {
      expect(typeof row.historyId).toBe("string");
      expect(typeof row.version).toBe("string");
      expect(row).toHaveProperty("validFrom");
      expect(row).toHaveProperty("validTo");
      expect(row).toHaveProperty("actor");
      expect(row).toHaveProperty("timestamp");
    }
  });

  it("filters and orders real temporal versions, preserves Snapshot unknowns and projects old/new state", async () => {
    const { repair } = await openRepair();
    await applied("sp_OverrideRepairCompletion", "Repair", repair, { reason: "Private history check" }, "manager");
    const body = await (await history(await apiRequest(`history?entityType=Repair&recordId=${repair}&pageSize=1&page=1`, "manager"))).json();
    expect(body.total).toBe(3);
    expect(body.records[0]).toMatchObject({ recordId: { RepairID: repair }, version: "3", actor: { userId: 1 },
      previousValue: { Status: "In Progress" }, newValue: { Status: "Completed" } });
    expect(body.records[0].previousVersion.validTo).toBe(body.records[0].validFrom);
    const initial = await (await history(await apiRequest(`history?entityType=Repair&recordId=${repair}&pageSize=1&page=3`, "manager"))).json();
    expect(initial.records[0].origin).toBe("Insert");
    expect(initial.records[0].previousValue).toBeNull();
    const snapshot = await (await history(await apiRequest("history?entityType=Customer&recordId=1", "manager"))).json();
    expect(snapshot.records[0]).toMatchObject({ origin: "Snapshot", actor: null, validFrom: null, previousValue: null });
    expect(snapshot.records[0].newValue).toEqual({ CustomerID: 1 });
    expect(JSON.stringify(snapshot)).not.toMatch(/Phone|Email|Name|SessionAccount/);
  });

  it("filters operational audit in MySQL and denies nonmanager fixture reads", async () => {
    const id = Number(await scalar("SELECT MAX(AffectedRecordID) FROM AuditLog WHERE AffectedEntity='Repair'"));
    const body = await (await audit(await apiRequest(`audit?entityType=Repair&entityId=${id}&pageSize=1`, "manager"))).json();
    expect(body.total).toBe(Number(await scalar("SELECT COUNT(*) FROM AuditLog WHERE AffectedEntity='Repair' AND AffectedRecordID=?", [id])));
    expect(body.records).toHaveLength(1);
    expect(body.records[0]).toMatchObject({ entityType: "Repair", entityId: id });
    expect((await history(await apiRequest("history?entityType=Repair", "technician"))).status).toBe(403);
    expect((await history(await apiRequest("history?entityType=Repair&recordId=0", "manager"))).status).toBe(400);
  });

  it("publishes safe trigger-recorded invoice-line creation, update and deletion details without rewriting audit rows", async () => {
    const { appointment, repair } = await openRepair();
    await applied("sp_CompleteRepair", "Repair", repair, { technicianId: 1, parts: [] }, "technician");
    await applied("sp_SetServiceAppointmentStatus", "ServiceAppointment", appointment, { status: "Completed" });
    const invoice = await native("CALL sp_CreateInvoice(?,UTC_DATE(),25,NULL)", [appointment]);
    const previousAuditId = Number(await scalar("SELECT COALESCE(MAX(AuditLogID),0) FROM AuditLog"));
    await native("CALL sp_CreateInvoiceLineItem(?,'Private audit fixture line',2,12.50,NULL)", [invoice]);
    // This procedure returns InvoiceID before InvoiceLineItemID; native() reads
    // the first result column, so resolve the actual new line key explicitly.
    const line = Number(await scalar("SELECT InvoiceLineItemID FROM InvoiceLineItem WHERE InvoiceID=? ORDER BY InvoiceLineItemID DESC LIMIT 1", [invoice]));
    await native("CALL sp_UpdateInvoiceLineItem(?,'Private audit fixture update',3,12.50,NULL)", [line]);
    await native("CALL sp_DeleteInvoiceLineItem(?,NULL)", [line]);
    const query = "SELECT * FROM AuditLog WHERE AffectedEntity='InvoiceLineItem' AND AffectedRecordID=? ORDER BY AuditLogID";
    const [stored] = await administrator.execute<RowDataPacket[]>(query, [line]);
    // Limit lifecycle assertions to this fixture's events, preserving older history.
    const created = stored.filter(entry => entry.AuditLogID > previousAuditId);
    expect(created).toHaveLength(3);
    expect(created[0].NewValue).toMatchObject({ InvoiceID: invoice, Quantity: 2, Description: "Private audit fixture line", UnitPrice: 12.5 });
    const path = `audit?entityType=InvoiceLineItem&entityId=${line}&sort=auditId&direction=asc&pageSize=100`;
    const response = await audit(await apiRequest(path, "manager"));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.total).toBe(stored.length);
    expect(body.records.filter((entry: {auditId:number}) => entry.auditId > previousAuditId)
      .map((entry: {action:string;previousValue:unknown;newValue:unknown}) =>
      ({action:entry.action, before:entry.previousValue, after:entry.newValue}))).toEqual([
      {action:"Create", before:null, after:{InvoiceID:invoice,Quantity:2}},
      {action:"Update", before:{InvoiceID:invoice,Quantity:2}, after:{InvoiceID:invoice,Quantity:3}},
      {action:"Delete", before:{InvoiceID:invoice,Quantity:3}, after:null},
    ]);
    expect(JSON.stringify(body)).not.toMatch(/Private audit|Description|UnitPrice|LineTotal|Error|SessionAccount|ContextID/);
    for (const subject of ["advisor", "technician"]) expect((await audit(await apiRequest(path, subject))).status).toBe(403);
    const [unchanged] = await administrator.execute<RowDataPacket[]>(query, [line]);
    expect(unchanged).toEqual(stored);
  });

  it("searches complete composite history keys and orders equal snapshot timestamps deterministically", async () => {
    const [lines] = await administrator.query<RowDataPacket[]>("SELECT EstimateID,LineNumber FROM EstimateLineItemHistory ORDER BY HistoryID LIMIT 1");
    const key = { EstimateID: lines[0].EstimateID, LineNumber: lines[0].LineNumber };
    const body = await (await history(await apiRequest(`history?entityType=EstimateLineItem&recordId=${encodeURIComponent(JSON.stringify(key))}`, "manager"))).json();
    expect(body.total).toBe(Number(await scalar("SELECT COUNT(*) FROM EstimateLineItemHistory WHERE EstimateID=? AND LineNumber=?", [key.EstimateID, key.LineNumber])));
    expect(body.records.length).toBeGreaterThan(0);
    for (const row of body.records) expect(row.recordId).toEqual(key);
    const [snapshots] = await administrator.query<RowDataPacket[]>("SELECT HistoryID,HistoryRecordedAt FROM CustomerHistory");
    snapshots.sort((a, b) => String(b.HistoryRecordedAt).localeCompare(String(a.HistoryRecordedAt))
      || (BigInt(a.HistoryID) < BigInt(b.HistoryID) ? 1 : -1));
    const page = await (await history(await apiRequest("history?entityType=Customer&page=2&pageSize=2", "manager"))).json();
    expect(page.records.map((row: { historyId: string }) => row.historyId)).toEqual(snapshots.slice(2, 4).map((row) => String(row.HistoryID)));
    expect(page.total).toBe(snapshots.length);
  });

  it("retains real deleted versions and does not invent a predecessor when their key is reused", async () => {
    const appointment = await book();
    const estimate = await native("CALL sp_CreateRepairEstimate(?,UTC_DATE(),25,NULL)", [appointment]);
    await native("CALL sp_CreateEstimateLineItem(?,1,'Delete fixture',1,25,NULL)", [estimate]);
    await native("CALL sp_DeleteEstimateLineItem(?,1,NULL)", [estimate]);
    const key = encodeURIComponent(JSON.stringify({ EstimateID: estimate, LineNumber: 1 }));
    const path = `history?entityType=EstimateLineItem&recordId=${key}`;
    const deleted = await (await history(await apiRequest(path, "manager"))).json();
    expect(deleted.total).toBe(1);
    expect(deleted.records[0]).toMatchObject({ origin: "Insert", version: "1", isCurrent: false,
      actor: { userId: 2 }, newValue: { EstimateID: estimate, LineNumber: 1, Quantity: 1 },
      closure: { operation: "Delete", actor: { userId: 2 } } });
    expect(deleted.records[0].validTo).not.toBeNull();
    await native("CALL sp_CreateEstimateLineItem(?,1,'Recreated fixture',1,25,NULL)", [estimate]);
    const recreated = await (await history(await apiRequest(path, "manager"))).json();
    expect(recreated.total).toBe(2);
    expect(recreated.records[0]).toMatchObject({ origin: "Insert", version: "2", isCurrent: true,
      previousValue: null, previousVersion: null, closure: null });
  });

  it("preserves native SELECT denial even when the test-only read scope permits a manager", async () => {
    await administrator.query(`REVOKE SELECT (${serviceColumns("RepairHistory")}) ON \`${process.env.MYSQL_DATABASE}\`.RepairHistory FROM 'shop_service_calls'@'%'`);
    await closeDatabasePool();
    try {
      expect((await history(await apiRequest("history?entityType=Repair", "manager"))).status).toBe(403);
    } finally {
      await administrator.query(`GRANT SELECT (${serviceColumns("RepairHistory")}) ON \`${process.env.MYSQL_DATABASE}\`.RepairHistory TO 'shop_service_calls'@'%'`);
      await closeDatabasePool();
    }
  });
});

describe("Day 6 grids and audit search against real MySQL", () => {
  it.each([
    ["appointments", appointments, "ServiceAppointment", "AppointmentID", "appointmentId", "status", "Status"],
    ["repairs", repairs, "Repair", "RepairID", "repairId", "status", "Status"],
    ["parts", parts, "Part", "PartID", "partId", "quantityOnHand", "QuantityOnHand"],
    ["invoices", invoices, "Invoice", "InvoiceID", "invoiceId", "totalAmount", "TotalAmount"],
  ] as const)("sorts and paginates %s in SQL with unique tie-breakers", async (path, handler, table, primary, property, sort, column) => {
    // These identifiers come from this fixed test table, never browser input.
    const [reference] = await administrator.query<RowDataPacket[]>(`SELECT ${primary} AS id FROM ${table} ORDER BY ${column} DESC, ${primary} DESC LIMIT 2 OFFSET 2`);
    const response = await handler(await apiRequest(`${path}?sort=${sort}&direction=desc&page=2&pageSize=2`, "manager"));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.records.map((row: Record<string, number>) => row[property])).toEqual(reference.map(row => row.id));
    expect(body.total).toBe(Number(await scalar(`SELECT COUNT(*) FROM ${table}`)));
    expect(body).toMatchObject({ page: 2, pageSize: 2 });
  });

  it("retains native filters and assigned-only counts when sorting", async () => {
    const response = await appointments(await apiRequest("appointments?sort=appointmentId&direction=desc&technicianId=2&pageSize=2", "technician"));
    expect(response.status).toBe(200);
    const body = await response.json();
    const [reference] = await administrator.query<RowDataPacket[]>("SELECT AppointmentID FROM ServiceAppointment WHERE TechnicianID=1 ORDER BY AppointmentID DESC LIMIT 2");
    expect(body.total).toBe(Number(await scalar("SELECT COUNT(*) FROM ServiceAppointment WHERE TechnicianID=1")));
    expect(body.records.map((row: { appointmentId: number }) => row.appointmentId)).toEqual(reference.map(row => row.AppointmentID));
    const low = await (await parts(await apiRequest("parts?lowInventory=true&sort=quantityOnHand&direction=desc&pageSize=1", "manager"))).json();
    expect(low.total).toBe(Number(await scalar("SELECT COUNT(*) FROM Part WHERE QuantityOnHand<MinimumInventoryLevel")));
    expect(low.records.every((row: { quantityOnHand: number; minimumInventoryLevel: number }) => row.quantityOnHand < row.minimumInventoryLevel)).toBe(true);
  });

  it("combines who/what/entity/UTC dates with exact audit counts and sorted pages", async () => {
    const [rows] = await administrator.query<RowDataPacket[]>("SELECT UserID,Action,AffectedEntity,DATE_FORMAT(Timestamp,'%Y-%m-%d') AS day FROM AuditLog WHERE UserID IS NOT NULL ORDER BY AuditLogID DESC LIMIT 1");
    const row = rows[0];
    const values = [row.UserID, row.Action, row.AffectedEntity, row.day, row.day];
    const where = "WHERE UserID=? AND Action=? AND AffectedEntity=? AND Timestamp>=? AND Timestamp<DATE_ADD(?,INTERVAL 1 DAY)";
    const [reference] = await administrator.execute<RowDataPacket[]>(`SELECT AuditLogID FROM AuditLog ${where} ORDER BY Timestamp ASC,AuditLogID ASC LIMIT 2 OFFSET 2`, values);
    const params = new URLSearchParams({ actorUserId: String(row.UserID), action: row.Action, entityType: row.AffectedEntity,
      from: row.day, to: row.day, sort: "timestamp", direction: "asc", page: "2", pageSize: "2" });
    const response = await audit(await apiRequest(`audit?${params}`, "manager"));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.total).toBe(Number(await scalar(`SELECT COUNT(*) FROM AuditLog ${where}`, values)));
    expect(body.records.map((event: { auditId: number }) => event.auditId)).toEqual(reference.map(event => event.AuditLogID));
    const id = Number(await scalar("SELECT MAX(AuditLogID) FROM AuditLog"));
    const event = await (await audit(await apiRequest(`audit?auditId=${id}`, "manager"))).json();
    expect(event.total).toBe(1);
    expect(event.records[0].auditId).toBe(id);
  });

  it("searches unknown actors without inventing identity and keeps rejected payloads redacted", async () => {
    const unknown = await (await audit(await apiRequest("audit?actorUserId=unknown&sort=auditId&direction=asc", "manager"))).json();
    expect(unknown.total).toBe(Number(await scalar("SELECT COUNT(*) FROM AuditLog WHERE UserID IS NULL")));
    expect(unknown.records.every((event: { actor: unknown }) => event.actor === null)).toBe(true);
    const rejected = await (await audit(await apiRequest("audit?action=Rejected&sort=auditId&direction=desc&pageSize=100", "manager"))).json();
    expect(rejected.total).toBeGreaterThan(0);
    expect(rejected.records.every((event: { previousValue: unknown; newValue: unknown }) => event.previousValue === null && event.newValue === null)).toBe(true);
    expect(JSON.stringify(rejected)).not.toMatch(/SessionAccount|Parameters|Password|StackTrace|SQLSTATE/);
  });

  it("searches recorded history actors/dates, sorts native version numbers and preserves NULL snapshots", async () => {
    const [rows] = await administrator.query<RowDataPacket[]>("SELECT RepairID,HistoryUserID,DATE_FORMAT(HistoryRecordedAt,'%Y-%m-%d') AS day FROM RepairHistory WHERE HistoryUserID IS NOT NULL ORDER BY HistoryID DESC LIMIT 1");
    const row = rows[0];
    const values = [row.RepairID, row.HistoryUserID, row.day, row.day];
    const where = "WHERE RepairID=? AND HistoryUserID=? AND HistoryRecordedAt>=? AND HistoryRecordedAt<DATE_ADD(?,INTERVAL 1 DAY)";
    const [reference] = await administrator.execute<RowDataPacket[]>(`SELECT CAST(HistoryID AS CHAR) AS id FROM RepairHistory ${where} ORDER BY HistoryVersion DESC,HistoryID DESC LIMIT 1 OFFSET 1`, values);
    const params = new URLSearchParams({ entityType: "Repair", recordId: String(row.RepairID), actorUserId: String(row.HistoryUserID),
      from: row.day, to: row.day, sort: "version", direction: "desc", page: "2", pageSize: "1" });
    const response = await history(await apiRequest(`history?${params}`, "manager"));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.total).toBe(Number(await scalar(`SELECT COUNT(*) FROM RepairHistory ${where}`, values)));
    expect(body.records.map((version: { historyId: string }) => version.historyId)).toEqual(reference.map(version => version.id));
    const snapshots = await (await history(await apiRequest("history?entityType=Customer&actorUserId=unknown&sort=validFrom&direction=asc", "manager"))).json();
    expect(snapshots.total).toBe(Number(await scalar("SELECT COUNT(*) FROM CustomerHistory WHERE HistoryUserID IS NULL")));
    expect(snapshots.records.every((version: { actor: unknown; validFrom: unknown }) => version.actor === null && version.validFrom === null)).toBe(true);
  });

  it("finds deleted composite-key records with recorded actor search and separate closing attribution", async () => {
    const appointment = await book();
    const estimate = await native("CALL sp_CreateRepairEstimate(?,UTC_DATE(),25,NULL)", [appointment]);
    await native("CALL sp_CreateEstimateLineItem(?,1,'Search deletion fixture',1,25,NULL)", [estimate]);
    await native("CALL sp_DeleteEstimateLineItem(?,1,NULL)", [estimate]);
    const params = new URLSearchParams({ entityType: "EstimateLineItem", recordId: JSON.stringify({ EstimateID: estimate, LineNumber: 1 }),
      actorUserId: "2", sort: "historyId", direction: "asc", pageSize: "1" });
    const response = await history(await apiRequest(`history?${params}`, "manager"));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.total).toBe(1);
    expect(body.records[0]).toMatchObject({ isCurrent: false, actor: { userId: 2 }, closure: { operation: "Delete", actor: { userId: 2 } },
      recordId: { EstimateID: estimate, LineNumber: 1 } });
    expect(body.records[0].closure.timestamp).not.toBeNull();
  });

  it.each(["sort=Timestamp%3BDROP%20TABLE%20AuditLog", "sort=timestamp&direction=sideways", "actorUserId=0", "from=2026-02-30", "action=UnknownAction", "auditId=0"])("rejects malformed or uncatalogued audit search: %s", async query => {
    expect((await audit(await apiRequest(`audit?${query}`, "manager"))).status).toBe(400);
  });

  it.each(["advisor", "technician"])("never exposes audit/history counts to %s through search or sorting", async subject => {
    for (const [handler, path] of [[audit, "audit?actorUserId=1&sort=auditId&direction=asc"], [history, "history?entityType=Repair&actorUserId=1&sort=version&direction=desc"]] as const) {
      const response = await handler(await apiRequest(path, subject));
      expect(response.status).toBe(403);
      const body = await response.json();
      expect(body).not.toHaveProperty("total");
      expect(body).not.toHaveProperty("records");
    }
  });

  it("authenticates audit/history before parsing filters, and honors native SELECT denial", async () => {
    for (const [handler, path] of [[audit, "audit?sort=bad"], [history, "history?entityType=Repair&from=invalid"]] as const) {
      expect((await handler(new Request(`https://app.example.invalid/api/${path}`))).status).toBe(401);
      expect((await handler(await apiRequest(path, "manager", undefined, { exp: 1 }))).status).toBe(401);
    }
    await administrator.query(`REVOKE SELECT (${serviceColumns("AuditLog")}) ON \`${process.env.MYSQL_DATABASE}\`.AuditLog FROM 'shop_service_calls'@'%'`);
    await closeDatabasePool();
    try {
      const response = await audit(await apiRequest("audit?actorUserId=1&sort=timestamp&direction=asc", "manager"));
      expect(response.status).toBe(403);
      expect(await response.json()).not.toHaveProperty("total");
    } finally {
      await administrator.query(`GRANT SELECT (${serviceColumns("AuditLog")}) ON \`${process.env.MYSQL_DATABASE}\`.AuditLog TO 'shop_service_calls'@'%'`);
      await closeDatabasePool();
    }
  });
});

describe("live database-authored GUI screens and validation", () => {
  it.each(["appointments","repairs","parts","invoices","audit","history","audit-trail"])("loads the %s screen from the validated IndicatorValue catalog",async resource=>{
    const response=await screenMetadata(await apiRequest(`metadata/screens?resource=${resource}`,"manager"));
    expect(response.status).toBe(200);const body=await response.json();expect(body.resource).toBe(resource);expect(body.gridFields.length).toBeGreaterThan(0);
    expect(JSON.stringify(body)).not.toMatch(/ProcedureName|SessionAccount|MYSQL_PASSWORD|SELECT /);
  });
  it("reorders fields and changes labels and category descriptions without a code change",async()=>{
    const [fields]=await administrator.execute<RowDataPacket[]>("SELECT ValueCode,Description,DisplayOrder FROM IndicatorValue WHERE IndicatorName='gui_detail_invoices' ORDER BY ValueCode");
    const [states]=await administrator.execute<RowDataPacket[]>("SELECT Description FROM IndicatorValue WHERE IndicatorName='invoice_status' AND ValueCode='Finalized'");
    try{
      // The invoice ID already occupies order zero. Reserve a distinct first
      // position rather than relying on the catalog's alphabetical tie-break.
      await administrator.execute("UPDATE IndicatorValue SET DisplayOrder=DisplayOrder+1 WHERE IndicatorName='gui_detail_invoices'");
      await administrator.execute("UPDATE IndicatorValue SET Description=JSON_SET(Description,'$.label','Catalog amount'),DisplayOrder=0 WHERE IndicatorName='gui_detail_invoices' AND ValueCode='totalAmount'");
      await administrator.execute("UPDATE IndicatorValue SET Description='Catalog posted state' WHERE IndicatorName='invoice_status' AND ValueCode='Finalized'");
      const screen=await(await screenMetadata(await apiRequest("metadata/screens?resource=invoices","manager"))).json();
      expect(screen.gridFields[0]).toMatchObject({key:"totalAmount",label:"Catalog amount",kind:"money"});
      const filters=await(await filterMetadata(await apiRequest("metadata/filters?view=invoices","manager"))).json();
      expect(filters.fields.find((field:{key:string})=>field.key==="status").options).toContainEqual({value:"Finalized",label:"Catalog posted state"});
      const id=await scalar("SELECT MIN(InvoiceID) FROM Invoice");
      const detail=await(await recordDetail(await apiRequest(`records/invoices/${id}`,"manager"),{params:Promise.resolve({resource:"invoices",recordId:String(id)})})).json();
      expect(detail.fields[0]).toMatchObject({key:"totalAmount",label:"Catalog amount"});
    }finally{
      for(const field of fields)await administrator.execute("UPDATE IndicatorValue SET Description=?,DisplayOrder=? WHERE IndicatorName='gui_detail_invoices' AND ValueCode=?",[field.Description,field.DisplayOrder,field.ValueCode]);
      await administrator.execute("UPDATE IndicatorValue SET Description=? WHERE IndicatorName='invoice_status' AND ValueCode='Finalized'",[states[0].Description]);
    }
    const [restored]=await administrator.execute<RowDataPacket[]>("SELECT ValueCode,Description,DisplayOrder FROM IndicatorValue WHERE IndicatorName='gui_detail_invoices' ORDER BY ValueCode");
    expect(restored).toEqual(fields);
  });
  it("revalidates metadata constraints on submission and rejects forms loaded before a metadata change",async()=>{
    const before=await(await appointmentCreate(await apiRequest("appointments/create"))).json();
    const [rows]=await administrator.execute<RowDataPacket[]>("SELECT Description,DisplayOrder FROM IndicatorValue WHERE IndicatorName='gui_form_appointment_create' AND ValueCode='estimatedDuration'");
    try{
      await administrator.execute("UPDATE IndicatorValue SET Description=JSON_SET(Description,'$.max',30,'$.label','Catalog minutes'),DisplayOrder=0 WHERE IndicatorName='gui_form_appointment_create' AND ValueCode='estimatedDuration'");
      const after=await(await appointmentCreate(await apiRequest("appointments/create"))).json();
      expect(after.action.fields[0]).toMatchObject({key:"estimatedDuration",label:"Catalog minutes",max:30});expect(after.action.id).not.toBe(before.action.id);
      const time=await scalar("SELECT DATE_FORMAT(TIMESTAMP(UTC_DATE()+INTERVAL 2500 DAY,'09:00:00'),'%Y-%m-%dT%H:%i')");
      const parameters={customerId:1,vehicleId:5,technicianId:1,appointmentDateTime:time,serviceRequestDescription:"Metadata validation fixture",estimatedDuration:31};
      const submit=async(id:string)=>workflow(await apiRequest("workflow/actions","advisor",{intent:"create",resource:"appointments",actionId:id,parameters}));
      const count=Number(await scalar("SELECT COUNT(*) FROM ServiceAppointment"));
      expect((await submit(before.action.id)).status).toBe(403);expect((await submit(after.action.id)).status).toBe(400);
      expect(Number(await scalar("SELECT COUNT(*) FROM ServiceAppointment"))).toBe(count);
      parameters.estimatedDuration=30;expect((await submit(after.action.id)).status).toBe(200);
    }finally{await administrator.execute("UPDATE IndicatorValue SET Description=?,DisplayOrder=? WHERE IndicatorName='gui_form_appointment_create' AND ValueCode='estimatedDuration'",[rows[0].Description,rows[0].DisplayOrder]);}
  });
  it("cannot expand read projections or role access through GUI metadata",async()=>{
    await administrator.execute("INSERT INTO IndicatorValue(IndicatorName,ValueCode,Description,DisplayOrder) VALUES ('gui_detail_appointments','CustomerPhone','{\"label\":\"Private contact\",\"kind\":\"text\"}',99)");
    try{
      const response=await screenMetadata(await apiRequest("metadata/screens?resource=appointments"));expect(response.status).toBe(503);expect(JSON.stringify(await response.json())).not.toContain("CustomerPhone");
    }finally{await administrator.execute("DELETE FROM IndicatorValue WHERE IndicatorName='gui_detail_appointments' AND ValueCode='CustomerPhone'");}
    for(const resource of ["invoices","audit","history","audit-trail"]){
      const response=await screenMetadata(await apiRequest(`metadata/screens?resource=${resource}`,"technician",undefined,{role:"Manager",userId:1}));expect(response.status).toBe(403);
    }
    expect((await screenMetadata(await apiRequest("metadata/screens?resource=appointments","technician"))).status).toBe(200);
  });
  it("fails closed when GUI catalog read columns are missing",async()=>{
    const schema=`\`${process.env.MYSQL_DATABASE}\``;await administrator.query(`REVOKE SELECT (Description) ON ${schema}.IndicatorValue FROM 'shop_service_calls'@'%'`);await closeDatabasePool();
    try{
      const response=await screenMetadata(await apiRequest("metadata/screens?resource=parts"));expect(response.status).toBe(503);expect((await response.json()).error.code).toBe("GUI_METADATA_UNAVAILABLE");
      const filters=await filterMetadata(await apiRequest("metadata/filters?view=parts"));expect(filters.status).toBe(503);expect((await filters.json()).error.code).toBe("GUI_METADATA_UNAVAILABLE");
      const denied=await screenMetadata(await apiRequest("metadata/screens?resource=audit","advisor"));expect(denied.status).toBe(403);expect((await denied.json()).error.code).toBe("FORBIDDEN");
      const summary=await dashboard(await apiRequest("dashboard","manager"));
      expect(summary.status).toBe(503);expect((await summary.json()).error.code).toBe("GUI_METADATA_UNAVAILABLE");
    }
    finally{await administrator.query(`GRANT SELECT (Description) ON ${schema}.IndicatorValue TO 'shop_service_calls'@'%'`);await closeDatabasePool();}
  });
  it("requires installed screen definitions even with catalog read grants, without coded fallbacks",async()=>{
    const [rows]=await administrator.execute<RowDataPacket[]>("SELECT Description,DisplayOrder FROM IndicatorValue WHERE IndicatorName='gui_screen' AND ValueCode='parts'");
    await administrator.execute("DELETE FROM IndicatorValue WHERE IndicatorName='gui_screen' AND ValueCode='parts'");
    try{
      const response=await screenMetadata(await apiRequest("metadata/screens?resource=parts"));expect(response.status).toBe(503);expect((await response.json()).error.code).toBe("GUI_METADATA_UNAVAILABLE");
      expect((await parts(await apiRequest("parts"))).status).toBe(200);
    }finally{await administrator.execute("INSERT INTO IndicatorValue(IndicatorName,ValueCode,Description,DisplayOrder) VALUES('gui_screen','parts',?,?)",[rows[0].Description,rows[0].DisplayOrder]);}
    expect((await screenMetadata(await apiRequest("metadata/screens?resource=parts"))).status).toBe(200);
  });
});

describe("authorized appointment record dropdowns", () => {
  it.each(["advisor", "manager"])("returns minimal real customer labels and deterministic pagination for %s", async subject => {
    const first = await appointmentOptions(await apiRequest("appointments/options?resource=customers&pageSize=2", subject));
    expect(first.status).toBe(200); const one: RecordOptionPage = await first.json();
    const two: RecordOptionPage = await (await appointmentOptions(await apiRequest("appointments/options?resource=customers&pageSize=2&page=2", subject))).json();
    expect(one.total).toBe(Number(await scalar("SELECT COUNT(*) FROM Customer"))); expect(two.total).toBe(one.total);
    expect(one.records).toHaveLength(2); expect(two.records).toHaveLength(2);
    expect(Math.max(...one.records.map(record => record.value))).toBeLessThan(Math.min(...two.records.map(record => record.value)));
    for (const option of [...one.records, ...two.records]) {
      expect(Object.keys(option).sort()).toEqual(["label", "value"]);
      const name = await scalar("SELECT Name FROM Customer WHERE CustomerID=?", [option.value]);
      expect(option.label).toBe(`${name} (#${option.value})`);
    }
    const unknown = await (await appointmentOptions(await apiRequest("appointments/options?resource=customers&q=%25_%27%20OR%201%3D1", subject))).json();
    expect(unknown).toMatchObject({total:0,records:[]});
    const beyond = await (await appointmentOptions(await apiRequest("appointments/options?resource=customers&page=1000", subject))).json();
    expect(beyond.total).toBe(one.total); expect(beyond.records).toEqual([]);
  });
  it("limits vehicle choices and their total to the selected customer", async () => {
    for (const parentId of [1, 2, 2147483647]) {
      const response = await appointmentOptions(await apiRequest(`appointments/options?resource=vehicles&parentId=${parentId}&pageSize=2`));
      expect(response.status).toBe(200); const body = await response.json();
      expect(body.total).toBe(Number(await scalar("SELECT COUNT(*) FROM Vehicle WHERE CustomerID=?", [parentId])));
      for (const option of body.records) {
        expect(await scalar("SELECT CustomerID FROM Vehicle WHERE VehicleID=?", [option.value])).toBe(parentId);
        expect(Object.keys(option).sort()).toEqual(["label", "value"]);
      }
    }
    expect((await appointmentOptions(await apiRequest("appointments/options?resource=vehicles"))).status).toBe(400);
  });
  it("excludes inactive technicians from choices and counts", async () => {
    await administrator.execute("UPDATE Technician SET ActiveStatus=0 WHERE TechnicianID=1");
    try {
      const response = await appointmentOptions(await apiRequest("appointments/options?resource=technicians")); expect(response.status).toBe(200);
      const body: RecordOptionPage = await response.json(); expect(body.records.some(record => record.value === 1)).toBe(false);
      expect(body.total).toBe(Number(await scalar("SELECT COUNT(*) FROM Technician WHERE ActiveStatus=1")));
    } finally { await administrator.execute("UPDATE Technician SET ActiveStatus=1 WHERE TechnicianID=1"); }
  });
  it("denies technicians, unmapped identities and missing authentication without returning lookup totals", async () => {
    for (const subject of ["technician", "unmapped"]) {
      const response = await appointmentOptions(await apiRequest("appointments/options?resource=customers", subject, undefined, {role:"Manager",userId:1}));
      expect(response.status).toBe(403); expect(await response.json()).not.toHaveProperty("total");
    }
    expect((await appointmentOptions(new Request("https://app.example.invalid/api/appointments/options?resource=customers"))).status).toBe(401);
    expect((await appointmentOptions(await apiRequest("appointments/options?resource=AuditLog"))).status).toBe(400);
  });
  it("rechecks exact booking delegation before reading lookup data", async () => {
    await administrator.execute("DELETE FROM PrincipalDelegation WHERE SessionAccount='shop_service@localhost' AND UserID=2 AND ProcedureName='sp_CreateServiceAppointment'");
    try {
      const response = await appointmentOptions(await apiRequest("appointments/options?resource=customers"));
      expect(response.status).toBe(403); expect(await response.json()).not.toHaveProperty("records");
    } finally { await administrator.execute("INSERT INTO PrincipalDelegation(SessionAccount,UserID,ProcedureName) VALUES ('shop_service@localhost',2,'sp_CreateServiceAppointment')"); }
  });
  it("fails closed when a required lookup column is revoked", async () => {
    const schema = `\`${process.env.MYSQL_DATABASE}\``;
    await administrator.query(`REVOKE SELECT (Name) ON ${schema}.Customer FROM 'shop_service_calls'@'%'`); await closeDatabasePool();
    try {
      const response = await appointmentOptions(await apiRequest("appointments/options?resource=customers")); expect(response.status).toBe(403);
      const body = await response.json(); expect(body).not.toHaveProperty("total"); expect(body).not.toHaveProperty("records");
    } finally { await administrator.query(`GRANT SELECT (Name) ON ${schema}.Customer TO 'shop_service_calls'@'%'`); await closeDatabasePool(); }
  });
});

describe("GUI appointment creation through the existing stored procedure", () => {
  let nextDay = 600;
  async function booking() {
    nextDay += 1;
    const when = String(await scalar("SELECT DATE_FORMAT(TIMESTAMP(UTC_DATE()+INTERVAL ? DAY,'09:00:00'),'%Y-%m-%dT%H:%i')", [nextDay]));
    return { customerId: 1, vehicleId: 5, technicianId: 1, appointmentDateTime: when, serviceRequestDescription: "Private creation fixture", estimatedDuration: 60 };
  }
  async function metadataFor(subject = "advisor") {
    const response = await appointmentCreate(await apiRequest("appointments/create", subject)); expect(response.status).toBe(200);
    const body = await response.json(); expect(body.availability).toBe("ready"); return body;
  }
  async function create(parameters: unknown, subject = "advisor", extra = {}) {
    const metadata = await metadataFor(subject);
    return workflow(await apiRequest("workflow/actions", subject, { intent: "create", resource: "appointments", actionId: metadata.action.id, parameters, ...extra }));
  }
  it.each(["advisor", "manager"])("creates an appointment as %s with verified provenance, native history and fresh record details", async subject => {
    const parameters = await booking(); const response = await create(parameters, subject); expect(response.status).toBe(200);
    const body = await response.json(); expect(body).toMatchObject({ status: "completed", entityType: "ServiceAppointment" });
    expect(Number.isSafeInteger(body.recordId)).toBe(true); expect(body.recordId).toBeGreaterThan(0); expect(body).not.toHaveProperty("procedureName");
    const actor = subject === "advisor" ? 2 : 1;
    expect(await scalar("SELECT CreatedByUserID FROM ServiceAppointment WHERE AppointmentID=?", [body.recordId])).toBe(actor);
    expect(await scalar("SELECT Status FROM ServiceAppointment WHERE AppointmentID=?", [body.recordId])).toBe("Scheduled");
    expect(await scalar("SELECT HistoryUserID FROM ServiceAppointmentHistory WHERE AppointmentID=? AND HistoryIsCurrent=1", [body.recordId])).toBe(actor);
    expect(await scalar("SELECT UserID FROM AuditLog WHERE AffectedEntity='ServiceAppointment' AND AffectedRecordID=? AND Action='Create'", [body.recordId])).toBe(actor);
    const detail = await recordDetail(await apiRequest(`records/appointments/${body.recordId}`, subject), { params: Promise.resolve({ resource: "appointments", recordId: String(body.recordId) }) });
    expect(detail.status).toBe(200); expect((await detail.json()).record.appointmentId).toBe(body.recordId);
    expect(await scalar("SELECT COUNT(*) FROM OperationContext")).toBe(0); expect(await scalar("SELECT COUNT(*) FROM TemporalWriteContext")).toBe(0);
  });
  it("keeps ownership, active-technician, future-time, duration and overlap checks authoritative", async () => {
    const base = await booking();
    expect((await create({ ...base, customerId: 2 })).status).toBe(400);
    expect((await create({ ...base, appointmentDateTime: "2000-01-01T09:00" })).status).toBe(400);
    expect((await create({ ...base, estimatedDuration: 1441 })).status).toBe(400);
    expect((await create({ ...base, estimatedDuration: 0 })).status).toBe(400);
    const count = Number(await scalar("SELECT COUNT(*) FROM ServiceAppointment"));
    await administrator.execute("UPDATE Technician SET ActiveStatus=0 WHERE TechnicianID=1");
    try { expect((await create(base)).status).toBe(409); }
    finally { await administrator.execute("UPDATE Technician SET ActiveStatus=1 WHERE TechnicianID=1"); }
    expect((await create(base)).status).toBe(200); expect((await create(base)).status).toBe(409);
    expect(Number(await scalar("SELECT COUNT(*) FROM ServiceAppointment"))).toBe(count + 1);
    expect(await scalar("SELECT COUNT(*) FROM OperationContext")).toBe(0);
  });
  it("denies assigned technicians, unmapped subjects and forged creator/procedure/record parameters", async () => {
    expect((await appointmentCreate(await apiRequest("appointments/create", "technician"))).status).toBe(403);
    expect((await appointmentCreate(await apiRequest("appointments/create", "unmapped"))).status).toBe(403);
    expect((await appointmentCreate(new Request("https://app.example.invalid/api/appointments/create"))).status).toBe(401);
    const metadata = await metadataFor(); const parameters = await booking();
    for (const subject of ["technician", "unmapped"]) {
      expect((await workflow(await apiRequest("workflow/actions", subject, { intent: "create", resource: "appointments", actionId: metadata.action.id, parameters }, { role: "Manager", userId: 1 }))).status).toBe(403);
    }
    for (const key of ["createdByUserId", "actorId", "procedureName", "recordId", "status"]) {
      expect((await create(parameters, "advisor", { [key]: 1 })).status).toBe(400);
      expect((await create({ ...parameters, [key]: 1 })).status).toBe(400);
    }
  });
  it("rechecks delegation, current entitlement and native EXECUTE when submitting a previously loaded form", async () => {
    const metadata = await metadataFor(); const parameters = await booking();
    const submit = async () => workflow(await apiRequest("workflow/actions", "advisor", { intent: "create", resource: "appointments", actionId: metadata.action.id, parameters }));
    const count = await scalar("SELECT COUNT(*) FROM ServiceAppointment");
    await administrator.execute("DELETE FROM PrincipalDelegation WHERE SessionAccount='shop_service@localhost' AND UserID=2 AND ProcedureName='sp_CreateServiceAppointment'");
    try { expect((await submit()).status).toBe(403); expect((await (await appointmentCreate(await apiRequest("appointments/create"))).json()).availability).toBe("unavailable"); }
    finally { await administrator.execute("INSERT INTO PrincipalDelegation(SessionAccount,UserID,ProcedureName) VALUES ('shop_service@localhost',2,'sp_CreateServiceAppointment')"); }
    await administrator.execute("DELETE FROM RoleProcedurePermission WHERE RoleType='Service Advisor' AND ProcedureName='sp_CreateServiceAppointment'");
    try { expect((await submit()).status).toBe(403); }
    finally { await administrator.execute("INSERT INTO RoleProcedurePermission(RoleType,ProcedureName) VALUES ('Service Advisor','sp_CreateServiceAppointment')"); }
    const schema = `\`${process.env.MYSQL_DATABASE}\``;
    await administrator.query(`REVOKE EXECUTE ON PROCEDURE ${schema}.sp_CreateServiceAppointment FROM 'shop_service_calls'@'%'`); await closeDatabasePool();
    try { expect((await submit()).status).toBe(403); }
    finally { await administrator.query(`GRANT EXECUTE ON PROCEDURE ${schema}.sp_CreateServiceAppointment TO 'shop_service_calls'@'%'`); await closeDatabasePool(); }
    expect(await scalar("SELECT COUNT(*) FROM ServiceAppointment")).toBe(count);
  });
});

describe("filter metadata using real policy and reference values", () => {
  it.each([
    ["appointments", appointments, "appointments", "date", {}],
    ["repairs", repairs, "repairs", "date", {}],
    ["invoices", invoices, "invoices", "date", {}],
    ["dashboard", dashboard, "appointments", "date", {}],
    ["audit", audit, "audit", "from", {}],
    ["history", history, "history", "to", {entityType:"Repair"}],
    ["audit-trail", temporalTrail, "audit-trail", "from", {entityType:"Repair"}],
  ] as const)("enforces live %s bounds on direct requests, with no client validation", async (path, get, view, key, base) => {
    const domain = `gui_filter_${view}`;
    const [original] = await administrator.execute<RowDataPacket[]>(
      "SELECT Description FROM IndicatorValue WHERE IndicatorName=? AND ValueCode=?", [domain, key]);
    const descriptor = JSON.parse(original[0].Description);
    const call = async (value: string) => get(await apiRequest(`${path}?${new URLSearchParams({...base, [key]:value})}`, "manager"));
    try {
      await administrator.execute("UPDATE IndicatorValue SET Description=? WHERE IndicatorName=? AND ValueCode=?",
        [JSON.stringify({...descriptor, min:"2026-12-10", max:"2026-12-20"}), domain, key]);
      for (const date of ["2026-12-09", "2026-12-21"]) expect((await call(date)).status).toBe(400);
      for (const date of ["2026-12-10", "2026-12-20"]) expect((await call(date)).status).toBe(200);
      await administrator.execute("UPDATE IndicatorValue SET Description=? WHERE IndicatorName=? AND ValueCode=?",
        [JSON.stringify({...descriptor, min:"2026-12-09", max:"2026-12-20"}), domain, key]);
      expect((await call("2026-12-09")).status).toBe(200);
    } finally {
      await administrator.execute("UPDATE IndicatorValue SET Description=? WHERE IndicatorName=? AND ValueCode=?",
        [original[0].Description, domain, key]);
    }
  });

  it.each(["appointments", "repairs", "parts", "invoices", "audit", "history", "audit-trail"])("describes %s controls with current manager read authorization", async view => {
    const response = await filterMetadata(await apiRequest(`metadata/filters?view=${view}`, "manager"));
    expect(response.status).toBe(200); const body = await response.json();
    expect(body.view).toBe(view); expect(body.fields.length).toBeGreaterThan(0);
    if (view === "appointments" || view === "repairs" || view === "invoices") {
      const tables = { appointments: "ServiceAppointment", repairs: "Repair", invoices: "Invoice" };
      const domain = String(await scalar(`SELECT StatusIndicator FROM ${tables[view]} LIMIT 1`));
      const [reference] = await administrator.execute<RowDataPacket[]>("SELECT ValueCode FROM IndicatorValue WHERE IndicatorName=? ORDER BY DisplayOrder, ValueCode", [domain]);
      expect(body.fields.find((field: { key: string }) => field.key === "status").options.map((option: { value: string }) => option.value)).toEqual(reference.map(row => row.ValueCode));
    }
    if (view === "audit") {
      const [reference] = await administrator.query<RowDataPacket[]>("SELECT ValueCode FROM IndicatorValue WHERE IndicatorName='audit_action' ORDER BY DisplayOrder, ValueCode");
      expect(body.fields.find((field: { key: string }) => field.key === "action").options.map((option: { value: string }) => option.value)).toEqual(reference.map(row => row.ValueCode));
      const id = body.fields.find((field: { key: string }) => field.key === "auditId"); expect(id).toMatchObject({ kind: "integer", min: 1, max: 2147483647 });
    }
    if (view === "history" || view === "audit-trail") {
      const record = body.fields.find((field: { kind: string }) => field.kind === "record");
      expect(Object.keys(record.keys)).toHaveLength(11); expect(record.keys.EstimateLineItem[1]).toMatchObject({ key: "LineNumber", min: -2147483648 });
    }
  });
  it("keeps assigned-technician appointment categories available while denying manager-only metadata", async () => {
    expect((await filterMetadata(await apiRequest("metadata/filters?view=appointments", "technician"))).status).toBe(200);
    for (const subject of ["advisor", "technician"]) for (const view of ["audit", "history", "audit-trail"]) expect((await filterMetadata(await apiRequest(`metadata/filters?view=${view}`, subject))).status).toBe(403);
    expect((await filterMetadata(new Request("https://app.example.invalid/api/metadata/filters?view=audit"))).status).toBe(401);
  });
  it("fails closed on missing catalog SELECT for generated filters and the protected data readers", async () => {
    const schema = `\`${process.env.MYSQL_DATABASE}\``;
    await administrator.query(`REVOKE SELECT (IndicatorName,ValueCode) ON ${schema}.IndicatorValue FROM 'shop_service_calls'@'%'`);
    await closeDatabasePool();
    try {
      expect((await filterMetadata(await apiRequest("metadata/filters?view=appointments", "manager"))).status).toBe(503);
      expect((await filterMetadata(await apiRequest("metadata/filters?view=history", "manager"))).status).toBe(503);
      for (const [path, get] of [["appointments", appointments], ["repairs", repairs], ["parts", parts],
        ["invoices", invoices], ["audit", audit], ["history?entityType=Repair", history],
        ["audit-trail?entityType=Repair", temporalTrail]] as const) {
        expect((await get(await apiRequest(path, "manager"))).status).toBe(503);
      }
    } finally {
      await administrator.query(`GRANT SELECT (IndicatorName,ValueCode) ON ${schema}.IndicatorValue TO 'shop_service_calls'@'%'`);
      await closeDatabasePool();
    }
  });
});

describe("safe rejected-event summaries (disposable database only)", () => {
  it.each(recordedReasonRules)("maps the reviewed recorded rejection $operation / $code", async rule => {
    const entity=auditedOperations[rule.operation][0];
    const [insert]=await administrator.execute("INSERT INTO AuditLog(UserID,Timestamp,Action,AffectedEntity,AffectedRecordID,NewValue) VALUES(NULL,UTC_TIMESTAMP(),'Rejected',?,NULL,?)",
      [entity,JSON.stringify({Procedure:rule.operation,Error:rule.message,Description:"private request",Reason:"private reason"})]);
    const id=(insert as unknown as {insertId:number}).insertId;
    const response=await audit(await apiRequest(`audit?auditId=${id}`,"manager"));
    expect(response.status).toBe(200);
    const body=await response.json();
    expect(body.records[0]).toMatchObject({rejection:{operation:rule.operation,reason:rule.code},previousValue:null,newValue:null});
    expect(JSON.stringify(body)).not.toContain(rule.message);
    expect(JSON.stringify(body)).not.toMatch(/private request|private reason|Description|ErrorMessage|RequestedUserID/);
  });

  it("explains an actual rejected invoice finalization without changing the stored rejection", async () => {
    const {appointment,repair}=await openRepair();
    await applied("sp_CompleteRepair","Repair",repair,{technicianId:1,parts:[]},"technician");
    await applied("sp_SetServiceAppointmentStatus","ServiceAppointment",appointment,{status:"Completed"});
    const invoice=await native("CALL sp_CreateInvoice(?,UTC_DATE(),25,NULL)",[appointment]);
    await native("CALL sp_CreateInvoiceLineItem(?,'Private mismatched invoice fixture',1,26,NULL)",[invoice]);
    expect((await action("sp_FinalizeInvoice","Invoice",invoice)).status).toBe(409);
    const [stored]=await administrator.execute<RowDataPacket[]>("SELECT * FROM AuditLog WHERE Action='Rejected' AND AffectedEntity='Invoice' AND AffectedRecordID=? ORDER BY AuditLogID DESC LIMIT 1",[invoice]);
    expect(stored).toHaveLength(1);
    const id=stored[0].AuditLogID;
    const response=await audit(await apiRequest(`audit?auditId=${id}`,"manager"));
    expect(response.status).toBe(200);
    expect((await response.json()).records[0]).toMatchObject({rejection:{operation:"sp_FinalizeInvoice",reason:"INVOICE_TOTAL_MISMATCH"},previousValue:null,newValue:null});
    const [unchanged]=await administrator.execute<RowDataPacket[]>("SELECT * FROM AuditLog WHERE AuditLogID=?",[id]);
    expect(unchanged).toEqual(stored);
  });
  it("shows the actual failed completion operation and a reviewed stock reason, without rejected changes", async () => {
    const { repair } = await openRepair();
    const stock = Number(await scalar("SELECT QuantityOnHand FROM Part WHERE PartID=1"));
    expect((await action("sp_CompleteRepair", "Repair", repair, { technicianId: 1, parts: [{ partId: 1, qty: stock + 1 }] }, "technician")).status).toBe(409);
    const response = await audit(await apiRequest(`audit?entityType=Repair&entityId=${repair}&action=Rejected&pageSize=1`, "manager"));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.total).toBe(1);
    expect(body.records[0]).toMatchObject({ action: "Rejected", previousValue: null, newValue: null,
      rejection: { operation: "sp_CompleteRepair", reason: "INSUFFICIENT_STOCK" } });
    expect(JSON.stringify(body)).not.toMatch(/Parts|RequestedUserID|ErrorMessage|SQLSTATE|UnitPrice|QuantityUsed/);
    expect(Number(await scalar("SELECT QuantityOnHand FROM Part WHERE PartID=1"))).toBe(stock);
  });

  it("withholds unknown operations, malformed JSON fields, private diagnostics and misleading entity pairs", async () => {
    // Owner-only fault fixtures. Never inserts or changes installed local audit rows.
    const specimens = [
      { value: { Procedure: "sp_CompleteRepair", Error: "Duplicate entry private-contact@example.invalid for private-index", Parts: [{ secret: "private-part" }] }, entity: "Repair", expected: { operation: "sp_CompleteRepair", reason: null } },
      { value: { Procedure: "sp_ResolveActor", Error: "Insufficient parts inventory" }, entity: "Repair", expected: { operation: null, reason: null } },
      { value: { Procedure: "sp_CompleteRepair", Error: "Insufficient parts inventory" }, entity: "Invoice", expected: { operation: null, reason: null } },
      { value: { Procedure: ["sp_CompleteRepair"], Error: "Insufficient parts inventory" }, entity: "Repair", expected: { operation: null, reason: null } },
      { value: { Procedure: "sp_completerepair", Error: "Insufficient parts inventory" }, entity: "Repair", expected: { operation: null, reason: null } },
      { value: { Procedure: "sp_CompleteRepair", Error: ["Insufficient parts inventory"] }, entity: "Repair", expected: { operation: "sp_CompleteRepair", reason: null } },
      { value: { Procedure: "sp_CompleteRepair", Error: "insufficient parts inventory" }, entity: "Repair", expected: { operation: "sp_CompleteRepair", reason: null } },
      { value: { Error: "Insufficient parts inventory", Status: "private-state" }, entity: "Repair", expected: { operation: null, reason: null } },
      { value: { Procedure: "sp_FinalizeInvoice", Error: "Invoice total must equal the sum of its line items: private diagnostic" }, entity: "Invoice", expected: { operation: "sp_FinalizeInvoice", reason: null } },
      { value: { Procedure: "sp_FinalizeInvoice", Error: "Invoice total must equal the sum of its line items" }, entity: "Repair", expected: { operation: null, reason: null } },
      { value: { Procedure: "sp_CreateInvoice", Error: "Invoice total must equal the sum of its line items" }, entity: "Invoice", expected: { operation: "sp_CreateInvoice", reason: null } },
      { value: { Procedure: "sp_FinalizeInvoice", Error: "private diagnostic", Reason: "INVOICE_TOTAL_MISMATCH" }, entity: "Invoice", expected: { operation: "sp_FinalizeInvoice", reason: null } },
    ];
    for (const specimen of specimens) {
      const [insert] = await administrator.execute("INSERT INTO AuditLog(UserID,Timestamp,Action,AffectedEntity,AffectedRecordID,NewValue) VALUES(NULL,UTC_TIMESTAMP(),'Rejected',?,NULL,?)", [specimen.entity, JSON.stringify(specimen.value)]);
      const id = (insert as unknown as { insertId: number }).insertId;
      const response = await audit(await apiRequest(`audit?auditId=${id}`, "manager"));
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.total).toBe(1); expect(body.records[0].rejection).toEqual(specimen.expected);
      expect(body.records[0].previousValue).toBeNull(); expect(body.records[0].newValue).toBeNull();
      expect(JSON.stringify(body)).not.toMatch(/private-|sp_ResolveActor|Parts|ErrorMessage|RequestedUserID/);
    }
  });

  it("does not grant the service access to rejection writers or private diagnostics", async () => {
    await expect(getDatabasePool().query("SELECT ErrorMessage FROM AuditLog LIMIT 1")).rejects.toMatchObject({ errno: 1143 });
    await expect(getDatabasePool().query("CALL sp_RecordRejectedAttempt(NULL,NULL,NULL,NULL,NULL,NULL,NULL)")).rejects.toMatchObject({ errno: 1370 });
    for (const subject of ["advisor", "technician"]) expect((await audit(await apiRequest("audit?action=Rejected", subject))).status).toBe(403);
    expect((await audit(new Request("https://app.example.invalid/api/audit?action=Rejected"))).status).toBe(401);
  });
});

describe("audit-reader reuse security investigation (disposable database only)", () => {
  it("verifies the built reader is a developer-defined definer routine with native-only authorization", async () => {
    const [rows] = await administrator.execute<RowDataPacket[]>(
      "SELECT SECURITY_TYPE,DEFINER,SQL_DATA_ACCESS FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA=? AND ROUTINE_NAME='sp_ListAuditTrail'",
      [process.env.MYSQL_DATABASE!],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ SECURITY_TYPE: "DEFINER", DEFINER: "vsm_developer@localhost", SQL_DATA_ACCESS: "READS SQL DATA" });
    const sql = readFileSync(new URL("../../sql/04_procedures.sql", import.meta.url), "utf8");
    const body = sql.slice(sql.indexOf("CREATE PROCEDURE sp_ListAuditTrail("), sql.indexOf("CREATE PROCEDURE sp_TryRecordRejectedDiagnostic("));
    expect(body).not.toMatch(/CALL sp_ResolveActor|CALL sp_ActorForWrite/);
    expect(body).not.toMatch(/FROM (?:DatabasePrincipal|PrincipalDelegation|UserAccount|RoleProcedurePermission)\b/);
    expect(body).toContain("ResponsibleUserID = p_UserID");
    expect(await scalar("SELECT COUNT(*) FROM IndicatorValue WHERE IndicatorName='procedure_name' AND ValueCode='sp_ListAuditTrail'")).toBe(0);
    expect(await scalar("SELECT COUNT(*) FROM RoleProcedurePermission WHERE ProcedureName='sp_ListAuditTrail'")).toBe(0);
  });

  it("denies the reader to the provisioned service and native nonmanager logins", async () => {
    const call = "CALL sp_ListAuditTrail('Repair',NULL,NULL,NULL,NULL,NULL,1)";
    await expect(getDatabasePool().query(call)).rejects.toMatchObject({ errno: 1370 });
    // Advisor/technician role grants do not include the reader.
    await expect(technician.query(call)).rejects.toMatchObject({ errno: 1370 });
    // Native manager permissions alone are sufficient, without direct history SELECT.
    await expect(manager.query("SELECT HistoryID FROM RepairHistory LIMIT 1")).rejects.toMatchObject({ errno: 1142 });
    const [sets] = await manager.query(call);
    expect(Array.isArray(sets)).toBe(true);
  });

  it("demonstrates why an EXECUTE-only service grant needs a person-aware entry point", async () => {
    // Fault grant is restricted to the private fixture. Never run on installed MySQL.
    const schema = `\`${process.env.MYSQL_DATABASE}\``;
    const tables = Object.keys(servicePolicy.profiles.history);
    try {
      for (const table of tables) await administrator.query(`REVOKE SELECT (${serviceColumns(table)}) ON ${schema}.\`${table}\` FROM 'shop_service_calls'@'%'`);
      await administrator.query(`GRANT EXECUTE ON PROCEDURE ${schema}.sp_ListAuditTrail TO 'shop_service_calls'@'%'`);
      await closeDatabasePool();
      await expect(getDatabasePool().query("SELECT HistoryID FROM RepairHistory LIMIT 1")).rejects.toMatchObject({ errno: 1142 });
      await expect(getDatabasePool().query("SELECT EventID FROM TemporalEvent LIMIT 1")).rejects.toMatchObject({ errno: 1142 });
      await expect(getDatabasePool().query("SELECT EventID FROM vw_AuditTrail LIMIT 1")).rejects.toMatchObject({ errno: 1142 });
      expect(await scalar("SELECT COUNT(*) FROM PrincipalDelegation WHERE SessionAccount='shop_service@localhost' AND ProcedureName='sp_ListAuditTrail'")).toBe(0);
      // Current reader still succeeds: it does not consult service registration,
      // a requesting person, role policy or PrincipalDelegation.
      await administrator.execute("UPDATE DatabasePrincipal SET PrincipalType='Person',UserID=1 WHERE SessionAccount='shop_service@localhost'");
      const [result] = await getDatabasePool().query("CALL sp_ListAuditTrail('Repair',NULL,2,NULL,NULL,NULL,2)");
      const page = (result as unknown as RowDataPacket[][])[0];
      expect(page.length).toBeGreaterThan(0);
      expect(page.every(row => row.ResponsibleUserID === 2)).toBe(true);
      for (const [handler, path] of [[audit, "audit"], [history, "history?entityType=Repair"]] as const) {
        const response = await handler(await apiRequest(path, "manager"));
        expect(response.status).toBe(403);
        expect(await response.json()).not.toHaveProperty("records");
      }
    } finally {
      await administrator.execute("UPDATE DatabasePrincipal SET PrincipalType='Service',UserID=NULL WHERE SessionAccount='shop_service@localhost'");
      await administrator.query(`REVOKE EXECUTE ON PROCEDURE ${schema}.sp_ListAuditTrail FROM 'shop_service_calls'@'%'`);
      for (const table of tables) await administrator.query(`GRANT SELECT (${serviceColumns(table)}) ON ${schema}.\`${table}\` TO 'shop_service_calls'@'%'`);
      await closeDatabasePool();
    }
  });

  it("preserves native reader entity/person/date filters, exclusive cursors and before/after NULLs", async () => {
    const appointment = await book();
    const estimate = await native("CALL sp_CreateRepairEstimate(?,UTC_DATE(),25,NULL)", [appointment]);
    await native("CALL sp_CreateEstimateLineItem(?,1,'Reader deletion fixture',1,25,NULL)", [estimate]);
    await native("CALL sp_DeleteEstimateLineItem(?,1,NULL)", [estimate]);
    const key = JSON.stringify({ EstimateID: estimate, LineNumber: 1 });
    const [sets] = await manager.execute("CALL sp_ListAuditTrail('EstimateLineItem',?,2,'2000-01-01','2100-01-01',NULL,1)", [key]);
    const first = (sets as unknown as RowDataPacket[][])[0];
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ EntityType: "EstimateLineItem", OperationType: "Delete", ResponsibleUserID: 2, NewValue: null });
    expect(first[0].PreviousValue).not.toBeNull();
    const [nextSets] = await manager.execute("CALL sp_ListAuditTrail('EstimateLineItem',?,2,'2000-01-01','2100-01-01',?,1)", [key, String(first[0].EventID)]);
    const second = (nextSets as unknown as RowDataPacket[][])[0];
    expect(second).toHaveLength(1);
    expect(BigInt(second[0].EventID)).toBeLessThan(BigInt(first[0].EventID));
    expect(second[0]).toMatchObject({ OperationType: "Insert", PreviousValue: null });
    expect(second[0].NewValue).not.toBeNull();
    const [differentActor] = await manager.execute("CALL sp_ListAuditTrail('EstimateLineItem',?,3,NULL,NULL,NULL,1)", [key]);
    expect((differentActor as unknown as RowDataPacket[][])[0]).toEqual([]);
  });

  it.each(["audit", "history?entityType=Repair"])("uses the current database role for %s instead of signed/requested Manager claims", async path => {
    const handler = path === "audit" ? audit : history;
    await administrator.execute("UPDATE UserAccount SET RoleType='Service Advisor' WHERE UserID=1");
    try {
      const response = await handler(await apiRequest(path + (path.includes("?") ? "&" : "?") + "userId=1&role=Manager", "manager", undefined, { role: "Manager", userId: 1 }));
      expect(response.status).toBe(403);
      expect(await response.json()).not.toHaveProperty("total");
    } finally {
      await administrator.execute("UPDATE UserAccount SET RoleType='Manager' WHERE UserID=1");
    }
  });

  it.each(["audit", "history?entityType=Repair"])("rejects unmapped and nonmanager identities for %s, irrespective of actor filters", async path => {
    const handler = path === "audit" ? audit : history;
    for (const subject of ["unmapped", "advisor", "technician"]) {
      const response = await handler(await apiRequest(path + (path.includes("?") ? "&" : "?") + "actorUserId=1", subject, undefined, { userId: 1, role: "Manager" }));
      expect(response.status).toBe(403);
      expect(await response.json()).not.toHaveProperty("records");
    }
  });
});

describe("protected temporal audit wrapper and Next.js integration", () => {
  it("lets Mike search successful events with exact cursor pages and reviewed before/after values", async () => {
    const appointment = await book();
    const estimate = await native("CALL sp_CreateRepairEstimate(?,UTC_DATE(),25,NULL)", [appointment]);
    await native("CALL sp_CreateEstimateLineItem(?,1,'Private protected reader fixture',1,25,NULL)", [estimate]);
    await native("CALL sp_DeleteEstimateLineItem(?,1,NULL)", [estimate]);
    const params = new URLSearchParams({ entityType: "EstimateLineItem", recordId: JSON.stringify({ EstimateID: estimate, LineNumber: 1 }), actorUserId: "2", from: "2000-01-01", to: "2099-12-31", pageSize: "1" });
    // Exercise the shared snapshot directly as well as its authenticated route.
    const direct = await listTemporalTrail(parseTemporalTrailFilters(params), { userId: 1, resource: "audit" });
    expect(direct.records).toHaveLength(1);
    const response = await temporalTrail(await apiRequest(`audit-trail?${params}`, "manager"));
    expect(response.status).toBe(200);
    const first = await response.json();
    expect(first.records).toHaveLength(1);
    expect(first.records[0]).toMatchObject({ operation: "Delete", actor: { userId: 2 }, newValue: null, previousValue: { EstimateID: estimate, LineNumber: 1, Quantity: 1 } });
    expect(typeof first.records[0].eventId).toBe("string");
    expect(first.nextBeforeEventId).toBe(first.records[0].eventId);
    expect(JSON.stringify(first)).not.toMatch(/Private protected|Description|SessionAccount|Reason|ContextID/);
    params.set("beforeEventId", first.nextBeforeEventId);
    const second = await (await temporalTrail(await apiRequest(`audit-trail?${params}`, "manager"))).json();
    expect(second.records[0]).toMatchObject({ operation: "Insert", previousValue: null });
    expect(BigInt(second.records[0].eventId)).toBeLessThan(BigInt(first.records[0].eventId));
    params.set("beforeEventId", second.nextBeforeEventId);
    const terminal = await (await temporalTrail(await apiRequest(`audit-trail?${params}`, "manager"))).json();
    expect(terminal).toMatchObject({ records: [], nextBeforeEventId: null });
    params.delete("beforeEventId"); params.set("actorUserId", "3");
    expect((await (await temporalTrail(await apiRequest(`audit-trail?${params}`, "manager"))).json()).records).toEqual([]);
    expect(first).not.toHaveProperty("total");
  });

  it.each(["advisor", "technician", "unmapped"])("denies %s despite signed Manager claims and rejects requester override", async subject => {
    const response = await temporalTrail(await apiRequest("audit-trail?entityType=Repair&actorUserId=1", subject, undefined, { role: "Manager", userId: 1 }));
    expect(response.status).toBe(403);
    expect(await response.json()).not.toHaveProperty("records");
    const override = await temporalTrail(await apiRequest("audit-trail?entityType=Repair&requestingUserId=1", subject));
    expect([400, 403]).toContain(override.status);
  });

  it("independently enforces wrapper delegation, live Manager role and current role entitlement", async () => {
    const request = () => apiRequest("audit-trail?entityType=Repair", "manager");
    await administrator.execute("DELETE FROM PrincipalDelegation WHERE SessionAccount='shop_service@localhost' AND UserID=1 AND ProcedureName='sp_ListAuditTrailForActor'");
    try { expect((await temporalTrail(await request())).status).toBe(403); }
    finally { await administrator.execute("INSERT INTO PrincipalDelegation(SessionAccount,UserID,ProcedureName) VALUES ('shop_service@localhost',1,'sp_ListAuditTrailForActor')"); }
    await administrator.execute("UPDATE UserAccount SET RoleType='Service Advisor' WHERE UserID=1");
    try {
      expect((await temporalTrail(await request())).status).toBe(403);
      await expect(getDatabasePool().query("CALL sp_ListAuditTrailForActor(1,'Repair',NULL,NULL,NULL,NULL,NULL,1)")).rejects.toMatchObject({ errno: 52006 });
    } finally { await administrator.execute("UPDATE UserAccount SET RoleType='Manager' WHERE UserID=1"); }
    await administrator.execute("DELETE FROM RoleProcedurePermission WHERE RoleType='Manager' AND ProcedureName='sp_ListAuditTrailForActor'");
    try { expect((await temporalTrail(await request())).status).toBe(403); }
    finally { await administrator.execute("INSERT INTO RoleProcedurePermission(RoleType,ProcedureName) VALUES ('Manager','sp_ListAuditTrailForActor')"); }
  });

  it("reads through the wrapper without history SELECT, while the unrestricted reader stays denied", async () => {
    const schema = `\`${process.env.MYSQL_DATABASE}\``;
    const tables = Object.keys(servicePolicy.profiles.history);
    try {
      for (const table of tables) await administrator.query(`REVOKE SELECT (${serviceColumns(table)}) ON ${schema}.\`${table}\` FROM 'shop_service_calls'@'%'`);
      await closeDatabasePool();
      expect((await temporalTrail(await apiRequest("audit-trail?entityType=Repair", "manager"))).status).toBe(200);
      expect((await history(await apiRequest("history?entityType=Repair", "manager"))).status).toBe(403);
      await expect(getDatabasePool().query("CALL sp_ListAuditTrail(NULL,NULL,NULL,NULL,NULL,NULL,1)")).rejects.toMatchObject({ errno: 1370 });
      expect((await audit(await apiRequest("audit?entityType=Repair", "manager"))).status).toBe(200);
      expect((await dashboard(await apiRequest("dashboard", "manager"))).status).toBe(200);
    } finally {
      for (const table of tables) await administrator.query(`GRANT SELECT (${serviceColumns(table)}) ON ${schema}.\`${table}\` TO 'shop_service_calls'@'%'`);
      await closeDatabasePool();
    }
    expect((await history(await apiRequest("history?entityType=Customer&actorUserId=unknown", "manager"))).status).toBe(200);
  });

  it("preserves native EXECUTE denial and rejects expired, tampered and missing authentication", async () => {
    const schema = `\`${process.env.MYSQL_DATABASE}\``;
    await administrator.query(`REVOKE EXECUTE ON PROCEDURE ${schema}.sp_ListAuditTrailForActor FROM 'shop_service_calls'@'%'`);
    await closeDatabasePool();
    try { expect((await temporalTrail(await apiRequest("audit-trail?entityType=Repair", "manager"))).status).toBe(403); }
    finally { await administrator.query(`GRANT EXECUTE ON PROCEDURE ${schema}.sp_ListAuditTrailForActor TO 'shop_service_calls'@'%'`); await closeDatabasePool(); }
    expect((await temporalTrail(new Request("https://app.example.invalid/api/audit-trail?entityType=Repair"))).status).toBe(401);
    expect((await temporalTrail(await apiRequest("audit-trail?entityType=Repair", "manager", undefined, { exp: 1 }))).status).toBe(401);
    expect((await temporalTrail(await apiRequest("audit-trail?entityType=Repair", "manager", undefined, { aud: "wrong-api" }))).status).toBe(401);
  });
});

describe("Day 4 operational metrics and drill-downs against real MySQL", () => {
  async function readDashboard() {
    const response = await dashboard(await apiRequest("dashboard", "manager"));
    expect(response.status).toBe(200);
    return response.json();
  }
  it("uses the selected day for status counts and paged records with assignment restrictions", async () => {
    const date=String(await scalar("SELECT DATE_FORMAT(UTC_DATE()+INTERVAL 3000 DAY,'%Y-%m-%d')"));
    const ids:number[]=[];
    for(const [tech,hour] of [[1,"00"],[1,"09"],[2,"23"]] as const) {
      ids.push(await native("CALL sp_CreateServiceAppointment(1,5,?,NULL,?,'Selected dashboard day',60)",[tech,`${date} ${hour}:00:00`]));
    }
    const nextDate=String(await scalar("SELECT DATE_FORMAT(DATE_ADD(?,INTERVAL 1 DAY),'%Y-%m-%d')",[date]));
    const outside=await native("CALL sp_CreateServiceAppointment(1,5,1,NULL,?,'Outside dashboard day',60)",[`${nextDate} 00:00:00`]);
    await applied("sp_SetServiceAppointmentStatus","ServiceAppointment",ids[0],{status:"Checked In"});
    await applied("sp_SetServiceAppointmentStatus","ServiceAppointment",ids[0],{status:"In Progress"});
    await applied("sp_SetServiceAppointmentStatus","ServiceAppointment",ids[2],{status:"Cancelled",cancellationReason:"Private date fixture"});
    const response=await dashboard(await apiRequest(`dashboard?date=${date}`,"advisor"));
    expect(response.status).toBe(200);
    const summary=await response.json();
    expect(summary.date).toBe(date);expect(summary.daily.appointmentsScheduled).toBe(3);
    expect(summary.daily.appointmentsByStatus).toEqual(expect.arrayContaining([
      {status:"In Progress",label:"In Progress",count:1},
      {status:"Cancelled",label:"Cancelled",count:1},
      {status:"Completed",label:"Completed",count:0},
    ]));
    const readIds:number[]=[];
    for(let page=1;page<=3;page++) {
      const result=await appointments(await apiRequest(`appointments?date=${date}&page=${page}&pageSize=1&sort=appointmentDateTime&direction=desc`,"advisor"));
      expect(result.status).toBe(200);const body=await result.json();
      expect(body.total).toBe(summary.daily.appointmentsScheduled);expect(body.records).toHaveLength(1);
      readIds.push(body.records[0].appointmentId);
    }
    expect(readIds).toEqual([...ids].reverse());expect(new Set(readIds).size).toBe(3);
    expect(readIds).not.toContain(outside);
    for(const group of summary.daily.appointmentsByStatus) {
      const result=await appointments(await apiRequest(`appointments?date=${date}&status=${encodeURIComponent(group.status)}&pageSize=1`,"advisor"));
      expect(result.status).toBe(200);expect((await result.json()).total).toBe(group.count);
    }
    const assigned=await (await appointments(await apiRequest(`appointments?date=${date}&technicianId=2&role=Manager`,"technician"))).json();
    expect(assigned.total).toBe(2);expect(assigned.records.map((row:{appointmentId:number})=>row.appointmentId)).toEqual(ids.slice(0,2));
    expect((await dashboard(await apiRequest(`dashboard?date=${date}&role=Manager`,"technician"))).status).toBe(403);
    expect((await recordDetail(await apiRequest(`records/appointments/${ids[2]}`,"technician"),{params:Promise.resolve({resource:"appointments",recordId:String(ids[2])})})).status).toBe(404);
  });

  it("returns zero daily metrics and catalog status links for a day with no activity",async()=>{
    const response=await dashboard(await apiRequest("dashboard?date=1000-01-01","manager"));
    expect(response.status).toBe(200);const summary=await response.json();
    expect(summary.daily).toMatchObject({appointmentsScheduled:0,repairsDated:0,repairsCompleted:0,revenue:"0.00"});
    expect(summary.daily.appointmentsByStatus).toHaveLength(6);
    expect(summary.daily.appointmentsByStatus.every((group:{count:number})=>group.count===0)).toBe(true);
    expect((await (await appointments(await apiRequest("appointments?date=1000-01-01","manager"))).json()).records).toEqual([]);
  });

  it.each(["date=2026-02-29","date=2026-01-01&date=2026-01-02"])("rejects invalid selected dashboard dates against real authentication: %s",async query=>{
    expect((await dashboard(await apiRequest(`dashboard?${query}`,"manager"))).status).toBe(400);
  });
  async function invoiceFixture(invoiceDate: string, amount: string, finalize: boolean) {
    const { appointment, repair } = await openRepair();
    await applied("sp_OverrideRepairCompletion", "Repair", repair, { reason: "Private dashboard fixture" }, "manager");
    await applied("sp_SetServiceAppointmentStatus", "ServiceAppointment", appointment, { status: "Completed" });
    const invoice = await native("CALL sp_CreateInvoice(?,?,?,NULL)", [appointment, invoiceDate, amount]);
    await native("CALL sp_CreateInvoiceLineItem(?,'Metric fixture',1,?,NULL)", [invoice, amount]);
    if (finalize) await applied("sp_FinalizeInvoice", "Invoice", invoice);
    return invoice;
  }

  it("sums finalized invoice value on InvoiceDate exactly, excludes drafts/other days and handles an empty revenue day", async () => {
    // Production SQL has no revenue-recognition or payment policy. This tests
    // the explicitly labelled invoice-value report, not a cash-receipt rule.
    const before = await readDashboard();
    const date = before.date;
    const priorDate = String(await scalar("SELECT DATE_FORMAT(UTC_DATE()-INTERVAL 1 DAY,'%Y-%m-%d')"));
    const first = await invoiceFixture(date, "0.10", true);
    const second = await invoiceFixture(date, "0.20", true);
    const draft = await invoiceFixture(date, "999.99", false);
    const prior = await invoiceFixture(priorDate, "88.88", true);
    const result = await readDashboard();
    const cents = (value: string) => BigInt(value.replace(".", ""));
    expect(cents(result.daily.revenue)).toBe(cents(before.daily.revenue) + 30n);
    expect(result.daily.revenue).toBe(String(await scalar("SELECT CAST(COALESCE(SUM(TotalAmount),0) AS CHAR) FROM Invoice WHERE Status='Finalized' AND InvoiceDate=?", [date])));
    const response = await invoices(await apiRequest(`invoices?date=${date}&status=Finalized&pageSize=100`, "manager"));
    expect(response.status).toBe(200);
    const ids = (await response.json()).records.map((row: { invoiceId: number }) => row.invoiceId);
    expect(ids).toContain(first);
    expect(ids).toContain(second);
    expect(ids).not.toContain(draft);
    expect(ids).not.toContain(prior);
    // Verify the empty-day SUM also returns zero with the real DECIMAL type.
    expect(String(await scalar("SELECT CAST(COALESCE(SUM(TotalAmount),0) AS CHAR) FROM Invoice WHERE Status='Finalized' AND InvoiceDate='1000-01-01'"))).toMatch(/^0(?:\.00)?$/);
  });

  it("matches all five metric links and status breakdown links to authorized server totals", async () => {
    const summary = await readDashboard();
    const dailyCount = (table: string, column: string) => scalar(`SELECT COUNT(*) FROM ${table} WHERE ${column}>=? AND ${column}<DATE_ADD(?,INTERVAL 1 DAY)`, [summary.date, summary.date]);
    expect(summary.daily.appointmentsScheduled).toBe(Number(await dailyCount("ServiceAppointment", "AppointmentDateTime")));
    expect(summary.daily.repairsDated).toBe(Number(await dailyCount("Repair", "RepairDateTime")));
    expect(summary.daily.repairsCompleted).toBe(Number(await dailyCount("Repair", "CompletionDateTime")));
    expect(summary.lowInventoryParts).toBe(Number(await scalar("SELECT COUNT(*) FROM Part WHERE QuantityOnHand<MinimumInventoryLevel")));
    const links = dashboardLinks(summary.date);
    const cases = [
      [links.appointments, appointments, summary.daily.appointmentsScheduled],
      [links.repairs, repairs, summary.daily.repairsDated],
      [links.completed, repairs, summary.daily.repairsCompleted],
      [links.inventory, parts, summary.lowInventoryParts],
      [links.revenue, invoices, Number(await scalar("SELECT COUNT(*) FROM Invoice WHERE Status='Finalized' AND InvoiceDate=?", [summary.date]))],
    ] as const;
    for (const [link, get, total] of cases) {
      const response = await get(await apiRequest(link.slice(1) + "&pageSize=1", "manager"));
      expect(response.status, link).toBe(200);
      const body = await response.json();
      expect(body.total, link).toBe(total);
      expect(body.records.length).toBeLessThanOrEqual(1);
    }
    for (const group of summary.daily.appointmentsByStatus) {
      const body = await (await appointments(await apiRequest(`appointments?date=${summary.date}&status=${encodeURIComponent(group.status)}`, "advisor"))).json();
      expect(body.total).toBe(group.count);
    }
    for (const group of summary.repairsByStatus) {
      const body = await (await repairs(await apiRequest(`repairs?status=${encodeURIComponent(group.status)}`, "manager"))).json();
      expect(body.total).toBe(group.count);
    }
  });

  it("uses a strict below-minimum inventory threshold and includes inactive parts", async () => {
    const before = await readDashboard();
    const create = (number: string, minimum: number, active: number, quantity: number) => native(
      "CALL sp_CreatePart(?,'Dashboard threshold fixture',1,2,?,?,?,NULL)", [number, minimum, active, quantity], manager,
    );
    const inactive = await create("DAY4-INACTIVE-LOW", 2, 0, 1);
    const active = await create("DAY4-ACTIVE-LOW", 2, 1, 0);
    const equal = await create("DAY4-AT-MINIMUM", 2, 1, 2);
    const zeroMinimum = await create("DAY4-ZERO-MINIMUM", 0, 1, 0);
    const after = await readDashboard();
    expect(after.lowInventoryParts).toBe(before.lowInventoryParts + 2);
    const response = await parts(await apiRequest("parts?lowInventory=true&pageSize=100", "manager"));
    expect(response.status).toBe(200);
    const ids = (await response.json()).records.map((row: { partId: number }) => row.partId);
    expect(ids).toContain(inactive);
    expect(ids).toContain(active);
    expect(ids).not.toContain(equal);
    expect(ids).not.toContain(zeroMinimum);
  });

  it("uses half-open day bounds and stable appointment ordering with assignment-aware counts", async () => {
    const date = "2097-01-03";
    const create = (time: string, tech = 1) => native("CALL sp_CreateServiceAppointment(1,?,?,NULL,?,'Day boundary fixture',1)", [tech === 1 ? 5 : 1, tech, time]);
    await create("2097-01-02 23:59:00");
    const midnight = await create(`${date} 00:00:00`);
    const tied = await create(`${date} 00:00:00`, 2);
    const last = await create(`${date} 23:59:00`);
    await create("2097-01-04 00:00:00");
    for (const [page, expected] of [[1, midnight], [2, tied], [3, last]] as const) {
      const response = await appointments(await apiRequest(`appointments?date=${date}&status=Scheduled&page=${page}&pageSize=1`, "manager"));
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.total).toBe(3);
      expect(body.records.map((row: { appointmentId: number }) => row.appointmentId)).toEqual([expected]);
    }
    const assigned = await (await appointments(await apiRequest(`appointments?date=${date}&status=Scheduled&pageSize=1&page=2&technicianId=2`, "technician"))).json();
    expect(assigned.total).toBe(2);
    expect(assigned.records[0].appointmentId).toBe(last);
    const beyond = await (await appointments(await apiRequest(`appointments?date=${date}&page=99&pageSize=1`, "technician"))).json();
    expect(beyond).toMatchObject({ records: [], total: 2 });
    const empty = await (await appointments(await apiRequest(`appointments?date=${date}&status=Cancelled`, "technician"))).json();
    expect(empty).toMatchObject({ records: [], total: 0 });
  });

  it.each([
    ["repairs", repairs, "SELECT RepairID AS id FROM Repair ORDER BY RepairDateTime,RepairID", "repairId"],
    ["parts?lowInventory=true", parts, "SELECT PartID AS id FROM Part WHERE QuantityOnHand<MinimumInventoryLevel ORDER BY PartNumber,PartID", "partId"],
    ["invoices?status=Finalized", invoices, "SELECT InvoiceID AS id FROM Invoice WHERE Status='Finalized' ORDER BY InvoiceDate,InvoiceID", "invoiceId"],
  ] as const)("paginates %s in SQL and preserves totals beyond the last page", async (path, get, sql, key) => {
    const [reference] = await administrator.query<RowDataPacket[]>(sql);
    const join = path.includes("?") ? "&" : "?";
    const page = await (await get(await apiRequest(`${path}${join}page=2&pageSize=1`, "manager"))).json();
    expect(page.total).toBe(reference.length);
    expect(page.records.map((row: Record<string, unknown>) => row[key])).toEqual(reference.slice(1, 2).map((row) => row.id));
    const empty = await (await get(await apiRequest(`${path}${join}page=999&pageSize=1`, "manager"))).json();
    expect(empty).toMatchObject({ records: [], total: reference.length });
  });

  it("keeps native Invoice SELECT independent from a valid token and dashboard policy", async () => {
    await administrator.query(`REVOKE SELECT (${serviceColumns("Invoice")}) ON \`${process.env.MYSQL_DATABASE}\`.Invoice FROM 'shop_service_calls'@'%'`);
    await closeDatabasePool();
    try {
      for (const [path, get] of [["dashboard", dashboard], ["invoices", invoices]] as const) {
        const response = await get(await apiRequest(path, "manager"));
        expect(response.status).toBe(403);
        expect(await response.json()).toEqual({ error: { code: "FORBIDDEN", message: "Access denied." } });
      }
    } finally {
      await administrator.query(`GRANT SELECT (${serviceColumns("Invoice")}) ON \`${process.env.MYSQL_DATABASE}\`.Invoice TO 'shop_service_calls'@'%'`);
      await closeDatabasePool();
    }
  });
});

// Login/callback handlers execute the real openid-client implementation, real
// HTTPS discovery/token/JWKS, encrypted Redis records, and the production verifier.
function cookieFrom(response: Response, name: string) {
  const match = response.headers.getSetCookie().join(", ").match(new RegExp(`(?:^|,\\s*)${name}=([^;]*)`));
  if (!match?.[1]) throw new Error("Fixture cookie was not returned");
  return `${name}=${match[1]}`;
}
function sessionRequest(path: string, cookie = "", body?: unknown, origin: string | null = "https://app.example.invalid") {
  return new Request(`https://app.example.invalid/api/${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { Cookie: cookie, ...(origin ? { Origin: origin } : {}), "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
async function startLogin(subject = "advisor", mode = "") {
  const start = await login(sessionRequest("auth/login", "", {}));
  expect(start.status).toBe(303);
  const cookie = cookieFrom(start, TRANSACTION_COOKIE);
  const authorization = new URL(start.headers.get("Location")!);
  authorization.searchParams.set("fixture_subject", subject);
  if (mode) authorization.searchParams.set("fixture_mode", mode);
  const provider = await fetch(authorization, { redirect: "manual" });
  expect(provider.status).toBe(302);
  return { start, cookie, authorization, callbackUrl: provider.headers.get("Location")! };
}
async function browserLogin(subject = "advisor", mode = "") {
  const flow = await startLogin(subject, mode);
  const response = await callback(new Request(flow.callbackUrl, { headers: { Cookie: flow.cookie } }));
  return { ...flow, response };
}

describe("server-managed OIDC login and session integration", () => {
  it("keeps browser login closed with a local error redirect when required setup is missing", async () => {
    const appUrl = process.env.OIDC_APP_URL;
    delete process.env.OIDC_APP_URL;
    try {
      const request = sessionRequest("auth/login", "", {});
      request.headers.set("Accept", "text/html");
      const response = await login(request);
      expect(response.status).toBe(303);
      expect(response.headers.get("Location")).toBe("/auth/error?reason=unavailable");
      expect(response.headers.getSetCookie()).toEqual([]);
      expect(response.headers.get("Cache-Control")).toBe("no-store");
    } finally {
      if (appUrl === undefined) delete process.env.OIDC_APP_URL;
      else process.env.OIDC_APP_URL = appUrl;
    }
  });
  it("validates the local provider code response", async () => {
    const flow = await startLogin();
    const id = cookieId(new Request("https://app.example.invalid", { headers: { Cookie: flow.cookie } }), TRANSACTION_COOKIE)!;
    const transaction = await loadRecord("transaction", id);
    expect(transaction).toBeDefined();
    try {
      const tokens = await oidc.authorizationCodeGrant(await oidcClient(), new URL(flow.callbackUrl), {
        pkceCodeVerifier: transaction!.verifier, expectedNonce: transaction!.nonce, expectedState: transaction!.state, idTokenExpected: true,
      });
      expect(tokens.claims()?.sub).toBe("advisor");
    } catch (error) {
      const e = error as { name?: string; code?: string; error_description?: string; cause?: { name?: string; code?: string; message?: string } };
      throw new Error(`Local provider exchange: ${e.name} ${e.code} ${e.error_description}; ${e.cause?.name} ${e.cause?.code}`);
    }
  });
  it("uses S256 PKCE/state/nonce and HttpOnly Secure SameSite cookies without exposing tokens", async () => {
    const { start, authorization, cookie, response } = await browserLogin();
    expect(authorization.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authorization.searchParams.get("response_type")).toBe("code");
    expect(authorization.searchParams.get("audience")).toBe("private-vsm-api");
    expect(authorization.searchParams.get("state")).toBeTruthy();
    expect(authorization.searchParams.get("nonce")).toBeTruthy();
    expect(authorization.searchParams.has("code_verifier")).toBe(false);
    for (const result of [start, response]) {
      const cookies = result.headers.getSetCookie().join(";");
      expect(cookies).toContain("HttpOnly");
      expect(cookies).toContain("Secure");
      expect(cookies).toMatch(/SameSite=lax/i);
      expect(cookies).not.toContain("Domain=");
      expect(cookies).not.toContain("eyJ");
      expect(result.headers.get("Cache-Control")).toBe("no-store");
    }
    expect(response.status).toBe(303);
    expect(response.headers.get("Location")).toBe("https://app.example.invalid/dashboard");
    const sessionCookie = cookieFrom(response, SESSION_COOKIE);
    const status = await sessionStatus(sessionRequest("auth/session", sessionCookie));
    expect(status.status).toBe(200);
    const body = await status.json();
    expect(body.authenticated).toBe(true);
    expect(Object.keys(body).sort()).toEqual(["authenticated", "expiresAt"]);
    expect((await dashboard(sessionRequest("dashboard", sessionCookie))).status).toBe(200);
    const transactionId = cookieId(new Request("https://app.example.invalid", { headers: { Cookie: cookie } }), TRANSACTION_COOKIE)!;
    expect(await loadRecord("transaction", transactionId)).toBeUndefined();
  });

  it.each(["wrong_nonce", "wrong_pkce", "invalid_access", "expired_access"])("rejects %s during a real code exchange", async (mode) => {
    const { response } = await browserLogin("advisor", mode);
    expect(response.headers.get("Location")).toBe("https://app.example.invalid/auth/error?reason=sign_in_failed");
    expect(response.headers.getSetCookie().join(";")).not.toContain(`${SESSION_COOKIE}=`);
  });

  it("rejects unmapped provider subjects without issuing an application session", async () => {
    const { response } = await browserLogin("unmapped");
    expect(response.headers.get("Location")).toBe("https://app.example.invalid/auth/error?reason=access_denied");
    expect(response.headers.getSetCookie().join(";")).not.toContain(`${SESSION_COOKIE}=`);
  });

  it("rejects state mismatch, missing browser binding, and replayed callbacks", async () => {
    const flow = await startLogin();
    const changed = new URL(flow.callbackUrl);
    changed.searchParams.set("state", "attacker-state");
    const bad = await callback(new Request(changed, { headers: { Cookie: flow.cookie } }));
    expect(bad.headers.get("Location")).toContain("reason=sign_in_failed");
    const replay = await callback(new Request(flow.callbackUrl, { headers: { Cookie: flow.cookie } }));
    expect(replay.headers.get("Location")).toContain("reason=sign_in_failed");
    const missing = await callback(new Request((await startLogin()).callbackUrl));
    expect(missing.headers.get("Location")).toContain("reason=sign_in_failed");
  });

  it("preserves role restrictions and assignment-scoped appointment totals through sessions", async () => {
    const flow = await browserLogin("technician");
    const cookie = cookieFrom(flow.response, SESSION_COOKIE);
    for (const [path, get] of [["dashboard", dashboard], ["invoices", invoices], ["audit", audit], ["history?entityType=Repair", history]] as const) {
      expect((await get(sessionRequest(path, cookie))).status, path).toBe(403);
    }
    expect((await repairs(sessionRequest("repairs",cookie))).status).toBe(200);
    expect((await parts(sessionRequest("parts",cookie))).status).toBe(200);
    const response = await appointments(sessionRequest("appointments?pageSize=2&technicianId=2&role=Manager", cookie));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.total).toBe(Number(await scalar("SELECT COUNT(*) FROM ServiceAppointment WHERE TechnicianID=1")));
    expect(body.records.every((row: { technicianId: number }) => row.technicianId === 1)).toBe(true);
    const managerFlow = await browserLogin("manager");
    const managerCookie = cookieFrom(managerFlow.response, SESSION_COOKIE);
    expect((await audit(sessionRequest("audit", managerCookie))).status).toBe(200);
    expect((await temporalTrail(sessionRequest("audit-trail?entityType=Repair", managerCookie))).status).toBe(200);
    expect((await temporalTrail(sessionRequest("audit-trail?entityType=Repair", cookie))).status).toBe(403);
  });

  it("rechecks subject mappings and token validity on every session-authenticated request", async () => {
    const flow = await browserLogin("advisor");
    const cookie = cookieFrom(flow.response, SESSION_COOKIE);
    const mappings = process.env.WORKFLOW_AUTH_SUBJECTS_JSON;
    process.env.WORKFLOW_AUTH_SUBJECTS_JSON = JSON.stringify({ manager: 1, technician: 3 });
    try { expect((await dashboard(sessionRequest("dashboard", cookie))).status).toBe(403); }
    finally { process.env.WORKFLOW_AUTH_SUBJECTS_JSON = mappings; }
    const now = Math.floor(Date.now() / 1000);
    const id = await saveRecord("session", { accessToken: await token("advisor", { exp: now - 60 }), subject: "advisor", expiresAt: now + 60 }, 60);
    expect((await dashboard(sessionRequest("dashboard", `${SESSION_COOKIE}=${id}`))).status).toBe(401);
    const expired = await saveRecord("session", { accessToken: await token(), subject: "advisor", expiresAt: now - 1 }, 60);
    expect((await sessionStatus(sessionRequest("auth/session", `${SESSION_COOKIE}=${expired}`))).status).toBe(401);
    const short = await saveRecord("session", { accessToken: await token(), subject: "advisor", expiresAt: now + 30 }, 1);
    await new Promise((resolve) => setTimeout(resolve, 1100));
    expect((await appointments(sessionRequest("appointments", `${SESSION_COOKIE}=${short}`))).status).toBe(401);
  });

  it("requires an explicit same-origin request for session-authenticated workflow writes", async () => {
    const flow = await browserLogin("advisor");
    const cookie = cookieFrom(flow.response, SESSION_COOKIE);
    const id = await book();
    const command = { entityType: "ServiceAppointment", recordId: id, procedureName: "sp_SetServiceAppointmentStatus", parameters: { status: "Checked In" } };
    expect((await workflow(sessionRequest("workflow/actions", cookie, command, null))).status).toBe(403);
    expect((await workflow(sessionRequest("workflow/actions", cookie, command, "https://evil.example.invalid"))).status).toBe(403);
    expect((await workflow(sessionRequest("workflow/actions", cookie, command))).status).toBe(200);
    expect(await scalar("SELECT UserID FROM AuditLog WHERE AffectedEntity='ServiceAppointment' AND AffectedRecordID=? ORDER BY AuditLogID DESC LIMIT 1", [id])).toBe(2);
  });

  it("creates appointments with the OIDC session creator and rejects cross-origin booking and expired sessions", async () => {
    const flow = await browserLogin("advisor");
    const cookie = cookieFrom(flow.response, SESSION_COOKIE);
    expect((await appointmentOptions(sessionRequest("appointments/options?resource=customers", cookie))).status).toBe(200);
    const response = await appointmentCreate(sessionRequest("appointments/create", cookie));
    expect(response.status).toBe(200); const metadata = await response.json();
    expect(metadata.availability).toBe("ready");
    const when = await scalar("SELECT DATE_FORMAT(TIMESTAMP(UTC_DATE()+INTERVAL 1900 DAY,'09:00:00'),'%Y-%m-%dT%H:%i')");
    const command = { intent: "create", resource: "appointments", actionId: metadata.action.id, parameters: {
      customerId: 1, vehicleId: 5, technicianId: 1, appointmentDateTime: when,
      serviceRequestDescription: "Session booking fixture", estimatedDuration: 60,
    } };
    const count = await scalar("SELECT COUNT(*) FROM ServiceAppointment");
    expect((await workflow(sessionRequest("workflow/actions", cookie, command, null))).status).toBe(403);
    expect((await workflow(sessionRequest("workflow/actions", cookie, command, "https://evil.example.invalid"))).status).toBe(403);
    expect(await scalar("SELECT COUNT(*) FROM ServiceAppointment")).toBe(count);
    const created = await workflow(sessionRequest("workflow/actions", cookie, command));
    expect(created.status).toBe(200); const result = await created.json();
    expect(await scalar("SELECT CreatedByUserID FROM ServiceAppointment WHERE AppointmentID=?", [result.recordId])).toBe(2);
    const expired = await saveRecord("session", { accessToken: await token(), subject: "advisor", expiresAt: Math.floor(Date.now() / 1000) - 1 }, 60);
    expect((await workflow(sessionRequest("workflow/actions", `${SESSION_COOKIE}=${expired}`, command))).status).toBe(401);
    expect(Number(await scalar("SELECT COUNT(*) FROM ServiceAppointment"))).toBe(Number(count) + 1);
  });

  it("revokes the session before provider logout and rejects cookie replay", async () => {
    const flow = await browserLogin("advisor");
    const cookie = cookieFrom(flow.response, SESSION_COOKIE);
    expect((await logout(sessionRequest("auth/logout", cookie, {}, "https://evil.example.invalid"))).status).toBe(403);
    expect((await logout(sessionRequest("auth/logout", cookie, {}, null))).status).toBe(403);
    expect((await dashboard(sessionRequest("dashboard", cookie))).status).toBe(200);
    const result = await logout(sessionRequest("auth/logout", cookie, {}));
    expect(result.status).toBe(303);
    expect(result.headers.getSetCookie().join(";")).toContain("Max-Age=0");
    const providerUrl = new URL(result.headers.get("Location")!);
    expect(providerUrl.origin).toBe(new URL(issuer).origin);
    expect(providerUrl.pathname).toBe("/oidc/logout");
    expect(providerUrl.searchParams.get("post_logout_redirect_uri")).toBe("https://app.example.invalid/signed-out");
    expect(providerUrl.searchParams.has("id_token_hint")).toBe(false);
    const provider = await fetch(providerUrl, { redirect: "manual" });
    expect(provider.headers.get("Location")).toBe("https://app.example.invalid/signed-out");
    expect((await dashboard(sessionRequest("dashboard", cookie))).status).toBe(401);
    expect((await sessionStatus(sessionRequest("auth/session"))).status).toBe(200);
    expect(await (await sessionStatus(sessionRequest("auth/session"))).json()).toEqual({ authenticated: false });
  });

  it("denies forged cookies and does not let an invalid explicit bearer fall back to a valid session", async () => {
    expect((await dashboard(sessionRequest("dashboard", `${SESSION_COOKIE}=${"a".repeat(43)}`))).status).toBe(401);
    const flow = await browserLogin("advisor");
    const cookie = cookieFrom(flow.response, SESSION_COOKIE);
    const request = sessionRequest("dashboard", cookie);
    request.headers.set("Authorization", "Bearer invalid");
    expect((await dashboard(request)).status).toBe(401);
  });
});

async function detailResponse(resource: string, id: number | string, subject = "manager") {
  return recordDetail(await apiRequest(`records/${resource}/${id}`, subject), { params: Promise.resolve({ resource, recordId: String(id) }) });
}
async function detailData(resource: string, id: number, subject = "manager"): Promise<RecordDetail> {
  const response = await detailResponse(resource, id, subject);
  expect(response.status).toBe(200);
  return response.json();
}
function presentedBody(detail: RecordDetail, action: RecordAction, parameters: Record<string, unknown> = {}) {
  return { resource: detail.resource, recordId: detail.recordId, expectedStatus: detail.record.status, actionId: action.id, parameters };
}
async function presented(detail: RecordDetail, action: RecordAction, parameters = {}, subject = "advisor") {
  return workflow(await apiRequest("workflow/actions", subject, presentedBody(detail, action, parameters)));
}

describe("metadata-driven operational details and forms", () => {
  it.each(["appointments", "repairs", "parts", "invoices"])("returns reviewed %s detail fields without private columns or SQL", async resource => {
    const detail = await detailData(resource, 1);
    expect(detail.resource).toBe(resource);
    expect(detail.recordId).toBe(1);
    expect(detail.fields.length).toBeGreaterThan(0);
    expect(Object.keys(detail.record).sort()).toEqual(detail.fields.map(field => field.key).sort());
    expect(JSON.stringify(detail)).not.toMatch(/Password|SessionAccount|procedureName|sp_|CreatedBy|customerName|customerId|unitCost|unitSellingPrice/);
    if (resource === "parts") expect(detail.workflow).toEqual({ availability: "read-only", actions: [] });
  });

  it("preserves assigned appointment details, permits parts, and denies invoices to technicians", async () => {
    const own = await book(1); const other = await book(2);
    expect((await detailResponse("appointments", own, "technician")).status).toBe(200);
    expect((await detailResponse("appointments", other, "technician")).status).toBe(404);
    expect((await detailResponse("appointments", 2147483647, "technician")).status).toBe(404);
    expect((await detailResponse("parts",1,"technician")).status).toBe(200);
    expect((await detailResponse("invoices",1,"technician")).status).toBe(403);
  });

  it("authenticates before parsing detail references and rejects unsupported resources", async () => {
    const context = { params: Promise.resolve({ resource: "UserAccount", recordId: "not-an-id" }) };
    expect((await recordDetail(new Request("https://app.example.invalid/api/records/UserAccount/not-an-id"), context)).status).toBe(401);
    expect((await detailResponse("UserAccount", 1)).status).toBe(404);
    expect((await detailResponse("appointments", "1 OR 1=1")).status).toBe(400);
    expect((await detailResponse("appointments", 1, "unmapped")).status).toBe(403);
  });

  it("uses current indicator labels rather than a client status dictionary", async () => {
    const id = await book();
    const original = await scalar("SELECT Description FROM IndicatorValue WHERE IndicatorName='appointment_status' AND ValueCode='Scheduled'");
    await administrator.execute("UPDATE IndicatorValue SET Description='Live catalog appointment label' WHERE IndicatorName='appointment_status' AND ValueCode='Scheduled'");
    try {
      const detail = await detailData("appointments", id, "advisor");
      expect(detail.fields.find(field => field.key === "status")?.options).toContainEqual({ value: "Scheduled", label: "Live catalog appointment label" });
    } finally {
      await administrator.execute("UPDATE IndicatorValue SET Description=? WHERE IndicatorName='appointment_status' AND ValueCode='Scheduled'", [original]);
    }
  });

  it("executes opaque actions with real server-managed sessions, refreshes actions, and rejects stale replay", async () => {
    const id = await book(); const flow = await browserLogin("advisor"); const cookie = cookieFrom(flow.response, SESSION_COOKIE);
    const response = await recordDetail(sessionRequest(`records/appointments/${id}`, cookie), { params: Promise.resolve({ resource: "appointments", recordId: String(id) }) });
    expect(response.status).toBe(200); const detail: RecordDetail = await response.json();
    const action = detail.workflow.actions.find(action => action.target === "Checked In")!; expect(action).toBeTruthy();
    expect((await workflow(sessionRequest("workflow/actions", cookie, presentedBody(detail, action)))).status).toBe(200);
    expect(await scalar("SELECT Status FROM ServiceAppointment WHERE AppointmentID=?", [id])).toBe("Checked In");
    const refreshed = await detailData("appointments", id, "advisor");
    expect(refreshed.record.status).toBe("Checked In"); expect(refreshed.workflow.actions.every(action => action.target === "In Progress")).toBe(true);
    expect((await presented(detail, action)).status).toBe(409);
    expect(await scalar("SELECT UserID FROM AuditLog WHERE AffectedEntity='ServiceAppointment' AND AffectedRecordID=? ORDER BY AuditLogID DESC LIMIT 1", [id])).toBe(2);
  });

  it("renders and enforces a newly required reason from live transition metadata", async () => {
    const id = await book();
    const where = "EntityType='ServiceAppointment' AND FromStatus='Scheduled' AND ToStatus='Cancelled' AND ProcedureName='sp_SetServiceAppointmentStatus'";
    const original = await scalar(`SELECT RequiresReason FROM WorkflowTransition WHERE ${where}`);
    await administrator.query(`UPDATE WorkflowTransition SET RequiresReason=1 WHERE ${where}`);
    try {
      const detail = await detailData("appointments", id, "advisor"); const action = detail.workflow.actions.find(action => action.target === "Cancelled")!;
      expect(action.fields[0]).toMatchObject({ key: "cancellationReason", required: true });
      expect((await presented(detail, action)).status).toBe(400);
      expect((await presented(detail, action, { cancellationReason: "Reviewed live metadata cancellation" })).status).toBe(200);
    } finally { await administrator.execute(`UPDATE WorkflowTransition SET RequiresReason=? WHERE ${where}`, [original]); }
  });

  it("rejects forged action IDs, procedure selections, actors, and target parameters", async () => {
    const id = await book(); const detail = await detailData("appointments", id, "advisor"); const action = detail.workflow.actions[0];
    expect((await workflow(await apiRequest("workflow/actions", "advisor", { ...presentedBody(detail, action), actionId: "0".repeat(64) }))).status).toBe(403);
    expect((await workflow(await apiRequest("workflow/actions", "advisor", { ...presentedBody(detail, action), procedureName: "sp_ResolveActor" }))).status).toBe(400);
    for (const parameters of [{ actorId: 1 }, { status: "Completed" }, { technicianId: 2 }]) expect((await presented(detail, action, parameters)).status).toBe(400);
    expect(await scalar("SELECT Status FROM ServiceAppointment WHERE AppointmentID=?", [id])).toBe("Scheduled");
  });

  it.each(["delegation", "role permission", "native EXECUTE"])("rechecks %s after discovery instead of trusting the old form", async gate => {
    const id = await book(); const detail = await detailData("appointments", id, "advisor"); const action = detail.workflow.actions.find(action => action.target === "Checked In")!;
    if (gate === "delegation") await administrator.query("DELETE FROM PrincipalDelegation WHERE SessionAccount='shop_service@localhost' AND UserID=2 AND ProcedureName='sp_SetServiceAppointmentStatus'");
    if (gate === "role permission") await administrator.query("DELETE FROM RoleProcedurePermission WHERE RoleType='Service Advisor' AND ProcedureName='sp_SetServiceAppointmentStatus'");
    if (gate === "native EXECUTE") await administrator.query(`REVOKE EXECUTE ON PROCEDURE \`${process.env.MYSQL_DATABASE}\`.sp_SetServiceAppointmentStatus FROM 'shop_service_calls'@'%'`);
    try {
      expect((await detailData("appointments", id, "advisor")).workflow.actions).not.toContainEqual(action);
      expect((await presented(detail, action)).status).toBe(403);
      expect(await scalar("SELECT Status FROM ServiceAppointment WHERE AppointmentID=?", [id])).toBe("Scheduled");
    } finally {
      if (gate === "delegation") await administrator.query("INSERT INTO PrincipalDelegation(SessionAccount,UserID,ProcedureName) VALUES ('shop_service@localhost',2,'sp_SetServiceAppointmentStatus')");
      if (gate === "role permission") await administrator.query("INSERT INTO RoleProcedurePermission(RoleType,ProcedureName) VALUES ('Service Advisor','sp_SetServiceAppointmentStatus')");
      if (gate === "native EXECUTE") await administrator.query(`GRANT EXECUTE ON PROCEDURE \`${process.env.MYSQL_DATABASE}\`.sp_SetServiceAppointmentStatus TO 'shop_service_calls'@'%'`);
    }
  });

  it("leaves details readable with an explicit unavailable-action state when metadata SELECT is missing", async () => {
    await administrator.query(`REVOKE SELECT (${serviceColumns("WorkflowState")}) ON \`${process.env.MYSQL_DATABASE}\`.WorkflowState FROM 'shop_service_calls'@'%'`);
    await closeDatabasePool();
    try {
      const detail = await detailData("appointments", 1, "advisor");
      expect(detail.record.appointmentId).toBe(1); expect(detail.workflow).toEqual({ availability: "unavailable", actions: [] });
    } finally {
      await administrator.query(`GRANT SELECT (${serviceColumns("WorkflowState")}) ON \`${process.env.MYSQL_DATABASE}\`.WorkflowState TO 'shop_service_calls'@'%'`);
      await closeDatabasePool();
    }
  });

  it("binds repair completion to the protected appointment assignment and commits parts atomically", async () => {
    const { repair } = await openRepair(); const detail = await detailData("repairs", repair);
    const action = detail.workflow.actions.find(action => action.label === "Complete repair and record parts")!; expect(action).toBeTruthy();
    const stock = Number(await scalar("SELECT QuantityOnHand FROM Part WHERE PartID=1"));
    expect((await presented(detail, action, { technicianId: 2, parts: [] }, "manager")).status).toBe(400);
    expect((await presented(detail, action, { parts: [{ partId: 1, qty: 1 }] }, "manager")).status).toBe(200);
    expect(await scalar("SELECT Status FROM Repair WHERE RepairID=?", [repair])).toBe("Completed");
    expect(Number(await scalar("SELECT QuantityOnHand FROM Part WHERE PartID=1"))).toBe(stock - 1);
    expect((await detailData("repairs", repair)).workflow.actions).toEqual([]);
  });

  it("enforces manager override reason metadata and does not expose the override to advisors", async () => {
    const { repair } = await openRepair(); const detail = await detailData("repairs", repair);
    const action = detail.workflow.actions.find(action => action.label === "Override repair completion")!; expect(action.confirmation).toBe(true);
    expect(action.fields[0]).toMatchObject({ key: "reason", required: true, maxLength: 500 });
    expect((await detailData("repairs", repair, "advisor")).workflow.actions).not.toContainEqual(action);
    expect((await presented(detail, action, { reason: "Unauthorized actor" }, "advisor")).status).toBe(403);
    expect((await presented(detail, action, {}, "manager")).status).toBe(400);
    expect((await presented(detail, action, { reason: "Reviewed metadata renderer integration" }, "manager")).status).toBe(200);
  });

  it("finalizes invoices through the same generic action contract", async () => {
    const { appointment, repair } = await openRepair();
    await applied("sp_OverrideRepairCompletion", "Repair", repair, { reason: "Invoice renderer fixture" }, "manager");
    await applied("sp_SetServiceAppointmentStatus", "ServiceAppointment", appointment, { status: "Completed" });
    const invoice = await native("CALL sp_CreateInvoice(?,UTC_DATE(),25,NULL)", [appointment]);
    await native("CALL sp_CreateInvoiceLineItem(?,'Metadata form fixture',1,25,NULL)", [invoice]);
    const detail = await detailData("invoices", invoice, "advisor"); const action = detail.workflow.actions[0];
    expect(action.label).toBe("Finalize invoice"); expect(action.confirmation).toBe(true);
    expect((await presented(detail, action)).status).toBe(200);
    expect((await detailData("invoices", invoice, "advisor")).workflow.actions).toEqual([]);
  });
});


describe("regional metadata and internal labor expense through authenticated APIs",()=>{
  const context=(resource:string)=>({params:Promise.resolve({resource})});
  async function screen(resource:string,key:number,subject="manager"):Promise<MaintenanceScreen> {
    const response=await maintenanceRead(await apiRequest(`maintenance/${resource}?key=${key}`,subject),context(resource));
    expect(response.status).toBe(200);return response.json();
  }
  it("offers Manager-only expense correction on completed work, validates exact money and audits the snapshot",async()=>{
    const {appointment,repair}=await openRepair();
    await applied("sp_CompleteRepair","Repair",repair,{technicianId:1,parts:[]},"technician");
    const managerScreen=await screen("repairs",repair);
    const expense=managerScreen.actions.find(action=>action.fields.some(field=>field.key==="actualLaborCost"))!;
    expect(expense).toBeTruthy();expect((await screen("repairs",repair,"advisor")).actions).toEqual([]);
    const request=(parameters:Record<string,unknown>,subject="manager")=>apiRequest("maintenance/repairs",subject,{key:String(repair),actionId:expense.id,parameters});
    expect((await maintenanceWrite(await request({actualLaborCost:"1.001",reason:"Bad precision"}),context("repairs"))).status).toBe(400);
    expect((await maintenanceWrite(await request({actualLaborCost:"12.37",reason:"Approved direct expense"},"advisor"),context("repairs"))).status).toBe(403);
    expect((await maintenanceWrite(await request({actualLaborCost:"12.37",reason:"Approved direct expense"}),context("repairs"))).status).toBe(200);
    expect(await scalar("SELECT ActualLaborCost FROM Repair WHERE RepairID=?",[repair])).toBe("12.37");
    const response=await history(await apiRequest(`history?entityType=Repair&recordId=${repair}`,"manager"));
    expect(response.status).toBe(200);const versions=await response.json();
    expect(versions.records.some((row:{newValue:Record<string,unknown>})=>Number(row.newValue.ActualLaborCost)===12.37)).toBe(true);
    expect((await history(await apiRequest(`history?entityType=Repair&recordId=${repair}`,"advisor"))).status).toBe(403);
    const advisorScreen=await screen("repairs",repair,"advisor");expect(advisorScreen.record).not.toHaveProperty("actualLaborCost");
    const tech=await recordDetail(await apiRequest(`records/repairs/${repair}`,"technician"),{params:Promise.resolve({resource:"repairs",recordId:String(repair)})});
    expect(JSON.stringify(await tech.json())).not.toContain("ActualLaborCost");
    expect(await scalar("SELECT Status FROM ServiceAppointment WHERE AppointmentID=?",[appointment])).toBe("In Progress");
  });
  it("uses approved region lookups and can correct closed service geography without reopening work",async()=>{
    const appointment=await book();
    await applied("sp_SetServiceAppointmentStatus","ServiceAppointment",appointment,{status:"Cancelled",cancellationReason:"Private regional fixture"});
    const current=await screen("appointments",appointment);
    const action=current.actions.find(action=>action.fields.some(field=>field.key==="regionId"))!;
    expect(action).toBeTruthy();expect((await screen("appointments",appointment,"advisor")).actions).toEqual([]);
    const choices=await regionOptions(await apiRequest("maintenance/options?resource=regions","manager"));
    expect(choices.status).toBe(200);expect((await choices.json()).records).toContainEqual(expect.objectContaining({value:0}));
    expect((await regionOptions(await apiRequest("maintenance/options?resource=regions","technician"))).status).toBe(403);
    const response=await maintenanceWrite(await apiRequest("maintenance/appointments","manager",{key:String(appointment),actionId:action.id,parameters:{regionId:0,reason:"No location evidence"}}),context("appointments"));
    expect(response.status).toBe(200);expect(await scalar("SELECT Status FROM ServiceAppointment WHERE AppointmentID=?",[appointment])).toBe("Cancelled");
    const invalid=await maintenanceWrite(await apiRequest("maintenance/appointments","manager",{key:String(appointment),actionId:action.id,parameters:{regionId:999,reason:"Invalid reference"}}),context("appointments"));
    expect(invalid.status).toBe(400);
  });
});
