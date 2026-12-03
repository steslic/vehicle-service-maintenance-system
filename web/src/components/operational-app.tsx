"use client";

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

import { OperationsNav, operationTitles as titles } from "./operations-nav";
import { AppointmentCreateLink } from "./appointment-create";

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
      <OperationsNav view={view} />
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
            <div className="flex flex-wrap gap-3">
            {view === "appointments" && <AppointmentCreateLink />}
            <button
              className="button-secondary"
              onClick={() => refresh((value) => value + 1)}
            >
              Refresh
            </button>
            </div>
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
