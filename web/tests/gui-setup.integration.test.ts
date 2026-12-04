import {afterAll,beforeAll,describe,expect,it} from "vitest";
import type {RowDataPacket} from "mysql2/promise";
import {administrator,apiRequest,connectNativeFixtureActors,native,scalar,startFixture,stopFixture} from "./support/api-fixture";
import {getDatabasePool} from "../src/lib/server/db";
import {GET as dashboard} from "../src/app/api/dashboard/route";
import {GET as appointments} from "../src/app/api/appointments/route";
import {GET as repairs} from "../src/app/api/repairs/route";
import {GET as parts} from "../src/app/api/parts/route";
import {GET as invoices} from "../src/app/api/invoices/route";
import {GET as screens} from "../src/app/api/metadata/screens/route";
import {GET as filters} from "../src/app/api/metadata/filters/route";
import {GET as detail} from "../src/app/api/records/[resource]/[recordId]/route";
import {GET as create} from "../src/app/api/appointments/create/route";
import {GET as options} from "../src/app/api/appointments/options/route";
import {GET as audit} from "../src/app/api/audit/route";
import {GET as history} from "../src/app/api/history/route";
import {GET as trail} from "../src/app/api/audit-trail/route";
import {POST as workflow} from "../src/app/api/workflow/actions/route";
import type {RecordAction,RecordDetail} from "../src/lib/record-contract";
import type {AppointmentCreation} from "../src/lib/appointment-creation";

beforeAll(async()=>{
  if(process.env.VSM_FIXTURE_GUI_SETUP!=="1")throw new Error("Use npm run test:gui-setup; this suite requires the exact production setup policy");
  await startFixture();
},30000);
afterAll(stopFixture);
async function record(resource:string,id:number,subject="manager"):Promise<RecordDetail>{
  const response=await detail(await apiRequest(`records/${resource}/${id}`,subject),{params:Promise.resolve({resource,recordId:String(id)})});
  expect(response.status).toBe(200);return response.json();
}
async function execute(record:RecordDetail,action:RecordAction,parameters:Record<string,unknown>={},subject="manager"){
  return workflow(await apiRequest("workflow/actions",subject,{resource:record.resource,recordId:record.recordId,expectedStatus:record.record.status,actionId:action.id,parameters}));
}

