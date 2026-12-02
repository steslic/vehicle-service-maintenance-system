"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import type { FormEvent } from "react";
import type { Appointment, Invoice, ListView, Page, Part, Repair } from "@/lib/operational-contract";
import { formatAmount } from "@/lib/client-api";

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
  const last = Math.max(1, Math.ceil(data.total / data.pageSize));
  function pageHref(page: number) {
    const next = new URLSearchParams(params.toString());
    next.set("page", String(page));
    next.set("pageSize", String(data.pageSize));
    return `/${view}?${next}`;
  }
  return <section className="overflow-hidden rounded-xl border border-slate-200 bg-white" aria-label={`${view} results`}>
    <div className="border-b border-slate-200 px-5 py-4 text-sm font-medium" role="status">{data.total.toLocaleString("en-US")} matching records</div>
    {data.records.length ? <div className="overflow-x-auto"><table className="w-full whitespace-nowrap text-left text-sm">
      <caption className="sr-only">Filtered {view}, page {data.page}</caption>
      <thead className="bg-slate-50 text-slate-600"><tr>{headers[view].map((header) => <th key={header} scope="col" className="px-5 py-3 font-semibold">{header}</th>)}</tr></thead>
      <tbody className="divide-y divide-slate-100">{data.records.map((row) => {
        const values = cells(view, row);
        return <tr key={values[0]} className="hover:bg-slate-50">{values.map((value, index) => <td key={index} className="px-5 py-4">{index === 0
          ? <Link className="font-semibold text-teal-800 underline decoration-teal-300 underline-offset-4" href={`/${view}/${value}`} aria-label={`Open ${view} record ${value}`}>{value}</Link> : value}</td>)}</tr>;
      })}</tbody>
    </table></div> : <div className="px-5 py-12 text-center"><h2 className="font-semibold">No records on this page</h2><p className="mt-2 text-slate-500">Change your filters or return to the first page.</p><Link className="button-secondary mt-4" href={pageHref(1)}>First page</Link></div>}
    <nav aria-label="Results pagination" className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-5 py-4 text-sm">
      <p>Page {data.page} of {last} · {data.pageSize} per page</p>
      <div className="flex gap-2">
        {data.page > 1 ? <Link className="button-secondary" href={pageHref(data.page - 1)}>Previous</Link> : <span className="button-secondary opacity-40" aria-disabled="true">Previous</span>}
        {data.page < last ? <Link className="button-secondary" href={pageHref(data.page + 1)}>Next</Link> : <span className="button-secondary opacity-40" aria-disabled="true">Next</span>}
      </div>
    </nav>
  </section>;
}
