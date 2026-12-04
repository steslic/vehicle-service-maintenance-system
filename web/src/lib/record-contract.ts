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
  key: string; label: string; kind: "text" | "parts" | "integer" | "datetime" | "record" | "choice"; required: boolean;
  maxLength?: number; maxItems?: number; min?: number; max?: number; future?: boolean;
  reference?: "customers" | "vehicles" | "technicians"; dependsOn?: string;
  items?: InputField[]; options?: { value: string; label: string }[];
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
    const complete = field.kind === "text" ? Number.isSafeInteger(field.maxLength) && field.maxLength! > 0
      : field.kind === "integer" || field.kind === "record" ? Number.isSafeInteger(field.min) && Number.isSafeInteger(field.max) && field.min! <= field.max!
      : field.kind === "datetime" ? typeof field.future === "boolean"
      : field.kind === "choice" ? Array.isArray(field.options) && field.options.length > 0
      : field.kind === "parts" && Number.isSafeInteger(field.maxItems) && field.maxItems! > 0 && Array.isArray(field.items) && field.items.length > 0;
    if (!complete) { errors.form = "Form metadata is unavailable. Refresh before trying again."; continue; }
    const value = source[field.key];
    if (field.kind === "text") {
      if (value === undefined || value === null || value === "") {
        if (field.required) errors[field.key] = `Enter ${field.label.toLowerCase()}.`;
      } else if (typeof value !== "string" || !value.trim() || value.length > field.maxLength!) {
        errors[field.key] = `${field.label} must contain text of at most ${field.maxLength} characters.`;
      } else values[field.key] = value.trim();
    } else if (field.kind === "integer" || field.kind === "record") {
      if (value === undefined || value === null || value === "") {
        if (field.required) errors[field.key] = `${field.kind === "record" ? "Select" : "Enter"} ${field.label.toLowerCase()}.`;
      } else if (!integer(value) || Number(value) < field.min! || Number(value) > field.max!) {
        errors[field.key] = `${field.label} must be a whole number from ${field.min} to ${field.max}.`;
      } else values[field.key] = Number(value);
    } else if (field.kind === "choice") {
      if (value === undefined || value === null || value === "") {
        if (field.required) errors[field.key] = `Select ${field.label.toLowerCase()}.`;
      } else if (typeof value !== "string" || !field.options?.some(option => option.value === value)) errors[field.key] = `Choose a valid ${field.label.toLowerCase()}.`;
      else values[field.key] = value;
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
      if (!Array.isArray(parts) || parts.length > field.maxItems! || (field.required && !parts.length)) {
        errors[field.key] = `Enter ${field.required ? "at least one and " : ""}at most ${field.maxItems} rows for ${field.label.toLowerCase()}.`;
      } else {
        values[field.key] = parts.map((row: unknown, index) => {
          const item = validateActionValues(field.items!, row);
          for (const [key, error] of Object.entries(item.errors)) errors[`${field.key}.${index}.${key}`] = error;
          return item.values;
        });
      }
    }
  }
  return { values, errors };
}
