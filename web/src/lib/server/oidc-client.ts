import "server-only";
import * as oidc from "openid-client";
import { authenticationUnavailable, httpsUrl, oidcConfiguration } from "./oidc-config";

let cached: { key: string; expires: number; client: oidc.Configuration } | undefined;

export async function oidcClient() {
  const config = oidcConfiguration();
  const key = JSON.stringify([config.issuer.href, config.jwks.href, config.clientId, config.clientSecret]);
  if (cached?.key === key && cached.expires > Date.now()) return cached.client;
  try {
    const client = await oidc.discovery(config.issuer, config.clientId,
      { client_secret: config.clientSecret, id_token_signed_response_alg: "RS256" }, oidc.ClientSecretBasic(config.clientSecret),
      { timeout: 5, execute: [oidc.enableNonRepudiationChecks] });
    const metadata = client.serverMetadata();
    if (metadata.issuer !== config.issuer.href || metadata.jwks_uri !== config.jwks.href) authenticationUnavailable();
    for (const endpoint of [metadata.authorization_endpoint, metadata.token_endpoint, metadata.jwks_uri]) httpsUrl(endpoint);
    if (metadata.end_session_endpoint) httpsUrl(metadata.end_session_endpoint);
    cached = { key, expires: Date.now() + 300000, client };
    return client;
  } catch { authenticationUnavailable(); }
}
