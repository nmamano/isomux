// The route guards (row 2 of internal-docs/policy-core-design.md) in shadow:
// dispatch.ts stage 1 and the route's resourceGuard decide, and the Cedar
// rules (rules/guard.cedar) run beside them on the same request, as
// route.guard on every guarded route (task 00d83732, slices 4 and 5). Slice 6
// switches row 2 and deletes the TS.

import {
  guardId,
  resolveRoomId,
  type AuthzOutcome,
  type GuardDeps,
  type RoomRef,
} from "../identity/guards.ts";
import {
  actsForAgent,
  reachAgentId,
  tokenRooms,
  type Identity,
} from "../identity/index.ts";
import type { RouteAuth } from "../routes/table.ts";
import {
  decide,
  shadowLoadError,
  shadowMismatch,
  type GuardContextFacts,
  type PolicyRequest,
} from "./core.ts";

// The context facts each guard's permit reads (rules/guard.cedar), by guard
// id (guards.ts guardId), besides the four that every request carries
// (ownerUser, paramUserId, paramId, paramRunId). The loader computes only
// these, so a route makes no lookup its guard does not need: some read a
// file (a killed agent), some throw on a damaged registry (apps, webhooks).
export type GuardFact = Exclude<
  keyof GuardContextFacts,
  "ownerUser" | "paramUserId" | "paramId" | "paramRunId"
>;

export const GUARD_FACTS: Readonly<Record<string, readonly GuardFact[]>> = {
  agentAbort: ["agentRoomAccess"],
  agentDirectoryReader: [],
  agentManagerOwner: [],
  "agentParam(id)": ["agentRoomAccess"],
  agentParamMustEqualTokenAgent: [],
  agentReferenceReader: [],
  agentTokenSender: [],
  "and(agentDirectoryReader,requiresRoomAccess(paramAgentId:id))": [
    "agentRoomAccess",
  ],
  "and(agentParam(id),agentKill)": ["agentRoomAccess", "agentSpawnerAgentId"],
  "and(agentParam(id),requiresRoomAccess(bodyRoomId:targetRoomId))": [
    "agentRoomAccess",
    "bodyTargetRoomAccess",
  ],
  "and(authenticated,agentFilesRead)": [
    "agentLive",
    "agentRoomAccess",
    "killedRoomKnown",
    "killedRoomExists",
    "killedRoomAccess",
    "cronRunVisible",
  ],
  "and(authenticated,agentFilesUpload)": ["agentRoomAccess"],
  "and(notApp,agentParam(id))": ["agentRoomAccess"],
  "and(notApp,conversationReset)": ["agentRoomAccess"],
  "and(notApp,cronjobOwnerOrOfficeOwner(id))": [
    "cronjobCreatorUserId",
    "cronjobMakerAgentId",
    "cronjobRoomAccess",
  ],
  "and(notApp,operationalAuthenticated)": [],
  "and(operationalAuthenticated,hasOwningUser)": [],
  "and(or(userScope,webhookMakerAgent(id)),webhookOwnerOrOfficeOwner(id))": [
    "webhookOwnerUserId",
    "webhookMakerAgentId",
    "webhookRoomAccess",
  ],
  "and(userScope,or(officeOwner,agentManagerMatch(id)))": [
    "agentManagerUserId",
  ],
  // A user is never room-limited: no room answer.
  "and(userScope,webhookOwnerOrOfficeOwner(id))": ["webhookOwnerUserId"],
  apiTokenInboxSelf: [],
  "appOwnerOrOfficeOwner(name)": ["appOwnerUserId", "appRoomAccess"],
  appScope: [],
  auditOwner: [],
  authenticated: [],
  conversationReset: ["agentRoomAccess"],
  "cronjobOwnerOrOfficeOwner(id)": [
    "cronjobCreatorUserId",
    "cronjobMakerAgentId",
    "cronjobRoomAccess",
  ],
  discordSelf: [],
  integrationOfficeOwner: [],
  integrationOfficeReader: [],
  integrationSelfOrOwner: [],
  liveAgentReadAccess: ["agentRoomAccess"],
  logSearchAccess: [
    "agentRoomAccess",
    "killedManagerUserId",
    "killedRoomAccess",
  ],
  memberOsUserOwner: [],
  memberPinsOwner: [],
  memberScope: [],
  "memberSessionsReader(username)": [],
  "memberSharesRoom(username)": ["sharesMemberRoom"],
  messageSend: [
    "agentRoomAccess",
    "bodySenderSet",
    "bodySenderAgentId",
    "runJobCreatorUserId",
  ],
  officeEnvOwner: [],
  officeOwner: [],
  officeOwnerOrOwnersAgent: [],
  officeSettingsOwner: [],
  operationalAuthenticated: [],
  "or(officeOwner,ownerProxyMemberCreate)": ["bodyRole"],
  "or(selfOrOwner,proxyMemberPrompt)": [],
  "or(selfOrOwner,proxyMemberRename)": [],
  queueCancelAccess: ["agentRoomAccess"],
  "requiresRoomAccess(bodyRoomId:roomId)": ["bodyRoomAccess"],
  "requiresRoomAccess(paramRoomId:roomId)": ["paramRoomAccess"],
  runParamMustEqualTokenRun: [],
  scheduledMessagesOwner: ["agentRoomAccess"],
  selfOrEnvOwner: [],
  selfOrOwner: [],
  selfUserOrApi: [],
  taskDelete: [],
  userOrApi: [],
  userScope: [],
  "webhookOwnerOrOfficeOwner(id)": ["webhookOwnerUserId", "webhookRoomAccess"],
};

