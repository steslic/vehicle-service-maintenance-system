import "server-only";
import { createRemoteJWKSet, errors, jwtVerify } from "jose";
import { ApiError } from "./api-errors";
import type { WorkflowActor } from "./workflow-contract";
import { serverSession } from "./session-store";

type Policy = { issuer: string; audience: string; jwksUrl: URL; people: Map<string, number> };
let resolver: { url: string; getKey: ReturnType<typeof createRemoteJWKSet> } | undefined;

function unavailable(): never {
  throw new ApiError(503, "AUTHENTICATION_UNAVAILABLE", "Service temporarily unavailable.");
}
function unauthorized(): never {
  throw new ApiError(401, "INVALID_AUTHENTICATION", "A valid API access token is required.");
}

function policy(): Policy {
  try {
    const issuer = process.env.WORKFLOW_AUTH_ISSUER;
    const audience = process.env.WORKFLOW_AUTH_AUDIENCE;
    const jwks = process.env.WORKFLOW_AUTH_JWKS_URL;
    const mappings = process.env.WORKFLOW_AUTH_SUBJECTS_JSON;
    if (!issuer?.trim() || !audience?.trim() || !jwks || !mappings || mappings.length > 65536) unavailable();
    const issuerUrl = new URL(issuer);
    const jwksUrl = new URL(jwks);
    for (const url of [issuerUrl, jwksUrl]) {
      if (url.protocol !== "https:" || url.username || url.password || url.hash || url.search) unavailable();
    }
    const parsed: unknown = JSON.parse(mappings);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) unavailable();
    const people = new Map<string, number>();
    for (const [subject, id] of Object.entries(parsed)) {
      if (!subject || subject.length > 1024 || typeof id !== "number"
          || !Number.isSafeInteger(id) || id < 1 || id > 2147483647) unavailable();
      people.set(subject, id);
    }
    return { issuer, audience, jwksUrl, people };
  } catch {
    unavailable();
  }
}

async function verifyAuthorization(config: Policy, authorization: string | null) {
  if (!authorization) throw new ApiError(401, "AUTHENTICATION_REQUIRED", "An API access token is required.");
  if (authorization.length > 12288 || !/^Bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/i.test(authorization)) unauthorized();
  if (!resolver || resolver.url !== config.jwksUrl.href) {
    resolver = { url: config.jwksUrl.href, getKey: createRemoteJWKSet(config.jwksUrl, {
      timeoutDuration: 5000, cooldownDuration: 30000, cacheMaxAge: 300000,
    }) };
  }
  let subject: string;
  let expiresAt: number;
  try {
    const { payload } = await jwtVerify(authorization.slice(7), resolver.getKey, {
      issuer: config.issuer, audience: config.audience,
      algorithms: ["RS256", "ES256"], typ: "at+jwt",
      requiredClaims: ["sub", "exp", "iat"], maxTokenAge: "15m", clockTolerance: 5,
    });
    if (typeof payload.sub !== "string" || !payload.sub || payload.sub.length > 1024) unauthorized();
    subject = payload.sub;
    expiresAt = Math.min(payload.exp!, payload.iat! + 900);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    const invalidToken = error instanceof errors.JOSEError && [
      "ERR_JWS_SIGNATURE_VERIFICATION_FAILED", "ERR_JWT_EXPIRED", "ERR_JWT_CLAIM_VALIDATION_FAILED",
      "ERR_JWS_INVALID", "ERR_JWT_INVALID", "ERR_JOSE_ALG_NOT_ALLOWED",
      "ERR_JWKS_NO_MATCHING_KEY", "ERR_JWKS_MULTIPLE_MATCHING_KEYS",
    ].includes(error.code);
    if (invalidToken) unauthorized();
    unavailable();
  }
  const userId = config.people.get(subject);
  if (userId === undefined) throw new ApiError(403, "FORBIDDEN", "Access denied.");
  // Token actorId/userId/role/groups claims intentionally have no authority.
  return { userId, subject, expiresAt };
}

/** The callback and every API request use the same JWT/profile/mapping checks. */
export async function verifyWorkflowAccessToken(accessToken: string) {
  return verifyAuthorization(policy(), `Bearer ${accessToken}`);
}

export async function authenticateWorkflowActor(request: Request): Promise<WorkflowActor> {
  // Trusted configuration is still evaluated before cookies or other inputs.
  const config = policy();
  const authorization = request.headers.get("authorization");
  // An explicit invalid bearer token never falls back to a browser session.
  const session = authorization === null ? await serverSession(request) : undefined;
  const identity = await verifyAuthorization(config, authorization ?? (session ? `Bearer ${session.accessToken}` : null));
  if (session && identity.subject !== session.subject) unauthorized();
  return { userId: identity.userId };
}
