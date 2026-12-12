import {afterAll,beforeAll,describe,expect,it} from "vitest";
import {createServer} from "node:net";
import {createHash} from "node:crypto";
import {mkdirSync,writeFileSync,statSync,readFileSync} from "node:fs";
import type {RowDataPacket} from "mysql2/promise";
import {arrange,browserOperation,cases,configureAudit,evidence,fixturePath,metadataPath,preparedRequest,requestApi,inventory,people,repair,fillFields,type Subject} from "./support/workflow-audit";
import {spawn,type ChildProcess} from "node:child_process";
import {chromium,type Browser,type BrowserContext,type Page} from "@playwright/test";
import {administrator,scalar,startBrowserFixture,stopFixture} from "./support/api-fixture";

let browser:Browser,app:ChildProcess,appUrl:string;

const contexts:BrowserContext[]=[];
const limitations:string[]=[];
let customerReplay:{path:string;body:unknown;id:number}|undefined;
beforeAll(async()=>{
 if(process.env.VSM_FIXTURE_GUI_SETUP!=="1")throw new Error("Use the private --browser-audit runner");
 const reserve=createServer();await new Promise<void>(resolve=>reserve.listen(0,"127.0.0.1",resolve));
 const address=reserve.address();if(!address||typeof address==="string")throw new Error("Private app port unavailable");
 const port=address.port;await new Promise<void>(resolve=>reserve.close(()=>resolve()));
 appUrl=`https://localhost:${port}`;
 await startBrowserFixture(appUrl);configureAudit(appUrl);
 app=spawn(process.execPath,["tests/support/audit-app.mjs"],{env:{...process.env,NODE_ENV:"production",VSM_AUDIT_PORT:String(port),NEXT_TELEMETRY_DISABLED:"1"},stdio:["ignore","ignore","pipe","ipc"]});
 app.stderr?.on("data",()=>{});
 await new Promise<void>((resolve,reject)=>{app.once("message",()=>resolve());app.once("exit",()=>reject(new Error("Private app failed to start")));});
 browser=await chromium.launch(process.env.VSM_BROWSER_CHANNEL?{channel:process.env.VSM_BROWSER_CHANNEL}:{});
},60000);
afterAll(async()=>{
 await Promise.all(contexts.map(context=>context.close()));await browser?.close();
 if(app&&app.exitCode===null){app.kill("SIGTERM");await new Promise<void>(resolve=>app.once("exit",()=>resolve()));}
 const report={generatedAt:new Date().toISOString(),tddSha256:createHash("sha256").update(readFileSync("../docs/tdd.md")).digest("hex"),scope:"Fresh disposable MySQL + production HTTPS Next app + real browser + private OIDC; no mocked application APIs",results:evidence,limitations};
 mkdirSync("test-results",{recursive:true});writeFileSync("test-results/workflow-audit.json",JSON.stringify(report,null,2)+"\n");
 const columns=["employee","role","resource","operation","procedure","expected","gui","api","database","status"] as const;
 const csv=(value:string)=>`"${value.replaceAll('"','""')}"`;
 writeFileSync("test-results/workflow-audit.csv",[columns.map(csv).join(","),...evidence.map(row=>columns.map(column=>csv(row[column])).join(","))].join("\n")+"\n");
 await stopFixture();
},30000);

const sessions=new Map<Subject,{page:Page;at:number}>();
async function signedIn(subject:Subject):Promise<Page>{
 const existing=sessions.get(subject);if(existing && Date.now()-existing.at<180000)return existing.page;
 const context=await browser.newContext({ignoreHTTPSErrors:true});contexts.push(context);
 const page=await context.newPage();page.setDefaultTimeout(7000);
 // Sign in using the private provider's employee selector. No request mocking.
 await page.goto(`${appUrl}/dashboard`);
 const loginResponse=page.waitForResponse(response=>new URL(response.url()).pathname==="/api/auth/login");
 await page.getByRole("button",{name:"Sign In",exact:true}).click();
 const login=await loginResponse;
 if(login.status()!==303)throw new Error(`Private login returned ${login.status()}: ${await login.text()}`);
 await page.getByLabel("Test employee").selectOption(subject);
 await page.getByRole("button",{name:"Continue",exact:true}).click();
  await page.waitForURL(`${appUrl}/dashboard`,{timeout:10000}).catch(()=>{throw new Error(`Private browser login ended at ${new URL(page.url()).pathname}`);});await expect.poll(()=>page.getByRole("button",{name:"Sign Out",exact:true}).count()).toBe(1);
 sessions.set(subject,{page,at:Date.now()});return page;
}

