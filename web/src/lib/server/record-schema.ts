import "server-only";
import { ApiError } from "./api-errors";
import { isRecordResource, type RecordResource } from "../record-contract";

// Fixed SQL/privacy bindings. Labels, field order, widgets and validation live
// in IndicatorValue GUI domains; metadata cannot expand these projections.
export const recordSchemas = {
  appointments: { entityType: "ServiceAppointment", table: "ServiceAppointment", id: "AppointmentID", key: "appointmentId",
    projection: "AppointmentID AS appointmentId, VehicleID AS vehicleId, TechnicianID AS technicianId, AppointmentDateTime AS appointmentDateTime, Status AS status, EstimatedDuration AS estimatedDuration" },
  repairs: { entityType: "Repair", table: "Repair", id: "RepairID", key: "repairId",
    projection: "RepairID AS repairId, AppointmentID AS appointmentId, RepairDateTime AS repairDateTime, CompletionDateTime AS completionDateTime, Status AS status" },
  parts: { entityType: "Part", table: "Part", id: "PartID", key: "partId",
    projection: "PartID AS partId, PartNumber AS partNumber, PartName AS partName, QuantityOnHand AS quantityOnHand, MinimumInventoryLevel AS minimumInventoryLevel, ActiveStatus AS active" },
  invoices: { entityType: "Invoice", table: "Invoice", id: "InvoiceID", key: "invoiceId",
    projection: "InvoiceID AS invoiceId, AppointmentID AS appointmentId, InvoiceDate AS invoiceDate, Status AS status, CAST(TotalAmount AS CHAR) AS totalAmount" },
} as const;

export function recordLocation(resource: unknown, id: unknown): { resource: RecordResource; recordId: number } {
  if (typeof resource !== "string" || !isRecordResource(resource)) throw new ApiError(404, "RECORD_NOT_FOUND", "The record was not found.");
  if (typeof id !== "string" || !/^[1-9][0-9]{0,9}$/.test(id) || Number(id) > 2147483647) {
    throw new ApiError(400, "INVALID_RECORD_REFERENCE", "Provide a valid record ID.");
  }
  return { resource, recordId: Number(id) };
}
