// Row 16, the outside senders (task 00d83732 slice 16): sender.route (which
// agent a member's Discord, WhatsApp or Telegram route may feed), sender.author (a
// Discord bot or webhook message only on an includeBots route), target.reach
// (the owner of a webhook or schedule reaches its target agent; at a write,
// the caller too) and target.job (the owner of a webhook runs its schedule).
// Cedar decides (rules/sender.cedar, rules/target.cedar) on finite facts; no
// shadow (the PM's standing ruling for finite facts), so these grids are the
// check. The office grid of target.reach and the route's room answer is
// server/test-support/outside-senders-office.test.ts.
//
// The oracle is the TS as it decided before the switch, frozen in
// server/test-support/senders-frozen.ts and targets-frozen.ts. The switch
// changes one answer on purpose (Isomux PM, 2026-12-06: a route acts with
// its member's reach): a member who is not an office owner feeds its own
// agent only in a room it reaches; the new dead kind agent_out_of_rooms
// comes last, so only a route live before changes.

import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  AGENT_ACCESS_STOPS,
  type AgentAccess,
} from "../../shared/agent-access.ts";
import type { UserRecord } from "../../shared/types.ts";
import {
  createDiscordRoutes,
  type DiscordRoutesDeps,
} from "../discord/routes.ts";
import {
  createWhatsAppRoutes,
  type WhatsAppRoutesDeps,
} from "../whatsapp/routes.ts";
import {
  createTelegramRoutes,
  type TelegramRoutesDeps,
} from "../telegram/routes.ts";
import {
  ownerMayRunCronjob,
  ownerReachesAgent,
  type TargetReachDeps,
} from "../identity/target-reach.ts";
import {
  frozenAgentProblem,
  frozenAuthorKept,
} from "../test-support/senders-frozen.ts";
import {
  loadCedarPolicies,
  restoreShippedCedarPolicies,
  setCedarPoliciesForTest,
  shippedPolicyText,
  unloadCedarPoliciesForTest,
} from "./cedar.ts";
import {
  decide,
  onDecision,
  POLICY_ENGINE_ERROR,
  POLICY_FACTS_INVALID,
  type PolicyRequest,
} from "./core.ts";
import { takePolicyEvents } from "./policy-events.ts";
import { PROPERTY_CHECKS } from "./proofs.ts";
import { authorAllowed } from "./senders.ts";

type Req<A extends PolicyRequest["action"]> = Extract<
  PolicyRequest,
  { action: A }
>;

beforeAll(() => {
  loadCedarPolicies();
}, 30_000);

let planted = false;
afterEach(() => {
  if (planted) restoreShippedCedarPolicies();
  planted = false;
});

function seen<T>(
  action: string,
  fn: () => T,
): { value: T; requests: PolicyRequest[] } {
  const requests: PolicyRequest[] = [];
  const off = onDecision((req) => {
    if (req.action === action) requests.push(req);
  });
  try {
    return { value: fn(), requests };
  } finally {
    off();
  }
}

function reach(req: PolicyRequest, reached: Set<string>) {
  for (const [k, v] of Object.entries(req.principal))
    reached.add(`principal.${k}=${String(v)}`);
  for (const [k, v] of Object.entries(req.resource))
    reached.add(`resource.${k}=${String(v)}`);
}

const verdict = (req: PolicyRequest): string => {
  const d = decide(req);
  return d.allow ? "allow" : d.code;
};

// ------------------------------------------------------------ sender.route

// The office: an owner "o" and a member "m"; agents by manager (the member,
// another member, the owner, none) at every stop, each in a room the member
// reaches or not.
type Agent = { userId: string | null; access: AgentAccess };
const AGENTS = new Map<string, Agent & { reached: boolean }>();
for (const manager of ["m", "x", "o", null])
  for (const access of AGENT_ACCESS_STOPS)
    for (const reached of [true, false])
      AGENTS.set(`a-${String(manager)}-${access}-${reached}`, {
        userId: manager,
        access,
        reached,
      });

