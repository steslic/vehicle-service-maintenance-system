/** Public presentation contract. No SQL, credentials, or authorization matrix. */
export const recordResources = ["appointments", "repairs", "parts", "invoices"] as const;
export type RecordResource = typeof recordResources[number];
export function isRecordResource(value: string): value is RecordResource {
  return (recordResources as readonly string[]).includes(value);
}
export type DetailField = {
  key: string; label: string; kind: "text" | "integer" | "datetime" | "date" | "money" | "boolean" | "status";
  options?: { value: string; label: string }[];
};
export type InputField = {
  key: string; label: string; kind: "text" | "parts" | "integer" | "datetime" | "record"; required: boolean;
  maxLength?: number; maxItems?: number; min?: number; max?: number; future?: boolean;
  reference?: "customers" | "vehicles" | "technicians"; dependsOn?: string;
};
export type RecordAction = {
  id: string; label: string; target: string; targetLabel: string;
  confirmation: boolean; fields: InputField[];
};
export type RecordDetail = {
  resource: RecordResource; recordId: number; title: string; entityType: string;
  record: Record<string, string | number | null>; fields: DetailField[];
  workflow: { availability: "ready" | "unavailable" | "read-only"; actions: RecordAction[] };
};

export type FormValues = Record<string, unknown>;
/** The same field validation runs in the renderer and before the typed adapter. */
export function validateActionValues(fields: readonly InputField[], input: unknown) {
  const errors: Record<string, string> = {};
  const values: FormValues = {};
  if (!input || typeof input !== "object" || Array.isArray(input)) return { values, errors: { form: "Provide valid form values." } };
  const source = input as FormValues;
  if (Object.keys(source).some(key => !fields.some(field => field.key === key))) errors.form = "Unexpected form fields. Refresh the record.";
  const integer = (value: unknown) => (typeof value === "number" || (typeof value === "string" && /^[0-9]+$/.test(value)))
    && Number.isSafeInteger(Number(value)) && Number(value) >= 1 && Number(value) <= 2147483647;
  for (const field of fields) {
    const value = source[field.key];
    if (field.kind === "text") {
      if (value === undefined || value === null || value === "") {
        if (field.required) errors[field.key] = `Enter ${field.label.toLowerCase()}.`;
      } else if (typeof value !== "string" || !value.trim() || value.length > (field.maxLength ?? 500)) {
        errors[field.key] = `${field.label} must contain text of at most ${field.maxLength ?? 500} characters.`;
      } else values[field.key] = value.trim();
    } else if (field.kind === "integer" || field.kind === "record") {
      if (value === undefined || value === null || value === "") {
        if (field.required) errors[field.key] = `${field.kind === "record" ? "Select" : "Enter"} ${field.label.toLowerCase()}.`;
      } else if (!integer(value) || Number(value) < (field.min ?? 1) || Number(value) > (field.max ?? 2147483647)) {
        errors[field.key] = `${field.label} must be a whole number from ${field.min ?? 1} to ${field.max ?? 2147483647}.`;
      } else values[field.key] = Number(value);
    } else if (field.kind === "datetime") {
      if (value === undefined || value === null || value === "") {
        if (field.required) errors[field.key] = `Enter ${field.label.toLowerCase()}.`;
      } else {
        const normalized = typeof value === "string" ? value.replace(" ", "T") : "";
        const canonical = normalized.length === 16 ? `${normalized}:00` : normalized;
        const date = new Date(`${canonical}Z`);
        if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(canonical) || canonical < "1000-01-01T00:00:00"
            || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 19) !== canonical || field.future && date.getTime() <= Date.now()) {
          errors[field.key] = `${field.label} must be a valid ${field.future ? "future " : ""}UTC date and time.`;
        } else values[field.key] = canonical.replace("T", " ");
      }
    } else {
      const parts = value ?? [];
      if (!Array.isArray(parts) || parts.length > (field.maxItems ?? 100) || (field.required && !parts.length)) {
        errors[field.key] = `Enter at most ${field.maxItems ?? 100} parts.`;
      } else {
        values[field.key] = parts.map((row: unknown, index) => {
          if (!row || typeof row !== "object" || Array.isArray(row)
              || Object.keys(row).some(key => !["partId", "qty"].includes(key))) {
            errors[`${field.key}.${index}`] = "Enter a part ID and quantity."; return {};
          }
          const part = row as FormValues;
          for (const name of ["partId", "qty"]) if (!integer(part[name])) errors[`${field.key}.${index}.${name}`] = "Enter a positive whole number up to 2147483647.";
          return { partId: Number(part.partId), qty: Number(part.qty) };
        });
      }
    }
  }
  return { values, errors };
}
