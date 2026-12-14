import "server-only";
import type { RowDataPacket } from "mysql2/promise";
import type { Invoice, Part, Repair, Page } from "../operational-contract";
import { authorizedReadSnapshot } from "./read-authorization";
import type { ReadAccess } from "./read-policy";
import { safeCount } from "./read-snapshot";
import type { Pagination } from "./pagination";
import { operationalWhere, parseOperationalFilters, type OperationalFilters } from "./operational-filters";
import { configuredFilterParameters } from "./filter-metadata";
import { recordSchemas, recordReadSource } from "./record-schema";
import { gridOrder } from "./grid-sort";
import { assignedRecordFilter } from "./assigned-records";

type Records = { repairs: Repair; parts: Part; invoices: Invoice };
// Identifiers/projections are an allowlist, never constructed from request text.
const sources = {
  repairs: {
    table: recordSchemas.repairs.table, date: "RepairDateTime",
  },
  parts: {
    table: recordSchemas.parts.table, date: "",
  },
  invoices: {
    table: recordSchemas.invoices.table, date: "InvoiceDate",
  },
} as const;

export async function listOperational<R extends keyof Records>(
  resource: R, { page, pageSize, offset }: Pagination, access: ReadAccess<R>, filters: OperationalFilters,
): Promise<Page<Records[R]>> {
  return authorizedReadSnapshot(resource, access, async (connection, scope) => {
    filters = {...filters, ...parseOperationalFilters(await configuredFilterParameters(connection, resource, filters), resource)};
    const source = sources[resource];
    const readSource = recordReadSource(resource, scope);
    const column = resource === "repairs" && filters.dateField === "completion" ? "CompletionDateTime" : source.date;
    const { clauses, values } = operationalWhere(filters, column, resource === "repairs" ? "Repair.Status" : "Status");
    const assigned = assignedRecordFilter(resource, scope);
    if (assigned.clause) { clauses.push(assigned.clause); values.push(...assigned.values); }
    const where = clauses.length ? ` WHERE ${clauses.join(" AND ")}` : "";
    const [counts] = await connection.execute<(RowDataPacket & { total: string | number })[]>(
      { sql: `SELECT COUNT(*) AS total FROM ${source.table}${where}`, timeout: 5000 }, values,
    );
    const [records] = await connection.execute<(RowDataPacket & Records[R])[]>(
      { sql: `SELECT ${readSource.projection} FROM ${readSource.from}${where} ORDER BY ${gridOrder(resource, filters.sort)} LIMIT ? OFFSET ?`, timeout: 5000 },
      [...values, pageSize, offset],
    );
    return { records, total: safeCount(counts[0].total), page, pageSize };
  });
}
