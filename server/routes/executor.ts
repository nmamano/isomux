import {
  notedAuditTargets,
  notedPromptContent,
  notedAuditMember,
  withAuditContext,
} from "../audit-context.ts";
import { authorizeGuard } from "../policy/route-guard.ts";
import { AppRegistryError } from "../app-registry.ts";
import { WebhookRegistryError } from "../webhooks/registry.ts";
import type { ExecutorAudit } from "./audit.ts";
// HTTP executor. The single pipeline that consumes the typed route
// table for the migrated /api surface. Given a matched route + a resolved
// identity, it runs:
//
//   authorize(route.auth) -> route safeIds -> route preconditions -> idempotency.run(handler) -> render
//
// ORDER MATTERS: authorize + preconditions run on EVERY
// call and are NEVER cached, so a transient permission / last-owner / invite-
// ownership change re-evaluates on a retry. Idempotency wraps ONLY the handler,
// and only for a MUTATING method carrying an Idempotency-Key; GETs and keyless
// requests run uncached. Error results are surfaced as a throw inside the
// idempotency wrapper so failures are never cached (a retry re-runs).
//
// SEPARATION: the executor is ignorant of managers / auth internals. It depends
// only on the slim ExecutorDeps (guardDeps, idempotency, the opId->handler map,
// the precondition enforcer map). Resource handlers receive a RouteHandlerContext
// and return a typed HandlerResult; the executor owns the wire envelope, status
// codes, and idempotency-response storage. See
// internal-docs/generic-runtime-refactor.md -> Conventions (Error envelope,
// Idempotency, Two-stage authorization, Double-signal).

import type { RouteAuth, RouteDef, RoutePrecondition } from "./table.ts";
import type { SafeIdField } from "./route-def.ts";
import type { RouteMatch } from "./match.ts";
import type { Identity } from "../identity/index.ts";
import { repliesOnlyTokenText } from "../api-token-refusals.ts";
import { agentWriteRefusal } from "../identity/agent-fit.ts";
import { memberReachRefusal } from "../identity/member-reach.ts";
import {
  decide,
  POLICY_ENGINE_ERROR,
  POLICY_FACTS_INVALID,
  POLICY_IDS,
} from "../policy/core.ts";
import { routeRequest } from "../policy/facts.ts";
import {
  ALLOW,
  type AuthzOutcome,
  type GuardDeps,
} from "../identity/guards.ts";
import type { IdempotencyCache } from "../transport/idempotency.ts";
import { readPlainTextForm } from "../../shared/plain-text-form.ts";
import {
  intersectAreas,
  REPLIES_ONLY_READ_AREAS,
  type ApiTokenLimits,
  type RouteTokenArea,
} from "../../shared/api-token-limits.ts";
import type { DecisionAnswer } from "../policy/core.ts";
import {
  assertMemberOpen,
  memberClosed,
  MemberClosedError,
} from "../member-removal.ts";
import { isSafeId, type SafeId } from "../safe-id.ts";

// A typed union so resource handlers do not construct a Response; the executor
// renders it (status, envelope, idempotency storage). `file` is for byte/stream
// responses (agents.getFile); `response` is the exception, for a Response the
// handler must build itself: a live stream (voice.speak), and the browser
// handshake of apps.mintSignIn, whose plain-text bodies, 302 and
// Referrer-Policy come from server/app-host-responses.ts, shared with the app
// hosts. Its body can be read once, so an Idempotency-Key never replays it.
// Everything else is JSON / no-content / an error envelope.
export type HandlerErrorStatus =
  | 400
  | 401
  | 403
  | 404
  | 405
  | 409
  | 413
  | 415
  | 422
  | 429
  | 500
  | 501
  | 502
  | 503
  | 504;
export type HandlerResult =
  | { kind: "json"; status?: number; body: unknown }
  | {
      kind: "bytes";
      body: Uint8Array<ArrayBuffer>;
      contentType: string;
      headers?: Record<string, string>;
    }
  | { kind: "noContent" }
  | { kind: "response"; response: Response }
  | {
      kind: "file";
      path: string;
      contentType: string;
      headers?: Record<string, string>;
    }
  | {
      kind: "error";
      status: HandlerErrorStatus;
      code: string;
      message?: string;
      // Extra fields spread into the envelope's `error` object alongside
      // code/message - for a structured failure that must carry data past the
      // envelope (e.g. the editor's 409 stale-save `currentMtime`).
      detail?: Record<string, unknown>;
    };

