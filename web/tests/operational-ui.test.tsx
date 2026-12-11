import { fixtureGuiCatalog } from "./support/gui-fixtures";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { DashboardSummary } from "../src/components/dashboard-summary";
import { OperationalList } from "../src/components/operational-list";
import { ReadState } from "../src/components/read-state";
import { AccessProvider } from "../src/components/access-provider";
import { fetchRead, formatAmount, ReadError } from "../src/lib/client-api";
import type { Dashboard } from "../src/lib/operational-contract";
import { fixtureFilterMetadata } from "./support/filter-metadata-fixtures";

const search = vi.hoisted(() => ({ value: "date=2026-12-02&status=Finalized&page=2&pageSize=1" }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(search.value), useRouter: () => ({ push: vi.fn() }) }));
afterEach(() => vi.unstubAllGlobals());

const data: Dashboard = {
  date: "2026-12-02", timeZone: "UTC",
  filters: fixtureFilterMetadata("appointments"),
  daily: { appointmentsScheduled: 2, appointmentsByStatus: [{ status: "Checked In", count: 2 }], repairsDated: 1, repairsCompleted: 1, revenue: "1234.56" },
  repairsByStatus: [{ status: "In Progress", count: 3 }], lowInventoryParts: 4,
};

describe("dashboard presentation and drill-down navigation", () => {
  it("renders API values, all metric destinations, and date/status links with definitions", () => {
    const html = renderToStaticMarkup(<DashboardSummary data={data} />);
    for (const href of ["/appointments?date=2026-12-02", "/repairs?date=2026-12-02&amp;dateField=repair", "/repairs?date=2026-12-02&amp;dateField=completion", "/invoices?date=2026-12-02&amp;status=Finalized", "/parts?lowInventory=true", "/appointments?date=2026-12-02&amp;status=Checked+In", "/repairs?status=In+Progress"]) expect(html).toContain(`href="${href}"`);
    expect(html).toContain("1,234.56");
    expect(html).toContain("Draft invoices are excluded");
    expect(html).toContain("schema has no payment or currency fields");
  });
  it("shows real zero values and empty breakdowns", () => {
    const html = renderToStaticMarkup(<DashboardSummary data={{ ...data, daily: { appointmentsScheduled: 0, appointmentsByStatus: [], repairsDated: 0, repairsCompleted: 0, revenue: "0.00" }, repairsByStatus: [], lowInventoryParts: 0 }} />);
    expect(html).toContain("0.00");
    expect(html.match(/No records in this period/g)).toHaveLength(2);
  });
  it("uses catalog labels while preserving raw status codes in zero-count drill-down links", () => {
    const html=renderToStaticMarkup(<DashboardSummary data={{...data,daily:{...data.daily,appointmentsByStatus:[{status:"In Progress",label:"Catalog active appointments",count:0}]}}}/>);
    expect(html).toContain("Catalog active appointments");
    expect(html).toContain('href="/appointments?date=2026-12-02&amp;status=In+Progress"');
  });
  it("keeps filters and page size on Previous and Next links", () => {
    const html = renderToStaticMarkup(<OperationalList screen={fixtureGuiCatalog().screen("invoices")} view="invoices" data={{ records: [{ invoiceId: 10, appointmentId: 20, invoiceDate: "2026-12-02", status: "Finalized", totalAmount: "12.34" }], total: 3, page: 2, pageSize: 1 }} />);
    expect(html).toContain("3 matching records");
    expect(html).toContain("12.34");
    expect(html).toContain("date=2026-12-02&amp;status=Finalized&amp;page=1&amp;pageSize=1");
    expect(html).toContain("date=2026-12-02&amp;status=Finalized&amp;page=3&amp;pageSize=1");
  });
  it("shows an empty page with a filtered first-page link", () => {
    const html = renderToStaticMarkup(<OperationalList screen={fixtureGuiCatalog().screen("invoices")} view="invoices" data={{ records: [], total: 0, page: 2, pageSize: 1 }} />);
    expect(html).toContain("No records on this page");
    expect(html).toContain("date=2026-12-02&amp;status=Finalized&amp;page=1&amp;pageSize=1");
    expect(html).toContain('aria-disabled="true"');
  });
  it.each([
    [false, undefined, "Sign in to view operations"],
    [true, undefined, "Loading operations"],
    [true, new ReadError(401, "INVALID_AUTHENTICATION"), "invalid or expired"],
    [true, new ReadError(403, "FORBIDDEN"), "Access restricted"],
    [true, new ReadError(503, "DATABASE_UNAVAILABLE"), "service is unavailable"],
    [true, new ReadError(503, "AUTHENTICATION_UNAVAILABLE"), "Identity provider settings are unavailable"],
    [true, new ReadError(503, "GUI_METADATA_UNAVAILABLE"), "Screen configuration unavailable"],
  ] as const)("renders connection/loading/authorization/error state %#", (connected, error, message) => {
    const html = renderToStaticMarkup(<ReadState connected={connected} error={error} retry={() => {}} />);
    expect(html).toContain(message);
    expect(html).not.toContain("Daily revenue");
  });
  it("offers provider sign in without a token field", () => {
    const html = renderToStaticMarkup(<AccessProvider><p>Workspace</p></AccessProvider>);
    expect(html).toContain('action="/api/auth/login"');
    expect(html).toContain("Sign In");
    expect(html).not.toContain('type="password"');
  });
  it("opens appointments through vehicle labels while retaining the internal record key",()=>{
    const row={appointmentId:42,vehicleId:3,technicianId:1,appointmentDateTime:"2026-12-06 09:00:00",status:"Scheduled",estimatedDuration:60,
      vehicle:"2024 Honda Civic",vin:"AUTHORIZEDVIN1234",assignedTechnician:"You",serviceRequestDescription:"Inspect warning light",regionName:"Unknown"};
    const html=renderToStaticMarkup(<OperationalList view="appointments" screen={fixtureGuiCatalog().screen("appointments")} data={{records:[row],page:1,pageSize:25,total:1}}/>);
    expect(html).toContain('href="/appointments/42"');expect(html).toContain("2024 Honda Civic");expect(html).toContain("Inspect warning light");
    expect(html).not.toContain("AUTHORIZEDVIN1234");expect(html).not.toContain("Vehicle ID");expect(html).not.toContain("Technician ID");
  });
  it.each(["Unknown","Northeast","West"])("renders the assigned region %s from grid metadata",regionName=>{
    const row={appointmentId:42,vehicleId:3,technicianId:1,appointmentDateTime:"2026-12-06 09:00:00",status:"Scheduled",estimatedDuration:60,
      vehicle:"2024 Honda Civic",vin:"AUTHORIZEDVIN1234",assignedTechnician:"You",serviceRequestDescription:"Inspect warning light",regionName};
    const html=renderToStaticMarkup(<OperationalList view="appointments" screen={fixtureGuiCatalog().screen("appointments")} data={{records:[row],page:1,pageSize:25,total:1}}/>);
    expect(html).toContain(">Region<");expect(html).toContain(regionName);
    expect(html).toContain('href="/appointments/42"');expect(html).not.toContain("Region ID");
  });
  it("preserves inventory name links and availability alongside the primary ID",()=>{
    const html=renderToStaticMarkup(<OperationalList view="parts" screen={fixtureGuiCatalog().screen("parts")} data={{records:[{partId:17,partNumber:"FILTER-10",partName:"Oil filter",quantityOnHand:2,minimumInventoryLevel:5,active:1,availability:"Low stock"}],page:1,pageSize:25,total:1}}/>);
    expect(html).toContain('href="/parts/17"');expect(html).toContain("Oil filter");expect(html).toContain("FILTER-10");expect(html).toContain("Low stock");
    expect(html).toContain("Part ID");expect(html).not.toContain("Unit cost");
  });
  it.each([
    {view:"appointments",key:"appointmentId",id:42,label:"Appointment ID",name:"2024 Honda Civic",row:{appointmentId:42,vehicleId:3,technicianId:1,appointmentDateTime:"2026-12-06 09:00:00",status:"Scheduled",estimatedDuration:60,vehicle:"2024 Honda Civic",vin:"PRIVATEVIN1234567",assignedTechnician:"You",serviceRequestDescription:"Inspection",regionName:"Unknown"}},
    {view:"repairs",key:"repairId",id:9,label:"Repair ID",name:"Oil change",row:{repairId:9,appointmentId:42,repairDateTime:"2026-12-06 10:00:00",completionDateTime:null,status:"Open",vehicleId:3,technicianId:1,vehicle:"2024 Honda Civic",vin:"PRIVATEVIN1234567",assignedTechnician:"You",appointmentDateTime:"2026-12-06 09:00:00",appointmentStatus:"Scheduled",repairType:"Oil change",repairDescription:"Replace oil",laborHours:null,partsUsed:0}},
    {view:"parts",key:"partId",id:17,label:"Part ID",name:"Oil filter",row:{partId:17,partNumber:"FILTER-10",partName:"Oil filter",quantityOnHand:2,minimumInventoryLevel:5,active:1,availability:"Low stock"}},
    {view:"invoices",key:"invoiceId",id:5,label:"Invoice ID",name:null,row:{invoiceId:5,appointmentId:42,invoiceDate:"2026-12-06",status:"Finalized",totalAmount:"12.34"}},
  ] as const)("links the first $view primary ID while retaining name links, filters and pagination",({view,key,id,label,name,row})=>{
    const screen=fixtureGuiCatalog().screen(view);
    const html=renderToStaticMarkup(<OperationalList view={view} screen={screen} data={{records:[row],page:2,pageSize:1,total:3}}/>);
    const header=html.match(/<th\b[^>]*>([\s\S]*?)<\/th>/)?.[1];
    const cell=html.match(/<tbody\b[^>]*><tr\b[^>]*><td\b[^>]*>([\s\S]*?)<\/td>/)?.[1];
    expect(header).toContain(`aria-label="Sort by ${label}"`);
    expect(cell).toContain(`href="/${view}/${id}"`);expect(cell).toContain(`>${id}</a>`);
    expect(html).toContain(`aria-label="Open ${view}: ${id}"`);
    if(name)expect(html).toContain(`aria-label="Open ${view}: ${name}"`);
    expect(html.split(`href="/${view}/${id}"`).length-1).toBe(name ? 2 : 1);
    expect(html).toContain(`sort=${key}&amp;direction=asc`);
    expect(html).toContain("date=2026-12-02&amp;status=Finalized&amp;page=3&amp;pageSize=1");
    for(const hidden of ["Vehicle ID","Technician ID","Region ID","User ID","PRIVATEVIN1234567"])expect(html).not.toContain(hidden);
  });
});

describe("authenticated client reads and decimal display", () => {
  it("uses the server-managed same-origin session without a browser token", async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json(data));
    vi.stubGlobal("fetch", fetch);
    const signal = new AbortController().signal;
    expect(await fetchRead("/api/dashboard", signal)).toEqual(data);
    expect(fetch).toHaveBeenCalledWith("/api/dashboard", { cache: "no-store", credentials: "same-origin", signal });
  });
  it("does not display raw server errors", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ error: { code: "FORBIDDEN", message: "private SQL sentinel" } }, { status: 403 })));
    await expect(fetchRead("/api/parts")).rejects.toThrow("current permissions");
  });
  it.each([["0.00", "0.00"], ["0", "0.00"], ["0.1", "0.10"], ["1234.56", "1,234.56"], ["9007199254740993.01", "9,007,199,254,740,993.01"]])("formats exact decimal %s", (input, output) => {
    expect(formatAmount(input)).toBe(output);
  });
});
