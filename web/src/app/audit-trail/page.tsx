import { Suspense } from "react";
import { TemporalTrail } from "@/components/temporal-trail";

export default function Page() {
  return <Suspense fallback={<p className="p-8" role="status">Loading temporal audit trail…</p>}><TemporalTrail /></Suspense>;
}
