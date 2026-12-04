import { Suspense } from "react";
import { OperationalApp } from "@/components/operational-app";

export default function Page() {
  return <Suspense fallback={<p className="p-8" role="status">Loading workspace…</p>}><OperationalApp view="appointments" /></Suspense>;
}
