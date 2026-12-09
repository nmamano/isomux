// The reason a route's guard refusal carries (RouteDef.forbiddenMessage,
// task d955f194). pager.raise answers each caller that is not an agent with
// its reason, as the handler did before the policy core moved that check into
// the route's guard. A stage 1 limit refusal keeps its own message, and a
// route that declares no reason gives a guard refusal no message.
//
// Seam: authorizeRoute over the real route table, with identities built as
// the token and session code builds them, and lookups that answer "nothing".

import { describe, expect, test } from "bun:test";
import { parseApiTokenLimits } from "../../shared/api-token-limits.ts";
import type { UserRecord } from "../../shared/types.ts";
import type { GuardDeps } from "../identity/guards.ts";
import { type Identity } from "../identity/index.ts";
import { withMemberPack } from "../identity/member-pack.ts";
import { authorizeRoute, limitsRefusalMessage } from "./executor.ts";
import { API_ROUTES, type RouteDef } from "./table.ts";
import {
  apiCapabilities,
  agentCapabilities,
  runCapabilities,
  appCapabilities,
} from "../policy/capabilities.ts";
import { identityFromSession } from "../identity/session.ts";

const OWNER = "u-owner";
const MEMBER = "u-member";

const DEPS: GuardDeps = {
  hasRoomAccess: () => false,
  apiTokenHeardFrom: () => false,
  roomIdForAgent: () => null,
  userIdForUsername: () => null,
  cronjobCreatorUserId: () => null,
  cronjobCreatorAgentId: () => null,
  agentSpawnerAgentId: () => null,
  appOwnerUserId: () => null,
  webhookOwnerUserId: () => null,
  webhookCreatorAgentId: () => null,
  isOfficeOwnerUserId: (userId) => userId === OWNER,
  agentManagerUserId: () => null,
  killedAgentManagerUserId: () => null,
  killedAgentLastRoomId: () => null,
  roomExists: () => false,
  cronRunVisibleTo: () => false,
};

function route(opId: string): RouteDef {
  const found = API_ROUTES.find((r) => r.opId === opId);
  if (!found) throw new Error(`no route ${opId}`);
  return found;
}

function apiToken(areas?: Record<string, string>): Identity {
  const limits = areas ? parseApiTokenLimits({ areas }) : undefined;
  if (areas && !limits) throw new Error("fixture limits rejected");
  return {
    scope: "api",
    userId: MEMBER,
    role: "member",
    capabilities: apiCapabilities(),
    apiTokenId: "t1",
    apiTokenName: "token",
    ...(limits ? { apiTokenLimits: limits } : {}),
  };
}

function packedMember(areas: Record<string, string>): Identity {
  const record = {
    id: MEMBER,
    role: "member",
    allowedRooms: [],
    pack: { areas, agentCeiling: "office" },
  } as unknown as UserRecord;
  return withMemberPack(
    identityFromSession({ userId: MEMBER, role: "member" }),
    (id) => (id === MEMBER ? record : undefined),
  );
}

function agent(privileged: boolean): Identity {
  return {
    scope: "agent",
    userId: MEMBER,
    agentId: "a1",
    role: "member",
    capabilities: agentCapabilities(privileged),
    agentAccess: privileged ? "privileged" : "standard",
  } as Identity;
}

function app(ownerAgent: boolean): Identity {
  return {
    scope: "app",
    userId: MEMBER,
    appName: "app1",
    role: "member",
    ...(ownerAgent ? { ownerAgentId: "a9" } : {}),
    capabilities: ownerAgent ? appCapabilities(false) : appCapabilities(null),
  };
}

const cronRun: Identity = {
  scope: "cron-run",
  userId: MEMBER,
  cronjobId: "c1",
  runId: "r1",
  role: "member",
  capabilities: runCapabilities(),
};

// The fields of a refusal a caller reads on the wire ({error: {code,
// message}}), or null for no refusal.
function refusal(r: RouteDef, identity: Identity) {
  const result = authorizeRoute(r, identity, {}, { title: "x" }, DEPS);
  if (result === null) return null;
  if (result.kind !== "error") throw new Error(`not a refusal: ${result.kind}`);
  return { status: result.status, code: result.code, message: result.message };
}

describe("pager.raise: a caller that is not an agent learns why", () => {
  const raise = route("pager.raise");

  test("an agent passes; each other caller's guard refusal carries the route's reason", () => {
    // Enabling condition: the route declares a reason.
    expect(typeof raise.forbiddenMessage).toBe("string");
    expect(raise.forbiddenMessage!.length).toBeGreaterThan(0);

    for (const privileged of [false, true])
      expect([privileged, refusal(raise, agent(privileged))]).toEqual([
        privileged,
        null,
      ]);

    // Each caller kind that is not an agent, and passes stage 1: a member's
    // session (an owner's too), an unlimited API token, a limited one that
    // may write pages, a scheduled run, and an app with and without an
    // owner agent (an app holds pager:raise, so the guard is what refuses
    // it).
    const callers: [string, Identity][] = [
      ["owner", identityFromSession({ userId: OWNER, role: "owner" })],
      ["member", identityFromSession({ userId: MEMBER, role: "member" })],
      [
        "member with a pack that writes pages",
        packedMember({ pager: "write" }),
      ],
      ["api token", apiToken()],
      ["api token that writes pages", apiToken({ pager: "write" })],
      ["cron-run", cronRun],
      ["app", app(false)],
      ["app with an owner agent", app(true)],
    ];
    for (const [who, identity] of callers)
      expect([who, refusal(raise, identity)]).toEqual([
        who,
        { status: 403, code: "forbidden", message: raise.forbiddenMessage },
      ]);
  });

  // MUTANT: the reason given for every 403 forbidden, stage 1 included.
  test("a stage 1 limit refusal keeps the limits message", () => {
    const callers: [string, Identity][] = [
      [
        "member with a pack that only reads pages",
        packedMember({ pager: "read" }),
      ],
      ["api token that only reads logs", apiToken({ logs: "read" })],
    ];
    for (const [who, identity] of callers) {
      const got = refusal(raise, identity);
      // Enabling condition: stage 1 refused it, not the guard.
      expect([who, got?.status, got?.code]).toEqual([who, 403, "forbidden"]);
      expect([who, got?.message]).toEqual([
        who,
        limitsRefusalMessage(identity),
      ]);
    }
  });
});

