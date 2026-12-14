export const filterViews = ["appointments", "repairs", "parts", "invoices", "audit", "history", "audit-trail"] as const;
export type FilterView = typeof filterViews[number];
export type FilterOption = { value: string; label: string };
export type IntegerFilter = { key: string; label: string; min: number; max: number };
type BaseField = { key: string; label: string };
export type FilterField =
  | (BaseField & { kind: "choice"; options: FilterOption[]; emptyLabel?: string; defaultValue?: string; dependsOn?: string })
  | (BaseField & { kind: "integer"; min: number; max: number })
  | (BaseField & { kind: "date"; min?: string; max?: string; notAfter?: string })
  | (BaseField & { kind: "actor"; allowUnknown: boolean; min: number; max: number })
  | (BaseField & { kind: "record"; entityField: string; keys: Record<string, IntegerFilter[]> });
export type FilterMetadata = { view: FilterView; fields: FilterField[]; help: string; submitLabel: string; pagination: "offset" | "cursor" };

const invalid = (label: string): never => { throw new Error(`Choose a valid ${label.toLowerCase()}.`); };
export const recordInputKey = (field: string, key: string) => `${field}:${key}`;
export function filterRecordKeys(field: Extract<FilterField, {kind: "record"}>, entity: string) {
  return Object.hasOwn(field.keys, entity) ? field.keys[entity] : [];
}

/** Decode existing numeric/JSON-key links without converting BIGINT cursors or
 * silently presenting a malformed bookmark as an empty filter. */
export function initialFilterValues(metadata: FilterMetadata, params: URLSearchParams) {
  const values: Record<string, string> = {}; const errors: string[] = [];
  for (const field of metadata.fields) {
    if (field.kind !== "record") values[field.key] = params.get(field.key) ?? (field.kind === "choice" ? field.defaultValue ?? "" : "");
  }
  for (const field of metadata.fields) if (field.kind === "record") {
    const keys = filterRecordKeys(field, values[field.entityField]);
    const raw = params.get(field.key); if (!raw) continue;
    try {
      const parsed: unknown = JSON.parse(raw);
      const record = typeof parsed === "number" && keys.length === 1 ? { [keys[0].key]: parsed } : parsed;
      if (!record || typeof record !== "object" || Array.isArray(record) || Object.keys(record).length !== keys.length
          || !keys.length || keys.some(key => !Object.hasOwn(record, key.key) || typeof (record as Record<string, unknown>)[key.key] !== "number"
            || !Number.isSafeInteger((record as Record<string, number>)[key.key]) || (record as Record<string, number>)[key.key] < key.min || (record as Record<string, number>)[key.key] > key.max)) throw new Error();
      for (const key of keys) values[recordInputKey(field.key, key.key)] = String((record as Record<string, number>)[key.key]);
    } catch { errors.push(`The record key in this link is invalid. Enter a complete numeric key or clear the filters.`); }
  }
  return { values, error: errors.length ? errors[0] : undefined };
}

function integer(value: string, field: IntegerFilter) {
  if (!/^-?\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < field.min || Number(value) > field.max) {
    throw new Error(`${field.label} must be a whole number from ${field.min} to ${field.max}.`);
  }
  return Number(value);
}

/** Shared descriptor validation for generated controls and authorized API reads.
 * SQL-compatible types, parameter mappings and permissions remain server-owned. */
export function validatedFilterValues(metadata: FilterMetadata, values: Record<string, string>) {
  const next = new URLSearchParams();
  for (const field of metadata.fields) {
    const value = values[field.key] ?? "";
    if (field.kind === "record") {
      const keys = filterRecordKeys(field, values[field.entityField]);
      const parts = keys.map(key => values[recordInputKey(field.key, key.key)] ?? "");
      if (!parts.some(Boolean)) continue;
      if (parts.some(part => !part)) throw new Error("Enter every part of the record key, or leave the whole key empty.");
      const numbers = parts.map((part, index) => integer(part, keys[index]));
      next.set(field.key, keys.length === 1 ? String(numbers[0]) : JSON.stringify(Object.fromEntries(keys.map((key, index) => [key.key, numbers[index]]))));
    } else if (field.kind === "choice") {
      if (field.dependsOn && !values[field.dependsOn]) continue;
      if (!value && field.emptyLabel !== undefined) continue;
      if (!field.options.some(option => option.value === value)) invalid(field.label);
      next.set(field.key, value);
    } else if (field.kind === "actor" && value === "unknown" && field.allowUnknown) next.set(field.key, value);
    else if (value) {
      if (field.kind === "integer" || field.kind === "actor") next.set(field.key, String(integer(value, field)));
      else {
        const date = new Date(`${value}T00:00:00.000Z`);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < (field.min ?? "1000-01-01") || value > (field.max ?? "9999-12-30")
            || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) invalid(field.label);
        if (field.notAfter && values[field.notAfter] && value > values[field.notAfter]) throw new Error(`${field.label} must not follow ${metadata.fields.find(target=>target.key===field.notAfter)?.label.toLowerCase() ?? "the end date"}.`);
        next.set(field.key, value);
      }
    }
  }
  return next;
}

/** Validate only approved filter parameters, not pagination, sort or actor hints.
 * Unlike a disabled React control, an explicitly supplied dependent API filter
 * must not be silently discarded when its parent is absent. */
export function validateFilterParameters(metadata: FilterMetadata, params: URLSearchParams) {
  for (const key of params.keys()) {
    if (!metadata.fields.some(field => field.key === key) || params.getAll(key).length !== 1 || !params.get(key)?.trim()) invalid("filter");
  }
  const initial = initialFilterValues(metadata, params);
  if (initial.error) throw new Error(initial.error);
  for (const field of metadata.fields) {
    if (params.has(field.key) && field.kind === "choice" && field.dependsOn && !initial.values[field.dependsOn]) invalid(field.label);
  }
  return validatedFilterValues(metadata, initial.values);
}

export function filterDestination(metadata: FilterMetadata, current: URLSearchParams, values: Record<string, string>,
  { path = `/${metadata.view}`, pagination = true }: { path?: string; pagination?: boolean } = {}) {
  const next = validatedFilterValues(metadata, values);
  const preserved = !pagination ? [] : metadata.pagination === "offset" ? ["sort", "direction", "pageSize"] : ["pageSize"];
  for (const key of preserved) if (current.has(key)) next.set(key, current.get(key)!);
  if (pagination && metadata.pagination === "offset") next.set("page", "1");
  return `${path}?${next}`;
}
