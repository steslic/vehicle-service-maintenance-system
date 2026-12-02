import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const script = fileURLToPath(new URL("../scripts/check-auth.mjs", import.meta.url));
const configured: Record<string, string> = {
  OIDC_APP_URL: "https://app.example.invalid", OIDC_CLIENT_ID: "client-id-sentinel", OIDC_CLIENT_SECRET: "private-client-secret-sentinel",
  OIDC_REDIS_URL: "rediss://default:private-redis-password-sentinel@redis.example.invalid:6379/0", OIDC_SESSION_SECRET: "a1".repeat(32),
  WORKFLOW_AUTH_ISSUER: "https://issuer.example.invalid/", WORKFLOW_AUTH_AUDIENCE: "private-api-audience-sentinel",
  WORKFLOW_AUTH_JWKS_URL: "https://issuer.example.invalid/jwks", WORKFLOW_AUTH_SUBJECTS_JSON: '{"private-subject-sentinel":7}',
};
let directory: string;
beforeEach(() => { directory = mkdtempSync(join(tmpdir(), "vsm-auth-check-")); });
afterEach(() => rmSync(directory, { recursive: true, force: true }));
function run(values: Record<string, string> = {}, args: string[] = []) {
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: "development" };
  // Never inherit developer credentials or load a real app env file in tests.
  for (const key of Object.keys(env)) if (key.startsWith("OIDC_") || key.startsWith("WORKFLOW_AUTH_")) delete env[key];
  const result = spawnSync(process.execPath, [script, ...args], { cwd: directory, env: { ...env, ...values }, encoding: "utf8" });
  return { status: result.status, output: result.stdout + result.stderr };
}

describe("local authentication configuration check", () => {
  it("identifies all nine missing variables without connecting to a provider or database", () => {
    const result = run();
    expect(result.status).toBe(1);
    for (const key of Object.keys(configured)) expect(result.output).toContain(`[missing] ${key}`);
    expect(result.output).toContain("No env files loaded");
    expect(result.output).toContain("Authentication remains unavailable");
  });
  it("accepts valid syntax without printing any environment values or claiming live authentication", () => {
    const result = run(configured);
    expect(result.status).toBe(0);
    for (const [key, value] of Object.entries(configured)) {
      expect(result.output).toContain(`[ok] ${key}`);
      expect(result.output).not.toContain(value);
    }
    expect(result.output).toContain("credentials, Redis availability, and database authorization still require verification");
  });
  it.each([
    ["OIDC_APP_URL", "http://localhost:3000"], ["OIDC_APP_URL", "https://app.example.invalid/dashboard"],
    ["OIDC_SESSION_SECRET", "private-invalid-key-sentinel"],
    ["OIDC_REDIS_URL", "redis://default:private-redis-password-sentinel@remote.example.invalid:6379/0"],
    ["WORKFLOW_AUTH_ISSUER", "http://issuer.example.invalid/"],
    ["WORKFLOW_AUTH_JWKS_URL", "https://user:private-password-sentinel@issuer.example.invalid/jwks"],
    ["WORKFLOW_AUTH_SUBJECTS_JSON", '{"private-subject-sentinel":"7"}'],
  ])("reports invalid %s without printing its value", (key, value) => {
    const result = run({ ...configured, [key]: value });
    expect(result.status).toBe(1);
    expect(result.output).toContain(`[invalid] ${key}`);
    expect(result.output).not.toContain(value);
  });
  it("loads web env files using Next.js development precedence and inherited overrides", () => {
    writeFileSync(join(directory, ".env.local"), Object.entries(configured).map(([key, value]) => `${key}='${value}'`).join("\n"), { mode: 0o600 });
    writeFileSync(join(directory, ".env.development.local"), "OIDC_APP_URL=https://development.example.invalid\n");
    const result = run({ OIDC_APP_URL: "https://inherited.example.invalid" });
    expect(result.status).toBe(0);
    expect(result.output).toContain(".env.development.local");
    expect(result.output).toContain(".env.local");
    expect(result.output).not.toContain("inherited.example.invalid");
    expect(result.output).not.toContain("private-client-secret-sentinel");
  });
  it("uses production env-file precedence when requested", () => {
    writeFileSync(join(directory, ".env.production.local"), Object.entries(configured).map(([key, value]) => `${key}='${value}'`).join("\n"), { mode: 0o600 });
    const result = run({}, ["--production"]);
    expect(result.status).toBe(0);
    expect(result.output).toContain("configuration (production)");
    expect(result.output).toContain(".env.production.local");
    expect(result.output).not.toContain("private-client-secret-sentinel");
  });
  it("warns when syntax is valid but no provider subjects are mapped", () => {
    const result = run({ ...configured, WORKFLOW_AUTH_SUBJECTS_JSON: "{}" });
    expect(result.status).toBe(0);
    expect(result.output).toContain("No subjects are mapped");
  });
});
