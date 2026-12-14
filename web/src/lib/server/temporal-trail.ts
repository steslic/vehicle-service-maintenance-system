import "server-only";
import type { RowDataPacket } from "mysql2/promise";
import type { ChangeValues, TemporalEventPage, TemporalEvent } from "../audit-contract";
import { ApiError } from "./api-errors";
import { parseHistoryFilters } from "./history-filters";
import { historySources } from "./history-sources";
import { singleFilter } from "./search-filters";
import { authorizedTemporalReadSnapshot } from "./read-authorization";
import { configuredFilterParameters } from "./filter-metadata";
import type { ReadAccess } from "./read-policy";

const code = "INVALID_AUDIT_QUERY";
function invalid(): never { throw new ApiError(400, code, "Use a supported entity, complete record key, actor, UTC dates and EventID cursor."); }
function eventId(value: unknown): string {
  if (typeof value !== "string" || !/^[1-9]\d*$/.test(value) || value.length > 20 || BigInt(value) > 18446744073709551615n) invalid();
  return value;
}

export function parseTemporalTrailFilters(params: URLSearchParams) {
  // This event contract has no OFFSET, arbitrary sort, action filter or totals.
  const allowed = new Set(["entityType", "recordId", "actorUserId", "from", "to", "beforeEventId", "pageSize"]);
  if ([...params.keys()].some(key => !allowed.has(key))) invalid();
  const filters = parseHistoryFilters(params);
  if (filters.actorUserId === "unknown") invalid(); // SQL NULL means all actors.
  const cursor = singleFilter(params, "beforeEventId", code);
  const size = singleFilter(params, "pageSize", code) ?? "25";
  if (!/^[1-9]\d{0,2}$/.test(size) || Number(size) > 200) invalid();
  return { ...filters, beforeEventId: cursor === undefined ? null : eventId(cursor), pageSize: Number(size) };
}
type Filters = ReturnType<typeof parseTemporalTrailFilters>;
type TrailRow = RowDataPacket & {
  EventID: string; EntityType: string; RecordIdentifier: unknown; OperationType: string;
  ChangedAttributes: unknown; PreviousValue: unknown; NewValue: unknown;
  ResponsibleUserID: number | null; EventTimestamp: string;
};
function object(value: unknown): Record<string, unknown> {
  const parsed: unknown = typeof value === "string" ? JSON.parse(value) : value;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid temporal projection");
  return parsed as Record<string, unknown>;
}
function project(value: unknown, fields: readonly string[]): ChangeValues | null {
  if (value === null) return null;
  const parsed = object(value); const result: ChangeValues = {};
  for (const key of fields) if (Object.hasOwn(parsed, key)) {
    const entry = parsed[key];
    if (entry === null || typeof entry === "string" || (typeof entry === "number" && Number.isFinite(entry))) result[key] = entry;
  }
  return result;
}

/** Successful temporal events; operational rejections and observed versions stay separate. */
export async function listTemporalTrail(filters: Filters, access: ReadAccess<"audit">): Promise<TemporalEventPage> {
  try {
    return await authorizedTemporalReadSnapshot(access, async (connection, scope) => {
      filters = {...filters, ...parseHistoryFilters(await configuredFilterParameters(connection, "audit-trail", filters))};
      const source = historySources[filters.entityType];
      const recordKey = filters.recordId ? Object.fromEntries(source.keys.map(key => [key, filters.recordId![key]])) : null;
      const through = filters.to ? new Date(new Date(`${filters.to}T00:00:00Z`).getTime() + 86400000).toISOString().slice(0, 10) : null;
      // The mapped requester comes exclusively from authenticated scope. actorUserId
      // is a search filter and has no bearing on the authority of this request.
      const [result] = await connection.execute({
        sql: "CALL sp_ListAuditTrailForActor(?, ?, ?, ?, ?, ?, ?, ?)", timeout: 5000,
      }, [scope.userId, filters.entityType, recordKey === null ? null : JSON.stringify(recordKey), filters.actorUserId ?? null,
        filters.from ? `${filters.from} 00:00:00.000000` : null, through ? `${through} 00:00:00.000000` : null,
        filters.beforeEventId, filters.pageSize]);
      const rows = (result as unknown as TrailRow[][])[0];
      if (!Array.isArray(rows) || rows.length > filters.pageSize) throw new Error("Invalid temporal page");
      let previousId = filters.beforeEventId;
      const records: TemporalEvent[] = rows.map(row => {
        const id = eventId(row.EventID);
        if (row.EntityType !== filters.entityType || !["Insert", "Update", "Delete"].includes(row.OperationType)
            || (previousId !== null && BigInt(id) >= BigInt(previousId))) throw new Error("Invalid temporal ordering");
        previousId = id;
        const key = object(row.RecordIdentifier);
        if (Object.keys(key).length !== source.keys.length || source.keys.some(name => !Object.hasOwn(key, name)
            || typeof key[name] !== "number" || !Number.isSafeInteger(key[name])
            || Number(key[name]) < (name === "LineNumber" ? -2147483648 : 1) || Number(key[name]) > 2147483647)) throw new Error("Invalid temporal key");
        const attributes: unknown = typeof row.ChangedAttributes === "string" ? JSON.parse(row.ChangedAttributes) : row.ChangedAttributes;
        if (!Array.isArray(attributes)) throw new Error("Invalid temporal fields");
        return { eventId: id, entityType: filters.entityType, recordId: key as Record<string, number>, operation: row.OperationType,
          changedFields: attributes.filter((field): field is string => typeof field === "string" && (source.fields as readonly string[]).includes(field)),
          actor: row.ResponsibleUserID === null ? null : { userId: row.ResponsibleUserID }, timestamp: row.EventTimestamp,
          previousValue: project(row.PreviousValue, source.fields), newValue: project(row.NewValue, source.fields) };
      });
      // No scan/lookahead or invented total: a full page offers the next cursor;
      // that next request may legitimately be empty.
      return { records, pageSize: filters.pageSize, nextBeforeEventId: records.length === filters.pageSize ? records.at(-1)!.eventId : null };
    });
  } catch (error) {
    const errno = error && typeof error === "object" && "errno" in error ? Number(error.errno) : undefined;
    if (errno !== undefined && errno >= 52001 && errno <= 52006) throw new ApiError(403, "FORBIDDEN", "Access denied.");
    if (errno === 51009) invalid();
    throw error;
  }
}
