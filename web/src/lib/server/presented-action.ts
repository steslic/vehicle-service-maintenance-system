import "server-only";
import type { RowDataPacket } from "mysql2/promise";
import { validateActionValues } from "../record-contract";
import { ApiError } from "./api-errors";
import { recordLocation } from "./record-schema";
import { resolveRecordDetail } from "./record-detail";
import { authorizedReadSnapshot } from "./read-authorization";
import { workflowCommand, type WorkflowActor } from "./workflow-contract";
import { executeWorkflowAction } from "./workflow-write";

export async function executePresentedAction(body: Record<string, unknown>, actor: WorkflowActor) {
  const invalid = () => new ApiError(400, "INVALID_WORKFLOW_ACTION", "Provide a supported action with valid parameters.");
  if (Object.keys(body).some(key => !["resource", "recordId", "actionId", "parameters", "expectedStatus"].includes(key))
      || typeof body.recordId !== "number" || !Number.isInteger(body.recordId)
      || typeof body.actionId !== "string" || !/^[a-f0-9]{64}$/.test(body.actionId)
      || typeof body.expectedStatus !== "string" || body.expectedStatus.length > 30) throw invalid();
  const { resource, recordId } = recordLocation(body.resource, String(body.recordId));
  const { detail, actions } = await resolveRecordDetail(resource, recordId, { ...actor, resource });
  if (detail.workflow.availability !== "ready") throw new ApiError(403, "FORBIDDEN", "Access denied.");
  if (detail.record.status !== body.expectedStatus) throw new ApiError(409, "WORKFLOW_CONFLICT", "The record changed. Refresh before retrying.");
  const action = actions.find(action => action.public.id === body.actionId);
  if (!action) throw new ApiError(403, "FORBIDDEN", "Access denied.");
  const { values, errors } = validateActionValues(action.public.fields, body.parameters ?? {});
  if (Object.keys(errors).length) throw invalid();
  if (action.binding === "status") values.status = action.public.target;
  if (action.binding === "technician") {
    // Assignment comes from the protected parent read, never a browser actor ID.
    values.technicianId = await authorizedReadSnapshot("appointments", { ...actor, resource: "appointments" }, async (connection, scope) => {
      const assigned = scope.scope === "assigned";
      const [rows] = await connection.execute<RowDataPacket[]>({
        sql: `SELECT TechnicianID AS technicianId FROM ServiceAppointment WHERE AppointmentID = ?${assigned ? " AND TechnicianID = ?" : ""} LIMIT 1`, timeout: 5000,
      }, assigned ? [detail.record.appointmentId, scope.technicianId] : [detail.record.appointmentId]);
      if (!rows.length) throw new ApiError(404, "RECORD_NOT_FOUND", "The record was not found.");
      return rows[0].technicianId;
    });
  }
  return executeWorkflowAction(workflowCommand({ entityType: detail.entityType, recordId, procedureName: action.procedure, parameters: values }, actor));
}
