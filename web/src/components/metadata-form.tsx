"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { ActionError } from "@/lib/client-api";
import { validateActionValues, type FormValues, type RecordAction } from "@/lib/record-contract";
import { RecordSelect } from "./record-select";

/** Shared field rendering, confirmation, validation and uncertain-outcome handling. */
export function MetadataForm<Result extends { warnings: boolean }>({ action, onExecute, onSuccess, onExpire, onRefresh, onActivity,
  initialValues = {}, confirmationText, targetCaption = "Target status", refreshLabel = "Refresh record", unconfirmedMessage,
  pendingText = "Applying the action. Keep this page open; do not submit it again.",
}: {
  initialValues?: FormValues; action: RecordAction; onExecute: (values: FormValues, signal: AbortSignal) => Promise<Result>;
  onSuccess: (result: Result) => void; onExpire: () => void; onRefresh: () => void;
  onActivity?: (state: "idle" | "pending" | "blocked") => void;
  confirmationText: string; targetCaption?: string; refreshLabel?: string; pendingText?: string; unconfirmedMessage?: string;
}) {
  const [values, setValues] = useState<FormValues>(initialValues);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, setPending] = useState(false);
  const [completed, setCompleted] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [failure, setFailure] = useState<ActionError>();
  const sending = useRef(false);
  const controller = useRef<AbortController | undefined>(undefined);
  const active = useRef(true);
  const confirmButton = useRef<HTMLButtonElement>(null);
  useEffect(() => { active.current = true; return () => { active.current = false; controller.current?.abort(); }; }, []);
  useEffect(() => { if (confirming) confirmButton.current?.focus(); }, [confirming]);
  const blocked = pending || completed || Boolean(failure && failure.status !== 400);
  function change(key: string, value: unknown) {
    setValues(previous => {
      const next = { ...previous, [key]: value };
      const changed = new Set([key]);
      // Clear descendants synchronously, before fetching options for a new parent.
      for (let pass = 0; pass < action.fields.length; pass++) for (const field of action.fields) {
        if (field.dependsOn && changed.has(field.dependsOn)) { next[field.key] = ""; changed.add(field.key); }
      }
      return next;
    });
    setConfirming(false);
  }
  async function execute() {
    if (sending.current || blocked) return;
    const validated = validateActionValues(action.fields, values);
    setErrors(validated.errors);
    if (Object.keys(validated.errors).length) { setConfirming(false); return; }
    sending.current = true; setPending(true); setFailure(undefined); onActivity?.("pending");
    const request = new AbortController(); controller.current = request;
    try {
      const result = await onExecute(validated.values, request.signal);
      if (active.current) { setCompleted(true); onActivity?.("idle"); onSuccess(result); }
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
    <p className="text-sm text-slate-600">{targetCaption}: <strong>{action.targetLabel}</strong></p>
    {errors.form && <p role="alert" className="text-red-800">{errors.form}</p>}
    <fieldset disabled={blocked || confirming} className="space-y-5">
      {action.fields.map(field => {
        const id = `workflow-${field.key}`;
        if (field.kind === "record") return <RecordSelect key={`${field.key}:${field.dependsOn ? String(values[field.dependsOn] ?? "") : ""}`}
          field={field} value={values[field.key]} parentValue={field.dependsOn ? values[field.dependsOn] : undefined}
          parentLabel={action.fields.find(parent => parent.key === field.dependsOn)?.label}
          error={errors[field.key]} onChange={value => change(field.key, value)} onExpire={onExpire} />;
        if (field.kind === "choice") return <div key={field.key}>
          <label htmlFor={id} className="block text-sm font-semibold">{field.label}{field.required ? " (required)" : " (optional)"}</label>
          <select id={id} name={field.key} className="field mt-2 block w-full" value={String(values[field.key] ?? "")} required={field.required}
            aria-invalid={Boolean(errors[field.key])} onChange={event => change(field.key, event.target.value)}>
            <option value="">Select {field.label.toLowerCase()}</option>{field.options?.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>{errors[field.key] && <p role="alert" className="mt-1 text-sm text-red-800">{errors[field.key]}</p>}
        </div>;
        if (field.kind === "text") return <div key={field.key}>
          <label htmlFor={id} className="block text-sm font-semibold">{field.label}{field.required ? " (required)" : " (optional)"}</label>
          <textarea id={id} name={field.key} className="field mt-2 block w-full" rows={3} maxLength={field.maxLength} required={field.required}
            aria-invalid={Boolean(errors[field.key])} aria-describedby={errors[field.key] ? `${id}-error` : undefined}
            value={String(values[field.key] ?? "")} onChange={event => change(field.key, event.target.value)} />
          {errors[field.key] && <p id={`${id}-error`} role="alert" className="mt-1 text-sm text-red-800">{errors[field.key]}</p>}
        </div>;
        if (["integer", "datetime", "decimal", "date"].includes(field.kind)) return <div key={field.key}>
          <label htmlFor={id} className="block text-sm font-semibold">{field.label}{field.required ? " (required)" : " (optional)"}</label>
          <input id={id} name={field.key} className="field mt-2 block w-full" required={field.required}
            {...(field.kind === "integer" ? { type: "number", inputMode: "numeric" as const, step: 1, min: field.min, max: field.max }
              : field.kind === "decimal" ? { type: "text", inputMode: "decimal" as const }
              : field.kind === "date" ? { type: "date" } : { type: "datetime-local", step: 60 })}
            aria-invalid={Boolean(errors[field.key])} aria-describedby={errors[field.key] ? `${id}-error` : undefined}
            value={String(values[field.key] ?? "")} onChange={event => change(field.key, event.target.value)} />
          {errors[field.key] && <p id={`${id}-error`} role="alert" className="mt-1 text-sm text-red-800">{errors[field.key]}</p>}
        </div>;
        const parts = (values[field.key] ?? []) as Record<string, string | number>[];
        const update = (index: number, key: string, value: string) => change(field.key, parts.map((part, row) => row === index ? { ...part, [key]: value } : part));
        return <fieldset key={field.key} className="rounded-lg border border-slate-200 p-4"><legend className="px-1 text-sm font-semibold">{field.label}</legend>
          <p className="mb-3 text-sm text-slate-600">Add the records required by this action. Availability is checked when the action runs.</p>
          {parts.map((part, index) => <div key={index} className="mb-3 flex flex-wrap items-end gap-3">
            {field.items?.map(item => item.kind === "record" ? <RecordSelect key={item.key} idPrefix={`workflow-${field.key}-${index}`} field={item} value={part[item.key]} error={errors[`${field.key}.${index}.${item.key}`]} onChange={value => update(index, item.key, value)} onExpire={onExpire} /> : <label key={item.key} className="text-sm">{item.label} (row {index + 1})
              <input className="field mt-1 block w-36" type="number" inputMode="numeric" min={item.min} max={item.max} step={1} value={part[item.key]}
                aria-invalid={Boolean(errors[`${field.key}.${index}.${item.key}`])} onChange={event => update(index, item.key, event.target.value)} />
              {errors[`${field.key}.${index}.${item.key}`] && <span role="alert" className="block max-w-48 text-red-800">{errors[`${field.key}.${index}.${item.key}`]}</span>}
            </label>)}
            <button className="button-secondary" type="button" onClick={() => change(field.key, parts.filter((_, row) => row !== index))}>Remove row {index + 1}</button>
          </div>)}
          {errors[field.key] && <p role="alert" className="mb-2 text-red-800">{errors[field.key]}</p>}
          <button type="button" className="button-secondary" disabled={!field.items || parts.length >= (field.maxItems ?? 0)} onClick={() => change(field.key, [...parts, Object.fromEntries(field.items!.map(item => [item.key, ""]))])}>Add row</button>
        </fieldset>;
      })}
    </fieldset>
    {failure && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-4 text-red-900"><p>{unconfirmedMessage && (failure.status === 0 || failure.status >= 500) ? unconfirmedMessage : failure.message}</p>
      {failure.status !== 400 && <button type="button" className="button-secondary mt-3" onClick={onRefresh}>{refreshLabel}</button>}</div>}
    {confirming ? <section role="region" aria-labelledby="confirm-action-title" className="rounded-lg border border-amber-300 bg-amber-50 p-5" onKeyDown={event => { if (event.key === "Escape" && !pending) setConfirming(false); }}>
      <h3 id="confirm-action-title" className="font-semibold">Confirm {action.label.toLowerCase()}</h3>
      <p className="mt-2">{confirmationText}</p>
      <div className="mt-4 flex flex-wrap gap-3"><button ref={confirmButton} className="button-primary" type="button" disabled={pending || completed} onClick={() => { void execute(); }}>{pending ? "Applying…" : "Confirm action"}</button>
        <button className="button-secondary" type="button" disabled={pending || completed} onClick={() => setConfirming(false)}>Go back</button></div>
    </section> : <button className="button-primary" type="submit" disabled={blocked}>{pending ? "Applying…" : action.confirmation ? "Review action" : "Apply action"}</button>}
    {pending && <p role="status" className="text-sm text-slate-600">{pendingText}</p>}
  </form>;
}
