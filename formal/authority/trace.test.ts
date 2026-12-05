// The trace of the authority model (formal/authority/README.md, "Keep it
// honest"). check.sh Trace runs TLC on the lines; this file checks, with no
// Java, that the lines are worth checking: every step reaches both answers,
// each line's answer is the server's, and the TLA+ state of each line is the
// office the server was asked about.

import { beforeAll, describe, expect, it } from "bun:test";
import { belowStandard } from "../../shared/agent-access.ts";
import { MEMBER_PACK_PRESETS } from "../../shared/pack-fit.ts";
import { cronOwnOnly } from "../../server/identity/index.ts";
import { bootPolicy } from "../../server/policy/core.ts";
import {
  agentId,
  roomId,
  serverAllows,
  tsIdentity,
  type IdentSpec,
  type MemberSpec,
  type StepName,
  type TargetSpec,
  type TokenLimitsSpec,
} from "../guard-calls.ts";
import {
  parseConformanceBlock,
  printTla,
  BEGIN,
  END,
  type TlaValue,
} from "../tla-literal.ts";
import {
  TRACE_CASES,
  TRACE_SEED,
  answerLine,
  planLines,
  tlaModule,
  traceLines,
  type PlannedLine,
  type TraceLine,
} from "./trace.ts";

// The steps the trace checks (README lists what it leaves out).
const TRACED: readonly StepName[] = [
  "Spawn",
  "Kill",
  "SetAccess",
  "SetManager",
  "Message",
  "InstrAgent",
  "Revive",
  "Answer",
  "InstrMember",
  "InstrOffice",
  "InstrRoom",
  "Notes",
  "Memory",
  "Task",
  "Chat",
  "Schedule",
  "Hook",
  "RegisterApp",
  "CreateMember",
  "OwnerBrowser",
];

// The steps that act on a target agent: the line holds its record.
const TARGET_STEPS: ReadonlySet<StepName> = new Set([
  "Kill",
  "SetAccess",
  "SetManager",
  "Message",
  "InstrAgent",
  "Revive",
  "Answer",
]);

// Whether the line acts on the target agent: a target step, a schedule that
// messages it, or a hook on it. The line then holds the agent's record and
// names it as b.
function actsOnTarget(line: TraceLine): boolean {
  if (TARGET_STEPS.has(line.step)) return true;
  if (line.call.step === "Schedule") return line.call.target;
  if (line.call.step === "Hook") return line.call.target === "agent";
  return false;
}

// The agent whose reach the identity has: its own agent, or an app's live
// owner agent (reachAgentId), or none.
function reachAgent(x: IdentSpec): string | null {
  if (x.kind === "agent") return agentId(x.id);
  if (x.kind === "app" && x.owner !== null && x.ownerStop !== null)
    return agentId(x.owner);
  return null;
}

// MC.tla's member names for the spec ids.
const NAME: Record<number, string> = { 1: "o", 2: "m", 3: "p" };
const name = (id: number): string => {
  const n = NAME[id];
  if (!n) throw new Error(`member id ${id} has no MC.tla name`);
  return n;
};

// Reading a TLA+ value, with the path in each error.
function field(v: TlaValue, key: string, path: string): TlaValue {
  if (v.kind !== "record") throw new Error(`${path} is not a record`);
  const f = v.fields[key];
  if (!f) throw new Error(`${path} has no field ${key}`);
  return f;
}
const at = (v: TlaValue, keys: string[]): TlaValue =>
  keys.reduce(
    (cur, k, n) => field(cur, k, keys.slice(0, n).join(".") || "line"),
    v,
  );
function s(v: TlaValue, path: string): string {
  if (v.kind !== "string") throw new Error(`${path} is not a string`);
  return v.value;
}
function b(v: TlaValue, path: string): boolean {
  if (v.kind !== "bool") throw new Error(`${path} is not a boolean`);
  return v.value;
}
function items(v: TlaValue, path: string): TlaValue[] {
  if (v.kind !== "set" && v.kind !== "seq")
    throw new Error(`${path} is not a set or a sequence`);
  return v.items;
}
const strSet = (v: TlaValue, path: string): string[] =>
  items(v, path)
    .map((x) => s(x, path))
    .sort();
