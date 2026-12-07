// The conformance block of Lifecycle.tla against the server, part 1: the
// tables the model reads, each computed by the real server function over its
// whole domain and compared with the model's table for EQUALITY. A row the
// model leaves out is a server answer the model never takes; a row the
// server does not give is a step the model takes that the server never does.
//
// Part 2 (conformance-office.test.ts) drives an office for the facts that
// have no function to call: SCHEDULE_MAKER, FIT_EVENTS and FIT_SILENT.

import { describe, expect, it, spyOn } from "bun:test";
import * as fs from "node:fs";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  AGENT_ACCESS_STOPS,
  type AgentAccess,
} from "../../shared/agent-access.ts";
import { MEMBER_CEILING_STOPS } from "../../shared/pack-fit.ts";
import { OfficeState } from "../../shared/office-state.ts";
import type { AgentInfo, TaskItem } from "../../shared/types.ts";
import { createMemberCeiling } from "../../server/member-ceiling.ts";
import { spawnLimitRefusal } from "../../server/policy/spawns.ts";
import { claudeBackend } from "../../server/backends/claude.ts";
import { routeAgentProblem } from "../../server/policy/senders.ts";
import { scheduleLimitBreach } from "../../server/cron-agent-limits.ts";
import { isPolicyFailure } from "../../server/policy/schedules.ts";
import { tasksHandlers } from "../../server/routes/handlers/tasks.ts";
import type {
  HandlerResult,
  RouteHandlerContext,
} from "../../server/routes/executor.ts";
import { type Identity } from "../../server/identity/index.ts";
import { serverAllows, type MemberSpec } from "../guard-calls.ts";
import {
  parseConformanceBlock,
  strings,
  type TlaValue,
} from "../tla-literal.ts";
import { userCapabilities } from "../../server/policy/capabilities.ts";

const SPEC = readFileSync(join(import.meta.dir, "Lifecycle.tla"), "utf8");
const DEFS = parseConformanceBlock(SPEC);

function def(name: string): TlaValue {
  const value = DEFS.get(name);
  if (!value) throw new Error(`${name} is not in the conformance block`);
  return value;
}

// A set of tuples of strings, as sorted "a|b|c" keys.
function tuples(name: string): string[] {
  const v = def(name);
  if (v.kind !== "set") throw new Error(`${name} is not a set`);
  return v.items
    .map((item, i) => strings(item, `${name}[${i}]`).join("|"))
    .sort();
}

const key = (...cells: string[]) => cells.join("|");
const tf = (b: boolean) => (b ? "T" : "F");
const sorted = (rows: string[]) => [...rows].sort();