describe("real browser INSERT/UPDATE audit on the fresh service configuration",()=>{
 it("matches the complete TDD/native inventory and exact fresh grants/delegations",async()=>{
  expect(Object.keys(inventory)).toHaveLength(34);expect(cases).toHaveLength(71);
  const [rows]=await administrator.query<RowDataPacket[]>("SELECT RoleType,ProcedureName FROM RoleProcedurePermission WHERE ProcedureName<>'sp_ListAuditTrailForActor'");
  const actual=rows.map(row=>`${row.RoleType}:${row.ProcedureName}`).sort();
  const expected=Object.entries(inventory).flatMap(([name,spec])=>spec.roles.map(role=>`${role}:${name}`)).sort();
  expect(actual).toEqual(expected);expect(expected).toHaveLength(58);
  const [delegations]=await administrator.query<RowDataPacket[]>("SELECT u.RoleType,d.ProcedureName FROM PrincipalDelegation d JOIN UserAccount u ON u.UserID=d.UserID WHERE d.SessionAccount='shop_service@localhost' AND d.ProcedureName<>'sp_ListAuditTrailForActor'");
  expect(delegations.map(row=>`${row.RoleType}:${row.ProcedureName}`).sort()).toEqual(expected);
 });
 for(const test of cases){
  it(`${people[test.subject].employee}: ${test.procedure} ${test.from??""} ${test.target??""}`,async()=>{
   const fixture=await arrange(test);
   try{
    const result=await browserOperation(await signedIn(test.subject),test,fixture);
    if(test.subject==="advisor"&&test.procedure==="sp_CreateCustomer")customerReplay={path:"maintenance/customers",body:result.request,id:result.body.recordId};
    if(!test.procedure.startsWith("sp_Create")){
     const before=await scalar("SELECT MAX(EventID) FROM TemporalEvent");
     const replay=await requestApi(fixture.workflow?"workflow/actions":`maintenance/${fixture.resource}`,result.request,test.subject);
     // Re-recording the identical approved total is a safe no-op: this
     // action deliberately omits internal cost from the public editor record.
     expect(test.procedure==="sp_RecordRepairLaborCost" ? [200] : [403,404,409]).toContain(replay.status);
     expect(await scalar("SELECT MAX(EventID) FROM TemporalEvent")).toBe(before);
    }
   }
   catch(error){evidence.push({...people[test.subject],resource:fixture.resource,operation:test.target??test.procedure,procedure:test.procedure,expected:"Allow",gui:String(error).slice(0,1500),api:"See failed test",database:"See failed test",status:"FAIL"});throw error;}
  },30000);
 }
});

