import { describe, expect, it } from "vitest";
import { databaseOptions } from "../src/lib/server/db-config";

const configured = {
  MYSQL_USER: "shop_service",
  MYSQL_PASSWORD: "test-only-not-a-real-secret",
  MYSQL_DATABASE: "vsm_dev_test",
  MYSQL_SOCKET_PATH: "/tmp/explicit-test.sock",
};

describe("database configuration", () => {
  it("uses the explicitly selected socket, schema, and bounded pool", () => {
    expect(databaseOptions(configured)).toMatchObject({
      user: "shop_service",
      database: "vsm_dev_test",
      socketPath: "/tmp/explicit-test.sock",
      connectionLimit: 5,
      connectTimeout: 5000,
      waitForConnections: false,
      multipleStatements: false,
    });
    expect(databaseOptions(configured).host).toBeUndefined();
  });

  it.each(["MYSQL_USER", "MYSQL_PASSWORD", "MYSQL_DATABASE"])("requires %s", (name) => {
    expect(() => databaseOptions({ ...configured, [name]: "" })).toThrow();
  });

  it.each(["root", "vsm_admin", "vsm_developer", "sa_amy", "mgr_mike"])(
    "refuses %s as an application login",
    (user) => expect(() => databaseOptions({ ...configured, MYSQL_USER: user })).toThrow(),
  );

  it.each([
    { MYSQL_SOCKET_PATH: "" },
    { MYSQL_HOST: "127.0.0.1" },
    { MYSQL_SOCKET_PATH: "relative.sock" },
    { MYSQL_PORT: "3306" },
    { MYSQL_SSL_CA: "test-ca" },
  ])("rejects missing, ambiguous, or invalid transports: %j", (transport) => {
    expect(() => databaseOptions({ ...configured, ...transport })).toThrow();
  });

  it("supports explicit loopback TCP and validates its port", () => {
    const env = { ...configured, MYSQL_SOCKET_PATH: "", MYSQL_HOST: "127.0.0.1" };
    expect(databaseOptions(env)).toMatchObject({ host: "127.0.0.1", port: 3306 });
    expect(databaseOptions({ ...env, MYSQL_PORT: "3307" }).port).toBe(3307);
    for (const port of ["0", "-1", "3306abc", "1.5", "65536"]) {
      expect(() => databaseOptions({ ...env, MYSQL_PORT: port })).toThrow();
    }
  });

  it("requires verified TLS for remote TCP", () => {
    const env = { ...configured, MYSQL_SOCKET_PATH: "", MYSQL_HOST: "db.example.invalid" };
    expect(() => databaseOptions(env)).toThrow();
    expect(databaseOptions({ ...env, MYSQL_SSL_CA: "test-only-ca" }).ssl).toEqual({
      ca: "test-only-ca",
      rejectUnauthorized: true,
      verifyIdentity: true,
    });
  });

  it("bounds pool size and rejects non-integers", () => {
    expect(databaseOptions({ ...configured, MYSQL_POOL_SIZE: "1" }).connectionLimit).toBe(1);
    expect(databaseOptions({ ...configured, MYSQL_POOL_SIZE: "20" }).connectionLimit).toBe(20);
    for (const size of ["0", "-1", "21", "5oops", "1.5", "9007199254740992"]) {
      expect(() => databaseOptions({ ...configured, MYSQL_POOL_SIZE: size })).toThrow();
    }
  });
});
