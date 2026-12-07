import {beforeEach,describe,expect,it,vi} from "vitest";
import {renderToStaticMarkup} from "react-dom/server";
import type {GuiPermissions} from "../src/lib/gui-permissions";
import {OperationsNav} from "../src/components/operations-nav";
import {MaintenanceApp} from "../src/components/maintenance-app";
import {OperationalApp} from "../src/components/operational-app";
import {RecordDetailApp} from "../src/components/record-detail";
import EstimatesPage from "../src/app/estimates/page";
import {fixtureGuiCatalog} from "./support/gui-fixtures";

const state=vi.hoisted(()=>({authenticated:true,permissions:undefined as GuiPermissions|undefined,data:undefined as unknown,query:""}));
vi.mock("../src/components/access-provider",()=>({useAccessSession:()=>({...state,generation:1,expire:vi.fn()})}));
vi.mock("../src/components/read-state",()=>({useProtectedRead:()=>({data:state.data}),ReadState:()=> <p>Unavailable</p>}));
vi.mock("next/navigation",()=>({useSearchParams:()=>new URLSearchParams(state.query),useRouter:()=>({push:vi.fn(),replace:vi.fn()})}));

function capabilities(role:string):GuiPermissions {
 const resources=role==="Technician" ? ["appointments","repairs","parts"] : ["dashboard","appointments","repairs","parts","invoices",...(role==="Manager" ? ["audit","history","audit-trail"]:[])];
 const visible=role==="Technician" ? ["vehicles","parts","appointments","repairs","parts-usage","service-history"]
  : ["customers","vehicles","technicians","parts","appointments","repairs","estimates","invoices","estimate-lines","invoice-lines","parts-usage","service-history","workload",...(role==="Manager"?["accounts"]:[])];
 return {resources,maintenance:Object.fromEntries(visible.map(resource=>[resource,{view:true,
  create:role!=="Technician" && !["accounts","service-history","workload","parts-usage"].includes(resource) && (role==="Manager" || !["parts","technicians"].includes(resource)),
  edit:role==="Manager",remove:role!=="Technician"&&["estimate-lines","invoice-lines"].includes(resource)}]))};
}
beforeEach(()=>{state.authenticated=true;state.permissions=undefined;state.data=undefined;state.query="";});
describe("permission-driven GUI controls",()=>{
 it.each(["Manager","Service Advisor","Technician"])("shows only authorized navigation for %s",role=>{
  state.permissions=capabilities(role);
  const html=renderToStaticMarkup(<OperationsNav view="dashboard"/>);
  for(const resource of ["dashboard","appointments","repairs","parts","invoices","audit","history","audit-trail"]){
   expect(html.includes(`href="/${resource}"`),`${role} ${resource}`).toBe(state.permissions.resources.includes(resource));
  }
  expect(html).toContain(role==="Technician" ? 'href="/manage/vehicles"':'href="/manage/customers"');
  expect(html).toContain('href="/manage/service-history"');
  expect(html).toContain('>Service history</a>');
  expect(html).not.toContain("Business records");
  const links=[...html.matchAll(/href="([^"]+)"/g)].map(match=>match[1]);
  expect(new Set(links).size).toBe(links.length);
  for(const resource of ["appointments","repairs","parts","estimates","invoices","estimate-lines","invoice-lines"]){
   expect(html).not.toContain(`href="/manage/${resource}"`);
  }
  for(const resource of ["customers","vehicles","technicians","estimates","parts-usage","workload","accounts"]){
   expect(links.includes(resource==="estimates" ? "/estimates" : `/manage/${resource}`),`${role} ${resource}`).toBe(state.permissions.maintenance[resource]?.view===true);
  }
  expect(html).not.toContain("/api/auth/callback");
  const active=renderToStaticMarkup(<OperationsNav view="maintenance" maintenanceResource="service-history"/>);
  expect(active.match(/<a\b[^>]*href="\/manage\/service-history"[^>]*>/)?.[0]).toContain('aria-current="page"');
  expect(active.match(/aria-current="page"/g)).toHaveLength(1);
  state.permissions.maintenance["service-history"].view=false;
  expect(renderToStaticMarkup(<OperationsNav view="dashboard"/>)).not.toContain('href="/manage/service-history"');
 });
 it("hides navigation while signed out or capabilities are unavailable",()=>{
  expect(renderToStaticMarkup(<OperationsNav view="dashboard"/>)).not.toContain("href=");
  state.permissions=capabilities("Manager");state.authenticated=false;
  expect(renderToStaticMarkup(<OperationsNav view="dashboard"/>)).not.toContain("href=");
 });
 it("uses actual capabilities rather than inferring access from a role or another resource",()=>{
  state.permissions={resources:[],maintenance:{vehicles:{view:true,create:false,edit:false,remove:false}}};
  const html=renderToStaticMarkup(<OperationsNav view="maintenance" maintenanceResource="vehicles"/>);
  expect([...html.matchAll(/href="([^"]+)"/g)].map(match=>match[1])).toEqual(["/manage/vehicles"]);
 });
 it.each(["estimate-lines","invoice-lines"])("highlights the financial parent for %s",resource=>{
  state.permissions=capabilities("Manager");
  const html=renderToStaticMarkup(<OperationsNav view="maintenance" maintenanceResource={resource}/>);
  expect(html.match(/<a\b[^>]*aria-current="page"[^>]*>/g)).toHaveLength(1);
  expect(html.match(/<a\b[^>]*aria-current="page"[^>]*>/)?.[0]).toContain(resource==="estimate-lines" ? '/estimates' : '/invoices');
 });
 it.each(["Manager","Service Advisor"])("renders Estimates in Service operations with its metadata workflows for %s",role=>{
  state.permissions=capabilities(role);state.query="key=7&q=brakes";
  state.data={resource:"estimates",title:"Repair estimates",key:"7",record:{estimateId:7},keyFields:["estimateId"],fields:[],actions:[{id:"a".repeat(64),label:"Submit estimate",target:"Pending Approval",targetLabel:"Pending approval",fields:[]}]};
  const html=renderToStaticMarkup(<EstimatesPage/>);
  expect(html).toContain("Service operations");
  expect(html).toContain("Repair estimates");
  expect(html).toContain('href="/estimates?q=brakes&amp;key=new"');
  expect(html).toContain("Submit estimate");
  expect(html).toContain('href="/manage/estimate-lines?parentId=7"');
  expect(html).not.toContain('href="/manage/estimates');
 });
 it.each(["Manager","Service Advisor","Technician"])("filters business resources and Create controls for %s",role=>{
  state.permissions=capabilities(role);
  state.data={title:"Parts",fields:[],keyFields:["partId"],actions:[]};
  const html=renderToStaticMarkup(<MaintenanceApp resource="parts"/>);
  expect(html).not.toContain('aria-label="Business records"');
  expect(html).toContain('href="/parts?view=records"');
  for(const resource of ["customers","vehicles","technicians","estimates","parts-usage","service-history","workload","accounts"]){
   expect(html.includes(`href="${resource==="estimates" ? "/estimates" : `/manage/${resource}`}"`),`${role} ${resource}`).toBe(state.permissions.maintenance[resource]?.view===true);
  }
  expect(html.includes('href="/parts?view=records&amp;key=new"')).toBe(role==="Manager");
 });
 it.each(["Manager","Service Advisor","Technician"])("opens shared record fields and preserves view state for %s",role=>{
  state.permissions=capabilities(role);state.query="view=records&key=17&q=filter&sort=partName&direction=desc&page=2";
  state.data={resource:"parts",title:"Parts",fields:[{key:"partId",label:"Part ID",kind:"integer"}],keyFields:["partId"],actions:[],record:{partId:17}};
  const html=renderToStaticMarkup(<OperationalApp view="parts"/>);
  expect(html).toContain('aria-label="Record editor"');
  expect(html).toContain('href="/parts/17"');
  expect(html).toContain('/parts?q=filter&amp;sort=partId&amp;direction=asc&amp;page=1&amp;view=records');
  expect(html).not.toMatch(/href="\/manage\/parts(?:[?"])/);
 });
 it.each(["Manager","Service Advisor","Technician"])("checks operational Create links for %s",role=>{
  state.permissions=capabilities(role);state.data=fixtureGuiCatalog().screen("parts");
  const html=renderToStaticMarkup(<OperationalApp view="parts"/>);
  expect(html.includes('href="/parts?view=records&amp;key=new"')).toBe(role==="Manager");
 });
 it.each(["Manager","Service Advisor","Technician"])("checks record Edit and audit links for %s",role=>{
  state.permissions=capabilities(role);
  state.data={resource:"repairs",recordId:1,title:"Repair",entityType:"Repair",record:{repairId:1,status:"Open"},fields:[],canEdit:role==="Manager",workflow:{availability:"ready",actions:[]}};
  const html=renderToStaticMarkup(<RecordDetailApp resource="repairs" recordId={1}/>);
  expect(html.includes('href="/repairs?view=records&amp;key=1"')).toBe(role==="Manager");
  expect(html.includes("Temporal events for this record")).toBe(role==="Manager");
  expect(html.includes("Operational log for this record")).toBe(role==="Manager");
  expect(html.includes("Version history for this record")).toBe(role==="Manager");
 });
 it("hides Edit for a locked record even if the role can edit other records",()=>{
  state.permissions=capabilities("Manager");
  state.data={resource:"repairs",recordId:1,title:"Repair",entityType:"Repair",record:{status:"Completed"},fields:[],canEdit:false,workflow:{availability:"ready",actions:[]}};
  expect(renderToStaticMarkup(<RecordDetailApp resource="repairs" recordId={1}/>)).not.toContain("Edit record");
 });
});
