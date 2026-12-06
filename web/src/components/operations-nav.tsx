"use client";
import Link from "next/link";
import type { View } from "@/lib/operational-contract";
import { useAccessSession } from "./access-provider";

export const operationTitles: Record<View, string> = {
  dashboard: "Operational dashboard", appointments: "Appointments", repairs: "Repairs", parts: "Parts inventory", invoices: "Invoices",
};
export function OperationsNav({ view }: { view: View | "maintenance" | "audit" | "history" | "audit-trail" }) {
  const {authenticated,permissions} = useAccessSession();
  const visible = (resource:string) => authenticated && permissions?.resources?.includes(resource);
  const firstMaintenance = authenticated && Object.entries(permissions?.maintenance ?? {}).find(([,permission]) => permission.view)?.[0];
  return <nav aria-label="Operations" className="border-b border-slate-200 bg-white px-5 sm:px-8">
    <div className="mx-auto flex max-w-7xl gap-1 overflow-x-auto">
      {(Object.keys(operationTitles) as View[]).filter(visible).map(item => <Link key={item} href={`/${item}`} aria-current={item === view ? "page" : undefined}
        className={`whitespace-nowrap border-b-2 px-4 py-4 text-sm font-semibold ${item === view ? "border-teal-700 text-teal-800" : "border-transparent text-slate-500 hover:text-slate-900"}`}>
        {item === "dashboard" ? "Overview" : operationTitles[item]}
      </Link>)}
      {firstMaintenance && <Link className="whitespace-nowrap border-b-2 border-transparent px-4 py-4 text-sm font-semibold text-teal-800" href={`/manage/${firstMaintenance}`} aria-current={view === "maintenance" ? "page" : undefined}>Business records</Link>}
      {(["audit-trail", "audit", "history"] as const).filter(visible).map(item => <Link key={item} href={`/${item}`} aria-current={item === view ? "page" : undefined}
        className={`whitespace-nowrap border-b-2 px-4 py-4 text-sm font-semibold ${item === view ? "border-teal-700 text-teal-800" : "border-transparent text-slate-500 hover:text-slate-900"}`}>{item === "audit-trail" ? "Audit trail" : item === "audit" ? "Operational log" : "Record history"}</Link>)}
    </div>
  </nav>;
}