// Convenience constructors so handlers stay terse and never hand-roll an
// envelope shape.
export const ok = (body: unknown, status?: number): HandlerResult => ({
  kind: "json",
  body,
  status,
});
export const created = (body: unknown): HandlerResult => ({
  kind: "json",
  body,
  status: 201,
});
export const noContent = (): HandlerResult => ({ kind: "noContent" });
export const bytes = (
  body: Uint8Array<ArrayBuffer>,
  contentType: string,
  headers?: Record<string, string>,
): HandlerResult => ({ kind: "bytes", body, contentType, headers });
// Byte/stream response (agents.getFile). The executor renders it via Bun.file();
// the handler stays out of the Response-building business, same as the JSON ones.
export const file = (
  path: string,
  contentType: string,
  headers?: Record<string, string>,
): HandlerResult => ({ kind: "file", path, contentType, headers });
export const fail = (
  status: HandlerErrorStatus,
  code: string,
  message?: string,
  detail?: Record<string, unknown>,
): HandlerResult => ({ kind: "error", status, code, message, detail });

// The answer of a handler decision (server/policy/records.ts, calls.ts) as
// a handler result: null when allowed, the handler's 403 when refused, and a 500 with
// the code and no message on a policy core failure.
export const decisionRefusal = (
  answer: DecisionAnswer,
  code: string,
  message?: string,
): HandlerResult | null =>
  answer === true
    ? null
    : answer === false
      ? fail(403, code, message)
      : fail(500, answer);

// What every resource handler / precondition sees. `body` is the parsed JSON
// body (undefined for GET / multipart / empty); `rawBody` is the exact received
// bytes (hashed for idempotency); `req` is passed through for the multipart
// (upload) and file-streaming edges that need it directly.
export interface RouteHandlerContext {
  identity: Identity;
  params: Record<string, string>;
  body: unknown;
  rawBody: string;
  query: URLSearchParams;
  req: Request;
  // The caller's own cookie-session hash, supplied by the /api dispatch from the
  // already-resolved auth result (NOT re-derived here - the executor stays a leaf
  // carrying a string, never re-validating cookies). Present only for a cookie
  // (USER) caller; absent for a bearer (agent/run) caller. Used by routes that
  // act on the caller's OWN session (sessions.logout) and the logout lockout
  // precondition; a route that doesn't need it simply ignores it.
  callerSessionIdHash?: string;
  // "mcp" when the request is a tool call of the /mcp endpoint
  // (server/mcp-endpoint.ts), which dispatches each tool through this executor;
  // "ask" when a member runs an ask's action (asks.runAction), whose ask id
  // the audit row names.
  via?: "mcp" | "ask";
  askId?: string;
  // "text" when the body was built from the text/plain form (its query and
  // text), so a handler can tell a list parameter from a JSON array.
  form?: "text";
  // The caller's member, on a route with `member: true` (RouteAuth): the
  // executor sets it after authorization. Read it with memberIdOf.
  memberId?: string;
  // The calling agent itself, on a route with `agent: true` (RouteAuth): the
  // executor sets it after authorization. Read it with agentIdOf.
  agentId?: string;
  // The checked fields of the row's `safeIds`: the executor sets it after
  // authorization. Read one with safeIdOf or optionalSafeIdOf.
  safeIds?: ReadonlyMap<string, CheckedId>;
  // The request's credential read again now and every check authorizeRoute
  // ran before the handler run again on it, with the live office: for a
  // handler that waits (a lock, a queue) before its effect. The identity as it
  // is now, or the refusal. The executor sets it.
  authorizeAgain?: () => { identity: Identity } | { refusal: HandlerResult };
  // The request's credential read again now, with no guard: only for a
  // handler that runs another route as the caller through the executor,
  // which runs that route's own guards (asks.runAction). A handler that
  // checks again itself uses authorizeAgain. The executor sets it.
  resolveAgain?: () => Identity | null;
}

