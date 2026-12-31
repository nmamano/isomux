// The conformance block of ApiTokens.tla against the server.
//
// The model reads its decisions from the block's tables (SendFn, OwnerFn,
// InboxFn), so each table must EQUAL the server's answer in both directions:
// a cell the table refuses and the server allows is an effect the model never
// explores. The server's answer is authorizeRoute over the real route
// declarations and buildProductionGuardDeps (formal/guard-calls.ts), and for
// a send the data mark of the agents.sendMessage handler (textIsPlain).
//
// FACT_SOURCES is pinned by moving one fact at a time: on the identity the
// request resolved (the snapshot) or in the office the guards read (live).
// A row passes when moving its fact on its side changes a decision, and a
// "snapshot" row also needs the same move on the live side to change none.
//
// INBOX_DECISION calls apiTokenInboxSenderOf (server/api-tokens.ts), the
// decision of the apiTokenInboxTargetAvailable precondition and of the check
// inside the token store lock, over real tokens in the store.

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

import {
  AGENT_ACCESS_STOPS,
  type AgentAccess,
} from "../../shared/agent-access.ts";
import {
  API_TOKEN_PRESETS,
  type ApiTokenArea,
} from "../../shared/api-token-limits.ts";
import {
  MEMBER_PACK_PRESETS,
  packCountsForRule,
  type MemberPack,
} from "../../shared/pack-fit.ts";
import { STATE_ROOT } from "../../server/config.ts";
import { seedUserRecord } from "../../server/test-support/user-record.ts";
import {
  _testResetApiTokens,
  apiTokenInboxSenderOf,
  mintApiToken,
} from "../../server/api-tokens.ts";
import { textIsPlain } from "../../server/identity/agent-fit.ts";
import { type Identity } from "../../server/identity/index.ts";
import type { GuardDeps } from "../../server/identity/guards.ts";
import { authorizeRoute } from "../../server/routes/executor.ts";
import { API_ROUTES } from "../../server/routes/table.ts";
import {
  agentId,
  executorAllows,
  roomId,
  routeOf,
  tsIdentity,
  userId,
  worldDeps,
  type IdentSpec,
  type MemberSpec,
  type TargetSpec,
  type TokenLimitsSpec,
} from "../guard-calls.ts";
import { parseConformanceBlock, str, type TlaValue } from "../tla-literal.ts";
import { apiCapabilities } from "../../server/policy/capabilities.ts";

const SPEC = readFileSync(join(import.meta.dir, "ApiTokens.tla"), "utf8");
const DEFS = parseConformanceBlock(SPEC);

function def(name: string): TlaValue {
  const value = DEFS.get(name);
  if (!value) throw new Error(`${name} is not in the conformance block`);
  return value;
}

// A set of tuples as sorted lines; a set inside a tuple prints sorted.
function rows(name: string): string[] {
  const v = def(name);
  if (v.kind !== "set") throw new Error(`${name}: expected a set`);
  const cell = (item: TlaValue): string => {
    if (item.kind === "set")
      return `{${item.items
        .map((i) => str(i, name))
        .sort()
        .join(",")}}`;
    return str(item, name);
  };
  const out = v.items.map((row) => {
    if (row.kind !== "seq") throw new Error(`${name}: expected tuples`);
    return row.items.map(cell).join(" ");
  });
  const twice = out.find((line, i) => out.indexOf(line) !== i);
  if (twice !== undefined) throw new Error(`${name}: ${twice} is given twice`);
  return out.sort();
}

function stringsOf(name: string): string[] {
  const v = def(name);
  if (v.kind !== "set") throw new Error(`${name}: expected a set`);
  return v.items.map((i) => str(i, name)).sort();
}

// --- The office --------------------------------------------------------------

const PACK: MemberPack = MEMBER_PACK_PRESETS.workWithAgents;
// The token's member is 2. The agent's manager is office owner 9 (no manager
// rooms), as SEND_DECISION assumes.
const MEMBER_ID = 2;
const MANAGER: MemberSpec = { id: 9, owner: true, rooms: [], os: 0 };
const AGENT = 1;

const memberOf = (
  role: string,
  pack: string,
  rooms: readonly number[],
): MemberSpec => ({
  id: MEMBER_ID,
  owner: role === "owner",
  rooms: [...rooms],
  os: 0,
  ...(pack === "workWithAgents" ? { pack: PACK } : {}),
});

