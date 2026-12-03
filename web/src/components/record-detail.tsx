"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ActionError, formatAmount, submitRecordAction } from "@/lib/client-api";
import { validateActionValues, type DetailField, type FormValues, type RecordAction, type RecordDetail, type RecordResource } from "@/lib/record-contract";
import { useAccessSession } from "./access-provider";
import { OperationsNav } from "./operations-nav";
import { ReadState, useProtectedRead } from "./read-state";
import { historyHref } from "@/lib/audit-contract";

function display(field: DetailField, value: string | number | null | undefined) {
  if (value === null || value === undefined) return "Not recorded";
  if (field.kind === "money") return formatAmount(String(value));
  if (field.kind === "boolean") return value === 1 ? "Yes" : "No";
  if (field.kind === "status") return field.options?.find(option => option.value === value)?.label ?? String(value);
  return String(value);
}
export function RecordFields({ detail }: { detail: RecordDetail }) {
  return <section className="panel" aria-label="Record details"><dl className="grid gap-x-8 gap-y-6 sm:grid-cols-2 lg:grid-cols-3">
    {detail.fields.map(field => <div key={field.key}><dt className="text-sm font-semibold text-slate-500">{field.label}</dt>
      <dd className="mt-1 break-words font-medium text-slate-900">{display(field, detail.record[field.key])}</dd></div>)}
  </dl></section>;
}