const str = (line: TraceLine, keys: string[]) =>
  s(at(line.tla, keys), keys.join("."));
const bool = (line: TraceLine, keys: string[]) =>
  b(at(line.tla, keys), keys.join("."));

// The TLA+ name of the pack a spec member holds.
function packName(m: MemberSpec): string {
  if (!m.pack) return "none";
  const { readOnly, workWithAgents } = MEMBER_PACK_PRESETS;
  if (Bun.deepEquals(m.pack, readOnly)) return "readOnly";
  if (Bun.deepEquals(m.pack, workWithAgents)) return "work";
  if (Bun.deepEquals(m.pack, { ...workWithAgents, agentCeiling: "web" }))
    return "workWeb";
  throw new Error(`member ${m.id} has a pack the model has no name for`);
}

// The actor of a line as Trace.tla reads it.
function actorOf(x: IdentSpec): { kind: string; id: string } {
  switch (x.kind) {
    case "user":
      return { kind: "user", id: name(x.m.id) };
    case "token":
      return { kind: "token", id: "t1" };
    case "agent":
      return { kind: "agent", id: agentId(x.id) };
    case "app":
      return { kind: "app", id: "p1" };
    case "run":
      return { kind: "run", id: "s1" };
  }
}

// Each member the server world holds, against its TLA+ record.
function memberMismatch(line: TraceLine, m: MemberSpec): string | null {
  const k = ["member", name(m.id)];
  const want = {
    on: true,
    role: m.owner ? "owner" : "member",
    pack: m.owner ? "none" : packName(m),
    os: m.os === 0 ? "office" : `os${m.os}`,
    // An owner reaches every room (MemberRooms); its record's rooms are not
    // read.
    rooms: m.owner ? null : m.rooms.map(roomId).sort(),
  };
  const got = {
    on: bool(line, [...k, "on"]),
    role: str(line, [...k, "role"]),
    pack: str(line, [...k, "pack"]),
    os: str(line, [...k, "os"]),
    rooms: m.owner ? null : strSet(at(line.tla, [...k, "rooms"]), "rooms"),
  };
  return Bun.deepEquals(want, got)
    ? null
    : `member ${k[1]}: ${JSON.stringify({ want, got })}`;
}

// The target agent's record: live, or killed for a revive.
function targetMismatch(line: TraceLine, t: TargetSpec): string | null {
  const k = ["agent", agentId(t.id)];
  const want = {
    st: line.step === "Revive" ? "killed" : "live",
    mgr: name(t.mgr.id),
    stop: t.stop,
    room: roomId(t.room),
    spawner: t.spawner === null ? "none" : agentId(t.spawner),
  };
  const got = {
    st: str(line, [...k, "st"]),
    mgr: str(line, [...k, "mgr"]),
    stop: str(line, [...k, "stop"]),
    room: str(line, [...k, "room"]),
    spawner: str(line, [...k, "spawner"]),
  };
  return Bun.deepEquals(want, got)
    ? null
    : `target ${k[1]}: ${JSON.stringify({ want, got })}`;
}

// The token record against the spec's limits (an absent axis does not
// limit: no areas is every area, as FullLimits).
function tokenMismatch(
  line: TraceLine,
  owner: MemberSpec,
  lim: TokenLimitsSpec | null,
): string | null {
  const k = ["token", "t1"];
  const l = [...k, "lim"];
  const areas = lim?.areas;
  const want = {
    on: true,
    owner: name(owner.id),
    full: !areas,
    areas: areas
      ? Object.entries(areas)
          .map(([a, lv]) => `${a}=${lv}`)
          .sort()
      : [],
    roomLimit: !!lim?.rooms,
    rooms: (lim?.rooms ?? []).map(roomId).sort(),
    replies: lim?.replies === true,
  };
  const got = {
    on: bool(line, [...k, "on"]),
    owner: str(line, [...k, "owner"]),
    full: bool(line, [...l, "full"]),
    areas: items(at(line.tla, [...l, "areas"]), "areas")
      .map((p) => {
        const [a, lv] = items(p, "area pair");
        return `${s(a!, "area")}=${s(lv!, "level")}`;
      })
      .sort(),
    roomLimit: bool(line, [...l, "roomLimit"]),
    rooms: strSet(at(line.tla, [...l, "rooms"]), "rooms"),
    replies: bool(line, [...l, "replies"]),
  };
  return Bun.deepEquals(want, got)
    ? null
    : `token: ${JSON.stringify({ want, got })}`;
}