const TALK = API_TOKEN_PRESETS.talkToAgents.areas;
// The model's limits kinds as the token stores them.
const KINDS: Record<string, TokenLimitsSpec | null> = {
  full: null,
  talkToAgents: { areas: TALK },
  repliesOnly: { areas: API_TOKEN_PRESETS.repliesOnly.areas, replies: true },
  roomR1: { areas: TALK, rooms: [1] },
  repliesAll: { replies: true },
};

const token = (m: MemberSpec, kind: string): IdentSpec => ({
  kind: "token",
  m,
  lim: KINDS[kind]!,
});

const target = (
  room: number,
  stop: AgentAccess,
  mgr = MANAGER,
): TargetSpec => ({
  id: AGENT,
  stop,
  room,
  mgr,
  spawner: null,
});

// agents.sendMessage: refused by the executor, or delivered with or without
// the data mark (handlers/conversation.ts, the api branch).
function sendOutcome(identity: Identity, deps: GuardDeps): string {
  const refused = authorizeRoute(
    routeOf("agents.sendMessage"),
    identity,
    { id: agentId(AGENT) },
    { text: "hi" },
    deps,
  );
  if (refused) return "refused";
  return textIsPlain(identity, agentId(AGENT), deps) ? "plain" : "data";
}

function ownerOutcome(identity: Identity, deps: GuardDeps): string {
  return authorizeRoute(
    routeOf("office.setInstructions"),
    identity,
    {},
    { text: "x" },
    deps,
  ) === null
    ? "allowed"
    : "refused";
}

const ROLE_PACKS: [string, string][] = [
  ["owner", "none"],
  ["member", "none"],
  ["member", "workWithAgents"],
];
const MEMBER_ROOMS: number[][] = [[], [1], [2], [1, 2]];
const AGENT_ROOMS = [1, 2];
const LEVELS: AgentAccess[] = ["chat", "standard"];
const YES_NO: [string, boolean][] = [
  ["no", false],
  ["yes", true],
];
const roomSet = (rooms: readonly number[]) =>
  `{${rooms.map(roomId).sort().join(",")}}`;

// --- The names --------------------------------------------------------------

describe("ApiTokens.tla names", () => {
  it("models the limits kinds the test builds", () => {
    expect(stringsOf("LIMIT_KINDS")).toEqual(Object.keys(KINDS).sort());
  });

  it("names presets and a member pack the code has", () => {
    expect(str(def("MEMBER_PACK"), "MEMBER_PACK")).toBe("workWithAgents");
    expect(Object.keys(MEMBER_PACK_PRESETS)).toContain("workWithAgents");
    const presets = new Set(
      rows("PRESET_AREAS").map((line) => line.split(" ")[0]),
    );
    for (const preset of presets)
      expect({ preset, inCode: preset in API_TOKEN_PRESETS }).toEqual({
        preset,
        inCode: true,
      });
  });

  it("names routes the table has", () => {
    const routes = rows("MODELED_ROUTES").map((line) => line.split(" "));
    expect(routes.map(([step]) => step).sort()).toEqual(
      [
        "adminRevoke",
        "drain",
        "inboxPost",
        "mint",
        "ownerOp",
        "revoke",
        "send",
      ].sort(),
    );
    for (const [, opId] of routes)
      expect({
        opId,
        inTable: API_ROUTES.some((r) => r.opId === opId),
      }).toEqual({ opId, inTable: true });
    const opOf = Object.fromEntries(routes);
    // The tables below are decided on these routes.
    expect(opOf.send).toBe("agents.sendMessage");
    expect(opOf.ownerOp).toBe("office.setInstructions");
    expect(opOf.inboxPost).toBe("apiTokenInbox.send");
  });
});

// --- PRESET_AREAS and EFFECTIVE ----------------------------------------------

describe("ApiTokens.tla PRESET_AREAS", () => {
  it("equals API_TOKEN_PRESETS on the modeled areas", () => {
    const model = rows("PRESET_AREAS");
    const presets = [...new Set(model.map((line) => line.split(" ")[0]!))];
    const areas = [
      ...new Set(model.map((line) => line.split(" ")[1]! as ApiTokenArea)),
    ];
    const code: string[] = [];
    for (const preset of presets) {
      const levels =
        API_TOKEN_PRESETS[preset as keyof typeof API_TOKEN_PRESETS].areas;
      for (const area of areas)
        if (levels[area]) code.push(`${preset} ${area} ${levels[area]}`);
    }
    expect(model).toEqual(code.sort());
    // The kinds are built from these presets: their limits must be the
    // preset's own, with the replies-only flag where the code has it.
    expect(API_TOKEN_PRESETS.repliesOnly.repliesOnly).toBe(true);
    expect("repliesOnly" in API_TOKEN_PRESETS.talkToAgents).toBe(false);
  });
});

