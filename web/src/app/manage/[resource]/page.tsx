import { Suspense } from "react";
import { MaintenanceApp } from "@/components/maintenance-app";
import { redirect } from "next/navigation";
import { legacyWorkspaceHref } from "@/lib/resource-navigation";
export default async function Page({params,searchParams}:{params:Promise<{resource:string}>;searchParams:Promise<Record<string,string|string[]|undefined>>}) {
  const {resource}=await params;
  const destination=legacyWorkspaceHref(resource,await searchParams);
  if(destination)redirect(destination);
  return <Suspense fallback={<p>Loading records…</p>}><MaintenanceApp key={resource} resource={resource}/></Suspense>;
}
