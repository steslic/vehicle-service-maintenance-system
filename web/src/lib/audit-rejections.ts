/** Reviewed display names for recorded business procedures, not an execution or
 * authorization allowlist. Never derive operation names from request parameters. */
export const auditedOperations = {
  sp_SetAppointmentRegion: ["ServiceAppointment", "Record service region"],
  sp_RecordRepairLaborCost: ["Repair", "Record internal labor expense"],
  sp_CreateCustomer: ["Customer", "Create customer"], sp_UpdateCustomer: ["Customer", "Update customer"],
  sp_CreateVehicle: ["Vehicle", "Create vehicle"], sp_UpdateVehicle: ["Vehicle", "Update vehicle"],
  sp_CreateTechnician: ["Technician", "Create technician"], sp_UpdateTechnician: ["Technician", "Update technician"],
  sp_CreatePart: ["Part", "Create part"], sp_UpdatePart: ["Part", "Update part"], sp_AdjustPartInventory: ["Part", "Adjust inventory"],
  sp_CreateServiceAppointment: ["ServiceAppointment", "Create appointment"], sp_UpdateServiceAppointment: ["ServiceAppointment", "Update appointment"], sp_SetServiceAppointmentStatus: ["ServiceAppointment", "Change appointment status"],
  sp_CreateRepair: ["Repair", "Create repair"], sp_UpdateRepair: ["Repair", "Update repair"], sp_SetRepairStatus: ["Repair", "Change repair status"],
  sp_CompleteRepair: ["Repair", "Complete repair"], sp_OverrideRepairCompletion: ["Repair", "Override repair completion"],
  sp_CreateRepairEstimate: ["RepairEstimate", "Create estimate"], sp_UpdateRepairEstimate: ["RepairEstimate", "Update estimate"],
  sp_SubmitRepairEstimate: ["RepairEstimate", "Submit estimate"], sp_DecideRepairEstimate: ["RepairEstimate", "Decide estimate"], sp_FinalizeRepairEstimate: ["RepairEstimate", "Finalize estimate"], sp_ExpireRepairEstimate: ["RepairEstimate", "Expire estimate"],
  sp_CreateEstimateLineItem: ["EstimateLineItem", "Create estimate line"], sp_UpdateEstimateLineItem: ["EstimateLineItem", "Update estimate line"], sp_DeleteEstimateLineItem: ["EstimateLineItem", "Delete estimate line"],
  sp_CreateInvoice: ["Invoice", "Create invoice"], sp_UpdateInvoice: ["Invoice", "Update invoice"], sp_FinalizeInvoice: ["Invoice", "Finalize invoice"],
  sp_CreateInvoiceLineItem: ["InvoiceLineItem", "Create invoice line"], sp_UpdateInvoiceLineItem: ["InvoiceLineItem", "Update invoice line"], sp_DeleteInvoiceLineItem: ["InvoiceLineItem", "Delete invoice line"],
} as const;
export type AuditedOperation = keyof typeof auditedOperations;
export const rejectionReasons = {
  INVALID_APPOINTMENT: { label: "Invalid appointment information.", operation: "sp_CreateServiceAppointment" },
  SCHEDULING_CONFLICT: { label: "Scheduling conflict.", operation: "sp_CreateServiceAppointment" },
  INSUFFICIENT_STOCK: { label: "Insufficient parts inventory.", operation: "sp_CompleteRepair" },
  WORKFLOW_REQUIREMENTS: { label: "Workflow requirements were not met.", operation: "sp_CompleteRepair" },
  INVOICE_TOTAL_MISMATCH: { label: "Invoice total does not match its line items. Update the total before finalizing.", operation: "sp_FinalizeInvoice" },
  INVOICE_APPOINTMENT_INCOMPLETE: { label: "Complete the appointment before creating its invoice.", operation: "sp_CreateInvoice" },
  APPOINTMENT_HAS_OPEN_REPAIRS: { label: "Complete or cancel the appointment's open repairs before completing the appointment.", operation: "sp_SetServiceAppointmentStatus" },
  VEHICLE_CUSTOMER_MISMATCH: { label: "The selected vehicle does not belong to the selected customer.", operation: "sp_CreateServiceAppointment" },
  INVALID_PART_USAGE: { label: "Each part needs a valid part ID and a positive whole-number quantity.", operation: "sp_CompleteRepair" },
  REPAIR_COMPLETION_DENIED: { label: "The recorded user was not authorized to complete this repair.", operation: "sp_CompleteRepair" },
} as const;
export type AuditRejection = { operation: string | null; reason: string | null };

/** Defense in depth for both SQL projections and rendering: unknown/mismatched
 * identifiers never become a label; reason text is always a fixed reviewed label. */
export function reviewedRejection(entity: string, operation: unknown, reason: unknown): AuditRejection {
  if (typeof operation !== "string" || !Object.hasOwn(auditedOperations, operation)
      || auditedOperations[operation as AuditedOperation][0] !== entity) return { operation: null, reason: null };
  const approvedReason = typeof reason === "string" && Object.hasOwn(rejectionReasons, reason)
    && rejectionReasons[reason as keyof typeof rejectionReasons].operation === operation ? reason : null;
  return { operation, reason: approvedReason };
}
export function rejectionLabels(entity: string, rejection?: AuditRejection) {
  const safe = reviewedRejection(entity, rejection?.operation, rejection?.reason);
  return { operation: safe.operation === null ? null : auditedOperations[safe.operation as AuditedOperation][1],
    reason: safe.reason === null ? null : rejectionReasons[safe.reason as keyof typeof rejectionReasons].label };
}