// The caller authorized again for a dep that waits before its write (task
// 14968e3e): `stillAllowed` for the dep, and the refusal it kept, which is
// the answer whatever the dep returned.
export function authorizeAtWrite(ctx: RouteHandlerContext): {
  stillAllowed: () => boolean;
  refusal: () => HandlerResult | null;
} {
  let refusal: HandlerResult | null = null;
  return {
    stillAllowed: () => {
      const again = ctx.authorizeAgain
        ? ctx.authorizeAgain()
        : { refusal: fail(500, "internal") };
      if ("refusal" in again) {
        refusal = again.refusal;
        return false;
      }
      return true;
    },
    refusal: () => refusal,
  };
}

// For a handler that waited since its authorization and now writes to a record
// that can have passed to another owner meanwhile: the refusal of the caller
// authorized again, or null. Throws MemberClosedError when the caller's member
// is being removed: they can still own the record then, and it passes to the
// heir as they leave it.
export function refusalAfterWait(
  ctx: RouteHandlerContext,
): HandlerResult | null {
  const again = ctx.authorizeAgain?.();
  if (again && "refusal" in again) return again.refusal;
  assertMemberOpen(ctx.identity.userId);
  return null;
}

// The member a `member: true` route acts for. Its guard admits only an
// identity with a userId, so a missing one is a bug: the throw is a 500
// internal, as is a call on a route that did not declare `member`.
export function memberIdOf(ctx: RouteHandlerContext): string {
  if (ctx.memberId === undefined)
    throw new Error("memberIdOf on a route without member: true");
  return ctx.memberId;
}

// The agent an `agent: true` route acts for: the caller itself. Its guard
// admits only an agent identity with an id, so a missing one is a bug: the
// throw is a 500 internal, as is a call on a route that did not declare
// `agent`.
export function agentIdOf(ctx: RouteHandlerContext): string {
  if (ctx.agentId === undefined)
    throw new Error("agentIdOf on a route without agent: true");
  return ctx.agentId;
}

// A field of the row's `safeIds`, as the executor checked it. Throws (500
// internal) for a name the row does not declare and for an absent field.
export function safeIdOf(ctx: RouteHandlerContext, name: string): SafeId {
  const id = optionalSafeIdOf(ctx, name);
  if (id === null) throw new Error(`the request has no safe id "${name}"`);
  return id;
}

// The same for an `optional` field: null when the request has none.
export function optionalSafeIdOf(
  ctx: RouteHandlerContext,
  name: string,
): SafeId | null {
  return safeIdEntry(ctx, name).id;
}

// The 404 for an unknown id: the one the executor gives for a bad shape.
export function unknownId(
  ctx: RouteHandlerContext,
  name: string,
): HandlerResult {
  const { unknown } = safeIdEntry(ctx, name);
  return fail(404, unknown.code, unknown.message);
}

interface CheckedId {
  id: SafeId | null;
  unknown: SafeIdField["unknown"];
}

function safeIdEntry(ctx: RouteHandlerContext, name: string): CheckedId {
  const entry = ctx.safeIds?.get(name);
  if (!entry) throw new Error(`"${name}" is not in the route's safeIds`);
  return entry;
}

// Checks the row's `safeIds` on the request: the ids, or the refusal.
function readSafeIds(
  route: RouteDef,
  ctx: RouteHandlerContext,
): ReadonlyMap<string, CheckedId> | { refusal: HandlerResult } {
  const checked = new Map<string, CheckedId>();
  for (const [name, field] of Object.entries(route.safeIds ?? {})) {
    let value: unknown;
    if (field.in === "path") value = ctx.params[name];
    else if (field.in === "query") value = ctx.query.get(name) ?? undefined;
    else {
      const { body } = ctx;
      const isObject =
        typeof body === "object" && body !== null && !Array.isArray(body);
      if (isObject) value = (body as Record<string, unknown>)[name];
      if (
        value === undefined
          ? !field.optional || (body !== undefined && !isObject)
          : typeof value !== "string" || value === ""
      )
        return {
          refusal: fail(422, "invalid_request", `${name} is required`),
        };
    }
    if (value === undefined && field.optional) {
      checked.set(name, { id: null, unknown: field.unknown });
      continue;
    }
    if (typeof value !== "string" || !isSafeId(value))
      return {
        refusal: fail(404, field.unknown.code, field.unknown.message),
      };
    checked.set(name, { id: value, unknown: field.unknown });
  }
  return checked;
}

export type RouteHandler = (
  ctx: RouteHandlerContext,
) => HandlerResult | Promise<HandlerResult>;

