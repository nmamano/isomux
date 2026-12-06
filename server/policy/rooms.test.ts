// Row 9, room access (task 00d83732 slice 19): room.access in its three
// uses, "room" (canAccess, roomAllowedForSession, the set form, the room
// chats), "all" (sessionHasFullRoomAccess) and "guard" (the route guards'
// room answer, with a room-limited token's cut). Cedar decides
// (rules/room.cedar) on finite facts; no shadow (the PM's standing ruling
// for finite facts), so these grids are the check. The oracle is the TS as
// it decided before the switch, frozen in
// server/test-support/rooms-frozen.ts. No answer changes. The office grid
// is server/test-support/rooms-office.test.ts.

import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { buildProductionGuardDeps } from "../identity/guard-deps.ts";
import type { GuardDepsLiveReaders } from "../identity/guard-deps.ts";
import type { Identity } from "../identity/index.ts";
import {
  frozenAccessibleRoomIdsFor,
  frozenCanAccess,
  frozenHasRoomAccess,
  frozenRoomAllowedForSession,
  frozenSessionHasFullRoomAccess,
  type FrozenRoomUser,
  type FrozenRoomWorld,
} from "../test-support/rooms-frozen.ts";
import {
  loadCedarPolicies,
  restoreShippedCedarPolicies,
  unloadCedarPoliciesForTest,
} from "./cedar.ts";
import {
  decide,
  onDecision,
  POLICY_FACTS_INVALID,
  type PolicyRequest,
} from "./core.ts";
import { takePolicyEvents } from "./policy-events.ts";
import { PROPERTY_CHECKS } from "./proofs.ts";
import {
  accessibleRoomSet,
  roomAccess,
  roomInAccessibleSet,
  type RoomAccessInput,
  type RoomUse,
} from "./rooms.ts";
import {
  plantFactsInvalid,
  restorePlantedPolicies,
} from "../test-support/policy-plant.ts";

beforeAll(() => {
  loadCedarPolicies();
}, 30_000);

afterEach(() => {
  restorePlantedPolicies();
  restoreShippedCedarPolicies();
  takePolicyEvents();
});

type RoomReq = Extract<PolicyRequest, { action: "room.access" }>;

// ------------------------------------------------------------ the facts

interface Facts {
  use: string;
  lobby: boolean;
  hasUser: boolean;
  owner: boolean;
  granted: boolean;
  grantedAll: boolean;
  tokenLimited: boolean;
  inTokenRooms: boolean;
}

const req = (f: Facts): RoomReq => ({
  action: "room.access",
  principal: {
    hasUser: f.hasUser,
    owner: f.owner,
    granted: f.granted,
    grantedAll: f.grantedAll,
    tokenLimited: f.tokenLimited,
    inTokenRooms: f.inTokenRooms,
  },
  resource: { use: f.use, lobby: f.lobby },
  context: {},
});

// The facts the loader can give (R4 of the design and the read order): one
// fact per lookup, an unread fact false.
function valid(f: Facts): boolean {
  const known = ["room", "all", "guard"].includes(f.use);
  const noUser =
    f.hasUser ||
    (!f.owner &&
      !f.granted &&
      !f.grantedAll &&
      !f.tokenLimited &&
      !f.inTokenRooms &&
      !f.lobby);
  const tokenOut =
    !f.tokenLimited ||
    f.inTokenRooms ||
    (!f.owner && !f.granted && !f.grantedAll && !f.lobby);
  return (
    known &&
    noUser &&
    (f.tokenLimited || !f.inTokenRooms) &&
    (!f.tokenLimited || f.use === "guard") &&
    tokenOut &&
    (!f.lobby || !f.owner) &&
    (!f.granted || (!f.lobby && !f.owner)) &&
    (f.use !== "all" || (!f.lobby && !f.granted)) &&
    (!f.grantedAll || ((f.use === "all" || f.use === "guard") && !f.owner)) &&
    (f.use !== "guard" || !f.grantedAll || (!f.lobby && !f.granted))
  );
}

