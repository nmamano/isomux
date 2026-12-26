// Remote MCP server handlers (opIds mcpServers.* and officeMcpServers.*;
// integrations loop, slice A2). The route table gates them as the secrets:
// cap integration:manage; member servers for the member or an office owner
// (integrationSelfOrOwner), office servers owner-only (integrationOfficeOwner),
// and the office list for members too (integrationOfficeReader), as a summary.
// The sign-in stays on user:env, which no agent holds.
//
// The URL of some hosted servers carries a token in its path, so no error
// echoes it, and the log line is fixed text. The list, create and update
// answers carry the whole URL to a human or an API token only: an agent gets
// the host (agentServerRow), and a member's office list has the host only.

import {
  bytes,
  created,
  fail,
  noContent,
  ok,
  type HandlerResult,
  type RouteHandler,
  memberIdOf,
} from "../executor.ts";
import {
  McpServerStoreUnreadableError,
  type McpServerChange,
  type McpServerStore,
} from "../../mcp-server-store.ts";
import {
  SecretStoreUnreadableError,
  type SecretScope,
} from "../../secret-store.ts";
import type { McpOAuth } from "../../mcp-oauth.ts";
import type {
  AgentMcpServerWire,
  McpServerCreateReq,
  McpServerUpdateReq,
  McpServerWire,
  OfficeMcpServerSummaryWire,
} from "../../../shared/contract-shapes.ts";
import { mcpServerHost } from "../../../shared/mcp-servers.ts";
import { askIdForSegment } from "../../../shared/office-links.ts";
import { mcpServerFailure, writeMcpServer } from "../../connection-writes.ts";
import { callerIsIntegrationOwner, memberSubject } from "./member-subject.ts";
import {
  pushOpenCodeSettings,
  type PushOpenCodeSettings,
} from "./opencode-settings.ts";

export interface McpServersDeps {
  store: McpServerStore;
  // The OAuth flow (integrations A2b). Every create, update and delete goes
  // through it, so the secrets a registration owns go with it.
  oauth: McpOAuth;
  // The audit row of a finished sign-in: the callback is a GET, which the
  // executor does not audit.
  auditSignIn: (ctx: Parameters<RouteHandler>[0], targets: string[]) => void;
  // A sign-in finished (step asks, task c71cb60f).
  signedIn?: () => void;
  isOfficeOwnerUserId: (userId: string) => boolean;
  userIdForUsername: (username: string) => string | null;
  usernameForUserId: (userId: string) => string | null;
  pushOpenCodeSettings?: PushOpenCodeSettings;
}

const CREATE_KEYS: string[] = [
  "name",
  "url",
  "secret",
  "note",
  "oauth",
] satisfies (keyof McpServerCreateReq)[];
const UPDATE_KEYS: string[] = [
  "url",
  "secret",
  "note",
  "oauth",
] satisfies (keyof McpServerUpdateReq)[];

// A member's view of an office server, by allowlist: the host, never the
// URL's path or query (they can carry a token) or the credential's name.
// mcpServerHost, as the integrations list (GET /api/me/connections) shows it.
function officeServerSummary(
  server: McpServerWire,
): OfficeMcpServerSummaryWire {
  return {
    name: server.name,
    host: mcpServerHost(server.url),
    note: server.note,
  };
}

// An agent's view of a server, on every route that returns one (Lead,
// 2026-10-14): the host in place of the URL, by allowlist. The one serializer
// for agent callers; a human or an API token gets the whole row.
export function agentServerRow(server: McpServerWire): AgentMcpServerWire {
  return {
    name: server.name,
    host: mcpServerHost(server.url),
    secret: server.secret,
    createdAt: server.createdAt,
    updatedAt: server.updatedAt,
    note: server.note,
    oauth: server.oauth,
  };
}

type Row = McpServerWire | AgentMcpServerWire;