const routeDeps = {
  agent: (id: string) => {
    const a = AGENTS.get(id);
    return a ? { userId: a.userId, access: a.access } : null;
  },
  isOfficeOwner: (userId: string) => userId === "o",
  memberReachesAgentRoom: (_userId: string, agentId: string) =>
    AGENTS.get(agentId)?.reached ?? false,
};
const discordRoutes = createDiscordRoutes(
  routeDeps as unknown as DiscordRoutesDeps,
);
const whatsappRoutes = createWhatsAppRoutes(
  routeDeps as unknown as WhatsAppRoutesDeps,
);
const telegramRoutes = createTelegramRoutes(
  routeDeps as unknown as TelegramRoutesDeps,
);
const AGENT_IDS: unknown[] = [...AGENTS.keys(), "a-missing"];

describe("sender.route: the Cedar rules", () => {
  // MUTANT: in the rules, drop the exists, own-or-owner, Chat or room
  // condition; in the loader, read the owner answer as the member's, or
  // ask the room of an owner; in the map, reorder the kinds or put the new
  // one before Chat (each dies on the list).
  test("the three platforms answer as the frozen agentProblem on every member, agent and stop, but the member's own agent outside its rooms", () => {
    const wrong: string[] = [];
    const reached = new Set<string>();
    const kinds = new Set<string>();
    for (const [platform, routes] of [
      ["discord", discordRoutes],
      ["whatsapp", whatsappRoutes],
      ["telegram", telegramRoutes],
    ] as const)
      for (const member of ["o", "m"])
        for (const agentId of [
          ...AGENT_IDS,
          ...(platform === "discord" ? [5, undefined] : []),
        ]) {
          const frozen = frozenAgentProblem(member, agentId, routeDeps);
          const a =
            typeof agentId === "string" ? AGENTS.get(agentId) : undefined;
          // The switch: the member's own agent in a room it does not reach.
          const want =
            frozen === null &&
            member !== "o" &&
            a !== undefined &&
            a.userId === member &&
            !a.reached
              ? "agent_out_of_rooms"
              : frozen;
          const { value: live, requests } = seen("sender.route", () =>
            routes.agentProblem(member, agentId as string),
          );
          for (const r of requests) reach(r, reached);
          kinds.add(String(live));
          if (requests.length !== 1)
            wrong.push(
              `${platform} ${member} ${String(agentId)}: ${requests.length} decisions`,
            );
          if (live !== want)
            wrong.push(
              `${platform} ${member} ${String(agentId)}: want ${String(want)}, live ${JSON.stringify(live)}`,
            );
        }
    expect([...kinds].sort()).toEqual(
      [
        "agent_chat_only",
        "agent_gone",
        "agent_not_yours",
        "agent_out_of_rooms",
        "null",
      ].sort(),
    );
    expect([...reached].sort()).toEqual(
      [
        "principal.isOfficeOwner=false",
        "principal.isOfficeOwner=true",
        ...["exists", "own", "chatOnly", "roomAccess"].flatMap((k) => [
          `resource.${k}=false`,
          `resource.${k}=true`,
        ]),
      ].sort(),
    );
    expect(wrong).toEqual([]);
    expect(takePolicyEvents()).toEqual([]);
  });

  // An owner's own agent needs no room answer, and an agent that is not the
  // member's is not fed even with one (the loader reads the room only for a
  // member's own agent, so the office never sends these cells). A missing
  // agent feeds no route, also for an office owner (the loader reads no
  // owner answer for a missing agent). MUTANT: drop the own-or-owner
  // condition, the owner's exemption from the room condition, or the exists
  // condition (each dies here).
  test("the cells the loader does not read: the owner term and the own term decide them", () => {
    const route = (
      isOfficeOwner: boolean,
      own: boolean,
      roomAccess: boolean,
      exists = true,
    ): Req<"sender.route"> => ({
      action: "sender.route",
      principal: { isOfficeOwner },
      resource: { exists, own, chatOnly: false, roomAccess },
      context: {},
    });
    expect([
      verdict(route(false, false, true)),
      verdict(route(true, true, false)),
      verdict(route(true, false, false)),
      verdict(route(false, true, true)),
      verdict(route(true, false, false, false)),
    ]).toEqual(["forbidden", "allow", "allow", "allow", "forbidden"]);
    takePolicyEvents();
  });
});