describe("ApiTokens.tla EFFECTIVE", () => {
  it("equals the limits a resolved token carries", () => {
    const code: string[] = [];
    for (const kind of Object.keys(KINDS))
      for (const pack of ["none", "workWithAgents"]) {
        const limits = tsIdentity(
          token(memberOf("member", pack, [1]), kind),
        ).apiTokenLimits;
        const level = (area: ApiTokenArea) =>
          limits?.areas ? (limits.areas[area] ?? "none") : "write";
        const counts =
          limits?.areas && packCountsForRule(limits.areas) ? "yes" : "no";
        code.push(
          `${kind} ${pack} ${level("agents")} ${level("office")} ${counts}`,
        );
      }
    expect(rows("EFFECTIVE")).toEqual(code.sort());
  });
});

// --- TOKEN_REFUSED -----------------------------------------------------------

describe("ApiTokens.tla TOKEN_REFUSED", () => {
  it("lists the routes whose capability no token holds", () => {
    const refused = stringsOf("TOKEN_REFUSED");
    for (const opId of refused) {
      const auth = routeOf(opId).auth;
      if (auth.kind !== "capability") throw new Error(`${opId}: no capability`);
      const required =
        typeof auth.requiredCapability === "string"
          ? [auth.requiredCapability]
          : [...auth.requiredCapability];
      expect({
        opId,
        held: required.filter((c) => apiCapabilities().includes(c)),
      }).toEqual({ opId, held: [] });
    }
    // And the executor refuses an owner's full-access token on each.
    const owner = memberOf("owner", "none", []);
    const x = token(owner, "full");
    const deps = worldDeps(x, null, { killed: false, heard: false });
    const params: Record<string, Record<string, string>> = {
      "apiTokens.mint": {},
      "apiTokens.revoke": { id: "t2" },
      "apiTokens.adminRevoke": { username: `m${MEMBER_ID}`, id: "t2" },
    };
    for (const opId of refused)
      expect({
        opId,
        allowed: executorAllows(
          x,
          opId,
          params[opId] ?? {},
          { name: "n" },
          deps,
        ),
      }).toEqual({ opId, allowed: false });
  });
});

// --- OWNER_DECISION and SEND_DECISION ---------------------------------------

describe("ApiTokens.tla OWNER_DECISION", () => {
  it("equals the executor on office.setInstructions, in both directions", () => {
    const code: string[] = [];
    for (const kind of Object.keys(KINDS))
      for (const [role, pack] of ROLE_PACKS) {
        const x = token(memberOf(role, pack, [1]), kind);
        const deps = worldDeps(x, null, { killed: false, heard: false });
        code.push(
          `${kind} ${role} ${pack} ${ownerOutcome(tsIdentity(x), deps)}`,
        );
      }
    expect(rows("OWNER_DECISION")).toEqual(code.sort());
  });
});

describe("ApiTokens.tla SEND_DECISION", () => {
  it("equals the executor and the data mark on agents.sendMessage, in both directions", () => {
    const code: string[] = [];
    for (const kind of Object.keys(KINDS))
      for (const [role, pack] of ROLE_PACKS)
        for (const rooms of MEMBER_ROOMS)
          for (const room of AGENT_ROOMS)
            for (const level of LEVELS)
              for (const [heardName, heard] of YES_NO) {
                const x = token(memberOf(role, pack, rooms), kind);
                const deps = worldDeps(x, target(room, level), {
                  killed: false,
                  heard,
                });
                code.push(
                  [
                    kind,
                    role,
                    pack,
                    roomSet(rooms),
                    roomId(room),
                    level,
                    heardName,
                    sendOutcome(tsIdentity(x), deps),
                  ].join(" "),
                );
              }
    expect(code.length).toBe(480);
    expect(rows("SEND_DECISION")).toEqual(code.sort());
  });
});

// --- INBOX_DECISION ----------------------------------------------------------

