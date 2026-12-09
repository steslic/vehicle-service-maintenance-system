import {expect,test} from "@playwright/test";
import type {RecordAction} from "../src/lib/record-contract";

for(const role of ["Manager","Service Advisor"]){
 test(`${role} opens Estimates directly and retains lifecycle actions after a legacy redirect`,async({page})=>{
  const manager=role==="Manager";
  let status=manager?"Pending Approval":"Draft",writes=0;
  const action:RecordAction={id:"d".repeat(64),label:manager?"Approve estimate":"Submit estimate",target:manager?"Approved":"Pending Approval",targetLabel:manager?"Approved":"Pending approval",confirmation:true,fields:[]};
  await page.route("**/api/**",async route=>{
   const request=route.request(),url=new URL(request.url());
   if(url.pathname==="/api/auth/session")return route.fulfill({json:{authenticated:true,expiresAt:Math.floor(Date.now()/1000)+600}});
   if(url.pathname==="/api/auth/permissions")return route.fulfill({json:{resources:[],maintenance:{estimates:{view:true,create:true,edit:true,remove:false},"estimate-lines":{view:true,create:true,edit:true,remove:true}}}});
   if(url.pathname==="/api/maintenance/estimates"){
    if(request.method()==="POST"){
     expect(request.postDataJSON()).toEqual({key:"7",actionId:action.id,parameters:{}});writes++;status=action.target;
     return route.fulfill({json:{status:"completed",key:"7",warnings:false}});
    }
    if(url.searchParams.has("key"))return route.fulfill({json:{resource:"estimates",title:"Repair estimates",key:"7",record:{estimateId:7,status},keyFields:["estimateId"],fields:[{key:"estimateId",label:"Estimate ID",kind:"integer"},{key:"status",label:"Status",kind:"text"}],actions:writes?[]:[action]}});
    expect(url.searchParams.has("view")).toBe(false);
    return route.fulfill({json:{records:[{estimateId:7,status}],total:1,page:1,pageSize:Number(url.searchParams.get("pageSize"))}});
   }
   return route.fulfill({status:404});
  });
  await page.goto("/manage/estimates?key=7&q=brakes&sort=estimateId&direction=desc");
  await expect(page).toHaveURL(/\/estimates\?key=7/);
  await expect(page.getByText("Service operations",{exact:true})).toBeVisible();
  const nav=page.getByRole("navigation",{name:"Operations",exact:true});
  await expect(nav.getByRole("link",{name:"Estimates",exact:true})).toHaveAttribute("href","/estimates");
  await expect(page.getByRole("link",{name:"View and edit lines",exact:true})).toHaveAttribute("href","/manage/estimate-lines?parentId=7");
  await page.getByLabel("Action",{exact:true}).selectOption(action.id);
  await page.getByRole("button",{name:"Review action"}).click();await page.getByRole("button",{name:"Confirm action"}).click();
  await expect(page.getByRole("region",{name:"Record editor"})).toContainText(action.target);
  expect(writes).toBe(1);
  expect(new URL(page.url()).searchParams.get("q")).toBe("brakes");
  await nav.getByRole("link",{name:"Estimates",exact:true}).click();
  await expect(page).toHaveURL(/\/estimates$/);
  await expect(page.getByText("Service operations",{exact:true})).toBeVisible();
 });
}