// A precondition returns an error HandlerResult to REJECT, or null to PASS. It
// is a live-state semantic check (not pure authz) and runs after authorize.
export type PreconditionFn = (
  ctx: RouteHandlerContext,
) => HandlerResult | null | Promise<HandlerResult | null>;

// A call that authorizeRoute refused, with the identity it judged.
export interface RefusedCall {
  route: RouteMatch["route"];
  identity: Identity;
  params: Readonly<Record<string, string>>;
  refusal: HandlerResult;
}

export interface ExecutorDeps {
  audit: ExecutorAudit;
  guardDeps: GuardDeps;
  idempotency: IdempotencyCache;
  handlers: ReadonlyMap<string, RouteHandler>;
  preconditions: ReadonlyMap<RoutePrecondition, PreconditionFn>;
  // Hears each refusal of a real call. A throw changes no answer.
  onRefused?: (call: RefusedCall) => void;
}

// Internal control-flow signal: a handler that returns an error result is thrown
// as this inside the idempotency wrapper so the cache treats it as a failure
// (evict, don't store) and a retry re-runs. Caught by executeRoute and rendered.
class HandlerErrorSignal extends Error {
  constructor(
    public readonly result: Extract<HandlerResult, { kind: "error" }>,
  ) {
    super(result.code);
    this.name = "HandlerErrorSignal";
  }
}

const JSON_HEADERS = { "Content-Type": "application/json" } as const;

// Render a HandlerResult to a Response. The ONLY place a /api Response is built.
function render(result: HandlerResult): Response {
  switch (result.kind) {
    case "json":
      return new Response(JSON.stringify(result.body), {
        status: result.status ?? 200,
        headers: JSON_HEADERS,
      });
    case "noContent":
      return new Response(null, { status: 204 });
    case "response":
      return result.response;
    case "bytes":
      return new Response(result.body, {
        status: 200,
        headers: {
          "Content-Type": result.contentType,
          ...(result.headers ?? {}),
        },
      });
    case "error":
      return new Response(
        JSON.stringify({
          // Spread detail FIRST so the canonical code/message always win - a
          // (future, user-influenced) detail key can never clobber them.
          error: {
            ...result.detail,
            code: result.code,
            message: result.message ?? result.code,
          },
        }),
        { status: result.status, headers: JSON_HEADERS },
      );
    case "file":
      return new Response(Bun.file(result.path), {
        status: 200,
        headers: {
          "Content-Type": result.contentType,
          ...(result.headers ?? {}),
        },
      });
  }
}

// Build a standalone error Response in the /api envelope, for dispatch-entry
// rejections (auth failures, an uncaught executor throw) that never reach a
// handler. Keeps the {error:{code,message}} envelope defined in exactly ONE
// place (render) so the entrypoint and the handlers can't drift.
export function errorResponse(
  status: HandlerErrorStatus,
  code: string,
  message?: string,
): Response {
  return render(fail(status, code, message));
}

// Map a route's declared auth to an AuthzOutcome: the Cedar rules decide stage
// 1 and the route's guard (server/policy/route-guard.ts); `public` is
// unreachable here (served around the dispatcher) but kept total.
//
// A damaged app or webhook registry throws from the guard's owner lookups
// (route-guard.ts loadGuardFacts). That throw becomes the registry's own
// answer, registry_corrupt with its recovery advice, as the handlers and the
// list routes give it; any other throw propagates (500 internal).
//
// Exported for the route-table contract tests, which walk EVERY route with a
// given identity and would otherwise have to restate this mapping - and a test
// that restates the thing it is checking stops checking it.
export function runAuthorize(
  auth: RouteAuth,
  identity: Identity,
  params: Record<string, string>,
  body: unknown,
  guardDeps: GuardDeps,
): AuthzOutcome {
  if (auth.kind === "public") return ALLOW;
  try {
    return authorizeGuard(auth, identity, params, body, guardDeps);
  } catch (err) {
    if (
      (err instanceof AppRegistryError ||
        err instanceof WebhookRegistryError) &&
      err.code === "registry_corrupt"
    )
      return {
        ok: false,
        status: 500,
        code: "registry_corrupt",
        message: err.message,
      };
    throw err;
  }
}

