import "server-only";
import type { RowDataPacket } from "mysql2/promise";
import { ApiError } from "./api-errors";
import type { AuditFilters } from "./audit-filters";
import type { Pagination } from "./pagination";
import { safeCount } from "./read-snapshot";
import { authorizedReadSnapshot } from "./read-authorization";
import type { ReadAccess } from "./read-policy";

// Reviewed structured fields emitted by existing operational audit triggers.
// Free text, financial amounts, personal data, and request/error payloads stay out.
const changeFields = [
  "Status", "AppointmentDateTime", "EstimatedDuration", "CompletionDateTime",
  "QuantityOnHand", "QuantityUsed", "CompletionMode",
] as const;

function changeProjection(column: "PreviousValue" | "NewValue"): string {
  const fields = changeFields.map((field) => `'${field}', JSON_EXTRACT(a.${column}, '$.${field}')`).join(", ");
  // Merge-patch omits unavailable/null fields. Rejected requests may contain
  // unvalidated browser input, so neither before nor after details are exposed.
  return `CASE WHEN a.Action = 'Rejected' OR a.${column} IS NULL THEN NULL
          ELSE JSON_MERGE_PATCH(JSON_OBJECT(), JSON_OBJECT(${fields})) END`;
}

type AuditRow = RowDataPacket & {
  auditId: number; actorUserId: number | null; action: string; timestamp: string;
  entityType: string; entityId: number | null; previousValue: unknown; newValue: unknown;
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
    // Only fixed SQL fragments are assembled here; all filter values are bound.
    const where = conditions.length ? ` WHERE ${conditions.join(" AND ")}` : "";
    const [counts] = await connection.execute<(RowDataPacket & { total: number | string })[]>(
      { sql: `SELECT COUNT(*) AS total FROM AuditLog a${where}`, timeout: 5000 }, values,
    );
    const [records] = await connection.execute<AuditRow[]>(
      {
        sql: `SELECT a.AuditLogID AS auditId, a.UserID AS actorUserId, a.Action AS action,
                     a.Timestamp AS timestamp, a.AffectedEntity AS entityType, a.AffectedRecordID AS entityId,
                     ${changeProjection("PreviousValue")} AS previousValue,
                     ${changeProjection("NewValue")} AS newValue
              FROM AuditLog a${where}
              ORDER BY a.Timestamp DESC, a.AuditLogID DESC LIMIT ? OFFSET ?`,
        timeout: 5000,
      },
      [...values, pageSize, offset],
    );
    return {
      records: records.map((row) => ({
        auditId: row.auditId,
        actor: row.actorUserId === null ? null : { userId: row.actorUserId },
        action: row.action, timestamp: row.timestamp, entityType: row.entityType, entityId: row.entityId,
        previousValue: row.action === "Rejected" ? null : changeDetails(row.previousValue),
        newValue: row.action === "Rejected" ? null : changeDetails(row.newValue),
      })),
      total: safeCount(counts[0].total), page, pageSize,
    };
  });
}
