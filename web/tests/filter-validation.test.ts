import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fixtureGuiRows } from "./support/gui-fixtures";
import type { IndicatorRow } from "../src/lib/server/gui-metadata";

const access = vi.hoisted(() => vi.fn());
vi.mock("../src/lib/server/read-access", () => ({ requireBusinessReadAccess: access, requireAuditReadAccess: access }));
const db = vi.hoisted(() => ({ getConnection:vi.fn(), query:vi.fn(), execute:vi.fn(), beginTransaction:vi.fn(), commit:vi.fn(), rollback:vi.fn(), release:vi.fn(), destroy:vi.fn() }));
vi.mock("../src/lib/server/db", () => ({ getDatabasePool:() => db }));
import { GET as appointments } from "../src/app/api/appointments/route";
import { GET as repairs } from "../src/app/api/repairs/route";
import { GET as parts } from "../src/app/api/parts/route";
import { GET as invoices } from "../src/app/api/invoices/route";
import { GET as dashboard } from "../src/app/api/dashboard/route";
import { GET as audit } from "../src/app/api/audit/route";
import { GET as history } from "../src/app/api/history/route";
import { GET as trail } from "../src/app/api/audit-trail/route";

let rows: IndicatorRow[], role: string, catalogDenied: boolean;
const request = (get: typeof appointments, params: Record<string,string> = {}) => get(new Request(`https://app.invalid/api/read?${new URLSearchParams(params)}`));
function edit(domain: string, key: string, change: (data: Record<string,unknown>) => Record<string,unknown>) {
  rows = rows.map(row => row.indicatorName === domain && row.valueCode === key ? {...row,description:JSON.stringify(change(JSON.parse(row.description)))} : row);
}
function businessCalls() { return db.execute.mock.calls.filter(([options]) => !options.sql.includes("FROM IndicatorValue") && !options.sql.includes("UTC_DATE()")); }
beforeEach(() => {
  rows=fixtureGuiRows();role="Manager";catalogDenied=false;
  access.mockImplementation((_request,resource) => Promise.resolve({userId:1,resource}));
  db.getConnection.mockResolvedValue(db);
  db.query.mockImplementation(options => Promise.resolve([options.sql.includes("FROM UserAccount") ? [{userId:1,roleType:role,technicianId:role === "Technician" ? 8 : null}] : [], []]));
  db.execute.mockImplementation(options => {
    const sql=options.sql as string;
    if (sql.includes("FROM IndicatorValue ORDER BY")) {
      if (catalogDenied) return Promise.reject({code:"ER_COLUMNACCESS_DENIED_ERROR"});
      return Promise.resolve([rows,[]]);
    }
    if (sql.includes("FROM IndicatorValue")) return Promise.resolve([[{ValueCode:"reviewed"}],[]]);
    if (sql.includes("UTC_DATE()")) return Promise.resolve([[{date:"2026-12-14"}],[]]);
    if (sql.includes("AS appointmentsScheduled")) return Promise.resolve([[{appointmentsScheduled:0,repairsDated:0,repairsCompleted:0,lowInventoryParts:0,revenue:"0.00"}],[]]);
    if (sql.startsWith("CALL")) return Promise.resolve([[[],{}],[]]);
    return Promise.resolve([sql.includes("COUNT(*) AS total") ? [{total:0}] : [], []]);
  });
});
afterEach(() => vi.resetAllMocks());

