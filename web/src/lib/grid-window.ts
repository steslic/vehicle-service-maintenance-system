import { ReadError } from "./client-api";
import type { Page } from "./operational-contract";

export const GRID_ROW_ESTIMATE = 64;
export const GRID_OVERSCAN = 2;
export const GRID_CACHE_PAGES = 3;
export function viewportBatchSize(height: number) { return Math.max(4, Math.min(100, Math.ceil(Math.max(1, height - 48) / GRID_ROW_ESTIMATE) + 2 * GRID_OVERSCAN)); }
export function bookmarkedGridOffset(params: URLSearchParams) {
  const read = (key: string, fallback: number) => {
    const values = params.getAll(key); if (!values.length) return fallback;
    if (values.length !== 1 || !/^[1-9]\d*$/.test(values[0]) || !Number.isSafeInteger(Number(values[0]))) throw new ReadError(400, "INVALID_PAGINATION");
    return Number(values[0]);
  };
  const page = read("page", 1); const size = read("pageSize", 25); const offset = (page - 1) * size;
  if (size > 100 || !Number.isSafeInteger(offset)) throw new ReadError(400, "INVALID_PAGINATION");
  return offset;
}

/** Read-only range cache. At most three bounded pages and three requests are
 * retained; moving a long way never walks through intervening offsets. */
export class GridWindow<T> {
  readonly pages = new Map<number, Page<T>>();
  readonly pending = new Map<number, AbortController>();
  total: number | undefined;
  error: ReadError | undefined;
  private alive = true;
  private needed = new Set<number>();
  constructor(readonly pageSize: number, private readonly load: (page: number, pageSize: number, signal: AbortSignal) => Promise<Page<T>>,
    private readonly changed: () => void, private readonly expired: () => void,
    private readonly rowKey?: (record: T) => string | number) {}
  record(index: number): T | undefined { return this.pages.get(Math.floor(index / this.pageSize))?.records[index % this.pageSize]; }
  ensure(firstIndex: number, lastIndex: number) {
    if (!this.alive || this.error) return;
    const first = Math.max(0, Math.floor(firstIndex / this.pageSize));
    const last = Math.min(first + GRID_CACHE_PAGES - 1, Math.floor(Math.max(firstIndex, lastIndex) / this.pageSize));
    this.needed = new Set(Array.from({length: last - first + 1}, (_, index) => first + index));
    for (const [index, controller] of this.pending) if (!this.needed.has(index)) { controller.abort(); this.pending.delete(index); }
    for (const index of this.needed) if (!this.pages.has(index) && !this.pending.has(index)) void this.request(index);
    this.trim();
  }
  private trim() {
    while (this.pages.size > GRID_CACHE_PAGES) {
      const candidate = [...this.pages.keys()].find(index => !this.needed.has(index)) ?? this.pages.keys().next().value;
      if (candidate === undefined) break; this.pages.delete(candidate);
    }
  }
  private async request(index: number) {
    const controller = new AbortController(); this.pending.set(index, controller); this.changed();
    try {
      const response = await this.load(index + 1, this.pageSize, controller.signal);
      if (!this.alive || controller.signal.aborted) return;
      if (response.page !== index + 1 || response.pageSize !== this.pageSize || !Number.isSafeInteger(response.total) || response.total < 0
          || !Array.isArray(response.records) || response.records.length > this.pageSize) throw new ReadError(503, "INVALID_GRID_RESPONSE");
      // Changed totals imply a new live result set, so do not combine old pages.
      if (this.total !== undefined && response.total !== this.total) this.pages.clear();
      // A concurrent edit can move rows across offsets without changing total.
      // Stop and reload rather than display one record at two cached positions.
      if (this.rowKey) {
        const keys = new Set(response.records.map(this.rowKey));
        if (keys.size !== response.records.length || [...this.pages].some(([page, cached]) =>
          page !== index && cached.records.some(record => keys.has(this.rowKey!(record))))) {
          throw new ReadError(409, "GRID_RESULTS_CHANGED");
        }
      }
      this.total = response.total;
      this.pages.delete(index); this.pages.set(index, response); this.trim();
    } catch (error) {
      if (!this.alive || controller.signal.aborted) return;
      this.error = error instanceof ReadError ? error : new ReadError(503, "DATABASE_UNAVAILABLE");
      this.pages.clear(); this.total = undefined;
      for (const pending of this.pending.values()) pending.abort(); this.pending.clear();
      if (this.error.status === 401) this.expired();
    } finally {
      if (this.pending.get(index) === controller) this.pending.delete(index);
      if (this.alive) this.changed();
    }
  }
  retry() { this.error = undefined; this.pages.clear(); this.total = undefined; this.changed(); }
  activate() { this.alive = true; }
  dispose() { this.alive = false; for (const pending of this.pending.values()) pending.abort(); this.pending.clear(); this.pages.clear(); this.total = undefined; }
}

