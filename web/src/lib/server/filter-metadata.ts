import "server-only";
import type { RowDataPacket } from "mysql2/promise";
import { filterViews, type FilterField, type FilterMetadata, type FilterOption, type FilterView, type IntegerFilter } from "../filter-contract";
import { historyKeys } from "../audit-contract";
import { recordSchemas } from "./record-schema";
import { authorizedReadSnapshot } from "./read-authorization";
import type { ReadResource } from "./read-policy";
import { ApiError } from "./api-errors";

const max = 2147483647;
const label = (key: string) => key.replace(/ID$/, " ID").replace(/([a-z])([A-Z])/g, "$1 $2");
const positive = (key: string, title: string): IntegerFilter => ({ key, label: title, min: 1, max });
const historyKeyMetadata = Object.fromEntries(Object.entries(historyKeys).map(([entity, keys]) => [entity, keys.map(key => ({ key, label: label(key), min: key === "LineNumber" ? -2147483648 : 1, max }))]));
const statusIndicators = { ServiceAppointment: "appointment_status", Repair: "repair_status", Invoice: "invoice_status" } as const;
type Catalogs = Record<string, FilterOption[]>;

export function parseFilterView(params: URLSearchParams): FilterView {
  const views = params.getAll("view");
  if (views.length !== 1 || !filterViews.includes(views[0] as FilterView) || [...params.keys()].some(key => key !== "view")) throw new ApiError(400, "INVALID_FILTER_VIEW", "Choose a supported filter view.");
  return views[0] as FilterView;
}
export function filterReadResource(view: FilterView): ReadResource { return view === "audit-trail" ? "audit" : view; }

/** Public descriptors derive key shapes from the existing reader whitelist and
 * category values from the selected reference domains, never from record scans. */
export function buildFilterMetadata(view: FilterView, catalogs: Catalogs): FilterMetadata {
  const choice = (key: string, title: string, options: FilterOption[], emptyLabel?: string): FilterField => ({ key, label: title, kind: "choice", options, ...(emptyLabel === undefined ? {} : { emptyLabel }) });
  const dates: FilterField[] = [{ key: "from", label: "From date (UTC)", kind: "date" }, { key: "to", label: "Through date (UTC)", kind: "date" }];
  let fields: FilterField[];
  if (view === "audit" || view === "history" || view === "audit-trail") {
    const entities = view === "audit" ? catalogs.audit_entity ?? [] : Object.keys(historyKeys).map(value => ({ value, label: label(value) }));
    fields = [choice("entityType", "Entity", entities, view === "audit" ? "All entities" : undefined)];
    if (view !== "audit") fields[0] = { ...fields[0] as Extract<FilterField, {kind: "choice"}>, defaultValue: "Repair" };
    fields.push({ kind: "record", key: view === "audit" ? "entityId" : "recordId", label: "Record ID", entityField: "entityType",
      keys: view === "audit" ? Object.fromEntries(entities.map(entity => [entity.value, [positive("entityId", "Record ID")]])) : historyKeyMetadata });
    if (view === "audit") fields.push(choice("action", "Action", catalogs.audit_action ?? [], "All actions"), { kind: "integer", ...positive("auditId", "Audit event ID") });
    fields.push({ kind: "actor", ...positive("actorUserId", view === "history" ? "Version actor ID" : "Responsible user ID"), allowUnknown: view !== "audit-trail" }, ...dates);
  } else if (view === "parts") fields = [{ ...choice("lowInventory", "Inventory", [{ value: "false", label: "All parts" }, { value: "true", label: "Below minimum inventory" }]) as Extract<FilterField, {kind: "choice"}>, defaultValue: "false" }];
  else {
    const entity = recordSchemas[view].entityType;
    fields = [{ key: "date", label: "Report date (UTC)", kind: "date" }];
    if (view === "repairs") fields.push({ ...choice("dateField", "Date applies to", [{ value: "repair", label: "Repair date" }, { value: "completion", label: "Completion date" }]) as Extract<FilterField, {kind: "choice"}>, defaultValue: "repair", dependsOn: "date" });
    fields.push(choice("status", "Status", catalogs[statusIndicators[entity]] ?? [], "All statuses"));
  }
  return { view, fields, pagination: view === "audit-trail" ? "cursor" : "offset", submitLabel: ["audit", "history", "audit-trail"].includes(view) ? "Search" : "Apply filters",
    help: view === "history" ? "Dates and actor filter version recording, not closure events. Enter every part of a composite key, or leave it empty. Dates include both selected UTC days."
      : view === "audit-trail" ? "Dates include both selected UTC days. Responsible user filters the recorded actor; your authenticated identity determines access."
      : view === "audit" ? "Dates include both selected UTC days. Record ID requires an entity. User IDs identify application users."
      : "Dates use the UTC report calendar. Categories match the current reference catalog." };
}

export async function getFilterMetadata(view: FilterView, userId: number): Promise<FilterMetadata> {
  const resource = filterReadResource(view);
  return authorizedReadSnapshot(resource, { userId, resource }, async connection => {
    const domains = view === "audit" ? ["audit_entity", "audit_action"]
      : view === "appointments" || view === "repairs" || view === "invoices" ? [statusIndicators[recordSchemas[view].entityType]] : [];
    const catalogs: Catalogs = {};
    if (domains.length) {
      const [rows] = await connection.execute<(RowDataPacket & { domain: string; value: string })[]>({
        sql: `SELECT IndicatorName AS domain, ValueCode AS value FROM IndicatorValue WHERE IndicatorName IN (${domains.map(() => "?").join(",")}) ORDER BY IndicatorName ASC, ValueCode ASC`, timeout: 5000,
      }, domains);
      for (const row of rows) (catalogs[row.domain] ??= []).push({ value: row.value, label: label(row.value) });
    }
    return buildFilterMetadata(view, catalogs);
  });
}