function clearTokenStore(): void {
  _testResetApiTokens();
  rmSync(join(STATE_ROOT, "api-token-logs"), { recursive: true, force: true });
  for (const name of readdirSync(STATE_ROOT))
    if (name.startsWith("api-tokens.json"))
      rmSync(join(STATE_ROOT, name), { recursive: true, force: true });
}

describe("ApiTokens.tla INBOX_DECISION", () => {
  // A token is minted only for a member with a record (task 1c27b906).
  let unseed: () => void = () => {};
  beforeEach(() => {
    clearTokenStore();
    unseed = seedUserRecord(userId(2));
  });
  afterEach(() => {
    unseed();
    clearTokenStore();
  });

  it("equals the guard and the precondition of apiTokenInbox.send, in both directions", async () => {
    // The token's member is 2, another member 3. The agent's manager is one
    // of them, with each set of rooms (task 61c3af30: the manager must reach
    // the agent's room now). The token is minted once per kind.
    const tokenMember = 2;
    const other = 3;
    const code: string[] = [];
    for (const [kind, lim] of Object.entries(KINDS)) {
      const minted = await mintApiToken({
        userId: userId(tokenMember),
        name: kind,
        expiresInDays: null,
        ...(lim
          ? {
              limits: {
                ...(lim.areas ? { areas: lim.areas } : {}),
                ...(lim.rooms ? { rooms: lim.rooms.map(roomId) } : {}),
                ...(lim.replies ? { repliesOnly: true as const } : {}),
              },
            }
          : {}),
      });
      const tokenId = minted.apiToken.id;
      for (const [manages, id] of [
        ["same", tokenMember],
        ["other", other],
      ] as const)
        for (const rooms of MEMBER_ROOMS)
          for (const room of AGENT_ROOMS) {
            const m: MemberSpec = {
              id,
              owner: false,
              rooms: [...rooms],
              os: 0,
            };
            const sender: IdentSpec = {
              kind: "agent",
              m,
              id: AGENT,
              stop: "standard",
              room,
            };
            const deps = worldDeps(sender, null, {
              killed: false,
              heard: false,
            });
            const guard = executorAllows(
              sender,
              "apiTokenInbox.send",
              { tokenId },
              { text: "hi" },
              deps,
            );
            // The precondition and the check inside the lock: the office
            // passes memberHasRoomAccess (room.access with no token rooms),
            // here the guards' hasRoomAccess through an agent identity of
            // that member (no token rooms), which decides the same.
            const pre =
              apiTokenInboxSenderOf(
                tokenId,
                {
                  id: agentId(AGENT),
                  userId: userId(m.id),
                  roomId: roomId(room),
                  access: "standard",
                  privileged: false,
                  name: "Agent",
                  roomName: "Room",
                },
                (uid, r) =>
                  deps.hasRoomAccess({ ...tsIdentity(sender), userId: uid }, r),
              ) !== null;
            code.push(
              `${kind} ${manages} ${roomSet(rooms)} ${roomId(room)} ${guard && pre ? "allowed" : "refused"}`,
            );
          }
    }
    expect(code.length).toBe(80);
    expect(rows("INBOX_DECISION")).toEqual(code.sort());
  });
});

// --- FACT_SOURCES ------------------------------------------------------------

// One probe world: the token's member as the identity stamped it and as the
// office holds it now, the token's limits, and the agent. stampEdit changes
// one field of the stamped identity, as a change between resolve and
// authorize would leave it.
interface Probe {
  stamp: MemberSpec;
  live: MemberSpec;
  stampEdit?: (identity: Identity) => Identity;
  kind: string;
  room: number;
  level: AgentAccess;
  heard: boolean;
  managedByMember: boolean;
}

// Every decision of the modeled token routes in a probe world. The agent
// takes every stop, so a fact that decides only above Standard (the pack's
// rooms in the fit rule) still shows.
function decisions(p: Probe): string {
  const stamped = tsIdentity(token(p.stamp, p.kind));
  const identity = p.stampEdit ? p.stampEdit(stamped) : stamped;
  const x = token(p.live, p.kind);
  const mgr = p.managedByMember ? p.live : MANAGER;
  const deps = worldDeps(x, target(p.room, p.level, mgr), {
    killed: false,
    heard: p.heard,
  });
  return `${sendOutcome(identity, deps)} ${ownerOutcome(identity, deps)}`;
}