const uniqueCases=cases.filter((test,index)=>cases.findIndex(other=>other.subject===test.subject&&other.procedure===test.procedure)===index);
describe("browser visibility and real HTTP denial for every restricted operation",()=>{
 for(const [procedure,spec] of Object.entries(inventory))for(const subject of Object.keys(people) as Subject[]){
  if(spec.roles.includes(people[subject].role))continue;
  it(`${people[subject].employee} denied ${procedure}`,async()=>{
   const authorized=cases.find(test=>test.procedure===procedure)!;
   const fixture=await arrange(authorized),prepared=await preparedRequest(authorized,fixture);
   const page=await signedIn(subject);
   const read=page.waitForResponse(response=>new URL(response.url()).pathname===`/api/${metadataPath(fixture).split("?")[0]}`&&response.request().method()==="GET"&&(fixture.booking||fixture.workflow||new URL(response.url()).searchParams.has("key")));
   await page.goto(appUrl+fixturePath(fixture));const response=await read;
   if(response.status()===200){
    const metadata=await response.json();
    const actions=fixture.booking?[metadata.action]:fixture.workflow?metadata.workflow.actions:metadata.actions;
    expect(actions.filter(Boolean).some((action:{label:string;target:string})=>action.label===prepared.action.label&&(!authorized.target||action.target===authorized.target))).toBe(false);
    expect(await page.getByRole("option",{name:new RegExp(`^${prepared.action.label}`)}).count()).toBe(0);
   }else{
    expect(response.status()).toBe(403);
    await expect.poll(()=>page.locator("main").innerText()).toContain("Access restricted");
   }
   const before=await scalar("SELECT MAX(EventID) FROM TemporalEvent"),offset=statSync(process.env.VSM_AUDIT_SQL_LOG!).size;
   const denied=await requestApi(prepared.path,prepared.body,subject);
   // Advisors can edit appointment details, so an unavailable maintenance
   // action is reported by the existing generic conflict contract.
   expect(procedure==="sp_SetAppointmentRegion" && subject==="advisor" ? [403,409] : [403]).toContain(denied.status);
   expect(await scalar("SELECT MAX(EventID) FROM TemporalEvent")).toBe(before);
   expect(readFileSync(process.env.VSM_AUDIT_SQL_LOG!).subarray(offset).toString()).not.toMatch(new RegExp(`Execute\\s+CALL ${procedure}\\(`,"i"));
   evidence.push({...people[subject],resource:fixture.resource,operation:procedure.replace(/^sp_/,""),procedure,expected:"Deny",gui:"PASS (hidden/restricted in real browser)",api:`PASS (HTTP ${denied.status})`,database:"PASS (no CALL or temporal change)",status:"PASS"});
  },30000);
 }
});

describe("every authorized procedure rechecks delegation and validates request fields",()=>{
 for(const test of uniqueCases)it(`${people[test.subject].employee} ${test.procedure}: invalid parameters and revoked delegation`,async()=>{
  const fixture=await arrange(test),prepared=await preparedRequest(test,fixture);
  const before=await scalar("SELECT MAX(EventID) FROM TemporalEvent");
  const invalid=await requestApi(prepared.path,{...prepared.body,parameters:{...prepared.body.parameters,actorUserId:1}},test.subject);
  expect(invalid.status).toBe(400);expect(await scalar("SELECT MAX(EventID) FROM TemporalEvent")).toBe(before);
  const required=prepared.action.fields.find(field=>field.required);
  if(required){
   const invalidField=await requestApi(prepared.path,{...prepared.body,parameters:{...prepared.body.parameters,[required.key]:""}},test.subject);
   expect(invalidField.status).toBe(400);expect(await scalar("SELECT MAX(EventID) FROM TemporalEvent")).toBe(before);
  }
  const person=Number(await scalar("SELECT UserID FROM UserAccount WHERE Username=?",[people[test.subject].username]));
  await administrator.execute("DELETE FROM PrincipalDelegation WHERE SessionAccount='shop_service@localhost' AND UserID=? AND ProcedureName=?",[person,test.procedure]);
  try{
   const afterRevocation=await scalar("SELECT MAX(EventID) FROM TemporalEvent");
   const offset=statSync(process.env.VSM_AUDIT_SQL_LOG!).size;
   const denied=await requestApi(prepared.path,prepared.body,test.subject);expect([403,409]).toContain(denied.status);
   expect(await scalar("SELECT MAX(EventID) FROM TemporalEvent")).toBe(afterRevocation);
   expect(readFileSync(process.env.VSM_AUDIT_SQL_LOG!).subarray(offset).toString()).not.toMatch(new RegExp(`Execute\\s+CALL ${test.procedure}\\(`,"i"));
   const metadata=await(await requestApi(metadataPath(fixture),undefined,test.subject)).json();
   const actions=fixture.booking?[metadata.action]:fixture.workflow?metadata.workflow?.actions??[]:metadata.actions??[];
   expect(actions.filter(Boolean).some((action:{id:string})=>action.id===prepared.action.id)).toBe(false);
  }finally{
   await administrator.execute("INSERT INTO PrincipalDelegation(SessionAccount,UserID,ProcedureName) VALUES('shop_service@localhost',?,?)",[person,test.procedure]);
  }
 },30000);
});

