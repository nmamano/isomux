import { limitRequest, appIpLimiter } from "../../../lib/rate-limit.server";
import { noStoreJson, readForm } from "../../../lib/oauth.server";
import {
  exchangeAppCodeFor,
  refreshAppTokensFor,
} from "../../../lib/services.server";

export const dynamic = "force-dynamic";

/**
 * The token endpoint of the Isomux Cloud MCP (task 9889a8f9): an app spends
 * its authorization code, or rotates its refresh token. Public clients only
 * (PKCE, no secret), so there is no client authentication and no session.
 * Errors are RFC 6749 5.2 JSON.
 */
export async function POST(request: Request): Promise<Response> {
  const limited = limitRequest(appIpLimiter, request);
  if (limited) return limited;
  const form = await readForm(request);
  if (!form) return oauthError("invalid_request");
  const field = (name: string) => form.get(name) ?? "";
  const resource = form.get("resource") ?? undefined;
  const grantType = field("grant_type");
  if (grantType === "authorization_code") {
    if (
      !field("code") ||
      !field("code_verifier") ||
      !field("redirect_uri") ||
      !field("client_id")
    )
      return oauthError("invalid_request");
    return answer(
      await exchangeAppCodeFor({
        code: field("code"),
        codeVerifier: field("code_verifier"),
        redirectUri: field("redirect_uri"),
        clientId: field("client_id"),
        ...(resource === undefined ? {} : { resource }),
      }),
    );
  }
  if (grantType === "refresh_token") {
    if (!field("refresh_token") || !field("client_id"))
      return oauthError("invalid_request");
    return answer(
      await refreshAppTokensFor({
        refreshToken: field("refresh_token"),
        clientId: field("client_id"),
        ...(resource === undefined ? {} : { resource }),
      }),
    );
  }
  return oauthError(grantType ? "unsupported_grant_type" : "invalid_request");
}

function answer(
  result: Awaited<ReturnType<typeof exchangeAppCodeFor>>,
): Response {
  if (!result.ok) return oauthError(result.error);
  const { tokens } = result;
  return noStoreJson({
    access_token: tokens.accessToken,
    token_type: "Bearer",
    expires_in: tokens.expiresIn,
    refresh_token: tokens.refreshToken,
    scope: tokens.scopes.join(" "),
  });
}

function oauthError(error: string): Response {
  return noStoreJson({ error }, 400);
}