// MUTANT: a reason that is not per route (a default for every guard refusal,
// or pager.raise's reason given to its guard, agentTokenSender).
test("a route that declares no reason gives a guard refusal no message", () => {
  const reply = route("messaging.reply");
  // Enabling conditions: same guard as pager.raise, and no reason declared.
  expect(reply.auth).toMatchObject({ guard: "agentTokenSender" });
  expect(reply.forbiddenMessage).toBeUndefined();
  const member = identityFromSession({ userId: MEMBER, role: "member" });
  expect(refusal(reply, member)).toEqual({
    status: 403,
    code: "forbidden",
    message: undefined,
  });
});

// Task a53955b1: an agent that calls a route for its own agent with another
// agent's id in the path (a helper script another agent wrote in a shared
// /tmp) got a bare "forbidden" and could not tell why. The refusal of the
// self guard names both ids: the token's agent and the path's. The ids are
// the caller's own and the one it sent, so the message tells it nothing new
// about the office. These tests read the ids in the message, not its words.
describe("the self guard names the two agents it compared", () => {
  const OWN = "agent-own-1111";
  const OTHER = "agent-other-2222";
  const selfRoutes = API_ROUTES.filter(
    (r) =>
      r.auth.kind !== "public" &&
      r.auth.guard === "agentParamMustEqualTokenAgent",
  );
  const asAgent = (agentId: string): Identity =>
    ({ ...agent(false), agentId }) as Identity;
  const call = (r: RouteDef, identity: Identity, id: string) => {
    const result = authorizeRoute(r, identity, { id }, {}, DEPS);
    if (result === null) return null;
    if (result.kind !== "error")
      throw new Error(`not a refusal: ${result.kind}`);
    return {
      status: result.status,
      code: result.code,
      message: result.message ?? "",
    };
  };

  test("an agent with another agent's id in the path is refused with both ids, on every self route", () => {
    // Enabling condition: the routes the task names are self routes.
    expect(selfRoutes.map((r) => r.opId)).toEqual(
      expect.arrayContaining([
        "agents.browser",
        "agents.computer",
        "agents.readFile",
        "agents.createAsk",
        "agents.sudoRequest",
      ]),
    );
    for (const r of selfRoutes) {
      // Its own id passes: the refusal below is the path's id, not the agent.
      expect([r.opId, call(r, asAgent(OWN), OWN)]).toEqual([r.opId, null]);
      const got = call(r, asAgent(OWN), OTHER);
      expect([r.opId, got?.status, got?.code]).toEqual([
        r.opId,
        403,
        "forbidden",
      ]);
      expect([
        r.opId,
        got!.message.includes(OWN),
        got!.message.includes(OTHER),
      ]).toEqual([r.opId, true, true]);
    }
  });

  test("a caller that is not an agent keeps the bare refusal on a self route", () => {
    const browser = route("agents.browser");
    const callers: [string, Identity][] = [
      ["member", identityFromSession({ userId: MEMBER, role: "member" })],
      ["owner", identityFromSession({ userId: OWNER, role: "owner" })],
      ["api token", apiToken()],
      ["cron-run", cronRun],
      ["app", app(false)],
      ["app with an owner agent", app(true)],
    ];
    for (const [who, identity] of callers) {
      const got = call(browser, identity, OTHER);
      // Enabling condition: refused.
      expect([who, got?.status, got?.code]).toEqual([who, 403, "forbidden"]);
      expect([who, got!.message.includes(OTHER)]).toEqual([who, false]);
    }
  });

  test("another guard's refusal of an agent does not name the two agents", () => {
    // A route whose guard checks the path's agent by room access, which
    // these lookups never grant.
    const other = API_ROUTES.find(
      (r) =>
        r.auth.kind !== "public" &&
        r.auth.guard === "agentParam(id)" &&
        r.path.includes(":id"),
    );
    expect(other).toBeDefined();
    const got = call(other!, asAgent(OWN), OTHER);
    expect([other!.opId, got?.status, got?.code]).toEqual([
      other!.opId,
      403,
      "forbidden",
    ]);
    expect([
      other!.opId,
      got!.message.includes(OWN) && got!.message.includes(OTHER),
    ]).toEqual([other!.opId, false]);
  });
});