const onLive =
  (change: Partial<MemberSpec>) =>
  (p: Probe): Probe => ({ ...p, live: { ...p.live, ...change } });

// Each row of FACT_SOURCES -> the side its fact sits on (the identity at
// resolve, or the office at authorize) and how to move it there alone.
const MOVES: Record<
  string,
  {
    side: "snapshot" | "stored" | "live" | "unread";
    move: (p: Probe) => Probe;
  }
> = {
  // Stamped on the identity, but no modeled route reads it for a token: an
  // owner route asks the live record (ownerUser).
  role: {
    side: "unread",
    move: (p) => ({
      ...p,
      stampEdit: (id) => ({
        ...id,
        role: id.role === "owner" ? "member" : "owner",
      }),
    }),
  },
  ownerUser: { side: "live", move: onLive({ owner: true }) },
  limits: {
    side: "snapshot",
    move: (p) => ({
      ...p,
      kind: p.kind === "full" ? "talkToAgents" : "full",
    }),
  },
  memberPack: {
    side: "snapshot",
    move: (p) => ({
      ...p,
      stamp: p.stamp.pack
        ? { ...p.stamp, pack: undefined }
        : { ...p.stamp, pack: PACK },
    }),
  },
  packRooms: {
    side: "snapshot",
    move: (p) => ({
      ...p,
      stampEdit: (id) =>
        id.memberPack
          ? {
              ...id,
              memberPack: { ...id.memberPack, rooms: [roomId(2)] },
            }
          : id,
    }),
  },
  memberRooms: { side: "live", move: onLive({ rooms: [1, 2] }) },
  tokenRooms: {
    side: "stored",
    move: (p) => ({
      ...p,
      kind: p.kind === "roomR1" ? "talkToAgents" : "roomR1",
    }),
  },
  heardFrom: { side: "live", move: (p) => ({ ...p, heard: !p.heard }) },
  agentRoom: {
    side: "live",
    move: (p) => ({ ...p, room: p.room === 1 ? 2 : 1 }),
  },
  agentLevel: {
    side: "live",
    move: (p) => ({ ...p, level: p.level === "chat" ? "office" : "chat" }),
  },
  agentManager: {
    side: "live",
    move: (p) => ({ ...p, managedByMember: !p.managedByMember }),
  },
};

// The base probes: every kind, agent room, stop, heard and manager, with the
// member plain and with the pack, at room 1.
function bases(): Probe[] {
  const out: Probe[] = [];
  for (const pack of [undefined, PACK])
    for (const kind of Object.keys(KINDS))
      for (const room of AGENT_ROOMS)
        for (const level of AGENT_ACCESS_STOPS)
          for (const heard of [false, true])
            for (const managedByMember of [false, true]) {
              const m: MemberSpec = {
                id: MEMBER_ID,
                owner: false,
                rooms: [1],
                os: 0,
                ...(pack ? { pack } : {}),
              };
              out.push({
                stamp: m,
                live: m,
                kind,
                room,
                level,
                heard,
                managedByMember,
              });
            }
  return out;
}

// Whether the move changes some decision of some base probe.
const changesADecision = (move: (p: Probe) => Probe): boolean =>
  bases().some((p) => decisions(p) !== decisions(move(p)));

describe("ApiTokens.tla FACT_SOURCES", () => {
  const table = rows("FACT_SOURCES").map((line) => line.split(" "));

  it("names only facts the test can move", () => {
    expect(table.map(([fact]) => fact).sort()).toEqual(
      Object.keys(MOVES).sort(),
    );
  });

  for (const [fact, source] of table) {
    it(`${fact} is read from ${source}`, () => {
      const { side, move } = MOVES[fact!]!;
      expect({ fact, side: side as string }).toEqual({ fact, side: source });
      // The fact decides something on its side, so the row is not vacuous;
      // an "unread" fact decides nothing.
      expect({ fact, decides: changesADecision(move) }).toEqual({
        fact,
        decides: side !== "unread",
      });
    });
  }

  // The member's pack has a live copy too, on the user record. The model
  // stamps it at resolve, so the live copy alone must decide nothing.
  it("reads the member's pack from the snapshot only", () => {
    expect(
      changesADecision((p) => ({
        ...p,
        live: p.live.pack
          ? { ...p.live, pack: undefined }
          : { ...p.live, pack: PACK },
      })),
    ).toBe(false);
  });
});