// ------------------------------------------------------------ sender.author

describe("sender.author: the Cedar rules", () => {
  // MUTANT: pass a bot or a webhook without includeBots, or refuse a person
  // (each dies on the list).
  test("answers as the frozen take on every author and route", () => {
    const wrong: string[] = [];
    const reached = new Set<string>();
    for (const bot of [false, true])
      for (const webhook of [false, true])
        for (const includeBots of [undefined, false, true]) {
          const frozen = frozenAuthorKept({ bot }, webhook, includeBots);
          const { value: live, requests } = seen("sender.author", () =>
            authorAllowed(bot || webhook, includeBots === true),
          );
          for (const r of requests) reach(r, reached);
          if (live !== frozen)
            wrong.push(
              `bot ${bot} webhook ${webhook} includeBots ${String(includeBots)}: frozen ${frozen}, live ${live}`,
            );
        }
    expect([...reached].sort()).toEqual([
      "resource.automated=false",
      "resource.automated=true",
      "resource.includeBots=false",
      "resource.includeBots=true",
    ]);
    expect(wrong).toEqual([]);
  });
});

// ------------------------------------------------------------ target.reach and target.job

const reachReq = (
  over: Partial<Req<"target.reach">["resource"]> = {},
  principal: Partial<Req<"target.reach">["principal"]> = {},
): Req<"target.reach"> => ({
  action: "target.reach",
  principal: { known: true, callerLimited: false, ...principal },
  resource: {
    use: "dispatch",
    validId: true,
    placed: true,
    roomAccess: true,
    fits: true,
    callerRoomAccess: false,
    ...over,
  },
  context: {},
});
const jobReq = (
  over: Partial<Req<"target.job">["resource"]> = {},
  principal: Partial<Req<"target.job">["principal"]> = {},
): Req<"target.job"> => ({
  action: "target.job",
  principal: { known: true, isOfficeOwner: false, ...principal },
  resource: { jobExists: true, ownsJob: true, ...over },
  context: {},
});

describe("target.*: the cells the loader does not read", () => {
  // The loader reads no fit without the room answer, the caller only on a
  // write after the owner passes, the caller's room only for a room-limited
  // caller, and no job owner for an unknown owner or an office owner. The
  // permit decides those cells: called directly. MUTANT: drop the room
  // condition, the caller condition, the known condition of target.job, or
  // the owner arm (each dies here; the office grid stays green).
  test("target.reach and target.job decide each cell the loader skips", () => {
    const rows: [string, PolicyRequest, string][] = [
      [
        "a fit with no room answer",
        reachReq({ roomAccess: false }),
        "forbidden",
      ],
      ["the enabling cell: room and fit", reachReq(), "allow"],
      [
        "a write by a room-limited caller outside the room",
        reachReq({ use: "write" }, { callerLimited: true }),
        "forbidden",
      ],
      [
        "a write by a room-limited caller in the room",
        reachReq(
          { use: "write", callerRoomAccess: true },
          { callerLimited: true },
        ),
        "allow",
      ],
      [
        "a write by a caller with no limit and a room answer",
        reachReq({ use: "write", callerRoomAccess: true }),
        "allow",
      ],
      [
        "a write by a caller with no limit",
        reachReq({ use: "write" }),
        "allow",
      ],
      ["a removed member's own job", jobReq({}, { known: false }), "forbidden"],
      [
        "an office owner's own job",
        jobReq({}, { isOfficeOwner: true }),
        "allow",
      ],
      [
        "an office owner, another's job",
        jobReq({ ownsJob: false }, { isOfficeOwner: true }),
        "allow",
      ],
      ["a member, another's job", jobReq({ ownsJob: false }), "forbidden"],
      ["a member's own job", jobReq(), "allow"],
      [
        "a missing job",
        jobReq({ jobExists: false, ownsJob: false }, { isOfficeOwner: true }),
        "forbidden",
      ],
    ];
    expect(rows.map(([name, req]) => `${name}: ${verdict(req)}`)).toEqual(
      rows.map(([name, , want]) => `${name}: ${want}`),
    );
    takePolicyEvents();
  });
});

