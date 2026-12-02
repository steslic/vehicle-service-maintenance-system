import "server-only";
import type { RowDataPacket } from "mysql2/promise";
import type { Pagination } from "./pagination";
import { safeCount } from "./read-snapshot";
import { authorizedReadSnapshot } from "./read-authorization";
import type { ReadAccess } from "./read-policy";
import { operationalWhere, type OperationalFilters } from "./operational-filters";
import type { Appointment } from "../operational-contract";

export type { Appointment } from "../operational-contract";

export async function listAppointments({ page, pageSize, offset }: Pagination, access: ReadAccess<"appointments">, filters: OperationalFilters = {}) {
  return authorizedReadSnapshot("appointments", access, async (connection, scope) => {
    const { clauses, values } = operationalWhere(filters, "AppointmentDateTime");
    if (scope.scope === "assigned") { clauses.unshift("TechnicianID = ?"); values.unshift(scope.technicianId!); }
    const where = clauses.length ? ` WHERE ${clauses.join(" AND ")}` : "";
    const [counts] = await connection.execute<(RowDataPacket & { total: number | string })[]>({
      sql: `SELECT COUNT(*) AS total FROM ServiceAppointment${where}`,
      timeout: 5000,
    }, values);
    const [records] = await connection.execute<(RowDataPacket & Appointment)[]>(
      {
        sql: `SELECT AppointmentID AS appointmentId, VehicleID AS vehicleId,
                     TechnicianID AS technicianId, AppointmentDateTime AS appointmentDateTime,
                     Status AS status, EstimatedDuration AS estimatedDuration
              FROM ServiceAppointment${where}
              ORDER BY AppointmentDateTime ASC, AppointmentID ASC
              LIMIT ? OFFSET ?`,
        timeout: 5000,
      },
      [...values, pageSize, offset],
    );
    return { records, total: safeCount(counts[0].total), page, pageSize };
  });
}
