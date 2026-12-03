import "server-only";
import type { RowDataPacket } from "mysql2/promise";
import type { RecordOptionPage } from "../record-options";
import { ApiError } from "./api-errors";
import { appointmentCreationAction } from "./appointment-creation";
import { parsePagination } from "./pagination";
import { authorizedReadSnapshot } from "./read-authorization";
import { safeCount } from "./read-snapshot";
import type { WorkflowActor } from "./workflow-contract";

function invalid(): never { throw new ApiError(400, "INVALID_APPOINTMENT_OPTIONS", "Select a supported record list and valid filters."); }

export function parseAppointmentOptions(params: URLSearchParams) {
  if ([...params.keys()].some(key => !["resource", "parentId", "q", "page", "pageSize"].includes(key))
      || [...new Set(params.keys())].some(key => params.getAll(key).length !== 1)) invalid();
  const resource = params.get("resource");
  if (resource !== "customers" && resource !== "vehicles" && resource !== "technicians") invalid();
  const parent = params.get("parentId");
  if (resource === "vehicles" ? !parent || !/^[1-9]\d*$/.test(parent) || !Number.isSafeInteger(Number(parent)) || Number(parent) > 2147483647 : parent !== null) invalid();
  const q = (params.get("q") ?? "").trim();
  if (q.length > 100 || /[\x00-\x1f\x7f]/.test(q)) invalid();
  return { resource, parentId: parent === null ? undefined : Number(parent), q, ...parsePagination(params) } as const;
}

/** Narrow booking-only projections; no contact details, VIN or arbitrary tables.
 * Counts, data, current role and exact delegation share one authorized snapshot. */
export async function listAppointmentOptions(filters: ReturnType<typeof parseAppointmentOptions>, actor: WorkflowActor): Promise<RecordOptionPage> {
  return authorizedReadSnapshot("appointment-options", { ...actor, resource: "appointment-options" }, async (connection, scope) => {
    if (scope.scope !== "shop" || !await appointmentCreationAction(connection, scope.userId)) throw new ApiError(403, "FORBIDDEN", "Access denied.");
    const source = {
      customers: { table: "Customer", id: "CustomerID", label: "CONCAT(Name, ' (#', CustomerID, ')')", search: "Name", where: "", values: [] as (string | number)[] },
      vehicles: { table: "Vehicle", id: "VehicleID", label: "CONCAT(Year, ' ', Make, ' ', Model, ' (#', VehicleID, ')')", search: "CONCAT(Year, ' ', Make, ' ', Model)", where: "CustomerID = ?", values: [filters.parentId!] as (string | number)[] },
      technicians: { table: "Technician", id: "TechnicianID", label: "CONCAT(Name, ' (#', TechnicianID, ')')", search: "Name", where: "ActiveStatus = 1", values: [] as (string | number)[] },
    }[filters.resource];
    const clauses = source.where ? [source.where] : [];
    const values = [...source.values];
    if (filters.q) {
      clauses.push(`(${source.search} LIKE ? ESCAPE '!' OR CAST(${source.id} AS CHAR) = ?)`);
      values.push(`%${filters.q.replace(/[!%_]/g, character => `!${character}`)}%`, filters.q);
    }
    const where = clauses.length ? ` WHERE ${clauses.join(" AND ")}` : "";
    const [counts] = await connection.execute<(RowDataPacket & { total: number | string })[]>({
      sql: `SELECT COUNT(*) AS total FROM ${source.table}${where}`, timeout: 5000,
    }, values);
    const [records] = await connection.execute<(RowDataPacket & { value: number; label: string })[]>({
      sql: `SELECT ${source.id} AS value, ${source.label} AS label FROM ${source.table}${where} ORDER BY ${source.id} ASC LIMIT ? OFFSET ?`, timeout: 5000,
    }, [...values, filters.pageSize, filters.offset]);
    return { records: records.map(({ value, label }) => ({ value, label })), total: safeCount(counts[0].total), page: filters.page, pageSize: filters.pageSize };
  });
}