// The old TS rules (server/test-support/rooms-frozen.ts) restated on the
// facts.
function oldRule(f: Facts): boolean {
  if (!f.hasUser) return false;
  if (f.use === "all") return f.owner || f.grantedAll;
  if (f.use === "room") return f.lobby || f.owner || f.granted;
  return (
    (!f.tokenLimited || f.inTokenRooms) &&
    (f.owner || f.grantedAll || f.lobby || f.granted)
  );
}

function* everyFacts(): Generator<Facts> {
  const bits = [false, true];
  for (const use of ["room", "all", "guard", "set"])
    for (const lobby of bits)
      for (const hasUser of bits)
        for (const owner of bits)
          for (const granted of bits)
            for (const grantedAll of bits)
              for (const tokenLimited of bits)
                for (const inTokenRooms of bits)
                  yield {
                    use,
                    lobby,
                    hasUser,
                    owner,
                    granted,
                    grantedAll,
                    tokenLimited,
                    inTokenRooms,
                  };
}

describe("room.access: the Cedar rules on every combination of facts", () => {
  // MUTANT: any term of the room-access permit or of room-facts-invalid
  // (dies on its cells).
  test("valid facts answer as the old TS rule, and every other combination is policy_facts_invalid", () => {
    const wrong: string[] = [];
    const seen = new Set<string>();
    for (const f of everyFacts()) {
      const d = decide(req(f));
      const got = d.allow
        ? "allow"
        : d.code === POLICY_FACTS_INVALID
          ? "invalid"
          : "deny";
      const want = !valid(f) ? "invalid" : oldRule(f) ? "allow" : "deny";
      if (got !== want)
        wrong.push(`${JSON.stringify(f)}: ${got}, want ${want}`);
      seen.add(`${f.use} ${want}`);
    }
    expect(wrong.slice(0, 20)).toEqual([]);
    // The grid's own coverage: each use both admits and refuses.
    for (const use of ["room", "all", "guard"])
      expect([use, seen.has(`${use} allow`), seen.has(`${use} deny`)]).toEqual([
        use,
        true,
        true,
      ]);
    takePolicyEvents();
  });
});

describe("room.access: the facts no user or room has", () => {
  const f = (over: Partial<Facts>): Facts => ({
    use: "guard",
    lobby: false,
    hasUser: true,
    owner: false,
    granted: false,
    grantedAll: false,
    tokenLimited: false,
    inTokenRooms: false,
    ...over,
  });
  type Row = [string, Facts, Partial<Facts>];
  // Each row spoils one condition only: the facts before it are valid.
  const ROWS: Row[] = [
    ["a use that does not exist", f({}), { use: "set" }],
    ["a room answer with no user", f({ hasUser: false }), { lobby: true }],
    [
      "in the token's rooms with no token",
      f({ use: "room" }),
      { inTokenRooms: true },
    ],
    [
      "a token on use room",
      f({ use: "room", granted: true }),
      { tokenLimited: true, inTokenRooms: true },
    ],
    [
      "a fact read past a token's cut",
      f({ tokenLimited: true }),
      { owner: true },
    ],
    ["the owner read after the lobby", f({ lobby: true }), { owner: true }],
    ["a grant read for an owner", f({ owner: true }), { granted: true }],
    ["a room on use all", f({ use: "all" }), { lobby: true }],
    ["grantedAll on use room", f({ use: "room" }), { grantedAll: true }],
    [
      "grantedAll read for an owner",
      f({ use: "all", owner: true }),
      { grantedAll: true },
    ],
    [
      "grantedAll read on guard before the grant",
      f({ grantedAll: true }),
      { granted: true },
    ],
  ];
  // MUTANT: drop one condition of room-facts-invalid (dies on its row).
  test.each(ROWS)(
    "%s: a deny with policy_facts_invalid, recorded as its own kind",
    (_name, facts, spoil) => {
      const before = decide(req(facts));
      expect(before.allow || before.code !== POLICY_FACTS_INVALID).toBe(true);
      takePolicyEvents();
      const d = decide(req({ ...facts, ...spoil }));
      expect([d.allow, d.allow ? null : d.code]).toEqual([
        false,
        POLICY_FACTS_INVALID,
      ]);
      expect(takePolicyEvents().map((e) => [String(e.kind), e.action])).toEqual(
        [["facts-invalid", "room.access"]],
      );
    },
  );
});

