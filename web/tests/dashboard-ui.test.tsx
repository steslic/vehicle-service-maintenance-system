// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OperationalApp } from "../src/components/operational-app";
import { fixtureFilterMetadata } from "./support/filter-metadata-fixtures";
import type { Dashboard } from "../src/lib/operational-contract";

const state=vi.hoisted(()=>({query:"",expire:vi.fn(),push:vi.fn()}));
vi.mock("next/navigation",()=>({useSearchParams:()=>new URLSearchParams(state.query),useRouter:()=>({push:state.push})}));
vi.mock("../src/components/access-provider",()=>({useAccessSession:()=>({authenticated:true,generation:1,expire:state.expire,permissions:{resources:["dashboard"],maintenance:{}}})}));
vi.mock("../src/components/operations-nav",()=>({OperationsWorkspace:({children}:{children:ReactNode})=><>{children}</>,operationTitles:{dashboard:"Operational dashboard"}}));

let container:HTMLDivElement,root:Root;
const settle=()=>act(async()=>{await new Promise(resolve=>setTimeout(resolve,0));});
const summary=(date:string,count:number):Dashboard=>{
  const filters=fixtureFilterMetadata("appointments");filters.fields=filters.fields.filter(field=>field.key==="date");
  return {date,timeZone:"UTC",filters,daily:{appointmentsScheduled:count,appointmentsByStatus:[],repairsDated:0,repairsCompleted:0,revenue:"0.00"},repairsByStatus:[],lowInventoryParts:0};
};
beforeEach(()=>{state.query="";vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);container=document.createElement("div");document.body.append(container);root=createRoot(container);});
afterEach(async()=>{await act(async()=>root.unmount());container.remove();vi.unstubAllGlobals();vi.clearAllMocks();});

describe("daily dashboard read lifecycle",()=>{
  it("shows loading, discards stale dates and navigates from the selected metric",async()=>{
    const pending:((response:Response)=>void)[]=[];
    const fetch=vi.fn((_path:string)=>new Promise<Response>(resolve=>pending.push(resolve)));vi.stubGlobal("fetch",fetch);
    await act(async()=>root.render(<OperationalApp view="dashboard"/>));
    expect(container.textContent).toContain("Loading operations");
    state.query="date=2026-12-01";
    await act(async()=>root.render(<OperationalApp view="dashboard"/>));
    await act(async()=>pending[0](Response.json(summary("2026-11-30",99))));await settle();
    expect(container.querySelector(".metric-card")).toBeNull();
    await act(async()=>pending[1](Response.json(summary("2026-12-01",3))));await settle();
    expect(container.querySelector('a.metric-card[href="/appointments?date=2026-12-01"]')!.textContent).toContain("3");
    state.query="date=2026-12-02";await act(async()=>root.render(<OperationalApp view="dashboard"/>));
    expect(container.querySelector(".metric-card")).toBeNull();
    await act(async()=>pending[2](Response.json(summary("2026-12-02",0))));await settle();
    expect(container.querySelector<HTMLInputElement>('input[name="date"]')!.value).toBe("2026-12-02");
    expect(container.querySelector('a.metric-card[href="/appointments?date=2026-12-02"]')!.textContent).toContain("0");
    expect(fetch.mock.calls.map(call=>call[0])).toEqual(["/api/dashboard","/api/dashboard?date=2026-12-01","/api/dashboard?date=2026-12-02"]);
  });

  it.each([[403,"FORBIDDEN","Access restricted"],[503,"GUI_METADATA_UNAVAILABLE","Screen configuration unavailable"]] as const)("hides metrics on %s and supports retry",async(status,code,message)=>{
    const fetch=vi.fn().mockResolvedValueOnce(Response.json({error:{code,message:"Private SQL sentinel"}},{status})).mockResolvedValueOnce(Response.json(summary("2026-12-02",1)));
    vi.stubGlobal("fetch",fetch);await act(async()=>root.render(<OperationalApp view="dashboard"/>));await settle();
    expect(container.textContent).toContain(message);expect(container.textContent).not.toContain("Private SQL sentinel");expect(container.querySelector(".metric-card")).toBeNull();
    await act(async()=>[...container.querySelectorAll("button")].find(button=>button.textContent==="Try again")!.click());await settle();
    expect(container.querySelector(".metric-card")).not.toBeNull();
  });
});
