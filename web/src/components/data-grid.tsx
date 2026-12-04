"use client";

import { ViewportGrid } from "./viewport-grid";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import type { Page } from "@/lib/operational-contract";
import { defaultGridSort, gridHref, gridSortKeys, type GridResource } from "@/lib/grid-contract";

const noop = () => {};
export type GridColumn<T> = { key: string; label: string; render: (record: T) => ReactNode };
/** Shared server-paginated grid. Changing a sort/page size resets the page. */
export function DataGrid<T>({ resource, path, params, data, columns, rowKey, onExpire }: {
  resource: GridResource; path: string; params: URLSearchParams; data?: Page<T>; onExpire?: () => void; columns: GridColumn<T>[]; rowKey: (record: T) => string | number;
}) {
  const router = useRouter();
  if (!data) return <ViewportGrid resource={resource} path={path} params={params} columns={columns} rowKey={rowKey} onExpire={onExpire ?? noop} />;
  const last = Math.max(1, Math.ceil(data.total / data.pageSize));
  const active = params.get("sort") ?? defaultGridSort[resource].key;
  const direction = params.get("direction") ?? (params.has("sort") ? "asc" : defaultGridSort[resource].direction);
  const pageHref = (page: number) => gridHref(path, params, { page: String(page), pageSize: String(data.pageSize) });
  const sizes = [...new Set([10, 25, 50, 100, data.pageSize])].sort((a, b) => a - b);
  return <section className="overflow-hidden rounded-xl border border-slate-200 bg-white" aria-label={`${resource} results`}>
    <div className="border-b border-slate-200 px-5 py-4 text-sm font-medium" role="status">{data.total.toLocaleString("en-US")} matching records</div>
    {data.records.length ? <div className="overflow-x-auto"><table className="w-full text-left text-sm">
      <caption className="sr-only">Filtered {resource}, page {data.page}</caption>
      <thead className="bg-slate-50 text-slate-600"><tr>{columns.map(column => {
        const sortable = (gridSortKeys[resource] as readonly string[]).includes(column.key);
        return <th key={column.key} scope="col" aria-sort={sortable ? active === column.key ? direction === "asc" ? "ascending" : "descending" : "none" : undefined} className="whitespace-nowrap px-5 py-3 font-semibold">
          {sortable ? <Link className="hover:text-teal-800 hover:underline" href={gridHref(path, params, { sort: column.key, direction: active === column.key && direction === "asc" ? "desc" : "asc", page: "1" })}
            aria-label={`Sort by ${column.label}`}>{column.label}{active === column.key ? direction === "asc" ? " ↑" : " ↓" : ""}</Link> : column.label}
        </th>;
      })}</tr></thead>
      <tbody className="divide-y divide-slate-100">{data.records.map(record => <tr key={rowKey(record)} className="align-top hover:bg-slate-50">
        {columns.map(column => <td className="px-5 py-4" key={column.key}>{column.render(record)}</td>)}
      </tr>)}</tbody>
    </table></div> : <div className="px-5 py-12 text-center"><h2 className="font-semibold">No records on this page</h2>
      <p className="mt-2 text-slate-500">Change your filters or return to the first page.</p><Link className="button-secondary mt-4" href={pageHref(1)}>First page</Link></div>}
    <nav aria-label="Results pagination" className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-5 py-4 text-sm">
      <p>Page {data.page} of {last} · {data.pageSize} per page</p>
      <label className="flex items-center gap-2">Rows per page<select className="field" value={data.pageSize} onChange={event => router.push(gridHref(path, params, { pageSize: event.target.value, page: "1" }))}>
        {sizes.map(size => <option value={size} key={size}>{size}</option>)}
      </select></label>
      <div className="flex gap-2">{data.page > 1 ? <Link className="button-secondary" href={pageHref(data.page - 1)}>Previous</Link> : <span className="button-secondary opacity-40" aria-disabled="true">Previous</span>}
        {data.page < last ? <Link className="button-secondary" href={pageHref(data.page + 1)}>Next</Link> : <span className="button-secondary opacity-40" aria-disabled="true">Next</span>}</div>
    </nav>
  </section>;
}
