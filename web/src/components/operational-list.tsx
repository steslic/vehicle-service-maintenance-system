"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import type { Appointment, Invoice, ListView, Page, Part, Repair } from "@/lib/operational-contract";
import { formatAmount } from "@/lib/client-api";
import { gridSortKeys } from "@/lib/grid-contract";
import { MetadataFilters } from "./filter-form";
import { DataGrid } from "./data-grid";

export type OperationalRecord = Appointment | Repair | Part | Invoice;

export function ListFilters({ view }: { view: ListView }) {
  const params = useSearchParams();
  return <MetadataFilters view={view} params={new URLSearchParams(params.toString())} />;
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
