import "server-only";
import type { RowDataPacket } from "mysql2/promise";
import type { Pagination } from "./pagination";
import { safeCount } from "./read-snapshot";
import { authorizedReadSnapshot } from "./read-authorization";
import type { ReadAccess } from "./read-policy";
import { operationalWhere, parseOperationalFilters, type OperationalFilters } from "./operational-filters";
import { configuredFilterParameters } from "./filter-metadata";
import type { Appointment } from "../operational-contract";
import { recordReadSource } from "./record-schema";
import { gridOrder } from "./grid-sort";

export type { Appointment } from "../operational-contract";

export async function listAppointments({ page, pageSize, offset }: Pagination, access: ReadAccess<"appointments">, filters: OperationalFilters = {}) {
  return authorizedReadSnapshot("appointments", access, async (connection, scope) => {
    filters = {...filters, ...parseOperationalFilters(await configuredFilterParameters(connection, "appointments", filters), "appointments")};
    const source = recordReadSource("appointments", scope);
    const { clauses, values } = operationalWhere(filters, "AppointmentDateTime");
    if (scope.scope === "assigned") { clauses.unshift("TechnicianID = ?"); values.unshift(scope.technicianId!); }
    const where = clauses.length ? ` WHERE ${clauses.join(" AND ")}` : "";
    const [counts] = await connection.execute<(RowDataPacket & { total: number | string })[]>({
      sql: `SELECT COUNT(*) AS total FROM ServiceAppointment${where}`,
      timeout: 5000,
    }, values);
    const [records] = await connection.execute<(RowDataPacket & Appointment)[]>(
      {
        sql: `SELECT ${source.projection}
              FROM ${source.from}${where}
              ORDER BY ${gridOrder("appointments", filters.sort)}
              LIMIT ? OFFSET ?`,
        timeout: 5000,
      },
      [...values, pageSize, offset],
    );
    return { records, total: safeCount(counts[0].total), page, pageSize };
  });
}