export function MetadataActionForm({ detail, action, onSuccess, onExpire, onRefresh, onActivity }: {
  detail: RecordDetail; action: RecordAction; onSuccess: (warnings: boolean) => void; onExpire: () => void; onRefresh: () => void;
  onActivity?: (state: "idle" | "pending" | "blocked") => void;
}) {
  const [values, setValues] = useState<FormValues>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, setPending] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [failure, setFailure] = useState<ActionError>();
  const sending = useRef(false);
  const controller = useRef<AbortController | undefined>(undefined);
  const active = useRef(true);
  const confirmButton = useRef<HTMLButtonElement>(null);
  useEffect(() => { active.current = true; return () => { active.current = false; controller.current?.abort(); }; }, []);
  useEffect(() => { if (confirming) confirmButton.current?.focus(); }, [confirming]);
  const blocked = pending || Boolean(failure && failure.status !== 400);
  function change(key: string, value: unknown) { setValues(previous => ({ ...previous, [key]: value })); setConfirming(false); }
  async function execute() {
    if (sending.current || blocked) return;
    const validated = validateActionValues(action.fields, values);
    setErrors(validated.errors);
    if (Object.keys(validated.errors).length) { setConfirming(false); return; }
    sending.current = true; setPending(true); setFailure(undefined); onActivity?.("pending");
    const request = new AbortController(); controller.current = request;
    try {
      const result = await submitRecordAction({ resource: detail.resource, recordId: detail.recordId, actionId: action.id,
        expectedStatus: String(detail.record.status), parameters: validated.values }, request.signal);
      if (active.current) { onActivity?.("idle"); onSuccess(result.warnings); }
    } catch (error) {
      if (!active.current) return;
      const failure = error instanceof ActionError ? error : new ActionError(0, "WORKFLOW_OUTCOME_UNCONFIRMED");
      setFailure(failure); setConfirming(false);
      onActivity?.(failure.status === 400 ? "idle" : "blocked");
      if (failure.status === 401) onExpire();
    } finally { sending.current = false; if (active.current) setPending(false); }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (blocked) return;
    const validated = validateActionValues(action.fields, values); setErrors(validated.errors);
    if (Object.keys(validated.errors).length) return;
    if (action.confirmation) setConfirming(true); else void execute();
  }
  return <form className="mt-5 space-y-5" onSubmit={submit} noValidate aria-label={action.label}>
    <p className="text-sm text-slate-600">Target status: <strong>{action.targetLabel}</strong></p>
    {errors.form && <p role="alert" className="text-red-800">{errors.form}</p>}
    <fieldset disabled={blocked || confirming} className="space-y-5">
      {action.fields.map(field => {
        const id = `workflow-${field.key}`;
        if (field.kind === "text") return <div key={field.key}>
          <label htmlFor={id} className="block text-sm font-semibold">{field.label}{field.required ? " (required)" : " (optional)"}</label>
          <textarea id={id} name={field.key} className="field mt-2 block w-full" rows={3} maxLength={field.maxLength} required={field.required}
            aria-invalid={Boolean(errors[field.key])} aria-describedby={errors[field.key] ? `${id}-error` : undefined}
            value={String(values[field.key] ?? "")} onChange={event => change(field.key, event.target.value)} />
          {errors[field.key] && <p id={`${id}-error`} role="alert" className="mt-1 text-sm text-red-800">{errors[field.key]}</p>}
        </div>;
        const parts = (values[field.key] ?? []) as { partId: string | number; qty: string | number }[];
        const update = (index: number, key: string, value: string) => change(field.key, parts.map((part, row) => row === index ? { ...part, [key]: value } : part));
        return <fieldset key={field.key} className="rounded-lg border border-slate-200 p-4"><legend className="px-1 text-sm font-semibold">{field.label}</legend>
          <p className="mb-3 text-sm text-slate-600">Enter existing part IDs and quantities. Stock is checked when the repair is completed.</p>
          {parts.map((part, index) => <div key={index} className="mb-3 flex flex-wrap items-end gap-3">
            {(["partId", "qty"] as const).map(key => <label key={key} className="text-sm">{key === "partId" ? "Part ID" : "Quantity"} (row {index + 1})
              <input className="field mt-1 block w-36" type="number" inputMode="numeric" min={1} max={2147483647} step={1} value={part[key]}
                aria-invalid={Boolean(errors[`${field.key}.${index}.${key}`])} onChange={event => update(index, key, event.target.value)} />
              {errors[`${field.key}.${index}.${key}`] && <span role="alert" className="block max-w-48 text-red-800">{errors[`${field.key}.${index}.${key}`]}</span>}
            </label>)}
            <button className="button-secondary" type="button" onClick={() => change(field.key, parts.filter((_, row) => row !== index))}>Remove row {index + 1}</button>
          </div>)}
          {errors[field.key] && <p role="alert" className="mb-2 text-red-800">{errors[field.key]}</p>}
          <button type="button" className="button-secondary" disabled={parts.length >= (field.maxItems ?? 100)} onClick={() => change(field.key, [...parts, { partId: "", qty: "" }])}>Add part</button>
        </fieldset>;
      })}
    </fieldset>
    {failure && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-4 text-red-900"><p>{failure.message}</p>
      {failure.status !== 400 && <button type="button" className="button-secondary mt-3" onClick={onRefresh}>Refresh record</button>}</div>}
    {confirming ? <section role="region" aria-labelledby="confirm-action-title" className="rounded-lg border border-amber-300 bg-amber-50 p-5" onKeyDown={event => { if (event.key === "Escape" && !pending) setConfirming(false); }}>
      <h3 id="confirm-action-title" className="font-semibold">Confirm {action.label.toLowerCase()}</h3>
      <p className="mt-2">Apply {action.targetLabel} to {detail.title.toLowerCase()} #{detail.recordId}? Review your inputs before continuing. Finalized records and completed repairs may not be editable afterward.</p>
      <div className="mt-4 flex flex-wrap gap-3"><button ref={confirmButton} className="button-primary" type="button" disabled={pending} onClick={() => { void execute(); }}>{pending ? "Applying…" : "Confirm action"}</button>
        <button className="button-secondary" type="button" disabled={pending} onClick={() => setConfirming(false)}>Go back</button></div>
    </section> : <button className="button-primary" type="submit" disabled={blocked}>{pending ? "Applying…" : action.confirmation ? "Review action" : "Apply action"}</button>}
    {pending && <p role="status" className="text-sm text-slate-600">Applying the action. Keep this page open; do not submit it again.</p>}
  </form>;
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
  return <><OperationsNav view={resource} /><main className="mx-auto max-w-7xl px-5 py-8 sm:px-8 sm:py-10">
    <Link href={`/${resource}`} className="text-sm font-semibold text-teal-800 hover:underline">← Back to {resource}</Link>
    <div className="my-6 flex flex-wrap items-center justify-between gap-4"><h1 className="text-3xl font-bold">{result?.data?.title ?? "Record"} #{recordId}</h1>
      {session.authenticated && <button className="button-secondary" disabled={pendingAction} onClick={reload}>Refresh record</button>}</div>
    {session.authenticated && feedback?.generation === session.generation && <p className="mb-5 rounded-lg bg-teal-50 p-4 text-teal-900" role="status">{feedback.message}</p>}
    {!session.authenticated || !result || result.error ? <ReadState connected={session.authenticated} error={result?.error} retry={reload} />
      : <><RecordFields detail={result.data!} /><nav aria-label="Record audit navigation" className="mt-4 flex flex-wrap gap-4 text-sm font-semibold text-teal-800">
        <Link className="underline" href={`/audit-trail?${new URLSearchParams({ entityType: result.data!.entityType, recordId: String(recordId) })}`}>Temporal events for this record</Link>
        <Link className="underline" href={`/audit?${new URLSearchParams({ entityType: result.data!.entityType, entityId: String(recordId) })}`}>Operational log for this record</Link>
        <Link className="underline" href={historyHref(result.data!.entityType, recordId)!}>Version history for this record</Link>
      </nav><WorkflowActions key={`${session.generation}:${revision}`} detail={result.data!} onExpire={session.expire} onRefresh={reload} onPending={setPendingAction}
        onSuccess={warnings => { setFeedback({ generation: session.generation, message: warnings ? "Action completed with a notice. Review the refreshed record before continuing." : "Action completed. Review the latest record and available actions below." }); reload(); }} /></>}
  </main></>;
}
