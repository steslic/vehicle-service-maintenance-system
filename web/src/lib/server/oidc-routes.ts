import "server-only";
import { NextResponse } from "next/server";
import * as oidc from "openid-client";
import { ApiError, errorResponse, jsonResponse } from "./api-errors";
import { oidcClient } from "./oidc-client";
import { checkSessionOrigin, oidcConfiguration, sessionConfiguration } from "./oidc-config";
import { authenticateWorkflowActor, verifyWorkflowAccessToken } from "./workflow-auth";
import { COOKIE_OPTIONS, SESSION_COOKIE, TRANSACTION_COOKIE, cookieId, deleteRecord, loadRecord, saveRecord, serverSession } from "./session-store";

function redirect(url: string | URL) {
  const response = NextResponse.redirect(url, 303);
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("Referrer-Policy", "no-referrer");
  return response;
}
function clearCookie(response: NextResponse, name: string) {
  response.cookies.set(name, "", { ...COOKIE_OPTIONS, maxAge: 0 });
}

function authenticationFailure(request: Request, error: unknown): Response {
  const html = request.headers.get("accept")?.toLowerCase().split(",").some((entry) => {
    const [type, ...parameters] = entry.trim().split(";");
    return type === "text/html" && !parameters.some((parameter) => /^\s*q=0(?:\.0*)?\s*$/.test(parameter));
  });
  if (html && error instanceof ApiError && error.status === 503 && error.code === "AUTHENTICATION_UNAVAILABLE") {
    // Configuration may be missing, so neither an env URL nor the request Host
    // can safely select a destination. This fixed relative path stays local.
    return new NextResponse(null, { status: 303, headers: {
      Location: "/auth/error?reason=unavailable", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
    } });
  }
  return errorResponse(error);
}

export async function login(request: Request): Promise<Response> {
  try {
    checkSessionOrigin(request, true);
    const config = oidcConfiguration();
    const client = await oidcClient();
    const verifier = oidc.randomPKCECodeVerifier();
    const state = oidc.randomState();
    const nonce = oidc.randomNonce();
    const transaction = await saveRecord("transaction", { verifier, state, nonce }, 600);
    await deleteRecord("transaction", cookieId(request, TRANSACTION_COOKIE));
    const url = oidc.buildAuthorizationUrl(client, {
      response_type: "code", response_mode: "query", scope: "openid",
      redirect_uri: config.callbackUrl, audience: config.audience,
      code_challenge: await oidc.calculatePKCECodeChallenge(verifier), code_challenge_method: "S256", state, nonce,
    });
    const response = redirect(url);
    response.cookies.set(TRANSACTION_COOKIE, transaction, { ...COOKIE_OPTIONS, maxAge: 600 });
    return response;
  } catch (error) { return authenticationFailure(request, error); }
}

export async function callback(request: Request): Promise<Response> {
  let origin: string;
  try { origin = oidcConfiguration().origin; } catch (error) { return authenticationFailure(request, error); }
  try {
    // Reconstruct the callback from canonical configuration, never Host/returnTo.
    if (new URL(request.url).origin !== origin) throw new ApiError(401, "INVALID_CALLBACK", "Sign in again.");
    const id = cookieId(request, TRANSACTION_COOKIE);
    const transaction = id ? await loadRecord("transaction", id, true) : undefined;
    if (!transaction || [transaction.state, transaction.nonce, transaction.verifier].some((value) => typeof value !== "string" || !value)) {
      throw new ApiError(401, "INVALID_CALLBACK", "Sign in again.");
    }
    const client = await oidcClient();
    const config = oidcConfiguration();
    const url = new URL(config.callbackUrl);
    url.search = new URL(request.url).search;
    const tokens = await oidc.authorizationCodeGrant(client, url, {
      pkceCodeVerifier: transaction.verifier, expectedState: transaction.state,
      expectedNonce: transaction.nonce, idTokenExpected: true,
    });
    const identity = await verifyWorkflowAccessToken(tokens.access_token);
    if (tokens.claims()?.sub !== identity.subject || tokens.token_type.toLowerCase() !== "bearer") {
      throw new ApiError(401, "INVALID_AUTHENTICATION", "Sign in again.");
    }
    const ttl = Math.min(900, identity.expiresAt - Math.floor(Date.now() / 1000));
    // Rotate identifiers and revoke the old login; no browser-selected identity.
    await deleteRecord("session", cookieId(request, SESSION_COOKIE));
    const sessionId = await saveRecord("session", { accessToken: tokens.access_token, subject: identity.subject, expiresAt: identity.expiresAt }, ttl);
    const response = redirect(`${origin}/dashboard`);
    response.cookies.set(SESSION_COOKIE, sessionId, { ...COOKIE_OPTIONS, maxAge: ttl });
    clearCookie(response, TRANSACTION_COOKIE);
    return response;
  } catch (error) {
    const reason = error instanceof ApiError && error.status === 503 ? "unavailable"
      : error instanceof ApiError && error.status === 403 ? "access_denied" : "sign_in_failed";
    const response = redirect(`${origin}/auth/error?reason=${reason}`);
    clearCookie(response, TRANSACTION_COOKIE);
    return response;
  }
}

export async function logout(request: Request): Promise<Response> {
  try {
    checkSessionOrigin(request, true);
    const { origin } = sessionConfiguration();
    // Revoke before contacting the provider, even if its discovery is down.
    await deleteRecord("session", cookieId(request, SESSION_COOKIE));
    await deleteRecord("transaction", cookieId(request, TRANSACTION_COOKIE));
    let destination: string | URL = `${origin}/signed-out?provider=unavailable`;
    try {
      const config = oidcConfiguration();
      const client = await oidcClient();
      if (client.serverMetadata().end_session_endpoint) {
        // client_id avoids putting an ID/access token into a browser URL.
        destination = oidc.buildEndSessionUrl(client, { client_id: config.clientId, post_logout_redirect_uri: config.logoutUrl });
      }
    } catch { /* Local logout succeeds independently of provider availability. */ }
    const response = redirect(destination);
    clearCookie(response, SESSION_COOKIE);
    clearCookie(response, TRANSACTION_COOKIE);
    return response;
  } catch (error) { return errorResponse(error); }
}

export async function sessionStatus(request: Request): Promise<Response> {
  try {
    // Missing deployment settings produce an explicit unavailable UI state.
    oidcConfiguration();
    const session = await serverSession(request);
    if (!session) return jsonResponse({ authenticated: false });
    await authenticateWorkflowActor(request);
    return jsonResponse({ authenticated: true, expiresAt: session.expiresAt });
  } catch (error) {
    return errorResponse(error);
  }
}