describe("direct API filters use the authorized current catalog before data queries", () => {
  it.each([
    ["appointments",appointments,"gui_filter_appointments","date",{}],
    ["repairs",repairs,"gui_filter_repairs","date",{}],
    ["invoices",invoices,"gui_filter_invoices","date",{}],
    ["dashboard",dashboard,"gui_filter_appointments","date",{}],
    ["audit",audit,"gui_filter_audit","from",{}],
    ["history",history,"gui_filter_history","to",{entityType:"Repair"}],
    ["trail",trail,"gui_filter_audit-trail","from",{entityType:"Repair"}],
  ] as const)("enforces changed %s date bounds, including both valid boundaries", async (_name,get,domain,key,base) => {
    edit(domain,key,data => ({...data,min:"2026-12-10",max:"2026-12-20"}));
    for (const date of ["2026-12-09","2026-12-21"]) {
      db.execute.mockClear();
      expect((await request(get,{...base,[key]:date})).status).toBe(400);
      expect(businessCalls()).toHaveLength(0);
    }
    for (const date of ["2026-12-10","2026-12-20"]) expect((await request(get,{...base,[key]:date})).status).toBe(200);
    edit(domain,key,data => ({...data,min:"2026-12-09"}));
    expect((await request(get,{...base,[key]:"2026-12-09"})).status).toBe(200);
  });
  it.each([appointments,repairs,invoices,dashboard])("preserves the real configured date limits without inventing a 2026 minimum", async get => {
    for (const date of ["1000-01-01","2000-01-01","9999-12-30"]) expect((await request(get,{date})).status).toBe(200);
    for (const date of ["0999-12-31","9999-12-31","2026-02-30"]) expect((await request(get,{date})).status).toBe(400);
  });
  it.each([appointments,repairs,parts,invoices,audit])("retains optional empty filter sets", async get => {
    expect((await request(get)).status).toBe(200);
    expect(db.getConnection).toHaveBeenCalledOnce();
    expect(db.commit).toHaveBeenCalledOnce();
  });
  it("requires history entity selection and respects a newly required choice", async () => {
    expect((await request(history)).status).toBe(400);
    edit("gui_filter_invoices","status",data => {const next={...data};delete next.emptyLabel;return next;});
    expect((await request(invoices)).status).toBe(400);
    expect((await request(invoices,{status:"Draft"})).status).toBe(200);
  });
  it("uses live allowed choices and validates them again after catalog changes", async () => {
    expect((await request(invoices,{status:"Catalog state"})).status).toBe(400);
    rows.push({indicatorName:"invoice_status",valueCode:"Catalog state",description:"Readable label",displayOrder:10});
    expect((await request(invoices,{status:"Catalog state"})).status).toBe(200);
    rows=rows.filter(row => !(row.indicatorName === "invoice_status" && row.valueCode === "Catalog state"));
    db.execute.mockClear();
    expect((await request(invoices,{status:"Catalog state"})).status).toBe(400);
    expect(businessCalls()).toHaveLength(0);
  });
  it.each([
    [appointments, "status", "Scheduled", {}],
    [repairs, "status", "Open", {}],
    [repairs, "dateField", "completion", {date:"2026-12-14"}],
    [parts, "lowInventory", "true", {}],
    [invoices, "status", "Draft", {}],
    [audit, "entityType", "Repair", {}],
    [audit, "action", "Rejected", {}],
    [history, "entityType", "Repair", {}],
    [trail, "entityType", "Repair", {}],
  ] as const)("validates each configured choice before querying", async (get, key, valid, base) => {
    expect((await request(get, {...base,[key]:"Not in catalog"})).status).toBe(400);
    expect(businessCalls()).toHaveLength(0);
    expect((await request(get, {...base,[key]:valid})).status).toBe(200);
  });
  it("rejects a filter removed from the current screen descriptor", async () => {
    rows=rows.filter(row => !(row.indicatorName === "gui_filter_appointments" && row.valueCode === "status"));
    expect((await request(appointments, {status:"Scheduled"})).status).toBe(400);
    expect(businessCalls()).toHaveLength(0);
    expect((await request(appointments)).status).toBe(200);
  });
  it("applies configured defaults through the approved query mapping", async () => {
    edit("gui_filter_repairs","dateField",data => ({...data,defaultValue:"completion"}));
    expect((await request(repairs,{date:"2026-12-14"})).status).toBe(200);
    expect(businessCalls()[0][0].sql).toContain("CompletionDateTime >= ?");
    db.execute.mockClear();
    expect((await request(repairs)).status).toBe(200);
    expect(businessCalls()[0][0].sql).not.toContain("CompletionDateTime >= ?");
    edit("gui_filter_parts","lowInventory",data => ({...data,defaultValue:"true"}));
    db.execute.mockClear();
    expect((await request(parts)).status).toBe(200);
    expect(businessCalls()[0][0].sql).toContain("QuantityOnHand < MinimumInventoryLevel");
  });
  it("rejects explicitly supplied dependent filters without their configured parent", async () => {
    edit("gui_filter_repairs","status",data => ({...data,dependsOn:"date"}));
    expect((await request(repairs,{status:"Open"})).status).toBe(400);
    expect(businessCalls()).toHaveLength(0);
    expect((await request(repairs,{status:"Open",date:"2026-12-14"})).status).toBe(200);
  });
  it("enforces current notAfter rules, not only the fixed from/to relationship", async () => {
    edit("gui_filter_audit","to",data => ({...data,notAfter:"from"}));
    expect((await request(audit,{from:"2026-12-10",to:"2026-12-11"})).status).toBe(400);
    expect(businessCalls()).toHaveLength(0);
    expect((await request(audit,{from:"2026-12-10",to:"2026-12-10"})).status).toBe(200);
    expect((await request(audit,{to:"2026-12-10"})).status).toBe(200);
  });
  it("enforces numeric metadata bounds for audit event IDs", async () => {
    edit("gui_filter_audit","auditId",data => ({...data,min:5,max:9}));
    for (const auditId of ["4","10"]) expect((await request(audit,{auditId})).status).toBe(400);
    expect(businessCalls()).toHaveLength(0);
    for (const auditId of ["5","9"]) expect((await request(audit,{auditId})).status).toBe(200);
  });
  it.each([[audit,"gui_filter_audit",{}],[history,"gui_filter_history",{entityType:"Repair"}],[trail,"gui_filter_audit-trail",{entityType:"Repair"}]] as const)("enforces actor bounds and unknown-attribution metadata", async (get,domain,base) => {
    edit(domain,"actorUserId",data => ({...data,min:2,max:4}));
    for (const actorUserId of ["1","5"]) expect((await request(get,{...base,actorUserId})).status).toBe(400);
    expect(businessCalls()).toHaveLength(0);
    for (const actorUserId of ["2","4"]) expect((await request(get,{...base,actorUserId})).status).toBe(200);
    if (get !== trail) {
      expect((await request(get,{...base,actorUserId:"unknown"})).status).toBe(200);
      edit(domain,"actorUserId",data => ({...data,allowUnknown:false}));
      expect((await request(get,{...base,actorUserId:"unknown"})).status).toBe(400);
    }
  });
  it("enforces scalar record-key bounds and retains optional record selection", async () => {
    edit("gui_keys","audit",data => ({...data,min:10,max:20}));
    for (const entityId of ["9","21"]) expect((await request(audit,{entityType:"Repair",entityId})).status).toBe(400);
    expect(businessCalls()).toHaveLength(0);
    for (const entityId of ["10","20"]) expect((await request(audit,{entityType:"Repair",entityId})).status).toBe(200);
    expect((await request(audit,{entityType:"Repair"})).status).toBe(200);
  });
  it.each([history,trail])("enforces signed composite key bounds without dropping cursor/page settings", async get => {
    edit("gui_keys_EstimateLineItem","LineNumber",data => ({...data,min:-2,max:2}));
    const base={entityType:"EstimateLineItem",...(get === trail ? {beforeEventId:"9007199254740994",pageSize:"1"} : {page:"2",pageSize:"1"})};
    for (const LineNumber of [-3,3]) expect((await request(get,{...base,recordId:JSON.stringify({EstimateID:1,LineNumber})})).status).toBe(400);
    expect(businessCalls()).toHaveLength(0);
    for (const LineNumber of [-2,0,2]) expect((await request(get,{...base,recordId:JSON.stringify({EstimateID:1,LineNumber})})).status).toBe(200);
    if (get === trail) expect(businessCalls().at(-1)![1].slice(-2)).toEqual(["9007199254740994",1]);
  });
  it("does not allow metadata to widen database limits or invent a query mapping", async () => {
    edit("gui_filter_audit","actorUserId",data => ({...data,min:-5}));
    expect((await request(audit,{actorUserId:"0"})).status).toBe(400);
    rows.push({indicatorName:"gui_repair_date_field",valueCode:"PrivateColumn",description:'{"label":"Not a query mapping"}',displayOrder:10});
    expect((await request(repairs,{date:"2026-12-14",dateField:"PrivateColumn"})).status).toBe(400);
    expect(businessCalls()).toHaveLength(0);
  });
  it.each([[appointments,{status:"x".repeat(31)}],[audit,{action:"x".repeat(51)}],[audit,{entityType:"x".repeat(101)}]] as const)("preserves existing string-length limits", async (get,params) => {
    expect((await request(get,params)).status).toBe(400);
    expect(db.getConnection).not.toHaveBeenCalled();
  });
  it("does not accept filter constraints that the interpreter does not support", async () => {
    edit("gui_filter_audit","auditId",data => ({...data,maxLength:2}));
    const response=await request(audit,{auditId:"5"});
    expect(response.status).toBe(503);
    expect(businessCalls()).toHaveLength(0);
  });
  it("checks role scope before reading metadata and fails closed when catalog access is missing", async () => {
    role="Technician";catalogDenied=true;
    expect((await request(audit)).status).toBe(403);
    expect(db.execute).not.toHaveBeenCalled();
    role="Manager";
    const response=await request(audit);
    expect(response.status).toBe(503);
    expect((await response.json()).error.code).toBe("GUI_METADATA_UNAVAILABLE");
    expect(businessCalls()).toHaveLength(0);
  });
});