// The facts of GUARD_FACTS[guard] for this request; the others keep the
// defaults ("" and false). Each is one lookup, or the room answer
// (hasRoomAccess) on the room the TS resolves (resolveRoomId). A blank param
// makes no lookup. Every branch around a fact is the rules'.
export function loadGuardFacts(
  facts: readonly GuardFact[],
  identity: Identity,
  params: Readonly<Record<string, string | undefined>>,
  body: unknown,
  deps: GuardDeps,
): Partial<Pick<GuardContextFacts, GuardFact>> {
  const id = params.id ?? "";
  const roomAccess = (ref: RoomRef): boolean => {
    const roomId = resolveRoomId(ref, params, body, deps);
    return roomId !== null && deps.hasRoomAccess(identity, roomId);
  };
  // A resource's live room (guards.ts ownArmInTokenRooms): none when the
  // lookup is absent. Read only for a room-limited identity, as the TS does;
  // false for any other (the rules read it only with a room limit).
  const resourceAccess = (
    kind: "app" | "webhook" | "cronjob",
    key: string | undefined,
  ): boolean => {
    if (!key || tokenRooms(identity) === null) return false;
    const roomId = deps.resourceRoomId?.(kind, key) ?? null;
    return roomId !== null && deps.hasRoomAccess(identity, roomId);
  };
  // A body field, as the TS guards read it: an object body's own field.
  const field = (name: string): unknown =>
    typeof body === "object" && body !== null
      ? (body as Record<string, unknown>)[name]
      : undefined;
  const text = (value: unknown): string =>
    typeof value === "string" ? value : "";
  // One lookup per request: it parses agent-history.json, and null is an
  // answer too.
  let killedRoom: string | null | undefined;
  const killedRoomId = (): string | null => {
    if (killedRoom === undefined)
      killedRoom = id ? deps.killedAgentLastRoomId(id) : null;
    return killedRoom;
  };
  const out: Partial<Pick<GuardContextFacts, GuardFact>> = {};
  for (const fact of facts) {
    switch (fact) {
      case "agentManagerUserId":
        out[fact] = id ? (deps.agentManagerUserId(id) ?? "") : "";
        break;
      case "agentSpawnerAgentId":
        out[fact] = id ? (deps.agentSpawnerAgentId(id) ?? "") : "";
        break;
      case "killedManagerUserId":
        out[fact] = id ? (deps.killedAgentManagerUserId(id) ?? "") : "";
        break;
      case "appOwnerUserId":
        out[fact] = params.name ? (deps.appOwnerUserId(params.name) ?? "") : "";
        break;
      case "webhookOwnerUserId":
        out[fact] = id ? (deps.webhookOwnerUserId(id) ?? "") : "";
        break;
      case "webhookMakerAgentId":
        out[fact] = id ? (deps.webhookCreatorAgentId(id) ?? "") : "";
        break;
      case "cronjobCreatorUserId":
        out[fact] = id ? (deps.cronjobCreatorUserId(id) ?? "") : "";
        break;
      case "cronjobMakerAgentId":
        out[fact] = id ? (deps.cronjobCreatorAgentId(id) ?? "") : "";
        break;
      case "runJobCreatorUserId":
        out[fact] = identity.cronjobId
          ? (deps.cronjobCreatorUserId(identity.cronjobId) ?? "")
          : "";
        break;
      case "agentLive":
        out[fact] = id ? deps.roomIdForAgent(id) !== null : false;
        break;
      case "killedRoomKnown":
        out[fact] = killedRoomId() !== null;
        break;
      case "killedRoomExists": {
        const roomId = killedRoomId();
        out[fact] = roomId !== null && deps.roomExists(roomId);
        break;
      }
      case "killedRoomAccess": {
        const roomId = killedRoomId();
        out[fact] = roomId !== null && deps.hasRoomAccess(identity, roomId);
        break;
      }
      case "bodySenderSet":
        out[fact] = field("senderAgentId") !== undefined;
        break;
      case "bodySenderAgentId":
        out[fact] = text(field("senderAgentId"));
        break;
      case "bodyRole":
        out[fact] = text(field("role"));
        break;
      case "agentRoomAccess":
        out[fact] = roomAccess({ kind: "paramAgentId", name: "id" });
        break;
      case "paramRoomAccess":
        out[fact] = roomAccess({ kind: "paramRoomId", name: "roomId" });
        break;
      case "bodyRoomAccess":
        out[fact] = roomAccess({ kind: "bodyRoomId", name: "roomId" });
        break;
      case "bodyTargetRoomAccess":
        out[fact] = roomAccess({ kind: "bodyRoomId", name: "targetRoomId" });
        break;
      case "appRoomAccess":
        out[fact] = resourceAccess("app", params.name);
        break;
      case "webhookRoomAccess":
        out[fact] = resourceAccess("webhook", id);
        break;
      case "cronjobRoomAccess":
        out[fact] = resourceAccess("cronjob", id);
        break;
      case "sharesMemberRoom": {
        const userId = params.username
          ? deps.userIdForUsername(params.username)
          : null;
        out[fact] =
          userId !== null &&
          (deps.memberRoomIds?.(userId) ?? []).some((roomId) =>
            deps.hasRoomAccess(identity, roomId),
          );
        break;
      }
      case "cronRunVisible":
        out[fact] = id ? deps.cronRunVisibleTo(identity, id) : false;
        break;
    }
  }
  return out;
}

