"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import type { TemporalEvent, TemporalEventPage } from "@/lib/audit-contract";
import type { ScreenMetadata } from "@/lib/screen-contract";
import type { GridColumn } from "./data-grid";
import { historyHref, recordHref } from "@/lib/audit-contract";
import { gridHref } from "@/lib/grid-contract";
import { useAccessSession } from "./access-provider";
import { ChangeComparison } from "./audit-workspace";
import { ReadState, useProtectedRead } from "./read-state";
import { MetadataFilters } from "./filter-form";
import { OperationsWorkspace } from "./operations-nav";
import { ViewportGrid } from "./viewport-grid";
const noop = () => {};

export function TemporalTrailGrid({data,params,screen,onExpire}: {data?:TemporalEventPage;params:URLSearchParams;screen:ScreenMetadata;onExpire?:()=>void}) {
  const router = useRouter();
  const renderers: Omit<GridColumn<TemporalEvent>,"label">[] = [
    {key:"eventId",render:event=>`#${event.eventId}`},
    {key:"actor",render:event=>event.actor ? `User #${event.actor.userId}` : "Unknown / not attributed"},
    {key:"operation",render:event=>event.operation},
    {key:"timestamp",render:event=><span className="whitespace-nowrap">{event.timestamp}</span>},
    {key:"record",render:event=>{
      const current=recordHref(event.entityType,event.recordId);const versions=historyHref(event.entityType,event.recordId);
      return <>{event.entityType} · {Object.entries(event.recordId).map(([key,value])=>`${key}: ${value}`).join(", ")}<span className="mt-2 flex gap-3 text-teal-800">
        {current&&<Link className="underline" href={current}>Current record</Link>}{versions&&<Link className="underline" href={versions}>Record versions</Link>}</span></>;
    }},
    {key:"changes",render:event=><details className="min-w-72"><summary className="cursor-pointer font-semibold text-teal-800">View event #{event.eventId}</summary>
      <p className="mt-3">Published changed fields: {event.changedFields.join(", ")||"None in the reviewed projection"}</p>
      {event.previousValue===null&&<p className="mt-2">No previous row (insert).</p>}{event.newValue===null&&<p className="mt-2">No new row (delete).</p>}
      <ChangeComparison before={event.previousValue} after={event.newValue}/></details>},
  ];
  const columns=screen.gridFields.map(field=>({...renderers.find(renderer=>renderer.key===field.key)!,label:field.label}));
  if(!data)return <ViewportGrid<TemporalEvent> cursor resource="audit-trail" path="/audit-trail" params={params} columns={columns} rowKey={event=>event.eventId} onExpire={onExpire??noop}/>;
  // Explicit bounded-page presentation, also used for static accessibility checks.
  const first=new URLSearchParams(params);first.delete("beforeEventId");
  return <section className="overflow-hidden rounded-xl border border-slate-200 bg-white" aria-label="Temporal events">
    <p className="px-5 py-4" role="status">{data.records.length} events on this page · newest EventID first</p>
    <div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead><tr>{columns.map(column=><th className="px-5 py-3" key={column.key} scope="col">{column.label}</th>)}</tr></thead>
      <tbody>{data.records.map(event=><tr key={event.eventId}>{columns.map(column=><td className="px-5 py-4" key={column.key}>{column.render(event)}</td>)}</tr>)}</tbody></table></div>
    {!data.records.length&&<p className="px-5 py-12">No temporal events match this page.</p>}
    <nav aria-label="Event cursor navigation" className="flex flex-wrap gap-3 px-5 py-4"><label>Events per page<select className="field ml-2" value={data.pageSize} onChange={event=>router.push(gridHref("/audit-trail",first,{pageSize:event.target.value}))}>{[...new Set([10,25,50,100,200,data.pageSize])].sort((a,b)=>a-b).map(size=><option key={size}>{size}</option>)}</select></label><Link className="button-secondary" href={`/audit-trail?${first}`}>Newest events</Link>
      {data.nextBeforeEventId?<Link className="button-secondary" href={gridHref("/audit-trail",params,{beforeEventId:data.nextBeforeEventId,pageSize:String(data.pageSize)})}>Older events</Link>:<span className="button-secondary opacity-40" aria-disabled="true">Older events</span>}</nav>
    <p className="px-5 pb-4 text-sm">Initial snapshots and rejected attempts are shown in their separate views.</p>
  </section>;
}

export function TemporalTrail() {
  const search=useSearchParams();const params=new URLSearchParams(search.toString());
  if(!params.has("entityType"))params.set("entityType","Repair");
  const session=useAccessSession();const [revision,refresh]=useState(0);
  const result=useProtectedRead<ScreenMetadata>("/api/metadata/screens?resource=audit-trail",session.authenticated,session.generation,revision,session.expire);
  return <OperationsWorkspace view="audit-trail"><main className="mx-auto max-w-7xl px-5 py-8 sm:px-8 sm:py-10">
    <div className="mb-6 flex flex-wrap items-center justify-between gap-4"><div><h1 className="text-3xl font-bold">{result?.data?.listTitle??"History"}</h1>
      <p className="mt-3 max-w-3xl text-slate-600">{result?.data?.help??"Loading screen metadata…"}</p>
      <p className="mt-3 flex flex-wrap gap-4 text-sm font-semibold text-teal-800"><Link className="underline" href="/audit">Operational log, including rejected attempts</Link><Link className="underline" href="/history">Record versions and snapshots</Link></p></div>
      {session.authenticated&&<button className="button-secondary" onClick={()=>refresh(value=>value+1)}>Refresh</button>}</div>
    <MetadataFilters view="audit-trail" params={params}/>
    {!session.authenticated||!result||result.error?<><ReadState connected={session.authenticated} error={result?.error} retry={()=>refresh(value=>value+1)}/>{session.authenticated&&result?.error&&<p className="mt-4 text-sm text-slate-600">Expected access requires Manager authorization, the protected audit reader and an approved service delegation.</p>}</>
      :<TemporalTrailGrid key={`${session.generation}:${revision}:${params}`} params={params} screen={result.data!} onExpire={session.expire}/>}
  </main></OperationsWorkspace>;
}
