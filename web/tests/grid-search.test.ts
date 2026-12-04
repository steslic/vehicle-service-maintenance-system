import { describe, expect, it } from "vitest";
import { gridOrder, parseGridSort } from "../src/lib/server/grid-sort";
import { parseAuditFilters } from "../src/lib/server/audit-filters";
import { parseHistoryFilters } from "../src/lib/server/history-filters";
import { parseOperationalFilters } from "../src/lib/server/operational-filters";
import { searchWhere } from "../src/lib/server/search-filters";
import { gridHref, gridSortKeys } from "../src/lib/grid-contract";
import { historyHref, recordHref } from "../src/lib/audit-contract";

describe("server-owned grid ordering", () => {
  it("preserves defaults and uniquely breaks sort ties", () => {
    expect(gridOrder("appointments")).toBe("AppointmentDateTime ASC, AppointmentID ASC");
    expect(gridOrder("audit")).toBe("a.Timestamp DESC, a.AuditLogID DESC");
    expect(gridOrder("parts", { key: "quantityOnHand", direction: "desc" })).toBe("QuantityOnHand DESC, PartID DESC");
    expect(gridOrder("invoices", { key: "totalAmount", direction: "asc" })).toBe("Invoice.TotalAmount ASC, InvoiceID ASC");
    expect(gridOrder("history", { key: "version", direction: "asc" })).toBe("h.HistoryVersion ASC, h.HistoryID ASC");
    expect(gridOrder("audit", { key: "auditId", direction: "desc" })).toBe("a.AuditLogID DESC");
  });
  it("maps every advertised key to a fixed server column", () => {
    for (const [resource, keys] of Object.entries(gridSortKeys)) for (const key of keys) {
      const sort = parseGridSort(new URLSearchParams({ sort: key, direction: "desc" }), resource as keyof typeof gridSortKeys);
      expect(gridOrder(resource as keyof typeof gridSortKeys, sort)).toMatch(/ DESC/);
    }
  });
  it.each(["sort=Status", "sort=PasswordHash", "sort=timestamp&sort=action", "direction=asc", "sort=timestamp&direction=asc&direction=desc", "sort=timestamp&direction=DESC", "sort=timestamp&direction=desc;DROP TABLE AuditLog", "sort=timestamp%20DESC"])("rejects unsafe or ambiguous ordering %s", query => {
    expect(() => parseGridSort(new URLSearchParams(query), "audit")).toThrow();
  });
  it("accepts sorts without changing operational filter predicates", () => {
    expect(parseOperationalFilters(new URLSearchParams("status=Open&sort=repairId&direction=desc"), "repairs"))
      .toEqual({ status: "Open", sort: { key: "repairId", direction: "desc" } });
  });
});

describe("who/what/when search", () => {
  it("parses combined audit filters and binds all values", () => {
    const filters = parseAuditFilters(new URLSearchParams("entityType=Repair&entityId=11&actorUserId=3&action=Update&from=2026-12-01&to=2026-12-03&auditId=44&sort=actorUserId&direction=asc"));
    expect(filters).toMatchObject({ entityType: "Repair", entityId: 11, actorUserId: 3, action: "Update", from: "2026-12-01", to: "2026-12-03", auditId: 44 });
    expect(searchWhere(filters, "a.UserID", "a.Timestamp")).toEqual({ clauses: ["a.UserID = ?", "a.Timestamp >= ?", "a.Timestamp < DATE_ADD(?, INTERVAL 1 DAY)"], values: [3, "2026-12-01", "2026-12-03"] });
  });
  it("supports explicitly unknown attribution without inventing an actor", () => {
    expect(searchWhere(parseAuditFilters(new URLSearchParams("actorUserId=unknown")), "a.UserID", "a.Timestamp"))
      .toEqual({ clauses: ["a.UserID IS NULL"], values: [] });
  });
  it("preserves composite signed history keys alongside actor/date search", () => {
    const params = new URLSearchParams({ entityType: "EstimateLineItem", recordId: '{"EstimateID":8,"LineNumber":-1}', actorUserId: "2", from: "2026-12-01", sort: "version" });
    expect(parseHistoryFilters(params)).toMatchObject({ recordId: { EstimateID: 8, LineNumber: -1 }, actorUserId: 2, from: "2026-12-01", sort: { key: "version", direction: "asc" } });
  });
  it.each(["actorUserId=0", "actorUserId=01", "actorUserId=1.5", "actorUserId=1 OR 1=1", "actorUserId=1&actorUserId=2", "from=2026-02-29", "from=2026-12-04&to=2026-12-03", "from=2026-12-01&from=2026-12-02", "to=9999-12-31", "to=", "auditId=0", "action=", "action=Update&action=Create"])("rejects malformed audit search %s", query => {
    expect(() => parseAuditFilters(new URLSearchParams(query))).toThrow();
  });
  it("keeps filter and sort state while resetting page for grid changes", () => {
    const params = new URLSearchParams("entityType=Repair&actorUserId=3&from=2026-12-01&page=5&pageSize=25");
    const url = new URL(gridHref("/audit", params, { sort: "timestamp", direction: "asc", page: "1" }), "https://app.example.invalid");
    expect(url.searchParams.get("actorUserId")).toBe("3"); expect(url.searchParams.get("from")).toBe("2026-12-01"); expect(url.searchParams.get("page")).toBe("1");
  });
});

describe("safe entity navigation", () => {
  it("reuses supported current detail views and preserves complete history keys", () => {
    expect(recordHref("Repair", 11)).toBe("/repairs/11"); expect(recordHref("UserAccount", 1)).toBeUndefined();
    expect(recordHref("Invoice", { InvoiceID: 3 })).toBe("/invoices/3");
    const url = new URL(historyHref("EstimateLineItem", { EstimateID: 8, LineNumber: -1 })!, "https://app.example.invalid");
    expect(JSON.parse(url.searchParams.get("recordId")!)).toEqual({ EstimateID: 8, LineNumber: -1 });
    expect(historyHref("Repair", 0)).toBeUndefined(); expect(historyHref("EstimateLineItem", 8)).toBeUndefined();
  });
});
