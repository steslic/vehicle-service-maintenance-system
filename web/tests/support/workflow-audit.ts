import {expect} from "vitest";
import type {RowDataPacket} from "mysql2/promise";
import type {Page} from "@playwright/test";
import {readFileSync,statSync} from "node:fs";
import {administrator,scalar,token} from "./api-fixture";
import {fixtureGuiCatalog} from "./gui-fixtures";
import {maintenanceSchemas} from "../../src/lib/server/maintenance-bindings";
import {recordFieldsHref} from "../../src/lib/resource-navigation";
import {validateActionValues,type RecordAction} from "../../src/lib/record-contract";

export const people={advisor:{employee:"Amy",role:"Service Advisor",username:"sa_amy"},technician:{employee:"Ben",role:"Technician",username:"tech_ben"},manager:{employee:"Mike",role:"Manager",username:"mgr_mike"}};
export type Subject=keyof typeof people;
export type Inventory=Record<string,{entity:string;roles:string[]}>;
export const inventory:Inventory=JSON.parse(process.env.VSM_AUDIT_OPERATIONS_JSON??"{}");
export const entityResources:Record<string,string>={Customer:"customers",Vehicle:"vehicles",Technician:"technicians",Part:"parts",ServiceAppointment:"appointments",Repair:"repairs",RepairEstimate:"estimates",EstimateLineItem:"estimate-lines",Invoice:"invoices",InvoiceLineItem:"invoice-lines"};
export type AuditCase={subject:Subject;procedure:string;target?:string;from?:string};
export const cases:AuditCase[]=Object.entries(inventory).flatMap(([procedure,spec])=>Object.entries(people).filter(([,person])=>spec.roles.includes(person.role)).flatMap(([subject])=>{
 const branches=procedure==="sp_SetServiceAppointmentStatus" ? [["Scheduled","Checked In"],["Scheduled","Cancelled"],["Scheduled","No Show"],["Checked In","In Progress"],["In Progress","Completed"]]
 : procedure==="sp_SetRepairStatus" ? [["Open","In Progress"],["Open","Cancelled"],["In Progress","Cancelled"]]
 : procedure==="sp_DecideRepairEstimate" ? [["Pending Approval","Approved"],["Pending Approval","Rejected"]] : [[undefined,undefined]];
 return branches.map(([from,target])=>({subject:subject as Subject,procedure,from,target}));
}));
export type Evidence={employee:string;role:string;resource:string;operation:string;procedure:string;expected:string;gui:string;api:string;database:string;status:string};
export const evidence:Evidence[]=[];
let sequence=0;
export let baseUrl="";
export function configureAudit(url:string){baseUrl=url;}
export async function api(path:string,body?:unknown,subject:Subject="manager"){
 const response=await requestApi(path,body,subject);
 const data=await response.json();expect(response.status,`${path}: ${JSON.stringify(data)}`).toBe(200);return data;
}
export async function requestApi(path:string,body?:unknown,subject:Subject="manager"){
 return fetch(`${baseUrl}/api/${path}`,{method:body===undefined?"GET":"POST",headers:{Authorization:`Bearer ${await token(subject)}`,"Content-Type":"application/json"},body:body===undefined?undefined:JSON.stringify(body)});
}
export async function save(resource:string,key:string|null,procedure:string,parameters:Record<string,unknown>={},target?:string){
 const screen=await api(`maintenance/${resource}?key=${key??"new"}`);
 const label=fixtureGuiCatalog().get("gui_action",procedure).label;
 const action=screen.actions.find((action:RecordAction)=>action.label===label&&(!target||action.target===target));
 expect(action,`Fixture action ${procedure} ${target??""}`).toBeTruthy();
 return api(`maintenance/${resource}`,{key,actionId:action.id,parameters});
}
export async function transition(resource:string,id:number,target:string,procedure:string,parameters:Record<string,unknown>={}){
 const detail=await api(`records/${resource}/${id}`);
 const label=fixtureGuiCatalog().get("gui_action",procedure).label;
 const action=detail.workflow.actions.find((action:RecordAction)=>action.label===label&&action.target===target);
 expect(action,`Fixture transition ${procedure} ${target}`).toBeTruthy();
 return api("workflow/actions",{resource,recordId:id,actionId:action.id,expectedStatus:detail.record.status,parameters});
}
export async function appointment(status="Scheduled",technicianId=1){
 const form=await api("appointments/create");
 const date=new Date();date.setUTCDate(date.getUTCDate()+5000+(++sequence));date.setUTCHours(9,0,0,0);
 const parameters={customerId:1,vehicleId:5,technicianId,appointmentDateTime:date.toISOString().slice(0,19).replace("T"," "),serviceRequestDescription:"Browser audit booking",estimatedDuration:60};
 const result=await api("workflow/actions",{intent:"create",resource:"appointments",actionId:form.action.id,parameters});
 for(const target of status==="In Progress"||status==="Completed"?["Checked In","In Progress"]:status==="Checked In"?["Checked In"]:[])await transition("appointments",result.recordId,target,"sp_SetServiceAppointmentStatus");
 if(status==="Completed")await transition("appointments",result.recordId,"Completed","sp_SetServiceAppointmentStatus");
 return {...result,parameters};
}
export async function repair(status="Open",technicianId=1){
 const parent=await appointment("In Progress",technicianId);
 const parameters={appointmentId:parent.recordId,repairDateTime:new Date().toISOString().slice(0,16),repairType:"Diagnostic",repairDescription:"Audit diagnostic",laborHours:"1.00"};
 const result=await save("repairs",null,"sp_CreateRepair",parameters);
 if(status==="In Progress")await transition("repairs",result.recordId,status,"sp_SetRepairStatus");
 return {...result,parameters};
}
export async function estimate(status="Draft"){
 const parent=await appointment();
 const parameters={appointmentId:parent.recordId,estimateDate:new Date().toISOString().slice(0,10),totalAmount:"0.00"};
 const result=await save("estimates",null,"sp_CreateRepairEstimate",parameters);
 if(status!=="Draft")await save("estimates",result.key,"sp_SubmitRepairEstimate");
 if(status==="Approved")await save("estimates",result.key,"sp_DecideRepairEstimate",{},"Approved");
 return {...result,parameters};
}
export type Arrangement={resource:string;key:string|null;values:Record<string,unknown>;target?:string;workflow?:boolean;booking?:boolean};
export async function arrange(test:AuditCase):Promise<Arrangement>{
 const {procedure,target,from}=test,resource=entityResources[inventory[procedure].entity];
 let key:string|null=null,values:Record<string,unknown>={},workflow=false,booking=false;
 const n=++sequence;
 if(resource==="customers"){
  values={name:`Audit customer ${n}`,phone:"123456789",email:`audit${n}@example.invalid`};
  if(procedure.startsWith("sp_Update"))key=(await save(resource,null,"sp_CreateCustomer",{name:`Before customer ${n}`})).key;
 }else if(resource==="vehicles"){
  values={customerId:1,vin:`AUDIT${String(n).padStart(12,"0")}`,make:"Honda",model:"Civic",year:2025};
  if(procedure.startsWith("sp_Update"))key=(await save(resource,null,"sp_CreateVehicle",{...values,model:"Before"})).key;
 }else if(resource==="technicians"){
  values={name:`Audit technician ${n}`,phone:"123",email:`tech${n}@example.invalid`,activeStatus:"1"};
  if(procedure.startsWith("sp_Update"))key=(await save(resource,null,"sp_CreateTechnician",{...values,name:"Before technician"})).key;
 }else if(resource==="parts"){
  values={partNumber:`AUDIT-${n}`,partName:`Audit part ${n}`,unitCost:"1.25",unitSellingPrice:"2.50",minimumInventoryLevel:2,activeStatus:"1",quantityOnHand:10};
  if(procedure!=="sp_CreatePart")key=(await save(resource,null,"sp_CreatePart",{...values,partName:"Before part"})).key;
  if(procedure==="sp_UpdatePart")delete values.quantityOnHand;
  if(procedure==="sp_AdjustPartInventory")values={quantityOnHand:15,reason:"Verified audit stock count"};
 }else if(resource==="appointments"){
  if(procedure==="sp_CreateServiceAppointment"){
   const parent=await appointment();values={...parent.parameters,appointmentDateTime:new Date(Date.parse(String(parent.parameters.appointmentDateTime).replace(" ","T")+"Z")+86400000).toISOString().slice(0,16)};booking=true;
  }else{
   const parent=await appointment(from??"Scheduled");key=parent.key??String(parent.recordId);
   if(procedure==="sp_SetAppointmentRegion"){
    await administrator.query("INSERT IGNORE INTO Region (RegionID,RegionCode,RegionName) VALUES (10,'NORTHEAST','Northeast test service area')");
    values={regionId:10,reason:"Confirmed fictional service geography"};
   }else if(procedure==="sp_SetServiceAppointmentStatus"){workflow=true;if(target==="Cancelled")values={cancellationReason:"Customer requested audit cancellation"};}
   else values={technicianId:1,appointmentDateTime:new Date(Date.parse(String(parent.parameters.appointmentDateTime).replace(" ","T")+"Z")+3600000).toISOString().slice(0,16),serviceRequestDescription:"Rescheduled by browser audit",estimatedDuration:90};
  }
 }else if(resource==="repairs"){
  if(procedure==="sp_CreateRepair"){
   const parent=await appointment("In Progress");values={appointmentId:parent.recordId,repairDateTime:new Date().toISOString().slice(0,16),repairType:"Diagnostic",repairDescription:"Browser created repair",laborHours:"1.25"};
  }else{
   const parent=await repair(procedure==="sp_CompleteRepair"||procedure==="sp_OverrideRepairCompletion"?"In Progress":from??"Open");key=parent.key;
   if(procedure==="sp_RecordRepairLaborCost")values={actualLaborCost:"12.37",reason:"Approved fictional direct labor expense"};
   else if(procedure==="sp_UpdateRepair")values={repairDateTime:new Date().toISOString().slice(0,16),repairType:"Diagnostic",repairDescription:"Browser updated repair",laborHours:"1.50"};
   else{workflow=true;if(procedure==="sp_CompleteRepair")values={parts:[{partId:1,qty:1}]};if(procedure==="sp_OverrideRepairCompletion")values={reason:"Manager inspected work; no parts consumed"};}
  }
 }else if(resource==="estimates"){
  if(procedure==="sp_CreateRepairEstimate")values={appointmentId:(await appointment()).recordId,estimateDate:new Date().toISOString().slice(0,10),totalAmount:"0.00"};
  else{
   const parent=await estimate(procedure==="sp_FinalizeRepairEstimate"?"Approved":["sp_DecideRepairEstimate","sp_ExpireRepairEstimate"].includes(procedure)?"Pending Approval":"Draft");key=parent.key;
   if(procedure==="sp_UpdateRepairEstimate")values={estimateDate:"2026-12-09",totalAmount:"12.50"};
  }
 }else if(resource==="invoices"){
  const parameters={appointmentId:(await appointment("Completed")).recordId,invoiceDate:new Date().toISOString().slice(0,10),totalAmount:"0.00"};
  if(procedure==="sp_CreateInvoice")values=parameters;
  else{key=(await save(resource,null,"sp_CreateInvoice",parameters)).key;if(procedure==="sp_UpdateInvoice")values={invoiceDate:"2026-12-09",totalAmount:"12.50"};else workflow=true;}
 }else if(resource==="estimate-lines"||resource==="invoice-lines"){
  const isEstimate=resource==="estimate-lines";
  const parent=isEstimate?await estimate():await save("invoices",null,"sp_CreateInvoice",{appointmentId:(await appointment("Completed")).recordId,invoiceDate:new Date().toISOString().slice(0,10),totalAmount:"0.00"});
  values={...(isEstimate?{estimateId:parent.recordId,lineNumber:0}:{invoiceId:parent.recordId}),description:"Browser financial line",quantity:2,unitPrice:"5.25"};
  if(!procedure.startsWith("sp_Create")){
   key=(await save(resource,null,isEstimate?"sp_CreateEstimateLineItem":"sp_CreateInvoiceLineItem",{...values,description:"Before line"})).key;
   values=procedure.startsWith("sp_Delete")?{}:{description:"Browser edited line",quantity:3,unitPrice:"6.25"};
  }
 }
 return {resource,key,values,target,workflow,booking};
}
export async function fillFields(page:Page,action:RecordAction,values:Record<string,unknown>){
 for(const field of action.fields){
  const value=values[field.key]??"";
  if(field.kind==="parts"){
   for(const [index,part] of (value as Record<string,number>[]).entries()){
    await page.getByRole("button",{name:"Add row",exact:true}).click();
    for(const item of field.items!){
     if(item.kind==="record"){
      await page.locator(`#workflow-${field.key}-${index}-${item.key}-search`).fill(String(part[item.key]));
      await page.locator(`#workflow-${field.key}-${index}-${item.key}`).selectOption(String(part[item.key]));
     }else await page.getByLabel(`${item.label} (row ${index+1})`,{exact:true}).fill(String(part[item.key]));
    }
   }
  }else if(field.kind==="record"){
   await page.locator(`#workflow-${field.key}-search`).fill(String(value));
   await page.locator(`#workflow-${field.key}`).selectOption(String(value));
  }else if(field.kind==="choice")await page.locator(`#workflow-${field.key}`).selectOption(String(value));
  else await page.locator(`#workflow-${field.key}`).fill(field.kind==="datetime"?String(value).replace(" ","T").slice(0,16):String(value));
 }
}
export function fixturePath(fixture:Arrangement){return fixture.booking?"/appointments/new":fixture.workflow?`/${fixture.resource}/${fixture.key}`:recordFieldsHref(fixture.resource,fixture.key??"new");}
export function metadataPath(fixture:Arrangement){return fixture.booking?"appointments/create":fixture.workflow?`records/${fixture.resource}/${fixture.key}`:`maintenance/${fixture.resource}?key=${fixture.key??"new"}`;}
export async function preparedRequest(test:AuditCase,fixture:Arrangement){
 const metadata=await api(metadataPath(fixture),undefined,test.subject);
 const label=fixtureGuiCatalog().get("gui_action",test.procedure).label;
 const action:RecordAction=(fixture.booking?[metadata.action]:fixture.workflow?metadata.workflow.actions:metadata.actions).find((action:RecordAction)=>action.label===label&&(!test.target||action.target===test.target));
 expect(action).toBeTruthy();
 const supplied=Object.fromEntries(action.fields.map(field=>[field.key,fixture.values[field.key]??(field.kind==="parts"?[]:"")]));
 const {values,errors}=validateActionValues(action.fields,supplied);expect(errors).toEqual({});
 const path=fixture.booking||fixture.workflow?"workflow/actions":`maintenance/${fixture.resource}`;
 const body=fixture.booking?{intent:"create",resource:"appointments",actionId:action.id,parameters:values}:fixture.workflow?{resource:fixture.resource,recordId:Number(fixture.key),actionId:action.id,expectedStatus:metadata.record.status,parameters:values}:{key:fixture.key,actionId:action.id,parameters:values};
 return {path,body,action};
}
export async function browserOperation(page:Page,test:AuditCase,fixture:Arrangement){
 const {resource,key,values}=fixture;
 const endpoint=fixture.booking?"/api/appointments/create":fixture.workflow?`/api/records/${resource}/${key}`:`/api/maintenance/${resource}`;
 const read=page.waitForResponse(response=>new URL(response.url()).pathname===endpoint&&response.request().method()==="GET"&&(fixture.workflow||fixture.booking||new URL(response.url()).searchParams.has("key")));
 await page.goto(baseUrl+(fixture.booking?"/appointments/new":fixture.workflow?`/${resource}/${key}`:recordFieldsHref(resource,key??"new")));
 const response=await read;expect(response.status()).toBe(200);const metadata=await response.json();
 const label=fixtureGuiCatalog().get("gui_action",test.procedure).label;
 const action:RecordAction=(fixture.booking?[metadata.action]:fixture.workflow?metadata.workflow.actions:metadata.actions).find((action:RecordAction)=>action.label===label&&(!test.target||action.target===test.target));
 expect(action,`Visible ${test.procedure} ${test.target??""}`).toBeTruthy();
 if(!fixture.booking)await page.getByLabel("Action",{exact:true}).selectOption(action.id);
 await fillFields(page,action,values);
 const supplied=Object.fromEntries(action.fields.map(field=>[field.key,values[field.key]??(field.kind==="parts"?[]:"")]));
 const validation=validateActionValues(action.fields,supplied);expect(validation.errors).toEqual({});
 const maxEvent=Number(await scalar("SELECT MAX(EventID) FROM TemporalEvent")),maxAudit=Number(await scalar("SELECT MAX(AuditLogID) FROM AuditLog"));
 const stockBefore=Number(await scalar("SELECT QuantityOnHand FROM Part WHERE PartID=1"));
 const offset=statSync(process.env.VSM_AUDIT_SQL_LOG!).size;
 const writePath=fixture.booking||fixture.workflow?"/api/workflow/actions":`/api/maintenance/${resource}`;
 const write=page.waitForResponse(response=>new URL(response.url()).pathname===writePath&&response.request().method()==="POST");
 await page.getByRole("button",{name:action.confirmation?"Review action":"Apply action",exact:true}).click();
 if(action.confirmation)await page.getByRole("button",{name:"Confirm action",exact:true}).click();
 const result=await write,body=await result.json();
 expect(result.status(),`${test.procedure}: ${JSON.stringify(body)}`).toBe(200);
 expect(result.request().postDataJSON()).toMatchObject({actionId:action.id,parameters:validation.values});
 expect(result.request().postDataJSON()).not.toHaveProperty("actorUserId");
 if(!fixture.booking)expect(body.procedureName).toBe(test.procedure);
 const log=readFileSync(process.env.VSM_AUDIT_SQL_LOG!).subarray(offset).toString();
 expect(log).toMatch(new RegExp(`Execute\\s+CALL ${test.procedure}\\(`,"i"));
 const actor=Number(await scalar("SELECT UserID FROM UserAccount WHERE Username=?",[people[test.subject].username]));
 const entity=inventory[test.procedure].entity;
 expect(Number(await scalar("SELECT COUNT(*) FROM TemporalEvent WHERE EventID>? AND EntityType=? AND ResponsibleUserID=? AND SessionAccount='shop_service@localhost'",[maxEvent,entity,actor]))).toBeGreaterThan(0);
 // Customer/Vehicle/Technician/catalog maintenance is audited by temporal
 // events and history; legacy AuditLog triggers cover the operational entities.
 if(["ServiceAppointment","Repair","RepairEstimate","EstimateLineItem","Invoice","InvoiceLineItem"].includes(entity)||test.procedure==="sp_AdjustPartInventory")expect(Number(await scalar("SELECT COUNT(*) FROM AuditLog WHERE AuditLogID>? AND AffectedEntity=? AND UserID=? AND Action<>'Rejected'",[maxAudit,entity,actor]))).toBeGreaterThan(0);
 const schema=maintenanceSchemas[resource as keyof typeof maintenanceSchemas];
 const resultKey=key??body.key??String(body.recordId),ids=String(resultKey).split(":").map(Number);
 const where=`${schema.id}=?${resource==="estimate-lines"?" AND LineNumber=?":""}`;
 const [rows]=await administrator.execute<RowDataPacket[]>(`SELECT * FROM ${schema.table} WHERE ${where}`,ids);
 if(test.procedure.startsWith("sp_Delete"))expect(rows).toHaveLength(0);
 else{
  expect(rows).toHaveLength(1);
  for(const [field,value] of Object.entries(validation.values)){
   const column=(schema.columns as Record<string,string>)[field];if(!column)continue;
   if(typeof value==="number"||["unitCost","unitSellingPrice","totalAmount","unitPrice","laborHours","activeStatus"].includes(field))expect(Number(rows[0][column])).toBe(Number(value));
   else expect(String(rows[0][column])).toBe(String(value));
  }
  const expectedStatus=test.target??(test.procedure==="sp_CompleteRepair"||test.procedure==="sp_OverrideRepairCompletion"?"Completed":test.procedure==="sp_SubmitRepairEstimate"?"Pending Approval":test.procedure==="sp_ExpireRepairEstimate"?"Expired":test.procedure.startsWith("sp_Finalize")?"Finalized":undefined);
  if(expectedStatus)expect(rows[0].Status).toBe(expectedStatus);
  if(test.procedure==="sp_CompleteRepair"){
   expect(Number(await scalar("SELECT QuantityOnHand FROM Part WHERE PartID=1"))).toBe(stockBefore-1);
   expect(Number(await scalar("SELECT QuantityUsed FROM PartsUsage WHERE RepairID=? AND PartID=1 AND RecordedByUserID=?",[Number(key),actor]))).toBe(1);
   expect(rows[0].CompletedByTechnicianID).toBe(1);expect(rows[0].CompletionDateTime).toBeTruthy();
  }
  if(test.procedure==="sp_RecordRepairLaborCost"){
   expect(rows[0].ActualLaborCost).toBe("12.37");
   expect(await scalar("SELECT Reason FROM TemporalEvent WHERE EventID>? AND EntityType='Repair' ORDER BY EventID DESC LIMIT 1",[maxEvent])).toBe(values.reason);
  }
  if(test.procedure==="sp_OverrideRepairCompletion"){
   expect(Number(await scalar("SELECT QuantityOnHand FROM Part WHERE PartID=1"))).toBe(stockBefore);
   expect(Number(await scalar("SELECT COUNT(*) FROM PartsUsage WHERE RepairID=?",[Number(key)]))).toBe(0);
   expect(await scalar("SELECT Reason FROM TemporalEvent WHERE EventID>? AND EntityType='Repair' ORDER BY EventID DESC LIMIT 1",[maxEvent])).toBe(values.reason);
  }
  if(["sp_FinalizeInvoice","sp_DecideRepairEstimate"].includes(test.procedure))expect(rows[0][test.procedure==="sp_FinalizeInvoice"?"FinalizedByUserID":"ApprovedByUserID"]).toBe(actor);
  if(resource==="estimate-lines"||resource==="invoice-lines")expect(Number(rows[0].LineTotal)).toBe(Number(values.quantity)*Number(values.unitPrice));
 }
 expect(Number(await scalar(`SELECT COUNT(*) FROM ${schema.table}History WHERE (HistoryStartEventID>? OR HistoryEndEventID>?) AND (HistoryUserID=? OR HistoryClosedByUserID=?)`,[maxEvent,maxEvent,actor,actor]))).toBeGreaterThan(0);
 if(fixture.booking)await expect.poll(()=>page.getByRole("region",{name:"Record details",exact:true}).count(),{timeout:5000}).toBe(1);
 else await expect.poll(()=>page.locator("main").innerText(),{timeout:5000}).toContain(fixture.workflow?"Action completed":test.procedure.startsWith("sp_Delete")?"Line removed":"Saved.");
 evidence.push({...people[test.subject],resource,operation:test.target?`${test.from} → ${test.target}`:test.procedure.replace(/^sp_/,""),procedure:test.procedure,expected:"Allow",gui:"PASS (real browser)",api:"PASS (HTTP 200)",database:"PASS (CALL, row, audit, history)",status:"PASS"});
 return {body,fixture,action,request:result.request().postDataJSON()};
}
