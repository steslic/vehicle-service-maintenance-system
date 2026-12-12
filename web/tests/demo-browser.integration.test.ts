import {afterAll,beforeAll,expect,it} from "vitest";
import {createServer} from "node:net";
import {spawn,type ChildProcess} from "node:child_process";
import {chromium,type Browser,type BrowserContext,type Page} from "@playwright/test";
import {administrator,scalar,startBrowserFixture,stopFixture} from "./support/api-fixture";
import type {Dashboard,Page as DataPage,Appointment} from "../src/lib/operational-contract";
import type {MaintenanceRecord,MaintenanceScreen} from "../src/lib/maintenance-contract";
import type {RecordAction} from "../src/lib/record-contract";

let browser:Browser,app:ChildProcess,origin:string,manager:Page;
const contexts:BrowserContext[]=[];
beforeAll(async()=>{
 const reserve=createServer();await new Promise<void>(resolve=>reserve.listen(0,"127.0.0.1",resolve));
 const address=reserve.address();if(!address||typeof address==="string")throw new Error("Private port unavailable");
 const port=address.port;await new Promise<void>(resolve=>reserve.close(()=>resolve()));
 origin=`https://localhost:${port}`;await startBrowserFixture(origin);
 app=spawn(process.execPath,["tests/support/audit-app.mjs"],{env:{...process.env,NODE_ENV:"production",VSM_AUDIT_PORT:String(port),NEXT_TELEMETRY_DISABLED:"1"},stdio:["ignore","ignore","pipe","ipc"]});
 app.stderr?.on("data",()=>{});
 await new Promise<void>((resolve,reject)=>{app.once("message",()=>resolve());app.once("exit",()=>reject(new Error("Private Next startup failed")));});
 browser=await chromium.launch(process.env.VSM_BROWSER_CHANNEL?{channel:process.env.VSM_BROWSER_CHANNEL}:{});
 manager=await login("manager");
},60000);
afterAll(async()=>{
 await Promise.all(contexts.map(c=>c.close()));await browser?.close();
 if(app&&app.exitCode===null){app.kill("SIGTERM");await new Promise<void>(resolve=>app.once("exit",()=>resolve()));}
 await stopFixture();
},30000);
async function login(subject:string){
 const context=await browser.newContext({ignoreHTTPSErrors:true});contexts.push(context);
 const page=await context.newPage();page.setDefaultTimeout(10000);
 await page.goto(origin+"/dashboard");await page.getByRole("button",{name:"Sign In",exact:true}).click();
 await page.getByLabel("Test employee").selectOption(subject);await page.getByRole("button",{name:"Continue",exact:true}).click();
 await page.waitForURL(origin+"/dashboard");await page.getByRole("button",{name:"Sign Out",exact:true}).waitFor();
 expect((await (await context.request.get(origin+"/api/auth/session")).json()).authenticated).toBe(true);
 return page;
}
async function get<T>(page:Page,path:string):Promise<T>{const r=await page.request.get(origin+"/api/"+path);expect(r.status()).toBe(200);return r.json();}

it("shows nonzero daily metrics and each existing metric link reconciles to its filtered API",async()=>{
 const data=await get<Dashboard>(manager,"dashboard");
 expect(data.daily.appointmentsScheduled).toBe(10);expect(data.daily.repairsDated).toBe(8);
 expect(data.daily.repairsCompleted).toBeGreaterThanOrEqual(8);expect(Number(data.daily.revenue)).toBeGreaterThan(0);expect(data.lowInventoryParts).toBe(10);
 const cases=[
  ["Scheduled appointments","appointments",data.daily.appointmentsScheduled],
  ["Daily repairs","repairs",data.daily.repairsDated],
  ["Completed repairs","repairs",data.daily.repairsCompleted],
  ["Daily revenue","invoices",4],["Low-inventory parts","parts",10],
 ] as const;
 for(const [label,resource,total] of cases){
  await manager.goto(origin+"/dashboard");
  const card=manager.getByRole("link").filter({has:manager.getByRole("heading",{name:label,exact:true})});
  const loaded=manager.waitForResponse(r=>new URL(r.url()).pathname===`/api/${resource}`);
  await card.click();const response=await loaded;expect(response.status()).toBe(200);
  const result=await response.json();expect(result.total).toBe(total);
  const query=new URL(response.url()).searchParams;
  if(resource!=="parts")expect(query.get("date")).toBe(data.date);
  if(resource==="invoices"){expect(query.get("status")).toBe("Finalized");expect(result.records.reduce((n:number,r:{totalAmount:string})=>n+Number(r.totalAmount),0)).toBeCloseTo(Number(data.daily.revenue));}
  if(label==="Completed repairs")expect(query.get("dateField")).toBe("completion");
 }
},60000);

