"use client";
import Link from "next/link";
import type { ReactNode } from "react";
import type { View } from "@/lib/operational-contract";
import { useAccessSession } from "./access-provider";

export const operationTitles: Record<View, string> = {
  dashboard: "Operational dashboard", appointments: "Appointments", repairs: "Repairs", parts: "Parts inventory", invoices: "Invoices",
};
type NavigationProps = {view: View | "maintenance" | "audit" | "history" | "audit-trail"; maintenanceResource?: string};
const groups = [
  {label: "Workspace", items: [
    ["dashboard", "Overview", "/dashboard"], ["appointments", "Appointments", "/appointments"],
    ["repairs", "Repairs", "/repairs"], ["parts", "Parts inventory", "/parts"],
    ["estimates", "Estimates", "/estimates"], ["invoices", "Invoices", "/invoices"],
  ]},
  {label: "Records", items: [
    ["customers", "Customers", "/manage/customers"], ["vehicles", "Vehicles", "/manage/vehicles"],
    ["technicians", "Technicians", "/manage/technicians"],
  ]},
  {label: "Reports", items: [
    ["parts-usage", "Parts usage", "/manage/parts-usage"], ["service-history", "Service history", "/manage/service-history"],
    ["workload", "Workload", "/manage/workload"],
  ]},
  {label: "Administration", items: [
    ["accounts", "Accounts", "/manage/accounts"], ["audit-trail", "Audit trail", "/audit-trail"],
    ["audit", "Operational log", "/audit"], ["history", "Record history", "/history"],
  ]},
] as const;

export function OperationsNav({view, maintenanceResource}: NavigationProps) {
  const {authenticated, permissions} = useAccessSession();
  const activeResource = view === "maintenance"
    ? maintenanceResource === "estimate-lines" ? "estimates" : maintenanceResource === "invoice-lines" ? "invoices" : maintenanceResource
    : view;
  const visible = (resource: string) => authenticated && (permissions?.resources?.includes(resource) || permissions?.maintenance?.[resource]?.view);
  return <nav aria-label="Operations" className="shrink-0 border-b border-slate-200 bg-white p-3 lg:w-52 lg:border-b-0 lg:border-r">
    <div className="flex gap-4 overflow-x-auto lg:flex-col lg:gap-5">
      {groups.map(group => {
        const items = group.items.filter(([resource]) => visible(resource));
        return items.length > 0 && <div key={group.label} className="shrink-0">
          <p className="mb-1 px-3 text-xs font-semibold uppercase tracking-wide text-slate-500">{group.label}</p>
          <div className="flex lg:flex-col">{items.map(([resource, label, href]) => <Link key={resource} href={href} aria-current={activeResource === resource ? "page" : undefined}
            className={`whitespace-nowrap rounded px-3 py-2 text-sm font-semibold ${activeResource === resource ? "bg-teal-50 text-teal-800" : "text-slate-600 hover:bg-slate-50 hover:text-slate-900"}`}>{label}</Link>)}</div>
        </div>;
      })}
    </div>
  </nav>;
}

export function OperationsWorkspace({children, ...navigation}: NavigationProps & {children: ReactNode}) {
  return <div className="lg:flex"><OperationsNav {...navigation}/><div className="min-w-0 flex-1">{children}</div></div>;
}
