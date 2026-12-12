import type { AuditRejection } from "./audit-rejections";

/** Shared public key inventory; table names and read permissions stay server-only. */
export const historyKeys = {
  Customer: ["CustomerID"], Vehicle: ["VehicleID"], Technician: ["TechnicianID"], Part: ["PartID"],
  ServiceAppointment: ["AppointmentID"], Repair: ["RepairID"], RepairEstimate: ["EstimateID"],
  EstimateLineItem: ["EstimateID", "LineNumber"], Invoice: ["InvoiceID"], InvoiceLineItem: ["InvoiceLineItemID"], PartsUsage: ["PartsUsageID"],
} as const;
export type HistoryEntity = keyof typeof historyKeys;
export type ChangeValues = Record<string, string | number | null>;
export type TemporalEvent = {
  eventId: string; entityType: HistoryEntity; recordId: Record<string, number>; operation: string;
  changedFields: string[]; actor: { userId: number } | null; timestamp: string;
  previousValue: ChangeValues | null; newValue: ChangeValues | null;
};
export type TemporalEventPage = { records: TemporalEvent[]; pageSize: number; nextBeforeEventId: string | null };
export type AuditEvent = {
  // currentName is a live directory label, not the name at the event time.
  auditId: number; actor: { userId: number; currentName?: string | null } | null; action: string; timestamp: string; entityType: string; entityId: number | null;
  previousValue: ChangeValues | null; newValue: ChangeValues | null;
  rejection?: AuditRejection;
};
export type HistoryVersion = {
  entityType: HistoryEntity; recordId: Record<string, number>; historyId: string; version: string; origin: string;
  actor: { userId: number } | null; timestamp: string; validFrom: string | null; validTo: string | null; isCurrent: boolean;
  startEventId: string | null; endEventId: string | null;
  previousVersion: { historyId: string; version: string; validFrom: string | null; validTo: string | null } | null;
  previousValue: ChangeValues | null; newValue: ChangeValues;
  closure: { operation: string | null; timestamp: string; actor: { userId: number } | null } | null;
};
// Manager-only audit: display only reviewed fields; exclude arbitrary JSON, errors, contacts and customer prices.
export const displayedChangeKeys = ["Status", "AppointmentDateTime", "EstimatedDuration", "CompletionDateTime", "QuantityOnHand", "QuantityUsed", "CompletionMode",
  "CustomerID", "VehicleID", "Make", "Model", "Year", "TechnicianID", "ActiveStatus", "PartID", "MinimumInventoryLevel", "AppointmentID", "CancellationDate",
  "RepairID", "RepairDateTime", "RepairType", "LaborHours", "ActualLaborCost", "RegionID", "EstimateID", "EstimateDate", "ApprovalDateTime", "LineNumber", "Quantity", "InvoiceID", "InvoiceDate", "FinalizationDateTime", "InvoiceLineItemID", "PartsUsageID", "RecordedDateTime"] as const;

export function recordHref(entity: string, id: number | Record<string, number> | null) {
  const resources: Record<string, { resource: string; key: string }> = {
    ServiceAppointment: { resource: "appointments", key: "AppointmentID" }, Repair: { resource: "repairs", key: "RepairID" },
    Part: { resource: "parts", key: "PartID" }, Invoice: { resource: "invoices", key: "InvoiceID" },
  };
  if (!Object.hasOwn(resources, entity)) return;
  const value = typeof id === "number" ? id : id?.[resources[entity].key];
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= 2147483647 ? `/${resources[entity].resource}/${value}` : undefined;
}
export function historyHref(entity: string, id: number | Record<string, number> | null) {
  if (!Object.hasOwn(historyKeys, entity) || id === null) return;
  const keys: readonly string[] = historyKeys[entity as HistoryEntity];
  if (typeof id === "number" && keys.length !== 1) return;
  const record = typeof id === "number" ? { [keys[0]]: id } : id;
  if (Object.keys(record).length !== keys.length || keys.some(key => !Object.hasOwn(record, key)
      || !Number.isSafeInteger(record[key]) || record[key] < (key === "LineNumber" ? -2147483648 : 1) || record[key] > 2147483647)) return;
  return `/history?${new URLSearchParams({ entityType: entity, recordId: typeof id === "number" ? String(id) : JSON.stringify(id) })}`;
}
