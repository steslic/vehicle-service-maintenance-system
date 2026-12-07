import { Suspense } from "react";
import { MaintenanceApp } from "@/components/maintenance-app";

export default function Page() {
  return <Suspense fallback={<p className="p-8" role="status">Loading workspace…</p>}><MaintenanceApp resource="estimates"/></Suspense>;
}