describe("GUI readiness immediately after the one-command fresh setup",()=>{
  it("has exactly seven service EXECUTEs and ten username-resolved delegation pairs",async()=>{
    expect(await scalar("SELECT COUNT(*) FROM IndicatorValue WHERE IndicatorName LIKE 'gui!_%' ESCAPE '!' ")).toBe(120);
    expect(await scalar("SELECT COUNT(*) FROM PrincipalDelegation WHERE SessionAccount='shop_service@localhost'")).toBe(10);
    expect(await scalar("SELECT COUNT(*) FROM mysql.user WHERE User IN ('sa_amy','mgr_mike','tech_ben')")).toBe(0);
    const [rows]=await getDatabasePool().query<RowDataPacket[]>("SHOW GRANTS FOR CURRENT_USER USING 'shop_service_calls'@'%'");
    const grants=rows.flatMap(row=>Object.values(row)) as string[];
    const executes=grants.filter(grant=>grant.startsWith("GRANT EXECUTE ON PROCEDURE "));
    expect(executes).toHaveLength(7);expect(executes.some(grant=>grant.includes("sp_listaudittrailforactor"))).toBe(true);
    expect(executes.some(grant=>/`sp_listaudittrail`|sp_resolveactor|sp_validat|sp_deciderepairestimate/i.test(grant))).toBe(false);
    expect(await scalar("SELECT COUNT(*) FROM PrincipalDelegation d JOIN UserAccount u ON u.UserID=d.UserID WHERE u.Username='tech_ben'")).toBe(0);
    await expect(getDatabasePool().query("CALL sp_ListAuditTrail('Repair',NULL,NULL,NULL,NULL,NULL,1)")).rejects.toMatchObject({code:"ER_PROCACCESS_DENIED_ERROR"});
  });
  it.each(["appointments","repairs","parts","invoices","audit","history","audit-trail"])("loads the %s screen and filter metadata without extra activation",async resource=>{
    const screen=await screens(await apiRequest(`metadata/screens?resource=${resource}`,"manager"));expect(screen.status).toBe(200);
    expect((await screen.json()).gridFields.length).toBeGreaterThan(0);
    const response=await filters(await apiRequest(`metadata/filters?view=${resource}`,"manager"));expect(response.status).toBe(200);expect((await response.json()).fields.length).toBeGreaterThan(0);
  });
  it("loads dashboard and bounded deterministic operational pages and record details",async()=>{
    expect((await dashboard(await apiRequest("dashboard","manager"))).status).toBe(200);
    for(const [resource,get] of [["appointments",appointments],["repairs",repairs],["parts",parts],["invoices",invoices]] as const){
      const first=await get(await apiRequest(`${resource}?pageSize=1&page=1`,"manager"));expect(first.status).toBe(200);
      const page=await first.json();expect(page.records).toHaveLength(1);expect(page.total).toBeGreaterThan(1);expect(page.pageSize).toBe(1);
      const second=await(await get(await apiRequest(`${resource}?pageSize=1&page=2`,"manager"))).json();expect(second.total).toBe(page.total);expect(second.records).not.toEqual(page.records);
      const current=await record(resource,1);expect(current.fields.length).toBeGreaterThan(0);expect(current.workflow.availability).not.toBe("unavailable");
    }
  });
  it("denies unauthenticated, forged-role and manager-only reads without broadening Technician scopes",async()=>{
    expect((await screens(new Request("https://app.example.invalid/api/metadata/screens?resource=parts"))).status).toBe(401);
    expect((await screens(await apiRequest("metadata/screens?resource=parts","technician",undefined,{role:"Manager",userId:1}))).status).toBe(403);
    expect((await dashboard(await apiRequest("dashboard","technician"))).status).toBe(403);
    for(const subject of ["advisor","technician"]){
      expect((await audit(await apiRequest("audit",subject))).status).toBe(403);
      expect((await history(await apiRequest("history?entityType=Repair",subject))).status).toBe(403);
      expect((await trail(await apiRequest("audit-trail?entityType=Repair",subject))).status).toBe(403);
    }
    const own=await(await appointments(await apiRequest("appointments?pageSize=100","technician"))).json();
    const technicianId=await scalar("SELECT TechnicianID FROM UserAccount WHERE Username='tech_ben'");
    expect(own.records.every((row:{technicianId:number})=>row.technicianId===technicianId)).toBe(true);
    expect(own.total).toBe(await scalar("SELECT COUNT(*) FROM ServiceAppointment WHERE TechnicianID=?",[Number(technicianId)]));
  });
  it("executes booking, status, both completion paths, invoice finalization and protected audit through authorized GUI actions",async()=>{
    const response=await create(await apiRequest("appointments/create"));expect(response.status).toBe(200);
    const creation=await response.json() as AppointmentCreation;expect(creation.availability).toBe("ready");
    for(const query of ["resource=customers&pageSize=1","resource=vehicles&parentId=1&pageSize=1","resource=technicians&pageSize=1"]){
      const choices=await options(await apiRequest(`appointments/options?${query}`));expect(choices.status).toBe(200);expect((await choices.json()).records).toHaveLength(1);
    }
    const when=await scalar("SELECT DATE_FORMAT(TIMESTAMP(UTC_DATE()+INTERVAL 3500 DAY,'09:00:00'),'%Y-%m-%dT%H:%i')");
    const parameters={customerId:1,vehicleId:5,technicianId:Number(await scalar("SELECT TechnicianID FROM UserAccount WHERE Username='tech_ben'")),appointmentDateTime:when,serviceRequestDescription:"Fresh GUI appointment",estimatedDuration:60};
    const created=await workflow(await apiRequest("workflow/actions","advisor",{intent:"create",resource:"appointments",actionId:creation.action!.id,parameters}));expect(created.status).toBe(200);
    const id=(await created.json()).recordId as number;
    let appointment=await record("appointments",id,"advisor");
    const checkIn=appointment.workflow.actions.find(action=>action.target==="Checked In")!;expect(checkIn).toBeTruthy();
    expect((await execute(appointment,checkIn,{},"technician")).status).toBe(403);
    expect((await execute(appointment,checkIn,{},"advisor")).status).toBe(200);
    appointment=await record("appointments",id,"advisor");
    expect((await execute(appointment,appointment.workflow.actions.find(action=>action.target==="In Progress")!,{},"advisor")).status).toBe(200);
    // GUI reads and real booking/status execution above used only setup's exact
    // service configuration. Native logins below arrange repairs/invoices, whose
    // creation is outside the GUI milestone; they add no service authority.
    try{
      for(const [user,role,password] of [["sa_amy","role_service_advisor",process.env.VSM_FIXTURE_ADVISOR_PASSWORD],["mgr_mike","role_manager",process.env.VSM_FIXTURE_MANAGER_PASSWORD],["tech_ben","role_technician",process.env.VSM_FIXTURE_TECHNICIAN_PASSWORD]]){
        await administrator.query(`CREATE USER '${user}'@'localhost' IDENTIFIED BY ?`,[password]);
        await administrator.query(`GRANT '${role}' TO '${user}'@'localhost'`);
        await administrator.query(`SET DEFAULT ROLE '${role}' TO '${user}'@'localhost'`);
      }
      await connectNativeFixtureActors();
    }catch{throw new Error("Private native fixture arrangement failed; details withheld");}
    for(const override of [false,true]){
      const repairId=await native("CALL sp_CreateRepair(?,UTC_TIMESTAMP(),'Diagnostic','Fresh setup test',0.5,NULL)",[id]);
      let repair=await record("repairs",repairId);
      expect((await execute(repair,repair.workflow.actions.find(action=>action.target==="In Progress")!)).status).toBe(200);
      repair=await record("repairs",repairId);
      const completion=repair.workflow.actions.find(action=>action.fields.some(field=>field.kind===(override?"text":"parts")))!;expect(completion).toBeTruthy();
      expect((await execute(repair,completion,override?{reason:"Inspected and approved by manager"}:{parts:[]})).status).toBe(200);
      expect((await record("repairs",repairId)).record.status).toBe("Completed");
    }
    appointment=await record("appointments",id,"advisor");
    expect((await execute(appointment,appointment.workflow.actions.find(action=>action.target==="Completed")!,{},"advisor")).status).toBe(200);
    const invoiceId=await native("CALL sp_CreateInvoice(?,UTC_DATE(),0,NULL)",[id]);
    const invoice=await record("invoices",invoiceId,"advisor");
    expect((await execute(invoice,invoice.workflow.actions.find(action=>action.target==="Finalized")!,{},"advisor")).status).toBe(200);
    expect((await record("invoices",invoiceId)).record.status).toBe("Finalized");
    expect((await audit(await apiRequest(`audit?entityType=ServiceAppointment&entityId=${id}`,"manager"))).status).toBe(200);
    expect((await history(await apiRequest(`history?entityType=ServiceAppointment&recordId=${id}`,"manager"))).status).toBe(200);
    const events=await trail(await apiRequest(`audit-trail?entityType=ServiceAppointment&recordId=${id}&pageSize=1`,"manager"));expect(events.status).toBe(200);
    const first=await events.json();expect(first.records).toHaveLength(1);expect(first.nextBeforeEventId).toBeTruthy();
    expect((await trail(await apiRequest(`audit-trail?entityType=ServiceAppointment&recordId=${id}&pageSize=1&beforeEventId=${first.nextBeforeEventId}`,"manager"))).status).toBe(200);
    const managerId=await scalar("SELECT UserID FROM UserAccount WHERE Username='mgr_mike'");
    await administrator.execute("DELETE FROM PrincipalDelegation WHERE SessionAccount='shop_service@localhost' AND UserID=? AND ProcedureName='sp_ListAuditTrailForActor'",[managerId]);
    try{expect((await trail(await apiRequest("audit-trail?entityType=Repair","manager"))).status).toBe(403);}
    finally{await administrator.execute("INSERT INTO PrincipalDelegation(SessionAccount,UserID,ProcedureName) VALUES('shop_service@localhost',?,'sp_ListAuditTrailForActor')",[managerId]);}
  });
});
