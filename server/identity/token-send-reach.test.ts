// What the token form says about a token's reach (limitedSendReach in
// shared/pack-fit.ts, task f02fee1f) against the rule that decides a send
// (identityFitsAgent, on the shipped Cedar policies), so the two cannot drift.
// And the 403 text of a refused token send, against the text of the others.

import { describe, expect, it } from "bun:test";
import {
  AGENT_DOES_NOT_FIT,
  agentWriteRefusal,
  identityFitsAgent,
} from "./agent-fit.ts";
import type { GuardDeps } from "./guards.ts";
import type { Identity } from "./index.ts";
import { withMemberPack } from "./member-pack.ts";
import { AGENT_ACCESS_STOPS, grantAt } from "../../shared/agent-access.ts";
import {
  API_TOKEN_PRESETS,
  type ApiTokenAreaLevels,
  type ApiTokenLimits,
} from "../../shared/api-token-limits.ts";
import {
  limitedSendReach,
  MEMBER_CEILING_STOPS,
  type FitTarget,
  type LimitedSendReach,
  type MemberPack,
} from "../../shared/pack-fit.ts";
import type { UserRecord } from "../../shared/types.ts";

// Everything the fixed office grant of an agent at Office holds, at the level
// the rule asks for (room chats: read is enough).
const COVERS: ApiTokenAreaLevels = {
  agents: "write",
  tasks: "write",
  asks: "write",
  membersChat: "read",
};
const without = (area: keyof ApiTokenAreaLevels): ApiTokenAreaLevels => {
  const { [area]: _gone, ...rest } = COVERS;
  return rest;
};

const AREAS: Record<string, ApiTokenAreaLevels | undefined> = {
  full: undefined,
  readOnly: API_TOKEN_PRESETS.readOnly.areas,
  talkToAgents: API_TOKEN_PRESETS.talkToAgents.areas,
  covers: COVERS,
  coversAndPosts: { ...COVERS, membersChat: "write" },
  coversAndMore: { ...API_TOKEN_PRESETS.talkToAgents.areas, ...COVERS },
  noTasks: without("tasks"),
  noAsks: without("asks"),
  noRoomChat: without("membersChat"),
  tasksRead: { ...COVERS, tasks: "read" },
  agentsRead: { ...COVERS, agents: "read" },
  noAgents: without("agents"),
  none: {},
  // A write that equals full access: the pack does not count.
  filesWrite: { ...API_TOKEN_PRESETS.talkToAgents.areas, files: "write" },
};

const PACKS: Record<string, MemberPack | undefined> = { none: undefined };
for (const agentCeiling of MEMBER_CEILING_STOPS)
  for (const areas of ["covers", "tasksRead", "agentsRead", "filesWrite"])
    PACKS[`${areas}@${agentCeiling}`] = { areas: AREAS[areas]!, agentCeiling };

// The agents a token could write to: each stop, with a manager who reaches
// every room (an owner), only the agent's room, or one room more.
const MANAGERS = {
  owner: undefined,
  inside: ["r1"],
  outside: ["r1", "r2"],
} as const;
type Manager = keyof typeof MANAGERS;

const tokenOf = (
  limits: ApiTokenLimits | undefined,
  pack: MemberPack | undefined,
): Identity => {
  const user = {
    id: "u1",
    name: "Mia",
    role: "member",
    allowedRooms: ["r1"],
    ...(pack ? { pack } : {}),
  } as unknown as UserRecord;
  return withMemberPack(
    {
      scope: "api",
      userId: "u1",
      role: "member",
      capabilities: [],
      apiTokenId: "t1",
      ...(limits ? { apiTokenLimits: limits } : {}),
    } as Identity,
    () => user,
  );
};

const fits = (identity: Identity, target: FitTarget): boolean =>
  identityFitsAgent(identity, "a1", { agentFitTarget: () => target });

// The stops the rule lets the token write to first, per kind of manager.
function reachByRule(identity: Identity): Record<Manager, string> {
  return Object.fromEntries(
    Object.entries(MANAGERS).map(([manager, managerRooms]) => [
      manager,
      AGENT_ACCESS_STOPS.filter((stop) =>
        fits(identity, {
          ...grantAt(stop),
          roomId: "r1",
          ...(managerRooms ? { managerRooms } : {}),
        }),
      ).join(" "),
    ]),
  ) as Record<Manager, string>;
}

