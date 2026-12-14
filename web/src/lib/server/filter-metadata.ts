import "server-only";
import { filterViews, validateFilterParameters, type FilterField, type FilterMetadata, type FilterView, type IntegerFilter } from "../filter-contract";
import type { PoolConnection } from "mysql2/promise";
import { historyKeys } from "../audit-contract";
import { authorizedReadSnapshot } from "./read-authorization";
import type { ReadResource } from "./read-policy";
import { ApiError } from "./api-errors";
import { GuiCatalog, guiText, invalidGui, readGuiCatalog } from "./gui-metadata";

// API parameter/key allowlists remain code-owned security contracts.
const parameterKeys: Record<FilterView, readonly string[]> = {
  appointments: ["date", "status"], repairs: ["date", "dateField", "status"], parts: ["lowInventory"], invoices: ["date", "status"],
  audit: ["entityType", "entityId", "action", "auditId", "actorUserId", "from", "to"],
  history: ["entityType", "recordId", "actorUserId", "from", "to"], "audit-trail": ["entityType", "recordId", "actorUserId", "from", "to"],
};
export function parseFilterView(params: URLSearchParams): FilterView {
  const views = params.getAll("view");
  if (views.length !== 1 || !filterViews.includes(views[0] as FilterView) || [...params.keys()].some(key => key !== "view")) throw new ApiError(400, "INVALID_FILTER_VIEW", "Choose a supported filter view.");
  return views[0] as FilterView;
}
export function filterReadResource(view: FilterView): ReadResource { return view === "audit-trail" ? "audit" : view; }
function bounds(data: Record<string, unknown>, key: string): IntegerFilter {
  if (typeof data.min !== "number" || !Number.isSafeInteger(data.min) || data.min < -2147483648
      || typeof data.max !== "number" || !Number.isSafeInteger(data.max) || data.max > 2147483647 || data.min > data.max) invalidGui();
  return { key, label: guiText(data.label), min: data.min, max: data.max };
}

/** Layout, labels, catalog choices, dependencies and validation bounds are data.
 * The referenced entities and query parameters cannot exceed approved readers. */
