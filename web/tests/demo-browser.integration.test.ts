import {afterAll,beforeAll,expect,it} from "vitest";
import {createServer} from "node:net";
import {spawn,type ChildProcess} from "node:child_process";
import {chromium,type Browser,type BrowserContext,type Page} from "@playwright/test";
import {scalar,startBrowserFixture,stopFixture} from "./support/api-fixture";
import type {Dashboard,Page as DataPage,Appointment} from "../src/lib/operational-contract";
import type {MaintenanceScreen} from "../src/lib/maintenance-contract";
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
