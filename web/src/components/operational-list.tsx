"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import type { FormEvent } from "react";
import type { Appointment, Invoice, ListView, Page, Part, Repair } from "@/lib/operational-contract";
import { formatAmount } from "@/lib/client-api";
import { gridSortKeys } from "@/lib/grid-contract";
import { DataGrid } from "./data-grid";

export type OperationalRecord = Appointment | Repair | Part | Invoice;

export function ListFilters({ view }: { view: ListView }) {
  const params = useSearchParams();
  const router = useRouter();
  function filter(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const next = new URLSearchParams();
    new FormData(event.currentTarget).forEach((value, key) => { if (value) next.set(key, String(value)); });
    if (!next.has("date")) next.delete("dateField");
    next.set("pageSize", params.get("pageSize") ?? "25");
    for (const key of ["sort", "direction"]) if (params.has(key)) next.set(key, params.get(key)!);
    router.push(`/${view}?${next}`);
  }
  return <form key={params.toString()} onSubmit={filter} className="mb-5 flex flex-wrap items-end gap-3 rounded-xl border border-slate-200 bg-white p-4" aria-label="List filters">
    {view !== "parts" ? <>
      <label className="text-sm font-semibold">Report date<input className="field mt-1 block" type="date" name="date" defaultValue={params.get("date") ?? ""} /></label>
      {view === "repairs" && <label className="text-sm font-semibold">Date applies to<select className="field mt-1 block" name="dateField" defaultValue={params.get("dateField") ?? "repair"}>
        <option value="repair">Repair date</option><option value="completion">Completion date</option>
      </select></label>}
      <label className="text-sm font-semibold">Status<input className="field mt-1 block" name="status" maxLength={30} placeholder="All statuses" defaultValue={params.get("status") ?? ""} /></label>
    </> : <label className="text-sm font-semibold">Inventory<select className="field mt-1 block" name="lowInventory" defaultValue={params.get("lowInventory") ?? ""}>
      <option value="">All parts</option><option value="true">Below minimum inventory</option>
    </select></label>}
    <button className="button-primary" type="submit">Apply filters</button>
    <Link className="button-secondary" href={`/${view}`}>Clear filters</Link>
    <p className="w-full text-sm text-slate-500">Dates use the UTC report calendar. Status matches the stored value. Times are shown as stored.</p>
  </form>;
}

const headers: Record<ListView, string[]> = {
  appointments: ["Appointment", "Scheduled time", "Vehicle", "Technician", "Status", "Duration"],
  repairs: ["Repair", "Appointment", "Repair date / time", "Completed date / time", "Status"],
  parts: ["Part", "Number", "Name", "On hand", "Minimum", "Active"],
  invoices: ["Invoice", "Appointment", "Invoice date", "Status", "Invoice value"],
};
function cells(view: ListView, row: OperationalRecord): (string | number)[] {
  if (view === "appointments") {
    const r = row as Appointment;
    return [r.appointmentId, r.appointmentDateTime, r.vehicleId, r.technicianId, r.status, `${r.estimatedDuration} min`];
  }
  if (view === "repairs") {
    const r = row as Repair;
    return [r.repairId, r.appointmentId, r.repairDateTime, r.completionDateTime ?? "Not completed", r.status];
  }
  if (view === "parts") {
    const r = row as Part;
    return [r.partId, r.partNumber, r.partName, r.quantityOnHand, r.minimumInventoryLevel, r.active ? "Yes" : "No"];
  }
  const r = row as Invoice;
  return [r.invoiceId, r.appointmentId, r.invoiceDate, r.status, formatAmount(r.totalAmount)];
}

export function OperationalList({ view, data }: { view: ListView; data: Page<OperationalRecord> }) {
  const params = useSearchParams();
  return <DataGrid<OperationalRecord> resource={view} path={`/${view}`} params={new URLSearchParams(params.toString())} data={data}
    rowKey={row => cells(view, row)[0]} columns={headers[view].map((label, index) => ({
      key: gridSortKeys[view][index], label,
      render: row => {
        const value = cells(view, row)[index];
        return index === 0 ? <Link className="font-semibold text-teal-800 underline decoration-teal-300 underline-offset-4" href={`/${view}/${value}`} aria-label={`Open ${view} record ${value}`}>{value}</Link> : value;
      },
    }))} />;
}
