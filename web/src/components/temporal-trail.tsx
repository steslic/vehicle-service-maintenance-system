"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState, type FormEvent } from "react";
import type { TemporalEventPage } from "@/lib/audit-contract";
import { historyKeys, historyHref, recordHref } from "@/lib/audit-contract";
import { gridHref } from "@/lib/grid-contract";
import { useAccessSession } from "./access-provider";
import { ChangeComparison } from "./audit-workspace";
import { ReadState, useProtectedRead } from "./read-state";
import { OperationsNav } from "./operations-nav";

export function TemporalTrailGrid({ data, params }: { data: TemporalEventPage; params: URLSearchParams }) {
  const router = useRouter();
  const first = new URLSearchParams(params); first.delete("beforeEventId");
  const sizes = [...new Set([10, 25, 50, 100, 200, data.pageSize])].sort((a, b) => a - b);
  return <section className="overflow-hidden rounded-xl border border-slate-200 bg-white" aria-label="Temporal events">
    <p className="border-b border-slate-200 px-5 py-4 text-sm" role="status">{data.records.length} events on this page · newest EventID first</p>
    {data.records.length ? <div className="overflow-x-auto"><table className="w-full text-left text-sm">
      <caption className="sr-only">Successful temporal changes</caption><thead className="bg-slate-50"><tr>{["Event", "Who", "What", "When (UTC)", "Record", "Before / after"].map(label => <th key={label} scope="col" className="whitespace-nowrap px-5 py-3">{label}</th>)}</tr></thead>
      <tbody className="divide-y divide-slate-100">{data.records.map(event => {
        const current = recordHref(event.entityType, event.recordId); const versions = historyHref(event.entityType, event.recordId);
        return <tr key={event.eventId} className="align-top hover:bg-slate-50"><td className="px-5 py-4">#{event.eventId}</td>
          <td className="whitespace-nowrap px-5 py-4">{event.actor ? `User #${event.actor.userId}` : "Unknown / not attributed"}</td><td className="px-5 py-4">{event.operation}</td><td className="whitespace-nowrap px-5 py-4">{event.timestamp}</td>
          <td className="px-5 py-4">{event.entityType} · {Object.entries(event.recordId).map(([key, value]) => `${key}: ${value}`).join(", ")}<span className="mt-2 flex gap-3 text-teal-800">
            {current && <Link className="underline" href={current}>Current record</Link>}{versions && <Link className="underline" href={versions}>Record versions</Link>}</span></td>
          <td className="min-w-80 px-5 py-4"><details><summary className="cursor-pointer font-semibold text-teal-800">View event #{event.eventId}</summary>
            <p className="mt-3">Published changed fields: {event.changedFields.join(", ") || "None in the reviewed projection"}</p>
            {event.previousValue === null && <p className="mt-2">No previous row (insert).</p>}{event.newValue === null && <p className="mt-2">No new row (delete).</p>}
            <ChangeComparison before={event.previousValue} after={event.newValue} />
          </details></td></tr>;
      })}</tbody></table></div> : <p className="px-5 py-12 text-center">No temporal events match this page. Initial snapshots and rejected attempts are shown in their separate views.</p>}
    <nav aria-label="Event cursor navigation" className="flex flex-wrap items-center justify-between gap-4 border-t border-slate-200 px-5 py-4 text-sm">
      <label>Events per page<select className="field ml-2" value={data.pageSize} onChange={event => router.push(gridHref("/audit-trail", first, { pageSize: event.target.value }))}>{sizes.map(size => <option key={size}>{size}</option>)}</select></label>
      <div className="flex gap-3"><Link className="button-secondary" href={`/audit-trail?${first}`}>Newest events</Link>
        {data.nextBeforeEventId ? <Link className="button-secondary" href={gridHref("/audit-trail", params, { beforeEventId: data.nextBeforeEventId, pageSize: String(data.pageSize) })}>Older events</Link> : <span className="button-secondary opacity-40" aria-disabled="true">Older events</span>}</div>
      <p className="w-full text-slate-500">A full page offers an older-events cursor; the following page can be empty. Use browser Back to revisit a previous cursor.</p>
    </nav>
  </section>;
}

export function TemporalTrail() {
  const router = useRouter(); const search = useSearchParams(); const params = new URLSearchParams(search.toString());
  if (!params.has("entityType")) params.set("entityType", "Repair");
  const session = useAccessSession(); const [revision, refresh] = useState(0);
  const result = useProtectedRead<TemporalEventPage>(`/api/audit-trail?${params}`, session.authenticated, session.generation, revision, session.expire);
  function filter(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); const next = new URLSearchParams();
    new FormData(event.currentTarget).forEach((value, key) => { if (value) next.set(key, String(value)); });
    next.set("pageSize", params.get("pageSize") ?? "25"); router.push(`/audit-trail?${next}`);
  }
  return <><OperationsNav view="audit-trail" /><main className="mx-auto max-w-7xl px-5 py-8 sm:px-8 sm:py-10">
    <div className="mb-6 flex flex-wrap items-center justify-between gap-4"><div><h1 className="text-3xl font-bold">Temporal audit trail</h1>
      <p className="mt-3 max-w-3xl text-slate-600">Successful changes with verified actors, UTC event times and reviewed before/after values. Available to approved managers.</p>
      <p className="mt-3 flex flex-wrap gap-4 text-sm font-semibold text-teal-800"><Link className="underline" href="/audit">Operational log, including rejected attempts</Link><Link className="underline" href="/history">Record versions and snapshots</Link></p></div>
      {session.authenticated && <button className="button-secondary" onClick={() => refresh(value => value + 1)}>Refresh</button>}</div>
    <form key={params.toString()} onSubmit={filter} aria-label="Temporal audit search" className="mb-6 flex flex-wrap items-end gap-4 rounded-xl border border-slate-200 bg-white p-5">
      <label className="text-sm font-semibold">Entity<select className="field mt-1 block" name="entityType" defaultValue={params.get("entityType")!}>{Object.keys(historyKeys).map(entity => <option key={entity}>{entity}</option>)}</select></label>
      <label className="text-sm font-semibold">Record ID or complete JSON key<input className="field mt-1 block" name="recordId" maxLength={256} defaultValue={params.get("recordId") ?? ""} /></label>
      <label className="text-sm font-semibold">Responsible user ID<input className="field mt-1 block w-40" name="actorUserId" inputMode="numeric" defaultValue={params.get("actorUserId") ?? ""} /></label>
      <label className="text-sm font-semibold">From date (UTC)<input className="field mt-1 block" type="date" name="from" defaultValue={params.get("from") ?? ""} /></label>
      <label className="text-sm font-semibold">Through date (UTC)<input className="field mt-1 block" type="date" name="to" defaultValue={params.get("to") ?? ""} /></label>
      <button className="button-primary">Search</button><Link className="button-secondary" href="/audit-trail">Clear filters</Link>
      <p className="w-full text-sm text-slate-500">Dates include both selected UTC days. Responsible user filters the event actor; your authenticated identity determines access.</p>
    </form>
    {!session.authenticated || !result || result.error ? <><ReadState connected={session.authenticated} error={result?.error} retry={() => refresh(value => value + 1)} />
      {session.authenticated && result?.error && <p className="mt-4 text-sm text-slate-600">Expected access requires Manager authorization, the protected audit reader and an approved service delegation. Contact the administrator if setup is incomplete.</p>}</>
      : <TemporalTrailGrid data={result.data!} params={params} />}
  </main></>;
}
