import {test,expect} from "@playwright/test";
import type {MaintenanceScreen} from "../src/lib/maintenance-contract";

test("creates and edits through metadata forms, preserving filters/sort and refreshing the viewport",async({page})=>{
 let saved=false,updated=false;const writes:Record<string,unknown>[]=[];let gridReads=0;
 const screen:MaintenanceScreen={resource:"customers",title:"Customers",key:null,record:null,keyFields:["customerId"],fields:[{key:"customerId",label:"Customer ID",kind:"integer"},{key:"name",label:"Name",kind:"text"}],actions:[]};
 const fields=[{key:"name",label:"Customer name",kind:"text" as const,required:true,maxLength:100},{key:"email",label:"Email",kind:"text" as const,required:false,maxLength:100}];
 await page.route("**/api/**",async route=>{
  const url=new URL(route.request().url());
  if(url.pathname==="/api/auth/session")return route.fulfill({json:{authenticated:true,expiresAt:Math.floor(Date.now()/1000)+600}});
  if(url.pathname==="/api/maintenance/customers"){
   if(route.request().method()==="POST"){
    const body=route.request().postDataJSON();writes.push(body);if(saved)updated=true;saved=true;
    return route.fulfill({json:{status:"completed",recordId:71,key:"71",warnings:false}});
   }
   if(url.searchParams.has("key")){
    const editing=url.searchParams.get("key")==="71";
    return route.fulfill({json:{...screen,key:editing ? "71" : null,record:editing ? {customerId:71,name:updated ? "Changed customer" : "Test customer",email:null} : null,actions:[{id:(editing ? "b" : "a").repeat(64),label:editing ? "Edit customer" : "Create customer",target:"",targetLabel:editing ? "Save changes" : "New record",confirmation:true,fields}]}});
   }
   gridReads++;
   return route.fulfill({json:{records:saved ? [{customerId:71,name:updated ? "Changed customer" : "Test customer"}] : [],total:saved ? 1 : 0,page:Number(url.searchParams.get("page")),pageSize:Number(url.searchParams.get("pageSize"))}});
  }
  return route.fulfill({status:404});
 });
 await page.goto("/manage/customers?key=new&q=Test&sort=name&direction=desc");
 await page.getByLabel("Action",{exact:true}).selectOption("a".repeat(64));
 await page.getByRole("button",{name:"Review action"}).click();await expect(page.getByText("Enter customer name.",{exact:true})).toContainText("Enter customer name.");expect(writes).toHaveLength(0);
 await page.getByLabel("Customer name (required)").fill("Test customer");
 await page.getByRole("button",{name:"Review action"}).click();expect(writes).toHaveLength(0);
 await page.getByRole("button",{name:"Confirm action"}).click();
 await expect(page).toHaveURL(/key=71/);expect(writes).toHaveLength(1);
 expect(writes[0]).toEqual({key:null,actionId:"a".repeat(64),parameters:{name:"Test customer"}});
 expect(new URL(page.url()).searchParams.get("q")).toBe("Test");expect(new URL(page.url()).searchParams.get("sort")).toBe("name");
 await page.getByLabel("Action",{exact:true}).selectOption("b".repeat(64));
 await expect(page.getByLabel("Customer name (required)")).toHaveValue("Test customer");
 await page.getByLabel("Customer name (required)").fill("Changed customer");
 await page.getByRole("button",{name:"Review action"}).click();await page.getByRole("button",{name:"Confirm action"}).click();
 await expect(page.locator('[data-grid-viewport="maintenance"]').getByText("Changed customer",{exact:true})).toBeVisible();
 expect(writes).toHaveLength(2);expect(writes[1]).toMatchObject({key:"71",parameters:{name:"Changed customer"}});expect(gridReads).toBeGreaterThan(1);
});
