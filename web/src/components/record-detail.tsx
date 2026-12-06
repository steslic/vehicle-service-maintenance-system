"use client";

import Link from "next/link";
import { recordFieldsHref } from "@/lib/resource-navigation";
import { displayRecordField } from "@/lib/display-field";
import { useEffect, useState } from "react";
import { submitRecordAction } from "@/lib/client-api";
import { type DetailField, type RecordAction, type RecordDetail, type RecordResource } from "@/lib/record-contract";
import { useAccessSession } from "./access-provider";
import { OperationsWorkspace } from "./operations-nav";
import { ReadState, useProtectedRead } from "./read-state";
import { MetadataForm } from "./metadata-form";
import { historyHref } from "@/lib/audit-contract";

export function RecordFields({ detail }: { detail: RecordDetail }) {
  return <><section className="panel" aria-label="Record details"><dl className="grid gap-x-8 gap-y-6 sm:grid-cols-2 lg:grid-cols-3">
    {detail.fields.map(field => <div key={field.key}><dt className="text-sm font-semibold text-slate-500">{field.label}</dt>
      <dd className="mt-1 break-words font-medium text-slate-900">{displayRecordField(field, detail.record[field.key])}</dd></div>)}
  </dl></section>{detail.collections?.map(collection=><section key={collection.title} className="panel mt-6" aria-label={collection.title}>
    <h2 className="text-xl font-semibold">{collection.title}</h2>
    {!collection.records.length ? <p className="mt-3 text-slate-600">{collection.emptyLabel}</p> : <div className="mt-4 overflow-x-auto"><table className="w-full text-left text-sm">
      <thead><tr>{collection.fields.map(field=><th key={field.key} scope="col" className="px-3 py-2 font-semibold">{field.label}</th>)}</tr></thead>
      <tbody>{collection.records.map((record,index)=><tr key={index} className="border-t border-slate-100">{collection.fields.map(field=><td key={field.key} className="px-3 py-2">{displayRecordField(field,record[field.key])}</td>)}</tr>)}</tbody>
    </table></div>}
    {collection.truncated && <p className="mt-3 text-slate-600">Showing the first 100 recorded parts entries.</p>}
  </section>)}</>;
}

export function MetadataActionForm({ detail, action, onSuccess, onExpire, onRefresh, onActivity }: {
  detail: RecordDetail; action: RecordAction; onSuccess: (warnings: boolean) => void; onExpire: () => void; onRefresh: () => void;
  onActivity?: (state: "idle" | "pending" | "blocked") => void;
}) {
  return <MetadataForm action={action} onExpire={onExpire} onRefresh={onRefresh} onActivity={onActivity}
    onExecute={(values, signal) => submitRecordAction({ resource: detail.resource, recordId: detail.recordId, actionId: action.id,
      expectedStatus: String(detail.record.status), parameters: values }, signal)} onSuccess={result => onSuccess(result.warnings)}
    confirmationText={`Apply ${action.targetLabel} to ${detail.title.toLowerCase()} #${detail.recordId}? Review your inputs before continuing. Finalized records and completed repairs may not be editable afterward.`} />;
}

