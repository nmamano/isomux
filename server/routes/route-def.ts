// What a route declaration is made of: the types, defineRoute, the auth
// helpers, and the response types that more than one group uses. The rows are in
// table/<group>.ts; table.ts lists them all.

import type { PlainTextParams } from "../../shared/plain-text-form.ts";
import type { RouteHandlerContext, HandlerResult } from "./executor.ts";
import type { Capability } from "../identity/index.ts";
import type { RouteTokenArea } from "../../shared/api-token-limits.ts";
import type { GuardId } from "../policy/route-guard.ts";
import type { EventId } from "../events/registry.ts";
import type { SteerDeclineReason } from "../internal-types.ts";

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

// A route's authorization. `guard` names the route's permit in
// server/policy/rules/guard.cedar (a GUARD_FACTS row of route-guard.ts);
// `requiredCapability` is stage 1 (any-of: the caller needs at least one). A
// `public` route carries no guard; an `authenticated` route needs an identity
// but no capability (e.g. logout). `member`: the handler acts for the
// caller's member (memberIdOf in executor.ts); the guard, or user:self at
// stage 1, admits only an identity with a userId (MEMBER_GUARDS in
// server/policy/route-guard.ts, proved by properties/guard-member.cedar).
// `agent`: the handler acts for the calling agent itself (agentIdOf); the
// guard is one of AGENT_GUARDS (properties/guard-agent.cedar).
export type RouteAuth =
  | {
      kind: "capability";
      requiredCapability: Capability | readonly Capability[];
      guard: GuardId;
      member?: true;
      agent?: true;
    }
  | { kind: "authenticated"; guard: GuardId; member?: true; agent?: true }
  | { kind: "public" };

// Route-contract PRECONDITIONS: semantic checks the core op MUST enforce
// against LIVE state, deliberately kept OUT of the pure route guard (a guard
// has no live-state dependency). Encoded as TYPED DATA, not prose, so the audit
// surface can ENUMERATE them and a contract test can pin each route's set -
// comments alone are too easy to forget.
export type RoutePrecondition =
  // agents.revive: caller must also have access to the killed agent's lastRoomId.
  // The route guard covers only the TARGET room (body.roomId); lastRoomId is
  // live-state (the killed agent's last room), with no RoomRef kind.
  | "reviveLastRoomAccess"
  // invites.revoke: owner may revoke any invite; a member only their own (needs
  // the invite-owner lookup, not in GuardDeps).
  | "inviteOwnerOrSelf"
  // sessions.revoke: owner may revoke any session; a member only their own.
  | "sessionOwnerOrSelf"
  // validate.env: the self subject is body.username (not a path param), so the
  // self/office-owner branch maps off the body, not selfUser's params.username.
  | "validateEnvBodySelfSubject"
  // agents.sendMessage (AGENT scope): the recipient agent must exist - a cross-
  // room delivery check that must NEVER become an ACL existence leak.
  | "messageRecipientExists"
  // agents.sendMessage: while a pendingPermission is set for :id, the next
  // message to THAT agent is its allow/deny - interpretation binds to :id.
  | "messagePendingPermissionBindsParam"
  | "apiTokenInboxTargetAvailable"
  // users.delete: an owner may not delete their OWN record (would brick in-browser
  // recovery; sign out / transfer ownership instead). Runs after selfOrOwner.
  | "userDeleteNotSelfOwner"
  // users.delete: refuse a delete that would leave the office with no owner record
  // (defense-in-depth; same invariant as the session-revoke lockout).
  | "userDeleteNotLastOwner"
  // webhooks.create / webhooks.update: the caller may point the hook at its
  // target, checked on the WHOLE record after a PATCH merge, also when the
  // request does not name the target. Reads live agents, rooms and cronjobs.
  | "webhookTargetAllowed"
  // Every route that texts an agent or starts its turn: refused with 409
  // enterprise_secret_needed while the Enterprise Contract box is on and no
  // secret was accepted (server/enterprise-seats.ts).
  | "officeNotEnterpriseLocked"
  // agents.sendMessage: the same lock, except that a member's (or a member
  // token's) answer to the permission prompt of a turn that already runs
  // passes.
  | "officeNotEnterpriseLockedOrPermissionAnswer";

// An id of the request that names a file or folder (RouteDef.safeIds).
export interface SafeIdField {
  in: "path" | "query" | "body";
  // The 404 for an id of a bad shape. The handler gives the same one for an
  // unknown id (unknownId in executor.ts), so the two look alike.
  unknown: { code: string; message: string };
  // Not for a path field.
  optional?: true;
}

