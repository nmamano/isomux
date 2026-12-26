// A manager change between hosts moves the agent (server/agent-host-move.ts,
// internal-docs/member-os-user-design.md 2.4, task abdb452b). The
// orchestration, with every host and file step a recording stand-in. The
// properties:
//   - a refusal (a runner not connected or gone, a member busy, the ceiling, an
//     unknown agent, a second move of the agent) changes nothing and holds
//     nothing;
//   - the move claims exactly the members that have an OS user, and gives
//     them back on every outcome;
//   - each direction runs its own steps in order: the hold before the
//     apps leave, the apps before the files, the clamp after the files,
//     the pins before the fields to the office and after them to a member;
//   - member->member plans its second stage from what the first placed,
//     never from a new search;
//   - a failure before the fields undoes the files, puts the apps back on
//     the old host, releases the agent and writes one chat line;
//   - the folder and each moved app's folder follow the new host's rule;
//   - each schedule goes on with its folder judged by that rule, and with
//     the folder the agent has under the new manager.
// Copy is never matched: the reason of a failure is checked to carry the
// stand-in's own error text.
import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  agentHostMoving,
  moveAgentHost,
  setAgentHostMoveDeps,
  setAgentHostMoveWiring,
  type AgentHostChange,
  type AgentHostMoveDeps,
  type AgentHostMoveResult,
  type JudgedSchedules,
} from "./agent-host-move.ts";
import { agentMovePhase, setAgentMovePhase } from "./agent-host-work.ts";
import type { AgentHost } from "./agent-host.ts";
import type { CeilingClamp } from "./member-ceiling.ts";
import type { CwdProblem } from "./cwd-utils.ts";
import type { MemberMovePlan, PinChange, StagedMove } from "./member-move.ts";
import type { MoveOutResult } from "./member-move-out.ts";
import type { MoveLeft } from "./member-move-left.ts";
import type { JudgedApp } from "./app-owner-move.ts";
import { STATE_ROOT } from "./config.ts";
import {
  forgetMemberOsUser,
  MEMBER_OS_UID_TIES_FILE,
  memberOsUsersPath,
  recordMemberOsUser,
  reloadMemberOsUsers,
} from "./member-os-users.ts";
import { setFolderOwnersForTest } from "./office-folder-rule.ts";
import { createMember, deleteUserById, getUserById } from "./users.ts";
import {
  agentAccessOf,
  grantAt,
  stopIncludes,
  type AgentAccess,
} from "../shared/agent-access.ts";
import type { AgentInfo, AppRecord, Cronjob } from "../shared/types.ts";

const OFFICE_UID = 1000;
const ALICE_UID = 2001;
const BOB_UID = 2002;
const AGENT = "agent-host-move-1";
const CWD = "/srv/work/repo";

// The members this file made, deleted after each test: a member left in
// the users store breaks later files in the same bun process.
const created: string[] = [];
function member(name: string): string {
  const made = createMember(name, { role: "member" });
  if (!made.ok) throw new Error(made.error);
  created.push(made.user.id);
  return made.user.id;
}

let zoe = ""; // no OS user: the office's host
let alice = ""; // own OS user
let bob = ""; // own OS user

beforeEach(() => {
  const n = created.length;
  zoe = member(`HostMoveZoe${n}`);
  alice = member(`HostMoveAlice${n}`);
  bob = member(`HostMoveBob${n}`);
});

afterEach(() => {
  setAgentHostMoveDeps(null);
  setAgentHostMoveWiring(null);
  setAgentMovePhase(AGENT, null);
  setFolderOwnersForTest(null);
  fs.rmSync(memberOsUsersPath(), { force: true });
  fs.rmSync(join(STATE_ROOT, MEMBER_OS_UID_TIES_FILE), { force: true });
  reloadMemberOsUsers();
  for (const id of created.splice(0)) deleteUserById(id);
});

interface Options {
  from: () => string;
  to: () => string;
  // The members whose runner is connected (default: every isolated one).
  connected?: () => string[];
  // The call that asks whether a member's runner answers (default: it does).
  ask?: (userId: string) => Promise<boolean>;
  // Members already claimed by a go-on, a disable or another move.
  busy?: () => string[];
  // What the new manager's ceiling does to the agent. A "move" holds until
  // the agent is at or below its grant.
  clamp?: CeilingClamp | ((agent: AgentInfo) => CeilingClamp);
  // Runs inside a move down, before its turn (`landed`: after it), with the
  // count of the moves down so far.
  moving?: (agent: AgentInfo, count: number) => void;
  landed?: (agent: AgentInfo, count: number) => void;
  cwd?: string;
  // The owners of a path and its ancestors (default: root and the office).
  owners?: (path: string) => number[];
  // A part of each path cannot be read.
  stops?: boolean;
  // Changes the records of the OS users before the move.
  records?: () => void;
  // A folder that a member's host cannot enter: `${userId}:${path}`.
  problems?: () => string[];
  apps?: () => AppRecord[];
  schedules?: () => Cronjob[];
  // The owners of a folder are read from the disk.
  realOwners?: boolean;
  // The apps of those that were public when they left.
  public?: string[];
  fail?: Partial<
    Record<
      "stageIn" | "transferOut" | "moveDown" | "pins" | "vanish" | "cleanUp",
      boolean
    >
  >;
  // What stageIn and transferOut leave behind (task 0410d3d9).
  leftIn?: MoveLeft[];
  leftOut?: MoveLeft[];
  // Runs inside stageIn or transferOut, before it answers.
  during?: () => Promise<void>;
}