// The identity's own records: its agent, app or schedule.
function identMismatch(line: TraceLine): string | null {
  const x = line.x;
  const actor = {
    kind: str(line, ["actor", "kind"]),
    id: str(line, ["actor", "id"]),
  };
  if (!Bun.deepEquals(actor, actorOf(x)))
    return `actor: ${JSON.stringify({ want: actorOf(x), got: actor })}`;
  switch (x.kind) {
    case "user":
      return null;
    case "token":
      return tokenMismatch(line, x.m, x.lim);
    case "agent": {
      const k = ["agent", agentId(x.id)];
      const want = {
        st: "live",
        mgr: name(x.m.id),
        stop: x.stop,
        room: roomId(x.room),
      };
      const got = {
        st: str(line, [...k, "st"]),
        mgr: str(line, [...k, "mgr"]),
        stop: str(line, [...k, "stop"]),
        room: str(line, [...k, "room"]),
      };
      return Bun.deepEquals(want, got)
        ? null
        : `own agent: ${JSON.stringify({ want, got })}`;
    }
    case "app": {
      const k = ["app", "p1"];
      const ownerAgent = str(line, [...k, "ownerAgent"]);
      // AppReach: the owner agent is live with the app's member as manager,
      // exactly when the spec gives the app its owner agent's reach.
      const reach =
        ownerAgent !== "none" &&
        str(line, ["agent", ownerAgent, "st"]) === "live" &&
        str(line, ["agent", ownerAgent, "mgr"]) === name(x.m.id);
      const want = {
        on: true,
        owner: name(x.m.id),
        ownerAgent: x.owner === null ? "none" : agentId(x.owner),
        target: x.target === null ? "none" : agentId(x.target),
        reach: x.ownerStop !== null,
        stop: x.ownerStop,
      };
      const got = {
        on: bool(line, [...k, "on"]),
        owner: str(line, [...k, "owner"]),
        ownerAgent,
        target: str(line, [...k, "target"]),
        reach,
        stop: reach ? str(line, ["agent", ownerAgent, "stop"]) : null,
      };
      return Bun.deepEquals(want, got)
        ? null
        : `app: ${JSON.stringify({ want, got })}`;
    }
    case "run": {
      const k = ["sched", "s1"];
      // The server's run has no maker (worldDeps): the line pins none, so
      // MakerBound's state is not in play.
      const want = {
        on: true,
        enabled: true,
        owner: name(x.m.id),
        maker: "none",
        target: x.target,
      };
      const got = {
        on: bool(line, [...k, "on"]),
        enabled: bool(line, [...k, "enabled"]),
        owner: str(line, [...k, "owner"]),
        maker: str(line, [...k, "maker"]),
        target: str(line, [...k, "target"]) !== "none",
      };
      return Bun.deepEquals(want, got)
        ? null
        : `run: ${JSON.stringify({ want, got })}`;
    }
  }
}

// The wrote pairs of a line, as "a<n>>kind:id".
function wrotePairs(line: TraceLine): string[] {
  return items(at(line.tla, ["wrote"]), "wrote").map((p) => {
    const [a, to] = items(p, "wrote pair");
    return `${s(a!, "writer")}>${s(field(to!, "kind", "to"), "kind")}:${s(field(to!, "id", "to"), "id")}`;
  });
}

