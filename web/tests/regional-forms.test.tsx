// @vitest-environment happy-dom
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MetadataForm } from "../src/components/metadata-form";
import { fixtureGuiCatalog } from "./support/gui-fixtures";
import { maintenanceOperations } from "../src/lib/server/maintenance-bindings";
import { validateActionValues } from "../src/lib/record-contract";

const catalog=fixtureGuiCatalog();
function form(name:"sp_RecordRepairLaborCost"|"sp_SetAppointmentRegion") {
  return catalog.action(name,maintenanceOperations[name].fields);
}
describe("regional and expense forms use the shared renderer",()=>{
  it("renders the nullable bounded exact expense and required reason from metadata",()=>{
    const action={id:"test",target:"",targetLabel:"Save",confirmation:true,...form("sp_RecordRepairLaborCost")};
    const html=renderToStaticMarkup(<MetadataForm action={action} onExecute={async()=>({warnings:false})} onSuccess={()=>{}} onExpire={()=>{}} onRefresh={()=>{}} confirmationText="Confirm recorded expense"/>);
    expect(html).toContain('name="actualLaborCost"');expect(html).toContain('inputMode="decimal"');expect(action.fields[0]).toMatchObject({min:0,max:99999999.99});
    expect(html).toContain("blank means unknown");expect(html).toContain('name="reason"');
  });
  it("preserves missing versus deliberate zero and rejects excess precision and missing reasons",()=>{
    const fields=form("sp_RecordRepairLaborCost").fields;
    expect(validateActionValues(fields,{actualLaborCost:"",reason:"Pending approval"}).values).toEqual({reason:"Pending approval"});
    expect(validateActionValues(fields,{actualLaborCost:"0.00",reason:"Approved zero"}).values.actualLaborCost).toBe("0.00");
    for(const value of ["-0.01","1.001","100000000.00","1e3"])expect(validateActionValues(fields,{actualLaborCost:value,reason:"Invalid"}).errors.actualLaborCost).toBeTruthy();
    expect(validateActionValues(fields,{actualLaborCost:"1.25",reason:""}).errors.reason).toBeTruthy();
  });
  it("references the approved region lookup and accepts Unknown ID zero",()=>{
    const fields=form("sp_SetAppointmentRegion").fields;
    expect(fields[0]).toMatchObject({key:"regionId",kind:"record",reference:"regions",min:0});
    expect(validateActionValues(fields,{regionId:0,reason:"Missing location"}).errors).toEqual({});
    expect(validateActionValues(fields,{regionId:-1,reason:"Invalid"}).errors.regionId).toBeTruthy();
  });
});
