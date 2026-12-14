"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import type { Page } from "@/lib/operational-contract";
import { displayedChangeKeys, historyHref, recordHref, type AuditEvent, type ChangeValues, type HistoryVersion } from "@/lib/audit-contract";
import { useAccessSession } from "./access-provider";
import type { ScreenMetadata } from "@/lib/screen-contract";
import { DataGrid, type GridColumn } from "./data-grid";
import { OperationsWorkspace } from "./operations-nav";
import { ReadState, useProtectedRead } from "./read-state";
import { ReadError } from "@/lib/client-api";
import { MetadataFilters } from "./filter-form";
import { rejectionLabels } from "@/lib/audit-rejections";

function actor(value: { userId: number } | null) { return value ? `User #${value.userId}` : "Unknown / not attributed"; }
function operationalActor(value: AuditEvent["actor"]) {
  if (!value) return "Unknown / not attributed";
  const name = value.currentName?.trim();
  return `${name || "Name unavailable"} · User #${value.userId}`;
}
const fieldLabel = (value: string) => value.replace(/([a-z])([A-Z])/g, "$1 $2");
export function ChangeComparison({ before, after }: { before: ChangeValues | null; after: ChangeValues | null }) {
  const keys = displayedChangeKeys.filter(key => Object.hasOwn(before ?? {}, key) || Object.hasOwn(after ?? {}, key));
  const value = (record: ChangeValues | null, key: string) => !record || !Object.hasOwn(record, key) ? "Not included"
    : record[key] === null ? "NULL (cleared or unknown)" : typeof record[key] === "string" || typeof record[key] === "number" ? String(record[key]) : "Not included";
  return keys.length ? <div className="mt-3 overflow-x-auto"><table className="w-full text-left text-sm"><caption className="sr-only">Published before and after values</caption>
    <thead><tr><th scope="col" className="p-2">Field</th><th scope="col" className="p-2">Before</th><th scope="col" className="p-2">After</th></tr></thead>
    <tbody>{keys.map(key => <tr key={key} className="border-t border-slate-200"><th scope="row" className="p-2 font-medium">{fieldLabel(key)}</th><td className="p-2">{value(before, key)}</td><td className="p-2">{value(after, key)}</td></tr>)}</tbody>
  </table></div> : <p className="mt-3 text-sm text-slate-500">No approved before/after details are available for this entry.</p>;
}

export function TrailFilters({ view, params }: { view: "audit" | "history"; params: URLSearchParams }) {
  return <MetadataFilters view={view} params={params} />;
}

function EntityLinks({ entity, id }: { entity: string; id: number | Record<string, number> | null }) {
  const current = recordHref(entity, id); const versions = historyHref(entity, id);
  return <span className="mt-2 flex flex-wrap gap-3 text-sm font-semibold text-teal-800">
    {current && <Link className="underline" href={current}>Current record</Link>}{versions && <Link className="underline" href={versions}>Record history</Link>}
  </span>;
}

