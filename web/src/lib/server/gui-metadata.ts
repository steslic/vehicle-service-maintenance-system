import "server-only";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import type { DetailField, InputField, RecordResource } from "../record-contract";
import type { ScreenMetadata } from "../screen-contract";
import { filterViews, type FilterView, type FilterOption } from "../filter-contract";
import { gridSortKeys } from "../grid-contract";
import { ApiError } from "./api-errors";
import { recordSchemas } from "./record-schema";

export type IndicatorRow = { indicatorName: string; valueCode: string; description: string; displayOrder: number };
const unsafeKeys = new Set(["__proto__", "constructor", "prototype"]);
export function invalidGui(): never { throw new ApiError(503, "GUI_METADATA_UNAVAILABLE", "Screen metadata is unavailable. Ask the administrator to review the catalog."); }
export function guiText(value: unknown, max = 255): string {
  if (typeof value !== "string" || !value.trim() || value.length > max || /[\x00-\x1f\x7f]/.test(value)) invalidGui();
  return value;
}
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some(key => unsafeKeys.has(key))) invalidGui();
  return value as Record<string, unknown>;
}
function keys(value: Record<string, unknown>, allowed: string[]) { if (Object.keys(value).some(key => !allowed.includes(key))) invalidGui(); }
function whole(value: unknown, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) invalidGui(); return value;
}
const extraGridKeys: Record<string, readonly string[]> = {
  audit: [...gridSortKeys.audit, "rejectionStatus", "changes"], history: [...gridSortKeys.history, "record", "changes"],
  "audit-trail": ["eventId", "actor", "operation", "timestamp", "record", "changes"],
};

/** Parses data, never executable expressions, HTML, SQL identifiers or permissions.
 * All UI catalog rows live in the existing protected IndicatorValue relation. */
export class GuiCatalog {
  readonly rows: readonly IndicatorRow[];
  constructor(rows: readonly IndicatorRow[]) {
    if (rows.length > 2048) invalidGui();
    const seen = new Set<string>();
    for (const row of rows) {
      guiText(row.indicatorName, 64); guiText(row.valueCode, 100); guiText(row.description);
      whole(row.displayOrder, 0, 2147483647);
      const key = `${row.indicatorName}\0${row.valueCode}`;
      if (seen.has(key)) invalidGui(); seen.add(key);
    }
    this.rows = rows;
  }
  entries(domain: string) {
    return this.rows.filter(row => row.indicatorName === domain).sort((a, b) => a.displayOrder - b.displayOrder || a.valueCode.localeCompare(b.valueCode));
  }
  definition(row: IndicatorRow) {
    try { return object(JSON.parse(row.description)); } catch { return invalidGui(); }
  }
  get(domain: string, key: string) {
    const row = this.entries(domain).find(row => row.valueCode === key); if (!row) invalidGui(); return this.definition(row);
  }
  choices(domain: string): FilterOption[] {
    // A metadata reference cannot become an arbitrary SQL query.
    if (!/^[a-z][a-z0-9_]{0,63}$/.test(domain)) invalidGui();
    const rows = this.entries(domain); if (!rows.length) invalidGui();
    return rows.map(row => ({ value: row.valueCode, label: domain.startsWith("gui_") ? guiText(this.definition(row).label) : row.description }));
  }
  form(domain: string, allowed: readonly string[], depth = 0): InputField[] {
    if (!/^gui_form_[a-z0-9_]+$/.test(domain) || depth > 1) invalidGui();
    const rows = this.entries(domain);
    if (!rows.length) { const empty = this.get("gui_form", domain); if (empty.empty !== true || Object.keys(empty).length !== 1) invalidGui(); return []; }
    if (rows.length > 32) invalidGui();
    const fields = rows.map(row => {
      if (!allowed.includes(row.valueCode) || unsafeKeys.has(row.valueCode)) invalidGui();
      const data = this.definition(row);
      keys(data, ["label", "kind", "required", "min", "max", "maxLength", "maxItems", "future", "reference", "dependsOn", "itemDomain", "indicator"]);
      if (typeof data.required !== "boolean") invalidGui();
      const result: InputField = { key: row.valueCode, label: guiText(data.label), kind: data.kind as InputField["kind"], required: data.required };
      if (!["text", "integer", "record", "datetime", "parts", "choice", "decimal", "date"].includes(result.kind)) invalidGui();
      const properties = {decimal:["min","max"],date:[],text:["maxLength"],integer:["min","max"],record:["min","max","reference"],datetime:["future"],parts:["maxItems","itemDomain"],choice:["indicator"]};
      keys(data,["label","kind","required","dependsOn",...properties[result.kind]]);
      if (result.kind === "text") result.maxLength = whole(data.maxLength, 1, 500);
      if (result.kind === "integer" || result.kind === "record") {
        result.min = whole(data.min, -2147483648, 2147483647); result.max = whole(data.max, result.min, 2147483647);
      }
      if (result.kind === "decimal") {
        if (typeof data.min !== "number" || typeof data.max !== "number" || data.min < 0 || data.max > 99999999.99 || data.min > data.max) invalidGui();
        result.min = data.min; result.max = data.max;
      }
      if (result.kind === "record") {
        if (!["customers", "vehicles", "technicians", "appointments", "estimates", "invoices", "parts", "regions"].includes(String(data.reference))) invalidGui();
        result.reference = data.reference as InputField["reference"];
        if (result.reference === "parts") result.optionsPath = "/api/maintenance/options";
      }
      if (result.kind === "datetime") { if (typeof data.future !== "boolean") invalidGui(); result.future = data.future; }
      if (result.kind === "choice") result.options = this.choices(guiText(data.indicator, 64));
      if (result.kind === "parts") { result.maxItems = whole(data.maxItems, 1, 100); result.items = this.form(guiText(data.itemDomain, 64), ["partId", "qty"], depth + 1); if (result.items.length !== 2 || !result.items.every(item => ["integer", "record"].includes(item.kind) && item.required)) invalidGui(); }
      if (data.dependsOn !== undefined) result.dependsOn = guiText(data.dependsOn, 100);
      return result;
    });
    for (const field of fields) {
      const visited = new Set([field.key]); let dependency = field.dependsOn;
      while (dependency) {
        if (visited.has(dependency)) invalidGui(); visited.add(dependency);
        const parent = fields.find(candidate => candidate.key === dependency); if (!parent) invalidGui(); dependency = parent.dependsOn;
      }
    }
    return fields;
  }
  action(procedure: string, allowed: readonly string[]) {
    const data = this.get("gui_action", procedure); keys(data, ["label", "form"]);
    const fields = this.form(guiText(data.form, 64), allowed);
    if (fields.length !== allowed.length || allowed.some(key => !fields.some(field => field.key === key))) invalidGui();
    return { label: guiText(data.label), fields };
  }
  screen(resource: FilterView): ScreenMetadata {
    if (!filterViews.includes(resource)) invalidGui();
    const data = this.get("gui_screen", resource); keys(data, ["title", "listTitle", "help", "recordLabelKey"]);
    const operational = Object.hasOwn(recordSchemas, resource);
    const allowed = operational ? gridSortKeys[resource as RecordResource] : extraGridKeys[resource];
    const fields = this.entries(`${operational ? "gui_detail" : "gui_grid"}_${resource}`).map(row => {
      if (!allowed.includes(row.valueCode)) invalidGui();
      const definition = this.definition(row); keys(definition, ["label", "kind", "indicator", "grid"]);
      const field: DetailField = { key: row.valueCode, label: guiText(definition.label), kind: definition.kind as DetailField["kind"] };
      if (!["text", "integer", "datetime", "date", "money", "boolean", "status"].includes(field.kind)) invalidGui();
      if (definition.grid !== undefined && typeof definition.grid !== "boolean") invalidGui();
      if (field.kind === "status") field.options = this.choices(guiText(definition.indicator, 64));
      return { field, grid: definition.grid !== false };
    });
    if (!fields.length || fields.length > 32) invalidGui();
    const recordKey = operational ? recordSchemas[resource as RecordResource].key : undefined;
    const recordLabelKey = data.recordLabelKey === undefined ? recordKey : guiText(data.recordLabelKey, 100);
    if (recordKey && !fields.some(item => item.field.key === recordKey)) invalidGui();
    if (recordLabelKey && (!recordKey || !fields.some(item => item.field.key === recordLabelKey && item.grid))) invalidGui();
    return { resource, title: guiText(data.title), listTitle: guiText(data.listTitle), help: guiText(data.help),
      fields: fields.map(item => item.field), gridFields: fields.filter(item => item.grid).map(item => item.field), ...(recordKey ? {recordKey,recordLabelKey} : {}) };
  }

