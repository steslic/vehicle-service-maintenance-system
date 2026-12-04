import "server-only";
import { createPool, type Pool, type RowDataPacket } from "mysql2/promise";
import { databaseOptions } from "./db-config";

const processState = globalThis as typeof globalThis & { vsmMysqlPool?: Pool };

export function getDatabasePool(): Pool {
  // Lazy creation keeps builds independent of credentials and shares the pool
  // across development hot reloads. Each server process owns its own bounded pool.
  return (processState.vsmMysqlPool ??= createPool(databaseOptions()));
}

export async function checkDatabaseConnection(): Promise<void> {
  const [rows] = await getDatabasePool().query<(RowDataPacket & { ok: number | string })[]>({
    sql: "SELECT 1 AS ok",
    timeout: 5000,
  });
  // bigNumberStrings preserves integer precision and can also return MySQL's
  // integer literal as "1". Accept only the two valid representations.
  if (rows.length !== 1 || (rows[0].ok !== 1 && rows[0].ok !== "1")) throw new Error("Database probe failed");
}

/** For orderly shutdown in standalone verification tools; never called per request. */
export async function closeDatabasePool(): Promise<void> {
  const pool = processState.vsmMysqlPool;
  delete processState.vsmMysqlPool;
  await pool?.end();
}