// The message of a refusal for `identity`'s limits: a member's pack, or an
// API token's limits. Chat commands refuse with it too (task 79d755d7).
export function limitsRefusalMessage(identity: Identity): string {
  return identity.scope === "user"
    ? "Your permission pack does not allow this action."
    : "This API token's limits do not allow this action.";
}

// Whether `route` is one of an app's own routes (auth guard appScope): the
// owner agent's slider limits never cut these (Identity.ownerAgent).
export function isAppOwnRoute(route: { auth: RouteAuth }): boolean {
  return route.auth.kind !== "public" && route.auth.guard === "appScope";
}

// The token limits `identity` meets on `route`: its own, cut by its owner
// agent's below Standard (an app's inherited routes only).
export function routeLimitsOf(
  identity: Identity,
  route: { auth: RouteAuth },
): ApiTokenLimits | undefined {
  const owner = identity.ownerAgent?.limits.areas;
  const own = identity.apiTokenLimits;
  if (!owner || isAppOwnRoute(route)) return own;
  return {
    ...own,
    areas: own?.areas ? intersectAreas(own.areas, owner) : owner,
  };
}

// Whether the body is an object with no field outside `fields`.
function holdsOnly(body: unknown, fields: readonly string[]): boolean {
  return (
    typeof body === "object" &&
    body !== null &&
    !Array.isArray(body) &&
    Object.keys(body).every((key) => fields.includes(key))
  );
}

// What the route asks of this caller for this body (RouteTokenArea.sessionLevel
// and sessionFields).
function tokenAreaFor(
  identity: Identity,
  tokenArea: RouteTokenArea | undefined,
  body: unknown,
): RouteTokenArea | undefined {
  if (typeof tokenArea !== "object") return tokenArea;
  const { sessionLevel, sessionFields, ...area } = tokenArea;
  return sessionLevel !== undefined &&
    identity.scope === "user" &&
    (sessionFields === undefined || holdsOnly(body, sessionFields))
    ? { ...area, level: sessionLevel }
    : area;
}

// Whether `identity` may call `route` with these params: every check the
// executor runs before the preconditions and the handler. Returns the refusal,
// or null to go on. Exported so a handler can ask whether a caller passes
// another route (memory writes follow agents.setInstructions).
export function authorizeRoute(
  route: RouteMatch["route"],
  identity: Identity,
  params: Record<string, string>,
  body: unknown,
  guardDeps: GuardDeps,
): HandlerResult | null {
  // A limited API token is refused a route outside its areas before any guard
  // runs, so a refused call learns nothing about the resource. The detail names
  // what to grant; the route-to-area map is public. A replies-only token writes
  // to an agent only as a reply (a send, an abort or a queue cancel) and only
  // once that agent wrote to it: every other agent write is an order. It
  // writes in no full-access area and manages no agent either
  // (server/policy/rules/route.cedar).
  const tokenArea = tokenAreaFor(identity, route.tokenArea, body);
  const limits = decide(
    routeRequest(
      "route.call",
      routeLimitsOf(identity, route),
      tokenArea,
      identity.apiTokenId !== undefined &&
        guardDeps.apiTokenHeardFrom(identity.apiTokenId, params.id ?? ""),
    ),
  );
  // A failure of the policy core is a bug, not a refusal (core.ts).
  if (
    !limits.allow &&
    (limits.code === POLICY_FACTS_INVALID ||
      limits.code === POLICY_ENGINE_ERROR)
  )
    return fail(500, limits.code);
  if (!limits.allow && limits.rule === POLICY_IDS.repliesOnly)
    return fail(
      403,
      "forbidden",
      repliesOnlyTokenText(
        guardDeps.apiTokenRefusalCase?.(
          identity.apiTokenId ?? "",
          params.id ?? "",
        ) ?? "otherManager",
        identity.apiTokenId ?? "",
      ),
      { area: "agents", level: "write", repliesOnly: true },
    );
  // A replies-only token writes in no full-access area and manages no agent:
  // its identity holds those areas at read at most (repliesOnlyLimits), and
  // route.cedar forbids it too. The detail says why, not what to grant.
  if (
    !limits.allow &&
    identity.apiTokenLimits?.repliesOnly === true &&
    typeof tokenArea === "object" &&
    tokenArea.level === "write" &&
    REPLIES_ONLY_READ_AREAS.has(tokenArea.area)
  )
    return fail(
      403,
      "forbidden",
      "This API token may only reply, so it cannot write in this area.",
      { area: tokenArea.area, level: "write", repliesOnly: true },
    );
  if (!limits.allow)
    return fail(
      403,
      "forbidden",
      limitsRefusalMessage(identity),
      typeof tokenArea === "object" ? { ...tokenArea } : undefined,
    );

  const authz = runAuthorize(route.auth, identity, params, body, guardDeps);
  // A route may give the reason for every refusal of its guard stage.
  if (!authz.ok)
    return fail(
      authz.status,
      authz.code,
      authz.status === 403 && authz.code === "forbidden"
        ? (route.forbiddenMessage ?? authz.message)
        : authz.message,
    );

  // A sender with a permission pack writes only to agents that fit inside it
  // (server/identity/agent-fit.ts).
  const refusal = agentWriteRefusal(identity, route, params, body, guardDeps);
  if (refusal) return fail(refusal.status, refusal.code, refusal.message);
  // A member with their own OS user reaches no office-user process
  // (server/identity/member-reach.ts).
  const reach = memberReachRefusal(identity, route, params, body, guardDeps);
  if (reach) return fail(reach.status, reach.code, reach.message);
  return null;
}