  /** Fixed related-record projection. Catalog rows can change presentation, never
   * select another table, add private columns, or choose an unbounded query. */
  repairPartsCollection() {
    const data=this.get("gui_collection","repair_parts");keys(data,["title","emptyLabel"]);
    const allowed=["partNumber","partName","quantityUsed","recordedDateTime"];
    const fields: DetailField[]=this.entries("gui_collection_repair_parts").map(row=>{
      if(!allowed.includes(row.valueCode))invalidGui();
      const definition=this.definition(row);keys(definition,["label","kind"]);
      const expected=row.valueCode==="quantityUsed" ? "integer" : row.valueCode==="recordedDateTime" ? "datetime" : "text";
      if(definition.kind!==expected)invalidGui();
      return {key:row.valueCode,label:guiText(definition.label),kind:expected};
    });
    if(fields.length!==allowed.length)invalidGui();
    return {title:guiText(data.title),emptyLabel:guiText(data.emptyLabel),fields};
  }
}

export async function readGuiCatalog(connection: PoolConnection) {
  try {
    const [rows] = await connection.execute<(RowDataPacket & IndicatorRow)[]>({
      sql: `SELECT IndicatorName AS indicatorName, ValueCode AS valueCode, Description AS description, DisplayOrder AS displayOrder
            FROM IndicatorValue ORDER BY IndicatorName ASC, DisplayOrder ASC, ValueCode ASC LIMIT 2049`, timeout: 5000,
    });
    return new GuiCatalog(rows);
  } catch (error) {
    // This runs after the employee's read-policy check. The shared service's
    // inability to read the screen catalog is setup failure, not a role denial.
    const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
    if (code === "ER_TABLEACCESS_DENIED_ERROR" || code === "ER_COLUMNACCESS_DENIED_ERROR") invalidGui();
    throw error;
  }
}
