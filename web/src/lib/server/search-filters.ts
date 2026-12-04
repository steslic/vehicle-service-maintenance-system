import "server-only";
import { ApiError } from "./api-errors";

export type SearchFilters = { actorUserId?: number | "unknown"; from?: string; to?: string };
export function singleFilter(params: URLSearchParams, key: string, code: string) {
  const values = params.getAll(key);
  if (values.length > 1 || (values.length && !values[0].trim())) throw new ApiError(400, code, "Filters must be single nonempty values.");
  return values[0];
}
export function positiveFilter(value: string, code: string) {
  if (!/^[1-9][0-9]*$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) > 2147483647) throw new ApiError(400, code, "Use a positive 32-bit integer ID.");
  return Number(value);
}
export function parseSearchFilters(params: URLSearchParams, code: string): SearchFilters {
  const result: SearchFilters = {};
  const actor = singleFilter(params, "actorUserId", code);
  if (actor !== undefined) result.actorUserId = actor === "unknown" ? actor : positiveFilter(actor, code);
  for (const key of ["from", "to"] as const) {
    const value = singleFilter(params, key, code);
    if (value !== undefined) {
      const date = new Date(`${value}T00:00:00.000Z`);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < "1000-01-01" || value >= "9999-12-31"
          || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) throw new ApiError(400, code, "Use valid UTC calendar dates.");
      result[key] = value;
    }
  }
  if (result.from && result.to && result.from > result.to) throw new ApiError(400, code, "The start date must not follow the end date.");
  return result;
}
export function searchWhere(filters: SearchFilters, actorColumn: string, timestampColumn: string) {
  const clauses: string[] = []; const values: (string | number)[] = [];
  if (filters.actorUserId === "unknown") clauses.push(`${actorColumn} IS NULL`);
  else if (filters.actorUserId !== undefined) { clauses.push(`${actorColumn} = ?`); values.push(filters.actorUserId); }
  if (filters.from) { clauses.push(`${timestampColumn} >= ?`); values.push(filters.from); }
  if (filters.to) { clauses.push(`${timestampColumn} < DATE_ADD(?, INTERVAL 1 DAY)`); values.push(filters.to); }
  return { clauses, values };
}
