import "server-only";
import { createConnection, type Connection } from "mysql2/promise";
import { ApiError } from "./api-errors";
import { databaseOptions } from "./db-config";
import type { WorkflowCommand } from "./workflow-contract";
import { workflowDatabaseError } from "./workflow-errors";

const state = globalThis as typeof globalThis & { vsmActiveWorkflowWrites?: number };

export async function executeWorkflowAction(command: WorkflowCommand) {
  let connection: Connection | undefined;
  let callStarted = false;
  let acquired = false;
  let completed = false;
  try {
    // A fresh service session avoids stale actor hints or caller transactions.
    // Existing public procedures own their transactions and protected contexts.
    const options = databaseOptions();
    if ((state.vsmActiveWorkflowWrites ?? 0) >= (options.connectionLimit ?? 5)) {
      throw new ApiError(503, "DATABASE_UNAVAILABLE", "Service temporarily unavailable.");
    }
    state.vsmActiveWorkflowWrites = (state.vsmActiveWorkflowWrites ?? 0) + 1;
    acquired = true;
    connection = await createConnection(options);
    await connection.query({
      sql: "SET SESSION autocommit = 1, completion_type = 0, time_zone = '+00:00'", timeout: 5000,
    });
    callStarted = true;
    const [result] = await connection.execute({ sql: command.sql, timeout: 30000 }, command.values);
    if (!Array.isArray(result)) throw new Error("Unexpected workflow outcome");
    const recordId = Array.isArray(result[0]) && result[0].length === 1 ? result[0][0][command.resultColumn] : undefined;
    if (typeof recordId !== "number" || !Number.isSafeInteger(recordId) || recordId < (command.signedResult ? -2147483648 : 1) || recordId > 2147483647
        || command.recordId !== null && recordId !== command.recordId) {
      throw new Error("Unexpected workflow outcome");
    }
    completed = true;
    const warnings = result.some((packet) => packet && typeof packet === "object" && !Array.isArray(packet)
      && "warningStatus" in packet && Number(packet.warningStatus) > 0);
    return { status: "completed", entityType: command.entityType, recordId, procedureName: command.procedureName, warnings };
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw workflowDatabaseError(error, callStarted);
  } finally {
    // Closing every write session also discards all compatibility variables and
    // any uncertain transaction state. Cleanup must not replace the CALL result.
    if (connection) {
      try {
        if (completed) await connection.end();
        else connection.destroy();
      } catch {
        try { connection.destroy(); } catch { /* Preserve the operation result. */ }
      }
    }
    if (acquired) state.vsmActiveWorkflowWrites = (state.vsmActiveWorkflowWrites ?? 1) - 1;
  }
}
