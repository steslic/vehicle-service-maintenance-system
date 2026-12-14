import "server-only";
import { auditedOperations, type AuditedOperation } from "../audit-rejections";

// Exact, constant SIGNAL messages verified in the existing procedure definitions.
// Raw diagnostics can contain private values, SQL or caller text; never select
// or forward them. Only these operation/message pairs produce public codes.
export const recordedReasonRules = [
  { operation: "sp_CreateServiceAppointment", message: "Invalid appointment information", code: "INVALID_APPOINTMENT" },
  { operation: "sp_CreateServiceAppointment", message: "Vehicle already has a conflicting appointment", code: "SCHEDULING_CONFLICT" },
  { operation: "sp_CreateServiceAppointment", message: "Technician already has a conflicting appointment", code: "SCHEDULING_CONFLICT" },
  { operation: "sp_CreateServiceAppointment", message: "Vehicle does not belong to the customer", code: "VEHICLE_CUSTOMER_MISMATCH" },
  { operation: "sp_CompleteRepair", message: "Insufficient parts inventory", code: "INSUFFICIENT_STOCK" },
  { operation: "sp_CompleteRepair", message: "Repair must be In Progress to be completed", code: "WORKFLOW_REQUIREMENTS" },
  { operation: "sp_CompleteRepair", message: "Appointment must be In Progress to complete a repair", code: "WORKFLOW_REQUIREMENTS" },
  { operation: "sp_CompleteRepair", message: "Each part needs an integer partId and a positive integer qty", code: "INVALID_PART_USAGE" },
  { operation: "sp_CompleteRepair", message: "Recording user is not authorized to complete this repair", code: "REPAIR_COMPLETION_DENIED" },
  { operation: "sp_FinalizeInvoice", message: "Invoice total must equal the sum of its line items", code: "INVOICE_TOTAL_MISMATCH" },
  { operation: "sp_CreateInvoice", message: "Invoices require a completed appointment", code: "INVOICE_APPOINTMENT_INCOMPLETE" },
  { operation: "sp_SetServiceAppointmentStatus", message: "Appointment has open repairs: complete or cancel them first", code: "APPOINTMENT_HAS_OPEN_REPAIRS" },
] as const satisfies readonly { operation: AuditedOperation; message: string; code: string }[];
const literal = (value: string) => `'${value.replaceAll("'", "''")}'`;
const procedure = "JSON_UNQUOTE(JSON_EXTRACT(a.NewValue, '$.Procedure'))";
const message = "JSON_UNQUOTE(JSON_EXTRACT(a.NewValue, '$.Error'))";
const procedureIs = (name: AuditedOperation) => `BINARY ${procedure} = BINARY ${literal(name)} AND BINARY a.AffectedEntity = BINARY ${literal(auditedOperations[name][0])}`;

/** Uses only existing SELECT columns; no request JSON or raw error leaves MySQL.
 * Loggers overwrite Procedure/Error after merging request input. Case-sensitive
 * exact matches, JSON string types and matching entities limit legacy data too. */
export function rejectedSummaryProjection() {
  const operation = Object.keys(auditedOperations).map(name => `WHEN ${procedureIs(name as AuditedOperation)} THEN ${literal(name)}`).join("\n");
  const reasons = recordedReasonRules.map(rule => `WHEN ${procedureIs(rule.operation)} AND BINARY ${message} = BINARY ${literal(rule.message)} THEN ${literal(rule.code)}`).join("\n");
  const guard = "a.Action = 'Rejected' AND JSON_TYPE(JSON_EXTRACT(a.NewValue, '$.Procedure')) = 'STRING'";
  return `CASE WHEN ${guard} THEN CASE ${operation} ELSE NULL END ELSE NULL END AS rejectedOperation,
          CASE WHEN ${guard} AND JSON_TYPE(JSON_EXTRACT(a.NewValue, '$.Error')) = 'STRING'
          THEN CASE ${reasons} ELSE NULL END ELSE NULL END AS rejectedReason`;
}
