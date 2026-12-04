import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const driver = vi.hoisted(() => ({ query: vi.fn(), end: vi.fn(), createPool: vi.fn() }));
vi.mock("mysql2/promise", () => ({ createPool: driver.createPool }));

import { closeDatabasePool, getDatabasePool } from "../src/lib/server/db";
import { dynamic, GET, runtime } from "../src/app/api/health/route";

beforeEach(() => {
  for (const name of ["MYSQL_HOST", "MYSQL_PORT", "MYSQL_SSL_CA", "MYSQL_POOL_SIZE"]) {
    vi.stubEnv(name, "");
  }
  vi.stubEnv("MYSQL_USER", "shop_service");
  vi.stubEnv("MYSQL_PASSWORD", "test-only-not-a-real-secret");
  vi.stubEnv("MYSQL_DATABASE", "vsm_dev_test");
  vi.stubEnv("MYSQL_SOCKET_PATH", "/tmp/explicit-test.sock");
  driver.createPool.mockReturnValue(driver);
  driver.query.mockResolvedValue([[{ ok: 1 }], []]);
  driver.end.mockResolvedValue(undefined);
});

afterEach(async () => {
  await closeDatabasePool();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

describe("MySQL pool and GET /api/health", () => {
  it("creates the pool lazily and reuses it", () => {
    expect(driver.createPool).not.toHaveBeenCalled();
    expect(getDatabasePool()).toBe(getDatabasePool());
    expect(driver.createPool).toHaveBeenCalledTimes(1);
  });

  it("runs a database query and returns an uncached minimal success response", async () => {
    const response = await GET();
    expect(runtime).toBe("nodejs");
    expect(dynamic).toBe("force-dynamic");
    expect(driver.query).toHaveBeenCalledWith({ sql: "SELECT 1 AS ok", timeout: 5000 });
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual({ status: "ok" });
  });

  it("accepts the integer string returned with bigNumberStrings enabled", async () => {
    driver.query.mockResolvedValueOnce([[{ ok: "1" }], []]);
    expect((await GET()).status).toBe(200);
  });

  it.each([0, "0", true, "01", "1.0", null])("rejects an unexpected probe scalar %s", async (ok) => {
    driver.query.mockResolvedValueOnce([[{ ok }], []]);
    expect((await GET()).status).toBe(503);
  });

  it.each(["ECONNREFUSED", "ER_ACCESS_DENIED_ERROR", "ETIMEDOUT", "POOL_CONNLIMIT"])(
    "returns sanitized 503 for %s without logging driver details",
    async (code) => {
      driver.query.mockRejectedValueOnce(Object.assign(
        new Error("sensitive-sentinel: SQL, credential, and internal security details"), { code },
      ));
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      const response = await GET();
      expect(response.status).toBe(503);
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      expect(await response.json()).toEqual({
        error: { code: "DATABASE_UNAVAILABLE", message: "Service temporarily unavailable." },
      });
      expect(log).not.toHaveBeenCalled();
    },
  );

  it("fails closed on missing configuration without opening a connection", async () => {
    vi.stubEnv("MYSQL_PASSWORD", "");
    const response = await GET();
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("MYSQL_PASSWORD");
    expect(driver.createPool).not.toHaveBeenCalled();
  });

  it("fails closed for an administrative login", async () => {
    vi.stubEnv("MYSQL_USER", "vsm_admin");
    expect((await GET()).status).toBe(503);
    expect(driver.createPool).not.toHaveBeenCalled();
  });

  it("does not report success for an unexpected probe result", async () => {
    driver.query.mockResolvedValueOnce([[], []]);
    expect((await GET()).status).toBe(503);
  });

  it("probes again after a transient failure", async () => {
    driver.query.mockRejectedValueOnce(new Error("connection lost"));
    expect((await GET()).status).toBe(503);
    expect((await GET()).status).toBe(200);
    expect(driver.query).toHaveBeenCalledTimes(2);
    expect(driver.createPool).toHaveBeenCalledTimes(1);
  });
});
