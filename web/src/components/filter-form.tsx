"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { filterDestination, filterRecordKeys, initialFilterValues, recordInputKey, type FilterMetadata, type FilterView } from "@/lib/filter-contract";
import { useAccessSession } from "./access-provider";
import { useProtectedRead } from "./read-state";

/** One renderer for server-described search controls. Categories never fall back
 * to hardcoded demonstration options or unrestricted free-text entry. */
export function FilterForm({ metadata, params, path = `/${metadata.view}`, pagination = true }: {
  metadata: FilterMetadata; params: URLSearchParams; path?: string; pagination?: boolean;
}) {
  const router = useRouter(); const [initial] = useState(() => initialFilterValues(metadata, params));
  const [values, setValues] = useState(initial.values); const [error, setError] = useState<string>();
  const [recordError, setRecordError] = useState(initial.error);
  const [actorModes, setActorModes] = useState<Record<string, string>>(() => Object.fromEntries(metadata.fields.filter(field => field.kind === "actor").map(field => [field.key, initial.values[field.key] === "unknown" ? "unknown" : initial.values[field.key] ? "id" : "any"])));
  function change(key: string, value: string) {
    const editsRecord = metadata.fields.some(field => field.kind === "record" && (field.entityField === key || key.startsWith(`${field.key}:`)));
    setError(undefined); if (editsRecord) setRecordError(undefined);
    setValues(previous => {
      const next = { ...previous, [key]: value };
      for (const field of metadata.fields) if (field.kind === "record" && field.entityField === key) {
        for (const name of Object.keys(next)) if (name.startsWith(`${field.key}:`)) delete next[name];
      }
      return next;
    });
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      if (recordError) return;
      for (const field of metadata.fields) if (field.kind === "actor" && actorModes[field.key] === "id" && !values[field.key]) throw new Error("Enter a user ID, or choose All users.");
      router.push(filterDestination(metadata, params, values, { path, pagination }));
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Check your filters."); }
  }
  return <form onSubmit={submit} aria-label={`${path.slice(1)} filters`} className="mb-6 flex flex-wrap items-end gap-4 rounded-xl border border-slate-200 bg-white p-5">
    {metadata.fields.map(field => {
      const value = values[field.key] ?? "";
      if (field.kind === "choice") {
        const known = value === "" && field.emptyLabel !== undefined || field.options.some(option => option.value === value);
        return <label className="text-sm font-semibold" key={field.key}>{field.label}<select className="field mt-1 block" name={field.key} value={value} disabled={!!field.dependsOn && !values[field.dependsOn]} required={field.emptyLabel === undefined && !field.dependsOn} onChange={event => change(field.key, event.target.value)}>
          {field.emptyLabel !== undefined && <option value="">{field.emptyLabel}</option>}
          {!known && <option value={value} disabled>Unavailable selection — choose a category</option>}
          {field.options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select></label>;
      }
      if (field.kind === "record") {
        const keys = filterRecordKeys(field, values[field.entityField]);
        const any = keys.some(key => !!values[recordInputKey(field.key, key.key)]);
        return <fieldset className="flex flex-wrap gap-3" key={field.key}><legend className="mb-1 text-sm font-semibold">{field.label}</legend>
          {!keys.length ? <input className="field w-44" type="number" aria-label={field.label} disabled placeholder="Choose an entity first" /> : keys.map(key => {
            const name = recordInputKey(field.key, key.key);
            return <label className="text-sm" key={name}>{keys.length === 1 ? field.label : key.label}<input className="field mt-1 block w-44" type="number" name={name} inputMode={key.min < 0 ? undefined : "numeric"} min={key.min} max={key.max} step={1} required={any} value={values[name] ?? ""} onChange={event => change(name, event.target.value)} /></label>;
          })}
        </fieldset>;
      }
      if (field.kind === "actor") return <div className="flex flex-wrap items-end gap-3" key={field.key}>
        <label className="text-sm font-semibold">{field.label}<select className="field mt-1 block" name={`${field.key}:mode`} value={actorModes[field.key]} onChange={event => {
          const mode = event.target.value; setActorModes(previous => ({ ...previous, [field.key]: mode })); change(field.key, mode === "unknown" ? "unknown" : "");
        }}><option value="any">All users</option><option value="id">Specific user ID</option>{field.allowUnknown ? <option value="unknown">Unknown / not attributed</option> : actorModes[field.key] === "unknown" && <option value="unknown" disabled>Unavailable attribution selection</option>}</select></label>
        {actorModes[field.key] === "id" && <label className="text-sm font-semibold">User ID<input className="field mt-1 block w-40" type="number" inputMode="numeric" name={field.key} min={field.min} max={field.max} step={1} required value={value} onChange={event => change(field.key, event.target.value)} /></label>}
      </div>;
      return <label className="text-sm font-semibold" key={field.key}>{field.label}<input className="field mt-1 block" name={field.key} value={value} onChange={event => change(field.key, event.target.value)}
        {...(field.kind === "integer" ? { type: "number", inputMode: "numeric" as const, min: field.min, max: field.max, step: 1 } : { type: "date", min: field.min, max: field.max })} /></label>;
    })}
    <button className="button-primary" type="submit">{metadata.submitLabel}</button><Link className="button-secondary" href={path}>Clear filters</Link>
    {(recordError || error) && <p className="w-full text-sm text-red-800" role="alert">{recordError ?? error}</p>}
    <p className="w-full text-sm text-slate-500">{metadata.help}</p>
  </form>;
}

export function MetadataFilters({ view, params }: { view: FilterView; params: URLSearchParams }) {
  const session = useAccessSession(); const [revision, refresh] = useState(0);
  const result = useProtectedRead<FilterMetadata>(`/api/metadata/filters?view=${view}`, session.authenticated, session.generation, revision, session.expire);
  if (!session.authenticated) return null;
  const failed = !!result?.error || (!!result && (result.data?.view !== view || !Array.isArray(result.data?.fields)));
  if (!result || failed) return <section className="mb-6 rounded-xl border border-slate-200 bg-white p-5" role={failed ? "alert" : "status"}>
    <p>{failed ? "Filter options are unavailable. Your existing filters and results are preserved." : "Loading filter options…"}</p>
    {failed && <><button className="button-secondary mt-3" onClick={() => refresh(value => value + 1)}>Retry filter options</button><Link className="button-secondary ml-3 mt-3" href={`/${view}`}>Clear filters</Link></>}
  </section>;
  return <FilterForm key={`${session.generation}:${params}:${JSON.stringify(result.data)}`} metadata={result.data!} params={params} />;
}
