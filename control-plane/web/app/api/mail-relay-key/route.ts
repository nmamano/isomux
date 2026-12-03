import { auth } from "../../../auth";
import {
  limitRequest,
  mailRelayMakeLimiter,
} from "../../../lib/rate-limit.server";
import {
  checkTrustedOrigin,
  makeMailRelayKeyFor,
} from "../../../lib/services.server";

export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };

/**
 * Make a new mail relay key for one of the caller's offices (task 3be8a01f
 * part 6): body {instanceId}. The limiter (mailRelayMakeLimiter), the origin
 * check, the session, then the domain. 200 {ok:true,key} (shown once), 400
 * for a bad body, 404 for an office the account does not own.
 */
export async function POST(request: Request): Promise<Response> {
  const limited = limitRequest(mailRelayMakeLimiter, request);
  if (limited) return limited;
  const trusted = await checkTrustedOrigin(request.headers.get("origin"));
  if (!trusted.ok) return new Response(trusted.reason, { status: 403 });
  const accountId = (await auth())?.accountId;
  if (!accountId) return new Response("not signed in", { status: 401 });
  const body = (await request.json().catch(() => null)) as {
    instanceId?: unknown;
  } | null;
  const instanceId =
    typeof body?.instanceId === "string" ? body.instanceId : "";
  if (!instanceId) return new Response("bad request", { status: 400 });
  const result = await makeMailRelayKeyFor(accountId, instanceId);
  if (!result.ok)
    return Response.json(result, { status: 404, headers: NO_STORE });
  return Response.json(result, { headers: NO_STORE });
}