function rowFor(ctx: Parameters<RouteHandler>[0]): (s: McpServerWire) => Row {
  // Only a human, by cookie or API token, gets the URL; every other caller (an
  // agent, an app) gets the host only: a URL can carry a token in its path or
  // query.
  return ctx.identity.scope === "user" || ctx.identity.scope === "api"
    ? (server) => server
    : agentServerRow;
}

function bodyWith(
  body: unknown,
  allowed: string[],
): Record<string, unknown> | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const keys = Object.keys(body);
  if (!keys.every((key) => allowed.includes(key))) return null;
  return body as Record<string, unknown>;
}

const invalidRequest = () =>
  fail(400, "invalid_request", "the request body has the wrong shape");

type Change = McpServerChange | { ok: false; kind: "secret_exists" };

function answer(
  change: Change,
  row: (server: McpServerWire) => Row,
  status: "ok" | "created" = "ok",
) {
  if (change.ok)
    return status === "created"
      ? created({ server: row(change.server) })
      : ok({ server: row(change.server) });
  const failure = mcpServerFailure(change);
  return fail(failure.status, failure.code, failure.message, failure.detail);
}

function guarded(handler: RouteHandler): RouteHandler {
  return async (ctx): Promise<HandlerResult> => {
    try {
      return await handler(ctx);
    } catch (err) {
      if (err instanceof McpServerStoreUnreadableError)
        return fail(500, "mcp_servers_unreadable", err.message);
      if (err instanceof SecretStoreUnreadableError)
        return fail(500, "secrets_unreadable", err.message);
      console.error("[mcp] an MCP servers request failed");
      return fail(500, "mcp_servers_failed");
    }
  };
}

// A save's answer, after the OpenCode push (task d4a7031e).
function savedIn(
  deps: McpServersDeps,
  scope: SecretScope,
): (result: HandlerResult) => HandlerResult {
  return (result) => {
    if (result.kind !== "error")
      pushOpenCodeSettings(deps.pushOpenCodeSettings, scope);
    return result;
  };
}

function scopedHandlers(
  deps: McpServersDeps,
  scopeOf: (ctx: Parameters<RouteHandler>[0]) => SecretScope | null,
): Record<"list" | "create" | "update" | "remove" | "signIn", RouteHandler> {
  return {
    list: (ctx) => {
      const scope = scopeOf(ctx);
      if (!scope) return fail(404, "not_found");
      const servers = deps.store.list(scope);
      if (
        scope.kind === "office" &&
        !callerIsIntegrationOwner(ctx, deps.isOfficeOwnerUserId)
      )
        return ok({ servers: servers.map(officeServerSummary) });
      return ok({ servers: servers.map(rowFor(ctx)) });
    },
    create: (ctx) => {
      const scope = scopeOf(ctx);
      if (!scope) return fail(404, "not_found");
      const body = bodyWith(ctx.body, CREATE_KEYS);
      if (!body) return invalidRequest();
      // writeMcpServer pushes (connection-writes.ts), as a value request's
      // save does.
      const result = writeMcpServer(deps, scope, body);
      return result.ok
        ? answer(result.change, rowFor(ctx), "created")
        : invalidRequest();
    },
    update: (ctx) => {
      const scope = scopeOf(ctx);
      if (!scope) return fail(404, "not_found");
      const body = bodyWith(ctx.body, UPDATE_KEYS);
      if (!body || Object.keys(body).length === 0) return invalidRequest();
      const result = deps.oauth.update(scope, ctx.params.name ?? "", body);
      return result.ok
        ? savedIn(deps, scope)(answer(result.change, rowFor(ctx)))
        : invalidRequest();
    },
    remove: (ctx) => {
      const scope = scopeOf(ctx);
      if (!scope) return fail(404, "not_found");
      return deps.oauth.remove(scope, ctx.params.name ?? "")
        ? savedIn(deps, scope)(noContent())
        : fail(404, "not_found");
    },
    // The authorization URL for the browser of the person who starts the
    // flow (the member, or an owner for a member's server); no token in it.
    // That person, the caller, finishes it. An {askId} sends the browser
    // back to that ask card (task e3d1bc63); the id goes into the landing
    // page, so it must have an ask id's shape.
    signIn: async (ctx) => {
      const userId = memberIdOf(ctx);
      const body = ctx.body ?? {};
      if (typeof body !== "object" || Array.isArray(body))
        return invalidRequest();
      const { askId } = body as { askId?: unknown };
      if (
        askId !== undefined &&
        (typeof askId !== "string" || !askIdForSegment(askId))
      )
        return invalidRequest();
      const scope = scopeOf(ctx);
      if (!scope) return fail(404, "not_found");
      const result = await deps.oauth.startSignIn(
        scope,
        ctx.params.name ?? "",
        userId,
        askId,
      );
      if (result.ok) return ok({ authorizationUrl: result.authorizationUrl });
      if (result.reason === "not_found") return fail(404, "not_found");
      return fail(
        result.reason === "not_oauth" ? 409 : 502,
        "sign_in_failed",
        "the sign-in could not start",
        { reason: result.reason },
      );
    },
  };
}