// All APIs are intercepted. Real role/assignment enforcement remains covered by
// the isolated authorization integration suite, without using an installed DB.
for(const role of ["Manager","Service Advisor","Technician"]){
 test(`${role} retains its repair workspace and legacy editor workflows`,async({page})=>{
  const technician=role==="Technician",manager=role==="Manager";
  let status="Open",description="Inspect engine",saved=0,completed=0;
  const reads:string[]=[];
  const field={key:"repairDescription",label:"Repair description",kind:"text" as const,required:true,maxLength:500};
  const edit:RecordAction={id:"a".repeat(64),label:manager?"Edit repair":"Create repair",target:"",targetLabel:"Save",confirmation:true,fields:[field]};
  const start:RecordAction={id:"b".repeat(64),label:"Start repair",target:"In Progress",targetLabel:"In progress",confirmation:true,fields:[]};
  const complete:RecordAction={id:"c".repeat(64),label:"Complete repair",target:"Completed",targetLabel:"Completed",confirmation:true,fields:[{key:"parts",label:"Parts used",kind:"parts",required:false,maxItems:10,items:[{key:"partId",label:"Part",kind:"integer",required:true,min:1,max:2147483647},{key:"qty",label:"Quantity",kind:"integer",required:true,min:1,max:2147483647}]}]};
  const visible=technician?["appointments","repairs","parts","vehicles","parts-usage","service-history"]:["appointments","repairs","parts","customers","vehicles","technicians","estimates","invoices","estimate-lines","invoice-lines","parts-usage","service-history","workload",...(manager?["accounts"]:[])];
  await page.route("**/api/**",async route=>{
   const request=route.request(),url=new URL(request.url()),path=url.pathname;
   if(path==="/api/auth/session")return route.fulfill({json:{authenticated:true,expiresAt:Math.floor(Date.now()/1000)+600}});
   if(path==="/api/auth/permissions")return route.fulfill({json:{resources:technician?["appointments","repairs","parts"]:["dashboard","appointments","repairs","parts","invoices",...(manager?["audit","history","audit-trail"]:[])],maintenance:Object.fromEntries(visible.map(resource=>[resource,{view:true,create:!technician&&resource==="repairs",edit:manager,remove:false}]))}});
   if(path==="/api/maintenance/repairs"){
    if(request.method()==="POST"){
     expect(technician).toBe(false);const body=request.postDataJSON();
     expect(body).toMatchObject({actionId:edit.id,parameters:{repairDescription:"Updated engine inspection"}});
     description=body.parameters.repairDescription;saved++;
     return route.fulfill({json:{status:"completed",recordId:9,key:"9",warnings:false}});
    }
    if(url.searchParams.has("key"))return route.fulfill({json:{resource:"repairs",title:"Repairs",key:url.searchParams.get("key")==="new"?null:"9",record:{repairId:9,repairDescription:description},keyFields:["repairId"],fields:[{key:"repairId",label:"Repair ID",kind:"integer"},{key:"repairDescription",label:"Description",kind:"text"}],actions:manager||(!technician&&url.searchParams.get("key")==="new")?[edit]:[]}});
    reads.push(url.search);expect(url.searchParams.has("view")).toBe(false);expect(url.searchParams.has("key")).toBe(false);
    const number=Number(url.searchParams.get("page")),size=Number(url.searchParams.get("pageSize")),offset=(number-1)*size;
    const records=Array.from({length:Math.max(0,Math.min(size,100-offset))},(_,index)=>{
     const repairId=url.searchParams.get("direction")==="desc"?100-offset-index:offset+index+1;
     return {repairId,repairDescription:repairId===9?description:`Fixture repair ${repairId}`};
    });
    return route.fulfill({json:{records,total:100,page:number,pageSize:size}});
   }
   if(path==="/api/records/repairs/9")return route.fulfill({json:{resource:"repairs",recordId:9,title:"Repair",entityType:"Repair",record:{repairId:9,status,repairDescription:description},fields:[{key:"status",label:"Status",kind:"text"}],canEdit:manager,workflow:{availability:"ready",actions:technician||manager ? status==="Open"?[start]:status==="In Progress"?[complete]:[]:[]}}});
   if(path==="/api/workflow/actions"){
    expect(technician||manager).toBe(true);const body=request.postDataJSON();
    expect(body).toMatchObject({resource:"repairs",recordId:9,expectedStatus:status});
    if(body.actionId===complete.id){expect(body.parameters).toEqual({parts:[]});completed++;status="Completed";}else status="In Progress";
    return route.fulfill({json:{status:"completed",recordId:9,warnings:false}});
   }
   return route.fulfill({status:404,json:{error:{code:"NOT_FOUND"}}});
  });
  await page.goto("/manage/repairs?key=9&q=engine&sort=repairId&direction=desc&page=2&pageSize=5");
  await expect(page).toHaveURL(/\/repairs\?.*view=records/);
  const nav=page.getByRole("navigation",{name:"Operations",exact:true});
  await expect(nav.getByRole("link",{name:"Repairs",exact:true})).toHaveCount(1);
  await expect(nav.getByRole("link",{name:"Business records",exact:true})).toHaveCount(0);
  await expect(nav.getByRole("link",{name:"Service history",exact:true})).toBeVisible();
  await expect(nav.getByRole("link",{name:"Customers",exact:true})).toHaveCount(technician?0:1);
  await expect(nav.getByRole("link",{name:"Accounts",exact:true})).toHaveCount(manager?1:0);
  await expect(page.getByRole("region",{name:"Record editor"})).toBeVisible();
  if(!technician){
   if(!manager)await page.getByRole("link",{name:"Create record",exact:true}).click();
   await page.getByLabel("Action",{exact:true}).selectOption(edit.id);
   await page.getByLabel("Repair description (required)").fill("Updated engine inspection");
   await page.getByRole("button",{name:"Review action"}).click();await page.getByRole("button",{name:"Confirm action"}).click();
   await expect(page.getByRole("status").filter({hasText:"Saved."})).toBeVisible();expect(saved).toBe(1);
   expect(new URL(page.url()).searchParams.get("q")).toBe("engine");
   expect(new URL(page.url()).searchParams.get("page")).toBe("2");
  }else{
   await expect(page.getByRole("link",{name:"Create record",exact:true})).toHaveCount(0);
   await expect(page.getByLabel("Action",{exact:true})).toHaveCount(0);
  }
  // Sort links retain the canonical view, and list APIs never receive UI state.
  const sort=page.getByRole("columnheader").getByRole("link",{name:/Repair ID/});
  await expect(sort).toHaveAttribute("href",/view=records/);await sort.click();
  await expect(page.getByRole("link",{name:"Open #9",exact:true}).first()).toBeVisible();
  await page.getByRole("link",{name:"Open #9",exact:true}).first().click();
  await page.getByRole("link",{name:"Status and workflow actions",exact:true}).click();
  await expect(page).toHaveURL(/\/repairs\/9$/);
  if(technician||manager){
   for(const action of [start,complete]){
    await page.getByLabel("Action",{exact:true}).selectOption(action.id);
    await page.getByRole("button",{name:"Review action"}).click();await page.getByRole("button",{name:"Confirm action"}).click();
    await expect(page.getByRole("region",{name:"Record details"})).toContainText(action.target);
   }
   expect(completed).toBe(1);
  }else await expect(page.getByLabel("Action",{exact:true})).toHaveCount(0);
  expect(reads.length).toBeGreaterThan(0);
 });
}