// Message: the target wrote to the identity first exactly when heard
// (HeardFrom). Answer: the server's call names an open ask of the target to
// the identity's member, so the line always holds it (MayAnswer); heard is
// not read.
function heardMismatch(line: TraceLine): string | null {
  const pairs = wrotePairs(line);
  const target = agentId(line.t.id);
  if (line.step === "Answer")
    return pairs.includes(`${target}>user:${name(line.x.m.id)}`)
      ? null
      : `asked: wrote holds ${JSON.stringify(pairs)}`;
  const actor = actorOf(line.x);
  const got = pairs.includes(`${target}>${actor.kind}:${actor.id}`);
  return got === line.heard
    ? null
    : `heard: the line says ${line.heard}, wrote holds ${JSON.stringify(pairs)}`;
}

// The call's arguments as the line's args record: rooms as "r<n>", members
// as their MC.tla names, the target as b.
function argsMismatch(line: TraceLine): string | null {
  const want: Record<string, string | boolean> = {};
  for (const [k, v] of Object.entries(line.call)) {
    if (k === "step") continue;
    if (k === "room") want[k] = roomId(v as number);
    else if (k === "who" || k === "other" || k === "schedOwner")
      want[k] = name(v as number);
    else want[k] = v as string | boolean;
  }
  if (actsOnTarget(line)) want.b = agentId(line.t!.id);
  const args = at(line.tla, ["args"]);
  if (args.kind !== "record") return "args is not a record";
  const got: Record<string, string | boolean> = {};
  for (const [k, v] of Object.entries(args.fields))
    got[k] = v.kind === "bool" ? v.value : s(v, `args.${k}`);
  return Bun.deepEquals(want, got)
    ? null
    : `args: ${JSON.stringify({ want, got })}`;
}

// A hook on a schedule: schedule s1 is on, of member schedOwner, made by the
// caller's reach agent exactly when schedMaker (MayHook reads owner and
// maker). The server world holds only the identity's member and the target's
// manager, so schedOwner is one of them.
function hookSchedMismatch(line: TraceLine): string | null {
  const c = line.call;
  if (c.step !== "Hook" || c.target !== "sched") return null;
  const held = [line.x.m.id, ...(line.t ? [line.t.mgr.id] : [])];
  if (!held.includes(c.schedOwner))
    return `hook: schedOwner ${c.schedOwner} is no member of the world`;
  const maker = reachAgent(line.x);
  if (c.schedMaker && maker === null)
    return "hook: schedMaker on a caller with no reach agent";
  const k = ["sched", "s1"];
  const want = {
    on: true,
    owner: name(c.schedOwner),
    maker: c.schedMaker ? maker : "none",
  };
  const got = {
    on: bool(line, [...k, "on"]),
    owner: str(line, [...k, "owner"]),
    maker: str(line, [...k, "maker"]),
  };
  return Bun.deepEquals(want, got)
    ? null
    : `hook sched: ${JSON.stringify({ want, got })}`;
}

function mismatches(line: TraceLine): string[] {
  const out: (string | null)[] = [
    str(line, ["step"]) === line.step ? null : "step",
    bool(line, ["allowed"]) === line.allowed ? null : "allowed",
    memberMismatch(line, line.x.m),
    identMismatch(line),
    argsMismatch(line),
    hookSchedMismatch(line),
  ];
  // The server world holds the target's manager on every step.
  out.push(memberMismatch(line, line.t.mgr));
  if (actsOnTarget(line)) out.push(targetMismatch(line, line.t));
  if (line.step === "Message" || line.step === "Answer")
    out.push(heardMismatch(line));
  return out.filter((m): m is string => m !== null);
}