function world(o: Options) {
  recordMemberOsUser(alice, { name: "os-alice", uid: ALICE_UID });
  recordMemberOsUser(bob, { name: "os-bob", uid: BOB_UID });
  o.records?.();
  setFolderOwnersForTest(
    o.realOwners
      ? null
      : (path) => ({
          uids: o.owners ? o.owners(path) : [0, OFFICE_UID],
          complete: !o.stops,
        }),
  );
  const connected = new Set(o.connected ? o.connected() : [alice, bob]);
  const busy = new Set(o.busy ? o.busy() : []);
  const problems = new Set(o.problems ? o.problems() : []);
  const apps = o.apps ? o.apps() : [];
  const events: string[] = [];
  const lines: string[] = [];
  const leftLines: MoveLeft[][] = [];
  const changes: AgentHostChange[] = [];
  const claims: string[][] = [];
  const planInTrees: string[][] = [];
  const planOutNames: string[][] = [];
  const made: JudgedApp[][] = [];
  const madeSchedules: JudgedSchedules[] = [];
  // Whether the move still marked the agent, at each folder check and at
  // each release.
  const marked: { at: "folder" | "release"; moving: boolean }[] = [];
  // The stops of every move down and access change, in order.
  const grants: string[] = [];
  let outGiven: MoveOutResult | null = null;
  let outSeen: MoveOutResult | null = null;
  let gone = false;
  const agent = {
    id: AGENT,
    name: "Mover",
    userId: o.from(),
    manager: "old",
    cwd: o.cwd ?? CWD,
    agentType: "claude",
    access: "standard",
  } as unknown as AgentInfo;
  const host = (userId: string) =>
    ({
      kind: "runner",
      member: userId,
      home: () => `/home/os-${userId}`,
      agentRoot: () => `/home/os-${userId}/.isomux-agent`,
      fs: { exists: () => o.ask?.(userId) ?? Promise.resolve(true) },
    }) as unknown as AgentHost;
  const pin = (root: string): PinChange[] => [
    { agentId: AGENT, sessionId: "s-1", root },
  ];
  const fail = o.fail ?? {};
  setAgentHostMoveWiring({
    getAgent: (id) => (id === AGENT && !gone ? agent : undefined),
    clampFor: (judged) => {
      const clamp = typeof o.clamp === "function" ? o.clamp(judged) : o.clamp;
      if (!clamp) return { kind: "keep" };
      return clamp.kind === "move" &&
        stopIncludes(clamp.grant.access, agentAccessOf(judged))
        ? { kind: "keep" }
        : clamp;
    },
    setAccess: async (_id, grant) => {
      events.push("setAccess");
      grants.push(grant.access);
      agent.access = grant.access;
      return agent;
    },
    moveAccessDown: async (_id, grant) => {
      events.push("moveDown");
      if (fail.moveDown) throw new Error("stand-in access refused");
      grants.push(grant.access);
      const count = grants.length;
      await Promise.resolve();
      o.moving?.(agent, count);
      const at = agentAccessOf(agent);
      const from = stopIncludes(grant.access, at) ? null : at;
      if (from) agent.access = grant.access;
      o.landed?.(agent, count);
      return { agent, from };
    },
    holdAgent: async () => {
      events.push("hold");
    },
    releaseAgent: () => {
      events.push("release");
      marked.push({ at: "release", moving: agentMovePhase(AGENT) !== null });
    },
    setManager: async (_id, toUserId, _manager, _by, change) => {
      events.push("setManager");
      changes.push(change);
      change.beforeFields();
      events.push("fields");
      (agent as { userId: string }).userId = toUserId;
      if (change.cwd) (agent as { cwd: string }).cwd = change.cwd.to;
      change.afterFields();
      return agent;
    },
    agentApps: (_id, fromUserId) =>
      apps.filter((app) => app.userId === fromUserId),
    agentSchedules: (_id, fromUserId) =>
      (o.schedules?.() ?? []).filter((job) => job.userId === fromUserId),
    transferMade: (_id, _from, _to, judged, schedules) => {
      events.push("transferMade");
      made.push([...judged]);
      madeSchedules.push(schedules);
    },
    systemLine: (_id, text) => {
      lines.push(text);
    },
    leftLine: (_id, left) => {
      events.push("left line");
      leftLines.push([...left]);
    },
  });
  const deps: Partial<AgentHostMoveDeps> = {
    memberHost: (userId) => (connected.has(userId) ? host(userId) : undefined),
    claimMembers: (ids) => {
      if (ids.some((id) => busy.has(id))) return false;
      for (const id of ids) busy.add(id);
      claims.push([...ids].sort());
      return true;
    },
    releaseMembers: (ids) => {
      for (const id of ids) busy.delete(id);
    },
    planIn: (_agent, _from, toUserId, appTrees) => {
      events.push("planIn");
      planInTrees.push(appTrees.map((tree) => tree.destParts.at(-1)!));
      return {
        userId: toUserId,
        trees: appTrees,
        codex: [],
        claude: [
          {
            agentId: AGENT,
            sessionId: "s-1",
            cwd: CWD,
            root: "/office/claude",
            personal: false,
          },
        ],
      } satisfies MemberMovePlan;
    },
    planInFromOut: (_agent, out, toUserId) => {
      events.push("planInFromOut");
      outSeen = out;
      return {
        userId: toUserId,
        trees: [],
        codex: [],
        claude: [
          {
            agentId: AGENT,
            sessionId: "s-1",
            cwd: CWD,
            root: "/office/claude",
            personal: false,
          },
        ],
      };
    },
    stageIn: async (_plan, to) => {
      events.push(`stageIn ${to.member}`);
      await o.during?.();
      if (fail.vanish) gone = true;
      if (fail.stageIn) throw new Error("stand-in runner refused files-in");
      return {
        pins: pin(`/home/os-${to.member}/.claude`),
        left: o.leftIn ?? [],
        undo: async () => {
          events.push("stage undo");
        },
        done: async () => {
          events.push("stage done");
        },
        deleteOfficeCopies: () => {
          events.push("office copies deleted");
          if (fail.cleanUp) throw new Error("stand-in clean-up failed");
        },
      } satisfies StagedMove;
    },
    planOut: (_agent, fromUserId, _host, appNames) => {
      events.push("planOut");
      planOutNames.push([...appNames].sort());
      return { userId: fromUserId, sources: [], personal: [] };
    },
    transferOut: async () => {
      events.push("transferOut");
      await o.during?.();
      if (fail.transferOut)
        throw new Error("stand-in runner refused files-out");
      outGiven = {
        pins: pin("/office/claude"),
        left: o.leftOut ?? [],
        undo: () => {
          events.push("out undo");
        },
        removeMemberCopy: async () => {
          events.push("member copies removed");
        },
        done: () => {
          events.push("out done");
        },
      } as unknown as MoveOutResult;
      return outGiven;
    },
    applyPins: (pins) => {
      events.push(`pins ${pins.map((p) => p.root).join(",")}`);
      if (fail.pins) throw new Error("stand-in pin write failed");
    },
    appsLeave: async (userId, names) => {
      events.push(`appsLeave ${userId} ${[...names].sort().join(",")}`);
      return names.map((name) => ({
        name,
        running: true,
        ...(o.public?.includes(name) ? { madePrivate: true as const } : {}),
      }));
    },
    appsArrive: (userId, left) => {
      events.push(
        `appsArrive ${userId} ${left
          .map((l) => l.name)
          .sort()
          .join(",")}`,
      );
    },
    cwdProblem: async (cwd, userId) => {
      marked.push({ at: "folder", moving: agentMovePhase(AGENT) !== null });
      return problems.has(`${userId}:${cwd}`)
        ? ({ kind: "inaccessible", path: cwd } satisfies CwdProblem)
        : null;
    },
    agentHome: (userId) => `/home/of-${userId}`,
    removeShareFiles: (userId) => {
      events.push(`share files removed ${userId}`);
    },
    refreshSkills: () => {
      events.push("skills");
    },
    log: () => {},
  };
  setAgentHostMoveDeps(deps);
  return {
    agent,
    events,
    lines,
    leftLines,
    changes,
    claims,
    busy,
    planInTrees,
    planOutNames,
    made,
    madeSchedules,
    marked,
    grants,
    out: () => ({ given: outGiven, seen: outSeen }),
    move: () => moveAgentHost(AGENT, o.to(), "Owner"),
  };
}