export interface RouteDef<Req = unknown, Res = unknown> {
  audit?:
    | { owner: "none"; reason: string }
    | { owner: "store" }
    | {
        owner: "executor";
        targets: (ctx: RouteHandlerContext, result: HandlerResult) => string[];
      };
  opId: string;
  method: HttpMethod;
  path: string;
  auth: RouteAuth;
  // Declared contribution to shared state; every id must exist in the event
  // registry (enforced by the `EventId[]` type + a contract test). The HTTP
  // response is separate (the caller's outcome).
  emits: readonly EventId[];
  // Live-state semantic preconditions the handler must enforce (NOT pure
  // authz; see RoutePrecondition). Absent ⇒ none. Pinned by a contract test.
  preconditions?: readonly RoutePrecondition[];
  // "binary": the executor does not read or JSON-parse the body; the handler
  // reads ctx.req itself. Absent means a JSON body.
  body?: "binary";
  // The route also takes a text/plain body: the body is the `text` field and
  // each listed query parameter is one more field (shared/plain-text-form.ts).
  // Absent means JSON only.
  plainText?: { params: PlainTextParams<Req> };
  // The route's area in a limited API token's limits (shared/api-token-limits.ts).
  // Every route an API token passes stage 1 on declares one; a limited token is
  // refused a route without one.
  tokenArea?: RouteTokenArea;
  // The names of the query parameters the handler reads. A read of any other
  // name throws (DeclaredQuery in executor.ts), so the names a request can
  // carry are in the row. A plainText row's `params` are not repeated here:
  // the executor makes body fields of them. Absent means none.
  query?: readonly string[];
  // The request fields that name a file or folder, by field name. The executor
  // checks each one after authorization; the handler reads it with safeIdOf.
  // Absent means none.
  safeIds?: Readonly<Record<string, SafeIdField>>;
  // The reason every 403 forbidden of the guard stage carries (the capability,
  // guard and agent checks of `auth` together; authorizeRoute in executor.ts).
  // Set it only when all of those refusals have this one reason. Stage 1 limit
  // refusals and policy errors keep their own messages. Absent means none.
  forbiddenMessage?: string;
  // Phantom type carriers (no runtime presence): bind the request/response types
  // for handler typing. defineRoute<Req,Res> attaches them.
  readonly __req?: Req;
  readonly __res?: Res;
}

// Attach request/response types to a route without a runtime field. The explicit
// <Req,Res> at each call site IS the type-level schema - a typo'd type name
// fails to compile, the `satisfies`-equivalent the design calls for.
export function defineRoute<Req = void, Res = void>(
  def: Omit<RouteDef<Req, Res>, "__req" | "__res">,
): RouteDef<Req, Res> {
  for (const [name, field] of Object.entries(def.safeIds ?? {})) {
    const wrong = safeIdFault(def, name, field);
    if (wrong) throw new Error(`${def.opId}: the safe id "${name}" ${wrong}`);
  }
  return def;
}

// Why the executor could not check this field of `safeIds`, or null.
function safeIdFault(
  def: Pick<RouteDef, "method" | "path" | "query" | "body">,
  name: string,
  field: SafeIdField,
): string | null {
  switch (field.in) {
    case "path":
      if (!def.path.split("/").includes(`:${name}`))
        return "is not in the path";
      return field.optional ? "is in the path, so it is not optional" : null;
    case "query":
      return def.query?.includes(name) ? null : "is not in `query`";
    case "body":
      return def.method === "GET" || def.body === "binary"
        ? "is in the body, which this route does not parse"
        : null;
  }
}

export function cap(
  requiredCapability: Capability | readonly Capability[],
  guard: GuardId,
): RouteAuth {
  return { kind: "capability", requiredCapability, guard };
}
export function authn(guard: GuardId): RouteAuth {
  return { kind: "authenticated", guard };
}
export const pub: RouteAuth = { kind: "public" };
export function member(auth: RouteAuth): RouteAuth {
  if (auth.kind === "public") throw new Error("a public route has no member");
  return { ...auth, member: true };
}
export function agentSelf(auth: RouteAuth): RouteAuth {
  if (auth.kind === "public") throw new Error("a public route has no agent");
  return { ...auth, agent: true };
}

// The form of an upload: every file in it, under any field name.
export type UploadForm = { files: File[] };

export type NoContent = void;

export type MessageAck = { messageId: string };

// agents.sendMessage's own ack. `queued` answers the question the
// sender cannot otherwise see: true = the message is parked behind the receiver's
// in-flight turn and lands when that turn ends; false = it went straight into a
// turn. Optional because only the AGENT branch knows: the USER branch is
// fire-and-forget (empty messageId, no enqueue result), and a deduped retry is an
// ack for the ORIGINAL send, whose queued/delivered answer this call never
// learned. A point-in-time fact about THIS send, not receiver state.
// `steered` / `steerDeclined` ride the same rule and appear only
// when the send asked to steer: steered:true = an in-flight turn was interrupted
// for this message; steered:false with no reason = there was no turn to
// interrupt; steerDeclined = a guard rail refused, and the message is queued.
export type AgentMessageAck = {
  messageId: string;
  queued?: boolean;
  steered?: boolean;
  steerDeclined?: SteerDeclineReason;
  // Agent senders only: a usage limit stopped the receiver, which continues
  // after this reset (ISO).
  limitResetsAt?: string;
  // API-token senders only: the office's own timestamp on this message, the
  // same value its `to_agent` log entry carries. A client outside the office
  // reads when the office took the message from the send itself, instead of
  // draining the log to find out.
  sentAt?: number;
  // API-token senders only: the sequence of that `to_agent` log entry, a
  // cursor for the drain.
  sequence?: number;
};

export type OkTrue = { ok: true };
