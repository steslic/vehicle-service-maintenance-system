"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState, type FormEvent } from "react";
import type { Page } from "@/lib/operational-contract";
import { displayedChangeKeys, historyHref, historyKeys, recordHref, type AuditEvent, type ChangeValues, type HistoryVersion } from "@/lib/audit-contract";
import { useAccessSession } from "./access-provider";
import { DataGrid } from "./data-grid";
import { OperationsNav } from "./operations-nav";
import { ReadState, useProtectedRead } from "./read-state";
import { ReadError } from "@/lib/client-api";
import { rejectionLabels } from "@/lib/audit-rejections";

function actor(value: { userId: number } | null) { return value ? `User #${value.userId}` : "Unknown / not attributed"; }
const fieldLabel = (value: string) => value.replace(/([a-z])([A-Z])/g, "$1 $2");
export function ChangeComparison({ before, after }: { before: ChangeValues | null; after: ChangeValues | null }) {
  const keys = displayedChangeKeys.filter(key => Object.hasOwn(before ?? {}, key) || Object.hasOwn(after ?? {}, key));
  const value = (record: ChangeValues | null, key: string) => !record || !Object.hasOwn(record, key) ? "Not included"
    : record[key] === null ? "NULL (cleared or unknown)" : typeof record[key] === "string" || typeof record[key] === "number" ? String(record[key]) : "Not included";
  return keys.length ? <div className="mt-3 overflow-x-auto"><table className="w-full text-left text-sm"><caption className="sr-only">Published before and after values</caption>
    <thead><tr><th scope="col" className="p-2">Field</th><th scope="col" className="p-2">Before</th><th scope="col" className="p-2">After</th></tr></thead>
    <tbody>{keys.map(key => <tr key={key} className="border-t border-slate-200"><th scope="row" className="p-2 font-medium">{fieldLabel(key)}</th><td className="p-2">{value(before, key)}</td><td className="p-2">{value(after, key)}</td></tr>)}</tbody>
  </table></div> : <p className="mt-3 text-sm text-slate-500">No reviewed change values were published.</p>;
}

export function TrailFilters({ view, params }: { view: "audit" | "history"; params: URLSearchParams }) {
  const router = useRouter();
  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); const next = new URLSearchParams();
    new FormData(event.currentTarget).forEach((value, key) => { if (value) next.set(key, String(value)); });
    for (const key of ["sort", "direction", "pageSize"]) if (params.has(key)) next.set(key, params.get(key)!);
    next.set("page", "1"); router.push(`/${view}?${next}`);
  }
  return <form key={params.toString()} onSubmit={search} aria-label={`${view} search`} className="mb-6 flex flex-wrap items-end gap-4 rounded-xl border border-slate-200 bg-white p-5">
    {view === "history" ? <label className="text-sm font-semibold">Entity<select className="field mt-1 block" name="entityType" defaultValue={params.get("entityType") ?? "Repair"}>
      {Object.keys(historyKeys).map(entity => <option value={entity} key={entity}>{fieldLabel(entity)}</option>)}
    </select></label> : <label className="text-sm font-semibold">Entity type<input className="field mt-1 block" name="entityType" placeholder="For example, Repair" maxLength={100} defaultValue={params.get("entityType") ?? ""} /></label>}
    <label className="text-sm font-semibold">{view === "audit" ? "Record ID" : "Record ID or complete JSON key"}<input className="field mt-1 block" name={view === "audit" ? "entityId" : "recordId"}
      placeholder={view === "audit" ? "Entity type required" : '11 or {"EstimateID":8,"LineNumber":1}'} maxLength={256} defaultValue={params.get(view === "audit" ? "entityId" : "recordId") ?? ""} /></label>
    {view === "audit" && <><label className="text-sm font-semibold">Action<input className="field mt-1 block" name="action" maxLength={50} placeholder="For example, Update" defaultValue={params.get("action") ?? ""} /></label>
      <label className="text-sm font-semibold">Audit event ID<input className="field mt-1 block w-36" name="auditId" inputMode="numeric" defaultValue={params.get("auditId") ?? ""} /></label></>}
    <label className="text-sm font-semibold">{view === "history" ? "Version actor ID" : "Actor ID"}<input className="field mt-1 block w-44" name="actorUserId" placeholder="User ID or unknown" defaultValue={params.get("actorUserId") ?? ""} /></label>
    <label className="text-sm font-semibold">From date (UTC)<input className="field mt-1 block" type="date" name="from" defaultValue={params.get("from") ?? ""} /></label>
    <label className="text-sm font-semibold">Through date (UTC)<input className="field mt-1 block" type="date" name="to" defaultValue={params.get("to") ?? ""} /></label>
    <button className="button-primary" type="submit">Search</button><Link className="button-secondary" href={`/${view}`}>Clear filters</Link>
    <p className="w-full text-sm text-slate-500">Dates include both selected UTC days. {view === "history" ? "Dates and actor filter version recording, not closure events. Composite keys require every key field." : "Action and entity type match the stored catalog values. IDs identify responsible application users; they are not database logins."}</p>
  </form>;
}

function EntityLinks({ entity, id }: { entity: string; id: number | Record<string, number> | null }) {
  const current = recordHref(entity, id); const versions = historyHref(entity, id);
  return <span className="mt-2 flex flex-wrap gap-3 text-sm font-semibold text-teal-800">
    {current && <Link className="underline" href={current}>Current record</Link>}{versions && <Link className="underline" href={versions}>Record history</Link>}
  </span>;
}