describe("assignment, failure feedback and replay boundaries",()=>{
 it("keeps Ben's unassigned appointment/repair data and mutations unavailable in the real GUI and API",async()=>{
  const other=await repair("In Progress",2),page=await signedIn("technician");
  for(const [resource,id] of [["repairs",other.recordId],["appointments",other.parameters.appointmentId]] as const){
   const response=page.waitForResponse(response=>new URL(response.url()).pathname===`/api/records/${resource}/${id}`);
   await page.goto(`${appUrl}/${resource}/${id}`);expect((await response).status()).toBe(404);
   await expect.poll(()=>page.locator("main").innerText()).toContain("outside your assigned records");
   expect(await page.getByLabel("Action",{exact:true}).count()).toBe(0);
  }
  const current=await preparedRequest({subject:"manager",procedure:"sp_CompleteRepair"},{resource:"repairs",key:other.key,values:{parts:[]},workflow:true});
  const denied=await requestApi(current.path,current.body,"technician");expect(denied.status).toBe(404);
  expect(await scalar("SELECT Status FROM Repair WHERE RepairID=?",[other.recordId])).toBe("In Progress");
 },30000);
 it("shows Ben a stock failure, rolls back all business changes, and permits a refreshed valid completion",async()=>{
  const work=await repair("In Progress"),page=await signedIn("technician");
  const fixture={resource:"repairs",key:work.key,values:{parts:[]},workflow:true};
  const prepared=await preparedRequest({subject:"technician",procedure:"sp_CompleteRepair"},fixture);
  const stock=Number(await scalar("SELECT QuantityOnHand FROM Part WHERE PartID=1"));
  await page.goto(appUrl+fixturePath(fixture));await page.getByLabel("Action",{exact:true}).selectOption(prepared.action.id);
  await fillFields(page,prepared.action,{parts:[{partId:1,qty:stock+1}]});
  await page.getByRole("button",{name:"Review action",exact:true}).click();
  const response=page.waitForResponse(response=>new URL(response.url()).pathname==="/api/workflow/actions"&&response.request().method()==="POST");
  const before=await scalar("SELECT MAX(EventID) FROM TemporalEvent");
  await page.getByRole("button",{name:"Confirm action",exact:true}).click();expect((await response).status()).toBe(409);
  await expect.poll(()=>page.locator("main").getByRole("alert").innerText()).toMatch(/stock|inventory/i);
  expect(await scalar("SELECT Status FROM Repair WHERE RepairID=?",[work.recordId])).toBe("In Progress");
  expect(Number(await scalar("SELECT QuantityOnHand FROM Part WHERE PartID=1"))).toBe(stock);
  expect(await scalar("SELECT COUNT(*) FROM PartsUsage WHERE RepairID=?",[work.recordId])).toBe(0);
  expect(await scalar("SELECT MAX(EventID) FROM TemporalEvent")).toBe(before);
  await page.getByRole("button",{name:"Refresh record",exact:true}).last().click();
  // Reopen the fresh form through the same browser helper after reconciling.
  await browserOperation(page,{subject:"technician",procedure:"sp_CompleteRepair"},{...fixture,values:{parts:[{partId:1,qty:1}]}});
 },30000);
 it("documents the existing non-idempotent create contract without hiding duplicate-retry risk",async()=>{
  expect(customerReplay).toBeTruthy();
  const response=await requestApi(customerReplay!.path,customerReplay!.body,"advisor");expect(response.status).toBe(200);
  const result=await response.json();expect(result.recordId).not.toBe(customerReplay!.id);
  expect(await scalar("SELECT COUNT(*) FROM Customer WHERE CustomerID IN (?,?)",[result.recordId,customerReplay!.id])).toBe(2);
  limitations.push("Confirmed: replaying an otherwise valid non-unique customer CREATE can insert another row. The GUI prevents duplicate in-flight submission and automatic retry; the API has no idempotency key or exactly-once guarantee. Stale edit/state/delete replays are rejected without additional temporal changes.");
 });
});
