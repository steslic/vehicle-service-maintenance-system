import "server-only";
import type { RowDataPacket } from "mysql2/promise";
import type { Pagination } from "./pagination";
import { safeCount } from "./read-snapshot";
import { authorizedReadSnapshot } from "./read-authorization";
import type { ReadAccess } from "./read-policy";

export type Appointment = {
  appointmentId: number;
  vehicleId: number;
  technicianId: number;
  appointmentDateTime: string;
  status: string;
  estimatedDuration: number;
};

export async function listAppointments({ page, pageSize, offset }: Pagination, access: ReadAccess<"appointments">) {
  return authorizedReadSnapshot("appointments", access, async (connection, scope) => {
    const where = scope.scope === "assigned" ? " WHERE TechnicianID = ?" : "";
    const values = scope.scope === "assigned" ? [scope.technicianId!] : [];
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