// A reader of TLA+ values written by printTla: strings, numbers, TRUE and
// FALSE, sets, sequences and records. The test's own, so it does not share
// a defect with the writer.
const NUM = /\d+/y;
const KEY = /[A-Za-z_][A-Za-z0-9_]*/y;
function readTla(text: string, from: number): [TlaValue, number] {
  let i = from;
  const ws = () => {
    for (;;) {
      const c = text.charCodeAt(i);
      if (c === 32 || c === 10 || c === 9 || c === 13) i++;
      else return;
    }
  };
  const value = (): TlaValue => {
    ws();
    if (text.startsWith("TRUE", i)) {
      i += 4;
      return { kind: "bool", value: true };
    }
    if (text.startsWith("FALSE", i)) {
      i += 5;
      return { kind: "bool", value: false };
    }
    if (text[i] === '"') {
      const end = text.indexOf('"', i + 1);
      const v = text.slice(i + 1, end);
      i = end + 1;
      return { kind: "string", value: v };
    }
    NUM.lastIndex = i;
    const num = NUM.exec(text);
    if (num) {
      i += num[0].length;
      return { kind: "number", value: Number(num[0]) };
    }
    const list = (close: string): TlaValue[] => {
      const out: TlaValue[] = [];
      ws();
      if (text.startsWith(close, i)) {
        i += close.length;
        return out;
      }
      for (;;) {
        out.push(value());
        ws();
        if (text.startsWith(close, i)) {
          i += close.length;
          return out;
        }
        if (text[i] !== ",") throw new Error(`expected , at ${i}`);
        i++;
      }
    };
    if (text.startsWith("<<", i)) {
      i += 2;
      return { kind: "seq", items: list(">>") };
    }
    if (text[i] === "{") {
      i++;
      return { kind: "set", items: list("}") };
    }
    if (text[i] === "[") {
      i++;
      const fields: Record<string, TlaValue> = {};
      // The empty record: a function on the empty set.
      const empty = /^\s*\w+\s*\\in\s*\{\s*\}\s*\|->\s*TRUE\s*\]/.exec(
        text.slice(i, i + 40),
      );
      if (empty) {
        i += empty[0].length;
        return { kind: "record", fields };
      }
      for (;;) {
        ws();
        KEY.lastIndex = i;
        const key = KEY.exec(text);
        if (!key) throw new Error(`expected a field name at ${i}`);
        i += key[0].length;
        ws();
        if (!text.startsWith("|->", i)) throw new Error(`expected |-> at ${i}`);
        i += 3;
        fields[key[0]] = value();
        ws();
        if (text[i] === "]") {
          i++;
          return { kind: "record", fields };
        }
        if (text[i] !== ",") throw new Error(`expected , at ${i}`);
        i++;
      }
    }
    throw new Error(`no TLA+ value at ${i}: ${text.slice(i, i + 20)}`);
  };
  const v = value();
  return [v, i];
}

// The value of `name == ..` in a module.
function readDef(text: string, name: string): TlaValue {
  const m = new RegExp(`^${name} ==`, "m").exec(text);
  if (!m) throw new Error(`no ${name} in the module`);
  return readTla(text, m.index + m[0].length)[0];
}

// The server loads the policy at boot, off the request path; this process
// loads it here, so no test body pays the one-time load.
beforeAll(() => {
  expect(bootPolicy()).toBeNull();
});