// The request's query as the handler gets it: a read of a name the row does
// not declare (RouteDef.query) throws, as a declared precondition with no
// enforcer does. keys() and toString() give every name, so a handler can
// refuse the unknown ones.
class DeclaredQuery extends URLSearchParams {
  readonly #opId: string;
  readonly #names: ReadonlySet<string>;

  constructor(query: URLSearchParams, route: RouteDef) {
    super(query);
    this.#opId = route.opId;
    this.#names = new Set(route.query);
  }

  #declared(name: string): string {
    if (!this.#names.has(name))
      throw new Error(
        `query parameter "${name}" is not declared (route ${this.#opId})`,
      );
    return name;
  }

  override get(name: string): string | null {
    return super.get(this.#declared(name));
  }
  override getAll(name: string): string[] {
    return super.getAll(this.#declared(name));
  }
  override has(name: string, value?: string): boolean {
    this.#declared(name);
    return value === undefined ? super.has(name) : super.has(name, value);
  }
  override forEach(
    callback: (value: string, key: string, parent: URLSearchParams) => void,
  ): void {
    for (const [key, value] of this.entries()) callback(value, key, this);
  }
  override *entries(): URLSearchParamsIterator<[string, string]> {
    for (const [key, value] of super.entries())
      yield [this.#declared(key), value];
  }
  override *values(): URLSearchParamsIterator<string> {
    for (const [, value] of this.entries()) yield value;
  }
  override [Symbol.iterator](): URLSearchParamsIterator<[string, string]> {
    return this.entries();
  }
}

// The answer when the request's credential no longer admits it: the front
// door's 401.
function credentialRefusal(): HandlerResult {
  return fail(401, "unauthenticated", "unauthenticated");
}

function memberClosedRefusal(err = new MemberClosedError()): HandlerResult {
  return fail(409, err.code, err.message);
}

// The front door of a member who is being removed: their browser, tokens and
// agents write nothing, and may sign out. A first line only: a request that
// waits passes here before the removal, so each write that can come after a
// wait asks member-removal.ts itself. Outside authorizeRoute: the removal
// authorizes its own caller again, who can be the member.
function closedToWrites(route: { opId: string }, identity: Identity): boolean {
  return route.opId !== "sessions.logout" && memberClosed(identity.userId);
}

// Execute a matched route for a resolved (non-null) identity. The caller
// (server/office-front-door.ts fetch handler) is responsible for resolving identity and for
// only dispatching routes that have a registered handler.
export async function executeRoute(
  match: RouteMatch,
  req: Request,
  identity: Identity,
  deps: ExecutorDeps,
  // Per-request context the dispatch supplies alongside the identity. An options
  // object (not a positional arg) so future request-context fields extend it
  // without re-threading every call site.
  opts: {
    // The caller's identity as it is now, from the same credential, or null
    // when that credential no longer admits it. Called after the body read.
    resolveAgain: () => Identity | null;
    callerSessionIdHash?: string;
    via?: "mcp" | "ask";
    askId?: string;
  },
): Promise<Response> {
  const { route, params } = match;
  const method = req.method;
  const url = new URL(req.url);

  // Public routes are the cookie-minting login/static surface and are served
  // AROUND the dispatcher; if one is ever matched here, 404 rather than allow an
  // unintended auth bypass.
  if (route.auth.kind === "public") {
    return render(fail(404, "not_found"));
  }

  // Read the body exactly once (skip GET/HEAD and multipart - multipart is
  // consumed by the handler via req.formData()). A present-but-unparseable JSON
  // body is a 400 before any auth, matching today's handlers. A route with
  // plainText also takes a text/plain body (see shared/plain-text-form.ts); a
  // malformed query on that form is a 422 before any auth, too.
  const contentType = req.headers.get("content-type") ?? "";
  const isMultipart = contentType.includes("multipart/form-data");
  // A binary route (an image upload) reads `req` itself, after authorization,
  // so an unauthorized caller never makes the server buffer its body.
  const isBinary = route.body === "binary";
  const isGet = method === "GET" || method === "HEAD";
  let rawBody = "";
  let body: unknown = undefined;
  // What Idempotency-Key compares: the received bytes, or for the plain-text
  // form the fields built from body and query, so a changed option conflicts.
  let bodyFingerprint = "";
  let textForm = false;
  if (!isGet && !isMultipart && !isBinary) {
    rawBody = await req.text();
    bodyFingerprint = rawBody;
    const form = route.plainText
      ? readPlainTextForm(
          route.plainText.params,
          contentType,
          url.search,
          rawBody,
        )
      : ({ kind: "json" } as const);
    if (form.kind === "error") {
      return render(fail(form.status, form.code, form.message));
    }
    if (form.kind === "text") {
      textForm = true;
      body = form.body;
      bodyFingerprint = JSON.stringify(form.body);
    } else if (rawBody.length > 0) {
      try {
        body = JSON.parse(rawBody);
      } catch {
        return render(
          fail(400, "invalid_json", "Request body is not valid JSON"),
        );
      }
    }
  }

  // The front door resolved the credential before the body arrived, and the
  // sender decides how long that takes: read it again now, so a revoke, an
  // expiry or a pack change in between applies (task 6998dc65). Every check
  // below runs on this identity.
  const now = opts.resolveAgain();
  if (!now) return render(credentialRefusal());
  identity = now;

  // authorizeRoute for this call; the office hears a refusal.
  const authorize = (who: Identity): HandlerResult | null => {
    const refusal = authorizeRoute(route, who, params, body, deps.guardDeps);
    if (refusal) {
      try {
        deps.onRefused?.({ route, identity: who, params, refusal });
      } catch (err) {
        console.error(`[executor] ${route.opId}: onRefused threw:`, err);
      }
    }
    return refusal;
  };

  const ctx: RouteHandlerContext = {
    identity,
    params,
    body,
    rawBody,
    query: new DeclaredQuery(url.searchParams, route),
    req,
    callerSessionIdHash: opts.callerSessionIdHash,
    via: opts.via,
    askId: opts.askId,
    ...(textForm ? { form: "text" as const } : {}),
    resolveAgain: opts.resolveAgain,
    authorizeAgain: () => {
      const again = opts.resolveAgain();
      if (!again) return { refusal: credentialRefusal() };
      const refusal = authorize(again);
      return refusal ? { refusal } : { identity: again };
    },
  };

  const refused = authorize(identity);
  if (refused) return render(refused);
  if (!isGet && closedToWrites(route, identity))
    return render(memberClosedRefusal());
  // A member route's guard admits only an identity with a userId
  // (MEMBER_GUARDS): a null here is a bug, not a refusal.
  if (route.auth.member) {
    if (!identity.userId) {
      console.error(
        `[executor] ${route.opId}: a member route admitted an identity with no member (${identity.scope})`,
      );
      return render(fail(500, "internal"));
    }
    ctx.memberId = identity.userId;
  }
  // An agent route's guard admits only an agent with an id (AGENT_GUARDS).
  if (route.auth.agent) {
    if (identity.scope !== "agent" || !identity.agentId) {
      console.error(
        `[executor] ${route.opId}: an agent route admitted an identity that is not an agent (${identity.scope})`,
      );
      return render(fail(500, "internal"));
    }
    ctx.agentId = identity.agentId;
  }

  const safeIds = readSafeIds(route, ctx);
  if ("refusal" in safeIds) return render(safeIds.refusal);
  ctx.safeIds = safeIds;

  // A handler that reads the body itself (multipart, binary) gets it only
  // after the credential is read and authorized again at its end; a refusal
  // errors the read and is the answer, whatever the handler returns. The rule
  // this relies on: such a handler reads the body to its end, or refuses,
  // before it writes anything.
  let bodyRefusal: HandlerResult | null = null;
  if (!isGet && (isMultipart || isBinary) && req.body) {
    ctx.req = new Request(req.url, {
      method,
      headers: req.headers,
      signal: req.signal,
      body: req.body.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          flush: (controller) => {
            const after = opts.resolveAgain();
            const refusal = !after
              ? credentialRefusal()
              : (authorize(after) ??
                (closedToWrites(route, after) ? memberClosedRefusal() : null));
            if (refusal) {
              bodyRefusal = refusal;
              controller.error(new Error("refused after the request body"));
              return;
            }
            ctx.identity = after!;
          },
        }),
      ),
      duplex: "half",
    } as RequestInit);
  }