export function WorkflowActions({ detail, onSuccess, onExpire, onRefresh, onPending }: {
  detail: RecordDetail; onSuccess: (warnings: boolean) => void; onExpire: () => void; onRefresh: () => void;
  onPending?: (pending: boolean) => void;
}) {
  const [selected, select] = useState("");
  const [activity, setActivity] = useState<"idle" | "pending" | "blocked">("idle");
  const action = detail.workflow.actions.find(action => action.id === selected);
  return <section className="panel mt-6" aria-label="Workflow actions"><h2 className="text-xl font-semibold">Available actions</h2>
    {detail.workflow.availability === "unavailable" ? <p role="status" className="mt-3 text-slate-600">Workflow actions are unavailable. Ask the administrator to review workflow metadata access, procedure permissions, and delegation setup.</p>
      : detail.workflow.availability === "read-only" ? <p className="mt-3 text-slate-600">This resource has no supported workflow actions. Its fields are read-only.</p>
      : !detail.workflow.actions.length ? <p className="mt-3 text-slate-600">No configured actions are available for this record and your current permissions.</p>
      : <><label className="mt-4 block text-sm font-semibold" htmlFor="record-action">Action</label>
        <select id="record-action" className="field mt-2 w-full sm:max-w-lg" value={selected} disabled={activity !== "idle"} onChange={event => select(event.target.value)}>
          <option value="">Select an available action</option>{detail.workflow.actions.map(action => <option value={action.id} key={action.id}>{action.label} → {action.targetLabel}</option>)}
        </select>
        {action && <MetadataActionForm key={action.id} detail={detail} action={action} onSuccess={onSuccess} onExpire={onExpire} onRefresh={onRefresh}
          onActivity={state => { setActivity(state); onPending?.(state === "pending"); }} />}
      </>}
  </section>;
}

export function RecordDetailApp({ resource, recordId }: { resource: RecordResource; recordId: number }) {
  const session = useAccessSession();
  const [revision, refresh] = useState(0);
  const [pendingAction, setPendingAction] = useState(false);
  useEffect(() => { setPendingAction(false); }, [session.generation, revision]);
  const [feedback, setFeedback] = useState<{ generation: number; message: string }>();
  const result = useProtectedRead<RecordDetail>(`/api/records/${resource}/${recordId}`, session.authenticated, session.generation, revision, session.expire);
  const reload = () => refresh(value => value + 1);
  return <OperationsWorkspace view={resource}><main className="mx-auto max-w-7xl px-5 py-8 sm:px-8 sm:py-10">
    <Link href={`/${resource}`} className="text-sm font-semibold text-teal-800 hover:underline">← Back to {resource}</Link>
    <div className="my-6 flex flex-wrap items-center justify-between gap-4"><h1 className="text-3xl font-bold">{result?.data?.title ?? "Record"} #{recordId}</h1>
      {session.authenticated && <button className="button-secondary" disabled={pendingAction} onClick={reload}>Refresh record</button>}</div>
    {session.authenticated && feedback?.generation === session.generation && <p className="mb-5 rounded-lg bg-teal-50 p-4 text-teal-900" role="status">{feedback.message}</p>}
    {!session.authenticated || !result || result.error ? <ReadState connected={session.authenticated} error={result?.error} retry={reload} />
      : <><RecordFields detail={result.data!} />{result.data!.canEdit && <Link className="button-secondary mt-4" href={recordFieldsHref(resource,String(recordId))}>Edit record</Link>}<nav aria-label="Record audit navigation" className="mt-4 flex flex-wrap gap-4 text-sm font-semibold text-teal-800">
        {session.permissions?.resources?.includes("audit-trail") && <Link className="underline" href={`/audit-trail?${new URLSearchParams({ entityType: result.data!.entityType, recordId: String(recordId) })}`}>Temporal events for this record</Link>}
        {session.permissions?.resources?.includes("audit") && <Link className="underline" href={`/audit?${new URLSearchParams({ entityType: result.data!.entityType, entityId: String(recordId) })}`}>Operational log for this record</Link>}
        {session.permissions?.resources?.includes("history") && <Link className="underline" href={historyHref(result.data!.entityType, recordId)!}>Version history for this record</Link>}
      </nav><WorkflowActions key={`${session.generation}:${revision}`} detail={result.data!} onExpire={session.expire} onRefresh={reload} onPending={setPendingAction}
        onSuccess={warnings => { setFeedback({ generation: session.generation, message: warnings ? "Action completed with a notice. Review the refreshed record before continuing." : "Action completed. Review the latest record and available actions below." }); reload(); }} /></>}
  </main></OperationsWorkspace>;
}