describe("the trace lines", () => {
  // Planned at the first test, so a throw fails each test, not the file.
  let plan: PlannedLine[] | undefined;
  const planned = () => (plan ??= planLines(TRACE_SEED, TRACE_CASES));
  // The server answers each line once: a step's test answers its own lines,
  // and the tests after it read them.
  const answered = new WeakMap<PlannedLine, TraceLine>();
  const answer = (p: PlannedLine): TraceLine => {
    let l = answered.get(p);
    if (!l) {
      l = answerLine(p);
      answered.set(p, l);
    }
    return l;
  };
  // Every line's step is a traced one, so the tests after the per-step
  // tests read answers that are already made.
  const all = () => planned().map(answer);

  it.each(TRACED)("reach both answers on %s", (step) => {
    let allowed = 0;
    let refused = 0;
    for (const p of planned())
      if (p.step === step) {
        if (answer(p).allowed) allowed++;
        else refused++;
      }
    expect({ allowed: allowed >= 20, refused: refused >= 20 }).toEqual({
      allowed: true,
      refused: true,
    });
  });

  it("hold only traced steps", () => {
    const traced = new Set<string>(TRACED);
    const untraced = new Set(
      planned()
        .map((p) => p.step)
        .filter((step) => !traced.has(step)),
    );
    expect([...untraced]).toEqual([]);
  });

  it("cover every identity kind, token preset and pack", () => {
    const kinds = new Set<string>();
    const tokens = new Set<string>();
    const packs = new Set<string>();
    let appReach = 0;
    let appNoReach = 0;
    let runTarget = 0;
    let runNone = 0;
    for (const l of planned()) {
      kinds.add(l.x.kind);
      for (const m of [l.x.m, l.t.mgr]) if (m) packs.add(packName(m));
      // A preset by its areas and axes; workRoom's one room varies.
      if (l.x.kind === "token")
        tokens.add(
          JSON.stringify(
            l.x.lim === null
              ? "full"
              : [l.x.lim.areas, !!l.x.lim.rooms, l.x.lim.replies === true],
          ),
        );
      if (l.x.kind === "app") {
        if (l.x.ownerStop !== null) appReach++;
        else appNoReach++;
      }
      if (l.x.kind === "run") {
        if (l.x.target) runTarget++;
        else runNone++;
      }
    }
    expect({
      kinds: [...kinds].sort(),
      // The seven TokenLimit presets of Authority.tla.
      tokenPresets: tokens.size,
      packs: [...packs].sort(),
      app: appReach >= 20 && appNoReach >= 20,
      run: runTarget >= 20 && runNone >= 20,
    }).toEqual({
      kinds: ["agent", "app", "run", "token", "user"],
      tokenPresets: 7,
      packs: ["none", "readOnly", "work", "workWeb"],
      app: true,
      run: true,
    });
  });

  it("reach both answers on the arms the model narrows or widens", () => {
    // Each bucket is a server arm that the model's guard of the step must
    // match: both answers must occur, so TLC compares both sides.
    const buckets: Record<string, { allowed: number; refused: number }> = {
      // Memory of another member: the office-owner arm (writesMember).
      memoryOtherMember: { allowed: 0, refused: 0 },
      // A run files a task: its board room (runBoardRoomId).
      runTask: { allowed: 0, refused: 0 },
      // A hook on a schedule by a cron-own-only caller (an ordinary agent,
      // or an app with an ordinary owner agent), made by its reach agent:
      // cronjobOwnerOrOfficeOwner's own-only arm.
      ownOnlyHookOwnJob: { allowed: 0, refused: 0 },
      // The same caller on a job its reach agent did not make.
      ownOnlyHookOtherJob: { allowed: 0, refused: 0 },
      // A schedule by an app whose owner agent is below Standard
      // (ownScheduleLimits reads the reach agent).
      appBelowStandardSchedule: { allowed: 0, refused: 0 },
    };
    const count = (key: string, l: TraceLine) => {
      if (l.allowed) buckets[key]!.allowed++;
      else buckets[key]!.refused++;
    };
    for (const l of all()) {
      const c = l.call;
      if (c.step === "Memory" && c.scope === "member" && c.who !== l.x.m.id)
        count("memoryOtherMember", l);
      if (c.step === "Task" && l.x.kind === "run") count("runTask", l);
      if (
        c.step === "Hook" &&
        c.target === "sched" &&
        cronOwnOnly(tsIdentity(l.x))
      )
        count(c.schedMaker ? "ownOnlyHookOwnJob" : "ownOnlyHookOtherJob", l);
      if (
        c.step === "Schedule" &&
        l.x.kind === "app" &&
        l.x.ownerStop !== null &&
        belowStandard(l.x.ownerStop)
      )
        count("appBelowStandardSchedule", l);
    }
    // A bucket whose arm refuses every case by rule needs only lines: an
    // own-only caller never reaches a job its agent did not make, and an app
    // whose owner agent is below Standard makes no schedule (if the server
    // lets one through, TLC finds it against the model).
    const alwaysRefused = new Set([
      "ownOnlyHookOtherJob",
      "appBelowStandardSchedule",
    ]);
    const thin = Object.entries(buckets).filter(([k, n]) =>
      alwaysRefused.has(k)
        ? n.allowed + n.refused < 10
        : n.allowed < 5 || n.refused < 5,
    );
    expect(thin).toEqual([]);
  });

  it("carry the server's answer", () => {
    // Every fifth line of each step: answerLine asked the server once
    // already, and a second call of every line costs as much again.
    const nth: Record<string, number> = {};
    const sample = all().filter(
      (l) => (nth[l.step] = (nth[l.step] ?? -1) + 1) % 5 === 0,
    );
    expect(sample.length).toBeGreaterThan(all().length / 6);
    const wrong = sample
      .filter((l) => serverAllows(l.x, l.t, l.call, l.heard) !== l.allowed)
      .slice(0, 3);
    expect(wrong).toEqual([]);
  });

  it("put in the TLA+ state the office the server was asked about", () => {
    const bad: { step: string; why: string[] }[] = [];
    for (const l of all()) {
      const why = mismatches(l);
      if (why.length > 0) bad.push({ step: l.step, why });
    }
    expect({ count: bad.length, first: bad.slice(0, 3) }).toEqual({
      count: 0,
      first: [],
    });
  });

  it("are the same for a seed, and differ for another", () => {
    // The count is of cases, each a few lines.
    // The plan: the server's answer is a function of a planned line.
    const again = planLines(TRACE_SEED, 200);
    expect(again.length).toBeGreaterThan(200);
    expect(again).toEqual(planned().slice(0, again.length));
    expect(planLines(TRACE_SEED + 1, 200)).not.toEqual(again);
  });

  it("are what traceLines gives check.sh", () => {
    // A few cases: these tests answer the plan themselves, and traceLines
    // must give the same lines.
    const head = traceLines(TRACE_SEED, 20);
    expect(head.length).toBeGreaterThan(20);
    expect(head).toEqual(all().slice(0, head.length));
  });

  it("all go into TraceLines.tla, in order", () => {
    const lines = all();
    const text = tlaModule(lines);
    expect(text).toMatch(/^-+ MODULE TraceLines -+$/m);
    const states = items(readDef(text, "States"), "States");
    const rows = items(readDef(text, "Lines"), "Lines");
    expect(rows.length).toBe(lines.length);
    // Row k with its office States[state] is the line's record.
    const bad: number[] = [];
    rows.forEach((row, k) => {
      if (row.kind !== "record") throw new Error(`row ${k} is not a record`);
      const { state, ...call } = row.fields;
      if (state?.kind !== "number") throw new Error(`row ${k} has no state`);
      const office = states[state.value - 1];
      if (office?.kind !== "record")
        throw new Error(`row ${k} names no office`);
      const got = { kind: "record", fields: { ...call, ...office.fields } };
      if (!Bun.deepEquals(got, lines[k]!.tla)) bad.push(k);
    });
    expect({ count: bad.length, first: bad.slice(0, 5) }).toEqual({
      count: 0,
      first: [],
    });
  });
});