  for (const pid of route.preconditions ?? []) {
    const fn = deps.preconditions.get(pid);
    if (!fn) {
      // A declared precondition with no registered enforcer is a wiring gap, not
      // a silent pass - fail closed so a contract test surfaces it.
      throw new Error(
        `executeRoute: no enforcer registered for precondition "${pid}" (route ${route.opId})`,
      );
    }
    const outcome = await fn(ctx);
    if (outcome) return render(outcome);
  }

  const handler = deps.handlers.get(route.opId);
  if (!handler) return render(fail(404, "not_found"));

  const idempotencyKey =
    !isGet && !isMultipart && !isBinary
      ? req.headers.get("Idempotency-Key")
      : null;

  try {
    const outcome = await deps.idempotency.run<HandlerResult>(
      {
        identity,
        method,
        opId: route.opId,
        idempotencyKey,
        bodyFingerprint,
      },
      async () => {
        const actor =
          !isGet && route.audit?.owner !== "none"
            ? deps.audit.actor(ctx)
            : undefined;
        const run = async () => {
          let result: HandlerResult;
          try {
            result = await handler(ctx);
          } catch (err) {
            if (!bodyRefusal) throw err;
            result = bodyRefusal;
          }
          if (bodyRefusal) result = bodyRefusal;
          if (result.kind === "error") throw new HandlerErrorSignal(result);
          // Non-GET/HEAD routes declare write ownership or a read/bookkeeping exclusion.
          // Keep the row INSIDE the
          // idempotency callback: replay, conflict and errors must add no row.
          // Values never enter the row, except a prompt's text after the write
          // (notePromptContent). Multipart/binary have no field names.
          if (!isGet && route.audit?.owner === "executor") {
            const promptContent = notedPromptContent();
            const member = notedAuditMember();
            try {
              deps.audit.write({
                actor: actor!,
                operation: route.opId,
                targets: [
                  ...new Set([
                    ...route.audit.targets(ctx, result),
                    ...notedAuditTargets(),
                    // A member's run of an ask's action names the ask.
                    ...(ctx.askId !== undefined ? [ctx.askId] : []),
                  ]),
                ],
                fields:
                  !isMultipart &&
                  !isBinary &&
                  body &&
                  typeof body === "object" &&
                  !Array.isArray(body)
                    ? Object.keys(body)
                    : [],
                ...(promptContent !== undefined ? { promptContent } : {}),
                ...(member ? { member } : {}),
              });
            } catch (error) {
              console.error("[audit] could not record completed write", error);
            }
          }
          return result;
        };
        return !isGet ? withAuditContext(actor!, route.opId, run) : run();
      },
      (result) => result.kind !== "response",
    );
    if (outcome.kind === "conflict") {
      return render(
        fail(
          409,
          "idempotency_conflict",
          "Idempotency-Key reused with a different request body",
        ),
      );
    }
    const response = render(outcome.response);
    if (outcome.kind === "replayed") {
      response.headers.set("Idempotency-Replayed", "true");
    }
    return response;
  } catch (err) {
    if (err instanceof HandlerErrorSignal) return render(err.result);
    if (err instanceof MemberClosedError)
      return render(memberClosedRefusal(err));
    console.error(`[executeRoute] ${route.opId} threw:`, err);
    return render(fail(500, "internal"));
  }
}