const at = (events: string[], event: string): number => {
  const i = events.indexOf(event);
  if (i < 0) throw new Error(`no "${event}" in ${JSON.stringify(events)}`);
  return i;
};

// Each pair [a, b]: a comes before b.
function inOrder(events: string[], pairs: [string, string][]): void {
  for (const [a, b] of pairs)
    expect([a, b, at(events, a) < at(events, b)]).toEqual([a, b, true]);
}

const notOk = (r: AgentHostMoveResult) =>
  r.ok ? { ok: true } : { ok: false, status: r.status, code: r.code };

// The steps that change something; a refusal runs none.
const EFFECTS = [
  "hold",
  "setAccess",
  "moveDown",
  "planIn",
  "planOut",
  "transferOut",
  "setManager",
  "fields",
];
const effects = (events: string[]) =>
  events.filter(
    (e) =>
      EFFECTS.includes(e) ||
      e.startsWith("stageIn") ||
      e.startsWith("appsLeave") ||
      e.startsWith("pins"),
  );

const app = (name: string, userId: string, cwd: string): AppRecord =>
  ({
    name,
    cwd,
    userId,
    username: "x",
    createdBy: "Mover",
    createdAt: 7,
    createdByAgentId: AGENT,
  }) as unknown as AppRecord;

const schedule = (id: string, userId: string, cwd: string): Cronjob =>
  ({
    id,
    name: id,
    cwd,
    userId,
    createdByAgentId: AGENT,
  }) as unknown as Cronjob;

describe("a refusal changes nothing and holds nothing", () => {
  // MUTANT: no connected check for the new member (dies on office->Alice:
  // stageIn runs); none for the old member (dies on Alice->office).
  it("refuses member_os_user when a runner the move needs is not connected", async () => {
    const rows: [string, () => string, () => string, () => string[]][] = [
      ["office->Alice, Alice off", () => zoe, () => alice, () => [bob]],
      ["Alice->office, Alice off", () => alice, () => zoe, () => [bob]],
      ["Alice->Bob, Bob off", () => alice, () => bob, () => [alice]],
      ["Alice->Bob, Alice off", () => alice, () => bob, () => [bob]],
    ];
    for (const [label, from, to, connected] of rows) {
      const w = world({ from, to, connected });
      const r = await w.move();
      expect([label, notOk(r)]).toEqual([
        label,
        { ok: false, status: 409, code: "member_os_user" },
      ]);
      expect([label, effects(w.events)]).toEqual([label, []]);
      expect([label, [...w.busy]]).toEqual([label, []]);
      expect([label, w.agent.userId]).toEqual([label, from()]);
      expect(agentHostMoving(AGENT)).toBe(false);
    }
  });

  // MUTANT: no claim (dies: the move runs while Alice's go-on runs); a
  // claim of the new member only (dies on Alice->Bob with Alice busy).
  it("refuses move_in_progress while either member is busy, and claims nothing", async () => {
    const rows: [string, () => string, () => string, () => string[]][] = [
      ["office->Alice, Alice busy", () => zoe, () => alice, () => [alice]],
      ["Alice->office, Alice busy", () => alice, () => zoe, () => [alice]],
      ["Alice->Bob, Alice busy", () => alice, () => bob, () => [alice]],
      ["Alice->Bob, Bob busy", () => alice, () => bob, () => [bob]],
    ];
    for (const [label, from, to, busy] of rows) {
      const w = world({ from, to, busy });
      const r = await w.move();
      expect([label, notOk(r)]).toEqual([
        label,
        { ok: false, status: 409, code: "move_in_progress" },
      ]);
      expect([label, effects(w.events)]).toEqual([label, []]);
      // Only the go-on's own claim is left.
      expect([label, [...w.busy]]).toEqual([label, busy()]);
    }
  });

  // MUTANT: the ceiling checked after the hold (dies: hold runs).
  it("refuses cannot_move_down before it holds anything", async () => {
    const w = world({
      from: () => zoe,
      to: () => alice,
      clamp: { kind: "cannot", grant: grantAt("office") },
    });
    const r = await w.move();
    expect(notOk(r)).toEqual({
      ok: false,
      status: 409,
      code: "cannot_move_down",
    });
    expect(effects(w.events)).toEqual([]);
    expect([...w.busy]).toEqual([]);
  });

  // Q3 3c (task 00d83732 slice 14): a ceiling the folder rules could not
  // judge refuses with the failure, before anything is held. MUTANT:
  // "unknown" read as "keep" (dies: the move runs).
  it("refuses with the failure when the folder rules could not judge the ceiling, before it holds anything", async () => {
    const w = world({
      from: () => zoe,
      to: () => alice,
      clamp: { kind: "unknown", failure: "policy_facts_invalid" },
    });
    const r = await w.move();
    expect(notOk(r)).toEqual({
      ok: false,
      status: 500,
      code: "policy_facts_invalid",
    });
    expect(effects(w.events)).toEqual([]);
    expect([...w.busy]).toEqual([]);
  });

  it("answers agent_not_found for an agent it does not know", async () => {
    const w = world({ from: () => zoe, to: () => alice });
    const r = await moveAgentHost("agent-not-there", alice, "Owner");
    expect(notOk(r)).toEqual({
      ok: false,
      status: 404,
      code: "agent_not_found",
    });
    expect(effects(w.events)).toEqual([]);
  });

  // MUTANT: agentHostMoving always false, or the per-agent mark cleared
  // before the move ends (dies on the second move or on the mark).
  it("refuses a second move of the same agent while the first runs, and marks the agent until it ends", async () => {
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    let entered!: () => void;
    const inside = new Promise<void>((resolve) => (entered = resolve));
    const w = world({
      from: () => zoe,
      to: () => alice,
      during: async () => {
        entered();
        await gate;
      },
    });
    expect(agentHostMoving(AGENT)).toBe(false);
    const first = w.move();
    await inside;
    expect(agentHostMoving(AGENT)).toBe(true);
    const second = await moveAgentHost(AGENT, bob, "Owner");
    expect(notOk(second)).toEqual({
      ok: false,
      status: 409,
      code: "move_in_progress",
    });
    open();
    expect((await first).ok).toBe(true);
    expect(agentHostMoving(AGENT)).toBe(false);
    // One files-in only: the second move did not reach the files.
    expect(w.events.filter((e) => e.startsWith("stageIn"))).toHaveLength(1);
  });
});

