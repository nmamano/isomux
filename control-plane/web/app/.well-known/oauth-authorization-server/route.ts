import { appAccessOrigins } from "../../../lib/services.server";
import { APP_SCOPES_OFFERED } from "../../../lib/oauth.server";

export const dynamic = "force-dynamic";

/**
 * OAuth authorization server metadata (RFC 8414) for the Isomux Cloud MCP
 * (task 9889a8f9).
 *
 * Apps register with a client metadata document (CIMD): there is no
 * registration endpoint. Claude picks CIMD only when this document says
 * client_id_metadata_document_supported AND lists "none" as a token endpoint
 * auth method; ChatGPT uses its stable client id only with the iss parameter
 * (RFC 9207).
 */
export async function GET(): Promise<Response> {
  const origins = appAccessOrigins();
  if (!origins) return new Response("not configured", { status: 404 });
  const { issuer } = origins;
  return Response.json({
    issuer,
    authorization_endpoint: `${issuer}/oauth/authorize`,
    token_endpoint: `${issuer}/oauth/token`,
    revocation_endpoint: `${issuer}/oauth/revoke`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
    scopes_supported: [...APP_SCOPES_OFFERED],
  });
}
