import { auth } from "../../../../auth";
import {
  checkTrustedOrigin,
  revokeAppGrantFor,
} from "../../../../lib/services.server";

export const dynamic = "force-dynamic";

/**
 * The account page's Revoke in "Apps with access" (task 9889a8f9): body
 * {grantId}. The origin check, the session, then the grant: 404 for one the
 * account does not have, whether another account's or none.
 */
export async function POST(request: Request): Promise<Response> {
  const trusted = await checkTrustedOrigin(request.headers.get("origin"));
  if (!trusted.ok) return new Response(trusted.reason, { status: 403 });
  const accountId = (await auth())?.accountId;
  if (!accountId) return new Response("not signed in", { status: 401 });
  const body = (await request.json().catch(() => null)) as {
    grantId?: unknown;
  } | null;
  const grantId = typeof body?.grantId === "string" ? body.grantId : "";
  if (!grantId) return new Response("bad request", { status: 400 });
  const result = await revokeAppGrantFor(accountId, grantId);
  return Response.json(result, { status: result.ok ? 200 : 404 });
}
