import { auth } from "../../../auth";
import {
  checkTrustedOrigin,
  saveCustomerKeyFor,
} from "../../../lib/services.server";

export const dynamic = "force-dynamic";

/**
 * Save the public half of the server administrator key the customer's browser
 * made. The private half never reaches this route.
 *
 * The answer never holds the key or its fingerprint: a page that did not make
 * the saved pair learns only that there is one.
 */
export async function POST(request: Request): Promise<Response> {
  const trusted = await checkTrustedOrigin(request.headers.get("origin"));
  if (!trusted.ok) return new Response(trusted.reason, { status: 403 });

  const session = await auth();
  const accountId = session?.accountId;
  if (!accountId) return new Response("not signed in", { status: 401 });

  const body = (await request.json().catch(() => null)) as {
    instanceId?: unknown;
    publicKey?: unknown;
  } | null;
  const instanceId =
    typeof body?.instanceId === "string" ? body.instanceId : "";
  const publicKey = typeof body?.publicKey === "string" ? body.publicKey : "";
  if (!instanceId || !publicKey)
    return new Response("bad request", { status: 400 });

  const result = await saveCustomerKeyFor(accountId, instanceId, publicKey);
  return Response.json(result, { status: result.ok ? 200 : 409 });
}
