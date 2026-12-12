import {describe,expect,it} from "vitest";
import {GuiCatalog,type IndicatorRow} from "../src/lib/server/gui-metadata";
import {fixtureGuiRows,fixtureGuiCatalog} from "./support/gui-fixtures";
import {validateActionValues} from "../src/lib/record-contract";
import {presentActions} from "../src/lib/server/workflow-presentation";
const parameters=["customerId","vehicleId","technicianId","appointmentDateTime","serviceRequestDescription","estimatedDuration"];
function edit(domain:string,key:string,update:(value:Record<string,unknown>)=>Record<string,unknown>,order?:number) {
  return fixtureGuiRows().map(row=>row.indicatorName===domain&&row.valueCode===key?{...row,description:JSON.stringify(update(JSON.parse(row.description))),displayOrder:order??row.displayOrder}:row);
}
describe("database-authored GUI catalog",()=>{
  it("loads seeded layouts, all form constraints, collection items and live indicator choices",()=>{
    const catalog=fixtureGuiCatalog();expect(catalog.rows).toHaveLength(463);
    expect(catalog.rows.filter(row=>row.indicatorName.startsWith("gui_")).length).toBe(362);
    expect(catalog.screen("appointments").gridFields.map(field=>field.key)).toEqual(["appointmentId","vehicle","appointmentDateTime","status","serviceRequestDescription","estimatedDuration","regionName"]);
    expect(catalog.screen("appointments").recordKey).toBe("appointmentId");
    expect(catalog.screen("appointments").recordLabelKey).toBe("vehicle");
    expect(catalog.screen("appointments").fields.map(field=>field.key)).toContain("vin");
    expect(catalog.screen("appointments").fields).toContainEqual({key:"regionName",label:"Region",kind:"text"});
    expect(catalog.action("sp_CreateServiceAppointment",parameters).fields.find(field=>field.key==="vehicleId")).toMatchObject({kind:"record",reference:"vehicles",dependsOn:"customerId",required:true});
    expect(catalog.action("sp_CompleteRepair",["parts"]).fields[0].items?.map(field=>field.key)).toEqual(["partId","qty"]);
    expect(catalog.screen("appointments").fields.find(field=>field.key==="status")?.options?.[0]).toEqual({value:"Scheduled",label:"Scheduled"});
  });
  it("changes field order, labels and validation from data without editing renderer code",()=>{
    const catalog=new GuiCatalog(edit("gui_form_appointment_create","estimatedDuration",data=>({...data,label:"Slot minutes",max:90}),0));
    const form=catalog.action("sp_CreateServiceAppointment",parameters);
    expect(form.fields[0]).toMatchObject({key:"estimatedDuration",label:"Slot minutes",max:90});
    expect(validateActionValues([form.fields[0]],{estimatedDuration:91}).errors.estimatedDuration).toContain("90");
    expect(validateActionValues([form.fields[0]],{estimatedDuration:90}).errors).toEqual({});
  });
  it("controls the appointment region label and grid visibility through the shared detail metadata",()=>{
    const catalog=new GuiCatalog(edit("gui_detail_appointments","regionName",data=>({...data,label:"Service area",grid:false})));
    expect(catalog.screen("appointments").fields).toContainEqual({key:"regionName",label:"Service area",kind:"text"});
    expect(catalog.screen("appointments").gridFields.some(field=>field.key==="regionName")).toBe(false);
  });
  it("generates choice widgets and membership validation from an INDICATOR/VALUE domain",()=>{
    const catalog=new GuiCatalog(edit("gui_form_appointment_create","serviceRequestDescription",()=>({label:"Service category",kind:"choice",required:true,indicator:"repair_type"})));
    const field=catalog.action("sp_CreateServiceAppointment",parameters).fields.find(field=>field.key==="serviceRequestDescription")!;
    expect(field.kind).toBe("choice");expect(field.options?.some(option=>option.value==="Oil Change")).toBe(true);
    expect(validateActionValues([field],{serviceRequestDescription:"Oil Change"}).errors).toEqual({});
    expect(validateActionValues([field],{serviceRequestDescription:"Unpublished category"}).errors.serviceRequestDescription).toBeTruthy();
  });
  it.each([
    ["sp_CreateRepair",["appointmentId","repairDateTime","repairType","repairDescription","laborHours"]],
    ["sp_UpdateRepair",["repairDateTime","repairType","repairDescription","laborHours"]],
  ] as const)("seeds %s with live repair-type labels and exact procedure values",(procedure,fields)=>{
    const rows=fixtureGuiRows().map(row=>row.indicatorName==="repair_type"&&row.valueCode==="Diagnostic"
      ? {...row,description:"Diagnostic inspection"}:row);
    const catalog=new GuiCatalog(rows);
    const field=catalog.action(procedure,fields).fields.find(field=>field.key==="repairType")!;
    expect(field.kind).toBe("choice");
    expect(field.options).toEqual(catalog.entries("repair_type").map(row=>({value:row.valueCode,label:row.description})));
    expect(field.options).toContainEqual({value:"Diagnostic",label:"Diagnostic inspection"});
    expect(validateActionValues([field],{repairType:"Diagnostic"})).toEqual({values:{repairType:"Diagnostic"},errors:{}});
    for(const repairType of ["Diagnostic inspection","Unpublished repair"]){
      expect(validateActionValues([field],{repairType}).errors.repairType).toBeTruthy();
    }
  });
  it.each([
    (rows:IndicatorRow[])=>rows.filter(row=>!(row.indicatorName==="gui_action"&&row.valueCode==="sp_CreateServiceAppointment")),
    (rows:IndicatorRow[])=>rows.filter(row=>!(row.indicatorName==="gui_form_appointment_create"&&row.valueCode==="vehicleId")),
    ()=>edit("gui_form_appointment_create","serviceRequestDescription",data=>({...data,kind:"html"})),
    ()=>edit("gui_form_appointment_create","customerId",data=>({...data,dependsOn:"vehicleId"})),
    ()=>edit("gui_form_appointment_create","estimatedDuration",data=>({...data,min:100,max:1})),
    ()=>edit("gui_form_appointment_create","customerId",data=>({...data,sql:"SELECT * FROM Customer"})),
  ])("fails closed on incomplete or invalid definitions %#",change=>{
    expect(()=>new GuiCatalog(change(fixtureGuiRows())).action("sp_CreateServiceAppointment",parameters)).toThrow(/metadata is unavailable/);
  });
  it("cannot expand approved data projections or inject executable expressions",()=>{
    const rows=fixtureGuiRows();rows.push({indicatorName:"gui_detail_appointments",valueCode:"MYSQL_PASSWORD",description:'{"label":"Secret","kind":"text"}',displayOrder:99});
    expect(()=>new GuiCatalog(rows).screen("appointments")).toThrow();
    expect(()=>new GuiCatalog(edit("gui_form_appointment_create","customerId",data=>({...data,validate:"process.env"}))).action("sp_CreateServiceAppointment",parameters)).toThrow();
    const duplicate=fixtureGuiRows();duplicate.push({...duplicate[0]});expect(()=>new GuiCatalog(duplicate)).toThrow();
  });
  it("keeps procedure eligibility in native/role/workflow authorization",()=>{
    const metadata={states:[{entityType:"Repair",status:"Open",indicatorName:"repair_status",description:"Open",displayOrder:1,isInitial:true,isTerminal:false,locksFinancialContent:false},{entityType:"Repair",status:"Completed",indicatorName:"repair_status",description:"Done",displayOrder:2,isInitial:false,isTerminal:true,locksFinancialContent:false}],transitions:[{entityType:"Repair",fromStatus:"Open",toStatus:"Completed",procedureName:"sp_ArbitrarySQL",description:"Untrusted",requiresReason:false}],indicatorValues:[]};
    expect(presentActions("Repair","Open",metadata,new Set(["sp_arbitrarysql"]),fixtureGuiCatalog())).toEqual([]);
  });
  it.each([
    ["appointments","appointmentId","Appointment ID"],
    ["repairs","repairId","Repair ID"],
    ["parts","partId","Part ID"],
    ["invoices","invoiceId","Invoice ID"],
  ] as const)("seeds %s with its own primary ID as the first visible column",(resource,key,label)=>{
    const screen=fixtureGuiCatalog().screen(resource);
    expect(screen.gridFields[0]).toEqual({key,label,kind:"integer"});
    expect(screen.recordKey).toBe(key);
  });
  it("validates business link labels independently of the primary ID column",()=>{
    const catalog=fixtureGuiCatalog();
    expect(catalog.screen("repairs").recordLabelKey).toBe("repairType");
    expect(catalog.screen("parts").gridFields.map(field=>field.key)).toEqual(["partId","partName","partNumber","quantityOnHand","minimumInventoryLevel","availability"]);
    expect(()=>new GuiCatalog(edit("gui_screen","parts",data=>({...data,recordLabelKey:"unitCost"}))).screen("parts")).toThrow();
    expect(()=>new GuiCatalog(edit("gui_screen","parts",data=>({...data,recordLabelKey:"active"}))).screen("parts")).toThrow();
  });
  it("uses catalog collection labels and rejects private parts-usage columns",()=>{
    const catalog=new GuiCatalog(edit("gui_collection_repair_parts","partName",data=>({...data,label:"Installed part"}),0));
    expect(catalog.repairPartsCollection().fields[0]).toMatchObject({key:"partName",label:"Installed part"});
    const injected=fixtureGuiRows();injected.push({indicatorName:"gui_collection_repair_parts",valueCode:"UnitCostAtTimeOfUse",description:'{"label":"Cost","kind":"money"}',displayOrder:99});
    expect(()=>new GuiCatalog(injected).repairPartsCollection()).toThrow();
  });
});
