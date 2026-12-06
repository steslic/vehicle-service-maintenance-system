import "server-only";
import type { GuiCatalog } from "./gui-metadata";
import { createHash } from "node:crypto";
import type { RecordAction } from "../record-contract";
import { workflowEntity, type WorkflowProcedure } from "./workflow-contract";
import type { WorkflowMetadata } from "./metadata";

// Typed procedure parameter bindings are a security boundary, not UI definitions.
// Metadata supplies labels, field types/order and validation; it cannot add SQL
// adapters, actor fields, target states or assignment parameters.
type ActionBinding = { binding: "status" | "none" | "technician" | "decision"; reasonKey?: string; parameters: readonly string[] };
const bindings: Partial<Record<WorkflowProcedure, ActionBinding>> = {
  sp_SetServiceAppointmentStatus: { binding: "status", reasonKey: "cancellationReason", parameters: ["cancellationReason"] },
  sp_SetRepairStatus: { binding: "status", parameters: [] },
  sp_CompleteRepair: { binding: "technician", parameters: ["parts"] },
  sp_OverrideRepairCompletion: { binding: "none", reasonKey: "reason", parameters: ["reason"] },
  sp_SubmitRepairEstimate: { binding: "none", parameters: [] },
  sp_ExpireRepairEstimate: { binding: "none", parameters: [] },
  sp_DecideRepairEstimate: { binding: "decision", parameters: [] },
  sp_FinalizeRepairEstimate: { binding: "none", parameters: [] },
  sp_FinalizeInvoice: { binding: "none", parameters: [] },
};

export type ResolvedAction = { public: RecordAction; procedure: WorkflowProcedure; binding: ActionBinding["binding"] };
export function presentActions(entityType: string, status: string, metadata: WorkflowMetadata, executable: ReadonlySet<string>, catalog: GuiCatalog): ResolvedAction[] {
  const source = metadata.states.find(state => state.entityType === entityType && state.status === status);
  if (!source || source.isTerminal) return [];
  return metadata.transitions.flatMap(transition => {
    if (transition.entityType !== entityType || transition.fromStatus !== status || transition.toStatus === status
        || !Object.hasOwn(bindings, transition.procedureName) || !executable.has(transition.procedureName.toLowerCase())) return [];
    const procedure = transition.procedureName as WorkflowProcedure;
    if (workflowEntity(procedure) !== entityType) return [];
    const descriptor = bindings[procedure]!;
    const target = metadata.states.find(state => state.entityType === entityType && state.status === transition.toStatus);
    if (!target || (transition.requiresReason && !descriptor.reasonKey)) return [];
    const presentation = catalog.action(procedure, descriptor.parameters);
    const fields = presentation.fields.map(field => ({ ...field,
      required: field.required || (transition.requiresReason && descriptor.reasonKey === field.key) }));
    return [{ procedure, binding: descriptor.binding, public: {
      id: createHash("sha256").update(JSON.stringify([entityType, status, transition.toStatus, procedure, fields, target.isTerminal, target.locksFinancialContent])).digest("hex"),
      label: presentation.label, target: target.status, targetLabel: target.description,
      confirmation: target.isTerminal || target.locksFinancialContent || transition.requiresReason,
      fields,
    } }];
  });
}
