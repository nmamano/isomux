// Route rules: a chat is one row, an agent must be the member's, and a route
// is never created from a string that is not a chat id.

import { afterEach, describe, expect, it, test } from "bun:test";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { createTelegramRoutes, type TelegramRoutesDeps } from "./routes.ts";
import { takePolicyEvents } from "../policy/policy-events.ts";
import {
  plantFactsInvalid,
  restorePlantedPolicies,
} from "../test-support/policy-plant.ts";
import { readRoutes } from "./store.ts";

const roots: string[] = [];
function root(): string {
  const dir = mkdtempSync(join(tmpdir(), "isomux-telegram-routes-"));
  roots.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of roots.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

const AGENTS: Record<
  string,
  { userId: string; access: "office" | "chat"; name: string }
> = {
  "agent-1": { userId: "u1", access: "office", name: "Rowan" },
  "agent-2": { userId: "u2", access: "office", name: "Other" },
  "agent-3": { userId: "u1", access: "chat", name: "Chat only" },
  "agent-4": { userId: "u2", access: "office", name: "Far" },
};

function harness() {
  const stateRoot = root();
  let seq = 0;
  const changes: string[] = [];
  // The agents in a room their member cannot access.
  const outOfRooms = new Set<string>();
  // False: the boot has not restored the agents yet, so none is there.
  const boot = { restored: true };
  const deps: TelegramRoutesDeps = {
    stateRoot,
    now: () => 1_000,
    newId: () => `r${++seq}`,
    agent: (id) => (boot.restored ? (AGENTS[id] ?? null) : null),
    agentsRestored: () => boot.restored,
    isOfficeOwner: (id) => id === "u1",
    memberReachesAgentRoom: (_userId, agentId) => !outOfRooms.has(agentId),
    membersWithBots: () => ["u1", "u2"],
    onChange: (id) => changes.push(id),
  };
  return {
    routes: createTelegramRoutes(deps),
    stateRoot,
    changes,
    outOfRooms,
    boot,
  };
}

describe("createTelegramRoutes", () => {
  test("adds a chat, and refuses the same chat twice", () => {
    const { routes, stateRoot } = harness();
    const first = routes.create("u1", {
      chat: "783915467",
      name: "Dmitri",
      agentId: "agent-1",
    });
    expect(first.ok).toBe(true);
    const again = routes.create("u1", {
      chat: "783915467",
      name: "Dmitri again",
      agentId: "agent-1",
    });
    expect(again).toEqual({
      ok: false,
      status: 409,
      error: "that chat already has a route",
    });
    expect(readRoutes(stateRoot, "u1")).toHaveLength(1);
  });

  test("refuses a chat id that is not one", () => {
    const { routes } = harness();
    const bad = routes.create("u1", {
      chat: "https://t.me/x",
      name: "x",
      agentId: "agent-1",
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.status).toBe(400);
  });

  test("another member's agent is refused, and an office owner may reach it", () => {
    const { routes } = harness();
    const strangers = routes.create("u2", {
      chat: "1",
      name: "theirs",
      agentId: "agent-1",
    });
    expect(strangers.ok).toBe(false); // agent-1 belongs to u1, u2 is no owner
    const owners = routes.create("u1", {
      chat: "2",
      name: "mine",
      agentId: "agent-1",
    });
    expect(owners.ok).toBe(true);
  });

  test("a stopped agent cannot be a route", () => {
    const { routes } = harness();
    const result = routes.create("u1", {
      chat: "3",
      name: "stopped",
      agentId: "agent-3",
    });
    expect(result.ok).toBe(false);
  });

  test("update moves the agent, remove takes the row away", () => {
    const { routes } = harness();
    const created = routes.create("u1", {
      chat: "4",
      name: "four",
      agentId: "agent-1",
    });
    if (!created.ok) throw new Error("create failed");
    const updated = routes.update("u1", created.route.id, { name: "four!" });
    expect(updated.ok).toBe(true);
    expect(routes.list("u1").find((r) => r.chat === "4")?.name).toBe("four!");
    expect(routes.remove("u1", created.route.id)).toBe(true);
    expect(routes.list("u1").some((r) => r.chat === "4")).toBe(false);
  });

  test("a reply finds its member by route id", () => {
    const { routes } = harness();
    const created = routes.create("u1", {
      chat: "5",
      name: "five",
      agentId: "agent-1",
    });
    if (!created.ok) throw new Error("create failed");
    expect(routes.rowMember("agent-1", created.route.id)).toBe("u1");
    expect(routes.rowMember("agent-2", created.route.id)).toBeNull();
  });

  // Telegram gives a group a new chat id when it becomes a supergroup
  // (task efd4f9dd): the route follows it, or it goes silent for good.
  test("a group's new chat id takes its route, whole; a move onto a routed chat, from an unrouted one or to a bad id changes nothing", () => {
    const { routes, changes } = harness();
    const OLD = "-4567";
    const NEW = "-1009876543210";
    const created = routes.create("u1", {
      chat: OLD,
      name: "Family",
      agentId: "agent-1",
      replyMode: "bot",
      prefix: "[bot]",
    });
    if (!created.ok) throw new Error("create failed");
    const other = routes.create("u1", {
      chat: "-1001111",
      name: "Other",
      agentId: "agent-1",
    });
    if (!other.ok) throw new Error("create failed");
    const before = changes.length;

    expect(routes.moveChat("u1", OLD, NEW)).toBe(true);
    expect(changes.length).toBe(before + 1);
    expect(routes.list("u1").find((r) => r.id === created.route.id)).toEqual({
      ...created.route,
      chat: NEW,
    });

    const snapshot = JSON.stringify(routes.list("u1"));
    for (const [from, to] of [
      [NEW, "-1001111"],
      ["-999", "-1002222"],
      [NEW, "not-a-chat"],
    ])
      expect({ from, to, moved: routes.moveChat("u1", from, to) }).toEqual({
        from,
        to,
        moved: false,
      });
    expect(JSON.stringify(routes.list("u1"))).toBe(snapshot);
    expect(changes.length).toBe(before + 1);
  });
});

// The audit fix (task efd4f9dd): a route's agent is decided by sender.route
// as on WhatsApp and Discord, and a route that stops fitting is marked dead
// with its kind. The mark stays until an update passes the check, and a
// failure of the policy core marks nothing (WhatsApp's routes.ts check).
describe("createTelegramRoutes: the reply mode", () => {
  it("a new route that names none is Read only; the agent's own list has it only when it is asked for", () => {
    const h = harness();
    const add = (chat: string, over: object) => {
      const made = h.routes.create("u1", {
        chat,
        name: `chat ${chat}`,
        agentId: "agent-1",
        ...over,
      });
      if (!made.ok) throw new Error(made.error);
      return made.route;
    };
    expect(add("1", {}).replyMode).toBe("read");
    for (const [chat, replyMode] of [
      ["2", "ask"],
      ["3", "bot"],
      ["4", "read"],
    ] as const)
      expect(add(chat, { replyMode }).replyMode).toBe(replyMode);
    expect(h.routes.routesOf("agent-1").map((r) => r.name)).toEqual([
      "chat 2",
      "chat 3",
    ]);
    expect(
      h.routes.routesOf("agent-1", { readOnly: true }).map((r) => r.name),
    ).toEqual(["chat 1", "chat 2", "chat 3", "chat 4"]);
  });
});

describe("createTelegramRoutes: the dead mark", () => {
  afterEach(() => {
    restorePlantedPolicies();
    takePolicyEvents();
  });

  const deadOf = (stateRoot: string, userId: string) =>
    readRoutes(stateRoot, userId).map((r) => [r.id, r.dead ?? null]);

  // A member (u2, not an office owner) and their own agent.
  function member() {
    const h = harness();
    const made = h.routes.create("u2", {
      chat: "-100200",
      name: "Team",
      agentId: "agent-2",
      replyMode: "ask",
    });
    if (!made.ok) throw new Error(`create failed: ${made.error}`);
    return { ...h, id: made.route.id };
  }

  // MUTANT: check() without the save (dies on the first deadOf); check()
  // that clears the mark when the agent fits again (dies on the second);
  // update() without `delete next.dead` (dies on the third); update() that
  // re-checks only a new agent (the rename passes and writes: dies on the
  // refusal's status).
  it("marks the route with its kind, keeps the mark when the agent fits again, and clears it only at an update that passes", () => {
    const h = member();
    expect(h.routes.check("u2", h.routes.get("u2", h.id)!)).toBeNull();
    expect(deadOf(h.stateRoot, "u2")).toEqual([[h.id, null]]);

    h.outOfRooms.add("agent-2");
    const changes = h.changes.length;
    expect(h.routes.check("u2", h.routes.get("u2", h.id)!)).toBe(
      "agent_out_of_rooms",
    );
    expect(deadOf(h.stateRoot, "u2")).toEqual([[h.id, "agent_out_of_rooms"]]);
    expect(h.changes.length).toBe(changes + 1);
    // An update while the agent still does not fit: refused, no write.
    const refused = h.routes.update("u2", h.id, { name: "Renamed" });
    expect(refused.ok === false && refused.status).toBe(400);
    expect(readRoutes(h.stateRoot, "u2").map((r) => r.name)).toEqual(["Team"]);

    h.outOfRooms.delete("agent-2");
    expect(h.routes.check("u2", h.routes.get("u2", h.id)!)).toBeNull();
    expect(h.routes.list("u2").map((r) => r.dead ?? null)).toEqual([
      "agent_out_of_rooms",
    ]);
    expect(h.routes.routesOf("agent-2")).toEqual([]);

    expect(h.routes.update("u2", h.id, { name: "Renamed" }).ok).toBe(true);
    expect(deadOf(h.stateRoot, "u2")).toEqual([[h.id, null]]);
    expect(h.routes.routesOf("agent-2")).toEqual([
      { id: h.id, name: "Renamed" },
    ]);
  });

  // The kinds in the order sender.route answers them; an office owner (u1)
  // routes another member's agent, but never one at Chat.
  it("create answers each kind as a 400 and writes nothing", () => {
    const h = harness();
    h.outOfRooms.add("agent-2");
    const cases: [string, string, string][] = [
      ["u2", "agent-gone", "agent_gone"],
      ["u2", "agent-1", "agent_not_yours"],
      ["u1", "agent-3", "agent_chat_only"],
      ["u2", "agent-2", "agent_out_of_rooms"],
    ];
    expect(
      cases.map(([userId, agentId]) => {
        const res = h.routes.create(userId, {
          chat: "-100300",
          name: "x",
          agentId,
        });
        return [
          userId,
          agentId,
          res.ok ? "ok" : res.status,
          h.routes.agentProblem(userId, agentId),
        ];
      }),
    ).toEqual(
      cases.map(([userId, agentId, kind]) => [userId, agentId, 400, kind]),
    );
    expect([
      readRoutes(h.stateRoot, "u1"),
      readRoutes(h.stateRoot, "u2"),
    ]).toEqual([[], []]);
    // The enabling cell: an office owner outside the room term.
    expect(
      h.routes.create("u1", { chat: "-100300", name: "x", agentId: "agent-2" })
        .ok,
    ).toBe(true);
  });

  // MUTANT: check() that marks a failure as a kind (dies on deadOf);
  // create or update that reads the failure as a pass or as the 400 (dies
  // on the statuses).
  it("a failure of the policy core: create and update answer 500 with the code and write nothing; check, list and the sweeps mark nothing", () => {
    const h = member();
    h.outOfRooms.add("agent-2");
    plantFactsInvalid("sender-facts-invalid");
    const created = h.routes.create("u2", {
      chat: "-100400",
      name: "New",
      agentId: "agent-2",
    });
    const updated = h.routes.update("u2", h.id, { name: "Renamed" });
    expect([created, updated]).toEqual([
      { ok: false, status: 500, error: "policy_facts_invalid" },
      { ok: false, status: 500, error: "policy_facts_invalid" },
    ]);
    const check = h.routes.check("u2", h.routes.get("u2", h.id)!);
    expect(check !== null && typeof check === "object").toBe(true);
    h.routes.list("u2");
    h.routes.checkAgent("agent-2");
    h.routes.checkAll();
    expect(
      readRoutes(h.stateRoot, "u2").map((r) => [r.name, r.dead ?? null]),
    ).toEqual([["Team", null]]);
    expect(takePolicyEvents().length).toBeGreaterThan(0);
    // The enabling condition: with the rules back, the same check marks it.
    restorePlantedPolicies();
    h.routes.checkAll();
    expect(deadOf(h.stateRoot, "u2")).toEqual([[h.id, "agent_out_of_rooms"]]);
  });

  // Task 7c111bba. MUTANT: check() that marks while the agents are not back
  // (dies on the first marks()); check() that answers null then (dies on the
  // two answers: the route would deliver to an agent that is not checked).
  it("before the boot restored the agents, a route still delivers nothing but no check marks it; the sweep after the restore marks only the route that lost its agent", () => {
    const h = harness();
    const made = ["agent-2", "agent-4"].map((agentId, i) => {
      const res = h.routes.create("u2", {
        chat: `-10060${i}`,
        name: "x",
        agentId,
      });
      if (!res.ok) throw new Error(`create failed: ${res.error}`);
      return res.route;
    });
    const marks = () => deadOf(h.stateRoot, "u2").map(([, dead]) => dead);
    const changes = h.changes.length;
    h.boot.restored = false;
    expect(made.map((r) => h.routes.check("u2", r))).toEqual([
      "agent_gone",
      "agent_gone",
    ]);
    h.routes.list("u2");
    h.routes.checkAgent("agent-2");
    h.routes.checkAll();
    expect(marks()).toEqual([null, null]);
    expect(h.changes.length).toBe(changes);

    // Access that was lost before the restore.
    h.outOfRooms.add("agent-4");
    h.boot.restored = true;
    h.routes.checkAll();
    expect(marks()).toEqual([null, "agent_out_of_rooms"]);
  });

  // MUTANT: checkAgent over one member only, or checkMember over every
  // member (each dies on the list).
  it("checkAgent marks every member's route to the agent; checkMember only the member's own", () => {
    const h = harness();
    for (const userId of ["u1", "u2"])
      expect(
        h.routes.create(userId, {
          chat: "-100500",
          name: "x",
          agentId: "agent-2",
        }).ok,
      ).toBe(true);
    AGENTS["agent-2"].access = "chat";
    try {
      h.routes.checkMember("u1");
      expect([
        deadOf(h.stateRoot, "u1")[0][1],
        deadOf(h.stateRoot, "u2")[0][1],
      ]).toEqual(["agent_chat_only", null]);
      h.routes.checkAgent("agent-2");
      expect([
        deadOf(h.stateRoot, "u1")[0][1],
        deadOf(h.stateRoot, "u2")[0][1],
      ]).toEqual(["agent_chat_only", "agent_chat_only"]);
    } finally {
      AGENTS["agent-2"].access = "office";
    }
  });
});
