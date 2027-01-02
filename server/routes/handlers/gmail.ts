// Gmail handlers (opIds gmail.*, gmailRoutes.*).
//
// The caller's own mailbox and routes only. A sign-in is the member's own, by
// cookie (user:self); the rest also takes their privileged agent, as
// Telegram's. The key goes in and never comes out.

import {
  fail,
  noContent,
  ok,
  type HandlerResult,
  type RouteHandler,
  type RouteHandlerContext,
} from "../executor.ts";
import {
  GMAIL_REPLY_MODES,
  GMAIL_WRITE_MODES,
  type GmailFinishReq,
  type GmailRouteCreateReq,
  type GmailRouteUpdateReq,
  type GmailSetup,
  type GmailSignInReq,
} from "../../../shared/gmail.ts";
import type { GmailRouteResult, GmailRoutes } from "../../gmail/routes.ts";
import type { GmailSupervisor } from "../../gmail/supervisor.ts";
import { MemberClosedError } from "../../member-removal.ts";

export interface GmailDeps {
  supervisor: GmailSupervisor;
  routes: GmailRoutes;
  // The callback is a GET, so the executor writes no audit row for it.
  auditSignIn(ctx: RouteHandlerContext): void;
  // The members who can open each room that this member can open.
  roomReaders(userId: string): Record<string, string[]>;
}

const ROUTE_ERROR_CODES = {
  400: "invalid_request",
  404: "not_found",
  409: "gmail_busy",
} as const;

