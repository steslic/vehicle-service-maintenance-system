import { Suspense } from "react";
import { AuditWorkspace } from "@/components/audit-workspace";

export default function Page() {
  return <Suspense fallback={<p className="p-8" role="status">Loading record history…</p>}><AuditWorkspace view="history" /></Suspense>;
}
