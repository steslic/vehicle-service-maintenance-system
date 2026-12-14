import "server-only";
import type { RowDataPacket } from "mysql2/promise";
import { parseHistoryFilters, type HistoryFilters } from "./history-filters";
import { configuredFilterParameters } from "./filter-metadata";
import { historySources } from "./history-sources";
import type { Pagination } from "./pagination";
import { safeCount } from "./read-snapshot";
import { authorizedReadSnapshot } from "./read-authorization";
import type { ReadAccess } from "./read-policy";
import { gridOrder } from "./grid-sort";
import { searchWhere } from "./search-filters";

type HistoryRow = RowDataPacket & {
  historyId: string; version: string; origin: string; timestamp: string;
  actorUserId: number | null; validFrom: string | null; validTo: string | null;
  isCurrent: number | null; startEventId: string | null; endEventId: string | null;
  closedByUserId: number | null; closeOperation: string | null;
  previousHistoryId: string | null; previousVersion: string | null;
  previousValidFrom: string | null; previousValidTo: string | null;
  recordId: unknown; previousValue: unknown; newValue: unknown;
};

type ProjectedValue = Record<string, string | number | null>;

function projectValue(value: unknown, fields: readonly string[]): ProjectedValue {
  const parsed: unknown = typeof value === "string" ? JSON.parse(value) : value;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid history projection");
  const result: ProjectedValue = {};
  for (const field of fields) {
    if (!Object.hasOwn(parsed, field)) continue;
    const entry = (parsed as Record<string, unknown>)[field];
    if (entry === null || typeof entry === "string" || (typeof entry === "number" && Number.isFinite(entry))) {
      result[field] = entry;
    }
  }
  return result;
}

function historyId(value: string): string {
  // BIGINT identifiers/versions must not silently lose precision in JSON numbers.
  if (typeof value !== "string" || !/^[1-9]\d*$/.test(value) || BigInt(value) > 18446744073709551615n) {
    throw new Error("Invalid history identifier");
  }
  return value;
}

/** Version history including observed snapshots and subsequently deleted records. */
export async function listTemporalHistory(filters: HistoryFilters, { page, pageSize, offset }: Pagination, access: ReadAccess<"history">) {
  const source = historySources[filters.entityType];
  return authorizedReadSnapshot("history", access, async (connection) => {
    filters = {...filters, ...parseHistoryFilters(await configuredFilterParameters(connection, "history", filters))};
    const keys: readonly string[] = source.keys;
    const conditions = filters.recordId ? keys.map(key => `h.\`${key}\` = ?`) : [];
    const values: (string | number)[] = filters.recordId ? keys.map(key => filters.recordId![key]) : [];
    const search = searchWhere(filters, "h.HistoryUserID", "h.HistoryRecordedAt");
    conditions.push(...search.clauses); values.push(...search.values);
    const where = conditions.length ? ` WHERE ${conditions.join(" AND ")}` : "";
    const [counts] = await connection.execute<(RowDataPacket & { total: number | string })[]>(
      { sql: `SELECT COUNT(*) AS total FROM \`${source.table}\` h${where}`, timeout: 5000 }, values,
    );
    const json = (alias: "h" | "previous", fields: readonly string[]) =>
      `JSON_OBJECT(${fields.map((field) => `'${field}', ${alias}.\`${field}\``).join(", ")})`;
    const [rows] = await connection.execute<HistoryRow[]>(
      {
        sql: `SELECT CAST(h.HistoryID AS CHAR) AS historyId, CAST(h.HistoryVersion AS CHAR) AS version,
                     h.HistoryOrigin AS origin, h.HistoryRecordedAt AS timestamp, h.HistoryUserID AS actorUserId,
                     h.HistoryValidFrom AS validFrom, h.HistoryValidTo AS validTo, h.HistoryIsCurrent AS isCurrent,
                     CAST(h.HistoryStartEventID AS CHAR) AS startEventId, CAST(h.HistoryEndEventID AS CHAR) AS endEventId,
                     h.HistoryClosedByUserID AS closedByUserId, h.HistoryCloseOperation AS closeOperation,
                     CAST(previous.HistoryID AS CHAR) AS previousHistoryId,
                     CAST(previous.HistoryVersion AS CHAR) AS previousVersion,
                     previous.HistoryValidFrom AS previousValidFrom, previous.HistoryValidTo AS previousValidTo,
                     ${json("h", keys)} AS recordId,
                     IF(previous.HistoryID IS NULL, NULL, ${json("previous", source.fields)}) AS previousValue,
                     ${json("h", source.fields)} AS newValue
              FROM (SELECT h.HistoryID FROM \`${source.table}\` h${where}
                    ORDER BY ${gridOrder("history", filters.sort)} LIMIT ? OFFSET ?) selected
              JOIN \`${source.table}\` h ON h.HistoryID = selected.HistoryID
              LEFT JOIN \`${source.table}\` previous ON previous.HistoryEndEventID = h.HistoryStartEventID
              ORDER BY ${gridOrder("history", filters.sort)}`,
        timeout: 5000,
      },
      [...values, pageSize, offset],
    );
    return {
      records: rows.map((row) => ({
        entityType: filters.entityType, recordId: projectValue(row.recordId, keys),
        historyId: historyId(row.historyId), version: historyId(row.version), origin: row.origin,
        actor: row.actorUserId === null ? null : { userId: row.actorUserId }, timestamp: row.timestamp,
        validFrom: row.validFrom, validTo: row.validTo, isCurrent: row.isCurrent === 1,
        startEventId: row.startEventId === null ? null : historyId(row.startEventId),
        endEventId: row.endEventId === null ? null : historyId(row.endEventId),
        previousVersion: row.previousHistoryId === null ? null : {
          historyId: historyId(row.previousHistoryId), version: historyId(row.previousVersion!),
          validFrom: row.previousValidFrom, validTo: row.previousValidTo,
        },
        previousValue: row.previousValue === null ? null : projectValue(row.previousValue, source.fields),
        newValue: projectValue(row.newValue, source.fields),
        closure: row.validTo === null ? null : {
          operation: row.closeOperation, timestamp: row.validTo,
          actor: row.closedByUserId === null ? null : { userId: row.closedByUserId },
        },
      })),
      total: safeCount(counts[0].total), page, pageSize,
    };
  });
}
