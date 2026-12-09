import "server-only";
import type { RowDataPacket } from "mysql2/promise";
import { safeCount } from "./read-snapshot";
import { authorizedReadSnapshot } from "./read-authorization";
import type { ReadAccess } from "./read-policy";
import type { Dashboard, StatusCount as PublicStatusCount } from "../operational-contract";
import { readGuiCatalog, invalidGui, type GuiCatalog } from "./gui-metadata";
import { buildFilterMetadata } from "./filter-metadata";
import { ApiError } from "./api-errors";

type StatusCount = RowDataPacket & { status: string; count: number | string };
type Summary = RowDataPacket & {
  appointmentsScheduled: number | string;
  repairsDated: number | string;
  repairsCompleted: number | string;
  lowInventoryParts: number | string;
  revenue: string;
};

/** Keep catalog order/labels and clickable zero counts; never invent status values. */
function statusCounts(catalog: GuiCatalog, domain: string, rows: StatusCount[]): PublicStatusCount[] {
  const options = catalog.choices(domain);
  if (rows.some(row => !options.some(option => option.value === row.status))) invalidGui();
  const counts = new Map(rows.map(row => [row.status, safeCount(row.count)]));
  return options.map(option => ({ status: option.value, label: option.label, count: counts.get(option.value) ?? 0 }));
}

/** Shop-wide activity and finalized invoice value; role grants remain in policy. */
export async function getDashboard(access: ReadAccess<"dashboard">, selectedDate?: string): Promise<Dashboard> {
  return authorizedReadSnapshot("dashboard", access, async (connection) => {
    // Capture one UTC day so crossing midnight cannot split the metric queries.
    const [dates] = await connection.execute<(RowDataPacket & { date: string })[]>({
      sql: "SELECT DATE_FORMAT(UTC_DATE(), '%Y-%m-%d') AS date",
      timeout: 5000,
    });
    const date = selectedDate ?? dates[0].date;
    const catalog = await readGuiCatalog(connection);
    // The dashboard needs only the existing validated appointment date control.
    // Its query/role boundary stays dashboard-specific; this shares presentation data.
    const appointmentFilters = buildFilterMetadata("appointments", catalog);
    const field = appointmentFilters.fields.find(field => field.key === "date");
    if (!field || field.kind !== "date" || !field.min || !field.max) invalidGui();
    if (date < field.min || date > field.max) throw new ApiError(400, "INVALID_FILTER", "Choose a report date within the configured range.");
    const filters = { ...appointmentFilters, fields: [field] };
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
      filters,
      daily: {
        appointmentsScheduled: safeCount(metrics.appointmentsScheduled),
        appointmentsByStatus: statusCounts(catalog, "appointment_status", appointments),
        repairsDated: safeCount(metrics.repairsDated),
        repairsCompleted: safeCount(metrics.repairsCompleted),
        revenue: metrics.revenue,
      },
      repairsByStatus: statusCounts(catalog, "repair_status", repairs),
      lowInventoryParts: safeCount(metrics.lowInventoryParts),
    };
  });
}
