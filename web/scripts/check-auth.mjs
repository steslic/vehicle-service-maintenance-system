/** Local-only configuration check. No provider/Redis/database requests or writes. */
import nextEnv from "@next/env";

const args = process.argv.slice(2);
if (args.length > 1 || (args.length === 1 && args[0] !== "--production")) {
  console.error("Usage: npm run auth:check [-- --production]");
  process.exit(1);
}
const development = args[0] !== "--production";
try {
  const { loadedEnvFiles } = nextEnv.loadEnvConfig(process.cwd(), development, { info() {}, error() {} });
  console.log(`Authentication configuration (${development ? "development" : "production"}). Values are withheld.`);
  console.log(loadedEnvFiles.length ? `Loaded env files: ${loadedEnvFiles.map((file) => file.path).join(", ")}` : "No env files loaded; checking inherited environment only.");
} catch {
  console.error("Environment loading failed. Check local env-file permissions and syntax; details withheld.");
  process.exit(1);
}

function https(value) {
  const url = new URL(value);
  return url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash;
}
const rules = [
  ["OIDC_APP_URL", (value) => https(value) && new URL(value).pathname === "/", "Use the canonical HTTPS origin without a path, credentials, query, or fragment."],
  ["OIDC_CLIENT_ID", () => true, "Set the confidential web application's client ID."],
  ["OIDC_CLIENT_SECRET", () => true, "Set the confidential web application's secret through server configuration."],
  ["OIDC_REDIS_URL", (value) => {
    const url = new URL(value);
    return ["redis:", "rediss:"].includes(url.protocol) && url.hostname && !url.search && !url.hash
      && /^\/(?:\d+)?$/.test(url.pathname || "/")
      && (url.protocol === "rediss:" || ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname));
  }, "Use a Redis 6.2+ URL; verified TLS (rediss://) is required off loopback. No query options."],
  ["OIDC_SESSION_SECRET", (value) => /^[a-fA-F0-9]{64}$/.test(value), "Set a unique 32-byte encryption key as 64 hexadecimal characters."],
  ["WORKFLOW_AUTH_ISSUER", https, "Use the provider's exact HTTPS issuer, including its published trailing slash."],
  ["WORKFLOW_AUTH_AUDIENCE", () => true, "Set the API identifier/audience, separate from the web client ID."],
  ["WORKFLOW_AUTH_JWKS_URL", https, "Use the reviewed HTTPS jwks_uri from that issuer's discovery metadata."],
  ["WORKFLOW_AUTH_SUBJECTS_JSON", (value) => {
    if (value.length > 65536) return false;
    const map = JSON.parse(value);
    return map && typeof map === "object" && !Array.isArray(map) && Object.entries(map).every(([subject, id]) =>
      subject.length > 0 && subject.length <= 1024 && Number.isSafeInteger(id) && id >= 1 && id <= 2147483647);
  }, "Use a JSON object mapping exact verified subjects to reviewed existing integer UserAccount IDs."],
];
let failures = 0;
for (const [key, validate, guidance] of rules) {
  const value = process.env[key];
  let status = "missing";
  if (value?.trim()) {
    try { status = validate(value) ? "ok" : "invalid"; } catch { status = "invalid"; }
  }
  console.log(`[${status}] ${key}${status === "ok" ? " (value withheld)" : `: ${guidance}`}`);
  if (status !== "ok") failures++;
}
if (!failures && Object.keys(JSON.parse(process.env.WORKFLOW_AUTH_SUBJECTS_JSON)).length === 0) {
  console.log("No subjects are mapped; every provider user will be denied until reviewed mappings are configured.");
}
console.log(failures ? "Authentication remains unavailable. Complete the reported configuration, restart Next.js, and retry over HTTPS."
  : "Configuration syntax passed. Provider compatibility, credentials, Redis availability, and database authorization still require verification.");
console.log("Setup instructions: web/README.md — Browser OIDC provider setup / Sign-in troubleshooting.");
process.exitCode = failures ? 1 : 0;
