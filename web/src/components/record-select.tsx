"use client";

import { useState } from "react";
import type { InputField } from "@/lib/record-contract";
import type { RecordOption, RecordOptionPage } from "@/lib/record-options";
import { useProtectedRead } from "./read-state";

/** Metadata-selected, paginated record lookup. Parent changes remount this
 * control, discard old results and clear dependent choices in MetadataForm. */
export function RecordSelect({ field, value, parentValue, parentLabel, error, onChange, onExpire, idPrefix = "workflow" }: {
  idPrefix?: string; field: InputField; value: unknown; parentValue?: unknown; parentLabel?: string; error?: string;
  onChange: (value: string) => void; onExpire: () => void;
}) {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [revision, refresh] = useState(0);
  const [selected, setSelected] = useState<RecordOption>();
  const id = `${idPrefix}-${field.key}`;
  const enabled = Boolean(field.reference && (!field.dependsOn || parentValue));
  const params = new URLSearchParams({ resource: field.reference ?? "", page: String(page), pageSize: "25" });
  if (field.dependsOn && parentValue) params.set("parentId", String(parentValue));
  if (query.trim()) params.set("q", query.trim());
  const result = useProtectedRead<RecordOptionPage>(`${field.optionsPath ?? "/api/appointments/options"}?${params}`, enabled, 0, revision, onExpire);
  const data = result?.data;
  const chosen = String(value ?? "");
  const preserved = data && selected && String(selected.value) === chosen && !data.records.some(option => option.value === selected.value) ? selected : undefined;
  const statusId = `${id}-status`;
  return <div className="space-y-2">
    <label htmlFor={id} className="block text-sm font-semibold">{field.label}{field.required ? " (required)" : " (optional)"}</label>
    {enabled && <label className="block text-sm text-slate-600" htmlFor={`${id}-search`}>Search {field.label.toLowerCase()}
      <input id={`${id}-search`} type="search" className="field mt-1 block w-full" value={query} maxLength={100}
        placeholder="Search by name or record ID" onChange={event => { setQuery(event.target.value); setPage(1); }} />
    </label>}
    <select id={id} name={field.key} className="field block w-full" required={field.required} disabled={!enabled || !data || Boolean(result?.error)}
      value={chosen} aria-invalid={Boolean(error)} aria-describedby={`${statusId}${error ? ` ${id}-error` : ""}`}
      onChange={event => {
        const next = event.target.value;
        setSelected(data?.records.find(option => String(option.value) === next) ?? (next === String(selected?.value) ? selected : undefined));
        onChange(next);
      }}>
      <option value="">Select {field.label.toLowerCase()}</option>
      {chosen && !data?.records.some(option => String(option.value) === chosen) && !preserved && <option value={chosen}>Selected record #{chosen}</option>}
      {preserved && <option value={preserved.value}>{preserved.label}</option>}
      {data?.records.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>
    <p id={statusId} role={result?.error ? "alert" : "status"} className={`text-sm ${result?.error ? "text-red-800" : "text-slate-600"}`}>
      {!enabled ? `Select ${parentLabel?.toLowerCase() ?? "the parent record"} first.`
        : result?.error ? "Options are unavailable. Ask an administrator to review access, then try again."
        : !data ? "Loading records…" : data.total === 0 ? "No matching records." : `${data.total} matching records. Page ${data.page} of ${Math.ceil(data.total / data.pageSize)}.`}
    </p>
    {result?.error && <button type="button" className="button-secondary" onClick={() => refresh(value => value + 1)}>Retry {field.label.toLowerCase()} options</button>}
    {data && data.total > data.pageSize && <div className="flex flex-wrap gap-2">
      <button type="button" className="button-secondary" disabled={page <= 1} onClick={() => setPage(previous => previous - 1)}>Previous {field.label.toLowerCase()} page</button>
      <button type="button" className="button-secondary" disabled={page * data.pageSize >= data.total} onClick={() => setPage(previous => previous + 1)}>Next {field.label.toLowerCase()} page</button>
    </div>}
    {error && <p id={`${id}-error`} role="alert" className="text-sm text-red-800">{error}</p>}
  </div>;
}