// What each line claims, per kind of manager; "all" when the rule narrows
// nothing.
const CLAIMS: Record<LimitedSendReach | "all", Record<Manager, string>> = {
  chat: { owner: "chat", inside: "chat", outside: "chat" },
  office: {
    owner: "chat office",
    inside: "chat office",
    outside: "chat office",
  },
  officeInRooms: { owner: "chat", inside: "chat office", outside: "chat" },
  all: {
    owner: AGENT_ACCESS_STOPS.join(" "),
    inside: AGENT_ACCESS_STOPS.join(" "),
    outside: AGENT_ACCESS_STOPS.join(" "),
  },
};

// Each token of one area set: with and without a room limit, and for each
// member pack.
function* tokensWith(areasName: string) {
  const areas = AREAS[areasName];
  for (const rooms of [undefined, ["r1"]])
    for (const [packName, pack] of Object.entries(PACKS)) {
      const limits: ApiTokenLimits | undefined =
        areas || rooms
          ? { ...(areas ? { areas } : {}), ...(rooms ? { rooms } : {}) }
          : undefined;
      const said = limitedSendReach(limits, pack);
      const identity = tokenOf(limits, pack);
      const held = identity.apiTokenLimits?.areas;
      yield {
        at: { rooms, packName, said },
        said,
        identity,
        sends: !held || held.agents === "write",
      };
    }
}

describe("limitedSendReach", () => {
  // One test per area set: together they come near the time limit on a busy
  // box.
  it.each(Object.keys(AREAS))(
    "claims what the rule decides, for every room limit and member pack: %s",
    (areasName) => {
      const wrong: unknown[] = [];
      for (const { at, said, identity, sends } of tokensWith(areasName)) {
        // A token that sends to nobody gets no line.
        if (!sends) {
          if (said !== null) wrong.push(at);
          continue;
        }
        const rule = reachByRule(identity);
        if (!Bun.deepEquals(rule, CLAIMS[said ?? "all"]))
          wrong.push({ ...at, rule });
      }
      expect(wrong.slice(0, 5)).toEqual([]);
    },
  );

  it("meets every line and both silent cases in that table", () => {
    const seen = new Set<string>();
    for (const areasName of Object.keys(AREAS))
      for (const { said, sends } of tokensWith(areasName))
        seen.add(sends ? (said ?? "all") : "no send");
    expect([...seen].sort()).toEqual(
      ["all", "chat", "no send", "office", "officeInRooms"].sort(),
    );
  });

  it("says nothing for a replies-only token", () => {
    const { areas } = API_TOKEN_PRESETS.talkToAgents;
    expect(limitedSendReach({ areas })).toBe("chat");
    expect(limitedSendReach({ areas, repliesOnly: true })).toBeNull();
    expect(
      limitedSendReach(
        { repliesOnly: true },
        { areas: COVERS, agentCeiling: "office" },
      ),
    ).toBeNull();
  });
});

describe("the refusal of a send to an agent that does not fit", () => {
  const deps = {
    agentFitTarget: () => ({ ...grantAt("standard"), roomId: "r1" }),
    apiTokenHeardFrom: () => false,
    // A room that the sender's member does not reach.
    roomIdForAgent: () => "r1",
    hasRoomAccess: () => false,
  } as unknown as GuardDeps;
  const refusal = (identity: Identity, opId = "agents.sendMessage") =>
    agentWriteRefusal(
      identity,
      { opId, tokenArea: { area: "agents", level: "write", reply: true } },
      { id: "a1" },
      {},
      deps,
    );
  const pack: MemberPack = { areas: COVERS, agentCeiling: "office" };

  it("has its own text for an API token, for an agent and for a member: each has another next step", () => {
    const token = refusal(tokenOf(API_TOKEN_PRESETS.talkToAgents, undefined));
    const agent = refusal({
      scope: "agent",
      userId: "u1",
      agentId: "a2",
      agentAccess: "office",
      role: "member",
      capabilities: [],
      apiTokenLimits: grantAt("office").pack,
    } as Identity);
    const member = refusal({
      ...tokenOf(undefined, pack),
      scope: "user",
      apiTokenId: undefined,
    } as Identity);
    for (const each of [token, agent, member])
      expect(each).toMatchObject({ status: 403, code: AGENT_DOES_NOT_FIT });
    expect(
      new Set([token, agent, member].map((each) => each!.message)).size,
    ).toBe(3);
    // The same text for a member's token that their pack caps, and for a stop.
    expect(refusal(tokenOf(undefined, pack))!.message).toBe(token!.message);
    expect(
      refusal(
        tokenOf(API_TOKEN_PRESETS.talkToAgents, undefined),
        "agents.abort",
      )!.message,
    ).toBe(token!.message);
  });
});
