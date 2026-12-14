import "server-only";
import type { RowDataPacket } from "mysql2/promise";
import { ApiError } from "./api-errors";
import { parseAuditFilters, type AuditFilters } from "./audit-filters";
import { configuredFilterParameters } from "./filter-metadata";
import type { Pagination } from "./pagination";
import { safeCount } from "./read-snapshot";
import { authorizedReadSnapshot } from "./read-authorization";
import type { ReadAccess } from "./read-policy";
import { gridOrder } from "./grid-sort";
import { searchWhere } from "./search-filters";
import { rejectedSummaryProjection } from "./audit-rejections";
import { reviewedRejection } from "../audit-rejections";

// Reviewed structured fields emitted by existing operational audit triggers.
// Manager-only reads include recorded internal expense and service geography.
// Payload free text, customer prices, contacts and request/errors stay out.
// Actor names are current UserAccount labels, never historical audit snapshots.
const changeFields = [
  "Status", "AppointmentDateTime", "EstimatedDuration", "CompletionDateTime",
  "QuantityOnHand", "QuantityUsed", "CompletionMode", "RegionID", "ActualLaborCost",
  "InvoiceID", "EstimateID", "LineNumber", "Quantity",
] as const;

function changeProjection(column: "PreviousValue" | "NewValue"): string {
  const fields = changeFields.map((field) => `'${field}', JSON_EXTRACT(a.${column}, '$.${field}')`).join(", ");
  // Merge-patch omits unavailable/null fields. Rejected requests may contain
  // unvalidated browser input, so neither before nor after details are exposed.
  return `CASE WHEN a.Action = 'Rejected' OR a.${column} IS NULL THEN NULL
          ELSE JSON_MERGE_PATCH(JSON_OBJECT(), JSON_OBJECT(${fields})) END`;
}

type AuditRow = RowDataPacket & {
  auditId: number; actorUserId: number | null; actorCurrentName: string | null; action: string; timestamp: string;
  entityType: string; entityId: number | null; previousValue: unknown; newValue: unknown;
  rejectedOperation?: unknown; rejectedReason?: unknown;
};

function changeDetails(value: unknown): Record<string, string | number> | null {
  if (value === null) return null;
  const parsed: unknown = typeof value === "string" ? JSON.parse(value) : value;
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("Invalid audit change projection");
  }
  const result: Record<string, string | number> = {};
  for (const field of changeFields) {
    const entry = Object.hasOwn(parsed, field) ? (parsed as Record<string, unknown>)[field] : undefined;
    if (typeof entry === "string" || (typeof entry === "number" && Number.isFinite(entry))) result[field] = entry;
  }
  return result;
}

/** Operational log, including rejections; not the separate temporal version trail. */
export async function listAuditHistory(filters: AuditFilters, { page, pageSize, offset }: Pagination, access: ReadAccess<"audit">) {
  return authorizedReadSnapshot("audit", access, async (connection) => {
    filters = {...filters, ...parseAuditFilters(await configuredFilterParameters(connection, "audit", filters))};
    if (filters.entityType !== undefined) {
      const [entities] = await connection.execute<RowDataPacket[]>(
        {
          sql: "SELECT ValueCode FROM IndicatorValue WHERE IndicatorName = ? AND ValueCode = ? LIMIT 1",
          timeout: 5000,
        },
        ["audit_entity", filters.entityType],
      );
      if (entities.length === 0) throw new ApiError(400, "INVALID_AUDIT_FILTER", "Unknown audit entityType.");
    }
    if (filters.action !== undefined) {
      const [actions] = await connection.execute<RowDataPacket[]>({
        sql: "SELECT ValueCode FROM IndicatorValue WHERE IndicatorName = ? AND ValueCode = ? LIMIT 1", timeout: 5000,
      }, ["audit_action", filters.action]);
      if (!actions.length) throw new ApiError(400, "INVALID_AUDIT_FILTER", "Unknown audit action.");
    }
    const conditions: string[] = [];
    const values: (string | number)[] = [];
    if (filters.entityType !== undefined) {
      conditions.push("a.AffectedEntity = ?");
      values.push(filters.entityType);
    }
    if (filters.entityId !== undefined) {
      conditions.push("a.AffectedRecordID = ?");
      values.push(filters.entityId);
    }
    if (filters.auditId !== undefined) { conditions.push("a.AuditLogID = ?"); values.push(filters.auditId); }
    if (filters.action !== undefined) { conditions.push("a.Action = ?"); values.push(filters.action); }
    const search = searchWhere(filters, "a.UserID", "a.Timestamp");
    conditions.push(...search.clauses); values.push(...search.values);
    // Only fixed SQL fragments are assembled here; all filter values are bound.
    const where = conditions.length ? ` WHERE ${conditions.join(" AND ")}` : "";
    const [counts] = await connection.execute<(RowDataPacket & { total: number | string })[]>(
      { sql: `SELECT COUNT(*) AS total FROM AuditLog a${where}`, timeout: 5000 }, values,
    );
    const [records] = await connection.execute<AuditRow[]>(
      {
        sql: `SELECT a.AuditLogID AS auditId, a.UserID AS actorUserId, actorUser.Name AS actorCurrentName, a.Action AS action,
                     a.Timestamp AS timestamp, a.AffectedEntity AS entityType, a.AffectedRecordID AS entityId,
                     ${changeProjection("PreviousValue")} AS previousValue,
                     ${changeProjection("NewValue")} AS newValue,
                     ${rejectedSummaryProjection()}
              FROM AuditLog a LEFT JOIN UserAccount actorUser ON actorUser.UserID = a.UserID${where}
              ORDER BY ${gridOrder("audit", filters.sort)} LIMIT ? OFFSET ?`,
        timeout: 5000,
      },
      [...values, pageSize, offset],
    );
    return {
      records: records.map((row) => ({
        auditId: row.auditId,
        actor: row.actorUserId === null ? null : { userId: row.actorUserId, currentName: row.actorCurrentName ?? null },
        action: row.action, timestamp: row.timestamp, entityType: row.entityType, entityId: row.entityId,
        ...(row.action === "Rejected" ? { rejection: reviewedRejection(row.entityType, row.rejectedOperation, row.rejectedReason) } : {}),
        previousValue: row.action === "Rejected" ? null : changeDetails(row.previousValue),
        newValue: row.action === "Rejected" ? null : changeDetails(row.newValue),
      })),
      total: safeCount(counts[0].total), page, pageSize,
    };
  });
}