// ------------------------------------------------------------ the loader

// Three live rooms (the lobby and two ordinary rooms), a closed room some
// grants still name, and an id no room ever had.
const LOBBY = "lobby";
const RA = "r-a";
const RB = "r-b";
const CLOSED = "r-closed";
const UNKNOWN = "r-unknown";
const LIVE = [LOBBY, RA, RB];
const ROOM_IDS = [LOBBY, RA, RB, CLOSED, UNKNOWN];

const USERS: Record<string, FrozenRoomUser | null> = {
  owner: { role: "owner", allowedRooms: [] },
  "owner-with-grants": { role: "owner", allowedRooms: [RA] },
  member: { role: "member", allowedRooms: [RA] },
  "member-all": { role: "member", allowedRooms: [RA, RB] },
  "member-stale": { role: "member", allowedRooms: [RA, CLOSED] },
  "member-none": { role: "member", allowedRooms: [] },
  removed: null,
};

const world: FrozenRoomWorld = {
  getUserById: (id) => USERS[id] ?? null,
  rooms: LIVE,
  ordinaryRooms: [RA, RB],
  isLobbyRoom: (id) => id === LOBBY,
};

// The token limits a guard sees: none, one room, none of the rooms, the
// lobby and a room.
const TOKENS: (readonly string[] | null)[] = [null, [RA], [], [LOBBY, RB]];

function input(
  use: RoomUse,
  userKey: string,
  roomId: string | undefined,
  tokenRooms: readonly string[] | null,
  reads: { live: number },
): RoomAccessInput {
  return {
    use,
    user: USERS[userKey],
    roomId,
    isLobby: (id) => id === LOBBY,
    liveRoomIds: () => {
      reads.live++;
      return LIVE;
    },
    tokenRooms,
  };
}

