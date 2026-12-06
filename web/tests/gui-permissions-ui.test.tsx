import {beforeEach,describe,expect,it,vi} from "vitest";
import {renderToStaticMarkup} from "react-dom/server";
import type {GuiPermissions} from "../src/lib/gui-permissions";
import {OperationsNav} from "../src/components/operations-nav";
import {MaintenanceApp} from "../src/components/maintenance-app";
import {OperationalApp} from "../src/components/operational-app";
import {RecordDetailApp} from "../src/components/record-detail";
import {fixtureGuiCatalog} from "./support/gui-fixtures";

const state=vi.hoisted(()=>({authenticated:true,permissions:undefined as GuiPermissions|undefined,data:undefined as unknown}));
vi.mock("../src/components/access-provider",()=>({useAccessSession:()=>({...state,generation:1,expire:vi.fn()})}));
vi.mock("../src/components/read-state",()=>({useProtectedRead:()=>({data:state.data}),ReadState:()=> <p>Unavailable</p>}));
vi.mock("next/navigation",()=>({useSearchParams:()=>new URLSearchParams(),useRouter:()=>({push:vi.fn(),replace:vi.fn()})}));

function capabilities(role:string):GuiPermissions {
 const resources=role==="Technician" ? ["appointments","repairs","parts"] : ["dashboard","appointments","repairs","parts","invoices",...(role==="Manager" ? ["audit","history","audit-trail"]:[])];
 const visible=role==="Technician" ? ["vehicles","parts","appointments","repairs","parts-usage","service-history"]
  : ["customers","vehicles","technicians","parts","appointments","repairs","estimates","invoices","estimate-lines","invoice-lines","parts-usage","service-history","workload",...(role==="Manager"?["accounts"]:[])];
 return {resources,maintenance:Object.fromEntries(visible.map(resource=>[resource,{view:true,
  create:role!=="Technician" && !["accounts","service-history","workload","parts-usage"].includes(resource) && (role==="Manager" || !["parts","technicians"].includes(resource)),
  edit:role==="Manager",remove:role!=="Technician"&&["estimate-lines","invoice-lines"].includes(resource)}]))};
}
beforeEach(()=>{state.authenticated=true;state.permissions=undefined;state.data=undefined;});
describe("permission-driven GUI controls",()=>{
 it.each(["Manager","Service Advisor","Technician"])("shows only authorized navigation for %s",role=>{
  state.permissions=capabilities(role);
  const html=renderToStaticMarkup(<OperationsNav view="dashboard"/>);
  for(const resource of ["dashboard","appointments","repairs","parts","invoices","audit","history","audit-trail"]){
   expect(html.includes(`href="/${resource}"`),`${role} ${resource}`).toBe(state.permissions.resources.includes(resource));
  }
  expect(html).toContain(role==="Technician" ? 'href="/manage/vehicles"':'href="/manage/customers"');
  expect(html).not.toContain("/api/auth/callback");
 });
 it("hides navigation while signed out or capabilities are unavailable",()=>{
  expect(renderToStaticMarkup(<OperationsNav view="dashboard"/>)).not.toContain("href=");
  state.permissions=capabilities("Manager");state.authenticated=false;
  expect(renderToStaticMarkup(<OperationsNav view="dashboard"/>)).not.toContain("href=");
 });
 it.each(["Manager","Service Advisor","Technician"])("filters business resources and Create controls for %s",role=>{
  state.permissions=capabilities(role);
  state.data={title:"Parts",fields:[],keyFields:["partId"],actions:[]};
  const html=renderToStaticMarkup(<MaintenanceApp resource="parts"/>);
  for(const resource of ["customers","vehicles","technicians","estimates","parts-usage","service-history","workload","accounts"]){
   expect(html.includes(`href="/manage/${resource}"`),`${role} ${resource}`).toBe(state.permissions.maintenance[resource]?.view===true);
  }
  expect(html.includes('href="/manage/parts?key=new"')).toBe(role==="Manager");
 });
 it.each(["Manager","Service Advisor","Technician"])("checks operational Create links for %s",role=>{
  state.permissions=capabilities(role);state.data=fixtureGuiCatalog().screen("parts");
  const html=renderToStaticMarkup(<OperationalApp view="parts"/>);
  expect(html.includes('href="/manage/parts?key=new"')).toBe(role==="Manager");
 });
 it.each(["Manager","Service Advisor","Technician"])("checks record Edit and audit links for %s",role=>{
  state.permissions=capabilities(role);
  state.data={resource:"repairs",recordId:1,title:"Repair",entityType:"Repair",record:{repairId:1,status:"Open"},fields:[],canEdit:role==="Manager",workflow:{availability:"ready",actions:[]}};
  const html=renderToStaticMarkup(<RecordDetailApp resource="repairs" recordId={1}/>);
  expect(html.includes('href="/manage/repairs?key=1"')).toBe(role==="Manager");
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