// Task d29ba18c: a member who connected and whose runner stopped since.
describe("a runner that is gone when the move asks it", () => {
  const lost = () =>
    Promise.reject(
      Object.assign(new Error("stand-in runner gone"), { code: "ECONNRESET" }),
    );

  // MUTANT: only the new member's runner asked, or only the old one's (each
  // dies on a row of the other).
  it("refuses member_os_user before anything is held, names whose it is, and releases the agent", async () => {
    const rows: [string, () => string, () => string, () => string, string][] = [
      ["office->Alice, Alice gone", () => zoe, () => alice, () => alice, "new"],
      ["Alice->office, Alice gone", () => alice, () => zoe, () => alice, "old"],
      ["Alice->Bob, Bob gone", () => alice, () => bob, () => bob, "new"],
      ["Alice->Bob, Alice gone", () => alice, () => bob, () => alice, "old"],
    ];
    for (const [label, from, to, down, whose] of rows) {
      const w = world({
        from,
        to,
        ask: (userId) => (userId === down() ? lost() : Promise.resolve(true)),
      });
      const r = await w.move();
      expect([label, notOk(r)]).toEqual([
        label,
        { ok: false, status: 409, code: "member_os_user" },
      ]);
      const toName = getUserById(to())!.name;
      expect([label, !r.ok && r.reason.includes(toName)]).toEqual([
        label,
        whose === "new",
      ]);
      expect([label, effects(w.events), w.lines]).toEqual([label, [], []]);
      expect([label, [...w.busy], agentHostMoving(AGENT)]).toEqual([
        label,
        [],
        false,
      ]);
      expect([label, w.events.filter((e) => e === "release")]).toEqual([
        label,
        ["release"],
      ]);
      expect([label, w.agent.userId]).toEqual([label, from()]);
    }
  });

  // MUTANT: the runner asked before the mark (dies on the second move), or
  // the two asked one after the other (dies on `asked`).
  it("marks the agent while both runners are asked at one time, and refuses a second move of it", async () => {
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const asked: string[] = [];
    const w = world({
      from: () => alice,
      to: () => bob,
      ask: async (userId) => {
        asked.push(userId);
        await gate;
        return true;
      },
    });
    const first = w.move();
    await Bun.sleep(0);
    expect([...asked].sort()).toEqual([alice, bob].sort());
    expect(agentHostMoving(AGENT)).toBe(true);
    expect(notOk(await moveAgentHost(AGENT, zoe, "Owner"))).toEqual({
      ok: false,
      status: 409,
      code: "move_in_progress",
    });
    expect(effects(w.events)).toEqual([]);
    open();
    expect((await first).ok).toBe(true);
    expect(agentHostMoving(AGENT)).toBe(false);
  });
});

describe("the mark of a move", () => {
  // What the mark refuses is read by the agent's work, the routes and the
  // apps (agent-host-work-routes.test.ts). Here: from when until when.
  it("is there before the first folder is judged and gone when the agent is released", async () => {
    const rows: { label: string; fail?: Options["fail"] }[] = [
      { label: "moved" },
      { label: "the files fail", fail: { stageIn: true } },
      { label: "the agent is gone", fail: { vanish: true } },
      { label: "a step after the fields throws", fail: { cleanUp: true } },
    ];
    for (const { label, fail } of rows) {
      const w = world({
        from: () => zoe,
        to: () => alice,
        fail,
        apps: () => [app("made-app", zoe, "/srv/made-app")],
      });
      await w.move().catch(() => {});
      const folders = w.marked.filter((m) => m.at === "folder");
      const releases = w.marked.filter((m) => m.at === "release");
      expect([label, folders.length, releases.length]).toEqual([label, 2, 1]);
      expect([label, folders.every((m) => m.moving)]).toEqual([label, true]);
      expect([label, releases[0].moving]).toEqual([label, false]);
      expect([label, agentHostMoving(AGENT), [...w.busy]]).toEqual([
        label,
        false,
        [],
      ]);
    }
  });
});

describe("the members a move claims", () => {
  // MUTANT: claim [from, to] whatever their host (dies on the office
  // member in the claim); release skipped on a failure (dies on the
  // failing rows).
  it("claims exactly the members with an OS user and gives them back, moved or failed", async () => {
    const rows: [
      string,
      () => string,
      () => string,
      () => string[],
      boolean,
    ][] = [
      ["office->Alice", () => zoe, () => alice, () => [alice], false],
      ["Alice->office", () => alice, () => zoe, () => [alice], false],
      ["Alice->Bob", () => alice, () => bob, () => [alice, bob].sort(), false],
      ["office->Alice, fails", () => zoe, () => alice, () => [alice], true],
      ["Alice->office, fails", () => alice, () => zoe, () => [alice], true],
    ];
    for (const [label, from, to, claimed, failing] of rows) {
      const w = world({
        from,
        to,
        fail: failing ? { stageIn: true, transferOut: true } : {},
      });
      const r = await w.move();
      expect([label, r.ok]).toEqual([label, !failing]);
      expect([label, w.claims]).toEqual([label, [claimed()]]);
      expect([label, [...w.busy]]).toEqual([label, []]);
      expect([label, agentHostMoving(AGENT)]).toEqual([label, false]);
    }
  });
});

