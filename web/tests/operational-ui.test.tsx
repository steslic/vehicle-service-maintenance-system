import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { DashboardSummary } from "../src/components/dashboard-summary";
import { OperationalList } from "../src/components/operational-list";
import { ReadState } from "../src/components/read-state";
import { AccessProvider } from "../src/components/access-provider";
import { fetchRead, formatAmount, ReadError } from "../src/lib/client-api";
import type { Dashboard } from "../src/lib/operational-contract";

const search = vi.hoisted(() => ({ value: "date=2026-12-02&status=Finalized&page=2&pageSize=1" }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(search.value), useRouter: () => ({ push: vi.fn() }) }));
afterEach(() => vi.unstubAllGlobals());

const data: Dashboard = {
  date: "2026-12-02", timeZone: "UTC",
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
  it("keeps filters and page size on Previous and Next links", () => {
    const html = renderToStaticMarkup(<OperationalList view="invoices" data={{ records: [{ invoiceId: 10, appointmentId: 20, invoiceDate: "2026-12-02", status: "Finalized", totalAmount: "12.34" }], total: 3, page: 2, pageSize: 1 }} />);
    expect(html).toContain("3 matching records");
    expect(html).toContain("12.34");
    expect(html).toContain("date=2026-12-02&amp;status=Finalized&amp;page=1&amp;pageSize=1");
    expect(html).toContain("date=2026-12-02&amp;status=Finalized&amp;page=3&amp;pageSize=1");
  });
  it("shows an empty page with a filtered first-page link", () => {
    const html = renderToStaticMarkup(<OperationalList view="invoices" data={{ records: [], total: 0, page: 2, pageSize: 1 }} />);
    expect(html).toContain("No records on this page");
    expect(html).toContain("date=2026-12-02&amp;status=Finalized&amp;page=1&amp;pageSize=1");
    expect(html).toContain('aria-disabled="true"');
  });
  it.each([
    [false, undefined, "Connect to view operations"],
    [true, undefined, "Loading operations"],
    [true, new ReadError(401, "INVALID_AUTHENTICATION"), "invalid or expired"],
    [true, new ReadError(403, "FORBIDDEN"), "Access restricted"],
    [true, new ReadError(503, "DATABASE_UNAVAILABLE"), "service is unavailable"],
    [true, new ReadError(503, "AUTHENTICATION_UNAVAILABLE"), "Identity provider settings are unavailable"],
  ] as const)("renders connection/loading/authorization/error state %#", (connected, error, message) => {
    const html = renderToStaticMarkup(<ReadState connected={connected} error={error} retry={() => {}} />);
    expect(html).toContain(message);
    expect(html).not.toContain("Daily revenue");
  });
  it("starts disconnected with a masked token field", () => {
    const html = renderToStaticMarkup(<AccessProvider><p>Workspace</p></AccessProvider>);
    expect(html).toContain('type="password"');
    expect(html).toContain('autoComplete="off"');
    expect(html).toContain("Kept in memory");
  });
});

describe("authenticated client reads and decimal display", () => {
  it("sends the token only in a bearer header on the protected API request", async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json(data));
    vi.stubGlobal("fetch", fetch);
    const signal = new AbortController().signal;
    expect(await fetchRead("/api/dashboard", "provider-token", signal)).toEqual(data);
    expect(fetch).toHaveBeenCalledWith("/api/dashboard", { headers: { Authorization: "Bearer provider-token" }, cache: "no-store", credentials: "omit", signal });
  });
  it("does not display raw server errors", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ error: { code: "FORBIDDEN", message: "private SQL sentinel" } }, { status: 403 })));
    await expect(fetchRead("/api/parts", "token")).rejects.toThrow("current permissions");
  });
  it.each([["0.00", "0.00"], ["0", "0.00"], ["0.1", "0.10"], ["1234.56", "1,234.56"], ["9007199254740993.01", "9,007,199,254,740,993.01"]])("formats exact decimal %s", (input, output) => {
    expect(formatAmount(input)).toBe(output);
  });
});