describe("Lifecycle conformance: tables", () => {
  it("STOPS is AGENT_ACCESS_STOPS in order", () => {
    expect(strings(def("STOPS"), "STOPS")).toEqual([...AGENT_ACCESS_STOPS]);
  });

  // The record a privileged agent has: applyPrivileged writes access
  // "privileged" with the flag (agent-manager.ts).
  const ceilingAgent = (stop: AgentAccess) => ({
    id: "a",
    name: "a",
    cwd: "/w/a",
    roomId: "r1",
    agentType: "claude" as const,
    userId: "m",
    access: stop,
    privileged: stop === "privileged",
  });

  it("CEILING_CLAMP is clampFor over every stop, ceiling and engine answer", () => {
    const rows: string[] = [];
    for (const runs of [true, false]) {
      const ceiling = createMemberCeiling({
        getUserById: () => undefined,
        getAllAgents: () => [],
        engineRuns: () => runs,
        folderRefusal: () => null,
        setAccess: () => Promise.resolve(null),
      });
      for (const stop of AGENT_ACCESS_STOPS)
        for (const c of ["none", ...MEMBER_CEILING_STOPS] as const) {
          const clamp = ceiling.clampFor(
            ceilingAgent(stop),
            c === "none" ? undefined : { areas: {}, agentCeiling: c },
          );
          if (clamp.kind === "unknown")
            throw new Error(`clampFor answered unknown for ${stop} at ${c}`);
          const after = clamp.kind === "keep" ? stop : clamp.grant.access;
          rows.push(key(stop, c, tf(runs), clamp.kind, after));
        }
    }
    expect(tuples("CEILING_CLAMP")).toEqual(sorted(rows));
  });

  it("SPAWN_MODE is spawnLimitRefusal over every Claude mode pair, child folder inside", async () => {
    const modes = claudeBackend.getPermissionModes().map((m) => m.value);
    // The enabling condition: the domain is the engine's list, not a copy.
    expect(modes.length).toBeGreaterThan(1);
    // The folders resolve as written: /w/s/child is inside /w/s.
    const realpath = spyOn(fs, "realpathSync").mockImplementation(
      ((p: string) => p) as unknown as typeof fs.realpathSync,
    );
    const rows: string[] = [];
    try {
      for (const child of modes)
        for (const spawner of modes) {
          const refusal = await spawnLimitRefusal(
            {
              agentType: "claude",
              permissionMode: child as AgentInfo["permissionMode"],
              cwd: "/w/s/child",
            },
            {
              agentType: "claude",
              permissionMode: spawner as AgentInfo["permissionMode"],
              cwd: "/w/s",
            },
            null,
          );
          // A refusal is its text; a failure of the policy core is no row.
          if (refusal !== null && typeof refusal !== "string")
            throw new Error(`spawn.limit failed: ${refusal.failure}`);
          rows.push(key(child, spawner, tf(refusal === null)));
        }
    } finally {
      realpath.mockRestore();
    }
    expect(tuples("SPAWN_MODE")).toEqual(sorted(rows));
  });

  it("ROUTE_FIT is routeAgentProblem over every agent shape for member m", () => {
    const rows: string[] = [];
    for (const owner of [true, false]) {
      const missing = routeAgentProblem("m", {
        agent: null,
        isOfficeOwner: () => owner,
        roomAccess: () => false,
      });
      if (isPolicyFailure(missing)) throw new Error("policy failure");
      rows.push(key("F", "F", tf(owner), "F", "F", missing ?? "-"));
      for (const own of [true, false])
        for (const chat of [true, false])
          for (const room of [true, false]) {
            const problem = routeAgentProblem("m", {
              agent: {
                userId: own ? "m" : "v",
                access: chat ? "chat" : "standard",
              },
              isOfficeOwner: () => owner,
              roomAccess: () => room,
            });
            if (isPolicyFailure(problem)) throw new Error("policy failure");
            rows.push(
              key("T", tf(own), tf(owner), tf(chat), tf(room), problem ?? "-"),
            );
          }
    }
    expect(tuples("ROUTE_FIT")).toEqual(sorted(rows));
  });

  it("SCHEDULE_LIMIT is scheduleLimitBreach over every ordinary stop and the two modes", () => {
    const rows: string[] = [];
    const ordinary = AGENT_ACCESS_STOPS.filter((s) => s !== "privileged");
    for (const stop of ordinary)
      for (const mode of ["default", "bypassPermissions"] as const) {
        const breach = scheduleLimitBreach(
          { agentType: "claude", cwd: "/w/m/job" },
          {
            agentType: "claude",
            permissionMode: mode,
            cwd: "/w/m",
            access: stop,
          },
          (p) => p,
        );
        if (isPolicyFailure(breach)) throw new Error("policy failure");
        rows.push(key(stop, mode, breach ?? "-"));
      }
    expect(tuples("SCHEDULE_LIMIT")).toEqual(sorted(rows));
  });

  // Member m (rooms r1) and member v. The caller is m, m's privileged agent
  // or m's agent at Standard, in r1. The target sits in r1 (m reaches it)
  // or r2 (m does not). The model's row has no column for the target's
  // manager, so the answer must be the same for a target of m and of v.
  it("KILL_GUARD is the agents.kill route guard, whoever manages the target", () => {
    const m: MemberSpec = { id: 1, owner: false, rooms: [1], os: 0 };
    const v: MemberSpec = { id: 2, owner: false, rooms: [2], os: 0 };
    const callers = {
      user: { kind: "user", m },
      privilegedAgent: {
        kind: "agent",
        m,
        id: 9,
        stop: "privileged",
        room: 1,
      },
      agent: { kind: "agent", m, id: 9, stop: "standard", room: 1 },
    } as const;
    const rows: string[] = [];
    for (const [name, caller] of Object.entries(callers))
      for (const spawned of [true, false])
        for (const reaches of [true, false]) {
          const answers = [m, v].map((mgr) =>
            serverAllows(
              caller,
              {
                id: 5,
                stop: "standard",
                room: reaches ? 1 : 2,
                mgr,
                // A user caller has no agent id: the target's spawner is
                // then another agent.
                spawner: spawned && caller.kind === "agent" ? 9 : 7,
              },
              { step: "Kill" },
              false,
            ),
          );
          expect({ name, spawned, reaches, answers }).toEqual({
            name,
            spawned,
            reaches,
            answers: [answers[0], answers[0]],
          });
          rows.push(key(name, tf(spawned), tf(reaches), tf(answers[0])));
        }
    expect(tuples("KILL_GUARD")).toEqual(sorted(rows));
  });
});