describe("office -> member", () => {
  // MUTANT: pins before the fields on a move to a member (dies on the
  // fields/pins order); the clamp before the files (dies on
  // stageIn/moveDown); the release before the apps arrive (dies on
  // appsArrive/release).
  it("holds, tears down, stages, clamps, writes the fields then the pins, installs, cleans up and releases, in that order", async () => {
    const w = world({
      from: () => zoe,
      to: () => alice,
      clamp: { kind: "move", grant: grantAt("office") },
      apps: () => [app("made-app", zoe, "/srv/made-app")],
    });
    const r = await w.move();
    expect(r.ok).toBe(true);
    expect(w.agent.userId).toBe(alice);
    const e = w.events;
    const pins = `pins /home/os-${alice}/.claude`;
    inOrder(e, [
      ["hold", `appsLeave ${zoe} made-app`],
      [`appsLeave ${zoe} made-app`, `stageIn ${alice}`],
      [`stageIn ${alice}`, "moveDown"],
      ["moveDown", "setManager"],
      ["fields", pins],
      ["fields", `appsArrive ${alice} made-app`],
      ["fields", "skills"],
      ["fields", "office copies deleted"],
      [`appsArrive ${alice} made-app`, "release"],
      ["skills", "release"],
      ["office copies deleted", "release"],
    ]);
    expect(w.planInTrees).toEqual([["made-app"]]);
    // Nothing of a member's share to clean: the old host is the office's.
    expect(e.filter((x) => x.startsWith("share files removed"))).toEqual([]);
    expect(w.lines).toEqual([]);
  });
});

describe("a legacy agent with no manager", () => {
  // MUTANT: appsLeave(from ?? "") (dies: the app it made is not torn down
  // on the office, while transferMade gives it to Alice).
  it("tears down on the office the apps it made with no owner, and installs them on the new host", async () => {
    const w = world({
      from: () => null as unknown as string,
      to: () => alice,
      apps: () => [app("legacy-app", null as unknown as string, "/srv/legacy")],
    });
    const r = await w.move();
    expect(r.ok).toBe(true);
    inOrder(w.events, [
      ["hold", "appsLeave null legacy-app"],
      ["appsLeave null legacy-app", `stageIn ${alice}`],
      ["fields", `appsArrive ${alice} legacy-app`],
    ]);
  });
});

describe("member -> office", () => {
  // MUTANT: pins after the fields on a move to the office (dies on the
  // pins/fields order); the member's copies removed before the fields
  // (dies on fields/member copies removed).
  it("reads the files back, writes the pins then the fields, then removes the member's copies and share files", async () => {
    const w = world({
      from: () => alice,
      to: () => zoe,
      apps: () => [app("made-app", alice, "/srv/made-app")],
    });
    const r = await w.move();
    expect(r.ok).toBe(true);
    expect(w.agent.userId).toBe(zoe);
    const e = w.events;
    inOrder(e, [
      ["hold", `appsLeave ${alice} made-app`],
      [`appsLeave ${alice} made-app`, "transferOut"],
      ["pins /office/claude", "fields"],
      ["fields", "member copies removed"],
      ["fields", `share files removed ${alice}`],
      ["fields", `appsArrive ${zoe} made-app`],
      [`appsArrive ${zoe} made-app`, "release"],
      ["member copies removed", "release"],
    ]);
    expect(w.planOutNames).toEqual([["made-app"]]);
    expect(e.filter((x) => x.startsWith("stageIn"))).toEqual([]);
  });
});

describe("member -> member", () => {
  // MUTANT: the second stage planned with planIn, a new root search (dies
  // on planIn and on the out object).
  it("goes through the office: the second stage is planned from what the first placed", async () => {
    const w = world({ from: () => alice, to: () => bob });
    const r = await w.move();
    expect(r.ok).toBe(true);
    expect(w.agent.userId).toBe(bob);
    const e = w.events;
    expect(e).not.toContain("planIn");
    expect(w.out().seen).not.toBeNull();
    expect(w.out().seen === w.out().given).toBe(true);
    inOrder(e, [
      ["transferOut", "planInFromOut"],
      ["planInFromOut", `stageIn ${bob}`],
      [`stageIn ${bob}`, "setManager"],
      ["fields", `pins /home/os-${bob}/.claude`],
      ["fields", "member copies removed"],
      ["fields", "office copies deleted"],
      ["fields", `share files removed ${alice}`],
      ["member copies removed", "release"],
    ]);
  });
});

// Task 0410d3d9: a conversation that did not move is told in the agent's
// chat, once, whichever stage left it. MUTANTS: only the stage into the new
// host read (dies on the two rows with leftOut); a line for other files, or
// for a move that failed.
describe("a conversation that did not move", () => {
  const stayed = (path: string): MoveLeft => ({
    kind: "conversation",
    agent: "Mover",
    reason: "links",
    path,
  });
  for (const { label, options, told } of [
    {
      label: "office -> member",
      options: { from: () => zoe, to: () => alice, leftIn: [stayed("/in")] },
      told: [stayed("/in")],
    },
    {
      label: "member -> office",
      options: { from: () => alice, to: () => zoe, leftOut: [stayed("/out")] },
      told: [stayed("/out")],
    },
    {
      label: "member -> member",
      options: {
        from: () => alice,
        to: () => bob,
        leftOut: [stayed("/out")],
        leftIn: [stayed("/in")],
      },
      told: [stayed("/out"), stayed("/in")],
    },
  ])
    it(`is told once in the agent's chat: ${label}`, async () => {
      const w = world(options);
      expect((await w.move()).ok).toBe(true);
      expect(w.leftLines).toHaveLength(1);
      expect(w.leftLines[0]).toHaveLength(told.length);
      for (const one of told) expect(w.leftLines[0]).toContainEqual(one);
      expect(at(w.events, "fields")).toBeLessThan(at(w.events, "left line"));
      expect(w.lines).toEqual([]);
    });

  it("gives no line for other files only, nor for a move that failed", async () => {
    const files = world({
      from: () => zoe,
      to: () => alice,
      leftIn: [{ kind: "files", count: 2 }],
    });
    expect((await files.move()).ok).toBe(true);
    expect(files.leftLines).toEqual([]);
    const failed = world({
      from: () => zoe,
      to: () => alice,
      leftIn: [stayed("/in")],
      fail: { moveDown: true },
      clamp: { kind: "move", grant: grantAt("office") },
    });
    expect((await failed.move()).ok).toBe(false);
    expect(failed.events).toContain(`stageIn ${alice}`);
    expect(failed.leftLines).toEqual([]);
  });
});

