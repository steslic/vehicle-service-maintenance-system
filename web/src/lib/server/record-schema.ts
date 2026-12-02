import "server-only";
import { ApiError } from "./api-errors";
import { isRecordResource, type DetailField, type RecordResource } from "../record-contract";

// Reviewed privacy projections, matching the existing operational read APIs.
// These descriptors describe fields; they never grant reads or transitions.
const field = (key: string, label: string, kind: DetailField["kind"] = "text"): DetailField => ({ key, label, kind });
export const recordSchemas = {
  appointments: { entityType: "ServiceAppointment", title: "Appointment", table: "ServiceAppointment", id: "AppointmentID", key: "appointmentId",
    projection: "AppointmentID AS appointmentId, VehicleID AS vehicleId, TechnicianID AS technicianId, AppointmentDateTime AS appointmentDateTime, Status AS status, EstimatedDuration AS estimatedDuration",
    fields: [field("appointmentId", "Appointment", "integer"), field("appointmentDateTime", "Scheduled time (UTC)", "datetime"), field("vehicleId", "Vehicle", "integer"), field("technicianId", "Technician", "integer"), field("status", "Status", "status"), field("estimatedDuration", "Estimated minutes", "integer")] },
  repairs: { entityType: "Repair", title: "Repair", table: "Repair", id: "RepairID", key: "repairId",
    projection: "RepairID AS repairId, AppointmentID AS appointmentId, RepairDateTime AS repairDateTime, CompletionDateTime AS completionDateTime, Status AS status",
    fields: [field("repairId", "Repair", "integer"), field("appointmentId", "Appointment", "integer"), field("repairDateTime", "Repair time (UTC)", "datetime"), field("completionDateTime", "Completion time (UTC)", "datetime"), field("status", "Status", "status")] },
  parts: { entityType: "Part", title: "Part", table: "Part", id: "PartID", key: "partId",
    projection: "PartID AS partId, PartNumber AS partNumber, PartName AS partName, QuantityOnHand AS quantityOnHand, MinimumInventoryLevel AS minimumInventoryLevel, ActiveStatus AS active",
    fields: [field("partId", "Part", "integer"), field("partNumber", "Part number"), field("partName", "Name"), field("quantityOnHand", "On hand", "integer"), field("minimumInventoryLevel", "Minimum inventory", "integer"), field("active", "Active", "boolean")] },
  invoices: { entityType: "Invoice", title: "Invoice", table: "Invoice", id: "InvoiceID", key: "invoiceId",
    projection: "InvoiceID AS invoiceId, AppointmentID AS appointmentId, InvoiceDate AS invoiceDate, Status AS status, CAST(TotalAmount AS CHAR) AS totalAmount",
    fields: [field("invoiceId", "Invoice", "integer"), field("appointmentId", "Appointment", "integer"), field("invoiceDate", "Invoice date", "date"), field("status", "Status", "status"), field("totalAmount", "Invoice value", "money")] },
} as const;

export function recordLocation(resource: unknown, id: unknown): { resource: RecordResource; recordId: number } {
  if (typeof resource !== "string" || !isRecordResource(resource)) throw new ApiError(404, "RECORD_NOT_FOUND", "The record was not found.");
  if (typeof id !== "string" || !/^[1-9][0-9]{0,9}$/.test(id) || Number(id) > 2147483647) {
    throw new ApiError(400, "INVALID_RECORD_REFERENCE", "Provide a valid record ID.");
  }
  return { resource, recordId: Number(id) };
}
