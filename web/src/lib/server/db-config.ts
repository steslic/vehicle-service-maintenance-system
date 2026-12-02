import "server-only";
import { isAbsolute } from "node:path";
import type { PoolOptions } from "mysql2/promise";

type DatabaseEnvironment = Readonly<Record<string, string | undefined>>;

function required(env: DatabaseEnvironment, name: string): string {
  const value = env[name];
  if (!value?.trim()) throw new Error(`Missing server configuration: ${name}`);
  return value;
}

function integer(value: string | undefined, fallback: number, max: number): number {
  if (!value) return fallback;
  if (!/^[1-9]\d*$/.test(value)) throw new Error("Invalid database numeric configuration");
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed > max) {
    throw new Error("Invalid database numeric configuration");
  }
  return parsed;
}

export function databaseOptions(env: DatabaseEnvironment = process.env): PoolOptions {
  const user = required(env, "MYSQL_USER");
  // This application is configured for the repository's intended service login.
  // Do not let setup or demo-person credentials become an application fallback.
  if (user !== "shop_service") throw new Error("The configured database login must be shop_service");

  const password = required(env, "MYSQL_PASSWORD");
  const database = required(env, "MYSQL_DATABASE");
  const socketPath = env.MYSQL_SOCKET_PATH?.trim();
  const host = env.MYSQL_HOST?.trim();
  if (Boolean(socketPath) === Boolean(host)) {
    throw new Error("Configure exactly one database transport");
  }
  if (socketPath && (!isAbsolute(socketPath) || env.MYSQL_PORT || env.MYSQL_SSL_CA)) {
    throw new Error("A database socket must be absolute and cannot have TCP settings");
  }

  const ca = env.MYSQL_SSL_CA;
  if (host && !["localhost", "127.0.0.1", "::1"].includes(host) && !ca?.trim()) {
    throw new Error("Remote database connections require a trusted TLS CA");
  }

  return {
    user,
    password,
    database,
    ...(socketPath
      ? { socketPath }
      : {
          host,
          port: integer(env.MYSQL_PORT, 3306, 65535),
          ...(ca ? { ssl: { ca, rejectUnauthorized: true, verifyIdentity: true } } : {}),
        }),
    connectionLimit: integer(env.MYSQL_POOL_SIZE, 5, 20),
    // Reject overload immediately instead of accumulating an unbounded wait queue.
    waitForConnections: false,
    connectTimeout: 5000,
    idleTimeout: 60000,
    enableKeepAlive: true,
    charset: "utf8mb4",
    timezone: "Z",
    dateStrings: true,
    supportBigNumbers: true,
    bigNumberStrings: true,
    multipleStatements: false,
  };
}
