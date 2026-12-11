import {expect,test} from "@playwright/test";

// Browser-only API fixtures. All /api traffic is intercepted; this suite never
// connects to the installed database or changes its contents/permissions.
const records:Record<string,Record<string,string|number|null>>={
 appointments:{appointmentId:42,vehicleId:3,technicianId:1,vehicle:"2024 Honda Civic",vin:"VISIBLEVIN12345678",assignedTechnician:"You",appointmentDateTime:"2026-12-06 09:00:00",status:"Scheduled",estimatedDuration:60,serviceRequestDescription:"Inspect engine warning light"},
 repairs:{repairId:9,appointmentId:42,vehicle:"2024 Honda Civic",repairType:"Engine diagnostic",repairDescription:"Investigate intermittent warning",assignedTechnician:"You",status:"In Progress",appointmentStatus:"Scheduled",partsUsed:2},
 parts:{partId:17,partName:"Oil filter",partNumber:"FILTER-10",quantityOnHand:2,minimumInventoryLevel:5,availability:"Low stock"},
};
const labels:Record<string,string>={appointments:"vehicle",repairs:"repairType",parts:"partName"};
const ids:Record<string,string>={appointments:"appointmentId",repairs:"repairId",parts:"partId"};
const gridKeys:Record<string,string[]>={appointments:["appointmentId","vehicle","appointmentDateTime","status","serviceRequestDescription"],repairs:["repairId","vehicle","repairType","status","assignedTechnician","partsUsed"],parts:["partId","partName","partNumber","quantityOnHand","minimumInventoryLevel","availability"]};
const fieldLabels:Record<string,string>={appointmentId:"Appointment ID",repairId:"Repair ID",partId:"Part ID",vehicle:"Vehicle",appointmentDateTime:"Scheduled time",status:"Status",serviceRequestDescription:"Service request",repairType:"Repair type",assignedTechnician:"Assigned technician",partsUsed:"Part units used",partName:"Part",partNumber:"Part number",quantityOnHand:"On hand",minimumInventoryLevel:"Minimum stock",availability:"Availability"};
function fields(keys:string[]){return keys.map(key=>({key,label:fieldLabels[key]??key,kind:typeof records.parts[key]==="number"?"integer":"text"}));}

test.beforeEach(async({page})=>{
 await page.route("**/api/**",async route=>{
  const url=new URL(route.request().url());const path=url.pathname;
  if(path==="/api/auth/session")return route.fulfill({json:{authenticated:true,expiresAt:Math.floor(Date.now()/1000)+900}});
  if(path==="/api/auth/permissions")return route.fulfill({json:{resources:["appointments","repairs","parts"],maintenance:{}}});
  if(path==="/api/metadata/screens"){
   const resource=url.searchParams.get("resource")!;
   return route.fulfill({json:{resource,title:resource,listTitle:resource,help:"Authorized technician workspace",recordKey:ids[resource],recordLabelKey:labels[resource],fields:fields(Object.keys(records[resource])),gridFields:fields(gridKeys[resource])}});
  }
  if(path==="/api/metadata/filters")return route.fulfill({json:{view:url.searchParams.get("view"),fields:[],help:"",submitLabel:"Apply filters",pagination:"offset"}});
  const match=/^\/api\/records\/(appointments|repairs|parts)\/(\d+)$/.exec(path);
  if(match){
   const resource=match[1];
   return route.fulfill({json:{resource,recordId:Number(match[2]),title:resource,entityType:resource,record:records[resource],fields:fields(Object.keys(records[resource])),canEdit:false,workflow:{availability:"ready",actions:[]},...(resource==="repairs" ? {collections:[{title:"Parts used",emptyLabel:"No parts recorded",fields:fields(["partName","partNumber"]),records:[{partName:"Oil filter",partNumber:"FILTER-10"}],truncated:false}]} : {})}});
  }
  const resource=path.slice("/api/".length);
  if(Object.hasOwn(records,resource))return route.fulfill({json:{records:!url.searchParams.has("page")||url.searchParams.get("page")==="1"?[records[resource]]:[],total:1,page:Number(url.searchParams.get("page")??1),pageSize:Number(url.searchParams.get("pageSize")??25)}});
  return route.fulfill({status:404,json:{error:{code:"NOT_FOUND"}}});
 });
});

for(const [resource,label,id,detail] of [
 ["appointments","2024 Honda Civic",42,"Inspect engine warning light"],
 ["repairs","Engine diagnostic",9,"Investigate intermittent warning"],
 ["parts","Oil filter",17,"Low stock"],
] as const){
 test(`${resource} uses business labels and preserves its internal detail link`,async({page})=>{
  await page.goto(`/${resource}`);
  const link=page.getByRole("link",{name:`Open ${resource}: ${label}`,exact:true});
  await expect(link).toBeVisible();await expect(link).toHaveAttribute("href",`/${resource}/${id}`);
  await expect(page.getByRole("columnheader").first()).toContainText(fieldLabels[ids[resource]]);
  await expect(page.getByRole("columnheader").filter({hasText:/^(Vehicle ID|Technician ID|User ID|Context ID)$/})).toHaveCount(0);
  await link.click();await expect(page).toHaveURL(new RegExp(`/${resource}/${id}$`));
  const section=page.getByRole("region",{name:"Record details"});await expect(section).toContainText(detail);
  await expect(page.getByRole("link",{name:"Edit record",exact:true})).toHaveCount(0);
  if(resource==="repairs")await expect(page.getByRole("region",{name:"Parts used",exact:true})).toContainText("FILTER-10");
 });
 test(`${resource} opens its detail page through the first-column primary ID`,async({page})=>{
  await page.goto(`/${resource}`);
  const link=page.getByRole("link",{name:`Open ${resource}: ${id}`,exact:true});
  await expect(link).toBeVisible();await expect(link).toHaveAttribute("href",`/${resource}/${id}`);
  await expect(page.getByRole("columnheader").first()).toContainText(fieldLabels[ids[resource]]);
  await expect(page.getByRole("link",{name:`Open ${resource}: ${label}`,exact:true})).toBeVisible();
  await link.click();await expect(page).toHaveURL(new RegExp(`/${resource}/${id}$`));
  await expect(page.getByRole("region",{name:"Record details"})).toContainText(detail);
 });
}