// Where the callback sends the browser back: the ask card the sign-in
// started from, else the integrations page, with a fixed code the page
// reads. Never the authorization server's own text. The ask id has an ask
// id's shape (checked at the start), so it is safe in the attribute.
function backToIntegrations(flag: string, askId?: string): HandlerResult {
  const page = askId ? `/inbox/asks/${askId}` : "/integrations";
  const target = `${page}?mcpSignIn=${encodeURIComponent(flag)}`;
  const html = `<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=${target}"><a href="${target}">Isomux</a>\n`;
  return bytes(new TextEncoder().encode(html), "text/html; charset=utf-8", {
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
  });
}

function callbackHandler(deps: McpServersDeps): RouteHandler {
  return async (ctx) => {
    const userId = memberIdOf(ctx);
    // The person who started the flow must still be allowed the scope: an
    // office server, an owner; another member's server, an owner too.
    const result = await deps.oauth.finishSignIn(userId, ctx.query, (scope) =>
      scope.kind === "user" && scope.userId === userId
        ? true
        : deps.isOfficeOwnerUserId(userId),
    );
    if (!result.ok) return backToIntegrations(result.reason, result.askId);
    // The row names the scope: "office", or the member's username, as the
    // other member routes do.
    const subject =
      result.scope.kind === "office"
        ? "office"
        : deps.usernameForUserId(result.scope.userId);
    deps.auditSignIn(ctx, [result.name, ...(subject ? [subject] : [])]);
    // The sign-in completes the server's headers, so the OpenCode servers
    // take them as after a save. The redirect carries no field.
    pushOpenCodeSettings(deps.pushOpenCodeSettings, result.scope);
    deps.signedIn?.();
    return backToIntegrations("ok", result.askId);
  };
}

export function mcpServersHandlers(
  deps: McpServersDeps,
): Record<string, RouteHandler> {
  const member = scopedHandlers(deps, memberSubject(deps.userIdForUsername));
  // The route has checked integrationOfficeOwner, or integrationOfficeReader
  // for the list.
  const office = scopedHandlers(deps, () => ({ kind: "office" }));
  const handlers: Record<string, RouteHandler> = {
    "mcpServers.list": member.list,
    "mcpServers.create": member.create,
    "mcpServers.update": member.update,
    "mcpServers.delete": member.remove,
    "officeMcpServers.list": office.list,
    "officeMcpServers.create": office.create,
    "officeMcpServers.update": office.update,
    "officeMcpServers.delete": office.remove,
    "mcpServers.signIn": member.signIn,
    "officeMcpServers.signIn": office.signIn,
    "mcpOAuth.callback": callbackHandler(deps),
  };
  return Object.fromEntries(
    Object.entries(handlers).map(([opId, h]) => [opId, guarded(h)]),
  );
}
