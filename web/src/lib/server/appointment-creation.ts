import "server-only";
import { createHash } from "node:crypto";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import type { AppointmentCreation } from "../appointment-creation";
import { validateActionValues, type InputField, type RecordAction } from "../record-contract";
import { ApiError } from "./api-errors";
import { authorizedReadSnapshot } from "./read-authorization";
import { nativeExecutableProcedures } from "./metadata";
import { appointmentCreationCommand, type WorkflowActor } from "./workflow-contract";
import { executeWorkflowAction } from "./workflow-write";

const procedure = "sp_CreateServiceAppointment";
const fields: InputField[] = [
  { key: "customerId", label: "Customer", kind: "record", reference: "customers", required: true },
  { key: "vehicleId", label: "Vehicle", kind: "record", reference: "vehicles", dependsOn: "customerId", required: true },
  { key: "technicianId", label: "Assigned technician", kind: "record", reference: "technicians", required: true },
  { key: "appointmentDateTime", label: "Appointment date and time (UTC)", kind: "datetime", required: true, future: true },
  { key: "serviceRequestDescription", label: "Service request", kind: "text", required: true, maxLength: 500 },
  { key: "estimatedDuration", label: "Estimated duration (minutes)", kind: "integer", required: true, min: 1, max: 1440 },
];

/** Must run inside the caller's authorized snapshot. Lookup reads and creation
 * discovery share live native EXECUTE, person/role entitlement and delegation. */
export async function appointmentCreationAction(connection: PoolConnection, userId: number): Promise<RecordAction | null> {
  const executable = await nativeExecutableProcedures(connection);
  if (!executable.has(procedure.toLowerCase())) return null;
  const [rows] = await connection.execute<(RowDataPacket & { status: string })[]>({
    sql: `SELECT initial.Status AS status FROM UserAccount u
          JOIN RoleProcedurePermission permission ON permission.RoleType = u.RoleType AND permission.ProcedureName = ?
          JOIN PrincipalDelegation delegation ON delegation.SessionAccount = USER()
            AND delegation.UserID = u.UserID AND delegation.ProcedureName = permission.ProcedureName
          JOIN WorkflowState initial ON initial.EntityType = 'ServiceAppointment' AND initial.IsInitial = 1
          WHERE u.UserID = ?`, timeout: 5000,
  }, [procedure, userId]);
  // The existing procedure creates Scheduled, not a browser-selected state.
  if (rows.length !== 1 || rows[0].status !== "Scheduled") return null;
  return {
    id: createHash("sha256").update(JSON.stringify(["create", procedure, rows[0].status, fields])).digest("hex"),
    label: "Create appointment", target: rows[0].status, targetLabel: rows[0].status,
    confirmation: true, fields: fields.map(field => ({ ...field })),
  };
}

/** Creation has no source-state transition. Its destination is the validated
 * initial state; procedure validation, actor and delegation checks remain native. */
export async function getAppointmentCreation(actor: WorkflowActor): Promise<AppointmentCreation> {
  try {
    return await authorizedReadSnapshot("appointments", { ...actor, resource: "appointments" }, async (connection, scope) => {
      if (scope.scope !== "shop") throw new ApiError(403, "FORBIDDEN", "Access denied.");
      const action = await appointmentCreationAction(connection, scope.userId);
      return { resource: "appointments", title: "New appointment", availability: action ? "ready" : "unavailable", action };
    });
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
    if (["ER_TABLEACCESS_DENIED_ERROR", "ER_COLUMNACCESS_DENIED_ERROR", "ER_PROCACCESS_DENIED_ERROR"].includes(code)) {
      return { resource: "appointments", title: "New appointment", availability: "unavailable", action: null };
    }
    throw error;
  }
}

export async function executeAppointmentCreation(body: Record<string, unknown>, actor: WorkflowActor) {
  if (Object.keys(body).some(key => !["intent", "resource", "actionId", "parameters"].includes(key))
      || body.intent !== "create" || body.resource !== "appointments"
      || typeof body.actionId !== "string" || !/^[a-f0-9]{64}$/.test(body.actionId)) {
    throw new ApiError(400, "INVALID_WORKFLOW_ACTION", "Provide a supported creation action with valid parameters.");
  }
  const metadata = await getAppointmentCreation(actor);
  if (!metadata.action || metadata.availability !== "ready" || metadata.action.id !== body.actionId) throw new ApiError(403, "FORBIDDEN", "Access denied.");
  const { values, errors } = validateActionValues(metadata.action.fields, body.parameters ?? {});
  if (Object.keys(errors).length) throw new ApiError(400, "WORKFLOW_VALIDATION_FAILED", "Check the appointment fields and future UTC time.");
  const result = await executeWorkflowAction(appointmentCreationCommand(values, actor));
  return { status: result.status, entityType: result.entityType, recordId: result.recordId, warnings: result.warnings };
}
