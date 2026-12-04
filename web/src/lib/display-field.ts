import type { DetailField } from "./record-contract";
import { formatAmount } from "./client-api";

/** Renderer primitives; labels, order and category values are catalog data. */
export function displayRecordField(field: DetailField, value: string | number | null | undefined) {
  if (value === null || value === undefined) return "Not recorded";
  if (field.kind === "money") return formatAmount(String(value));
  if (field.kind === "boolean") return value === 1 ? "Yes" : "No";
  if (field.kind === "status") return field.options?.find(option => option.value === String(value))?.label ?? String(value);
  return String(value);
}
