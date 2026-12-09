"use client";
import Link from "next/link";

import { useSearchParams } from "next/navigation";
import type { ScreenMetadata } from "@/lib/screen-contract";
import { useState } from "react";
import type { Dashboard, View } from "@/lib/operational-contract";
import { useAccessSession } from "./access-provider";
import { DashboardSummary } from "./dashboard-summary";
import {
  ListFilters,
  OperationalList,
} from "./operational-list";
import { ReadState, useProtectedRead } from "./read-state";

import { OperationsWorkspace, operationTitles as titles } from "./operations-nav";
import { AppointmentCreateLink } from "./appointment-create";
import { MaintenanceApp } from "./maintenance-app";
import { ResourceViews } from "./resource-views";
import { isWorkspaceResource, recordFieldsHref } from "@/lib/resource-navigation";
import { FilterForm } from "./filter-form";

export function OperationalApp({ view }: { view: View }) {
  const params = useSearchParams();
  const session = useAccessSession();
  if (isWorkspaceResource(view) && (params.get("view") === "records" || params.has("key") ||
    (session.authenticated && session.permissions && !session.permissions.resources?.includes(view) && session.permissions.maintenance?.[view]?.view))) {
    return <MaintenanceApp resource={view} path={`/${view}`}/>;
  }
  return <OperationalWorkView view={view}/>;
}

function OperationalWorkView({ view }: { view: View }) {
  const session = useAccessSession();
  const params = useSearchParams();
  const [revision, refresh] = useState(0);
  const dates = new URLSearchParams();
  for (const date of params.getAll("date")) dates.append("date", date);
  const dashboard = useProtectedRead<Dashboard>(`/api/dashboard${dates.size ? `?${dates}` : ""}`, session.authenticated && view === "dashboard", session.generation, revision, session.expire);
  const screen = useProtectedRead<ScreenMetadata>(`/api/metadata/screens?resource=${view}`, session.authenticated && view !== "dashboard", session.generation, revision, session.expire);
  const result = view === "dashboard" ? dashboard : screen;
  return (
    <OperationsWorkspace view={view}>
      <main className="mx-auto max-w-7xl px-5 py-8 sm:px-8 sm:py-10">
        <div className="mb-7 flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="text-sm font-semibold uppercase tracking-wider text-teal-800">
              Service operations
            </p>
            <h1 className="mt-2 text-3xl font-bold tracking-tight">
              {view === "dashboard" ? titles.dashboard : screen?.data?.listTitle ?? "Operations"}
            </h1>
            <p className="mt-2 text-slate-600">
              {view === "dashboard"
                ? "Daily activity, repair workload, and inventory at a glance."
                : screen?.data?.help ?? "Loading screen metadata…"}
            </p>
          </div>
          {session.authenticated && (
            <div className="flex flex-wrap gap-3">
            {view === "appointments" && <AppointmentCreateLink />}
            {view !== "dashboard" && view !== "appointments" && session.permissions?.maintenance?.[view]?.create && <Link className="button-primary" href={recordFieldsHref(view,"new")}>Create record</Link>}
            <button
              className="button-secondary"
              onClick={() => refresh((value) => value + 1)}
            >
              Refresh
            </button>
            </div>
          )}
        </div>
        <ResourceViews resource={view}/>
        {view !== "dashboard" && <ListFilters view={view} />}
        {!session.authenticated || !result || result.error ? (
          <ReadState
            connected={session.authenticated}
            error={result?.error}
            retry={() => refresh((value) => value + 1)}
          />
        ) : view === "dashboard" ? (
          <>
            <FilterForm key={`${session.generation}:${dashboard!.data!.date}:${revision}`} metadata={dashboard!.data!.filters}
              params={new URLSearchParams({ date: dashboard!.data!.date })} path="/dashboard" pagination={false} />
            <DashboardSummary data={dashboard!.data!} />
          </>
        ) : (
          <OperationalList
            view={view}
            key={`${session.generation}:${revision}:${params}`} screen={screen!.data!} onExpire={session.expire}
          />
        )}
      </main>
    </OperationsWorkspace>
  );
}
