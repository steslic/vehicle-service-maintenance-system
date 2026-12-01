import "server-only";
import type { RowDataPacket } from "mysql2/promise";
import type { Pagination } from "./pagination";
import { readSnapshot, safeCount } from "./read-snapshot";

export type Appointment = {
  appointmentId: number;
  vehicleId: number;
  technicianId: number;
  appointmentDateTime: string;
  status: string;
  estimatedDuration: number;
};

/** Shop-wide read foundation; the route must authorize this scope before entry. */
export async function listAppointments({ page, pageSize, offset }: Pagination) {
  return readSnapshot(async (connection) => {
    const [counts] = await connection.execute<(RowDataPacket & { total: number | string })[]>({
      sql: "SELECT COUNT(*) AS total FROM ServiceAppointment",
      timeout: 5000,
    });
    const [records] = await connection.execute<(RowDataPacket & Appointment)[]>(
      {
        sql: `SELECT AppointmentID AS appointmentId, VehicleID AS vehicleId,
                     TechnicianID AS technicianId, AppointmentDateTime AS appointmentDateTime,
                     Status AS status, EstimatedDuration AS estimatedDuration
              FROM ServiceAppointment
              ORDER BY AppointmentDateTime ASC, AppointmentID ASC
              LIMIT ? OFFSET ?`,
        timeout: 5000,
      },
      [pageSize, offset],
    );
    return { records, total: safeCount(counts[0].total), page, pageSize };
  });
}
