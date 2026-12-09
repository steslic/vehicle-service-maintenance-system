import {describe,expect,it,vi} from "vitest";
import {GridWindow,CursorGridWindow,viewportBatchSize,bookmarkedGridOffset,GRID_CACHE_PAGES} from "../src/lib/grid-window";
import {ReadError} from "../src/lib/client-api";
const settle=()=>new Promise(resolve=>setTimeout(resolve,0));
const page=(number:number,size=10,total=10000)=>({page:number,pageSize:size,total,records:Array.from({length:Math.min(size,Math.max(0,total-(number-1)*size))},(_,index)=>({id:(number-1)*size+index}))});
describe("bounded viewport page loading",()=>{
  it("sizes requests for the viewport and validates bookmarked offsets",()=>{
    expect(viewportBatchSize(320)).toBe(9);expect(viewportBatchSize(640)).toBe(14);expect(viewportBatchSize(100000)).toBe(100);
    expect(bookmarkedGridOffset(new URLSearchParams("page=3&pageSize=25"))).toBe(50);
    for(const query of ["page=0","page=1&page=2","pageSize=101","page=1e2","page=999999999999999999999"])expect(()=>bookmarkedGridOffset(new URLSearchParams(query))).toThrow();
  });
  it("jumps directly to the visible offset, deduplicates in-flight reads and never traverses intermediate pages",async()=>{
    const load=vi.fn(async(number:number,size:number)=>page(number,size));const cache=new GridWindow(10,load,vi.fn(),vi.fn());
    cache.ensure(1000,1012);cache.ensure(1000,1012);await settle();
    expect(load.mock.calls.map(call=>call[0])).toEqual([101,102]);expect(cache.record(1000)).toEqual({id:1000});cache.dispose();
  });
  it("retains at most three pages and refetches evicted data",async()=>{
    const load=vi.fn(async(number:number,size:number)=>page(number,size));const cache=new GridWindow(10,load,vi.fn(),vi.fn());
    for(let index=0;index<9;index++){cache.ensure(index*10,index*10+2);await settle();expect(cache.pages.size).toBeLessThanOrEqual(GRID_CACHE_PAGES);}
    expect(cache.record(0)).toBeUndefined();cache.ensure(0,2);await settle();expect(load.mock.calls.filter(call=>call[0]===1)).toHaveLength(2);cache.dispose();
  });
  it("aborts obsolete requests and discards late responses",async()=>{
    let resolve!:(value:ReturnType<typeof page>)=>void;
    const load=vi.fn((number:number,size:number,signal:AbortSignal)=>number===1?new Promise<ReturnType<typeof page>>(done=>{resolve=done;}):Promise.resolve(page(number,size)));
    const cache=new GridWindow(10,load,vi.fn(),vi.fn());cache.ensure(0,2);cache.ensure(500,502);await settle();
    expect(load.mock.calls[0][2].aborted).toBe(true);resolve(page(1));await settle();expect(cache.pages.has(0)).toBe(false);expect(cache.record(500)).toEqual({id:500});cache.dispose();
  });
  it.each([401,403,503])("clears cached records and totals on %i and does not automatically retry",async status=>{
    const expired=vi.fn();const load=vi.fn().mockResolvedValueOnce(page(1)).mockRejectedValueOnce(new ReadError(status,"FORBIDDEN"));
    const cache=new GridWindow(10,load,vi.fn(),expired);cache.ensure(0,1);await settle();cache.ensure(10,11);await settle();
    expect(cache.pages.size).toBe(0);expect(cache.total).toBeUndefined();expect(cache.error?.status).toBe(status);cache.ensure(20,22);expect(load).toHaveBeenCalledTimes(2);expect(expired).toHaveBeenCalledTimes(status===401?1:0);cache.dispose();
  });
  it("rejects oversized or mismatched page responses",async()=>{
    const cache=new GridWindow(10,async()=>page(1,100),vi.fn(),vi.fn());cache.ensure(0,1);await settle();expect(cache.error?.code).toBe("INVALID_GRID_RESPONSE");expect(cache.pages.size).toBe(0);cache.dispose();
  });
  it("discards pages from an earlier result count and supports React strict-mode cleanup",async()=>{
    let total=100;const load=vi.fn(async(number:number,size:number)=>page(number,size,total));const cache=new GridWindow(10,load,vi.fn(),vi.fn());
    cache.ensure(0,1);await settle();total=99;cache.ensure(10,11);await settle();expect(cache.pages.has(0)).toBe(false);expect(cache.total).toBe(99);
    cache.dispose();cache.activate();cache.ensure(0,1);await settle();expect(cache.record(0)).toEqual({id:0});cache.dispose();
  });
  it("clears overlapping cached records after a same-count reorder and reloads on retry",async()=>{
    let moved=true;
    const load=vi.fn(async(number:number,size:number)=>{
      const result=page(number,size,100);
      if(number===2&&moved)result.records[0]={id:0};
      return result;
    });
    const cache=new GridWindow(10,load,vi.fn(),vi.fn(),record=>record.id);
    cache.ensure(0,1);await settle();cache.ensure(8,12);await settle();
    expect(cache.error?.code).toBe("GRID_RESULTS_CHANGED");
    expect(cache.error?.message).toContain("Records moved between pages");
    expect(cache.pages.size).toBe(0);expect(cache.total).toBeUndefined();
    moved=false;cache.retry();cache.ensure(8,12);await settle();
    expect(cache.error).toBeUndefined();expect(cache.record(9)).toEqual({id:9});expect(cache.record(10)).toEqual({id:10});cache.dispose();
  });
});
describe("bounded cursor viewport loading",()=>{
  it("preserves EventID cursors, has no fabricated total and only loads the next cursor at the viewport edge",async()=>{
    const load=vi.fn(async(cursor:string|null,size:number)=>({records:Array.from({length:size},(_,id)=>({id})),pageSize:size,nextBeforeEventId:String(BigInt(cursor??"10000")-BigInt(size))}));
    const cache=new CursorGridWindow(10,null,load,vi.fn(),vi.fn());cache.ensure(0,0);await settle();
    expect(cache.total).toBeUndefined();expect(cache.extent).toBe(11);expect(load).toHaveBeenCalledTimes(1);
    cache.ensure(8,10);await settle();expect(load.mock.calls[1][0]).toBe("9990");expect(cache.extent).toBe(21);
    cache.ensure(1000,1001);await settle();expect(load).toHaveBeenCalledTimes(2);cache.dispose();
  });
  it("evicts record pages while preserving cursor boundaries for backward reads",async()=>{
    const load=vi.fn(async(cursor:string|null,size:number)=>({records:Array.from({length:size},(_,id)=>({id})),pageSize:size,nextBeforeEventId:String(BigInt(cursor??"10000")-BigInt(size))}));
    const cache=new CursorGridWindow(10,null,load,vi.fn(),vi.fn());
    for(let index=0;index<7;index++){cache.ensure(index*10,index*10);await settle();expect(cache.pages.size).toBeLessThanOrEqual(3);}
    expect(cache.record(0)).toBeUndefined();cache.ensure(0,1);await settle();expect(load.mock.calls.filter(call=>call[0]===null)).toHaveLength(2);cache.dispose();
  });
  it("handles a terminal empty page and rejects non-decreasing cursor responses",async()=>{
    const empty=new CursorGridWindow(10,null,async()=>({records:[],pageSize:10,nextBeforeEventId:null}),vi.fn(),vi.fn());empty.ensure(0,0);await settle();expect(empty.extent).toBe(0);empty.dispose();
    const invalid=new CursorGridWindow(10,"20",async()=>({records:Array.from({length:10},()=>({})),pageSize:10,nextBeforeEventId:"21"}),vi.fn(),vi.fn());invalid.ensure(0,0);await settle();expect(invalid.error?.code).toBe("INVALID_GRID_RESPONSE");invalid.dispose();
  });
  it("invalidates later pages when a refetched cursor boundary changes",async()=>{
    let start="10000";
    const load=vi.fn(async(cursor:string|null,size:number)=>({records:Array.from({length:size},(_,id)=>({id})),pageSize:size,nextBeforeEventId:String(BigInt(cursor??start)-BigInt(size))}));
    const cache=new CursorGridWindow(10,null,load,vi.fn(),vi.fn());
    for(let index=0;index<5;index++){cache.ensure(index*10,index*10);await settle();}
    expect(cache.pages.has(0)).toBe(false);expect(cache.cursorFor(4)).toBe("9960");
    start="11000";cache.ensure(0,1);await settle();
    expect(cache.pages.size).toBe(1);expect(cache.cursorFor(1)).toBe("10990");expect(cache.cursorFor(2)).toBeUndefined();expect(cache.extent).toBe(11);
    cache.ensure(10,11);await settle();expect(load.mock.calls.at(-1)?.[0]).toBe("10990");cache.dispose();
  });
});
