import {afterAll,beforeAll,describe,expect,it} from "vitest";
import type {RowDataPacket} from "mysql2/promise";
import {administrator,apiRequest,connectNativeFixtureActors,native,technician,scalar,startFixture,stopFixture} from "./support/api-fixture";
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
import {GET as permissions} from "../src/app/api/auth/permissions/route";
import {GET as metadata} from "../src/app/api/metadata/route";
import type {GuiPermissions} from "../src/lib/gui-permissions";
import type {Appointment,Page} from "../src/lib/operational-contract";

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
  it("has exactly 35 service EXECUTEs and 59 username-resolved delegation pairs",async()=>{
    expect(await scalar("SELECT COUNT(*) FROM IndicatorValue WHERE IndicatorName LIKE 'gui!_%' ESCAPE '!' ")).toBe(362);
    expect(await scalar("SELECT COUNT(*) FROM PrincipalDelegation WHERE SessionAccount='shop_service@localhost'")).toBe(59);
    expect(await scalar("SELECT COUNT(*) FROM mysql.user WHERE User IN ('sa_amy','mgr_mike','tech_ben')")).toBe(0);
    const [rows]=await getDatabasePool().query<RowDataPacket[]>("SHOW GRANTS FOR CURRENT_USER USING 'shop_service_calls'@'%'");
    const grants=rows.flatMap(row=>Object.values(row)) as string[];
    const executes=grants.filter(grant=>grant.startsWith("GRANT EXECUTE ON PROCEDURE "));
    expect(executes).toHaveLength(35);expect(executes.some(grant=>grant.includes("sp_listaudittrailforactor"))).toBe(true);
    expect(executes.some(grant=>/`sp_listaudittrail`|sp_resolveactor|sp_validat/i.test(grant))).toBe(false);
    expect(await scalar("SELECT COUNT(*) FROM PrincipalDelegation d JOIN UserAccount u ON u.UserID=d.UserID WHERE u.Username='tech_ben'")).toBe(2);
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
  it.each(["manager","advisor","technician"])("publishes only authorized primary ID columns and detail targets for %s",async subject=>{
    for(const [resource,get,key,label] of [
      ["appointments",appointments,"appointmentId","Appointment ID"],
      ["repairs",repairs,"repairId","Repair ID"],
      ["parts",parts,"partId","Part ID"],
      ["invoices",invoices,"invoiceId","Invoice ID"],
    ] as const){
      const response=await get(await apiRequest(`${resource}?pageSize=1&sort=${key}`,subject));
      const metadataResponse=await screens(await apiRequest(`metadata/screens?resource=${resource}`,subject));
      if(subject==="technician"&&resource==="invoices"){
        expect(response.status).toBe(403);expect(metadataResponse.status).toBe(403);
        const denied=await detail(await apiRequest("records/invoices/1",subject),{params:Promise.resolve({resource,recordId:"1"})});
        expect(denied.status).toBe(403);continue;
      }
      expect(response.status).toBe(200);expect(metadataResponse.status).toBe(200);
      const page=await response.json();const screen=await metadataResponse.json();
      expect(screen.recordKey).toBe(key);expect(screen.gridFields[0]).toEqual({key,label,kind:"integer"});
      const id=page.records[0][key];expect(id).toBeGreaterThan(0);
      expect((await record(resource,id,subject)).record[key]).toBe(id);
      for(const field of ["userId","sessionAccount","principalType","contextId","historyId"])expect(screen.gridFields.some((column:{key:string})=>column.key===field)).toBe(false);
    }
  });
  it("denies unauthenticated, forged-role and manager-only reads without broadening Technician scopes",async()=>{
    expect((await screens(new Request("https://app.example.invalid/api/metadata/screens?resource=parts"))).status).toBe(401);
    expect((await screens(await apiRequest("metadata/screens?resource=invoices","technician",undefined,{role:"Manager",userId:1}))).status).toBe(403);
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

describe("appointment region display through fresh GUI metadata and scoped reads",()=>{
 let ownIds:number[];
 let technicianId:number;
 beforeAll(async()=>{
  // This suite's runner creates its own MySQL server and applies production
  // fresh setup. These fixtures never touch an installed database or grants.
  technicianId=Number(await scalar("SELECT TechnicianID FROM UserAccount WHERE Username='tech_ben'"));
  const [rows]=await administrator.execute<RowDataPacket[]>("SELECT AppointmentID FROM ServiceAppointment WHERE TechnicianID=? ORDER BY AppointmentID LIMIT 3",[technicianId]);
  ownIds=rows.map(row=>Number(row.AppointmentID));expect(ownIds).toHaveLength(3);
  await administrator.execute("INSERT INTO Region(RegionID,RegionCode,RegionName) VALUES(10,'NORTHEAST','Northeast'),(20,'WEST','West')");
  for(const [index,regionId] of [10,20,0].entries()){
   await save("appointments",String(ownIds[index]),{regionId,reason:"Appointment region display regression"},"manager","Record service region");
  }
 });
 it.each(["manager","advisor","technician"])("shows reference names in the grid and detail for authorized %s",async subject=>{
  const response=await appointments(await apiRequest("appointments?pageSize=100&sort=regionName&direction=desc&technicianId=2147483647&role=Manager",subject));
  expect(response.status).toBe(200);const page=await response.json() as Page<Appointment>;
  const [expected]=await administrator.execute<RowDataPacket[]>(`SELECT a.AppointmentID AS appointmentId,r.RegionName AS regionName
   FROM ServiceAppointment a JOIN Region r ON r.RegionID=a.RegionID
   ${subject==="technician" ? "WHERE a.TechnicianID=?" : ""} ORDER BY r.RegionName DESC,a.AppointmentID DESC`,subject==="technician" ? [technicianId] : []);
  expect(page.total).toBe(expected.length);
  expect(page.records.map(row=>({appointmentId:row.appointmentId,regionName:row.regionName}))).toEqual(expected);
  expect(page.records.map(row=>row.regionName)).toEqual(expect.arrayContaining(["Unknown","Northeast","West"]));
  for(const row of page.records){expect(row).not.toHaveProperty("regionId");expect(row).not.toHaveProperty("ActualLaborCost");}
  const screen=await(await screens(await apiRequest("metadata/screens?resource=appointments",subject))).json();
  expect(screen.gridFields).toContainEqual({key:"regionName",label:"Region",kind:"text"});
  for(const [index,regionName] of ["Northeast","West","Unknown"].entries()){
   const current=await record("appointments",ownIds[index],subject);
   expect(current.record.regionName).toBe(regionName);
   expect(current.fields).toContainEqual({key:"regionName",label:"Region",kind:"text"});
  }
  const first=await(await appointments(await apiRequest("appointments?sort=regionName&direction=desc&pageSize=1&page=1",subject))).json() as Page<Appointment>;
  const second=await(await appointments(await apiRequest("appointments?sort=regionName&direction=desc&pageSize=1&page=2",subject))).json() as Page<Appointment>;
  expect([first.total,second.total]).toEqual([page.total,page.total]);
  expect([first.records[0].appointmentId,second.records[0].appointmentId]).toEqual(page.records.slice(0,2).map(row=>row.appointmentId));
 });
 it("keeps region assignment and correction Manager-only",async()=>{
  const key=String(ownIds[0]);const manager=await editor("appointments",key,"manager");
  const action=manager.actions.find(action=>action.fields.some(field=>field.key==="regionId"))!;expect(action).toBeTruthy();
  for(const subject of ["advisor","technician"]){
   expect((await editor("appointments",key,subject)).actions.some(action=>action.fields.some(field=>field.key==="regionId"))).toBe(false);
   const denied=await maintenancePost(await apiRequest("maintenance/appointments",subject,{key,actionId:action.id,parameters:{regionId:20,reason:"Unauthorized region correction"}}),{params:Promise.resolve({resource:"appointments"})});
   // Advisors can edit appointment content, so an unavailable opaque action
   // retains the existing conflict response; Technicians cannot edit it at all.
   expect(denied.status).toBe(subject==="advisor" ? 409 : 403);
  }
  expect(await scalar("SELECT RegionID FROM ServiceAppointment WHERE AppointmentID=?",[ownIds[0]])).toBe(10);
  await save("appointments",key,{regionId:20,reason:"Authorized region correction"},"manager","Record service region");
  expect((await record("appointments",ownIds[0],"technician")).record.regionName).toBe("West");
 });
 it("retains assigned-only detail access and native column restrictions",async()=>{
  const other=Number(await scalar("SELECT MIN(AppointmentID) FROM ServiceAppointment WHERE TechnicianID<>?",[technicianId]));
  const response=await detail(await apiRequest(`records/appointments/${other}`,"technician"),{params:Promise.resolve({resource:"appointments",recordId:String(other)})});
  expect(response.status).toBe(404);
  await expect(technician.query("SELECT RegionName FROM Region")).rejects.toMatchObject({code:expect.stringMatching(/^ER_(?:TABLE|COLUMN)ACCESS_DENIED_ERROR$/)});
 });
 it("fails closed when the service lacks RegionName SELECT instead of bypassing database restrictions",async()=>{
  const database=process.env.MYSQL_DATABASE!;
  await administrator.query(`REVOKE SELECT(RegionName) ON \`${database}\`.Region FROM 'shop_service_calls'@'%'`);
  try{
   expect((await appointments(await apiRequest("appointments","manager"))).status).toBe(403);
   const response=await detail(await apiRequest(`records/appointments/${ownIds[0]}`,"manager"),{params:Promise.resolve({resource:"appointments",recordId:String(ownIds[0])})});
   expect(response.status).toBe(403);
  }finally{await administrator.query(`GRANT SELECT(RegionName) ON \`${database}\`.Region TO 'shop_service_calls'@'%'`);}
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
  expect((await maintenanceGet(await apiRequest("maintenance/technicians?key=new","advisor"),{params:Promise.resolve({resource:"technicians"})})).status).toBe(200);
  expect((await editor("technicians")).actions).toHaveLength(0);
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
  const removable=await save("invoice-lines",null,{invoiceId:invoice.recordId,description:"Remove draft invoice line",quantity:1,unitPrice:"1.00"});
  const removed=await save("invoice-lines",removable.key,{},"manager","Remove invoice line");expect(removed.deleted).toBe(true);
  expect(await scalar("SELECT COUNT(*) FROM InvoiceLineItem WHERE InvoiceLineItemID=?",[removable.recordId])).toBe(0);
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
  const removed=await save("estimate-lines",null,{estimateId:estimate.recordId,lineNumber:-1,description:"Remove draft line",quantity:1,unitPrice:"1.00"});
  const deletion=await save("estimate-lines",removed.key,{},"advisor","Remove estimate line");expect(deletion.deleted).toBe(true);
  expect(await scalar("SELECT COUNT(*) FROM EstimateLineItem WHERE EstimateID=? AND LineNumber=-1",[estimate.recordId])).toBe(0);
  await save("estimate-lines",line.key,{description:"Inspection updated",quantity:2,unitPrice:"10.25"});
  await save("estimates",estimate.key,{estimateDate:"2026-12-07",totalAmount:"20.50"});
  await save("estimates",estimate.key,{},"advisor","Submit estimate");
  expect((await editor("estimates",estimate.key)).actions.some(action=>action.label==="Decide estimate")).toBe(false);
  const pending=await editor("estimates",estimate.key,"manager");const approve=pending.actions.find(action=>action.target==="Approved")!;expect(approve).toBeTruthy();
  const forbiddenApproval=await maintenancePost(await apiRequest("maintenance/estimates","advisor",{key:estimate.key,actionId:approve.id,parameters:{}}),{params:Promise.resolve({resource:"estimates"})});
  expect(forbiddenApproval.status).toBe(403);
  expect((await editor("estimates",estimate.key)).record?.status).toBe("Pending Approval");
  const approved=await maintenancePost(await apiRequest("maintenance/estimates","manager",{key:estimate.key,actionId:approve.id,parameters:{}}),{params:Promise.resolve({resource:"estimates"})});expect(approved.status).toBe(200);
  expect((await editor("estimate-lines",line.key)).actions).toHaveLength(0);
  const dateCorrection=await editor("estimates",estimate.key);
  const updateDate=dateCorrection.actions.find(action=>action.label==="Edit repair estimate") ?? dateCorrection.actions.find(action=>action.fields.some(field=>field.key==="estimateDate"));
  expect(updateDate).toBeTruthy();expect(updateDate!.fields.map(field=>field.key)).toEqual(["estimateDate"]);
  const corrected=await maintenancePost(await apiRequest("maintenance/estimates","advisor",{key:estimate.key,actionId:updateDate!.id,parameters:{estimateDate:"2026-12-08"}}),{params:Promise.resolve({resource:"estimates"})});expect(corrected.status).toBe(200);
  expect((await editor("estimates",estimate.key)).record).toMatchObject({estimateDate:"2026-12-08",totalAmount:"20.50"});
  await save("estimates",estimate.key,{},"advisor","Finalize estimate");expect((await editor("estimates",estimate.key)).actions).toHaveLength(0);
 });
});

const allResources=["regions","customers","vehicles","technicians","parts","appointments","repairs","estimates","invoices","estimate-lines","invoice-lines","parts-usage","service-history","workload","accounts"];
const technicianResources=["vehicles","parts","appointments","repairs","parts-usage","service-history"];
describe("current operational audit actor labels",()=>{
 it("retains an unattributed event without inventing a name or user",async()=>{
  // Fresh schema FKs prevent orphan UserIDs; the defensive missing-user
  // response is tested with the mocked row in metadata-audit.test.ts.
  await administrator.execute("INSERT INTO AuditLog(UserID,Timestamp,Action,AffectedEntity) VALUES (NULL,UTC_TIMESTAMP(),'Rejected','Repair')");
  const id=Number(await scalar("SELECT MAX(AuditLogID) FROM AuditLog"));
  const response=await audit(await apiRequest(`audit?auditId=${id}`,"manager"));
  expect(response.status).toBe(200);const page=await response.json();
  expect(page.total).toBe(1);expect(page.records).toHaveLength(1);
  expect(page.records[0].actor).toBeNull();
 });
 it("reads current names without modifying stored audit events, and reflects later directory renames",async()=>{
  const id=Number(await scalar("SELECT MIN(AuditLogID) FROM AuditLog WHERE UserID=2"));
  const [originalEvent]=await administrator.execute<RowDataPacket[]>("SELECT * FROM AuditLog WHERE AuditLogID=?",[id]);
  const originalName=await scalar("SELECT Name FROM UserAccount WHERE UserID=2");
  const read=async()=>{
   const response=await audit(await apiRequest(`audit?auditId=${id}`,"manager"));expect(response.status).toBe(200);
   return(await response.json()).records[0];
  };
  expect((await read()).actor).toEqual({userId:2,currentName:originalName});
  await administrator.execute("UPDATE UserAccount SET Name=? WHERE UserID=2",["Amy Renamed (test)"]);
  try{expect((await read()).actor).toEqual({userId:2,currentName:"Amy Renamed (test)"});}
  finally{await administrator.execute("UPDATE UserAccount SET Name=? WHERE UserID=2",[originalName]);}
  const [afterEvent]=await administrator.execute<RowDataPacket[]>("SELECT * FROM AuditLog WHERE AuditLogID=?",[id]);
  expect(afterEvent).toEqual(originalEvent);
  for(const subject of ["advisor","technician"])expect((await audit(await apiRequest(`audit?auditId=${id}`,subject))).status).toBe(403);
  const screen=await(await screens(await apiRequest("metadata/screens?resource=audit","manager"))).json();
  expect(screen.gridFields.find((field:{key:string})=>field.key==="actorUserId").label).toContain("current name");
  expect(screen.help).toContain("may have changed since the event");
 });
 it("fails closed when the shared service cannot read current actor names",async()=>{
  const database=process.env.MYSQL_DATABASE!;
  await administrator.query(`REVOKE SELECT(Name) ON \`${database}\`.UserAccount FROM 'shop_service_calls'@'%'`);
  try{expect((await audit(await apiRequest("audit","manager"))).status).toBe(403);}
  finally{await administrator.query(`GRANT SELECT(Name) ON \`${database}\`.UserAccount TO 'shop_service_calls'@'%'`);}
 });
});
describe("parts-usage part names in the existing grid",()=>{
 it.each(["manager","advisor","technician"])("returns real part IDs/names and preserves the read-only scope for %s",async subject=>{
  const screen=await editor("parts-usage",null,subject);
  expect(screen.fields.map(field=>field.key)).toEqual(["partsUsageId","repairId","partId","partName","quantityUsed","unitSellingPriceAtUse","unitCostAtUse","usedDateTime"]);
  expect(screen.readOnly).toBe(true);expect(screen.actions).toEqual([]);
  const response=await maintenanceGet(await apiRequest("maintenance/parts-usage?pageSize=1",subject),{params:Promise.resolve({resource:"parts-usage"})});
  expect(response.status).toBe(200);const page=await response.json();
  const [expected]=await administrator.query<RowDataPacket[]>("SELECT u.PartsUsageID AS partsUsageId,u.PartID AS partId,p.PartName AS partName FROM PartsUsage u JOIN Part p ON p.PartID=u.PartID ORDER BY u.PartsUsageID LIMIT 1");
  expect(page.records[0]).toMatchObject(expected[0]);
  expect(page.total).toBe(await scalar("SELECT COUNT(*) FROM PartsUsage"));
 });
 it.each(["partName","partId"])("sorts %s before pagination with stable usage-ID ties and name filtering",async sort=>{
  for(const direction of ["asc","desc"]){
   const column=sort==="partName" ? "p.PartName" : "u.PartID";
   const [expected]=await administrator.query<RowDataPacket[]>(`SELECT u.PartsUsageID AS id FROM PartsUsage u JOIN Part p ON p.PartID=u.PartID ORDER BY ${column} ${direction},u.PartsUsageID ASC LIMIT 4`);
   const ids:number[]=[];
   for(const page of [1,2]){
    const response=await maintenanceGet(await apiRequest(`maintenance/parts-usage?sort=${sort}&direction=${direction}&pageSize=2&page=${page}`,"manager"),{params:Promise.resolve({resource:"parts-usage"})});
    expect(response.status).toBe(200);ids.push(...(await response.json()).records.map((row:{partsUsageId:number})=>row.partsUsageId));
   }
   expect(ids).toEqual(expected.map(row=>row.id));expect(new Set(ids).size).toBe(ids.length);
  }
  const response=await maintenanceGet(await apiRequest(`maintenance/parts-usage?q=Oil%20Filter&sort=${sort}&pageSize=1`,"advisor"),{params:Promise.resolve({resource:"parts-usage"})});
  expect(response.status).toBe(200);const page=await response.json();
  expect(page.total).toBe(await scalar("SELECT COUNT(*) FROM PartsUsage u JOIN Part p ON p.PartID=u.PartID WHERE p.PartName LIKE '%Oil Filter%'"));
  expect(page.records[0].partName).toContain("Oil Filter");
 });
 it("denies missing identity and fails closed if the service loses part-name permission",async()=>{
  const context={params:Promise.resolve({resource:"parts-usage"})};
  expect((await maintenanceGet(new Request("https://app.example.invalid/api/maintenance/parts-usage"),context)).status).toBe(401);
  const database=process.env.MYSQL_DATABASE!;
  await administrator.query(`REVOKE SELECT(PartName) ON \`${database}\`.Part FROM 'shop_service_calls'@'%'`);
  try{expect((await maintenanceGet(await apiRequest("maintenance/parts-usage","manager"),context)).status).toBe(403);}
  finally{await administrator.query(`GRANT SELECT(PartName) ON \`${database}\`.Part TO 'shop_service_calls'@'%'`);}
 });
});
describe("current TDD role permissions on the freshly provisioned service",()=>{
 it.each(["manager","advisor","technician"])("enforces every resource and its metadata for %s",async subject=>{
  const expected=subject==="manager" ? allResources : subject==="advisor" ? allResources.filter(resource=>resource!=="accounts") : technicianResources;
  const response=await permissions(await apiRequest("auth/permissions",subject));expect(response.status).toBe(200);
  const capabilities=await response.json() as GuiPermissions;
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(Object.entries(capabilities.maintenance).filter(([,permission])=>permission.view).map(([resource])=>resource).sort()).toEqual([...expected].sort());
  expect(JSON.stringify(capabilities)).not.toMatch(/UserID|ProcedureName|shop_service|sp_|roleType|subject/);
  for(const resource of allResources){
   const context={params:Promise.resolve({resource})};
   const list=await maintenanceGet(await apiRequest(`maintenance/${resource}?pageSize=1`,subject),context);
   const screen=await maintenanceGet(await apiRequest(`maintenance/${resource}?key=new`,subject),context);
   expect(list.status,`${subject} ${resource} list`).toBe(expected.includes(resource)?200:403);
   expect(screen.status,`${subject} ${resource} screen`).toBe(expected.includes(resource)?200:403);
   if(screen.status===200){
    const data=await screen.json() as MaintenanceScreen;expect(data.fields.length).toBeGreaterThan(0);
    expect((await list.json()).pageSize).toBe(1);
    if(!capabilities.maintenance[resource].create)expect(data.actions).toHaveLength(0);
   }
  }
  for(const resource of ["appointments","repairs","parts","invoices"]){
   expect((await screens(await apiRequest(`metadata/screens?resource=${resource}`,subject))).status).toBe(expected.includes(resource)?200:403);
   expect((await filters(await apiRequest(`metadata/filters?view=${resource}`,subject))).status).toBe(expected.includes(resource)?200:403);
  }
  if(subject==="technician"){
   const policy=await(await metadata(await apiRequest("metadata",subject))).json();
   expect(policy.states.every((state:{entityType:string})=>["Repair","ServiceAppointment"].includes(state.entityType))).toBe(true);
   expect(policy.transitions.every((transition:{procedureName:string})=>["sp_SetRepairStatus","sp_CompleteRepair"].includes(transition.procedureName))).toBe(true);
   expect(capabilities.resources.sort()).toEqual(["appointments","parts","repairs"]);
   expect(Object.values(capabilities.maintenance).every(permission=>!permission.create&&!permission.edit&&!permission.remove)).toBe(true);
  }
 });
 it("returns 401 without identity and denies unauthorized INSERT/UPDATE even with another role's action",async()=>{
  expect((await permissions(new Request("https://app.example.invalid/api/auth/permissions"))).status).toBe(401);
  const customer=await editor("customers");
  const request={key:null,actionId:customer.actions[0].id,parameters:{name:"Forbidden insert"}};
  expect((await maintenancePost(await apiRequest("maintenance/customers","technician",request),{params:Promise.resolve({resource:"customers"})})).status).toBe(403);
  expect((await maintenancePost(new Request("https://app.example.invalid/api/maintenance/customers",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(request)}),{params:Promise.resolve({resource:"customers"})})).status).toBe(401);
  const part=await editor("parts",null,"manager");
  expect((await maintenancePost(await apiRequest("maintenance/parts","advisor",{key:null,actionId:part.actions[0].id,parameters:{}}),{params:Promise.resolve({resource:"parts"})})).status).toBe(403);
  const technician=await editor("technicians","1","manager");
  expect((await maintenancePost(await apiRequest("maintenance/technicians","advisor",{key:"1",actionId:technician.actions[0].id,parameters:{}}),{params:Promise.resolve({resource:"technicians"})})).status).toBe(403);
 });
 it("matches native assigned repair reads and hides unassigned records in both API workspaces",async()=>{
  const technicianId=Number(await scalar("SELECT TechnicianID FROM UserAccount WHERE Username='tech_ben'"));
  const own=await(await repairs(await apiRequest("repairs?pageSize=100&sort=repairId","technician",undefined,{role:"Manager",technicianId:2}))).json();
  expect(own.total).toBe(await scalar("SELECT COUNT(*) FROM Repair r JOIN ServiceAppointment a ON a.AppointmentID=r.AppointmentID WHERE a.TechnicianID=?",[technicianId]));
  const [nativeRows]=await technician.query<RowDataPacket[]>("SELECT RepairID FROM vw_MyRepairs ORDER BY RepairID");
  expect(own.records.map((row:{repairId:number})=>row.repairId)).toEqual(nativeRows.map(row=>row.RepairID));
  const assignedId=Number(await scalar("SELECT MIN(r.RepairID) FROM Repair r JOIN ServiceAppointment a ON a.AppointmentID=r.AppointmentID WHERE a.TechnicianID=?",[technicianId]));
  const otherId=Number(await scalar("SELECT MIN(r.RepairID) FROM Repair r JOIN ServiceAppointment a ON a.AppointmentID=r.AppointmentID WHERE a.TechnicianID<>?",[technicianId]));
  expect((await record("repairs",assignedId,"technician")).canEdit).toBe(false);
  for(const resource of ["repairs","appointments"]){
   const other=resource==="repairs" ? otherId : Number(await scalar("SELECT AppointmentID FROM Repair WHERE RepairID=?",[otherId]));
   expect((await detail(await apiRequest(`records/${resource}/${other}`,"technician"),{params:Promise.resolve({resource,recordId:String(other)})})).status).toBe(404);
   expect((await maintenanceGet(await apiRequest(`maintenance/${resource}?key=${other}`,"technician"),{params:Promise.resolve({resource})})).status).toBe(404);
  }
 });
 it("allows assigned Technician status/completion, rejects other work, and rechecks revoked authority",async()=>{
  const technicianId=Number(await scalar("SELECT TechnicianID FROM UserAccount WHERE Username='tech_ben'"));
  const creation=await(await create(await apiRequest("appointments/create"))).json() as AppointmentCreation;
  const when=await scalar("SELECT DATE_FORMAT(TIMESTAMP(UTC_DATE()+INTERVAL 3900 DAY,'09:00:00'),'%Y-%m-%dT%H:%i')");
  const booked=await workflow(await apiRequest("workflow/actions","advisor",{intent:"create",resource:"appointments",actionId:creation.action!.id,parameters:{customerId:1,vehicleId:5,technicianId,appointmentDateTime:when,serviceRequestDescription:"Assigned authorization regression",estimatedDuration:60}}));expect(booked.status).toBe(200);
  const appointmentId=(await booked.json()).recordId;
  for(const target of ["Checked In","In Progress"]){const appointment=await record("appointments",appointmentId,"advisor");expect((await execute(appointment,appointment.workflow.actions.find(action=>action.target===target)!,{},"advisor")).status).toBe(200);}
  const repair=await save("repairs",null,{appointmentId,repairDateTime:"2026-12-06 12:00:00",repairType:"Diagnostic",repairDescription:"Assigned technician work",laborHours:"1.00"});
  let current=await record("repairs",repair.recordId,"technician");
  const start=current.workflow.actions.find(action=>action.target==="In Progress")!;expect(start).toBeTruthy();
  const other=Number(await scalar("SELECT MIN(r.RepairID) FROM Repair r JOIN ServiceAppointment a ON a.AppointmentID=r.AppointmentID WHERE a.TechnicianID<>?",[technicianId]));
  const otherDetail=await record("repairs",other,"manager");
  expect((await workflow(await apiRequest("workflow/actions","technician",{resource:"repairs",recordId:other,expectedStatus:otherDetail.record.status,actionId:start.id,parameters:{}}))).status).toBe(404);
  expect((await maintenancePost(await apiRequest("maintenance/repairs","technician",{key:repair.key,actionId:(await editor("repairs",repair.key,"manager")).actions[0].id,parameters:{}}),{params:Promise.resolve({resource:"repairs"})})).status).toBe(403);
  expect((await execute(current,start,{},"technician")).status).toBe(200);
  current=await record("repairs",repair.recordId,"technician");
  const complete=current.workflow.actions.find(action=>action.fields.some(field=>field.kind==="parts"))!;expect(complete).toBeTruthy();
  expect(current.workflow.actions.some(action=>action.fields.some(field=>field.key==="reason"))).toBe(false);
  expect((await maintenanceOptions(await apiRequest("maintenance/options?resource=parts","technician"))).status).toBe(200);
  const ben=Number(await scalar("SELECT UserID FROM UserAccount WHERE Username='tech_ben'"));
  await administrator.execute("DELETE FROM PrincipalDelegation WHERE SessionAccount='shop_service@localhost' AND UserID=? AND ProcedureName='sp_CompleteRepair'",[ben]);
  try{
   expect((await record("repairs",repair.recordId,"technician")).workflow.actions.some(action=>action.fields.some(field=>field.kind==="parts"))).toBe(false);
   expect((await execute(current,complete,{parts:[]},"technician")).status).toBe(403);
   await expect(getDatabasePool().query("CALL sp_CompleteRepair(?,?,?,NULL)",[repair.recordId,technicianId,ben])).rejects.toMatchObject({errno:52004});
  }finally{await administrator.execute("INSERT INTO PrincipalDelegation(SessionAccount,UserID,ProcedureName) VALUES('shop_service@localhost',?,'sp_CompleteRepair')",[ben]);}
  const database=process.env.MYSQL_DATABASE!;
  await administrator.query(`REVOKE EXECUTE ON PROCEDURE \`${database}\`.sp_CompleteRepair FROM 'shop_service_calls'@'%'`);
  try{
   expect((await record("repairs",repair.recordId,"technician")).workflow.actions.some(action=>action.fields.some(field=>field.kind==="parts"))).toBe(false);
   expect((await execute(current,complete,{parts:[]},"technician")).status).toBe(403);
   await expect(getDatabasePool().query("CALL sp_CompleteRepair(?,?,?,NULL)",[repair.recordId,technicianId,ben])).rejects.toMatchObject({code:"ER_PROCACCESS_DENIED_ERROR"});
  }finally{await administrator.query(`GRANT EXECUTE ON PROCEDURE \`${database}\`.sp_CompleteRepair TO 'shop_service_calls'@'%'`);}
  const before=Number(await scalar("SELECT QuantityOnHand FROM Part WHERE PartID=1"));
  expect((await execute(current,complete,{parts:[{partId:1,qty:1}]},"technician")).status).toBe(200);
  expect(Number(await scalar("SELECT QuantityOnHand FROM Part WHERE PartID=1"))).toBe(before-1);
  expect((await record("repairs",repair.recordId,"technician")).workflow.actions).toHaveLength(0);
  expect(await scalar("SELECT RecordedByUserID FROM PartsUsage WHERE RepairID=?",[repair.recordId])).toBe(ben);
 });
});

describe("technician operational workspace",()=>{
 it.each(["technician","advisor","manager"])("shows authorized vehicle and service information to %s",async subject=>{
  const response=await appointments(await apiRequest("appointments?pageSize=100&sort=appointmentId",subject));expect(response.status).toBe(200);
  const page=await response.json();expect(page.records.length).toBeGreaterThan(0);
  for(const row of page.records){
   const [expected]=await administrator.execute<RowDataPacket[]>(`SELECT CONCAT_WS(' ',v.Year,v.Make,v.Model) AS vehicle,v.VIN AS vin,
    a.ServiceRequestDescription AS description,t.Name AS technician,a.TechnicianID AS technicianId
    FROM ServiceAppointment a JOIN Vehicle v ON v.VehicleID=a.VehicleID JOIN Technician t ON t.TechnicianID=a.TechnicianID WHERE a.AppointmentID=?`,[row.appointmentId]);
   expect(row).toMatchObject({vehicle:expected[0].vehicle,vin:expected[0].vin,serviceRequestDescription:expected[0].description,assignedTechnician:subject==="technician" ? "You" : expected[0].technician});
   for(const field of ["customerId","customerName","phone","email","totalAmount"])expect(row).not.toHaveProperty(field);
   if(subject==="technician")expect(row.technicianId).toBe(Number(await scalar("SELECT TechnicianID FROM UserAccount WHERE Username='tech_ben'")));
  }
  const screen=await(await screens(await apiRequest("metadata/screens?resource=appointments",subject))).json();
  expect(screen.recordKey).toBe("appointmentId");expect(screen.recordLabelKey).toBe("vehicle");
  expect(screen.gridFields.map((field:{key:string})=>field.key)).toEqual(["appointmentId","vehicle","appointmentDateTime","status","serviceRequestDescription","estimatedDuration","regionName"]);
 });
 it("hydrates assigned repair context and recorded parts without financial or customer fields",async()=>{
  const response=await repairs(await apiRequest("repairs?pageSize=100&sort=repairId","technician"));expect(response.status).toBe(200);
  const page=await response.json();expect(page.records.length).toBeGreaterThan(0);
  for(const row of page.records){
   expect(row.assignedTechnician).toBe("You");expect(row.vehicle).toMatch(/^\d{4} /);expect(row.repairDescription).toBeTruthy();
   expect(Number(row.partsUsed)).toBe(Number(await scalar("SELECT COALESCE(SUM(QuantityUsed),0) FROM PartsUsage WHERE RepairID=?",[row.repairId])));
   for(const field of ["customerId","unitCost","unitSellingPrice","totalAmount"])expect(row).not.toHaveProperty(field);
  }
  const id=Number(await scalar(`SELECT MIN(r.RepairID) FROM Repair r JOIN ServiceAppointment a ON a.AppointmentID=r.AppointmentID
   JOIN UserAccount u ON u.TechnicianID=a.TechnicianID WHERE u.Username='tech_ben' AND EXISTS(SELECT 1 FROM PartsUsage p WHERE p.RepairID=r.RepairID)`));
  const current=await record("repairs",id,"technician");
  const collection=current.collections![0];expect(collection.title).toBe("Parts used");expect(collection.records.length).toBeGreaterThan(0);expect(collection.truncated).toBe(false);
  expect(collection.fields.map(field=>field.key)).toEqual(["partNumber","partName","quantityUsed","recordedDateTime"]);
  const [expected]=await administrator.execute<RowDataPacket[]>(`SELECT p.PartNumber AS partNumber,p.PartName AS partName,u.QuantityUsed AS quantityUsed,u.RecordedDateTime AS recordedDateTime
   FROM PartsUsage u JOIN Part p ON p.PartID=u.PartID WHERE u.RepairID=? ORDER BY u.PartsUsageID`,[id]);
  expect(collection.records).toEqual(expected);
  expect(JSON.stringify(current)).not.toMatch(/UnitCost|UnitSellingPrice|unitCost|unitSellingPrice|customerName|customerId|Phone|Email|CreatedByUserID/);
  // Enrichment must not broaden the native Technician role to employee names.
  await expect(technician.query("SELECT Name FROM Technician")).rejects.toMatchObject({code:expect.stringMatching(/^ER_(?:TABLE|COLUMN)ACCESS_DENIED_ERROR$/)});
 });
 it("keeps appointment and repair status labels in their own catalog domains",async()=>{
  const id=Number(await scalar(`SELECT MIN(r.RepairID) FROM Repair r JOIN ServiceAppointment a ON a.AppointmentID=r.AppointmentID
   JOIN UserAccount u ON u.TechnicianID=a.TechnicianID WHERE u.Username='tech_ben'`));
  const parentStatus=String(await scalar("SELECT a.Status FROM Repair r JOIN ServiceAppointment a ON a.AppointmentID=r.AppointmentID WHERE r.RepairID=?",[id]));
  const previous=await scalar("SELECT Description FROM IndicatorValue WHERE IndicatorName='appointment_status' AND ValueCode=?",[parentStatus]);
  await administrator.execute("UPDATE IndicatorValue SET Description='Current appointment stage' WHERE IndicatorName='appointment_status' AND ValueCode=?",[parentStatus]);
  try{
   const current=await record("repairs",id,"technician");
   expect(current.fields.find(field=>field.key==="appointmentStatus")?.options).toContainEqual({value:parentStatus,label:"Current appointment stage"});
   expect(current.fields.find(field=>field.key==="status")?.options?.some(option=>option.label==="Current appointment stage")).toBe(false);
  }finally{await administrator.execute("UPDATE IndicatorValue SET Description=? WHERE IndicatorName='appointment_status' AND ValueCode=?",[previous,parentStatus]);}
 });
 it("presents stock availability and searchable names with no inventory pricing",async()=>{
  const response=await parts(await apiRequest("parts?pageSize=100&sort=availability","technician"));expect(response.status).toBe(200);
  const page=await response.json();expect(page.records.length).toBeGreaterThan(0);
  for(const row of page.records){
   expect(row.partName).toBeTruthy();expect(row.partNumber).toBeTruthy();
   const expected=row.active===0 ? "Inactive" : row.quantityOnHand===0 ? "Out of stock" : row.quantityOnHand<row.minimumInventoryLevel ? "Low stock" : "Available";
   expect(row.availability).toBe(expected);
   expect(Object.keys(row).sort()).toEqual(["partId","partName","partNumber","quantityOnHand","minimumInventoryLevel","active","availability"].sort());
  }
  const screen=await(await screens(await apiRequest("metadata/screens?resource=parts","technician"))).json();
  expect(screen.recordLabelKey).toBe("partName");expect(screen.gridFields).toHaveLength(6);
  expect(screen.gridFields[0]).toEqual({key:"partId",label:"Part ID",kind:"integer"});
 });
 it("retains assigned-only totals and deterministic paging when sorting business labels",async()=>{
  const technicianId=Number(await scalar("SELECT TechnicianID FROM UserAccount WHERE Username='tech_ben'"));
  for(const [resource,get,key,expectedSql] of [
   ["appointments",appointments,"appointmentId",`SELECT a.AppointmentID AS id FROM ServiceAppointment a JOIN Vehicle v ON v.VehicleID=a.VehicleID WHERE a.TechnicianID=? ORDER BY CONCAT_WS(' ',v.Year,v.Make,v.Model),a.AppointmentID LIMIT 1 OFFSET 1`],
   ["repairs",repairs,"repairId",`SELECT r.RepairID AS id FROM Repair r JOIN ServiceAppointment a ON a.AppointmentID=r.AppointmentID JOIN Vehicle v ON v.VehicleID=a.VehicleID WHERE a.TechnicianID=? ORDER BY CONCAT_WS(' ',v.Year,v.Make,v.Model),r.RepairID LIMIT 1 OFFSET 1`]
  ] as const){
   const response=await get(await apiRequest(`${resource}?sort=vehicle&page=2&pageSize=1&technicianId=2`,"technician"));expect(response.status).toBe(200);
   const page=await response.json();const [expected]=await administrator.execute<RowDataPacket[]>(expectedSql,[technicianId]);
   expect(page.records.map((row:Record<string,number>)=>row[key])).toEqual(expected.map(row=>row.id));
  }
 });
});
