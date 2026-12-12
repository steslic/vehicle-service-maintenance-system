import "server-only";
import { ApiError } from "./api-errors";
import { isRecordResource, type RecordResource } from "../record-contract";
import type { AuthorizedReadScope } from "./read-authorization";

// Fixed SQL/privacy bindings. Labels, field order, widgets and validation live
// in IndicatorValue GUI domains; metadata cannot expand these projections.
export const recordSchemas = {
  appointments: { entityType: "ServiceAppointment", table: "ServiceAppointment", id: "AppointmentID", key: "appointmentId",
    joins: "JOIN Vehicle ON Vehicle.VehicleID = ServiceAppointment.VehicleID JOIN Region ON Region.RegionID = ServiceAppointment.RegionID",
    projection: "ServiceAppointment.AppointmentID AS appointmentId, ServiceAppointment.VehicleID AS vehicleId, ServiceAppointment.TechnicianID AS technicianId, AppointmentDateTime AS appointmentDateTime, ServiceAppointment.Status AS status, EstimatedDuration AS estimatedDuration, CONCAT_WS(' ', Vehicle.Year, Vehicle.Make, Vehicle.Model) AS vehicle, Vehicle.VIN AS vin, ServiceRequestDescription AS serviceRequestDescription, Region.RegionName AS regionName" },
  repairs: { entityType: "Repair", table: "Repair", id: "RepairID", key: "repairId",
    joins: "JOIN ServiceAppointment ON ServiceAppointment.AppointmentID = Repair.AppointmentID JOIN Vehicle ON Vehicle.VehicleID = ServiceAppointment.VehicleID LEFT JOIN IndicatorValue repairTypeLabel ON repairTypeLabel.IndicatorName = 'repair_type' AND repairTypeLabel.ValueCode = Repair.RepairType",
    projection: "RepairID AS repairId, Repair.AppointmentID AS appointmentId, RepairDateTime AS repairDateTime, CompletionDateTime AS completionDateTime, Repair.Status AS status, ServiceAppointment.VehicleID AS vehicleId, ServiceAppointment.TechnicianID AS technicianId, CONCAT_WS(' ', Vehicle.Year, Vehicle.Make, Vehicle.Model) AS vehicle, Vehicle.VIN AS vin, ServiceAppointment.AppointmentDateTime AS appointmentDateTime, ServiceAppointment.Status AS appointmentStatus, COALESCE(repairTypeLabel.Description, Repair.RepairType) AS repairType, RepairDescription AS repairDescription, CAST(LaborHours AS CHAR) AS laborHours, COALESCE((SELECT SUM(QuantityUsed) FROM PartsUsage WHERE PartsUsage.RepairID = Repair.RepairID), 0) AS partsUsed" },
  parts: { entityType: "Part", table: "Part", id: "PartID", key: "partId",
    joins: "",
    projection: "PartID AS partId, PartNumber AS partNumber, PartName AS partName, QuantityOnHand AS quantityOnHand, MinimumInventoryLevel AS minimumInventoryLevel, ActiveStatus AS active, CASE WHEN ActiveStatus = 0 THEN 'Inactive' WHEN QuantityOnHand = 0 THEN 'Out of stock' WHEN QuantityOnHand < MinimumInventoryLevel THEN 'Low stock' ELSE 'Available' END AS availability" },
  invoices: { entityType: "Invoice", table: "Invoice", id: "InvoiceID", key: "invoiceId",
    joins: "",
    projection: "InvoiceID AS invoiceId, AppointmentID AS appointmentId, InvoiceDate AS invoiceDate, Status AS status, CAST(TotalAmount AS CHAR) AS totalAmount" },
} as const;

/** Mirrors the vehicle/reference joins in the existing native views. Those
 * person views use USER(), so a shared service must apply the verified person's
 * assignment filter in its own authorized snapshot instead of querying them. */
export function recordReadSource(resource: RecordResource, scope: AuthorizedReadScope) {
  const schema = recordSchemas[resource];
  const assignedResource = resource === "appointments" || resource === "repairs";
  // Technician has no general Technician/UserAccount name read entitlement.
  const technician = !assignedResource ? "" : scope.scope === "assigned" ? ", 'You' AS assignedTechnician" : ", Technician.Name AS assignedTechnician";
  const joins = schema.joins + (assignedResource && scope.scope === "shop" ? " JOIN Technician ON Technician.TechnicianID = ServiceAppointment.TechnicianID" : "");
  return { from: `${schema.table}${joins ? ` ${joins}` : ""}`, projection: schema.projection + technician };
}

export function recordLocation(resource: unknown, id: unknown): { resource: RecordResource; recordId: number } {
  if (typeof resource !== "string" || !isRecordResource(resource)) throw new ApiError(404, "RECORD_NOT_FOUND", "The record was not found.");
  if (typeof id !== "string" || !/^[1-9][0-9]{0,9}$/.test(id) || Number(id) > 2147483647) {
    throw new ApiError(400, "INVALID_RECORD_REFERENCE", "Provide a valid record ID.");
  }
  return { resource, recordId: Number(id) };
}