export function AuditGrid({ data, params, screen, onExpire }: { data?: Page<AuditEvent>; params: URLSearchParams; screen: ScreenMetadata; onExpire?: () => void }) {
  // Reviewed renderers protect publication rules; metadata chooses labels/order.
  const renderers: Omit<GridColumn<AuditEvent>, "label">[] = [
    { key: "auditId", render: row => <Link className="font-semibold text-teal-800 underline" href={`/audit?auditId=${row.auditId}`}>#{row.auditId}</Link> },
    { key: "actorUserId", render: row => operationalActor(row.actor) },
    { key: "action", render: row => row.action === "Rejected" ? rejectionLabels(row.entityType, row.rejection).operation ?? "Attempted operation unavailable" : row.action },
    { key: "rejectionStatus", render: row => row.action === "Rejected" ? <span className="rounded-full bg-amber-50 px-2 py-1 font-medium text-amber-900">Rejected</span> : "—" },
    { key: "timestamp", render: row => <span className="whitespace-nowrap">{row.timestamp}</span> },
    { key: "entityType", render: row => <>{row.entityType}<EntityLinks entity={row.entityType} id={row.entityId} /></> },
    { key: "entityId", render: row => row.entityId ?? "Not recorded" },
    { key: "changes", render: row => <details className="min-w-64"><summary className="cursor-pointer font-semibold text-teal-800">View event #{row.auditId}</summary>
      <p className="mt-3">{operationalActor(row.actor)} · {row.action === "Rejected" ? rejectionLabels(row.entityType, row.rejection).operation ?? "Attempted operation unavailable" : row.action} · {row.timestamp} UTC</p>
      {row.action === "Rejected" ? <><p className="mt-2">Reason: {rejectionLabels(row.entityType, row.rejection).reason ?? "A specific rejection reason is unavailable for this recorded attempt."}</p>
        <p className="mt-2 text-sm text-slate-500">Request values and change details are withheld.</p></> : <ChangeComparison before={row.previousValue} after={row.newValue} />}
    </details> },
  ];
  return <DataGrid<AuditEvent> resource="audit" path="/audit" params={params} data={data} onExpire={onExpire} rowKey={row => row.auditId} columns={screen.gridFields.map(field => ({...renderers.find(renderer => renderer.key === field.key)!, label: field.label}))} />;
}

export function HistoryGrid({ data, params, screen, onExpire }: { data?: Page<HistoryVersion>; params: URLSearchParams; screen: ScreenMetadata; onExpire?: () => void }) {
  // Reviewed renderers protect publication rules; metadata chooses labels/order.
  const renderers: Omit<GridColumn<HistoryVersion>, "label">[] = [
    { key: "historyId", render: row => row.historyId },
    { key: "record", render: row => <>{Object.entries(row.recordId).map(([key, value]) => `${key}: ${value}`).join(", ")}<EntityLinks entity={row.entityType} id={row.recordId} /></> },
    { key: "version", render: row => <>{row.version} · {row.origin}{row.isCurrent ? " · Current" : ""}</> },
    { key: "actorUserId", render: row => actor(row.actor) },
    { key: "timestamp", render: row => row.timestamp },
    { key: "validFrom", render: row => row.validFrom ?? "Not recorded" },
    { key: "validTo", render: row => row.validTo ?? "No end recorded" },
    { key: "changes", render: row => <details className="min-w-72"><summary className="cursor-pointer font-semibold text-teal-800">View version {row.version}</summary>
      {row.origin === "Snapshot" && <p className="mt-3 text-slate-600">Initial observed snapshot. Earlier actors, changes, and validity may not have been recorded.</p>}
      {row.previousVersion && <p className="mt-3">Previous version {row.previousVersion.version} (history #{row.previousVersion.historyId})</p>}
      <ChangeComparison before={row.previousValue} after={row.newValue} />
      <p className="mt-3 text-sm">Start event: {row.startEventId ?? "Not recorded"} · End event: {row.endEventId ?? "Not recorded"}</p>
      {row.closure && <p className="mt-3 font-medium">{row.closure.operation ?? "Closure"} · {actor(row.closure.actor)} · {row.closure.timestamp} UTC</p>}
    </details> },
  ];
  return <DataGrid<HistoryVersion> resource="history" path="/history" params={params} data={data} onExpire={onExpire} rowKey={row => row.historyId} columns={screen.gridFields.map(field => ({...renderers.find(renderer => renderer.key === field.key)!, label: field.label}))} />;
}

export function AuditWorkspace({ view }: { view: "audit" | "history" }) {
  const session = useAccessSession(); const search = useSearchParams(); const params = new URLSearchParams(search.toString());
  if (view === "history" && !params.has("entityType")) params.set("entityType", "Repair");
  const [revision, refresh] = useState(0);
  const result = useProtectedRead<ScreenMetadata>(`/api/metadata/screens?resource=${view}`, session.authenticated, session.generation, revision, session.expire);
  return <OperationsWorkspace view={view}><main className="mx-auto max-w-7xl px-5 py-8 sm:px-8 sm:py-10">
    <div className="mb-6 flex flex-wrap items-center justify-between gap-4"><div><h1 className="text-3xl font-bold">{result?.data?.listTitle ?? "History"}</h1>
      <p className="mt-3 max-w-3xl text-slate-600">{result?.data?.help ?? "Loading screen metadata…"}</p></div>
      {session.authenticated && <button className="button-secondary" onClick={() => refresh(value => value + 1)}>Refresh</button>}</div>
    <TrailFilters view={view} params={params} />
    {!session.authenticated || !result || result.error ? <><ReadState connected={session.authenticated} error={result?.error} retry={() => refresh(value => value + 1)} />
      {session.authenticated && result?.error instanceof ReadError && [403, 503].includes(result.error.status) && <p className="mt-4 text-sm text-slate-600">These views require Manager read access and the corresponding audit/history service read profiles. Contact the administrator if access is expected.</p>}</>
      : view === "audit" ? <AuditGrid key={`${session.generation}:${revision}:${params}`} screen={result.data!} onExpire={session.expire} params={params} /> : <HistoryGrid key={`${session.generation}:${revision}:${params}`} screen={result.data!} onExpire={session.expire} params={params} />}
  </main></OperationsWorkspace>;
}