const DEFAULT_FACTS: Pick<GuardContextFacts, GuardFact> = {
  agentManagerUserId: "",
  agentSpawnerAgentId: "",
  killedManagerUserId: "",
  appOwnerUserId: "",
  webhookOwnerUserId: "",
  webhookMakerAgentId: "",
  cronjobCreatorUserId: "",
  cronjobMakerAgentId: "",
  runJobCreatorUserId: "",
  agentLive: false,
  killedRoomKnown: false,
  killedRoomExists: false,
  bodySenderSet: false,
  bodySenderAgentId: "",
  bodyRole: "",
  agentRoomAccess: false,
  paramRoomAccess: false,
  bodyRoomAccess: false,
  bodyTargetRoomAccess: false,
  killedRoomAccess: false,
  appRoomAccess: false,
  webhookRoomAccess: false,
  cronjobRoomAccess: false,
  sharesMemberRoom: false,
  cronRunVisible: false,
};

// The route.guard request for a non-public route. Params and body enter only
// as values the rules compare for equality.
export function guardRequest(
  auth: Exclude<RouteAuth, { kind: "public" }>,
  identity: Identity,
  params: Readonly<Record<string, string | undefined>>,
  body: unknown,
  deps: GuardDeps,
): PolicyRequest {
  const required =
    auth.kind !== "capability"
      ? []
      : typeof auth.requiredCapability === "string"
        ? [auth.requiredCapability]
        : [...auth.requiredCapability];
  const guard = guardId(auth.resourceGuard) ?? "";
  const facts = GUARD_FACTS[guard] ?? [];
  return {
    action: "route.guard",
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
      reachAgentId: reachAgentId(identity) ?? "",
    },
    resource: { guard, stage1: auth.kind, required },
    context: {
      ownerUser:
        identity.userId !== null && deps.isOfficeOwnerUserId(identity.userId),
      paramUserId: params.username
        ? (deps.userIdForUsername(params.username) ?? "")
        : "",
      paramId: params.id ?? "",
      paramRunId: params.runId ?? "",
      ...DEFAULT_FACTS,
      ...(facts.length > 0
        ? loadGuardFacts(facts, identity, params, body, deps)
        : {}),
    },
  };
}

// Runs the Cedar shadow of `ts`, the TS answer for this request: route.guard
// on the route's guard. A difference is recorded and logged once per key
// (core.ts shadowMismatch); decide() records a facts-invalid deny or an engine
// error itself, and a lookup that throws in the loader is recorded as an
// engine error. TS's answer stands.
export function shadowRouteAuthorize(
  auth: RouteAuth,
  identity: Identity,
  params: Readonly<Record<string, string | undefined>>,
  body: unknown,
  deps: GuardDeps,
  ts: AuthzOutcome,
): void {
  if (auth.kind === "public") return;
  // A guard with no id has no rule (a test's own guard): every route of the
  // table has one (route-guard.test.ts).
  const id = guardId(auth.resourceGuard);
  if (id === undefined || !Object.hasOwn(GUARD_FACTS, id)) return;
  let req: PolicyRequest;
  try {
    req = guardRequest(auth, identity, params, body, deps);
  } catch (error) {
    shadowLoadError("route.guard", id, error);
    return;
  }
  const cedar = decide(req);
  if (!cedar.allow && cedar.code !== "forbidden") return;
  if (cedar.allow !== ts.ok) shadowMismatch(req, ts.ok, cedar);
}