describe("room.access: the loader and its decision against the frozen TS", () => {
  // MUTANT: a loader fact read wrong (the lobby, the role, the grant, the
  // grant list, the full grant, the token cut) dies on its cells; the
  // owner shortcut or the full-access loop dropped.
  test("use room, all and guard answer as canAccess, sessionHasFullRoomAccess and guard-deps hasRoomAccess, through one decision", () => {
    const wrong: string[] = [];
    let decisions = 0;
    const off = onDecision((r) => {
      if (r.action === "room.access") decisions++;
    });
    try {
      for (const userKey of Object.keys(USERS)) {
        const user = USERS[userKey];
        const reads = { live: 0 };
        decisions = 0;
        const all = roomAccess(input("all", userKey, undefined, null, reads));
        if (all !== frozenSessionHasFullRoomAccess(world, userKey))
          wrong.push(`all ${userKey}: ${all}`);
        if (decisions !== 1)
          wrong.push(`all ${userKey}: ${decisions} decisions`);
        for (const roomId of ROOM_IDS) {
          decisions = 0;
          const room = roomAccess(input("room", userKey, roomId, null, reads));
          const wantRoom = user
            ? frozenCanAccess(world, user, roomId)
            : frozenRoomAllowedForSession(world, userKey, roomId);
          if (room !== wantRoom)
            wrong.push(`room ${userKey} ${roomId}: ${room}`);
          if (decisions !== 1)
            wrong.push(`room ${userKey} ${roomId}: ${decisions} decisions`);
          for (const tokenRooms of TOKENS) {
            decisions = 0;
            const guard = roomAccess(
              input("guard", userKey, roomId, tokenRooms, reads),
            );
            const wantGuard = frozenHasRoomAccess(
              world,
              userKey,
              tokenRooms ?? undefined,
              roomId,
            );
            if (guard !== wantGuard)
              wrong.push(
                `guard ${userKey} ${roomId} token=${JSON.stringify(tokenRooms)}: ${guard}`,
              );
            if (decisions !== 1)
              wrong.push(`guard ${userKey} ${roomId}: ${decisions} decisions`);
          }
        }
      }
    } finally {
      off();
    }
    expect(wrong).toEqual([]);
    expect(takePolicyEvents()).toEqual([]);
  });

  // The set form (accessibleRoomIdsFor) filters its candidates through use
  // "room" with the grant list the caller passed: update_user's new grants
  // (the override) before they are stored. Every candidate stays: the set
  // is the frozen one.
  // MUTANT: the loader reads the record's grants and not the override
  // (dies: a newly granted room drops out).
  test("use room reads the grant list it is given: every candidate of the frozen set stays", () => {
    const reads = { live: 0 };
    const wrong: string[] = [];
    for (const userKey of Object.keys(USERS)) {
      const user = USERS[userKey];
      if (!user) continue;
      for (const override of [
        undefined,
        [],
        [RB],
        [RA, CLOSED],
        [RB, UNKNOWN],
      ]) {
        const frozen = frozenAccessibleRoomIdsFor(world, user, override);
        for (const roomId of frozen) {
          const kept = roomAccess({
            ...input("room", userKey, roomId, null, reads),
            grants: user.role === "owner" ? undefined : override,
          });
          if (!kept)
            wrong.push(
              `${userKey} ${JSON.stringify(override)}: ${roomId} dropped`,
            );
        }
      }
    }
    expect(wrong).toEqual([]);
    // The enabling condition: the override names a room the record does not.
    expect(USERS.member!.allowedRooms.includes(RB)).toBe(false);
  });

  // The quirk the switch keeps: a member who holds every live room reaches
  // any room id through the guard, a closed or unknown one too, while use
  // "room" (the WebSocket filter) does not.
  test("a member granted every live room reaches a closed and an unknown id through the guard only", () => {
    const reads = { live: 0 };
    for (const roomId of [CLOSED, UNKNOWN])
      expect([
        roomId,
        roomAccess(input("guard", "member-all", roomId, null, reads)),
        roomAccess(input("room", "member-all", roomId, null, reads)),
      ]).toEqual([roomId, true, false]);
  });

  // Lookup economy (the design's read order): use "room" never reads the
  // live rooms; "all" reads them once for a non-owner and never for an
  // owner; "guard" reads them once, last, only when the lobby, the owner
  // role and the grant all said no, and never past a token's cut.
  // MUTANT: grantedAll read first on guard, or for an owner, or on use room
  // (dies on the counts).
  test("the live rooms are read only where the rule needs the full grant", () => {
    const wrong: string[] = [];
    for (const userKey of Object.keys(USERS)) {
      const user = USERS[userKey];
      const count = (
        use: RoomUse,
        roomId: string | undefined,
        tokenRooms: readonly string[] | null,
      ) => {
        const reads = { live: 0 };
        roomAccess(input(use, userKey, roomId, tokenRooms, reads));
        return reads.live;
      };
      const wantAll = user && user.role !== "owner" ? 1 : 0;
      if (count("all", undefined, null) !== wantAll)
        wrong.push(`all ${userKey}`);
      for (const roomId of ROOM_IDS) {
        if (count("room", roomId, null) !== 0)
          wrong.push(`room ${userKey} ${roomId}`);
        for (const tokenRooms of TOKENS) {
          const cut = tokenRooms !== null && !tokenRooms.includes(roomId);
          const want =
            user &&
            !cut &&
            roomId !== LOBBY &&
            user.role !== "owner" &&
            !user.allowedRooms.includes(roomId)
              ? 1
              : 0;
          const got = count("guard", roomId, tokenRooms);
          if (got !== want)
            wrong.push(
              `guard ${userKey} ${roomId} token=${JSON.stringify(tokenRooms)}: ${got}`,
            );
        }
      }
    }
    expect(wrong).toEqual([]);
  });
});

// ------------------------------------------------------------ the set form