// --- Tasks -------------------------------------------------------------------

// The model's office: live x (name n1) and z (name n3), killed k (name n3 at
// its kill). Each row is made the way the server makes it, so the stored
// assigneeAgentId is the server's, not the test's.
type Row = { assignee: string; id: string };
const ROWS: Row[] = [
  { assignee: "n1", id: "x" },
  { assignee: "n3", id: "k" },
  { assignee: "n3", id: "z" },
  { assignee: "n3", id: "-" },
  { assignee: "n2", id: "-" },
  { assignee: "-", id: "-" },
];
const NAMES = ["n1", "n2", "n3"];
const rowKey = (r: Row) => key(r.assignee, r.id);

function board() {
  const state = new OfficeState({
    rooms: [{ id: "r1", name: "r1", prompt: null }],
  });
  const spawn = (name: string) => {
    const made = state.spawn({
      name,
      cwd: `/w/${name}-${Math.random()}`,
      permissionMode: "default",
      roomId: "r1",
    });
    if (!made) throw new Error(`spawn ${name} failed`);
    return made.agent.id;
  };
  const add = (assignee: string) => {
    state.addTask(
      `task ${assignee}`,
      "m",
      assignee === "-" ? {} : { assignee },
    );
    return state.tasks[state.tasks.length - 1].id;
  };
  const taskOf = new Map<string, string>();
  // Name-only rows: made while no live agent has the name.
  taskOf.set(key("n3", "-"), add("n3"));
  taskOf.set(key("n2", "-"), add("n2"));
  taskOf.set(key("-", "-"), add("-"));
  // k's row: made while k is live with n3, then k is killed.
  const k = spawn("n3");
  taskOf.set(key("n3", "k"), add("n3"));
  state.kill(k);
  const x = spawn("n1");
  const z = spawn("n3");
  taskOf.set(key("n1", "x"), add("n1"));
  taskOf.set(key("n3", "z"), add("n3"));
  const letter = new Map([
    [x, "x"],
    [z, "z"],
    [k, "k"],
  ]);
  const shape = (t: TaskItem | undefined) =>
    t
      ? key(
          t.assignee ?? "-",
          t.assigneeAgentId ? (letter.get(t.assigneeAgentId) ?? "?") : "-",
        )
      : "missing";
  const task = (id: string) => state.tasks.find((t) => t.id === id);
  // The enabling condition: every row has the model's shape, and k is killed.
  expect(ROWS.map((r) => shape(task(taskOf.get(rowKey(r))!))).sort()).toEqual(
    ROWS.map(rowKey).sort(),
  );
  expect(
    state
      .getAllAgents()
      .map((a) => letter.get(a.id))
      .sort(),
  ).toEqual(["x", "z"]);
  return { state, taskOf, shape, task };
}