it("filters real data and fetches further server pages only as the viewport scrolls",async()=>{
 const pages:{page:number;size:number;ids:number[]}[]=[];
 manager.on("response",async response=>{
  const url=new URL(response.url());if(url.pathname!=="/api/appointments"||url.searchParams.has("date"))return;
  const body=await response.json().catch(()=>null) as DataPage<Appointment>|null;
  if(body?.records)pages.push({page:body.page,size:body.pageSize,ids:body.records.map(r=>r.appointmentId)});
 });
 await manager.goto(origin+"/appointments");
 await expect.poll(()=>pages.length).toBeGreaterThan(0);
 expect(pages.every(p=>p.size<240&&p.ids.length<=p.size)).toBe(true);
 const firstPages=new Set(pages.map(p=>p.page));
 await manager.locator('[data-grid-viewport="appointments"]').evaluate(element=>{element.scrollTop=element.scrollHeight/2;});
 await expect.poll(()=>pages.some(p=>!firstPages.has(p.page))).toBe(true);
 const seen=new Map<number,number[]>();for(const p of pages)seen.set(p.page,p.ids);
 const all=[...seen.values()].flat();expect(new Set(all).size).toBe(all.length);expect(all.length).toBeLessThan(240);
 const today=new Date().toISOString().slice(0,10);
 const filtered=await get<DataPage<Appointment>>(manager,`appointments?date=${today}&status=Scheduled&pageSize=2`);
 expect(filtered.total).toBe(6);expect(filtered.records).toHaveLength(2);
 expect(filtered.records.every(r=>r.status==="Scheduled"&&r.appointmentDateTime.startsWith(today))).toBe(true);
 expect(Number(await scalar("SELECT COUNT(*) FROM ServiceAppointment"))).toBe(240);
},30000);

it("shows every seeded estimate status, paginated records, and the selected quote's lines",async()=>{
 expect(Number(await scalar("SELECT COUNT(*) FROM TemporalEvent WHERE EntityType IN ('RepairEstimate','EstimateLineItem')"))).toBe(0);
 const records:MaintenanceRecord[]=[];
 for(let page=1;page<=4;page++){
  const result=await get<DataPage<MaintenanceRecord>>(manager,`maintenance/estimates?page=${page}&pageSize=10`);
  expect(result.total).toBe(36);records.push(...result.records);
 }
 expect(new Set(records.map(record=>record.estimateId)).size).toBe(36);
 for(const [status,count] of [["Draft",7],["Pending Approval",7],["Approved",6],["Rejected",4],["Expired",2],["Finalized",10]] as const){
  expect(records.filter(record=>record.status===status)).toHaveLength(count);
 }
 await manager.goto(origin+"/estimates");
 await manager.getByLabel("Search records").fill("Pending Approval");
 const searched=manager.waitForResponse(r=>new URL(r.url()).pathname==="/api/maintenance/estimates"&&new URL(r.url()).searchParams.get("q")==="Pending Approval");
 await manager.getByRole("button",{name:"Apply search",exact:true}).click();
 expect((await(await searched).json()).total).toBe(7);
 await manager.getByRole("link",{name:"Open #1006",exact:true}).click();
 await manager.getByRole("heading",{name:"Record #1006",exact:true}).waitFor();
 const quote=await get<MaintenanceScreen>(manager,"maintenance/estimates?key=1006");
 const lines=await get<DataPage<MaintenanceRecord>>(manager,"maintenance/estimate-lines?parentId=1006");
 expect(lines.total).toBe(4);
 expect(lines.records.every(line=>line.estimateId===1006)).toBe(true);
 expect(lines.records.some(line=>line.quantity===2&&String(line.description).includes("brake rotor"))).toBe(true);
 expect(lines.records.reduce((sum,line)=>sum+Number(line.lineTotal),0)).toBeCloseTo(Number(quote.record!.totalAmount));
 const loaded=manager.waitForResponse(r=>new URL(r.url()).pathname==="/api/maintenance/estimate-lines"&&new URL(r.url()).searchParams.get("parentId")==="1006");
 await manager.getByRole("link",{name:"View and edit lines",exact:true}).click();
 expect((await loaded).status()).toBe(200);
 await manager.getByText("Front brake rotor (Demo)",{exact:true}).waitFor();
 await manager.getByRole("link",{name:"Open #1006 / 3",exact:true}).click();
 await manager.getByRole("heading",{name:"Record #1006:3",exact:true}).waitFor();
 const technician=await login("technician");
 expect((await technician.request.get(origin+"/api/maintenance/estimates")).status()).toBe(403);
},60000);