// ------------------------------------------------------------ facts-invalid

describe("sender.* and target.*: the facts no route, owner or job has", () => {
  const route = (
    over: Partial<Req<"sender.route">["resource"]> = {},
  ): Req<"sender.route"> => ({
    action: "sender.route",
    principal: { isOfficeOwner: false },
    resource: {
      exists: false,
      own: false,
      chatOnly: false,
      roomAccess: false,
      ...over,
    },
    context: {},
  });
  type Row = [string, () => PolicyRequest, (r: PolicyRequest) => void];
  const R = (r: PolicyRequest) => r.resource as Record<string, unknown>;
  const P = (r: PolicyRequest) => r.principal as Record<string, unknown>;
  // Each row spoils one condition only: the request before it is valid.
  const ROWS: Row[] = [
    [
      "a missing agent that is the member's own",
      () => route(),
      (r) => (R(r).own = true),
    ],
    ["a missing agent at Chat", () => route(), (r) => (R(r).chatOnly = true)],
    [
      "a missing agent in a room the member reaches",
      () => route(),
      (r) => (R(r).roomAccess = true),
    ],
    ["a use that does not exist", () => reachReq(), (r) => (R(r).use = "read")],
    [
      "a room answer for an agent in no live room",
      () => reachReq({ roomAccess: false, fits: false }),
      (r) => {
        R(r).placed = false;
        R(r).roomAccess = true;
      },
    ],
    [
      "a room answer for an owner with no record",
      () => reachReq({ roomAccess: false, fits: false }, { known: false }),
      (r) => (R(r).roomAccess = true),
    ],
    [
      "a fit for an agent in no live room",
      () => reachReq({ placed: false, roomAccess: false, fits: false }),
      (r) => (R(r).fits = true),
    ],
    [
      "a fit for an owner with no record",
      () => reachReq({ roomAccess: false, fits: false }, { known: false }),
      (r) => (R(r).fits = true),
    ],
    [
      "an unsafe id that names a live agent",
      () => reachReq({ validId: true, roomAccess: false, fits: false }),
      (r) => (R(r).validId = false),
    ],
    [
      "a caller on a dispatch",
      () => reachReq(),
      (r) => (P(r).callerLimited = true),
    ],
    [
      "a caller's room on a dispatch",
      () => reachReq(),
      (r) => (R(r).callerRoomAccess = true),
    ],
    [
      "an office owner with no record",
      () => jobReq({ ownsJob: false }, { known: false }),
      (r) => (P(r).isOfficeOwner = true),
    ],
    [
      "a job its owner made that does not exist",
      () => jobReq({ jobExists: false, ownsJob: false }),
      (r) => (R(r).ownsJob = true),
    ],
  ];
  // MUTANT: drop one condition of sender-facts-invalid, target-facts-invalid
  // or job-facts-invalid (dies on its row).
  test.each(ROWS)(
    "%s: a deny with policy_facts_invalid, recorded as its own kind",
    (_name, make, spoil) => {
      const req = make();
      const before = decide(req);
      expect(before.allow || before.code !== POLICY_FACTS_INVALID).toBe(true);
      takePolicyEvents();
      const spoiled = structuredClone(req);
      spoil(spoiled);
      const d = decide(spoiled);
      expect([d.allow, d.allow ? null : d.code]).toEqual([
        false,
        POLICY_FACTS_INVALID,
      ]);
      expect(takePolicyEvents().map((e) => [String(e.kind), e.action])).toEqual(
        [["facts-invalid", req.action]],
      );
    },
  );
});

// ------------------------------------------------------------ the proofs

