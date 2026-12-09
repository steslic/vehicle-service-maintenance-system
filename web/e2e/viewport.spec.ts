import {test,expect,type Page} from "@playwright/test";

// Browser-only rendering/transport fixtures. Authentication, SQL and policy are
// tested separately by the real disposable API/OIDC integration suite.
type RequestInfo={page:number;size:number;offset:number;query:URLSearchParams};
async function inventory(page:Page){
  const requests:RequestInfo[]=[];const mode={authenticated:true,denied:false};
  await page.route("**/api/**",async route=>{
    const url=new URL(route.request().url());const query=url.searchParams;
    if(url.pathname==="/api/auth/session")return route.fulfill({json:{authenticated:mode.authenticated,expiresAt:Math.floor(Date.now()/1000)+600}});
    if(url.pathname==="/api/metadata/screens")return route.fulfill({json:{resource:"parts",title:"Catalog part",listTitle:"Warehouse stock",help:"Catalog-authored inventory screen",recordKey:"partId",fields:[],gridFields:[{key:"partId",label:"Catalog identifier",kind:"integer"},{key:"partName",label:"Catalog description",kind:"text"}]}});
    if(url.pathname==="/api/metadata/filters")return route.fulfill({json:{view:"parts",fields:[{key:"lowInventory",label:"Inventory",kind:"choice",options:[{value:"false",label:"All parts"},{value:"true",label:"Below minimum inventory"}],defaultValue:"false"}],help:"Metadata filters",submitLabel:"Apply filters",pagination:"offset"}});
    if(url.pathname==="/api/parts"){
      const number=Number(query.get("page"));const size=Number(query.get("pageSize"));const offset=(number-1)*size;requests.push({page:number,size,offset,query});
      if(mode.denied)return route.fulfill({status:403,json:{error:{code:"FORBIDDEN",message:"Access denied."}}});
      const total=query.get("lowInventory")==="true"?20:10000;
      const records=Array.from({length:Math.max(0,Math.min(size,total-offset))},(_,index)=>({partId:offset+index+1,partNumber:`P-${offset+index+1}`,partName:`Part ${offset+index+1}`,quantityOnHand:1,minimumInventoryLevel:2,active:1}));
      return route.fulfill({json:{records,total,page:number,pageSize:size}});
    }
    return route.fulfill({status:404,json:{error:{code:"UNEXPECTED_TEST_REQUEST"}}});
  });
  return{requests,mode};
}
test("loads viewport-sized offsets, bounds DOM rows, refetches evicted pages and preserves filter/sort navigation",async({page})=>{
  const {requests}=await inventory(page);await page.goto("/parts");
  await expect(page.getByRole("heading",{name:"Warehouse stock"})).toBeVisible();
  const viewport=page.locator('[data-grid-viewport="parts"]');
  await expect(viewport.getByRole("columnheader",{name:"Catalog identifier"})).toBeVisible();
  await expect(viewport.getByText("Part 1",{exact:true})).toBeVisible();
  const height=await viewport.evaluate(element=>element.getBoundingClientRect().height);
  expect(requests.every(request=>request.size<=Math.ceil(height/64)+4)).toBe(true);
  for(const top of [50000,150000,300000]){
    await viewport.evaluate((element,value)=>{element.scrollTop=value;},top);
    await expect.poll(()=>requests.some(request=>Math.abs(request.offset-Math.floor(top/64))<40)).toBe(true);
    await expect.poll(()=>viewport.locator("tbody tr").count()).toBeLessThan(30);
  }
  expect(requests.length).toBeLessThan(12);
  const initialReads=requests.filter(request=>request.page===1).length;
  await viewport.evaluate(element=>{element.scrollTop=0;});
  await expect.poll(()=>requests.filter(request=>request.page===1).length).toBeGreaterThan(initialReads);
  await expect(viewport.getByText("Part 1",{exact:true})).toBeVisible();
  await page.getByRole("columnheader",{name:"Catalog description"}).getByRole("link").click();
  await expect.poll(()=>requests.some(request=>request.query.get("sort")==="partName"&&request.page===1)).toBe(true);
  await page.locator('select[name="lowInventory"]').selectOption("true");await page.getByRole("button",{name:"Apply filters"}).click();
  await expect(page.getByText("20 matching records",{exact:true})).toBeVisible();
  expect(requests.at(-1)?.query.get("sort")).toBe("partName");expect(requests.at(-1)?.query.get("lowInventory")).toBe("true");
});
test("honors a bookmarked page offset and adapts batches to a resized viewport",async({page})=>{
  const {requests}=await inventory(page);await page.goto("/parts?page=21&pageSize=25");
  const viewport=page.locator('[data-grid-viewport="parts"]');
  await expect.poll(()=>requests.some(request=>request.offset<=500&&request.offset+request.size>500)).toBe(true);
  await expect(viewport.getByText("Part 501",{exact:true})).toBeVisible();
  expect(requests.some(request=>request.page===1)).toBe(false);
  const firstSize=requests.at(-1)!.size;await page.setViewportSize({width:1000,height:500});
  await expect.poll(()=>requests.at(-1)!.size).toBeLessThan(firstSize);
  await expect.poll(()=>viewport.locator("tbody tr").count()).toBeLessThan(30);
});
test("reloads when concurrent edits move a record into an already cached page",async({page})=>{
  await inventory(page);let moved=true;
  await page.route("**/api/parts?**",async route=>{
    const query=new URL(route.request().url()).searchParams,number=Number(query.get("page")),size=Number(query.get("pageSize"));
    if(number===1||!moved)return route.fallback();
    const offset=(number-1)*size;
    const records=Array.from({length:size},(_,index)=>({partId:index===0?1:offset+index+1,partName:`Part ${index===0?1:offset+index+1}`}));
    return route.fulfill({json:{records,total:10000,page:number,pageSize:size}});
  });
  await page.goto("/parts");const viewport=page.locator('[data-grid-viewport="parts"]');
  await expect(viewport.getByText("Part 1",{exact:true})).toBeVisible();
  await viewport.evaluate(element=>{element.scrollTop=600;});
  await expect(page.getByText(/Records moved between pages/)).toBeVisible();
  await expect(page.getByText("10,000 matching records",{exact:true})).toHaveCount(0);
  moved=false;await page.getByRole("button",{name:"Try again",exact:true}).click();
  await expect(page.getByText("10,000 matching records",{exact:true})).toBeVisible();
});
test("clears cached records and totals after a forbidden page response and clears protected screens on sign-out",async({page})=>{
  const {mode}=await inventory(page);await page.goto("/parts");const viewport=page.locator('[data-grid-viewport="parts"]');
  await expect(viewport.getByText("Part 1",{exact:true})).toBeVisible();mode.denied=true;
  await viewport.evaluate(element=>{element.scrollTop=50000;});await expect(page.getByRole("heading",{name:"Access restricted"})).toBeVisible();
  await expect(page.getByText("10,000 matching records",{exact:true})).toHaveCount(0);await expect(page.getByText("Part 1",{exact:true})).not.toBeVisible();
  mode.authenticated=false;await page.evaluate(()=>window.dispatchEvent(new Event("focus")));
  await expect(page.getByRole("heading",{name:"Sign in to view operations"})).toBeVisible();await expect(page.locator('[data-grid-viewport="parts"]')).toHaveCount(0);
});
test("distinguishes missing service configuration from role restrictions and recovers after setup",async({page})=>{
  const {requests}=await inventory(page);let configured=false;
  await page.route("**/api/metadata/screens?resource=parts",route=>configured?route.fallback():route.fulfill({status:503,json:{error:{code:"GUI_METADATA_UNAVAILABLE",message:"Screen metadata is unavailable."}}}));
  await page.goto("/parts");await expect(page.getByRole("heading",{name:"Screen configuration unavailable"})).toBeVisible();
  await expect(page.getByRole("heading",{name:"Access restricted"})).toHaveCount(0);expect(requests).toHaveLength(0);
  configured=true;await page.getByRole("button",{name:"Try again",exact:true}).click();
  await expect(page.getByRole("heading",{name:"Warehouse stock"})).toBeVisible();await expect(page.locator('[data-grid-viewport="parts"]').getByText("Part 1",{exact:true})).toBeVisible();
});
test("measures expanded audit rows without overlapping adjacent records",async({page})=>{
  await page.route("**/api/**",async route=>{
    const url=new URL(route.request().url());
    if(url.pathname==="/api/auth/session")return route.fulfill({json:{authenticated:true,expiresAt:Math.floor(Date.now()/1000)+600}});
    if(url.pathname==="/api/metadata/screens")return route.fulfill({json:{resource:"audit",title:"Events",listTitle:"Catalog events",help:"History",fields:[],gridFields:[{key:"auditId",label:"Event",kind:"text"},{key:"changes",label:"Event comparison",kind:"text"}]}});
    if(url.pathname==="/api/metadata/filters")return route.fulfill({json:{view:"audit",fields:[],help:"",submitLabel:"Search",pagination:"offset"}});
    if(url.pathname==="/api/audit"){
      const size=Number(url.searchParams.get("pageSize"));const number=Number(url.searchParams.get("page"));
      return route.fulfill({json:{page:number,pageSize:size,total:1000,records:Array.from({length:size},(_,i)=>({auditId:(number-1)*size+i+1,actor:{userId:1},action:"Update",timestamp:"2026-12-03 09:00:00",entityType:"Repair",entityId:1,previousValue:{Status:"Open",QuantityOnHand:4,QuantityUsed:1,CompletionMode:"Observed"},newValue:{Status:"In Progress",QuantityOnHand:3,QuantityUsed:2,CompletionMode:"Reviewed"}}))}});
    }return route.fulfill({status:404});
  });
  await page.goto("/audit");const viewport=page.locator('[data-grid-viewport="audit"]');
  await viewport.getByText("View event #1",{exact:true}).click();
  const one=viewport.locator('tbody tr[data-index="0"]');const two=viewport.locator('tbody tr[data-index="1"]');
  await expect.poll(async()=>{const a=await one.boundingBox();const b=await two.boundingBox();return !!a&&!!b&&a.height>150&&b.y>=a.y+a.height-1;}).toBe(true);
  await expect.poll(()=>viewport.locator('tbody tr[data-index]').count()).toBeLessThan(30);
});
test("scrolls temporal events using exact EventID cursors and no invented total",async({page})=>{
  const cursors:(string|null)[]=[];let terminal=false;
  await page.route("**/api/**",async route=>{
    const url=new URL(route.request().url());
    if(url.pathname==="/api/auth/session")return route.fulfill({json:{authenticated:true,expiresAt:Math.floor(Date.now()/1000)+600}});
    if(url.pathname==="/api/metadata/screens")return route.fulfill({json:{resource:"audit-trail",title:"Events",listTitle:"Catalog temporal events",help:"History",fields:[],gridFields:[{key:"eventId",label:"Event",kind:"text"},{key:"operation",label:"Operation",kind:"text"}]}});
    if(url.pathname==="/api/metadata/filters")return route.fulfill({json:{view:"audit-trail",fields:[],help:"",submitLabel:"Search",pagination:"cursor"}});
    if(url.pathname==="/api/audit-trail"){
      expect(url.searchParams.has("page")).toBe(false);const before=url.searchParams.get("beforeEventId");cursors.push(before);
      const start=BigInt(before??"9007199254750994");const size=Number(url.searchParams.get("pageSize"));
      const records=Array.from({length:terminal?3:size},(_,i)=>({eventId:String(start-BigInt(i+1)),entityType:"Repair",recordId:{RepairID:1},operation:"Update",changedFields:["Status"],actor:{userId:1},timestamp:"2026-12-03 09:00:00",previousValue:{Status:"Open"},newValue:{Status:"In Progress"}}));
      return route.fulfill({json:{records,pageSize:size,nextBeforeEventId:terminal?null:records.at(-1)!.eventId}});
    }return route.fulfill({status:404});
  });
  await page.goto("/audit-trail?entityType=Repair");const viewport=page.locator('[data-grid-viewport="audit-trail"]');
  await expect(viewport.getByText("#9007199254750993",{exact:true})).toBeVisible();
  for(let index=0;index<5;index++){await viewport.evaluate(element=>{element.scrollTop=element.scrollHeight;});await expect.poll(()=>cursors.length).toBeGreaterThan(index+1);}
  expect(cursors.slice(1).every((value,index)=>value!==null&&BigInt(value)<BigInt(cursors[index]??"9007199254750994"))).toBe(true);
  await expect(page.getByText(/matching records|Page 1 of/)).toHaveCount(0);await expect.poll(()=>viewport.locator("tbody tr").count()).toBeLessThan(30);
  const beforeTerminal=cursors.length;terminal=true;await viewport.evaluate(element=>{element.scrollTop=element.scrollHeight;});await expect.poll(()=>cursors.length).toBeGreaterThan(beforeTerminal);
  await expect(viewport.locator("table").first()).toHaveAttribute("aria-busy","false");
  await viewport.evaluate(element=>{element.scrollTop=element.scrollHeight;});
  await expect(page.getByRole("link",{name:"Older events",exact:true})).toHaveCount(0);await expect(page.getByRole("link",{name:"Previous",exact:true})).toBeVisible();
});
test("page links preserve filters/sort and load the next viewport offset",async({page})=>{
  const {requests}=await inventory(page);await page.goto("/parts?lowInventory=true&sort=partName&direction=desc");
  const viewport=page.locator('[data-grid-viewport="parts"]');await expect(viewport.getByText("Part 1",{exact:true})).toBeVisible();
  const batch=requests.at(-1)!.size;await page.getByRole("link",{name:"Next",exact:true}).click();
  await expect(viewport.getByText(`Part ${batch+1}`,{exact:true})).toBeVisible();
  await expect(page.getByRole("link",{name:"Previous",exact:true})).toBeVisible();
  const query=new URL(page.url()).searchParams;expect(query.get("lowInventory")).toBe("true");expect(query.get("sort")).toBe("partName");expect(query.get("direction")).toBe("desc");expect(query.get("page")).toBe("2");
  expect(requests.some(request=>request.offset===batch)).toBe(true);
  await page.getByRole("link",{name:"Previous",exact:true}).click();await expect(viewport.getByText("Part 1",{exact:true})).toBeVisible();
});
test("generates form widget types, order, labels and validation from the protected metadata response",async({page})=>{
  const writes:Record<string,unknown>[]=[];
  await page.route("**/api/**",async route=>{
    const url=new URL(route.request().url());
    if(url.pathname==="/api/auth/session")return route.fulfill({json:{authenticated:true,expiresAt:Math.floor(Date.now()/1000)+600}});
    if(url.pathname==="/api/appointments/create")return route.fulfill({json:{resource:"appointments",title:"Catalog booking screen",help:"Catalog-defined form",availability:"ready",action:{id:"a".repeat(64),label:"Book a slot",target:"Scheduled",targetLabel:"Catalog scheduled state",confirmation:true,fields:[
      {key:"estimatedDuration",label:"Catalog minutes",kind:"integer",required:true,min:1,max:30},
      {key:"serviceRequestDescription",label:"Service category",kind:"choice",required:true,options:[{value:"Oil Change",label:"Catalog oil service"}]},
      {key:"customerId",label:"Customer",kind:"record",reference:"customers",required:true,min:1,max:2147483647},
      {key:"vehicleId",label:"Vehicle",kind:"record",reference:"vehicles",dependsOn:"customerId",required:true,min:1,max:2147483647},
      {key:"technicianId",label:"Technician",kind:"record",reference:"technicians",required:true,min:1,max:2147483647},
      {key:"appointmentDateTime",label:"Slot time (UTC)",kind:"datetime",required:true,future:true},
    ]}}});
    if(url.pathname==="/api/appointments/options"){
      const resource=url.searchParams.get("resource");const record=resource==="customers"?{value:1,label:"Catalog customer"}:resource==="vehicles"?{value:101,label:"Catalog vehicle"}:{value:3,label:"Catalog technician"};
      return route.fulfill({json:{records:[record],total:1,page:1,pageSize:25}});
    }
    if(url.pathname==="/api/workflow/actions"){
      writes.push(route.request().postDataJSON());return route.fulfill({json:{status:"completed",entityType:"ServiceAppointment",recordId:77,warnings:false}});
    }
    return route.fulfill({status:404,json:{error:{code:"RECORD_NOT_FOUND"}}});
  });
  await page.goto("/appointments/new");await expect(page.getByRole("heading",{name:"Catalog booking screen"})).toBeVisible();
  const form=page.getByRole("form",{name:"Book a slot"});await expect(form.locator("label").first()).toHaveText("Catalog minutes (required)");
  await expect(form.locator('select[name="serviceRequestDescription"]')).toBeVisible();await expect(form.locator('textarea[name="serviceRequestDescription"]')).toHaveCount(0);
  await expect(form.locator('input[name="estimatedDuration"]')).toHaveAttribute("max","30");
  await form.locator('input[name="estimatedDuration"]').fill("31");await form.locator('select[name="serviceRequestDescription"]').selectOption("Oil Change");
  await form.locator('select[name="customerId"]').selectOption("1");await form.locator('select[name="vehicleId"]').selectOption("101");await form.locator('select[name="technicianId"]').selectOption("3");
  await form.locator('input[name="appointmentDateTime"]').fill(new Date(Date.now()+86400000).toISOString().slice(0,16));
  await form.getByRole("button",{name:"Review action"}).click();await expect(form.getByRole("alert")).toContainText("1 to 30");expect(writes).toHaveLength(0);
  await form.locator('input[name="estimatedDuration"]').fill("30");await form.getByRole("button",{name:"Review action"}).click();await form.getByRole("button",{name:"Confirm action"}).click();
  await expect(page).toHaveURL(/\/appointments\/77$/);expect(writes).toHaveLength(1);expect(writes[0]).not.toHaveProperty("procedureName");expect(writes[0]).not.toHaveProperty("userId");
});
