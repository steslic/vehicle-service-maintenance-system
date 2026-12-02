import { existsSync, readFileSync } from "node:fs";
import { loadEnvConfig, processEnv } from "@next/env";
import { afterAll, expect, it } from "vitest";
import type { RowDataPacket } from "mysql2/promise";
import { GET } from "../src/app/api/health/route";
import { closeDatabasePool, getDatabasePool } from "../src/lib/server/db";

// Opt-in, read-only validation against the explicitly configured service account.
// No skips, temporary accounts, fixture rows, schema builds, or admin fallback.
loadEnvConfig(process.cwd(), true);
// Next intentionally skips .env.local when NODE_ENV=test. This explicitly
// invoked, read-only local check needs that file; disposable integration tests
// use a separate runner and never import this test.
if (process.env.NODE_ENV === "test" && existsSync(".env.local")) {
  processEnv([{ path: ".env.local", contents: readFileSync(".env.local", "utf8"), env: {} }], process.cwd(), undefined, true);
}
afterAll(closeDatabasePool);

it("connects as shop_service to the selected database and passes the health probe", async () => {
  const response = await GET();
  expect(response.status, "Configure .env.local with the existing service account before running test:db").toBe(200);
  expect(await response.json()).toEqual({ status: "ok" });

  const [rows] = await getDatabasePool().query<(RowDataPacket & { login: string; db: string })[]>({
    sql: "SELECT SUBSTRING_INDEX(USER(), '@', 1) AS login, DATABASE() AS db",
    timeout: 5000,
  });
  expect(rows[0].login).toBe("shop_service");
  expect(rows[0].db).toBe(process.env.MYSQL_DATABASE);
}, 15000);
