"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { GridColumn } from "./data-grid";
import type { Page } from "@/lib/operational-contract";
import { defaultGridSort, gridHref, gridSortKeys, type GridResource } from "@/lib/grid-contract";
import { fetchRead, ReadError } from "@/lib/client-api";
import { bookmarkedGridOffset, GridWindow, CursorGridWindow, type CursorPage, viewportBatchSize, GRID_ROW_ESTIMATE, GRID_OVERSCAN } from "@/lib/grid-window";
import { ReadState } from "./read-state";

/** One measured viewport for operational, audit and history grids. Only nearby
 * API pages are loaded; scroll extent is represented by virtual row positions. */
export function ViewportGrid<T>({ resource, path, params, navigationParams = params, columns, rowKey, onExpire, cursor = false, endpoint, sortKeys }: {
  resource: GridResource | "audit-trail" | "maintenance"; endpoint?: string; sortKeys?: readonly string[]; cursor?: boolean; path: string; params: URLSearchParams; navigationParams?: URLSearchParams; columns: GridColumn<T>[];
  rowKey: (record: T) => string | number; onExpire: () => void;
}) {
  const parent = useRef<HTMLDivElement>(null); const [height, setHeight] = useState(0); const [, render] = useState(0);
  const identity = useRef(rowKey); identity.current = rowKey;
  const encoded = params.toString();
  const anchor = useMemo(() => { try { return { offset: cursor ? 0 : bookmarkedGridOffset(new URLSearchParams(encoded)) }; } catch (error) { return {offset: 0, error: error as ReadError}; } }, [encoded, cursor]);
  const position = useRef({index: anchor.offset, cursor: params.get("beforeEventId")});
  const aligned = useRef<object | null>(null);
  const batch = viewportBatchSize(height);
  const cache = useMemo(() => {
    const changed = () => render(value => value + 1);
    if (cursor) { position.current.index = 0; return new CursorGridWindow<T>(batch, position.current.cursor, async (boundary,pageSize,signal) => {
      const query=new URLSearchParams(encoded); query.set("pageSize",String(pageSize));
      if (boundary === null) query.delete("beforeEventId"); else query.set("beforeEventId",boundary);
      return fetchRead<CursorPage<T>>(`${endpoint ?? `/api/${resource}`}?${query}`,signal);
    }, changed,onExpire); }
    return new GridWindow<T>(batch, async (page,pageSize,signal) => {
      const query=new URLSearchParams(encoded);query.set("page",String(page));query.set("pageSize",String(pageSize));
      return fetchRead<Page<T>>(`${endpoint ?? `/api/${resource}`}?${query}`,signal);
    },changed,onExpire,record => identity.current(record));
  }, [batch, encoded, resource, onExpire, cursor, endpoint]);
  useEffect(() => { cache.activate(); return () => cache.dispose(); }, [cache]);
  useEffect(() => {
    const element = parent.current; if (!element) return;
    const measure = () => setHeight(element.getBoundingClientRect().height || Math.min(640, Math.max(256, window.innerHeight * .65)));
    measure(); const observer = new ResizeObserver(measure); observer.observe(element); return () => observer.disconnect();
  }, []);
  const count = cache instanceof CursorGridWindow ? cache.extent : cache.total ?? position.current.index + batch;
  const virtualizer = useVirtualizer<HTMLDivElement, HTMLTableRowElement>({
    count, getScrollElement: () => parent.current, estimateSize: () => GRID_ROW_ESTIMATE,
    overscan: GRID_OVERSCAN, enabled: height > 0, initialOffset: position.current.index * GRID_ROW_ESTIMATE,
    useFlushSync: false,
    observeElementRect: (instance, callback) => {
      const element = instance.scrollElement; if (!element) return;
      const measure = () => { const rect = element.getBoundingClientRect(); callback({width: rect.width || window.innerWidth, height: rect.height || Math.min(640, Math.max(256, window.innerHeight * .65))}); };
      measure(); const observer = new ResizeObserver(measure); observer.observe(element); return () => observer.disconnect();
    },
    measureElement: (element, entry) => Math.max(GRID_ROW_ESTIMATE, entry?.borderBoxSize[0]?.blockSize ?? element.getBoundingClientRect().height),
  });
  const virtualRows = virtualizer.getVirtualItems();
  const starting = aligned.current !== cache;
  const first = virtualRows[0]?.index ?? anchor.offset;
  const last = virtualRows.at(-1)?.index ?? anchor.offset + batch - 1;
  useEffect(() => {
    if (height > 0 && starting && !anchor.error) { virtualizer.scrollToIndex(position.current.index, {align: "start"}); aligned.current = cache; }
  }, [cache, height, starting, virtualizer, anchor.error]);
  useEffect(() => {
    if (height > 0 && !anchor.error) cache.ensure(starting ? position.current.index : first, starting ? position.current.index + batch - 1 : last);
  }, [cache, first, last, height, anchor.error, starting, batch]);
  const error = anchor.error ?? cache.error;
  const sorting = resource === "audit-trail" ? null : resource === "maintenance" ? {key:sortKeys?.[0],direction:"asc"} : defaultGridSort[resource];
  const active = params.get("sort") ?? sorting?.key;
  const direction = params.get("direction") ?? (params.has("sort") ? "asc" : sorting?.direction);
  const totalPages = cache.total === undefined ? 1 : Math.max(1, Math.ceil(cache.total / batch));
  // A short final batch cannot align at the top of a full-height viewport:
  // the browser clamps scrolling to the bottom and shows preceding rows too.
  const knownEnd = cache instanceof CursorGridWindow ? cache.isComplete ? cache.extent : undefined : cache.total;
  const reachedEnd = knownEnd !== undefined && virtualizer.range?.endIndex === knownEnd - 1;
  const page = reachedEnd ? Math.max(1, Math.ceil(knownEnd / batch)) : Math.floor((virtualizer.range?.startIndex ?? first) / batch) + 1;
  const outOfRange = cache instanceof CursorGridWindow ? cache.extent === 0 : cache.total !== undefined && anchor.offset >= cache.total;
  const newest = new URLSearchParams(navigationParams); newest.delete("beforeEventId");
  const firstPage = cursor ? gridHref(path,newest,{pageSize:String(batch)}) : gridHref(path,navigationParams,{page:"1",pageSize:String(batch)});
  const cursorHref = (index: number) => {
    const query=new URLSearchParams(navigationParams); const boundary=cache instanceof CursorGridWindow ? cache.cursorFor(index) : undefined;
    if (boundary) query.set("beforeEventId",boundary); else query.delete("beforeEventId"); query.set("pageSize",String(batch)); return `${path}?${query}`;
  };
  const templates = `repeat(${columns.length}, minmax(144px, 1fr))`;
  return <section className="overflow-hidden rounded-xl border border-slate-200 bg-white" aria-label={`${resource} results`}>
    <div className="border-b border-slate-200 px-5 py-4 text-sm font-medium" role="status">
      {error ? "Records unavailable" : cursor ? "Temporal events load on demand · newest EventID first" : cache.total === undefined ? "Loading records for this viewport…" : `${cache.total.toLocaleString("en-US")} matching records`}
    </div>
    {error && <ReadState connected error={error} retry={() => { cache.retry(); cache.ensure(first, last); }} />}
    {outOfRange && !error && <div className="px-5 py-12 text-center"><h2 className="font-semibold">No records on this page</h2><Link className="button-secondary mt-4" href={firstPage}>First page</Link></div>}
    <div ref={parent} className="overflow-auto overscroll-contain" data-grid-viewport={resource} tabIndex={0}
      onScroll={() => {
        const index = virtualizer.getVirtualItemForOffset(parent.current?.scrollTop ?? 0)?.index ?? 0;
        if (cache instanceof CursorGridWindow) { const boundary = cache.cursorFor(Math.floor(index / batch)); if (boundary !== undefined) position.current.cursor = boundary; }
        else position.current.index = index;
      }}
      aria-label={`Scroll ${resource} records`} style={{height: "min(65vh, 640px)", minHeight: 256, overflowAnchor: "none", display: error || outOfRange ? "none" : undefined}}>
      <table className="text-left text-sm" style={{display: "grid", minWidth: columns.length * 144, width: "100%"}}
        aria-rowcount={cache.total === undefined ? -1 : cache.total + 1} aria-busy={cache.pending.size > 0}>
        <caption className="sr-only">Filtered {resource}; viewport loading</caption>
        <thead className="sticky top-0 z-10 bg-slate-50 text-slate-600" style={{display: "grid"}}><tr style={{display: "grid", gridTemplateColumns: templates}}>{columns.map(column => {
          const sortable = resource !== "audit-trail" && (sortKeys ?? (resource === "maintenance" ? [] : gridSortKeys[resource]) as readonly string[]).includes(column.key);
          return <th key={column.key} scope="col" className="px-5 py-3 font-semibold" aria-sort={sortable ? active === column.key ? direction === "asc" ? "ascending" : "descending" : "none" : undefined}>
            {sortable ? <Link className="hover:text-teal-800 hover:underline" href={gridHref(path, navigationParams, {sort: column.key, direction: active === column.key && direction === "asc" ? "desc" : "asc", page: "1"})}>{column.label}{active === column.key ? direction === "asc" ? " ↑" : " ↓" : ""}</Link> : column.label}
          </th>;
        })}</tr></thead>
        <tbody style={{display: "grid", height: virtualizer.getTotalSize(), position: "relative"}}>{virtualRows.map(item => {
          const row = error ? undefined : cache.record(item.index);
          return <tr key={row === undefined ? `pending-${item.index}` : `${rowKey(row)}:${item.index}`} ref={virtualizer.measureElement} data-index={item.index}
            aria-rowindex={item.index + 2} className="border-t border-slate-100 bg-white align-top hover:bg-slate-50"
            style={{display: "grid", gridTemplateColumns: templates, position: "absolute", top: 0, left: 0, width: "100%", minHeight: GRID_ROW_ESTIMATE, transform: `translateY(${item.start}px)`}}>
            {columns.map(column => <td className="break-words px-5 py-4" key={column.key}>{row === undefined ? <span className="animate-pulse text-slate-400">Loading…</span> : column.render(row)}</td>)}
          </tr>;
        })}</tbody>
      </table>
    </div>
    <nav aria-label="Results pagination" className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-5 py-4 text-sm">
      <p>Viewport batches of {batch} rows · {cursor ? `Event batch ${page}` : `Page ${page} of ${totalPages}`}</p>
      <div className="flex gap-2">{cursor && <Link className="button-secondary" href={firstPage}>Newest events</Link>}
        {!error && page > 1 ? <Link className="button-secondary" href={cursor ? cursorHref(page-2) : gridHref(path,navigationParams,{page:String(page-1),pageSize:String(batch)})}>Previous</Link> : <span className="button-secondary opacity-40" aria-disabled="true">Previous</span>}
        {!error && (cache instanceof CursorGridWindow ? cache.cursorFor(page) !== undefined : page < totalPages) ? <Link className="button-secondary" href={cursor ? cursorHref(page) : gridHref(path,navigationParams,{page:String(page+1),pageSize:String(batch)})}>{cursor ? "Older events" : "Next"}</Link> : <span className="button-secondary opacity-40" aria-disabled="true">{cursor ? "Older events" : "Next"}</span>}</div>
      <p className="w-full text-slate-500">Scroll or use the page links. Rows load in small batches; at most three batches are retained.</p>
    </nav>
  </section>;
}
