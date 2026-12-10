import { limitRequest, appIpLimiter } from "../../../lib/rate-limit.server";
import { readForm } from "../../../lib/oauth.server";
import { revokeAppTokenFor } from "../../../lib/services.server";

export const dynamic = "force-dynamic";

/**
 * Token revocation (RFC 7009) for the Isomux Cloud MCP (task 9889a8f9). An
 * app's access or refresh token ends its whole grant. Whoever holds a token
 * may end it, so there is no session; an unknown token answers 200 too.
 */
export async function POST(request: Request): Promise<Response> {
  const limited = limitRequest(appIpLimiter, request);
  if (limited) return limited;
  const form = await readForm(request);
  const token = form?.get("token") ?? "";
  if (!token)
    return Response.json(
      { error: "invalid_request" },
      { status: 400, headers: { "cache-control": "no-store" } },
    );
  await revokeAppTokenFor(token);
  return new Response(null, {
    status: 200,
    headers: { "cache-control": "no-store" },
  });
}