export type CursorPage<T> = { records: T[]; pageSize: number; nextBeforeEventId: string | null };
/** Cursor readers have no grand total. Keep only cursor boundaries plus three
 * record pages; reaching the known edge fetches one further protected cursor. */
export class CursorGridWindow<T> {
  readonly pages = new Map<number, CursorPage<T>>();
  readonly pending = new Map<number, AbortController>();
  readonly total = undefined;
  error: ReadError | undefined;
  private alive = true;
  private end: number | undefined;
  private lastKnownPage = 0;
  private cursors = new Map<number, string | null>();
  private needed = new Set<number>();
  constructor(readonly pageSize: number, private readonly initialCursor: string | null,
    private readonly load: (cursor: string | null, pageSize: number, signal: AbortSignal) => Promise<CursorPage<T>>,
    private readonly changed: () => void, private readonly expired: () => void) { this.cursors.set(0, initialCursor); }
  get extent() { return this.end ?? this.lastKnownPage * this.pageSize + 1; }
  get isComplete() { return this.end !== undefined; }
  cursorFor(page: number) { return this.cursors.get(page); }
  record(index: number) { return this.pages.get(Math.floor(index / this.pageSize))?.records[index % this.pageSize]; }
  ensure(firstIndex: number, lastIndex: number) {
    if (!this.alive || this.error) return;
    const first = Math.max(0, Math.floor(firstIndex / this.pageSize));
    const last = Math.min(first + GRID_CACHE_PAGES - 1, Math.floor(Math.max(firstIndex, lastIndex) / this.pageSize));
    this.needed = new Set(Array.from({length:last-first+1},(_,index)=>first+index));
    for (const [index, controller] of this.pending) if (!this.needed.has(index)) { controller.abort(); this.pending.delete(index); }
    for (const index of this.needed) if (this.cursors.has(index) && !this.pages.has(index) && !this.pending.has(index)) void this.request(index);
    this.trim();
  }
  private trim() {
    while (this.pages.size > GRID_CACHE_PAGES) {
      const index = [...this.pages.keys()].find(index => !this.needed.has(index)) ?? this.pages.keys().next().value;
      if (index === undefined) break; this.pages.delete(index);
    }
  }
  private async request(index: number) {
    const controller = new AbortController(); this.pending.set(index, controller); this.changed();
    const cursor = this.cursors.get(index)!;
    try {
      const response = await this.load(cursor, this.pageSize, controller.signal);
      if (!this.alive || controller.signal.aborted) return;
      const next = response.nextBeforeEventId;
      if (response.pageSize !== this.pageSize || !Array.isArray(response.records) || response.records.length > this.pageSize
          || next !== null && (typeof next !== "string" || !/^[1-9]\d{0,19}$/.test(next) || response.records.length !== this.pageSize
            || cursor !== null && (!/^[1-9]\d{0,19}$/.test(cursor) || BigInt(next) >= BigInt(cursor)))) throw new ReadError(503, "INVALID_GRID_RESPONSE");
      // A refetched leading page may contain newly recorded events. Never mix
      // its new boundary with cached pages from the previous cursor chain.
      if (next === null || this.cursors.has(index + 1) && this.cursors.get(index + 1) !== next) this.truncateAfter(index);
      this.pages.delete(index); this.pages.set(index,response);
      if (next === null) this.end = index * this.pageSize + response.records.length;
      else { this.cursors.set(index + 1,next); this.lastKnownPage = Math.max(this.lastKnownPage,index + 1); }
      this.trim();
    } catch (error) {
      if (!this.alive || controller.signal.aborted) return;
      this.error = error instanceof ReadError ? error : new ReadError(503,"DATABASE_UNAVAILABLE");
      this.clear(); if (this.error.status === 401) this.expired();
    } finally {
      if (this.pending.get(index) === controller) this.pending.delete(index);
      if (this.alive) this.changed();
    }
  }
  private truncateAfter(index: number) {
    for (const key of this.pages.keys()) if (key > index) this.pages.delete(key);
    for (const key of this.cursors.keys()) if (key > index) this.cursors.delete(key);
    for (const [key,controller] of this.pending) if (key > index) { controller.abort(); this.pending.delete(key); }
    this.lastKnownPage=index; this.end=undefined;
  }
  private clear() { for (const controller of this.pending.values()) controller.abort(); this.pending.clear(); this.pages.clear(); this.cursors.clear(); this.cursors.set(0,this.initialCursor); this.end=undefined; this.lastKnownPage=0; }
  retry() { this.error=undefined; this.clear(); this.changed(); }
  activate() { this.alive=true; }
  dispose() { this.alive=false; this.clear(); }
}
