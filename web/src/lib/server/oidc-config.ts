import "server-only";
import { ApiError } from "./api-errors";

export function authenticationUnavailable(): never {
  throw new ApiError(503, "AUTHENTICATION_UNAVAILABLE", "Service temporarily unavailable.");
}

export function httpsUrl(value: string | undefined): URL {
  try {
    const url = new URL(value ?? "");
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) authenticationUnavailable();
    return url;
  } catch { authenticationUnavailable(); }
}

export function sessionConfiguration() {
  const base = httpsUrl(process.env.OIDC_APP_URL);
  if (base.pathname !== "/") authenticationUnavailable();
  const secret = process.env.OIDC_SESSION_SECRET ?? "";
  if (!/^[a-fA-F0-9]{64}$/.test(secret)) authenticationUnavailable();
  const raw = process.env.OIDC_REDIS_URL;
  let redis: URL;
  try { redis = new URL(raw ?? ""); } catch { authenticationUnavailable(); }
  if (!["redis:", "rediss:"].includes(redis.protocol) || !redis.hostname || redis.search || redis.hash
      || !/^\/(?:\d+)?$/.test(redis.pathname || "/")
      || (redis.protocol === "redis:" && !["127.0.0.1", "localhost", "[::1]"].includes(redis.hostname))) authenticationUnavailable();
  return { origin: base.origin, secret: new Uint8Array(Buffer.from(secret, "hex")), redisUrl: redis.href };
}

export function oidcConfiguration() {
  const session = sessionConfiguration();
  const issuer = httpsUrl(process.env.WORKFLOW_AUTH_ISSUER);
  const jwks = httpsUrl(process.env.WORKFLOW_AUTH_JWKS_URL);
  const clientId = process.env.OIDC_CLIENT_ID;
  const clientSecret = process.env.OIDC_CLIENT_SECRET;
  const audience = process.env.WORKFLOW_AUTH_AUDIENCE;
  if (!clientId?.trim() || !clientSecret?.trim() || !audience?.trim()) authenticationUnavailable();
  return { ...session, issuer, jwks, clientId, clientSecret, audience,
    callbackUrl: `${session.origin}/api/auth/callback`, logoutUrl: `${session.origin}/signed-out` };
}

/** Cookie-authenticated mutations require an explicit, exact same-origin POST. */
export function checkSessionOrigin(request: Request, requirePost = false) {
  const { origin } = sessionConfiguration();
  if (new URL(request.url).origin !== origin || request.headers.get("sec-fetch-site") === "cross-site"
      || (requirePost && request.method !== "POST")
      || ((requirePost || !["GET", "HEAD"].includes(request.method)) && request.headers.get("origin") !== origin)
      || (request.headers.has("origin") && request.headers.get("origin") !== origin)) {
    throw new ApiError(403, "FORBIDDEN", "Access denied.");
  }
}
