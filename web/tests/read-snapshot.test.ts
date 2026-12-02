import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const database = vi.hoisted(() => ({
  getConnection: vi.fn(), query: vi.fn(), beginTransaction: vi.fn(),
  commit: vi.fn(), rollback: vi.fn(), release: vi.fn(), destroy: vi.fn(),
}));
vi.mock("../src/lib/server/db", () => ({ getDatabasePool: () => database }));
import { readSnapshot } from "../src/lib/server/read-snapshot";

beforeEach(() => {
  database.getConnection.mockResolvedValue(database);
  database.query.mockResolvedValue([[], []]);
  database.beginTransaction.mockResolvedValue(undefined);
  database.commit.mockResolvedValue(undefined);
  database.rollback.mockResolvedValue(undefined);
});
afterEach(() => vi.resetAllMocks());

describe("read-only snapshot cleanup", () => {
  it("uses one read-only repeatable-read transaction and releases after commit", async () => {
    const read = vi.fn().mockResolvedValue({ total: 3 });
    expect(await readSnapshot(read)).toEqual({ total: 3 });
    expect(database.query).toHaveBeenCalledWith({
      sql: "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY", timeout: 5000,
    });
    expect(read).toHaveBeenCalledWith(database);
    expect(database.query).toHaveBeenCalledBefore(database.beginTransaction);
    expect(database.beginTransaction).toHaveBeenCalledBefore(read);
    expect(read).toHaveBeenCalledBefore(database.commit);
    expect(database.commit).toHaveBeenCalledBefore(database.release);
    expect(database.rollback).not.toHaveBeenCalled();
    expect(database.destroy).not.toHaveBeenCalled();
  });

  it("rolls back a failed read before releasing", async () => {
    const failure = new Error("read failed");
    await expect(readSnapshot(async () => { throw failure; })).rejects.toBe(failure);
    expect(database.rollback).toHaveBeenCalledBefore(database.release);
    expect(database.commit).not.toHaveBeenCalled();
    expect(database.destroy).not.toHaveBeenCalled();
  });

  it("destroys a connection if rollback fails, preserving the original failure", async () => {
    const failure = new Error("read failed");
    database.rollback.mockRejectedValueOnce(new Error("rollback failed"));
    await expect(readSnapshot(async () => { throw failure; })).rejects.toBe(failure);
    expect(database.destroy).toHaveBeenCalledOnce();
    expect(database.release).not.toHaveBeenCalled();
  });

  it.each(["query", "beginTransaction"] as const)("destroys the connection if %s fails", async (operation) => {
    database[operation].mockRejectedValueOnce(new Error("setup failed"));
    const read = vi.fn();
    await expect(readSnapshot(read)).rejects.toThrow("setup failed");
    expect(read).not.toHaveBeenCalled();
    expect(database.destroy).toHaveBeenCalledOnce();
    expect(database.release).not.toHaveBeenCalled();
  });

  it("rolls back if commit fails", async () => {
    database.commit.mockRejectedValueOnce(new Error("commit failed"));
    await expect(readSnapshot(async () => 1)).rejects.toThrow("commit failed");
    expect(database.rollback).toHaveBeenCalledBefore(database.release);
  });
});
