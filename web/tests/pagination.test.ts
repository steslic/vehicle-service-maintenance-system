import { describe, expect, it } from "vitest";
import { ApiError } from "../src/lib/server/api-errors";
import { parsePagination } from "../src/lib/server/pagination";
import { safeCount } from "../src/lib/server/read-snapshot";

describe("pagination", () => {
  it("defaults to the first page of 25", () => {
    expect(parsePagination(new URLSearchParams())).toEqual({ page: 1, pageSize: 25, offset: 0 });
  });

  it.each([
    ["page=1&pageSize=1", 1, 1, 0],
    ["page=3&pageSize=100", 3, 100, 200],
    ["page=2", 2, 25, 25],
  ])("computes MySQL bounds for %s", (query, page, pageSize, offset) => {
    expect(parsePagination(new URLSearchParams(query))).toEqual({ page, pageSize, offset });
  });

  it.each([
    "page=0", "page=-1", "page=1.5", "page=1e2", "page=abc", "page=", "page=%201",
    "page=01", "page=1%20OR%201=1", "page=1&page=2", "page=9007199254740992",
    "pageSize=0", "pageSize=-1", "pageSize=101", "pageSize=25.5", "pageSize=25junk",
    "pageSize=", "pageSize=10&pageSize=10", "page=9007199254740991&pageSize=100",
  ])("rejects invalid or unsafe query %s", (query) => {
    try {
      parsePagination(new URLSearchParams(query));
      expect.fail("Expected pagination rejection");
    } catch (error) {
      expect(error).toBeInstanceOf(ApiError);
      expect(error).toMatchObject({ status: 400, code: "INVALID_PAGINATION" });
    }
  });
});

describe("database aggregate conversion", () => {
  it("converts exact nonnegative MySQL counts", () => {
    expect(safeCount("42")).toBe(42);
    expect(safeCount(0)).toBe(0);
    expect(safeCount("9007199254740991")).toBe(Number.MAX_SAFE_INTEGER);
  });

  it.each(["9007199254740992", "-1", "1.5", "oops", "", Infinity, -1])(
    "rejects lossy or invalid aggregate %s", (value) => expect(() => safeCount(value)).toThrow(),
  );
});