describe("a failure before the fields changes nothing", () => {
  // MUTANT: no undo of the staged files on a failed clamp (dies on "stage
  // undo"); the apps not put back (dies on appsArrive to the old member);
  // no chat line (dies on lines); the member's copies removed on a
  // failure (dies on "member copies removed"); the clamp kept after a
  // later failure (dies on the grants of the clamp row).
  it("undoes the files, puts the apps back where they ran, releases the agent and writes one chat line", async () => {
    const rows: {
      label: string;
      from: () => string;
      to: () => string;
      fail: Options["fail"];
      clamp?: CeilingClamp;
      undo: string | null;
      text: string;
      // The clamp ran before the failure: its grant is given back.
      restored?: boolean;
    }[] = [
      {
        label: "office->Alice, files-in fails",
        from: () => zoe,
        to: () => alice,
        fail: { stageIn: true },
        undo: null,
        text: "files-in",
      },
      {
        label: "office->Alice, the clamp fails",
        from: () => zoe,
        to: () => alice,
        fail: { moveDown: true },
        clamp: { kind: "move", grant: grantAt("office") },
        undo: "stage undo",
        text: "access refused",
      },
      {
        label: "Alice->office, files-out fails",
        from: () => alice,
        to: () => zoe,
        fail: { transferOut: true },
        undo: null,
        text: "files-out",
      },
      {
        label: "Alice->office, the pins fail",
        from: () => alice,
        to: () => zoe,
        fail: { pins: true },
        undo: "out undo",
        text: "pin write",
      },
      {
        label: "Alice->office, the pins fail after the clamp",
        from: () => alice,
        to: () => zoe,
        fail: { pins: true },
        clamp: { kind: "move", grant: grantAt("office") },
        undo: "out undo",
        text: "pin write",
        restored: true,
      },
      {
        label: "Alice->Bob, the second stage fails",
        from: () => alice,
        to: () => bob,
        fail: { stageIn: true },
        undo: "out undo",
        text: "files-in",
      },
    ];
    for (const row of rows) {
      const from = row.from();
      const w = world({
        from: row.from,
        to: row.to,
        fail: row.fail,
        clamp: row.clamp,
        apps: () => [app("made-app", from, "/srv/made-app")],
      });
      const r = await w.move();
      const label = row.label;
      expect([label, notOk(r)]).toEqual([
        label,
        { ok: false, status: 500, code: "host_move_failed" },
      ]);
      expect([label, !r.ok && r.reason.includes(row.text)]).toEqual([
        label,
        true,
      ]);
      expect([label, w.agent.userId]).toEqual([label, from]);
      expect([label, w.events.includes("fields")]).toEqual([label, false]);
      if (row.undo)
        expect([label, w.events.includes(row.undo)]).toEqual([label, true]);
      expect([
        label,
        w.events.filter((e) => e.startsWith("appsArrive")),
      ]).toEqual([label, [`appsArrive ${from} made-app`]]);
      for (const never of [
        "member copies removed",
        "office copies deleted",
        "transferMade",
      ])
        expect([label, never, w.events.includes(never)]).toEqual([
          label,
          never,
          false,
        ]);
      expect([label, w.events.at(-1)]).toEqual([label, "release"]);
      expect([label, w.lines.length]).toEqual([label, 1]);
      if (row.restored)
        expect([label, w.grants]).toEqual([label, ["office", "standard"]]);
      expect([label, [...w.busy]]).toEqual([label, []]);
      expect([label, agentHostMoving(AGENT)]).toEqual([label, false]);
    }
  });

  // MUTANT: no getAgent check after the files await (dies: setManager runs
  // for an agent that is gone).
  it("undoes the files when the agent is gone during the move", async () => {
    const w = world({
      from: () => zoe,
      to: () => alice,
      fail: { vanish: true },
    });
    const r = await w.move();
    expect(notOk(r)).toEqual({
      ok: false,
      status: 500,
      code: "host_move_failed",
    });
    expect(w.events).toContain("stage undo");
    expect(w.events).not.toContain("setManager");
    expect([...w.busy]).toEqual([]);
  });
});

