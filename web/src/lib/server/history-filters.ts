import "server-only";
import { ApiError } from "./api-errors";
import { historySources, type HistoryEntity } from "./history-sources";

export type HistoryFilters = { entityType: HistoryEntity; recordId?: Record<string, number> };

function invalid(): never {
  throw new ApiError(400, "INVALID_HISTORY_FILTER", "Provide a supported entityType and a valid, complete recordId.");
}

export function parseHistoryFilters(params: URLSearchParams): HistoryFilters {
  const entities = params.getAll("entityType");
  const ids = params.getAll("recordId");
  if (entities.length !== 1 || ids.length > 1 || !Object.hasOwn(historySources, entities[0])) invalid();
  const entityType = entities[0] as HistoryEntity;
  const keys: readonly string[] = historySources[entityType].keys;
  if (ids.length === 0) return { entityType };

  const raw = ids[0];
  if (!raw || raw.length > 256) invalid();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    invalid();
  }
  if (typeof parsed === "number" && keys.length === 1 && /^[1-9]\d*$/.test(raw)) {
    parsed = { [keys[0]]: parsed };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) invalid();
  const values = parsed as Record<string, unknown>;
  if (Object.keys(values).length !== keys.length || keys.some((key) => !Object.hasOwn(values, key))) invalid();
  const recordId: Record<string, number> = {};
  for (const key of keys) {
    const value = values[key];
    // LineNumber is a signed INT with no positivity constraint in the actual SQL.
    const min = key === "LineNumber" ? -2147483648 : 1;
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > 2147483647) invalid();
    recordId[key] = value;
  }
  return { entityType, recordId };
}
