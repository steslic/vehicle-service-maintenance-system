import "server-only";
import { ApiError } from "./api-errors";
import { defaultGridSort, gridSortKeys, type GridResource, type GridSort } from "../grid-contract";

const columns: Record<GridResource, Record<string, string>> = {
  appointments: { appointmentId: "AppointmentID", appointmentDateTime: "AppointmentDateTime", vehicleId: "vehicleId", technicianId: "technicianId", status: "status", estimatedDuration: "EstimatedDuration", vehicle:"vehicle", vin:"vin", serviceRequestDescription:"serviceRequestDescription", assignedTechnician:"assignedTechnician", regionName:"regionName" },
  repairs: { repairId: "RepairID", appointmentId: "appointmentId", repairDateTime: "RepairDateTime", completionDateTime: "CompletionDateTime", status: "status", vehicleId:"vehicleId", technicianId:"technicianId", vehicle:"vehicle", vin:"vin", assignedTechnician:"assignedTechnician", appointmentDateTime:"appointmentDateTime", appointmentStatus:"appointmentStatus", repairType:"repairType", repairDescription:"repairDescription", laborHours:"Repair.LaborHours", partsUsed:"partsUsed" },
  parts: { partId: "PartID", partNumber: "PartNumber", partName: "PartName", quantityOnHand: "QuantityOnHand", minimumInventoryLevel: "MinimumInventoryLevel", active: "ActiveStatus", availability:"availability" },
  // Qualify the DECIMAL column: MySQL resolves unqualified TotalAmount to the
  // case-insensitive totalAmount CHAR projection alias, which sorts lexically.
  invoices: { invoiceId: "InvoiceID", appointmentId: "AppointmentID", invoiceDate: "InvoiceDate", status: "Status", totalAmount: "Invoice.TotalAmount" },
  audit: { auditId: "a.AuditLogID", timestamp: "a.Timestamp", actorUserId: "a.UserID", action: "a.Action", entityType: "a.AffectedEntity", entityId: "a.AffectedRecordID" },
  history: { historyId: "h.HistoryID", version: "h.HistoryVersion", timestamp: "h.HistoryRecordedAt", actorUserId: "h.HistoryUserID", validFrom: "h.HistoryValidFrom", validTo: "h.HistoryValidTo" },
};
const primary: Record<GridResource, string> = { appointments: "AppointmentID", repairs: "RepairID", parts: "PartID", invoices: "InvoiceID", audit: "a.AuditLogID", history: "h.HistoryID" };

export function parseGridSort(params: URLSearchParams, resource: GridResource): GridSort | undefined {
  if (!params.has("sort") && !params.has("direction")) return;
  const sort = params.getAll("sort"); const directions = params.getAll("direction");
  const direction = directions[0] ?? "asc";
  if (sort.length !== 1 || directions.length > 1 || !(gridSortKeys[resource] as readonly string[]).includes(sort[0]) || !["asc", "desc"].includes(direction)) {
    throw new ApiError(400, "INVALID_SORT", "Choose a supported sort column and asc or desc direction.");
  }
  return { key: sort[0], direction: direction as GridSort["direction"] };
}

/** Strict allowlist plus unique tie-breaker. No URL fragment becomes SQL. */
export function gridOrder(resource: GridResource, requested?: GridSort) {
  const sort = requested ?? defaultGridSort[resource];
  if (!Object.hasOwn(columns[resource], sort.key) || !["asc", "desc"].includes(sort.direction)) throw new ApiError(400, "INVALID_SORT", "Unsupported sorting.");
  const column = columns[resource][sort.key]; const direction = sort.direction === "desc" ? "DESC" : "ASC";
  return `${column} ${direction}${column === primary[resource] ? "" : `, ${primary[resource]} ${direction}`}`;
}
