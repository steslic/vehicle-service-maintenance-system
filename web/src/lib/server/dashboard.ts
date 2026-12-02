import "server-only";
import type { RowDataPacket } from "mysql2/promise";
import { safeCount } from "./read-snapshot";
import { authorizedReadSnapshot } from "./read-authorization";
import type { ReadAccess } from "./read-policy";

type StatusCount = RowDataPacket & { status: string; count: number | string };
type Summary = RowDataPacket & {
  appointmentsScheduled: number | string;
  repairsDated: number | string;
  repairsCompleted: number | string;
  lowInventoryParts: number | string;
};

/** Shop-wide metrics only; no hard-coded workflow states or role permissions. */
export async function getDashboard(access: ReadAccess<"dashboard">) {
  return authorizedReadSnapshot("dashboard", access, async (connection) => {
    // Capture one UTC day so crossing midnight cannot split the metric queries.
    const [dates] = await connection.execute<(RowDataPacket & { date: string })[]>({
      sql: "SELECT DATE_FORMAT(UTC_DATE(), '%Y-%m-%d') AS date",
      timeout: 5000,
    });
    const date = dates[0].date;
    const [summary] = await connection.execute<Summary[]>(
      {
        sql: `SELECT
          (SELECT COUNT(*) FROM ServiceAppointment
           WHERE AppointmentDateTime >= ? AND AppointmentDateTime < DATE_ADD(?, INTERVAL 1 DAY)) AS appointmentsScheduled,
          (SELECT COUNT(*) FROM Repair
           WHERE RepairDateTime >= ? AND RepairDateTime < DATE_ADD(?, INTERVAL 1 DAY)) AS repairsDated,
          (SELECT COUNT(*) FROM Repair
           WHERE CompletionDateTime >= ? AND CompletionDateTime < DATE_ADD(?, INTERVAL 1 DAY)) AS repairsCompleted,
          (SELECT COUNT(*) FROM Part WHERE QuantityOnHand < MinimumInventoryLevel) AS lowInventoryParts`,
        timeout: 5000,
      },
      [date, date, date, date, date, date],
    );
    const [appointments] = await connection.execute<StatusCount[]>(
      {
        sql: `SELECT Status AS status, COUNT(*) AS count FROM ServiceAppointment
              WHERE AppointmentDateTime >= ? AND AppointmentDateTime < DATE_ADD(?, INTERVAL 1 DAY)
              GROUP BY Status ORDER BY Status ASC`,
        timeout: 5000,
      },
      [date, date],
    );
    const [repairs] = await connection.execute<StatusCount[]>({
      sql: "SELECT Status AS status, COUNT(*) AS count FROM Repair GROUP BY Status ORDER BY Status ASC",
      timeout: 5000,
    });
    const metrics = summary[0];
    return {
      date,
      timeZone: "UTC",
      daily: {
        appointmentsScheduled: safeCount(metrics.appointmentsScheduled),
        appointmentsByStatus: appointments.map(({ status, count }) => ({ status, count: safeCount(count) })),
        repairsDated: safeCount(metrics.repairsDated),
        repairsCompleted: safeCount(metrics.repairsCompleted),
      },
      repairsByStatus: repairs.map(({ status, count }) => ({ status, count: safeCount(count) })),
      lowInventoryParts: safeCount(metrics.lowInventoryParts),
    };
  });
}