it("demonstrates seeded quote workflows with role checks and financial protection",async()=>{
 const advisor=await login("advisor");
 const pending=await get<MaintenanceScreen>(manager,"maintenance/estimates?key=1006");
 const decision=pending.actions.find(action=>action.target==="Approved")!;expect(decision).toBeTruthy();
 const advisorView=await get<MaintenanceScreen>(advisor,"maintenance/estimates?key=1006");
 expect(advisorView.actions.some(action=>["Approved","Rejected"].includes(action.target))).toBe(false);
 const denied=await advisor.request.post(origin+"/api/maintenance/estimates",{headers:{Origin:origin},data:{key:"1006",actionId:decision.id,parameters:{}}});
 expect(denied.status()).toBe(403);

 async function transition(page:Page,id:number,target:string){
  const screen=await get<MaintenanceScreen>(page,`maintenance/estimates?key=${id}`);
  const action=screen.actions.find(action=>action.target===target)!;expect(action).toBeTruthy();
  await page.goto(`${origin}/estimates?key=${id}`);
  await page.getByLabel("Action",{exact:true}).selectOption(action.id);
  const saved=page.waitForResponse(r=>new URL(r.url()).pathname==="/api/maintenance/estimates"&&r.request().method()==="POST");
  await page.getByRole("button",{name:action.confirmation?"Review action":"Apply action",exact:true}).click();
  if(action.confirmation)await page.getByRole("button",{name:"Confirm action",exact:true}).click();
  expect((await saved).status()).toBe(200);
  expect(await scalar("SELECT Status FROM RepairEstimate WHERE EstimateID=?",[id])).toBe(target);
 }
 await transition(advisor,1000,"Pending Approval");
 await transition(manager,1000,"Approved");
 await transition(advisor,1000,"Finalized");
 await transition(manager,1007,"Rejected");
 await transition(advisor,1008,"Expired");
 await transition(advisor,1012,"Finalized");
 for(const id of [1000,1013,1018,1022,1024]){
  const line=await get<MaintenanceScreen>(manager,`maintenance/estimate-lines?key=${id}:1`);
  expect(line.actions).toEqual([]);
  const header=await get<MaintenanceScreen>(manager,`maintenance/estimates?key=${id}`);
  expect(header.actions.flatMap(action=>action.fields).some(field=>field.key==="totalAmount")).toBe(false);
 }
 expect(Number(await scalar("SELECT COUNT(*) FROM RepairEstimateHistory WHERE EstimateID=1000 AND HistoryVersion=1 AND HistoryOrigin='Snapshot' AND HistoryValidFrom IS NULL AND HistoryUserID IS NULL"))).toBe(1);
 expect(Number(await scalar("SELECT COUNT(*) FROM TemporalEvent WHERE EntityType='RepairEstimate' AND JSON_EXTRACT(RecordIdentifier,'$.EstimateID')=1000 AND ResponsibleUserID IN (1,2)"))).toBe(3);
},60000);

