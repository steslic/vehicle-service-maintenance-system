"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import type { Appointment, Invoice, ListView, Page, Part, Repair } from "@/lib/operational-contract";
import type { ScreenMetadata } from "@/lib/screen-contract";
import { displayRecordField } from "@/lib/display-field";
import { MetadataFilters } from "./filter-form";
import { DataGrid } from "./data-grid";

export type OperationalRecord = Appointment | Repair | Part | Invoice;
export function ListFilters({ view }: { view: ListView }) {
  const params = useSearchParams();
  return <MetadataFilters view={view} params={new URLSearchParams(params.toString())} />;
}

export function OperationalList({ view, data, screen, onExpire }: {
  view: ListView; data?: Page<OperationalRecord>; screen: ScreenMetadata; onExpire?: () => void;
}) {
  const params = useSearchParams();
  const value = (row: OperationalRecord, key: string) => (row as unknown as Record<string, string | number | null>)[key];
  return <DataGrid<OperationalRecord> resource={view} path={`/${view}`} params={new URLSearchParams(params.toString())} data={data} onExpire={onExpire}
    rowKey={row => value(row, screen.recordKey!)!} columns={screen.gridFields.map(field => ({key: field.key, label: field.label,
      render: row => field.key === screen.recordKey || field.key === screen.recordLabelKey
        ? <Link className="font-semibold text-teal-800 underline decoration-teal-300 underline-offset-4" href={`/${view}/${value(row, screen.recordKey!)}`} aria-label={`Open ${view}: ${displayRecordField(field, value(row, field.key))}`}>{displayRecordField(field, value(row, field.key))}</Link>
        : <span className="line-clamp-2" title={String(displayRecordField(field, value(row, field.key)))}>{displayRecordField(field, value(row, field.key))}</span>,
    }))} />;
}
