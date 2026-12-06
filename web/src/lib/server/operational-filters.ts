import "server-only";
import { ApiError } from "./api-errors";
import type { ListView } from "../operational-contract";
import type { GridSort } from "../grid-contract";
import { parseGridSort } from "./grid-sort";

export type OperationalFilters = { date?: string; status?: string; dateField?: "repair" | "completion"; lowInventory?: boolean; sort?: GridSort };

function invalid(): never {
  throw new ApiError(400, "INVALID_FILTER", "Use a valid calendar date, status, dateField, or lowInventory filter for this list.");
}

export function parseOperationalFilters(params: URLSearchParams, view: ListView): OperationalFilters {
  const allowed = view === "parts" ? ["lowInventory"]
    : view === "repairs" ? ["date", "status", "dateField"] : ["date", "status"];
  for (const key of ["date", "status", "dateField", "lowInventory"]) {
    if (params.has(key) && (!allowed.includes(key) || params.getAll(key).length !== 1)) invalid();
  }
  const filters: OperationalFilters = {};
  const sort = parseGridSort(params, view);
  if (sort) filters.sort = sort;
  if (params.has("date")) {
    const date = params.get("date")!;
    // MySQL DATE range; leave room for the exclusive next-day bound.
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < "1000-01-01" || date >= "9999-12-31") invalid();
    const parsed = new Date(`${date}T00:00:00.000Z`);
    if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) invalid();
    filters.date = date;
  }
  if (params.has("status")) {
    const status = params.get("status")!;
    if (!status.trim() || status.length > 30 || /[\u0000-\u001f\u007f]/.test(status)) invalid();
    filters.status = status;
  }
  if (params.has("dateField")) {
    const field = params.get("dateField");
    if (!filters.date || (field !== "repair" && field !== "completion")) invalid();
    filters.dateField = field;
  }
  if (params.has("lowInventory")) {
    if (!["true", "false"].includes(params.get("lowInventory")!)) invalid();
    filters.lowInventory = params.get("lowInventory") === "true";
  }
  return filters;
}

/** Column identifiers come only from server-owned callers, never URL values. */
export function operationalWhere(filters: OperationalFilters, dateColumn: string, statusColumn = "Status") {
  const clauses: string[] = [];
  const values: (string | number)[] = [];
  if (filters.date) {
    clauses.push(`${dateColumn} >= ? AND ${dateColumn} < DATE_ADD(?, INTERVAL 1 DAY)`);
    values.push(filters.date, filters.date);
  }
  if (filters.status) { clauses.push(`${statusColumn} = ?`); values.push(filters.status); }
  if (filters.lowInventory) clauses.push("QuantityOnHand < MinimumInventoryLevel");
  return { clauses, values };
}