// The new manager's pack can change while the files move and while a move down
// waits for its turn, and a change the member asked for before the move can
// land in that wait (task 0ea00f09, formal/lifecycle/Ceiling.tla).
describe("the new manager's ceiling is judged when the agent goes over", () => {
  // Alice's pack: `at` is its ceiling now.
  const pack = (at: AgentAccess | null) => {
    const now = { at, cannot: false, unknown: false };
    const clamp = (agent: AgentInfo): CeilingClamp => {
      if (!now.at || stopIncludes(now.at, agentAccessOf(agent)))
        return { kind: "keep" };
      if (now.unknown)
        return { kind: "unknown", failure: "policy_facts_invalid" };
      return {
        kind: now.cannot ? "cannot" : "move",
        grant: grantAt(now.at),
      };
    };
    return { now, clamp };
  };

  // MUTANT: the clamp read once, at the start of the move.
  it("moves the agent down for a pack saved while the files move", async () => {
    const { now, clamp } = pack(null);
    const w = world({
      from: () => zoe,
      to: () => alice,
      clamp,
      during: async () => {
        now.at = "office";
      },
    });
    expect((await w.move()).ok).toBe(true);
    expect(w.grants).toEqual(["office"]);
    expect({ manager: w.agent.userId, access: w.agent.access }).toEqual({
      manager: alice,
      access: "office",
    });
  });

  // MUTANT: the clamp read once, after the files.
  it("moves it down again for a pack saved while the first move down waits", async () => {
    const { now, clamp } = pack("office");
    const w = world({
      from: () => zoe,
      to: () => alice,
      clamp,
      landed: () => {
        now.at = "chat";
      },
    });
    expect((await w.move()).ok).toBe(true);
    expect(w.grants).toEqual(["office", "chat"]);
    expect({ manager: w.agent.userId, access: w.agent.access }).toEqual({
      manager: alice,
      access: "chat",
    });
  });

  // MUTANT: a later "cannot" or "unknown" read as "keep" (dies: the manager
  // is Alice).
  for (const verdict of ["cannot", "unknown"] as const)
    it(`puts everything back when a later look says "${verdict}"`, async () => {
      const { now, clamp } = pack("office");
      const w = world({
        from: () => zoe,
        to: () => alice,
        clamp,
        landed: () => {
          now.at = "chat";
          now[verdict] = true;
        },
      });
      expect(notOk(await w.move())).toEqual({
        ok: false,
        status: 500,
        code: "host_move_failed",
      });
      expect(w.events).toContain("stage undo");
      expect(w.events).not.toContain("fields");
      expect(w.grants).toEqual(["office", "standard"]);
      expect({ manager: w.agent.userId, access: w.agent.access }).toEqual({
        manager: zoe,
        access: "standard",
      });
    });

  // The undo gives back what the move itself took. MUTANTS: the stop of the
  // start given back always (dies on both Chat rows); the stop before the
  // last move down given back (dies on the two moves).
  const undone: {
    label: string;
    options: () => Partial<Options>;
    grants: string[];
    access: AgentAccess;
  }[] = [
    {
      label: "the stop before the first of two moves down",
      options: () => {
        const { now, clamp } = pack("office");
        return {
          clamp,
          landed: () => {
            now.at = "chat";
          },
        };
      },
      grants: ["office", "chat", "standard"],
      access: "standard",
    },
    {
      label: "nothing when a change to Chat landed before the move down's turn",
      options: () => ({
        clamp: pack("office").clamp,
        moving: (agent) => {
          agent.access = "chat";
        },
      }),
      grants: ["office"],
      access: "chat",
    },
    {
      // The stop alone does not tell the two apart.
      label: "nothing when that change asked for the ceiling's own stop",
      options: () => ({
        clamp: pack("chat").clamp,
        moving: (agent) => {
          agent.access = "chat";
        },
      }),
      grants: ["chat"],
      access: "chat",
    },
  ];
  for (const row of undone)
    it(`a failed move gives back ${row.label}`, async () => {
      const w = world({
        from: () => alice,
        to: () => zoe,
        fail: { pins: true },
        ...row.options(),
      });
      expect(notOk(await w.move())).toEqual({
        ok: false,
        status: 500,
        code: "host_move_failed",
      });
      expect(w.events).toContain("out undo");
      expect({ grants: w.grants, access: w.agent.access }).toEqual({
        grants: row.grants,
        access: row.access,
      });
    });
});

