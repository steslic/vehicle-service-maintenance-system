import "server-only";
import type { PoolConnection } from "mysql2/promise";
import { getDatabasePool } from "./db";

/** Consistent count/page and metric reads; never call mutation procedures here. */
export async function readSnapshot<T>(read: (connection: PoolConnection) => Promise<T>): Promise<T> {
  return snapshot(read, "READ ONLY");
}

/** The reviewed temporal procedure creates temporary tables, which READ ONLY
 * transactions forbid. Caller privileges still deny persistent DML/DDL; only
 * the fixed definer wrapper is invoked. Ordinary SELECT readers stay READ ONLY. */
export async function temporaryTableReadSnapshot<T>(read: (connection: PoolConnection) => Promise<T>): Promise<T> {
  return snapshot(read, "READ WRITE");
}

async function snapshot<T>(read: (connection: PoolConnection) => Promise<T>, mode: "READ ONLY" | "READ WRITE"): Promise<T> {
  const connection = await getDatabasePool().getConnection();
  let reusable = false;
  try {
    // Applies to the next transaction only, so pooled session defaults are unchanged.
    await connection.query({
      sql: `SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, ${mode}`,
      timeout: 5000,
    });
    await connection.beginTransaction();
    try {
      const result = await read(connection);
      await connection.commit();
      reusable = true;
      return result;
    } catch (error) {
      try {
        await connection.rollback();
        reusable = true;
      } catch {
        // A connection with uncertain transaction state must not return to the pool.
      }
      throw error;
    }
  } finally {
    if (reusable) connection.release();
    else connection.destroy();
  }
}

/** mysql2 may return aggregate BIGINTs as strings. Reject precision loss. */
export function safeCount(value: number | string): number {
  if ((typeof value !== "number" && typeof value !== "string") || !/^\d+$/.test(String(value))) {
    throw new Error("Invalid database aggregate");
  }
  const count = Number(value);
  if (!Number.isSafeInteger(count) || count < 0) throw new Error("Invalid database aggregate");
  return count;
}