const OWNER: Identity = {
  scope: "user",
  userId: "m",
  role: "owner",
  capabilities: userCapabilities(),
};

function handlers(state: OfficeState) {
  const unused = () => {
    throw new Error("not used by tasks.list or tasks.claim");
  };
  const all = new Set(["r1"]);
  return tasksHandlers({
    listTasks: () => state.tasks,
    liveAgents: () => state.getAllAgents(),
    updateTask: (id, changes) => {
      state.updateTask(id, changes);
      return state.tasks.find((t) => t.id === id) ?? null;
    },
    createTask: unused,
    deleteTask: unused,
    attributionFor: unused,
    accessibleRoomIds: () => all,
    taskViewer: () => ({
      accessibleRoomIds: all,
      liveRoomIds: all,
      seesClosedRooms: true,
    }),
    defaultCreateRoomId: () => undefined,
  });
}

const ctx = (
  params: Record<string, string>,
  query: Record<string, string>,
  body?: unknown,
): RouteHandlerContext => ({
  identity: OWNER,
  params,
  body,
  rawBody: body === undefined ? "" : JSON.stringify(body),
  query: new URLSearchParams(query),
  req: new Request("http://localhost/api/tasks"),
});

async function call(
  handler: ReturnType<typeof handlers>[string],
  c: RouteHandlerContext,
): Promise<HandlerResult> {
  return await handler(c);
}

describe("Lifecycle conformance: tasks", () => {
  it("TASK_ASSIGN is the id updateTask stamps for each name", () => {
    const rows = NAMES.map((name) => {
      const { state, taskOf, shape, task } = board();
      const id = taskOf.get(key("-", "-"))!;
      state.updateTask(id, { assignee: name });
      return shape(task(id));
    });
    expect(tuples("TASK_ASSIGN")).toEqual(sorted(rows));
  });

  it("TASK_ECHO_KEEPS_ID: an edit that echoes a killed holder's name keeps its id", () => {
    const { state, taskOf, shape, task } = board();
    const id = taskOf.get(key("n3", "k"))!;
    state.updateTask(id, { assignee: "n3" });
    const kept = shape(task(id)) === key("n3", "k");
    const v = def("TASK_ECHO_KEEPS_ID");
    if (v.kind !== "string") throw new Error("TASK_ECHO_KEEPS_ID");
    expect(v.value).toBe(tf(kept));
  });

  it("TASK_HELD is tasks.claim over every row and claimant", async () => {
    const rows: string[] = [];
    for (const row of ROWS)
      for (const claimant of NAMES) {
        // A claim changes the row: a fresh board for each.
        const { state, taskOf } = board();
        const id = taskOf.get(rowKey(row))!;
        const res = await call(
          handlers(state)["tasks.claim"],
          ctx({ id }, {}, { assignee: claimant }),
        );
        const held =
          res.kind === "error" &&
          res.status === 409 &&
          res.code === "task_held";
        if (res.kind === "error" && !held)
          throw new Error(`claim answered ${res.status} ${res.code}`);
        rows.push(key(row.assignee, row.id, claimant, tf(held)));
      }
    expect(tuples("TASK_HELD")).toEqual(sorted(rows));
  });

  it("TASK_LIST is tasks.list ?assignee= over every row and name", async () => {
    const { state, taskOf } = board();
    const rows: string[] = [];
    for (const name of NAMES) {
      const res = await call(
        handlers(state)["tasks.list"],
        ctx({}, { assignee: name, status: "all" }),
      );
      if (res.kind !== "json") throw new Error("list failed");
      const listed = new Set((res.body as TaskItem[]).map((t) => t.id));
      for (const row of ROWS)
        rows.push(
          key(
            row.assignee,
            row.id,
            name,
            tf(listed.has(taskOf.get(rowKey(row))!)),
          ),
        );
    }
    expect(tuples("TASK_LIST")).toEqual(sorted(rows));
  });
});
