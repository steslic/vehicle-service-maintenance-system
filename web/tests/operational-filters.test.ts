import { describe, expect, it } from "vitest";
import { parseOperationalFilters } from "../src/lib/server/operational-filters";
import { dashboardLinks, listHref, type ListView } from "../src/lib/operational-contract";

const parse = (query: string, view: ListView = "appointments") => parseOperationalFilters(new URLSearchParams(query), view);

describe("operational filter syntax and metric navigation", () => {
  it.each(["appointments", "repairs", "invoices", "parts"] as const)("defaults %s to an unfiltered list", (view) => {
    expect(parse("", view)).toEqual({});
  });
  it("accepts leap days and database-controlled statuses", () => {
    expect(parse("date=2024-02-29&status=Checked+In")).toEqual({ date: "2024-02-29", status: "Checked In" });
  });
  it.each(["date=2026-02-29", "date=2026-04-31", "date=2026-13-01", "date=2026-1-01", "date=0000-01-01", "date=9999-12-31", "date=", "date=2026-01-01&date=2026-01-02", "status=", "status=%00", "status=Scheduled&status=Completed", `status=${"x".repeat(31)}`, "dateField=completion", "lowInventory=true"])("rejects invalid appointment filters %s", (query) => {
    expect(() => parse(query)).toThrow(expect.objectContaining({ status: 400, code: "INVALID_FILTER" }));
  });
  it.each(["dateField=completion", "date=2026-12-02&dateField=DROP", "date=2026-12-02&dateField=repair&dateField=completion"])("rejects invalid repair date selectors %s", (query) => {
    expect(() => parse(query, "repairs")).toThrow();
  });
  it.each(["lowInventory=1", "lowInventory=true&lowInventory=false", "date=2026-12-02", "status=Active"])("rejects invalid inventory filters %s", (query) => {
    expect(() => parse(query, "parts")).toThrow();
  });
  it("round-trips every metric link to its matching server filter", () => {
    const date = "2026-12-02";
    const links = dashboardLinks(date);
    const read = (link: string, view: ListView) => parse(new URL(link, "https://app.invalid").search.slice(1), view);
    expect(read(links.appointments, "appointments")).toEqual({ date });
    expect(read(links.repairs, "repairs")).toEqual({ date, dateField: "repair" });
    expect(read(links.completed, "repairs")).toEqual({ date, dateField: "completion" });
    expect(read(links.revenue, "invoices")).toEqual({ date, status: "Finalized" });
    expect(read(links.inventory, "parts")).toEqual({ lowInventory: true });
    expect(read(listHref("appointments", { date, status: "Checked In" }), "appointments")).toEqual({ date, status: "Checked In" });
    expect(read(listHref("repairs", { status: "In Progress" }), "repairs")).toEqual({ status: "In Progress" });
  });
});