describe("sender.* and target.*: the proofs", () => {
  test("every action has a property that must hold, and its file exists", () => {
    const missing: string[] = [];
    for (const action of [
      "sender.route",
      "sender.author",
      "target.reach",
      "target.job",
    ] as const) {
      const checks = PROPERTY_CHECKS.filter(
        (c) => c.action === action && c.expect === "holds",
      );
      if (checks.length === 0) missing.push(`${action}: no property`);
      for (const c of checks)
        if (!existsSync(join(import.meta.dir, "properties", c.property)))
          missing.push(`${action}: ${c.property} missing`);
    }
    expect(missing).toEqual([]);
  });
});

// ------------------------------------------------------------ failures

describe("sender.* and target.*: a failure of the policy core", () => {
  const owner = { id: "u-owner", role: "owner" } as UserRecord;
  const reachDeps: TargetReachDeps = {
    userById: (id) => (id === owner.id ? owner : null),
    agentRoomId: () => "room-1",
    inAccessibleRooms: (_user, roomId) => roomId === "room-1",
    guardDeps: () =>
      ({ agentFitTarget: () => null }) as unknown as ReturnType<
        TargetReachDeps["guardDeps"]
      >,
  };
  const jobs = {
    userById: reachDeps.userById,
    listCronjobs: () => [{ id: "job-1", userId: owner.id }],
  };
  const own = "a-m-standard-true";
  // Cells each rule passes today, and one it refuses; with a failure each
  // is the failure (never an allow, never a dead kind or a cause).
  const answers = (): unknown[] => [
    discordRoutes.agentProblem("m", own),
    whatsappRoutes.agentProblem("m", own),
    whatsappRoutes.agentProblem("m", "a-missing"),
    authorAllowed(false, false),
    ownerReachesAgent(owner.id, "agent-1", reachDeps),
    ownerReachesAgent(owner.id, "../x", reachDeps),
    ownerMayRunCronjob(owner.id, "job-1", jobs),
    ownerMayRunCronjob(owner.id, "job-none", jobs),
  ];
  const before: unknown[] = [
    null,
    null,
    "agent_gone",
    true,
    "ok",
    "invalid_id",
    "ok",
    "missing",
  ];

  // MUTANT: a module that reads a failure as an allow or as its deny kind
  // (dies on the list).
  test("no rules loaded: every answer is a failure, and a dropped author", () => {
    expect(answers()).toEqual(before);
    unloadCedarPoliciesForTest();
    planted = true;
    const failure = { failure: POLICY_ENGINE_ERROR };
    expect(answers()).toEqual([
      failure,
      failure,
      failure,
      false,
      failure,
      failure,
      failure,
      failure,
    ]);
    takePolicyEvents();
  });

  test("facts-invalid: every answer is a failure with its code, recorded as facts-invalid", () => {
    let text = shippedPolicyText();
    for (const id of [
      "sender-facts-invalid",
      "target-facts-invalid",
      "job-facts-invalid",
    ]) {
      const at = text.indexOf(`@id("${id}")`);
      const unless = text.indexOf("unless {", at);
      const end = text.indexOf("};", unless);
      expect([id, at > 0, unless > at, end > unless]).toEqual([
        id,
        true,
        true,
        true,
      ]);
      text = `${text.slice(0, unless)}unless { false && (${text.slice(unless + "unless {".length, end)}) ${text.slice(end)}`;
    }
    planted = true;
    setCedarPoliciesForTest(text);
    // sender.author has no facts-invalid rule: its answer stands.
    const failure = { failure: POLICY_FACTS_INVALID };
    expect(answers()).toEqual([
      failure,
      failure,
      failure,
      true,
      failure,
      failure,
      failure,
      failure,
    ]);
    const events = takePolicyEvents().map(
      (e) => `${String(e.kind)} ${e.action}`,
    );
    expect(events.length).toBeGreaterThan(0);
    expect(
      events.filter(
        (e) =>
          !/^facts-invalid (sender\.route|target\.reach|target\.job)$/.test(e),
      ),
    ).toEqual([]);
  });
});