describe("room.access: the set form and its predicate against the frozen set", () => {
  const ORDINARY = [RA, RB];
  const OVERRIDES: (readonly string[] | undefined)[] = [
    undefined,
    [],
    [RB],
    [RA, CLOSED],
    [RB, UNKNOWN],
    [LOBBY, RA],
  ];

  // accessibleRoomSet is accessibleRoomIdsFor, and roomInAccessibleSet is
  // its .has (inAccessibleRooms), on every user, override and room id: an
  // owner's set is the live ordinary rooms (never the lobby, a closed or an
  // unknown id, whatever its grants), a member's is the override or its
  // grants (stale and unknown ids kept, the lobby only when granted).
  // MUTANT: the owner's candidate test dropped (dies: the lobby, a closed
  // and an unknown id are in); the member's candidate test dropped (dies:
  // the lobby is in); the member's candidates or decision read the record
  // and not the override (dies: an overridden room drops out or stays).
  test("every user, override and room id answers as the frozen set", () => {
    const wrong: string[] = [];
    for (const userKey of Object.keys(USERS)) {
      const user = USERS[userKey];
      if (!user) continue;
      for (const grants of OVERRIDES) {
        const frozen = frozenAccessibleRoomIdsFor(world, user, grants);
        const set = accessibleRoomSet({
          user,
          grants,
          ordinaryRoomIds: () => ORDINARY,
          isLobby: (id) => id === LOBBY,
        });
        const label = `${userKey} ${JSON.stringify(grants)}`;
        if (
          JSON.stringify([...set].sort()) !== JSON.stringify([...frozen].sort())
        )
          wrong.push(`${label}: set ${JSON.stringify([...set])}`);
        for (const roomId of ROOM_IDS) {
          const has = roomInAccessibleSet({
            user,
            roomId,
            grants,
            isOrdinaryRoom: (id) => ORDINARY.includes(id),
            isLobby: (id) => id === LOBBY,
          });
          if (has !== frozen.has(roomId))
            wrong.push(`${label} ${roomId}: ${has}`);
        }
      }
    }
    expect(wrong).toEqual([]);
    // The enabling conditions: use "room" alone lets an owner into the
    // lobby and a closed room, and a member into the lobby, so only the
    // candidate test keeps them out; a member's stale and unknown grants
    // are in the frozen set; an owner's grants name a room it gets anyway.
    const owner = USERS.owner!;
    const member = USERS.member!;
    expect([
      roomAccess({
        use: "room",
        user: owner,
        roomId: LOBBY,
        isLobby: (id) => id === LOBBY,
      }),
      roomAccess({
        use: "room",
        user: owner,
        roomId: CLOSED,
        isLobby: (id) => id === LOBBY,
      }),
      roomAccess({
        use: "room",
        user: member,
        roomId: LOBBY,
        isLobby: (id) => id === LOBBY,
      }),
      frozenAccessibleRoomIdsFor(world, USERS["member-stale"]!).has(CLOSED),
      frozenAccessibleRoomIdsFor(world, member, [RB, UNKNOWN]).has(UNKNOWN),
      frozenAccessibleRoomIdsFor(world, USERS["owner-with-grants"]!).has(RB),
    ]).toEqual([true, true, true, true, true, true]);
  });

  // One memo per build: a set makes one decision per distinct fact set,
  // not one per candidate, and reads the ordinary rooms once, for an
  // owner only.
  // MUTANT: the memo dropped or made per candidate (dies: 2 decisions for
  // an owner's 2 rooms); ordinaryRoomIds read for a member (dies: 1).
  test("a set build makes one decision per fact set and reads the ordinary rooms once, for an owner", () => {
    let decisions = 0;
    const off = onDecision((r) => {
      if (r.action === "room.access") decisions++;
    });
    const build = (user: FrozenRoomUser, grants?: readonly string[]) => {
      const reads = { ordinary: 0 };
      decisions = 0;
      const set = accessibleRoomSet({
        user,
        grants,
        ordinaryRoomIds: () => {
          reads.ordinary++;
          return ORDINARY;
        },
        isLobby: (id) => id === LOBBY,
      });
      return [set.size, decisions, reads.ordinary];
    };
    try {
      expect([
        build(USERS.owner!),
        build(USERS["member-all"]!),
        build(USERS["member-stale"]!, [RA, RB, CLOSED, UNKNOWN]),
      ]).toEqual([
        [2, 1, 1],
        [2, 1, 0],
        [4, 1, 0],
      ]);
    } finally {
      off();
    }
  });
});

