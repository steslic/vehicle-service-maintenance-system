import "server-only";
import { ApiError } from "./api-errors";

export type WorkflowActor = Readonly<{ userId: number }>;
type Input = Record<string, unknown>;

function invalid(): never {
  throw new ApiError(400, "INVALID_WORKFLOW_ACTION", "Provide a supported workflow action with valid parameters.");
}
function object(value: unknown): Input {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  return value as Input;
}
function keys(value: Input, allowed: readonly string[]) {
  if (Object.keys(value).some((key) => !allowed.includes(key))) invalid();
}
function id(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > 2147483647) invalid();
  return value;
}
function text(value: unknown, max: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > max) invalid();
  return value;
}
function optionalReason(value: unknown): string | null {
  return value === undefined || value === null ? null : text(value, 500);
}

// Fixed adapters for existing typed public procedures, not a role/transition
// matrix. Browser data can never supply an arbitrary routine or SQL identifier.
const adapters = {
  sp_SetServiceAppointmentStatus: {
    entityType: "ServiceAppointment", result: "AppointmentID", sql: "CALL sp_SetServiceAppointmentStatus(?, ?, ?, ?)",
    arguments: (p: Input, recordId: number, actor: number) => {
      keys(p, ["status", "cancellationReason"]);
      return [recordId, text(p.status, 20), optionalReason(p.cancellationReason), actor];
    },
  },
  sp_SetRepairStatus: {
    entityType: "Repair", result: "RepairID", sql: "CALL sp_SetRepairStatus(?, ?, ?)",
    arguments: (p: Input, recordId: number, actor: number) => {
      keys(p, ["status"]);
      return [recordId, text(p.status, 20), actor];
    },
  },
  sp_CompleteRepair: {
    entityType: "Repair", result: "CompletedRepairID", sql: "CALL sp_CompleteRepair(?, ?, ?, ?)",
    arguments: (p: Input, recordId: number, actor: number) => {
      keys(p, ["technicianId", "parts"]);
      let parts: string | null = null;
      if (p.parts !== undefined && p.parts !== null) {
        if (!Array.isArray(p.parts) || p.parts.length > 100) invalid();
        parts = JSON.stringify(p.parts.map((item: unknown) => {
          const part = object(item);
          keys(part, ["partId", "qty"]);
          return { partId: id(part.partId), qty: id(part.qty) };
        }));
      }
      // technicianId identifies the claimed assignment, not the actor. The
      // database independently verifies assignment and the authenticated person.
      return [recordId, id(p.technicianId), actor, parts];
    },
  },
  sp_OverrideRepairCompletion: {
    entityType: "Repair", result: "RepairID", sql: "CALL sp_OverrideRepairCompletion(?, ?, ?)",
    arguments: (p: Input, recordId: number, actor: number) => {
      keys(p, ["reason"]);
      return [recordId, text(p.reason, 500), actor];
    },
  },
  sp_SubmitRepairEstimate: {
    entityType: "RepairEstimate", result: "EstimateID", sql: "CALL sp_SubmitRepairEstimate(?, ?)",
    arguments: (p: Input, recordId: number, actor: number) => { keys(p, []); return [recordId, actor]; },
  },
  sp_ExpireRepairEstimate: {
    entityType: "RepairEstimate", result: "EstimateID", sql: "CALL sp_ExpireRepairEstimate(?, ?)",
    arguments: (p: Input, recordId: number, actor: number) => { keys(p, []); return [recordId, actor]; },
  },
  sp_DecideRepairEstimate: {
    entityType: "RepairEstimate", result: "EstimateID", sql: "CALL sp_DecideRepairEstimate(?, ?, ?)",
    arguments: (p: Input, recordId: number, actor: number) => {
      keys(p, ["decision"]);
      return [recordId, text(p.decision, 20), actor];
    },
  },
  sp_FinalizeRepairEstimate: {
    entityType: "RepairEstimate", result: "EstimateID", sql: "CALL sp_FinalizeRepairEstimate(?, ?)",
    arguments: (p: Input, recordId: number, actor: number) => { keys(p, []); return [recordId, actor]; },
  },
  sp_FinalizeInvoice: {
    entityType: "Invoice", result: "InvoiceID", sql: "CALL sp_FinalizeInvoice(?, ?)",
    arguments: (p: Input, recordId: number, actor: number) => { keys(p, []); return [recordId, actor]; },
  },
} as const;

export type WorkflowProcedure = keyof typeof adapters;
export function workflowEntity(procedure: WorkflowProcedure) { return adapters[procedure].entityType; }

export type WorkflowCommand = {
  entityType: string; recordId: number | null; procedureName: string;
  sql: string; values: (string | number | null)[]; resultColumn: string; signedResult?: boolean;
};

/** Creation has no caller-selected record ID. The creator is always the verified
 * actor; the procedure returns its newly allocated AppointmentID. */
export function appointmentCreationCommand(parameters: unknown, actor: WorkflowActor): WorkflowCommand {
  const p = object(parameters);
  keys(p, ["customerId", "vehicleId", "technicianId", "appointmentDateTime", "serviceRequestDescription", "estimatedDuration"]);
  const duration = id(p.estimatedDuration);
  if (duration > 1440 || typeof p.appointmentDateTime !== "string" || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(p.appointmentDateTime)) invalid();
  return { entityType: "ServiceAppointment", recordId: null, procedureName: "sp_CreateServiceAppointment",
    sql: "CALL sp_CreateServiceAppointment(?, ?, ?, ?, ?, ?, ?)",
    values: [id(p.customerId), id(p.vehicleId), id(p.technicianId), id(actor.userId), p.appointmentDateTime, text(p.serviceRequestDescription, 500), duration], resultColumn: "AppointmentID" };
}

export function workflowCommand(body: unknown, actor: WorkflowActor): WorkflowCommand {
  const input = object(body);
  keys(input, ["entityType", "recordId", "procedureName", "parameters"]);
  const name = input.procedureName;
  if (typeof name !== "string" || !Object.hasOwn(adapters, name)) invalid();
  const adapter = adapters[name as keyof typeof adapters];
  if (input.entityType !== adapter.entityType) invalid();
  const recordId = id(input.recordId);
  const userId = id(actor.userId);
  return {
    entityType: adapter.entityType, recordId, procedureName: name,
    sql: adapter.sql, values: adapter.arguments(object(input.parameters ?? {}), recordId, userId),
    resultColumn: adapter.result,
  };
}
