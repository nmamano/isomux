import { auth } from "../../../../auth";
import {
  authorizeRedirect,
  checkAuthorizeRequest,
  readForm,
} from "../../../../lib/oauth.server";
import {
  appConsentLimiter,
  tooManyRequests,
} from "../../../../lib/rate-limit.server";
import {
  checkTrustedOrigin,
  createAppGrantFor,
} from "../../../../lib/services.server";

export const dynamic = "force-dynamic";

/**
 * The consent page's Allow and Deny (task 9889a8f9). The origin check, the
 * session, the per-account limit, then the whole authorization request is
 * checked again here: the page's check is only what the person saw.
 *
 * The answer is a 303 to the app's redirect URI. The consent page posts
 * with Accept: application/json and gets {location} to navigate to itself,
 * because the site's CSP form-action does not allow a form to land on the
 * app's host.
 */
export async function POST(request: Request): Promise<Response> {
  const trusted = await checkTrustedOrigin(request.headers.get("origin"));
  if (!trusted.ok) return new Response(trusted.reason, { status: 403 });
  const accountId = (await auth())?.accountId;
  if (!accountId) return new Response("not signed in", { status: 401 });
  const limit = appConsentLimiter.take(accountId);
  if (!limit.allowed) return tooManyRequests(request, limit.retryAfterSeconds);

  const form = await readForm(request);
  if (!form) return new Response("bad request", { status: 400 });
  const checked = await checkAuthorizeRequest((name) => form.get(name));
  if (!checked.ok) {
    if (checked.kind === "redirect") return go(request, checked.location);
    return new Response(checked.reason, { status: 400 });
  }
  const { request: asked } = checked;
  if (form.get("decision") !== "allow")
    return go(
      request,
      authorizeRedirect(asked.redirectUri, asked.issuer, asked.state, {
        error: "access_denied",
      }),
    );
  const granted = await createAppGrantFor({
    accountId,
    client: {
      clientId: asked.client.clientId,
      name: asked.client.name,
      host: asked.client.host,
    },
    redirectUri: asked.redirectUri,
    scopes: asked.scopes,
    codeChallenge: asked.codeChallenge,
    resource: asked.resource,
  });
  if (!granted.ok) return new Response("not signed in", { status: 401 });
  return go(
    request,
    authorizeRedirect(asked.redirectUri, asked.issuer, asked.state, {
      code: granted.code,
    }),
  );
}

function go(request: Request, location: string): Response {
  const headers = { "cache-control": "no-store" };
  if ((request.headers.get("accept") ?? "").includes("application/json"))
    return Response.json({ location }, { headers });
  return new Response(null, { status: 303, headers: { ...headers, location } });
}