describe("the folder", () => {
  // MUTANT: the rule as "inside the old member's home" (dies on the
  // Alice-owned ancestor outside her home); only the old manager's OS user
  // counts (dies on Bob to the office); the ownership rule on a move to
  // a member too (dies on Alice->Bob); cwdProblem asked for the old manager
  // (dies on the problem rows).
  it("goes to the new manager's home when the new host cannot use it, and stays otherwise", async () => {
    const rows: {
      label: string;
      from: () => string;
      to: () => string;
      owners?: (path: string) => number[];
      problems?: () => string[];
      stops?: boolean;
      records?: () => void;
      reset: boolean;
    }[] = [
      {
        label: "to the office, an ancestor Alice owns",
        from: () => alice,
        to: () => zoe,
        owners: () => [0, ALICE_UID, OFFICE_UID],
        reset: true,
      },
      {
        label: "to the office, the folder Alice owns",
        from: () => alice,
        to: () => zoe,
        owners: () => [0, OFFICE_UID, ALICE_UID],
        reset: true,
      },
      {
        // The agent came to Bob from Alice and kept her folder.
        label: "Bob to the office, a folder that Alice owns",
        from: () => bob,
        to: () => zoe,
        owners: () => [0, ALICE_UID],
        reset: true,
      },
      {
        label: "to the office, a part of the path cannot be read",
        from: () => bob,
        to: () => zoe,
        stops: true,
        reset: true,
      },
      {
        label: "to the office, owned by root and the office",
        from: () => alice,
        to: () => zoe,
        reset: false,
      },
      {
        label: "to the office, the office cannot enter it",
        from: () => alice,
        to: () => zoe,
        problems: () => [`${zoe}:${CWD}`],
        reset: true,
      },
      {
        label: "to Alice, she can enter it",
        from: () => zoe,
        to: () => alice,
        reset: false,
      },
      {
        label: "to Alice, she cannot enter it",
        from: () => zoe,
        to: () => alice,
        problems: () => [`${alice}:${CWD}`],
        reset: true,
      },
      {
        label: "Alice to Bob, an Alice-owned folder Bob can enter",
        from: () => alice,
        to: () => bob,
        owners: () => [0, ALICE_UID],
        reset: false,
      },
      {
        label: "Alice to Bob, Bob cannot enter it",
        from: () => alice,
        to: () => bob,
        problems: () => [`${bob}:${CWD}`],
        reset: true,
      },
      {
        // Last: she is gone after it.
        label: "Bob to the office, the folder of Alice, who was removed",
        from: () => bob,
        to: () => zoe,
        owners: () => [0, ALICE_UID],
        records: () => {
          forgetMemberOsUser(alice);
          deleteUserById(alice);
        },
        reset: true,
      },
    ];
    for (const row of rows) {
      const w = world({
        from: row.from,
        to: row.to,
        owners: row.owners,
        problems: row.problems,
        stops: row.stops,
        records: row.records,
      });
      const r = await w.move();
      expect([row.label, r.ok]).toEqual([row.label, true]);
      expect([row.label, w.changes.length]).toEqual([row.label, 1]);
      expect([row.label, w.changes[0].cwd]).toEqual([
        row.label,
        row.reset ? { from: CWD, to: `/home/of-${row.to()}` } : null,
      ]);
    }
  });

  // MUTANT: the moved apps not checked, or only against the old manager's OS
  // user (dies: the Alice-owned app moves to the office).
  it("keeps with the old manager an app whose folder the new host must not use", async () => {
    const aliceHome = "/home/os-alice-app";
    const w = world({
      from: () => bob,
      to: () => zoe,
      owners: (path) =>
        path.startsWith(aliceHome) ? [0, ALICE_UID] : [0, OFFICE_UID],
      apps: () => [
        app("app-ok", bob, "/srv/app-ok"),
        app("app-hers", bob, `${aliceHome}/app`),
      ],
    });
    const r = await w.move();
    expect(r.ok).toBe(true);
    expect(w.events).toContain(`appsLeave ${bob} app-ok`);
    expect(w.events).toContain(`appsArrive ${zoe} app-ok`);
    expect(w.planOutNames).toEqual([["app-ok"]]);
    expect(w.made).toEqual([
      [{ name: "app-ok", createdAt: 7, cwd: "/srv/app-ok" }],
    ]);
    expect(w.changes[0].appsStayed).toEqual(["app-hers"]);
  });

  it("judges the folder of each schedule by the same rule, and gives the agent's new folder for the ones that fail", async () => {
    const hers = "/home/os-alice-jobs";
    const rows = [
      {
        label: "Bob to the office, one folder is Alice's",
        from: () => bob,
        to: () => zoe,
        owners: (path: string) =>
          path.startsWith(hers) ? [0, ALICE_UID] : [0, OFFICE_UID],
        cwd: CWD,
        folder: () => CWD,
        fits: false,
      },
      {
        label: "to the office, the agent's folder is hers too",
        from: () => alice,
        to: () => zoe,
        owners: (path: string) =>
          path.startsWith(hers) ? [0, ALICE_UID] : [0, OFFICE_UID],
        cwd: hers,
        folder: () => `/home/of-${zoe}`,
        fits: false,
      },
      {
        label: "to Alice, who cannot enter one",
        from: () => zoe,
        to: () => alice,
        problems: () => [`${alice}:${hers}/jobs`],
        cwd: CWD,
        folder: () => CWD,
        fits: false,
      },
      {
        label: "Alice to Bob, who can enter hers",
        from: () => alice,
        to: () => bob,
        owners: () => [0, ALICE_UID],
        cwd: CWD,
        folder: () => CWD,
        fits: true,
      },
    ];
    for (const { label, folder, fits, ...row } of rows) {
      const w = world({
        ...row,
        schedules: () => [
          schedule("job-ok", row.from(), "/srv/jobs"),
          schedule("job-hers", row.from(), `${hers}/jobs`),
          schedule("job-of-another", "someone-else", "/srv/jobs"),
        ],
      });
      expect([label, (await w.move()).ok]).toEqual([label, true]);
      expect([label, w.madeSchedules]).toEqual([
        label,
        [
          {
            judged: [
              { id: "job-ok", cwd: "/srv/jobs", fits: true },
              { id: "job-hers", cwd: `${hers}/jobs`, fits },
            ],
            folder: folder(),
          },
        ],
      ]);
    }
  });

  // The links are the office's own. One points to what is Alice's; the other
  // goes on through a link of hers to a folder of the office, and she can
  // point hers somewhere else.
  it("refuses a link into or through what a member's OS user owns, for the agent, an app and a schedule", async () => {
    const root = fs.realpathSync(
      fs.mkdtempSync(join(tmpdir(), "host-move-link-")),
    );
    const hers = join(root, "hers");
    const link = join(root, "link");
    const through = join(root, "through");
    const offices = join(root, "offices");
    fs.mkdirSync(join(hers, "repo"), { recursive: true });
    fs.mkdirSync(offices);
    fs.symlinkSync(hers, link);
    // Relative, and with a "..".
    fs.symlinkSync("../offices", join(hers, "back"));
    fs.symlinkSync("hers/back", through);
    const real = fs.lstatSync;
    // Only a file system with her uid can own a folder as her.
    const owners = spyOn(fs, "lstatSync").mockImplementation(((
      path: string,
      ...rest: []
    ) => {
      const stat = real(path, ...rest);
      return Object.assign(stat, {
        uid: path === hers || path.startsWith(`${hers}/`) ? ALICE_UID : 0,
      });
    }) as never);
    try {
      const w = world({
        from: () => alice,
        to: () => zoe,
        realOwners: true,
        cwd: join(link, "repo"),
        apps: () => [
          app("app-ok", alice, root),
          app("app-link", alice, join(link, "repo")),
          app("app-through", alice, through),
        ],
        schedules: () => [
          schedule("job-ok", alice, root),
          schedule("job-link", alice, join(link, "repo")),
          schedule("job-through", alice, through),
          schedule("job-offices", alice, offices),
        ],
      });
      expect((await w.move()).ok).toBe(true);
      // The enabling condition: the stand-in answers, and an own folder fits.
      expect(owners).toHaveBeenCalled();
      expect(w.made[0].map((one) => one.name)).toEqual(["app-ok"]);
      expect(w.changes[0].cwd).toEqual({
        from: join(link, "repo"),
        to: `/home/of-${zoe}`,
      });
      expect(
        w.madeSchedules[0].judged.map((one) => [one.id, one.fits]),
      ).toEqual([
        ["job-ok", true],
        ["job-link", false],
        ["job-through", false],
        ["job-offices", true],
      ]);
    } finally {
      owners.mockRestore();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // Task b7fb422c: nobody else says it; the request may be long over.
  it("the agent's chat names a public app that the move made private, also when it failed", async () => {
    for (const fail of [false, true]) {
      const w = world({
        from: () => zoe,
        to: () => alice,
        apps: () => [
          app("gallery", zoe, "/srv/a"),
          app("notes", zoe, "/srv/b"),
        ],
        public: ["gallery"],
        ...(fail ? { fail: { stageIn: true } } : {}),
      });
      expect((await w.move()).ok).toBe(!fail);
      expect(w.lines.join("\n")).toContain("gallery");
      expect(w.lines.join("\n")).not.toContain("notes");
    }
  });

  it("keeps with the old manager an app whose folder the new member cannot enter", async () => {
    const w = world({
      from: () => zoe,
      to: () => alice,
      problems: () => [`${alice}:/srv/office-app`],
      apps: () => [
        app("app-ok", zoe, "/srv/app-ok"),
        app("app-office", zoe, "/srv/office-app"),
      ],
    });
    const r = await w.move();
    expect(r.ok).toBe(true);
    expect(w.events).toContain(`appsLeave ${zoe} app-ok`);
    expect(w.planInTrees).toEqual([["app-ok"]]);
    expect(w.made).toEqual([
      [{ name: "app-ok", createdAt: 7, cwd: "/srv/app-ok" }],
    ]);
    expect(w.changes[0].appsStayed).toEqual(["app-office"]);
  });
});
