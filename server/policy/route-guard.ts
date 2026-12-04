// The route guards (row 2 of internal-docs/policy-core-design.md) in shadow:
// dispatch.ts stage 1 and the route's resourceGuard decide, and the Cedar
// rules (rules/guard.cedar) run beside them on the same request. Slice 4
// (task 00d83732) shadows stage 1 on every route (route.capability) and the
// whole decision (route.guard) on the routes whose guard is in KIND_A_GUARDS.
// Slice 5 moves KIND_B_GUARDS; slice 6 switches row 2 and deletes the TS.

import { passesRouteStageOne } from "../identity/dispatch.ts";
import {
  guardId,
  type AuthzOutcome,
  type GuardDeps,
} from "../identity/guards.ts";
import { actsForAgent, tokenRooms, type Identity } from "../identity/index.ts";
import type { RouteAuth } from "../routes/table.ts";
import { decide, shadowMismatch, type PolicyRequest } from "./core.ts";

// Guards that read the caller, a user lookup or a param: the guard ids
// (guards.ts guardId) of slice 4.
export const KIND_A_GUARDS: readonly string[] = [
  "agentDirectoryReader",
  "agentManagerOwner",
  "agentParamMustEqualTokenAgent",
  "agentReferenceReader",
  "agentTokenSender",
  "and(notApp,operationalAuthenticated)",
  "and(operationalAuthenticated,hasOwningUser)",
  "apiTokenInboxSelf",
  "appScope",
  "auditOwner",
  "authenticated",
  "discordSelf",
  "integrationOfficeOwner",
  "integrationOfficeReader",
  "integrationSelfOrOwner",
  "memberOsUserOwner",
  "memberPinsOwner",
  "memberScope",
  "officeEnvOwner",
  "officeOwner",
  "officeOwnerOrOwnersAgent",
  "officeSettingsOwner",
  "operationalAuthenticated",
  "or(selfOrOwner,proxyMemberPrompt)",
  "or(selfOrOwner,proxyMemberRename)",
  "runParamMustEqualTokenRun",
  "selfOrEnvOwner",
  "selfOrOwner",
  "selfUserOrApi",
  "taskDelete",
  "userOrApi",
  "userScope",
];

// Guards that read a room (hasRoomAccess, row 9), a resource's owner or
// maker, or the body: slice 5. Their routes get route.capability only.
export const KIND_B_GUARDS: readonly string[] = [
  "agentAbort",
  "agentParam(id)",
  "and(agentDirectoryReader,requiresRoomAccess(paramAgentId:id))",
  "and(agentParam(id),agentKill)",
  "and(agentParam(id),requiresRoomAccess(bodyRoomId:targetRoomId))",
  "and(authenticated,agentFilesRead)",
  "and(authenticated,agentFilesUpload)",
  "and(notApp,agentParam(id))",
  "and(notApp,conversationReset)",
  "and(notApp,cronjobOwnerOrOfficeOwner(id))",
  "and(or(userScope,webhookMakerAgent(id)),webhookOwnerOrOfficeOwner(id))",
  "and(userScope,or(officeOwner,agentManagerMatch(id)))",
  "and(userScope,webhookOwnerOrOfficeOwner(id))",
  "appOwnerOrOfficeOwner(name)",
  "conversationReset",
  "cronjobOwnerOrOfficeOwner(id)",
  "liveAgentReadAccess",
  "logSearchAccess",
  "memberSessionsReader(username)",
  "memberSharesRoom(username)",
  "messageSend",
  "or(officeOwner,ownerProxyMemberCreate)",
  "queueCancelAccess",
  "requiresRoomAccess(bodyRoomId:roomId)",
  "requiresRoomAccess(paramRoomId:roomId)",
  "scheduledMessagesOwner",
  "webhookOwnerOrOfficeOwner(id)",
];

const KIND_A = new Set(KIND_A_GUARDS);

// The Cedar request for a non-public route: route.guard or route.capability.
// Every fact on every request: the raw lookups and params, "" when absent.
// Params enter only as values the rules compare for equality.
export function guardRequest(
  action: "route.guard" | "route.capability",
  auth: Exclude<RouteAuth, { kind: "public" }>,
  identity: Identity,
  params: Readonly<Record<string, string | undefined>>,
  deps: GuardDeps,
): PolicyRequest {
  const required =
    auth.kind !== "capability"
      ? []
      : typeof auth.requiredCapability === "string"
        ? [auth.requiredCapability]
        : [...auth.requiredCapability];
  return {
    action,
    principal: {
      scope: identity.scope,
      role: identity.role,
      userId: identity.userId ?? "",
      agentId: identity.agentId ?? "",
      cronjobId: identity.cronjobId ?? "",
      runId: identity.runId ?? "",
      apiTokenId: identity.apiTokenId ?? "",
      appName: identity.appName ?? "",
      actsForAgent: actsForAgent(identity),
      hasTokenLimits: identity.apiTokenLimits !== undefined,
      roomLimited: tokenRooms(identity) !== null,
      caps: [...identity.capabilities],
    },
    resource: {
      guard: guardId(auth.resourceGuard) ?? "",
      stage1: auth.kind,
      required,
    },
    context: {
      ownerUser:
        identity.userId !== null && deps.isOfficeOwnerUserId(identity.userId),
      paramUserId: params.username
        ? (deps.userIdForUsername(params.username) ?? "")
        : "",
      paramId: params.id ?? "",
      paramRunId: params.runId ?? "",
    },
  };
}

// Runs the Cedar shadow of `ts`, the TS answer for this request. On a KIND_A
// route Cedar's route.guard is compared with `ts`; on any other route Cedar's
// route.capability is compared with passesRouteStageOne. A difference is recorded and logged once per key (core.ts
// shadowMismatch); decide() records a facts-invalid deny or an engine error
// itself. TS's answer stands.
export function shadowRouteAuthorize(
  auth: RouteAuth,
  identity: Identity,
  params: Readonly<Record<string, string | undefined>>,
  deps: GuardDeps,
  ts: AuthzOutcome,
): void {
  if (auth.kind === "public") return;
  const id = guardId(auth.resourceGuard);
  const whole = id !== undefined && KIND_A.has(id);
  const action = whole ? "route.guard" : "route.capability";
  const req = guardRequest(action, auth, identity, params, deps);
  const cedar = decide(req);
  if (!cedar.allow && cedar.code !== "forbidden") return;
  const tsAllow = whole ? ts.ok : passesRouteStageOne(auth, identity);
  if (cedar.allow !== tsAllow) shadowMismatch(req, tsAllow, cedar);
}