it("uses Manager metadata forms to correct generated records and records attributed temporal changes",async()=>{
 for(const [resource,label,values] of [
  ["appointments","Record service region",{regionId:20,reason:"Fictional demo browser geography correction"}],
  ["repairs","Record internal labor expense",{actualLaborCost:"27.75",reason:"Fictional demo browser labor correction"}],
 ] as const){
  const screen=await get<MaintenanceScreen>(manager,`maintenance/${resource}?key=1000`);
  const action=screen.actions.find(a=>a.label===label) as RecordAction;expect(action).toBeTruthy();
  await manager.goto(`${origin}/${resource}?view=records&key=1000`);
  await manager.getByLabel("Action",{exact:true}).selectOption(action.id);
  for(const field of action.fields){const value=values[field.key as keyof typeof values];
   if(field.kind==="record"){await manager.locator(`#workflow-${field.key}-search`).fill(String(value));await manager.locator(`#workflow-${field.key}`).selectOption(String(value));}
   else await manager.locator(`#workflow-${field.key}`).fill(String(value));
  }
  await manager.getByRole("button",{name:"Review action",exact:true}).click();
  const saved=manager.waitForResponse(r=>new URL(r.url()).pathname===`/api/maintenance/${resource}`&&r.request().method()==="POST");
  await manager.getByRole("button",{name:"Confirm action",exact:true}).click();expect((await saved).status()).toBe(200);
 }
 expect(await scalar("SELECT ActualLaborCost FROM Repair WHERE RepairID=1000")).toBe("27.75");
 expect(await scalar("SELECT RegionID FROM ServiceAppointment WHERE AppointmentID=1000")).toBe(20);
 expect(Number(await scalar("SELECT COUNT(*) FROM TemporalEvent WHERE JSON_EXTRACT(RecordIdentifier,'$.RepairID')=1000 AND ResponsibleUserID=1 AND Reason='Fictional demo browser labor correction'"))).toBe(1);
 const trail=await get<{records:unknown[]}>(manager,"audit-trail?entityType=Repair&recordId=1000");expect(trail.records.length).toBeGreaterThan(0);
 expect(JSON.stringify(trail)).toContain("27.75");
 await manager.goto(origin+"/audit-trail?entityType=Repair&recordId=1000");
 await manager.locator("summary").filter({hasText:/View event/}).first().click();
 await manager.getByText("27.75",{exact:true}).first().waitFor();
},30000);

it("keeps Advisor costs/history protected and Technician lists assigned to Ben",async()=>{
 for(const subject of ["advisor","technician"]){
  const page=await login(subject);
  expect((await page.request.get(origin+"/api/audit-trail?entityType=Repair&recordId=1000")).status()).toBe(403);
  expect((await page.request.get(origin+"/api/history?entityType=Repair&recordId=1000")).status()).toBe(403);
  const result=await get<DataPage<{technicianId:number}>>(page,"repairs?pageSize=10");
  expect(JSON.stringify(result)).not.toMatch(/actualLaborCost|ActualLaborCost/);
  if(subject==="technician"){
   expect((await page.request.get(origin+"/api/dashboard")).status()).toBe(403);
   expect((await page.request.get(origin+"/api/invoices")).status()).toBe(403);
   expect(result.records.every(r=>r.technicianId===1)).toBe(true);
  }else{
   const screen=await get<MaintenanceScreen>(page,"maintenance/repairs?key=1000");
   expect(screen.actions.some(a=>a.label==="Record internal labor expense")).toBe(false);
  }
 }
},30000);

it("creates a repair from live indicator dropdown labels and stores the selected exact value",async()=>{
 const original=await scalar("SELECT Description FROM IndicatorValue WHERE IndicatorName='repair_type' AND ValueCode='Diagnostic'");
 await administrator.execute("UPDATE IndicatorValue SET Description=? WHERE IndicatorName='repair_type' AND ValueCode='Diagnostic'",["Diagnostic inspection"]);
 try{
  const screen=await get<MaintenanceScreen>(manager,"maintenance/repairs?key=new");
  const create=screen.actions.find(action=>action.fields.some(field=>field.key==="repairType"))!;
  const field=create.fields.find(field=>field.key==="repairType")!;
  expect(field.kind).toBe("choice");
  expect(field.options).toContainEqual({value:"Diagnostic",label:"Diagnostic inspection"});
  await manager.goto(origin+"/repairs?view=records&key=new");
  await manager.getByLabel("Action",{exact:true}).selectOption(create.id);
  const select=manager.getByLabel("Repair type (required)",{exact:true});
  expect(await select.evaluate(element=>element.tagName)).toBe("SELECT");
  expect(await select.locator("option").allTextContents()).toEqual(["Select repair type",...field.options!.map(option=>option.label)]);
  await manager.locator("#workflow-appointmentId-search").fill("1112");
  await manager.locator('#workflow-appointmentId option[value="1112"]').waitFor({state:"attached"});
  await manager.locator("#workflow-appointmentId").selectOption("1112");
  const when=String(await scalar("SELECT DATE_FORMAT(AppointmentDateTime,'%Y-%m-%dT%H:%i') FROM ServiceAppointment WHERE AppointmentID=1112"));
  await manager.locator("#workflow-repairDateTime").fill(when);
  await select.selectOption({label:"Diagnostic inspection"});
  await manager.locator("#workflow-repairDescription").fill("Fictional dropdown regression repair");
  await manager.locator("#workflow-laborHours").fill("1.25");
  await manager.getByRole("button",{name:"Review action",exact:true}).click();
  const saved=manager.waitForResponse(response=>new URL(response.url()).pathname==="/api/maintenance/repairs"&&response.request().method()==="POST");
  await manager.getByRole("button",{name:"Confirm action",exact:true}).click();
  const response=await saved;expect(response.status()).toBe(200);
  expect(response.request().postDataJSON().parameters.repairType).toBe("Diagnostic");
  const result=await response.json();
  expect(await scalar("SELECT RepairType FROM Repair WHERE RepairID=?",[result.recordId])).toBe("Diagnostic");
  const edited=await get<MaintenanceScreen>(manager,`maintenance/repairs?key=${result.recordId}`);
  const edit=edited.actions.find(action=>action.fields.some(field=>field.key==="repairType"))!;
  await manager.goto(`${origin}/repairs?view=records&key=${result.recordId}`);
  await manager.getByLabel("Action",{exact:true}).selectOption(edit.id);
  await expect.poll(()=>manager.getByLabel("Repair type (required)",{exact:true}).inputValue()).toBe("Diagnostic");
 }finally{
  await administrator.execute("UPDATE IndicatorValue SET Description=? WHERE IndicatorName='repair_type' AND ValueCode='Diagnostic'",[original]);
 }
},45000);

