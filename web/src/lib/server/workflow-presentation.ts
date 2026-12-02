import "server-only";
import { createHash } from "node:crypto";
import type { InputField, RecordAction } from "../record-contract";
import { workflowEntity, type WorkflowProcedure } from "./workflow-contract";
import type { WorkflowMetadata } from "./metadata";

type Presentation = { label: string; binding: "status" | "none" | "technician"; reasonKey?: string; fields: InputField[] };
// Parameter descriptors for existing typed adapters. They define UI shape,
// never transitions, role permissions, SQL, or new business operations.
const presentations: Partial<Record<WorkflowProcedure, Presentation>> = {
  sp_SetServiceAppointmentStatus: { label: "Change appointment status", binding: "status", reasonKey: "cancellationReason",
    fields: [{ key: "cancellationReason", label: "Reason", kind: "text", required: false, maxLength: 500 }] },
  sp_SetRepairStatus: { label: "Change repair status", binding: "status", fields: [] },
  sp_CompleteRepair: { label: "Complete repair and record parts", binding: "technician",
    fields: [{ key: "parts", label: "Parts used", kind: "parts", required: false, maxItems: 100 }] },
  sp_OverrideRepairCompletion: { label: "Override repair completion", binding: "none", reasonKey: "reason",
    fields: [{ key: "reason", label: "Override reason", kind: "text", required: true, maxLength: 500 }] },
  sp_FinalizeInvoice: { label: "Finalize invoice", binding: "none", fields: [] },
};

export type ResolvedAction = { public: RecordAction; procedure: WorkflowProcedure; binding: Presentation["binding"] };
export function presentActions(entityType: string, status: string, metadata: WorkflowMetadata, executable: ReadonlySet<string>): ResolvedAction[] {
  const source = metadata.states.find(state => state.entityType === entityType && state.status === status);
  if (!source || source.isTerminal) return [];
  return metadata.transitions.flatMap(transition => {
    if (transition.entityType !== entityType || transition.fromStatus !== status || transition.toStatus === status
        || !Object.hasOwn(presentations, transition.procedureName) || !executable.has(transition.procedureName.toLowerCase())) return [];
    const procedure = transition.procedureName as WorkflowProcedure;
    if (workflowEntity(procedure) !== entityType) return [];
    const descriptor = presentations[procedure]!;
    const target = metadata.states.find(state => state.entityType === entityType && state.status === transition.toStatus);
    if (!target || (transition.requiresReason && !descriptor.reasonKey)) return [];
    const fields = descriptor.fields.map(field => ({ ...field,
      required: field.required || (transition.requiresReason && descriptor.reasonKey === field.key) }));
    return [{ procedure, binding: descriptor.binding, public: {
      id: createHash("sha256").update(JSON.stringify([entityType, status, transition.toStatus, procedure])).digest("hex"),
      label: descriptor.label, target: target.status, targetLabel: target.description,
      confirmation: target.isTerminal || target.locksFinancialContent || transition.requiresReason,
      fields,
    } }];
  });
}
