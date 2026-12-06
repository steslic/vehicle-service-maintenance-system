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
  it("has exactly 31 service EXECUTEs and 51 username-resolved delegation pairs",async()=>{
    expect(await scalar("SELECT COUNT(*) FROM IndicatorValue WHERE IndicatorName LIKE 'gui!_%' ESCAPE '!' ")).toBe(290);
    expect(await scalar("SELECT COUNT(*) FROM PrincipalDelegation WHERE SessionAccount='shop_service@localhost'")).toBe(51);
    expect(await scalar("SELECT COUNT(*) FROM mysql.user WHERE User IN ('sa_amy','mgr_mike','tech_ben')")).toBe(0);
    const [rows]=await getDatabasePool().query<RowDataPacket[]>("SHOW GRANTS FOR CURRENT_USER USING 'shop_service_calls'@'%'");
    const grants=rows.flatMap(row=>Object.values(row)) as string[];
    const executes=grants.filter(grant=>grant.startsWith("GRANT EXECUTE ON PROCEDURE "));
    expect(executes).toHaveLength(31);expect(executes.some(grant=>grant.includes("sp_listaudittrailforactor"))).toBe(true);
    expect(executes.some(grant=>/`sp_listaudittrail`|sp_resolveactor|sp_validat/i.test(grant))).toBe(false);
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

// New workflows run entirely through the same authenticated API the browser uses.
// No additional native service grants or delegation fixtures are installed.
import {GET as maintenanceGet,POST as maintenancePost} from "../src/app/api/maintenance/[resource]/route";
import {GET as maintenanceOptions} from "../src/app/api/maintenance/options/route";
import type {MaintenanceScreen} from "../src/lib/maintenance-contract";
async function editor(resource:string,key:string|null=null,subject="advisor"):Promise<MaintenanceScreen>{
  const response=await maintenanceGet(await apiRequest(`maintenance/${resource}?key=${encodeURIComponent(key ?? "new")}`,subject),{params:Promise.resolve({resource})});
  expect(response.status).toBe(200);return response.json();
}
async function save(resource:string,key:string|null,parameters:Record<string,unknown>,subject="advisor",label?:string){
  const screen=await editor(resource,key,subject);
  const action=label ? screen.actions.find(action=>action.label===label)! : screen.actions[0];expect(action).toBeTruthy();
  const response=await maintenancePost(await apiRequest(`maintenance/${resource}`,subject,{key,actionId:action.id,parameters}),{params:Promise.resolve({resource})});
  expect(response.status).toBe(200);return response.json();
}
describe("operational INSERT and UPDATE using fresh setup permissions",()=>{
 it("creates and edits customers, vehicles, technicians, parts and inventory without direct DML",async()=>{
  const customer=await save("customers",null,{name:"GUI Customer",phone:"123",email:"gui@example.invalid"});
  await save("customers",customer.key,{name:"GUI Customer updated",phone:"",email:""});
  expect((await editor("customers",customer.key)).record).toMatchObject({name:"GUI Customer updated",phone:null,email:null});
  const vehicle=await save("vehicles",null,{customerId:customer.recordId,vin:"GUIVIN12345678901",make:"Honda",model:"Civic",year:2024});
  await save("vehicles",vehicle.key,{customerId:customer.recordId,vin:"GUIVIN12345678901",make:"Honda",model:"Accord",year:2025});
  expect((await editor("vehicles",vehicle.key)).record?.model).toBe("Accord");
  const technician=await save("technicians",null,{name:"GUI Technician",phone:"",email:"",activeStatus:"1"},"manager");
  await save("technicians",technician.key,{name:"GUI Technician updated",phone:"",email:"",activeStatus:"0"},"manager");
  const catalog={partNumber:"GUI-PART",partName:"GUI test part",unitCost:"1.25",unitSellingPrice:"2.50",minimumInventoryLevel:0,activeStatus:"1"};
  const part=await save("parts",null,{...catalog,quantityOnHand:10},"manager");
  await save("parts",part.key,{...catalog,partName:"Updated part"},"manager","Edit part");
  await save("parts",part.key,{quantityOnHand:12,reason:"Counted delivery"},"manager","Adjust inventory");
  expect((await editor("parts",part.key)).record?.quantityOnHand).toBe(12);
  await expect(getDatabasePool().query("UPDATE Customer SET Name='forbidden' WHERE CustomerID=?",[customer.recordId])).rejects.toMatchObject({code:"ER_TABLEACCESS_DENIED_ERROR"});
  expect(await scalar("SELECT COUNT(*) FROM CustomerHistory WHERE CustomerID=? AND HistoryOrigin IN ('Insert','Update')",[customer.recordId])).toBe(2);
 });
 it("enforces authentication, exact delegations, constraints, bounded lookups and stale actions",async()=>{
  const context={params:Promise.resolve({resource:"customers"})};
  expect((await maintenanceGet(new Request("https://app.example.invalid/api/maintenance/customers?key=new"),context)).status).toBe(401);
  expect((await maintenanceGet(await apiRequest("maintenance/customers?key=new","technician"),context)).status).toBe(403);
  expect((await maintenanceGet(await apiRequest("maintenance/technicians?key=new","advisor"),{params:Promise.resolve({resource:"technicians"})})).status).toBe(403);
  const create=await editor("customers");
  expect((await maintenancePost(await apiRequest("maintenance/customers","advisor",{key:null,actionId:create.actions[0].id,parameters:{name:"",actorUserId:1}}),context)).status).toBe(400);
  const screen=await editor("vehicles");
  expect((await maintenancePost(await apiRequest("maintenance/vehicles","advisor",{key:null,actionId:screen.actions[0].id,parameters:{customerId:2147483647,vin:"BADFK123456789012",make:"Honda",model:"Civic",year:2024}}),{params:Promise.resolve({resource:"vehicles"})})).status).toBe(400);
  const duplicate={customerId:1,vin:"GUIVIN12345678901",make:"Honda",model:"Civic",year:2024};
  expect((await maintenancePost(await apiRequest("maintenance/vehicles","advisor",{key:null,actionId:screen.actions[0].id,parameters:duplicate}),{params:Promise.resolve({resource:"vehicles"})})).status).toBe(409);
  const customer=await save("customers",null,{name:"Stale customer"});const stale=await editor("customers",customer.key);
  await save("customers",customer.key,{name:"Changed"});
  expect((await maintenancePost(await apiRequest("maintenance/customers","advisor",{key:customer.key,actionId:stale.actions[0].id,parameters:{name:"Lost update"}}),context)).status).toBe(409);
  const advisorId=await scalar("SELECT UserID FROM UserAccount WHERE Username='sa_amy'");
  await administrator.execute("DELETE FROM PrincipalDelegation WHERE SessionAccount='shop_service@localhost' AND UserID=? AND ProcedureName='sp_CreateCustomer'",[advisorId]);
  try{expect((await editor("customers")).actions).toHaveLength(0);}
  finally{await administrator.execute("INSERT INTO PrincipalDelegation(SessionAccount,UserID,ProcedureName) VALUES('shop_service@localhost',?,'sp_CreateCustomer')",[advisorId]);}
  const options=await maintenanceOptions(await apiRequest("maintenance/options?resource=customers&pageSize=1"));expect(options.status).toBe(200);expect((await options.json()).records).toHaveLength(1);
  const page=await maintenanceGet(await apiRequest("maintenance/customers?q=GUI&pageSize=1&sort=name&direction=desc"),context);expect(page.status).toBe(200);expect((await page.json()).records).toHaveLength(1);
 });
 it("books, reschedules, prevents overlaps, creates/edits repairs, consumes stock and finalizes invoices",async()=>{
  const creation=await(await create(await apiRequest("appointments/create"))).json() as AppointmentCreation;
  const when=await scalar("SELECT DATE_FORMAT(TIMESTAMP(UTC_DATE()+INTERVAL 3600 DAY,'09:00:00'),'%Y-%m-%dT%H:%i')");
  const parameters={customerId:1,vehicleId:5,technicianId:1,appointmentDateTime:when,serviceRequestDescription:"GUI repair flow",estimatedDuration:60};
  const response=await workflow(await apiRequest("workflow/actions","advisor",{intent:"create",resource:"appointments",actionId:creation.action!.id,parameters}));expect(response.status).toBe(200);const appointmentId=(await response.json()).recordId;
  const appointmentKey=String(appointmentId);
  await save("appointments",appointmentKey,{technicianId:1,appointmentDateTime:when,serviceRequestDescription:"Updated service request",estimatedDuration:90});
  const overlap=await workflow(await apiRequest("workflow/actions","advisor",{intent:"create",resource:"appointments",actionId:creation.action!.id,parameters}));expect(overlap.status).toBe(409);
  let appointment=await record("appointments",appointmentId);expect((await execute(appointment,appointment.workflow.actions.find(action=>action.target==="Checked In")!,{},"advisor")).status).toBe(200);
  appointment=await record("appointments",appointmentId);expect((await execute(appointment,appointment.workflow.actions.find(action=>action.target==="In Progress")!,{},"advisor")).status).toBe(200);
  const repairDateTime=await scalar("SELECT DATE_FORMAT(UTC_TIMESTAMP(),'%Y-%m-%d %H:%i:%s')");
  const repair=await save("repairs",null,{appointmentId,repairDateTime,repairType:"Diagnostic",repairDescription:"GUI repair",laborHours:"1.25"});
  await save("repairs",repair.key,{repairDateTime,repairType:"Diagnostic",repairDescription:"Updated GUI repair",laborHours:"1.50"},"manager");
  let current=await record("repairs",repair.recordId);expect((await execute(current,current.workflow.actions.find(action=>action.target==="In Progress")!)).status).toBe(200);
  current=await record("repairs",repair.recordId);const complete=current.workflow.actions.find(action=>action.fields.some(field=>field.kind==="parts"))!;
  const before=Number(await scalar("SELECT QuantityOnHand FROM Part WHERE PartID=1"));
  expect((await execute(current,complete,{parts:[{partId:1,qty:before+1}]})).status).toBe(409);expect(Number(await scalar("SELECT QuantityOnHand FROM Part WHERE PartID=1"))).toBe(before);
  expect((await execute(current,complete,{parts:[{partId:1,qty:1}]})).status).toBe(200);expect(Number(await scalar("SELECT QuantityOnHand FROM Part WHERE PartID=1"))).toBe(before-1);
  expect(await scalar("SELECT QuantityUsed FROM PartsUsage WHERE RepairID=?",[repair.recordId])).toBe(1);
  appointment=await record("appointments",appointmentId);expect((await execute(appointment,appointment.workflow.actions.find(action=>action.target==="Completed")!,{},"advisor")).status).toBe(200);
  const invoice=await save("invoices",null,{appointmentId,invoiceDate:"2026-12-06",totalAmount:"0.00"});
  const line=await save("invoice-lines",null,{invoiceId:invoice.recordId,description:"Labor",quantity:1,unitPrice:"15.25"});
  await save("invoice-lines",line.key,{description:"Labor updated",quantity:2,unitPrice:"15.25"});
  let detail=await record("invoices",invoice.recordId);expect((await execute(detail,detail.workflow.actions[0],{},"advisor")).status).toBe(409);
  await save("invoices",invoice.key,{invoiceDate:"2026-12-06",totalAmount:"30.50"});
  detail=await record("invoices",invoice.recordId);expect((await execute(detail,detail.workflow.actions[0],{},"advisor")).status).toBe(200);
  expect((await editor("invoices",invoice.key)).actions).toHaveLength(0);expect((await editor("invoice-lines",line.key)).actions).toHaveLength(0);
 });
 it("creates and edits estimates/composite lines, submits, approves, finalizes and seals financial content",async()=>{
  const creation=await(await create(await apiRequest("appointments/create"))).json() as AppointmentCreation;
  const when=await scalar("SELECT DATE_FORMAT(TIMESTAMP(UTC_DATE()+INTERVAL 3700 DAY,'09:00:00'),'%Y-%m-%dT%H:%i')");
  const booking=await workflow(await apiRequest("workflow/actions","advisor",{intent:"create",resource:"appointments",actionId:creation.action!.id,parameters:{customerId:1,vehicleId:5,technicianId:1,appointmentDateTime:when,serviceRequestDescription:"GUI estimate flow",estimatedDuration:60}}));expect(booking.status).toBe(200);
  const appointmentId=(await booking.json()).recordId;
  const estimate=await save("estimates",null,{appointmentId,estimateDate:"2026-12-06",totalAmount:"0.00"});
  const line=await save("estimate-lines",null,{estimateId:estimate.recordId,lineNumber:0,description:"Inspection",quantity:1,unitPrice:"10.25"});expect(line.key).toBe(`${estimate.recordId}:0`);
  await save("estimate-lines",line.key,{description:"Inspection updated",quantity:2,unitPrice:"10.25"});
  await save("estimates",estimate.key,{estimateDate:"2026-12-07",totalAmount:"20.50"});
  await save("estimates",estimate.key,{},"advisor","Submit estimate");
  expect((await editor("estimates",estimate.key)).actions.some(action=>action.label==="Decide estimate")).toBe(false);
  const pending=await editor("estimates",estimate.key,"manager");const approve=pending.actions.find(action=>action.target==="Approved")!;expect(approve).toBeTruthy();
  const approved=await maintenancePost(await apiRequest("maintenance/estimates","manager",{key:estimate.key,actionId:approve.id,parameters:{}}),{params:Promise.resolve({resource:"estimates"})});expect(approved.status).toBe(200);
  expect((await editor("estimate-lines",line.key)).actions).toHaveLength(0);
  await save("estimates",estimate.key,{},"advisor","Finalize estimate");expect((await editor("estimates",estimate.key)).actions).toHaveLength(0);
 });
});