export function buildFilterMetadata(view: FilterView, catalog: GuiCatalog): FilterMetadata {
  const settings = catalog.get("gui_filters", view);
  const pagination = view === "audit-trail" ? "cursor" : "offset";
  if (settings.pagination !== pagination || Object.keys(settings).some(key => !["help", "submitLabel", "pagination"].includes(key))) invalidGui();
  const fields: FilterField[] = catalog.entries(`gui_filter_${view}`).map(row => {
    if (!parameterKeys[view].includes(row.valueCode)) invalidGui();
    const data = catalog.definition(row); const key = row.valueCode; const label = guiText(data.label);
    const properties: Record<string, readonly string[]> = {
      date:["min","max","notAfter"], integer:["min","max"], actor:["min","max","allowUnknown"],
      choice:["indicator","emptyLabel","defaultValue","dependsOn","keysSource"], record:["entityField","keysSource"],
    };
    if (!Object.hasOwn(properties, String(data.kind)) || Object.keys(data).some(key => !["label", "kind", ...properties[String(data.kind)]].includes(key))) invalidGui();
    if (data.kind === "date") {
      const min=guiText(data.min),max=guiText(data.max);
      if(!/^\d{4}-\d{2}-\d{2}$/.test(min)||!/^\d{4}-\d{2}-\d{2}$/.test(max)||min>max)invalidGui();
      return {key,label,kind:"date",min,max,...(data.notAfter===undefined?{}:{notAfter:guiText(data.notAfter)})};
    }
    if (data.kind === "integer") return { kind: "integer", ...bounds(data, key) };
    if (data.kind === "actor") {
      if (typeof data.allowUnknown !== "boolean") invalidGui();
      return { kind: "actor", ...bounds(data, key), allowUnknown: data.allowUnknown };
    }
    if (data.kind === "choice") {
      let options = catalog.choices(guiText(data.indicator, 64));
      if (data.keysSource === "history") options = options.filter(option => Object.hasOwn(historyKeys, option.value));
      else if (data.keysSource !== undefined) invalidGui();
      if (data.defaultValue !== undefined && !options.some(option => option.value === data.defaultValue)) invalidGui();
      return { key, label, kind: "choice", options,
        ...(data.emptyLabel === undefined ? {} : {emptyLabel: guiText(data.emptyLabel)}),
        ...(data.defaultValue === undefined ? {} : {defaultValue: guiText(data.defaultValue)}),
        ...(data.dependsOn === undefined ? {} : {dependsOn: guiText(data.dependsOn)}) };
    }
    if (data.kind === "record") {
      const keys: Record<string, IntegerFilter[]> = Object.create(null);
      if (data.keysSource === "history") {
        for (const [entity, nativeKeys] of Object.entries(historyKeys)) {
          keys[entity] = catalog.entries(`gui_keys_${entity}`).map(row => {
            if (!(nativeKeys as readonly string[]).includes(row.valueCode)) invalidGui();
            return bounds(catalog.definition(row), row.valueCode);
          });
          if (keys[entity].length !== nativeKeys.length) invalidGui();
        }
      } else if (data.keysSource === "audit") {
        const descriptor = catalog.get("gui_keys", "audit");
        for (const entity of catalog.choices("audit_entity")) keys[entity.value] = [bounds(descriptor, key)];
      } else invalidGui();
      return { key, label, kind: "record", entityField: guiText(data.entityField), keys };
    }
    return invalidGui();
  });
  if (!fields.length || fields.length > 32) invalidGui();
  for (const field of fields) {
    if (field.kind === "record" && !fields.some(parent => parent.key === field.entityField && parent.kind === "choice")) invalidGui();
    if (field.kind === "choice" && field.dependsOn && !fields.some(parent => parent.key === field.dependsOn && parent.key !== field.key)) invalidGui();
    if (field.kind === "date" && field.notAfter && !fields.some(target=>target.key===field.notAfter&&target.kind==="date"&&target.key!==field.key)) invalidGui();
    const visited = new Set<string>();
    let dependency: FilterField | undefined = field;
    while (dependency) {
      if (visited.has(dependency.key)) invalidGui();
      visited.add(dependency.key);
      const parent: string | undefined = dependency.kind === "record" ? dependency.entityField : dependency.kind === "choice" ? dependency.dependsOn : undefined;
      dependency = parent ? fields.find(candidate => candidate.key === parent) : undefined;
    }
  }
  return { view, fields, pagination, help: guiText(settings.help), submitLabel: guiText(settings.submitLabel) };
}
export async function getFilterMetadata(view: FilterView, userId: number): Promise<FilterMetadata> {
  const resource = filterReadResource(view);
  return authorizedReadSnapshot(resource, { userId, resource }, async connection => buildFilterMetadata(view, await readGuiCatalog(connection)));
}

const filterErrorCodes: Record<FilterView, string> = {
  appointments:"INVALID_FILTER", repairs:"INVALID_FILTER", parts:"INVALID_FILTER", invoices:"INVALID_FILTER",
  audit:"INVALID_AUDIT_FILTER", history:"INVALID_HISTORY_FILTER", "audit-trail":"INVALID_AUDIT_QUERY",
};

export function checkFilterParameters(metadata: FilterMetadata, params: URLSearchParams) {
  try { return validateFilterParameters(metadata, params); }
  catch { throw new ApiError(400, filterErrorCodes[metadata.view], "Check the filters against the current screen configuration."); }
}

/** Call after authorization, on the same snapshot/connection as the data read.
 * Convert only the existing approved parameters; metadata cannot add SQL inputs.
 * Reparse the result with the existing typed parser to retain database limits. */
export async function configuredFilterParameters(connection: PoolConnection, view: FilterView, filters: object) {
  const metadata = buildFilterMetadata(view, await readGuiCatalog(connection));
  const params = new URLSearchParams();
  const values = filters as Record<string, unknown>;
  for (const key of parameterKeys[view]) {
    const value = values[key];
    if (value !== undefined) params.set(key, typeof value === "object" ? JSON.stringify(value) : String(value));
  }
  return checkFilterParameters(metadata, params);
}