export function AuditGrid({ data, params }: { data: Page<AuditEvent>; params: URLSearchParams }) {
  return <DataGrid resource="audit" path="/audit" params={params} data={data} rowKey={row => row.auditId} columns={[
    { key: "auditId", label: "Event", render: row => <Link className="font-semibold text-teal-800 underline" href={`/audit?auditId=${row.auditId}`}>#{row.auditId}</Link> },
    { key: "actorUserId", label: "Who", render: row => actor(row.actor) },
    { key: "action", label: "What", render: row => row.action === "Rejected" ? rejectionLabels(row.entityType, row.rejection).operation ?? "Attempted operation unavailable" : row.action },
    { key: "rejectionStatus", label: "Rejection status", render: row => row.action === "Rejected" ? <span className="rounded-full bg-amber-50 px-2 py-1 font-medium text-amber-900">Rejected</span> : "—" },
    { key: "timestamp", label: "When (UTC)", render: row => <span className="whitespace-nowrap">{row.timestamp}</span> },
    { key: "entityType", label: "Entity", render: row => <>{row.entityType}<EntityLinks entity={row.entityType} id={row.entityId} /></> },
    { key: "entityId", label: "Record", render: row => row.entityId ?? "Not recorded" },
    { key: "changes", label: "Details", render: row => <details className="min-w-64"><summary className="cursor-pointer font-semibold text-teal-800">View event #{row.auditId}</summary>
      <p className="mt-3">{actor(row.actor)} · {row.action === "Rejected" ? rejectionLabels(row.entityType, row.rejection).operation ?? "Attempted operation unavailable" : row.action} · {row.timestamp} UTC</p>
      {row.action === "Rejected" ? <><p className="mt-2">Reason: {rejectionLabels(row.entityType, row.rejection).reason ?? "Not available for publication."}</p>
        <p className="mt-2 text-sm text-slate-500">Request values and change details are withheld.</p></> : <ChangeComparison before={row.previousValue} after={row.newValue} />}
    </details> },
  ]} />;
}

export function HistoryGrid({ data, params }: { data: Page<HistoryVersion>; params: URLSearchParams }) {
  return <DataGrid resource="history" path="/history" params={params} data={data} rowKey={row => row.historyId} columns={[
    { key: "historyId", label: "History ID", render: row => row.historyId },
    { key: "record", label: "Record", render: row => <>{Object.entries(row.recordId).map(([key, value]) => `${key}: ${value}`).join(", ")}<EntityLinks entity={row.entityType} id={row.recordId} /></> },
    { key: "version", label: "Version", render: row => <>{row.version} · {row.origin}{row.isCurrent ? " · Current" : ""}</> },
    { key: "actorUserId", label: "Who recorded", render: row => actor(row.actor) },
    { key: "timestamp", label: "Recorded (UTC)", render: row => row.timestamp },
    { key: "validFrom", label: "Valid from", render: row => row.validFrom ?? "Not recorded" },
    { key: "validTo", label: "Valid until", render: row => row.validTo ?? "No end recorded" },
    { key: "changes", label: "History details", render: row => <details className="min-w-72"><summary className="cursor-pointer font-semibold text-teal-800">View version {row.version}</summary>
      {row.origin === "Snapshot" && <p className="mt-3 text-slate-600">Initial observed snapshot. Earlier actors, changes, and validity may not have been recorded.</p>}
      {row.previousVersion && <p className="mt-3">Previous version {row.previousVersion.version} (history #{row.previousVersion.historyId})</p>}
      <ChangeComparison before={row.previousValue} after={row.newValue} />
      <p className="mt-3 text-sm">Start event: {row.startEventId ?? "Not recorded"} · End event: {row.endEventId ?? "Not recorded"}</p>
      {row.closure && <p className="mt-3 font-medium">{row.closure.operation ?? "Closure"} · {actor(row.closure.actor)} · {row.closure.timestamp} UTC</p>}
    </details> },
  ]} />;
}

export function AuditWorkspace({ view }: { view: "audit" | "history" }) {
  const session = useAccessSession(); const search = useSearchParams(); const params = new URLSearchParams(search.toString());
  if (view === "history" && !params.has("entityType")) params.set("entityType", "Repair");
  const [revision, refresh] = useState(0);
  const result = useProtectedRead<Page<AuditEvent> | Page<HistoryVersion>>(`/api/${view}?${params}`, session.authenticated, session.generation, revision, session.expire);
  return <><OperationsNav view={view} /><main className="mx-auto max-w-7xl px-5 py-8 sm:px-8 sm:py-10">
    <div className="mb-6 flex flex-wrap items-center justify-between gap-4"><div><h1 className="text-3xl font-bold">{view === "audit" ? "Audit trail" : "Record version history"}</h1>
      <p className="mt-3 max-w-3xl text-slate-600">{view === "audit" ? "Search operational events by who acted, what changed, and when. Rejected attempts are included; protected payloads are omitted." : "Inspect observed versions, published before/after values, validity periods, and closing actors. Deleted records remain discoverable here."}</p></div>
      {session.authenticated && <button className="button-secondary" onClick={() => refresh(value => value + 1)}>Refresh</button>}</div>
    <TrailFilters view={view} params={params} />
    {!session.authenticated || !result || result.error ? <><ReadState connected={session.authenticated} error={result?.error} retry={() => refresh(value => value + 1)} />
      {session.authenticated && result?.error instanceof ReadError && [403, 503].includes(result.error.status) && <p className="mt-4 text-sm text-slate-600">These views require Manager read access and the corresponding audit/history service read profiles. Contact the administrator if access is expected.</p>}</>
      : view === "audit" ? <AuditGrid data={result.data as Page<AuditEvent>} params={params} /> : <HistoryGrid data={result.data as Page<HistoryVersion>} params={params} />}
  </main></>;
}
