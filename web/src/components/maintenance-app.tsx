"use client";
import Link from "next/link";
import { useRouter,useSearchParams } from "next/navigation";
import { useState } from "react";
import type { MaintenanceScreen,MaintenanceRecord } from "@/lib/maintenance-contract";
import { ActionError } from "@/lib/client-api";
import { displayRecordField } from "@/lib/display-field";
import { useAccessSession } from "./access-provider";
import { ReadState,useProtectedRead } from "./read-state";
import { MetadataForm } from "./metadata-form";
import { ViewportGrid } from "./viewport-grid";
import { OperationsWorkspace } from "./operations-nav";
import { ResourceViews } from "./resource-views";
import { isWorkspaceResource, primaryResourcePath, recordFieldsHref } from "@/lib/resource-navigation";

export function MaintenanceApp({resource,path=primaryResourcePath(resource)}:{resource:string;path?:string}) {
  const session=useAccessSession(),params=useSearchParams(),router=useRouter();
  const [revision,refresh]=useState(0),[selected,select]=useState(""),[feedback,notify]=useState("");
  const [busy,setBusy]=useState(false);
  const key=params.get("key"),search=params.get("q") ?? "";
  const result=useProtectedRead<MaintenanceScreen>(`/api/maintenance/${resource}?${new URLSearchParams({key:key ?? "new"})}`,session.authenticated,session.generation,revision,session.expire);
  const screen=result?.data;
  const listParams=new URLSearchParams(params.toString());listParams.delete("key");listParams.delete("view");
  const query=listParams.toString();
  const navigationParams=new URLSearchParams(query);if(isWorkspaceResource(resource))navigationParams.set("view","records");
  const href=(key:string|null)=>{const next=new URLSearchParams(navigationParams);if(key!==null)next.set("key",key);return `${path}${next.size ? `?${next}` : ""}`;};
  const reload=()=>{refresh(value=>value+1);select("");setBusy(false);};
  const action=screen?.actions.find(action=>action.id===selected);
  const rowKey=(row:MaintenanceRecord)=>screen!.keyFields.map(key=>String(row[key])).join(":");
  return <OperationsWorkspace view="maintenance" maintenanceResource={resource}><main className="mx-auto max-w-7xl px-5 py-8 sm:px-8">
    <ResourceViews resource={resource} records/>
    {["estimate-lines","invoice-lines"].includes(resource) && session.permissions?.maintenance?.[resource==="estimate-lines" ? "estimates" : "invoices"]?.view && <Link className="mb-5 inline-block text-teal-800 underline" href={recordFieldsHref(resource==="estimate-lines" ? "estimates" : "invoices", params.get("parentId") ?? undefined)}>← Back to {resource==="estimate-lines" ? "estimates" : "invoices"}</Link>}
    <div className="mb-6 flex flex-wrap items-center justify-between gap-3"><div>
      {path===`/${resource}` && <p className="text-sm font-semibold uppercase tracking-wider text-teal-800">Service operations</p>}
      <h1 className="mt-2 text-3xl font-bold tracking-tight">{screen?.title ?? "Records"}</h1>
    </div><button className="button-secondary" disabled={busy} onClick={reload}>Refresh</button></div>
    {!session.authenticated || !result || result.error ? <ReadState connected={session.authenticated} error={result?.error} retry={reload}/> : screen && <>
      {feedback && <p role="status" className="mb-4 rounded bg-teal-50 p-4">{feedback}</p>}
      <div className="mb-6 flex flex-wrap gap-3">{session.permissions?.maintenance?.[resource]?.create && (resource==="appointments" ? <Link className="button-primary" href="/appointments/new">Create appointment</Link> : <Link className="button-primary" href={href("new")}>Create record</Link>)}
        {key && key!=="new" && session.permissions?.resources?.includes(resource) && isWorkspaceResource(resource) && <Link className="button-secondary" href={`/${resource}/${key}`}>Status and workflow actions</Link>}
        {["estimates","invoices"].includes(resource) && session.permissions?.maintenance?.[resource==="estimates" ? "estimate-lines" : "invoice-lines"]?.view && <Link className="button-secondary" href={`/manage/${resource==="estimates" ? "estimate-lines" : "invoice-lines"}${key && key!=="new" ? `?parentId=${key}` : ""}`}>View and edit lines</Link>}
      </div>
      {key && <section className="panel mb-7" aria-label="Record editor">
        <h2 className="text-xl font-semibold">{key==="new" ? "Create record" : `Record #${key}`}</h2>
        {screen.record && <dl className="my-4 grid gap-4 sm:grid-cols-3">{screen.fields.map(field=><div key={field.key}><dt className="text-sm text-slate-500">{field.label}</dt><dd className="break-words">{displayRecordField(field,screen.record![field.key])}</dd></div>)}</dl>}
        {!screen.actions.length ? <p className="mt-3 text-slate-600">No create or edit actions are available for this record and your current permissions.</p> : <><label htmlFor="maintenance-action" className="mt-4 block font-semibold">Action</label>
          <select id="maintenance-action" className="field mt-2" value={selected} disabled={busy} onChange={event=>select(event.target.value)}><option value="">Select an action</option>{screen.actions.map(action=><option key={action.id} value={action.id}>{action.label}{action.target ? ` → ${action.targetLabel}` : ""}</option>)}</select>
          {action && <MetadataForm key={`${action.id}:${session.generation}:${revision}`} action={action}
            initialValues={Object.fromEntries(action.fields.map(field=>[field.key,screen.record?.[field.key] ?? (["estimateId","invoiceId"].includes(field.key) ? params.get("parentId") ?? "" : "")]))}
            confirmationText={`Apply ${action.label.toLowerCase()}? Review the entered values before saving.`} targetCaption="Operation"
            onExpire={session.expire} onRefresh={reload} onActivity={state=>setBusy(state!=="idle")}
            onExecute={async(values,signal)=>{
              let response:Response;
              try {response=await fetch(`/api/maintenance/${resource}`,{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json"},body:JSON.stringify({key:screen.key,actionId:action.id,parameters:values}),signal});}
              catch {throw new ActionError(0,"WORKFLOW_OUTCOME_UNCONFIRMED");}
              const data=await response.json().catch(()=>null);
              if(!response.ok)throw new ActionError(response.status,data?.error?.code ?? "WORKFLOW_OUTCOME_UNCONFIRMED",data?.error?.reason);
              if(data?.status!=="completed" || typeof data.key!=="string")throw new ActionError(0,"WORKFLOW_OUTCOME_UNCONFIRMED");
              return {warnings:data.warnings===true,key:data.key as string,deleted:data.deleted===true};
            }}
            onSuccess={result=>{setBusy(false);notify(result.deleted ? "Line removed. The results have been refreshed." : result.warnings ? "Saved with a notice. Review the refreshed record." : "Saved. The record and results have been refreshed.");router.replace(href(result.deleted ? null : result.key));reload();}}/>}</>}
      </section>}
      <form className="mb-5 flex flex-wrap items-end gap-3" onSubmit={event=>{event.preventDefault();const form=new FormData(event.currentTarget);const next=new URLSearchParams(navigationParams);next.set("q",String(form.get("q") ?? ""));next.delete("page");router.push(`${path}?${next}`);}}>
        <label>Search records<input className="field mt-1 block" type="search" name="q" maxLength={100} defaultValue={search}/></label><button className="button-secondary">Apply search</button>
      </form>
      <ViewportGrid<MaintenanceRecord> key={`${session.generation}:${revision}:${query}`} resource="maintenance" endpoint={`/api/maintenance/${resource}`} sortKeys={screen.fields.map(field=>field.key)} path={path} params={listParams} navigationParams={navigationParams} onExpire={session.expire} rowKey={rowKey}
        columns={screen.fields.map((field,index)=>({key:field.key,label:field.label,render:row=>index===0 && !screen.readOnly ? <Link className="text-teal-800 underline" href={href(rowKey(row))}>Open #{row[field.key]}{resource==="estimate-lines" ? ` / ${row.lineNumber}` : ""}</Link> : displayRecordField(field,row[field.key])}))}/>
    </>}
  </main></OperationsWorkspace>;
}
