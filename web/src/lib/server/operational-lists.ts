import "server-only";
import type { RowDataPacket } from "mysql2/promise";
import type { Invoice, Part, Repair, Page } from "../operational-contract";
import { authorizedReadSnapshot } from "./read-authorization";
import type { ReadAccess } from "./read-policy";
import { safeCount } from "./read-snapshot";
import type { Pagination } from "./pagination";
import { operationalWhere, type OperationalFilters } from "./operational-filters";

type Records = { repairs: Repair; parts: Part; invoices: Invoice };
// Identifiers/projections are an allowlist, never constructed from request text.
const sources = {
  repairs: {
    table: "Repair", date: "RepairDateTime", order: "RepairDateTime ASC, RepairID ASC",
    projection: "RepairID AS repairId, AppointmentID AS appointmentId, RepairDateTime AS repairDateTime, CompletionDateTime AS completionDateTime, Status AS status",
  },
  parts: {
    table: "Part", date: "", order: "PartNumber ASC, PartID ASC",
    projection: "PartID AS partId, PartNumber AS partNumber, PartName AS partName, QuantityOnHand AS quantityOnHand, MinimumInventoryLevel AS minimumInventoryLevel, ActiveStatus AS active",
  },
  invoices: {
    table: "Invoice", date: "InvoiceDate", order: "InvoiceDate ASC, InvoiceID ASC",
    projection: "InvoiceID AS invoiceId, AppointmentID AS appointmentId, InvoiceDate AS invoiceDate, Status AS status, CAST(TotalAmount AS CHAR) AS totalAmount",
  },
} as const;

export async function listOperational<R extends keyof Records>(
  resource: R, { page, pageSize, offset }: Pagination, access: ReadAccess<R>, filters: OperationalFilters,
): Promise<Page<Records[R]>> {
  return authorizedReadSnapshot(resource, access, async (connection) => {
    const source = sources[resource];
    const column = resource === "repairs" && filters.dateField === "completion" ? "CompletionDateTime" : source.date;
    const { clauses, values } = operationalWhere(filters, column);
    const where = clauses.length ? ` WHERE ${clauses.join(" AND ")}` : "";
    const [counts] = await connection.execute<(RowDataPacket & { total: string | number })[]>(
      { sql: `SELECT COUNT(*) AS total FROM ${source.table}${where}`, timeout: 5000 }, values,
    );
    const [records] = await connection.execute<(RowDataPacket & Records[R])[]>(
      { sql: `SELECT ${source.projection} FROM ${source.table}${where} ORDER BY ${source.order} LIMIT ? OFFSET ?`, timeout: 5000 },
      [...values, pageSize, offset],
    );
    return { records, total: safeCount(counts[0].total), page, pageSize };
  });
}
