// The OAuth 2.1 authorization request of the Isomux Cloud MCP (task 9889a8f9),
// checked the same way by the consent page and the consent post.
//
// A bad client_id or redirect_uri is shown on our page and never redirected
// to (RFC 6749 4.1.2.1): an unchecked redirect_uri would make this an open
// redirect. Every other refusal goes back to the app's checked redirect URI
// with error, state and iss (RFC 9207).

import type { AppScope } from "../../app-access";
import type { ClientMetadata } from "../../client-metadata";
import {
  appAccessOrigins,
  appClientFor,
  appRedirectMatches,
} from "./services.server";

/** The scopes this build offers (app-access.ts APP_SCOPES). */
export const APP_SCOPES_OFFERED: readonly AppScope[] = ["read"];

/** The authorize parameters, as the page reads them and the form posts them
 * back. */
export const AUTHORIZE_FIELDS = [
  "response_type",
  "client_id",
  "redirect_uri",
  "code_challenge",
  "code_challenge_method",
  "scope",
  "state",
  "resource",
] as const;

export type AuthorizeField = (typeof AUTHORIZE_FIELDS)[number];

export type AuthorizeRequest = {
  issuer: string;
  client: ClientMetadata;
  redirectUri: string;
  scopes: AppScope[];
  codeChallenge: string;
  resource: string;
  state: string | null;
  /** The fields as received, for the consent form's hidden inputs. */
  fields: Partial<Record<AuthorizeField, string>>;
};

export type AuthorizeCheck =
  | { ok: true; request: AuthorizeRequest }
  /** Shown on our page; nothing is redirected. */
  | {
      ok: false;
      kind: "page";
      reason: "not_configured" | "bad_client" | "bad_redirect";
    }
  /** Sent back to the app's checked redirect URI. */
  | { ok: false; kind: "redirect"; location: string };

const CHALLENGE_SHAPE = /^[A-Za-z0-9_-]{43}$/;

/** Check an authorization request. `get` reads one parameter. */
export async function checkAuthorizeRequest(
  get: (name: AuthorizeField) => string | null,
): Promise<AuthorizeCheck> {
  const origins = appAccessOrigins();
  if (!origins) return { ok: false, kind: "page", reason: "not_configured" };
  const fields: Partial<Record<AuthorizeField, string>> = {};
  for (const name of AUTHORIZE_FIELDS) {
    const value = get(name);
    if (value !== null) fields[name] = value;
  }
  const clientId = fields.client_id ?? "";
  if (!clientId) return { ok: false, kind: "page", reason: "bad_client" };
  const fetched = await appClientFor(clientId);
  if (!fetched.ok) return { ok: false, kind: "page", reason: "bad_client" };
  const client = fetched.client;
  const redirectUri = fields.redirect_uri ?? "";
  if (
    !redirectUri ||
    !(await appRedirectMatches(client.redirectUris, redirectUri))
  )
    return { ok: false, kind: "page", reason: "bad_redirect" };

  const state = fields.state ?? null;
  const back = (error: string): AuthorizeCheck => ({
    ok: false,
    kind: "redirect",
    location: authorizeRedirect(redirectUri, origins.issuer, state, {
      error,
    }),
  });
  if (fields.response_type !== "code") return back("unsupported_response_type");
  if (
    fields.code_challenge_method !== "S256" ||
    !CHALLENGE_SHAPE.test(fields.code_challenge ?? "")
  )
    return back("invalid_request");
  const asked = (fields.scope ?? "").split(" ").filter(Boolean);
  if (asked.some((scope) => !APP_SCOPES_OFFERED.includes(scope as AppScope)))
    return back("invalid_scope");
  const scopes = asked.length
    ? APP_SCOPES_OFFERED.filter((scope) => asked.includes(scope))
    : [...APP_SCOPES_OFFERED];
  if (fields.resource !== undefined && fields.resource !== origins.resource)
    return back("invalid_target");
  return {
    ok: true,
    request: {
      issuer: origins.issuer,
      client,
      redirectUri,
      scopes,
      codeChallenge: fields.code_challenge!,
      resource: origins.resource,
      state,
      fields,
    },
  };
}

/** The app's redirect URI with the answer, state and iss added. */
export function authorizeRedirect(
  redirectUri: string,
  issuer: string,
  state: string | null,
  answer: Record<string, string>,
): string {
  const url = new URL(redirectUri);
  for (const [key, value] of Object.entries(answer))
    url.searchParams.set(key, value);
  if (state !== null) url.searchParams.set("state", state);
  url.searchParams.set("iss", issuer);
  return url.href;
}

/** A JSON answer no cache keeps (RFC 6749 5.1). */
export function noStoreJson(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: { "cache-control": "no-store", pragma: "no-cache" },
  });
}

/** The most bytes an OAuth form body may hold. */
const FORM_MAX_BYTES = 16 * 1024;

/** The form body of an OAuth endpoint, or null when it is not one. The body
 * is read with a running count and cancelled once it passes the cap, so an
 * unauthenticated caller cannot make the server buffer a large body. */
export async function readForm(
  request: Request,
): Promise<URLSearchParams | null> {
  const type = request.headers.get("content-type") ?? "";
  if (!type.toLowerCase().startsWith("application/x-www-form-urlencoded"))
    return null;
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > FORM_MAX_BYTES || !request.body) return null;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > FORM_MAX_BYTES) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  try {
    return new URLSearchParams(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    );
  } catch {
    return null;
  }
}

/** The protected-resource metadata document (RFC 9728): an MCP client reads
 * it from the 401 at /mcp. */
export function protectedResourceMetadata(): Response {
  const origins = appAccessOrigins();
  if (!origins) return new Response("not configured", { status: 404 });
  return Response.json({
    resource: origins.resource,
    authorization_servers: [origins.issuer],
    scopes_supported: [...APP_SCOPES_OFFERED],
    bearer_methods_supported: ["header"],
  });
}
