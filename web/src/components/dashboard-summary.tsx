import Link from "next/link";
import { dashboardLinks, listHref, type Dashboard, type StatusCount } from "@/lib/operational-contract";
import { formatAmount } from "@/lib/client-api";

function MetricCard({ label, value, detail, href, accent = false }: { label: string; value: string; detail: string; href: string; accent?: boolean }) {
  return <Link href={href} className={`metric-card ${accent ? "border-teal-700 bg-teal-800 text-white hover:bg-teal-900" : "border-slate-200 bg-white hover:border-teal-600"}`}>
    <h2 className={`text-sm font-semibold ${accent ? "text-teal-50" : "text-slate-600"}`}>{label}</h2>
    <p className="mt-5 break-words text-3xl font-bold tracking-tight tabular-nums">{value}</p>
    <p className={`mt-3 text-sm ${accent ? "text-teal-100" : "text-slate-500"}`}>{detail}</p>
    <span className={`mt-5 block text-sm font-semibold ${accent ? "text-white" : "text-teal-800"}`}>View records</span>
  </Link>;
}

function StatusBreakdown({ title, detail, statuses, href }: { title: string; detail: string; statuses: StatusCount[]; href: (status: string) => string }) {
  const maximum = Math.max(1, ...statuses.map((item) => item.count));
  return <section className="panel">
    <h2 className="text-lg font-semibold">{title}</h2>
    <p className="mt-1 text-sm text-slate-500">{detail}</p>
    {!statuses.some(item => item.count > 0) && <p className="py-4 text-slate-600">No records in this period.</p>}
    {statuses.length > 0 && <ul className="mt-5 space-y-2">
      {statuses.map(({ status, label, count }) => <li key={status}>
        <Link className="block rounded-lg px-2 py-3 hover:bg-slate-50" href={href(status)}>
          <div className="flex justify-between gap-3 text-sm"><span className="font-medium">{label ?? status}</span><span className="tabular-nums">{count.toLocaleString("en-US")}</span></div>
          <div aria-hidden="true" className="mt-2 h-1.5 rounded-full bg-slate-100"><div className="h-full rounded-full bg-teal-600" style={{ width: `${count / maximum * 100}%` }} /></div>
        </Link>
      </li>)}
    </ul>}
  </section>;
}

export function DashboardSummary({ data }: { data: Dashboard }) {
  const links = dashboardLinks(data.date);
  return <>
    <div className="mb-5 flex flex-wrap items-center justify-between gap-2">
      <p className="font-medium text-slate-600">Report day <time dateTime={data.date}>{data.date}</time> · {data.timeZone} calendar</p>
      <span className="rounded-full bg-teal-50 px-3 py-1 text-sm font-medium text-teal-800">Live service data</span>
    </div>
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
      <MetricCard label="Scheduled appointments" value={data.daily.appointmentsScheduled.toLocaleString("en-US")} detail="Scheduled for the report day · all statuses" href={links.appointments} />
      <MetricCard label="Daily repairs" value={data.daily.repairsDated.toLocaleString("en-US")} detail="Repair date falls on the report day" href={links.repairs} />
      <MetricCard label="Completed repairs" value={data.daily.repairsCompleted.toLocaleString("en-US")} detail="Completion date falls on the report day" href={links.completed} />
      <MetricCard label="Daily revenue" value={formatAmount(data.daily.revenue)} detail="Finalized invoice value · invoice date" href={links.revenue} accent />
      <MetricCard label="Low-inventory parts" value={data.lowInventoryParts.toLocaleString("en-US")} detail="Below minimum · includes inactive parts" href={links.inventory} />
    </div>
    <div className="mt-6 grid gap-6 lg:grid-cols-2">
      <StatusBreakdown title="Appointments by status" detail="Appointments scheduled for this report day" statuses={data.daily.appointmentsByStatus}
        href={(status) => listHref("appointments", { date: data.date, status })} />
      <StatusBreakdown title="Repair workload by status" detail="All recorded repairs · all dates" statuses={data.repairsByStatus}
        href={(status) => listHref("repairs", { status })} />
    </div>
    <section className="mt-6 rounded-xl border border-slate-200 bg-slate-100 p-5 text-sm leading-6 text-slate-600" aria-label="Metric definitions">
      <p><strong className="text-slate-800">Revenue definition.</strong> Sum of Invoice.TotalAmount for Finalized invoices whose InvoiceDate is {data.date}. Draft invoices are excluded. Finalization time does not select the day. This is invoiced value; the schema has no payment or currency fields.</p>
      <p className="mt-2">Appointment statuses describe the current state of appointments scheduled for {data.date}; Completed and Cancelled do not mean the transition happened that day. Repair workload shows current states across all dates. Daily activity compares stored dates and times with UTC calendar bounds. Scheduled times are shown as stored.</p>
      <p className="mt-2">Metrics share one read snapshot. Each drill-down page fetches current records in a separate snapshot, so counts and row positions may change as work progresses. Refresh to reconcile changed results.</p>
    </section>
  </>;
}
