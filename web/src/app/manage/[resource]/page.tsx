import { Suspense } from "react";
import { MaintenanceApp } from "@/components/maintenance-app";
export default async function Page({params}:{params:Promise<{resource:string}>}) {
  const {resource}=await params;
  return <Suspense fallback={<p>Loading records…</p>}><MaintenanceApp key={resource} resource={resource}/></Suspense>;
}