it("shows the part name beside Part ID on a real usage row using metadata grid controls",async()=>{
 const screen=await get<MaintenanceScreen>(manager,"maintenance/parts-usage?key=new");
 expect(screen.fields.map(field=>field.key).slice(2,4)).toEqual(["partId","partName"]);
 await manager.goto(origin+"/manage/parts-usage");
 await manager.getByRole("columnheader",{name:"Part name",exact:true}).waitFor();
 await expect.poll(()=>manager.locator("tbody tr").first().locator("td").nth(3).innerText()).toBe("Oil Filter");
 const cells=await manager.locator("tbody tr").first().locator("td").allInnerTexts();
 expect(cells[0]).toBe("1");expect(cells[2]).toBe("1");
 const sorted=manager.waitForResponse(response=>new URL(response.url()).pathname==="/api/maintenance/parts-usage"&&new URL(response.url()).searchParams.get("sort")==="partName");
 await manager.getByRole("columnheader",{name:"Part name",exact:true}).getByRole("link").click();
 expect((await sorted).status()).toBe(200);
 const next=manager.waitForResponse(response=>new URL(response.url()).pathname==="/api/maintenance/parts-usage"&&new URL(response.url()).searchParams.get("page")==="2");
 await manager.getByRole("link",{name:"Next",exact:true}).click();
 expect((await next).status()).toBe(200);expect(new URL(manager.url()).searchParams.get("sort")).toBe("partName");
 await manager.getByLabel("Search records").fill("Oil Filter");
 const searched=manager.waitForResponse(response=>new URL(response.url()).pathname==="/api/maintenance/parts-usage"&&new URL(response.url()).searchParams.get("q")==="Oil Filter");
 await manager.getByRole("button",{name:"Apply search",exact:true}).click();
 const filtered=await(await searched).json();expect(filtered.total).toBeGreaterThan(0);
 expect(filtered.records.every((row:{partName:string})=>row.partName.includes("Oil Filter"))).toBe(true);
 expect(new URL(manager.url()).searchParams.get("sort")).toBe("partName");
 console.log('Verified Parts usage: row #1, Part ID 1, Part name "Oil Filter"; grid sort, page and search passed.');
},45000);

it("shows current actor names and UserIDs on the metadata-driven operational audit screen",async()=>{
 const id=Number(await scalar("SELECT MIN(AuditLogID) FROM AuditLog WHERE UserID=2"));
 const name=String(await scalar("SELECT Name FROM UserAccount WHERE UserID=2"));
 await manager.goto(`${origin}/audit?auditId=${id}`);
 await manager.getByRole("columnheader",{name:/Who \(current name \/ UserID\)/}).waitFor();
 await manager.getByRole("cell",{name:`${name} · User #2`,exact:true}).waitFor();
 await manager.getByText(/Names come from current user records and may have changed since the event/).waitFor();
 const result=await get<{records:{actor:{userId:number;currentName:string}}[]}>(manager,`audit?auditId=${id}`);
 expect(result.records[0].actor).toEqual({userId:2,currentName:name});
},30000);
