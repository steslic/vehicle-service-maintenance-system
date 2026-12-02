"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import type { Dashboard, Page, View } from "@/lib/operational-contract";
import { useAccessSession } from "./access-provider";
import { DashboardSummary } from "./dashboard-summary";
import {
  ListFilters,
  OperationalList,
  type OperationalRecord,
} from "./operational-list";
import { ReadState, useProtectedRead } from "./read-state";

const titles: Record<View, string> = {
  dashboard: "Operational dashboard",
  appointments: "Appointments",
  repairs: "Repairs",
  parts: "Parts inventory",
  invoices: "Invoices",
};

export function OperationalApp({ view }: { view: View }) {
  const session = useAccessSession();
  const params = useSearchParams();
  const [revision, refresh] = useState(0);
  const path = `/api/${view}${view === "dashboard" ? "" : `?${params}`}`;
  const result = useProtectedRead<Dashboard | Page<OperationalRecord>>(
    path,
    session.authenticated,
    session.generation,
    revision,
    session.expire,
  );
  return (
    <>
      <nav
        aria-label="Operations"
        className="border-b border-slate-200 bg-white px-5 sm:px-8"
      >
        <div className="mx-auto flex max-w-7xl gap-1 overflow-x-auto">
          {(Object.keys(titles) as View[]).map((item) => (
            <Link
              key={item}
              href={`/${item}`}
              aria-current={item === view ? "page" : undefined}
              className={`whitespace-nowrap border-b-2 px-4 py-4 text-sm font-semibold ${item === view ? "border-teal-700 text-teal-800" : "border-transparent text-slate-500 hover:text-slate-900"}`}
            >
              {item === "dashboard" ? "Overview" : titles[item]}
            </Link>
          ))}
        </div>
      </nav>
      <main className="mx-auto max-w-7xl px-5 py-8 sm:px-8 sm:py-10">
        <div className="mb-7 flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="text-sm font-semibold uppercase tracking-wider text-teal-800">
              Service operations
            </p>
            <h1 className="mt-2 text-3xl font-bold tracking-tight">
              {titles[view]}
            </h1>
            <p className="mt-2 text-slate-600">
              {view === "dashboard"
                ? "Daily activity, repair workload, and inventory at a glance."
                : "Browse current records and narrow your view with filters."}
            </p>
          </div>
          {session.authenticated && (
            <button
              className="button-secondary"
              onClick={() => refresh((value) => value + 1)}
            >
              Refresh
            </button>
          )}
        </div>
        {view !== "dashboard" && <ListFilters view={view} />}
        {!session.authenticated || !result || result.error ? (
          <ReadState
            connected={session.authenticated}
            error={result?.error}
            retry={() => refresh((value) => value + 1)}
          />
        ) : view === "dashboard" ? (
          <DashboardSummary data={result.data as Dashboard} />
        ) : (
          <OperationalList
            view={view}
            data={result.data as Page<OperationalRecord>}
          />
        )}
      </main>
    </>
  );
}