describe("printTla", () => {
  const parse = (v: TlaValue) =>
    parseConformanceBlock(`${BEGIN}\nA == ${printTla(v)}\n${END}\n`).get("A");

  it("writes what the parser reads back", () => {
    const v: TlaValue = {
      kind: "set",
      items: [
        {
          kind: "seq",
          items: [
            { kind: "string", value: "a1" },
            { kind: "number", value: 3 },
          ],
        },
        { kind: "seq", items: [] },
        { kind: "set", items: [] },
      ],
    };
    expect(parse(v)).toEqual(v);
  });

  it("writes booleans and records in TLA+ syntax", () => {
    const text = printTla({
      kind: "record",
      fields: {
        on: { kind: "bool", value: true },
        off: { kind: "bool", value: false },
        id: { kind: "string", value: "o" },
        sub: { kind: "record", fields: { n: { kind: "number", value: 2 } } },
        none: { kind: "record", fields: {} },
      },
    });
    expect(readTla(text, 0)[0]).toEqual({
      kind: "record",
      fields: {
        on: { kind: "bool", value: true },
        off: { kind: "bool", value: false },
        id: { kind: "string", value: "o" },
        sub: { kind: "record", fields: { n: { kind: "number", value: 2 } } },
        none: { kind: "record", fields: {} },
      },
    });
    expect(text.replace(/\s+/g, "")).toBe(
      '[on|->TRUE,off|->FALSE,id|->"o",sub|->[n|->2],none|->[x\\in{}|->TRUE]]',
    );
  });
});