// ------------------------------------------------------------ guard-deps

describe("room.access: guard-deps hasRoomAccess on its live lookups", () => {
  // The production guard deps on lookups only (S1 of the review): the
  // token cut and the rule are guard-deps' own.
  function deps() {
    const readers = {
      roomUser: (userId: string) => USERS[userId] ?? null,
      isLobbyRoom: (roomId: string) => roomId === LOBBY,
      getRooms: () => LIVE.map((id) => ({ id })),
      getAllAgents: () => [],
      killedAgentManagerUserId: () => null,
    } as unknown as GuardDepsLiveReaders;
    return buildProductionGuardDeps(readers);
  }
  const identity = (
    userId: string | null,
    tokenRooms: readonly string[] | null,
  ): Identity =>
    ({
      scope: tokenRooms === null ? "user" : "api",
      userId,
      role: "member",
      capabilities: [],
      ...(tokenRooms !== null
        ? { apiTokenLimits: { rooms: [...tokenRooms] } }
        : {}),
    }) as unknown as Identity;

  // MUTANT: guard-deps drops the token cut, or passes no token rooms
  // (dies: a limited token reaches a room outside its rooms); the
  // no-userId answer dropped.
  test("every identity, member and room answers as the frozen guard, token cut included", () => {
    const d = deps();
    const wrong: string[] = [];
    for (const userKey of [...Object.keys(USERS), null])
      for (const tokenRooms of TOKENS)
        for (const roomId of ROOM_IDS) {
          const got = d.hasRoomAccess(identity(userKey, tokenRooms), roomId);
          const want = frozenHasRoomAccess(
            world,
            userKey,
            tokenRooms ?? undefined,
            roomId,
          );
          if (got !== want)
            wrong.push(
              `${userKey} token=${JSON.stringify(tokenRooms)} ${roomId}: ${got}`,
            );
        }
    expect(wrong).toEqual([]);
    // The enabling condition: the token cut changes some cell (an owner's
    // limited token outside its rooms).
    expect(d.hasRoomAccess(identity("owner", null), RB)).toBe(true);
    expect(d.hasRoomAccess(identity("owner", [RA]), RB)).toBe(false);
  });
});

// ------------------------------------------------------------ failures

describe("room.access: a failure of the policy core", () => {
  // MUTANT: roomAccess reads a failure as access (dies: true).
  test("room-facts-invalid fires: every use answers no access, and the event is recorded", () => {
    const reads = { live: 0 };
    const cases: RoomAccessInput[] = [
      input("room", "owner", LOBBY, null, reads),
      input("room", "member", RA, null, reads),
      input("all", "owner", undefined, null, reads),
      input("guard", "owner", RA, null, reads),
      input("guard", "member-all", UNKNOWN, null, reads),
    ];
    // The enabling condition: each case is access before the plant.
    expect(cases.map((c) => roomAccess(c))).toEqual(cases.map(() => true));
    plantFactsInvalid("room-facts-invalid");
    takePolicyEvents();
    expect(cases.map((c) => roomAccess(c))).toEqual(cases.map(() => false));
    expect(takePolicyEvents().map((e) => [String(e.kind), e.action])).toEqual(
      cases.map(() => ["facts-invalid", "room.access"]),
    );
  });

  test("no rules loaded: every use answers no access", () => {
    const reads = { live: 0 };
    unloadCedarPoliciesForTest();
    expect([
      roomAccess(input("room", "owner", LOBBY, null, reads)),
      roomAccess(input("all", "owner", undefined, null, reads)),
      roomAccess(input("guard", "owner", RA, null, reads)),
    ]).toEqual([false, false, false]);
  });
});

// ------------------------------------------------------------ the proofs

describe("room.access: the proofs", () => {
  test("the action has a property that must hold, and its file exists", () => {
    const checks = PROPERTY_CHECKS.filter(
      (c) => c.action === "room.access" && c.expect === "holds",
    );
    expect(checks.length).toBeGreaterThan(0);
    const missing = checks
      .map((c) => c.property)
      .filter((p) => !existsSync(join(import.meta.dir, "properties", p)));
    expect(missing).toEqual([]);
  });
});
