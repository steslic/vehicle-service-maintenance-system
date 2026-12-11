/** Public sort keys only; SQL identifiers remain on the server. */
export type GridSort = { key: string; direction: "asc" | "desc" };
export const gridSortKeys = {
  appointments: ["appointmentId", "appointmentDateTime", "vehicleId", "technicianId", "status", "estimatedDuration", "vehicle", "vin", "serviceRequestDescription", "assignedTechnician", "regionName"],
  repairs: ["repairId", "appointmentId", "repairDateTime", "completionDateTime", "status", "vehicleId", "technicianId", "vehicle", "vin", "assignedTechnician", "appointmentDateTime", "appointmentStatus", "repairType", "repairDescription", "laborHours", "partsUsed"],
  parts: ["partId", "partNumber", "partName", "quantityOnHand", "minimumInventoryLevel", "active", "availability"],
  invoices: ["invoiceId", "appointmentId", "invoiceDate", "status", "totalAmount"],
  audit: ["auditId", "timestamp", "actorUserId", "action", "entityType", "entityId"],
  history: ["historyId", "version", "timestamp", "actorUserId", "validFrom", "validTo"],
} as const;
export type GridResource = keyof typeof gridSortKeys;
export const defaultGridSort: Record<GridResource, GridSort> = {
  appointments: { key: "appointmentDateTime", direction: "asc" }, repairs: { key: "repairDateTime", direction: "asc" },
  parts: { key: "partNumber", direction: "asc" }, invoices: { key: "invoiceDate", direction: "asc" },
  audit: { key: "timestamp", direction: "desc" }, history: { key: "timestamp", direction: "desc" },
};
export function gridHref(path: string, params: URLSearchParams, changes: Record<string, string>) {
  const next = new URLSearchParams(params);
  for (const [key, value] of Object.entries(changes)) next.set(key, value);
  return `${path}?${next}`;
}
