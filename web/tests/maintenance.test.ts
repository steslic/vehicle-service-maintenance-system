import { readFileSync } from "node:fs";
import { describe,it,expect } from "vitest";
import { maintenanceOperations,maintenanceSchemas } from "../src/lib/server/maintenance-bindings";
import { maintenanceLimits } from "../src/lib/server/maintenance-limits";
import { maintenanceCommand,maintenanceKey } from "../src/lib/server/maintenance";
import { fixtureGuiCatalog } from "./support/gui-fixtures";
import { validateActionValues } from "../src/lib/record-contract";
import { ActionError } from "../src/lib/client-api";
import { workflowDatabaseError } from "../src/lib/server/workflow-errors";
import { scopeForRole } from "../src/lib/server/read-policy";

function example(key:string):string|number {
 if(key === "repairType")return "Diagnostic";
 const field=maintenanceLimits[key];
 if(field.kind==="record")return 7;
 if(field.kind==="integer")return Math.max(1,field.min!);
 if(field.kind==="decimal")return "1.25";
 if(field.kind==="date")return "2030-02-28";
 if(field.kind==="datetime")return "2030-02-28 12:00:00";
 return "Value";
}
describe("fixed create/edit adapters",()=>{
 const sql=readFileSync(new URL("../../sql/04_procedures.sql",import.meta.url),"utf8");
 it.each(Object.entries(maintenanceOperations))("binds %s in the existing SQL signature order",(name,operation)=>{
  const fields=Object.fromEntries(operation.fields.map(key=>[key,example(key)]));
  const record=Object.fromEntries(operation.keys.map((key,index)=>[key,index+11]));
  const command=maintenanceCommand(name as keyof typeof maintenanceOperations,fields,record,{userId:91});
  const signature=sql.match(new RegExp(`CREATE PROCEDURE ${name}\\(([\\s\\S]*?)\\)\\s*SQL SECURITY`))![1];
  const names=[...signature.matchAll(/IN p_([A-Za-z]+)/g)].map(match=>match[1].toLowerCase());
  expect([...operation.keys,...operation.fields,"actorUserId"].map(key=>key.toLowerCase())).toEqual(names);
  expect(command.values).toEqual([...Object.values(record),...operation.fields.map(key=>fields[key]),91]);
  expect(command.sql).toBe(`CALL ${name}(${command.values.map(()=>"?").join(", ")})`);
  const form=fixtureGuiCatalog().action(name,operation.fields);
  expect(Object.keys(validateActionValues(form.fields,Object.fromEntries(Object.entries(fields).map(([key,value])=>[key,key === "activeStatus" ? String(value) : value]))).errors)).toEqual([]);
  expect(command.entityType).toBe(maintenanceSchemas[operation.resource].table);
 });
 it("normalizes cleared optional data to SQL NULL and preserves decimal strings",()=>{
  expect(maintenanceCommand("sp_UpdateCustomer",{name:"Amy",phone:"",email:null},{customerId:4},{userId:91}).values).toEqual([4,"Amy",null,null,91]);
  const values={appointmentId:1,invoiceDate:"2030-02-28",totalAmount:"99999999.99"};
  expect(maintenanceCommand("sp_CreateInvoice",values,null,{userId:91}).values).toEqual([1,"2030-02-28","99999999.99",91]);
 });
 it.each([{name:"Amy",actorUserId:999},{name:"Amy",status:"Finalized"},{name:"x".repeat(101)}])("rejects extra/protected/oversized parameters %j",parameters=>{
  expect(()=>maintenanceCommand("sp_CreateCustomer",parameters,null,{userId:91})).toThrow(expect.objectContaining({status:400}));
 });
 it.each(["NaN","1e3","-1","1.001","100000000.00"])("rejects invalid exact decimal %s",totalAmount=>{
  expect(()=>maintenanceCommand("sp_CreateInvoice",{appointmentId:1,invoiceDate:"2030-02-28",totalAmount},null,{userId:91})).toThrow();
 });
 it("supports complete signed composite line keys and never edits the keys",()=>{
  expect(maintenanceKey("estimate-lines",{estimateId:9,lineNumber:-2})).toBe("9:-2");
  const command=maintenanceCommand("sp_UpdateEstimateLineItem",{description:"Labor",quantity:1,unitPrice:"3.25"},{estimateId:9,lineNumber:-2},{userId:91});
  expect(command.values).toEqual([9,-2,"Labor",1,"3.25",91]);expect(command.recordId).toBe(-2);expect(command.signedResult).toBe(true);
 });
 it("keeps private editor reads within reviewed employee scopes",()=>{
  expect(()=>scopeForRole("Technician","maintenance")).toThrow(expect.objectContaining({status:403}));
  expect(()=>scopeForRole("Service Advisor","catalog-maintenance")).toThrow(expect.objectContaining({status:403}));
  expect(scopeForRole("Service Advisor","maintenance")).toBe("shop");
 });
});

describe("reviewed database error guidance",()=>{
 it.each([[54001,"SCHEDULE_CONFLICT"],[54004,"INSUFFICIENT_STOCK"],[54007,"FINANCIAL_TOTAL"],[1062,"DUPLICATE_RECORD"]] as const)("publishes safe guidance for %s",(errno,reason)=>{
  const error=workflowDatabaseError({errno,message:"private SQL diagnostic"},true);
  expect(error.reason).toBe(reason);expect(new ActionError(error.status,error.code,error.reason).message).not.toContain("private SQL");
 });
 it("does not render arbitrary server text or inherited keys",()=>{
  for(const reason of ["private SQL diagnostic","constructor","__proto__"])expect(new ActionError(409,"WORKFLOW_CONFLICT",reason).message).toBe("The record or workflow conditions changed. Refresh before trying again.");
 });
});