function routeResult(res: GmailRouteResult) {
  if (res.ok) return ok(res.route);
  // A failure of the policy core: a 500 with its code (res.error).
  if (res.status === 500) return fail(500, res.error);
  if (res.noPermission) return fail(409, "gmail_no_permission", res.error);
  return fail(res.status, ROUTE_ERROR_CODES[res.status], res.error);
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const CLIENT_ID_RE = /^\d+-[\w-]+\.apps\.googleusercontent\.com$/;
const SECRET_RE = /^[\w-]{10,200}$/;

// The mode that the sign-in asks Google's permission for. Null: a bad field.
function parseReplies(body: unknown): Pick<GmailSignInReq, "replies"> | null {
  if (!isObject(body)) return null;
  const { replies } = body;
  if (replies === undefined) return {};
  if (!isObject(replies)) return null;
  const mode = GMAIL_WRITE_MODES.find((m) => m === replies.mode);
  const { routeId } = replies;
  if (!mode) return null;
  if (routeId === undefined) return { replies: { mode } };
  return typeof routeId === "string" ? { replies: { mode, routeId } } : null;
}

// A whole key, or none: then the stored one signs in again.
function parseKey(body: unknown): GmailSignInReq | null {
  if (!isObject(body)) return null;
  const { clientId, clientSecret, keyType } = body;
  if (
    clientId === undefined &&
    clientSecret === undefined &&
    keyType === undefined
  )
    return {};
  if (
    typeof clientId !== "string" ||
    typeof clientSecret !== "string" ||
    (keyType !== "web" && keyType !== "desktop")
  )
    return null;
  const key: GmailSignInReq & { clientId: string; clientSecret: string } = {
    clientId: clientId.trim(),
    clientSecret: clientSecret.trim(),
    keyType,
  };
  return CLIENT_ID_RE.test(key.clientId) && SECRET_RE.test(key.clientSecret)
    ? key
    : null;
}

// What the pasted address carries, or null when it is not the address that a
// sign-in ends on.
function parseFinish(body: unknown): URLSearchParams | null {
  const address = isObject(body)
    ? (body as Partial<GmailFinishReq>).address
    : undefined;
  if (typeof address !== "string" || !URL.canParse(address.trim())) return null;
  const { searchParams } = new URL(address.trim());
  return searchParams.has("state") &&
    (searchParams.has("code") || searchParams.has("error"))
    ? searchParams
    : null;
}

// The fields of a route body with their types checked; the routes module
// checks the match itself.
function parseRoute(body: unknown): GmailRouteUpdateReq | null {
  if (!isObject(body)) return null;
  const { name, agentId, match } = body;
  const replyMode = GMAIL_REPLY_MODES.find((mode) => mode === body.replyMode);
  if (
    (name !== undefined && typeof name !== "string") ||
    (agentId !== undefined && typeof agentId !== "string") ||
    (body.replyMode !== undefined && !replyMode)
  )
    return null;
  return {
    ...(name === undefined ? {} : { name }),
    ...(agentId === undefined ? {} : { agentId }),
    ...(match === undefined
      ? {}
      : { match: match as GmailRouteCreateReq["match"] }),
    ...(replyMode ? { replyMode } : {}),
  };
}

// Sends the browser back to the page with a fixed code that it reads, never
// with Google's own text.
function backToIntegrations(flag: string): HandlerResult {
  const target = `/integrations?gmailSignIn=${encodeURIComponent(flag)}`;
  return {
    kind: "response",
    response: new Response(null, {
      status: 303,
      headers: {
        Location: target,
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
      },
    }),
  };
}

const START_ERRORS = {
  no_key: [409, "gmail_no_key", "send the Google key"],
  no_https: [
    409,
    "gmail_no_https",
    "this office has no https address, so Google takes only a Desktop key here",
  ],
  paused: [409, "gmail_paused", "sign in with your company again first"],
} as const;

export function gmailHandlers(deps: GmailDeps): Record<string, RouteHandler> {
  const { supervisor, routes } = deps;
  // A handler of the caller's own mailbox.
  const own =
    (
      run: (
        userId: string,
        ctx: RouteHandlerContext,
      ) => HandlerResult | Promise<HandlerResult>,
    ): RouteHandler =>
    (ctx) => {
      const { userId } = ctx.identity;
      return userId ? run(userId, ctx) : fail(403, "forbidden");
    };
  return {
    "gmail.status": own((userId) => ok(supervisor.status(userId))),

    "gmail.setup": own((userId) => {
      const setup: GmailSetup = {
        redirectUri: supervisor.redirectUri("web"),
        rooms: deps.roomReaders(userId),
      };
      return ok(setup);
    }),

    "gmail.signIn": own((userId, ctx) => {
      const key = parseKey(ctx.body);
      const replies = parseReplies(ctx.body);
      if (!key || !replies)
        return fail(
          400,
          "invalid_request",
          'send clientId, clientSecret and keyType (web or desktop), as Google shows them, or none of them to sign in again; replies is {mode: "ask"}, with a routeId or without',
        );
      const started = supervisor.signIn(userId, { ...key, ...replies });
      if (started.ok) return ok(started.res);
      const [status, code, message] = START_ERRORS[started.error];
      return fail(status, code, message);
    }),

    "gmail.callback": own(async (userId, ctx) => {
      try {
        const result = await supervisor.finish(userId, ctx.query);
        if (!result.ok) return backToIntegrations(result.error);
        deps.auditSignIn(ctx);
        return backToIntegrations("ok");
      } catch (error) {
        if (error instanceof MemberClosedError) throw error;
        console.error("[gmail] a sign-in was not saved");
        return backToIntegrations("check_failed");
      }
    }),

    "gmail.finish": own(async (userId, ctx) => {
      const query = parseFinish(ctx.body);
      if (!query)
        return fail(
          400,
          "invalid_request",
          "send the whole address that the browser shows after the sign-in",
        );
      const result = await supervisor.finish(userId, query);
      return result.ok
        ? ok(result.status)
        : fail(409, "gmail_sign_in_failed", undefined, {
            reason: result.error,
          });
    }),

    "gmail.disconnect": own((userId) => {
      supervisor.disconnect(userId);
      return noContent();
    }),

    "gmail.labels": own(async (userId) => {
      try {
        return ok(await supervisor.labels(userId));
      } catch {
        return fail(502, "gmail_no_answer", "Gmail did not give its labels");
      }
    }),

    "gmailRoutes.list": own((userId) => ok(routes.list(userId))),

    "gmailRoutes.create": own((userId, ctx) => {
      const req = parseRoute(ctx.body);
      if (!req || req.name === undefined || req.agentId === undefined)
        return fail(400, "invalid_request");
      return routeResult(routes.create(userId, req as GmailRouteCreateReq));
    }),

    "gmailRoutes.update": own((userId, ctx) => {
      const { routeId } = ctx.params;
      const req = parseRoute(ctx.body);
      if (!routeId || !req || Object.keys(req).length === 0)
        return fail(400, "invalid_request");
      return routeResult(routes.update(userId, routeId, req));
    }),

    "gmailRoutes.delete": own((userId, ctx) => {
      const { routeId } = ctx.params;
      if (!routeId) return fail(400, "invalid_request");
      return routes.remove(userId, routeId)
        ? noContent()
        : fail(404, "not_found");
    }),
  };
}
