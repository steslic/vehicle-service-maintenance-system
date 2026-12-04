import "server-only";
import type { RowDataPacket } from "mysql2/promise";
import { safeCount } from "./read-snapshot";
import { authorizedReadSnapshot } from "./read-authorization";
import type { ReadAccess } from "./read-policy";
import type { Dashboard } from "../operational-contract";

type StatusCount = RowDataPacket & { status: string; count: number | string };
type Summary = RowDataPacket & {
  appointmentsScheduled: number | string;
  repairsDated: number | string;
  repairsCompleted: number | string;
  lowInventoryParts: number | string;
  revenue: string;
};

/** Shop-wide activity and finalized invoice value; role grants remain in policy. */
export async function getDashboard(access: ReadAccess<"dashboard">): Promise<Dashboard> {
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
          (SELECT COUNT(*) FROM Part WHERE QuantityOnHand < MinimumInventoryLevel) AS lowInventoryParts,
          (SELECT CAST(COALESCE(SUM(TotalAmount), 0) AS CHAR) FROM Invoice
           WHERE Status = 'Finalized' AND InvoiceDate >= ?
             AND InvoiceDate < DATE_ADD(?, INTERVAL 1 DAY)) AS revenue`,
        timeout: 5000,
      },
      [date, date, date, date, date, date, date, date],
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
        revenue: metrics.revenue,
      },
      repairsByStatus: repairs.map(({ status, count }) => ({ status, count: safeCount(count) })),
      lowInventoryParts: safeCount(metrics.lowInventoryParts),
    };
  });
}
