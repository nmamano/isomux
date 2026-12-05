// The trace of the authority model: calls of the server's checks, each
// written as one TLA+ line that Trace.tla compares with the model's guard
// (formal/authority/README.md, "Keep it honest").
//
//   bun formal/authority/trace.ts <out.tla> [seed] [cases]
//
// Each case is an office on MC.tla's names, described once as specs
// (guard-calls.ts). The server's answer comes from those specs through
// serverAllows; the TLA+ state of the line comes from the same specs
// through tlaState. The model's fields that the server world does not hold
// are pinned to the value that matches it (tlaState says which).

import {
  AGENT_ACCESS_STOPS,
  type AgentAccess,
} from "../../shared/agent-access.ts";
import {
  API_TOKEN_PRESETS,
  type ApiTokenAreaLevels,
} from "../../shared/api-token-limits.ts";
import { MEMBER_PACK_PRESETS, type MemberPack } from "../../shared/pack-fit.ts";
import {
  reachAgentOf,
  rng,
  serverAllows,
  type IdentSpec,
  type MemberSpec,
  type StepCall,
  type StepName,
  type TargetSpec,
  type TokenLimitsSpec,
} from "../guard-calls.ts";
import { printTla, type TlaValue } from "../tla-literal.ts";

export const TRACE_SEED = 1;
export const TRACE_CASES = 1000;

// A line before the server's answer: the call and the office it asks about.
export interface PlannedLine {
  step: StepName;
  // The specs the server world and the TLA+ state are both built from.
  x: IdentSpec;
  t: TargetSpec;
  call: StepCall;
  heard: boolean;
  // The state alone (tlaState). The lines of a case that see the same office
  // share one object, so tlaModule prints each office once.
  state: TlaValue;
}

export interface TraceLine extends PlannedLine {
  // The server's answer.
  allowed: boolean;
  // The line as Trace.tla reads it: a record with fields step, actor, args,
  // allowed, and the state: member, agent, token, app, sched and wrote.
  tla: TlaValue;
}

// ---------------------------------------------------------------------------
// The office: MC.tla's members, rooms and agents
// ---------------------------------------------------------------------------

// Member ids 1, 2 and 3 are MC.tla's o (an owner), m (a member with no pack)
// and p (a member with a pack); n is the slot for a new member, off.
const MEMBER_NAMES = ["o", "m", "p"] as const;
const memberName = (id: number): string => {
  const name = MEMBER_NAMES[id - 1];
  if (!name) throw new Error(`no member ${id}`);
  return name;
};
const TRACE_ROOMS = [1, 2];
const AGENT_IDS = [1, 2, 3, 4, 5];

// The packs of the model (Authority.tla PackAreas, PackCeiling) as the
// server stores them.
const PACKS: Record<string, MemberPack> = {
  readOnly: MEMBER_PACK_PRESETS.readOnly,
  work: MEMBER_PACK_PRESETS.workWithAgents,
  workWeb: { ...MEMBER_PACK_PRESETS.workWithAgents, agentCeiling: "web" },
};
const packName = (pack: MemberPack | undefined): string => {
  if (!pack) return "none";
  const name = Object.keys(PACKS).find((k) => PACKS[k] === pack);
  if (!name) throw new Error("not a pack of the model");
  return name;
};

// The token limits of the model (Authority.tla TokenLimit) as the server
// stores them. null: full access.
const without = (
  areas: ApiTokenAreaLevels,
  drop: string[],
  add: ApiTokenAreaLevels,
): ApiTokenAreaLevels => ({
  ...Object.fromEntries(
    Object.entries(areas).filter(([a]) => !drop.includes(a)),
  ),
  ...add,
});
const TALK = API_TOKEN_PRESETS.talkToAgents.areas;
const TOKENS: Record<string, TokenLimitsSpec | null> = {
  full: null,
  readOnly: { areas: API_TOKEN_PRESETS.readOnly.areas },
  talk: { areas: TALK },
  replies: { areas: API_TOKEN_PRESETS.repliesOnly.areas, replies: true },
  // No areas axis: write in every area.
  repliesAll: { replies: true },
  repliesAgents: {
    areas: without(TALK, ["tasks", "asks"], { tasks: "write", asks: "write" }),
    replies: true,
  },
  // The room of workRoom: Gen.ident picks one per line.
  workRoom: {
    areas: without(TALK, ["agentManagement", "tasks", "asks"], {
      agentManagement: "write",
      tasks: "write",
      asks: "write",
    }),
    rooms: [1],
  },
};

// ---------------------------------------------------------------------------
// The generator
// ---------------------------------------------------------------------------

class Gen {
  private r: () => number;
  constructor(seed: number) {
    this.r = rng(seed);
  }
  chance(p: number): boolean {
    return this.r() < p;
  }
  int(lo: number, hi: number): number {
    return lo + Math.floor(this.r() * (hi - lo + 1));
  }
  pick<T>(xs: readonly T[]): T {
    return xs[this.int(0, xs.length - 1)];
  }
  subset(xs: readonly number[]): number[] {
    return xs.filter(() => this.chance(0.5));
  }
  // The three members of a case.
  members(): MemberSpec[] {
    return [1, 2, 3].map((id) => ({
      id,
      owner: id === 1,
      ...(id === 3 ? { pack: PACKS[this.pick(Object.keys(PACKS))] } : {}),
      rooms: this.subset(TRACE_ROOMS),
      os: id === 1 ? 0 : this.pick([0, 0, 1, 2]),
    }));
  }
  ident(ms: MemberSpec[]): IdentSpec {
    const m = this.pick(ms);
    switch (this.int(0, 4)) {
      case 0:
        return { kind: "user", m };
      case 1: {
        const lim = TOKENS[this.pick(Object.keys(TOKENS))]!;
        return {
          kind: "token",
          m,
          lim: lim?.rooms ? { ...lim, rooms: [this.pick(TRACE_ROOMS)] } : lim,
        };
      }
      case 2:
        return {
          kind: "agent",
          m,
          id: this.int(1, 4),
          stop: this.pick(AGENT_ACCESS_STOPS),
          room: this.pick(TRACE_ROOMS),
        };
      case 3: {
        const live = this.chance(0.6);
        const owner = live || this.chance(0.5) ? this.int(1, 4) : null;
        return {
          kind: "app",
          m,
          owner,
          ownerStop: live ? this.pick(AGENT_ACCESS_STOPS) : null,
          target: this.chance(0.3)
            ? null
            : owner !== null && this.chance(0.5)
              ? owner
              : this.int(1, 5),
        };
      }
      default:
        return { kind: "run", m, target: this.chance(0.5) };
    }
  }
  // A target agent: the identity's own agent, an app's owner agent, an
  // app's default target, or another, managed by the identity's member or
  // by another member.
  target(x: IdentSpec, ms: MemberSpec[]): TargetSpec {
    if (x.kind === "agent" && this.chance(0.1))
      return { id: x.id, stop: x.stop, room: x.room, mgr: x.m, spawner: null };
    if (
      x.kind === "app" &&
      x.owner !== null &&
      x.ownerStop !== null &&
      this.chance(0.3)
    )
      return {
        id: x.owner,
        stop: x.ownerStop,
        room: 1,
        mgr: x.m,
        spawner: null,
      };
    const preferred =
      x.kind === "app" &&
      x.target !== null &&
      x.target !== x.owner &&
      this.chance(0.4)
        ? x.target
        : null;
    const mgr = this.chance(0.5) ? x.m : ms[x.m.id === 3 ? 0 : x.m.id];
    const taken = x.kind === "agent" ? x.id : x.kind === "app" ? x.owner : null;
    let id = preferred ?? this.int(1, 5);
    if (id === taken) id = taken === 5 ? 1 : taken + 1;
    return {
      id,
      stop: this.pick(AGENT_ACCESS_STOPS),
      room: this.pick(TRACE_ROOMS),
      mgr,
      spawner: x.kind === "agent" && this.chance(0.4) ? x.id : null,
    };
  }
}

// ---------------------------------------------------------------------------
// TLA+ values
// ---------------------------------------------------------------------------

const s = (value: string): TlaValue => ({ kind: "string", value });
const b = (value: boolean): TlaValue => ({ kind: "bool", value });
const rec = (fields: Record<string, TlaValue>): TlaValue => ({
  kind: "record",
  fields,
});
const set = (items: TlaValue[]): TlaValue => ({ kind: "set", items });
const seq = (items: TlaValue[]): TlaValue => ({ kind: "seq", items });
const NONE = s("none");
const roomName = (n: number): TlaValue => s(`r${n}`);
const agentName = (n: number): string => `a${n}`;
const osName = (os: number): string => (os === 0 ? "office" : `os${os}`);

// Authority.tla's limits record (FullLimits, AreaLimits): no areas axis is
// full access.
const limRec = (lim: TokenLimitsSpec | null): TlaValue =>
  rec({
    full: b(!lim?.areas),
    areas: set(
      Object.entries(lim?.areas ?? {}).map(([area, level]) =>
        seq([s(area), s(level)]),
      ),
    ),
    roomLimit: b(!!lim?.rooms),
    rooms: set((lim?.rooms ?? []).map(roomName)),
    replies: b(lim?.replies === true),
  });

const memberRec = (m: MemberSpec): TlaValue =>
  rec({
    on: b(true),
    signedIn: b(true),
    role: s(m.owner ? "owner" : "member"),
    rooms: set(m.rooms.map(roomName)),
    pack: s(packName(m.pack)),
    // Pinned: not a guard input.
    hadShell: b(false),
    os: s(osName(m.os)),
  });

// A member no spec of the case names: the guards of the line do not read it.
const restMember = (id: number): TlaValue =>
  memberRec({
    id,
    owner: id === 1,
    ...(id === 3 ? { pack: PACKS.work } : {}),
    rooms: [],
    os: 0,
  });

const agentRec = (
  st: "free" | "live" | "killed",
  a?: {
    mgr: MemberSpec;
    stop: AgentAccess;
    room: number;
    spawner: number | null;
  },
): TlaValue =>
  rec({
    st: s(st),
    mgr: a ? s(memberName(a.mgr.id)) : NONE,
    stop: s(a?.stop ?? "chat"),
    room: a ? roomName(a.room) : NONE,
    spawner: a?.spawner != null ? s(agentName(a.spawner)) : NONE,
    ctx: set([]),
  });

export function actorOf(x: IdentSpec): TlaValue {
  switch (x.kind) {
    case "user":
      return rec({ kind: s("user"), id: s(memberName(x.m.id)) });
    case "token":
      return rec({ kind: s("token"), id: s("t1") });
    case "agent":
      return rec({ kind: s("agent"), id: s(agentName(x.id)) });
    case "app":
      return rec({ kind: s("app"), id: s("p1") });
    case "run":
      return rec({ kind: s("run"), id: s("s1") });
  }
}

// Whether t is an agent the identity's world already holds live: its own
// agent, or an app's owner agent (worldDeps keeps that record).
const ownAgent = (x: IdentSpec, t: TargetSpec): boolean =>
  (x.kind === "agent" && x.id === t.id) ||
  (x.kind === "app" && x.ownerStop !== null && x.owner === t.id);

// The world a line's server call reads, as tlaState takes it.
interface StateOpts {
  killed: boolean;
  heard: boolean;
  targetAgent: boolean;
  asked: boolean;
  // A hook on schedule s1: its owner, and the agent that made it.
  hookSched?: { owner: number; maker: number | null };
}

// The model's state for the server world worldDeps(x, t, {killed, heard})
// builds: the same agents, live or killed, the same members, the token, app
// or schedule of the identity, and `wrote` for heard. Pinned (no world
// field): every member of the case is on and signed in, the token, app and
// schedule of the identity are on, a schedule has no maker and is enabled.
export function tlaState(
  x: IdentSpec,
  t: TargetSpec,
  opts: StateOpts,
): TlaValue {
  const members: Record<string, TlaValue> = {};
  for (const id of [1, 2, 3]) members[memberName(id)] = restMember(id);
  members[memberName(x.m.id)] = memberRec(x.m);
  members[memberName(t.mgr.id)] = memberRec(t.mgr);
  members.n = rec({
    on: b(false),
    signedIn: b(false),
    role: s("member"),
    rooms: set([]),
    pack: NONE,
    hadShell: b(false),
    os: s("office"),
  });

  const agents: Record<string, TlaValue> = {};
  for (const id of AGENT_IDS) agents[agentName(id)] = agentRec("free");
  if (x.kind === "agent")
    agents[agentName(x.id)] = agentRec("live", {
      mgr: x.m,
      stop: x.stop,
      room: x.room,
      spawner: null,
    });
  if (x.kind === "app" && x.owner !== null && x.ownerStop !== null)
    agents[agentName(x.owner)] = agentRec("live", {
      mgr: x.m,
      stop: x.ownerStop,
      room: 1,
      spawner: null,
    });
  if (opts.targetAgent) {
    if (opts.killed) agents[agentName(t.id)] = agentRec("killed", t);
    else if (!ownAgent(x, t)) agents[agentName(t.id)] = agentRec("live", t);
  }

  const root = s(memberName(x.m.id));
  const token =
    x.kind === "token"
      ? rec({ on: b(true), owner: root, lim: limRec(x.lim) })
      : rec({ on: b(false), owner: NONE, lim: limRec(null) });
  const app =
    x.kind === "app"
      ? rec({
          on: b(true),
          owner: root,
          ownerAgent: x.owner === null ? NONE : s(agentName(x.owner)),
          target: x.target === null ? NONE : s(agentName(x.target)),
        })
      : rec({ on: b(false), owner: NONE, ownerAgent: NONE, target: NONE });
  const hs = opts.hookSched;
  const sched =
    hs && x.kind !== "run"
      ? rec({
          on: b(true),
          owner: s(memberName(hs.owner)),
          maker: hs.maker === null ? NONE : s(agentName(hs.maker)),
          // Pinned: not a guard input of a hook.
          target: NONE,
          enabled: b(true),
        })
      : x.kind === "run"
        ? rec({
            on: b(true),
            owner: root,
            maker: NONE,
            target: x.target ? s(agentName(t.id)) : NONE,
            enabled: b(true),
          })
        : rec({
            on: b(false),
            owner: NONE,
            maker: NONE,
            target: NONE,
            enabled: b(false),
          });
  // heard: t wrote to the identity first. asked: t opened an ask to the
  // identity's member, which the server's answer call names (askId k1).
  const wrote = [
    ...(opts.heard ? [seq([s(agentName(t.id)), actorOf(x)])] : []),
    ...(opts.asked
      ? [seq([s(agentName(t.id)), rec({ kind: s("user"), id: root })])]
      : []),
  ];
  return rec({
    member: rec(members),
    agent: rec(agents),
    token: rec({ t1: token }),
    app: rec({ p1: app }),
    sched: rec({ s1: sched }),
    wrote: set(wrote),
  });
}

// The steps that act on a target agent: their args hold it as b.
const TARGET_STEPS: ReadonlySet<StepName> = new Set([
  "Kill",
  "SetAccess",
  "SetManager",
  "Message",
  "InstrAgent",
  "Revive",
  "Answer",
]);

// Whether the call acts on the target agent: a target step, a schedule that
// messages it, or a hook on it.
const actsOnTarget = (call: StepCall): boolean =>
  TARGET_STEPS.has(call.step) ||
  (call.step === "Schedule" && call.target) ||
  (call.step === "Hook" && call.target === "agent");

// The model's arguments of a call: its fields, rooms as "r<n>", members as
// their names, and the target agent as b on a step that acts on one.
function tlaArgs(t: TargetSpec, call: StepCall): TlaValue {
  const f: Record<string, TlaValue> = {};
  for (const [k, v] of Object.entries(call)) {
    if (k === "step") continue;
    if (k === "room") f[k] = roomName(v as number);
    else if (k === "who" || k === "other" || k === "schedOwner")
      f[k] = s(memberName(v as number));
    else if (typeof v === "boolean") f[k] = b(v);
    else f[k] = s(v as string);
  }
  if (actsOnTarget(call)) f.b = s(agentName(t.id));
  return rec(f);
}

// The world each step's server call reads (serverAllows): Spawn has no
// target agent, Revive a killed one that wrote nothing.
const stateOpts = (
  x: IdentSpec,
  call: StepCall,
  heard: boolean,
): StateOpts => ({
  killed: call.step === "Revive",
  heard: call.step === "Revive" ? false : heard,
  targetAgent: call.step !== "Spawn",
  asked: call.step === "Answer",
  ...(call.step === "Hook" && call.target === "sched"
    ? {
        hookSched: {
          owner: call.schedOwner,
          maker: call.schedMaker ? reachAgentOf(x) : null,
        },
      }
    : {}),
});

// The line with the server's answer. The server call is most of the cost
// of a trace (a Cedar decision per distinct request), so a caller that needs
// some steps only answers those.
export function answerLine(p: PlannedLine): TraceLine {
  const { x, t, call, heard, state } = p;
  const allowed = serverAllows(x, t, call, heard);
  return {
    ...p,
    allowed,
    tla: rec({
      step: s(call.step),
      actor: actorOf(x),
      args: tlaArgs(t, call),
      allowed: b(allowed),
      ...(state.kind === "record" ? state.fields : {}),
    }),
  };
}

export function traceLines(seed: number, cases: number): TraceLine[] {
  return planLines(seed, cases).map(answerLine);
}

// The lines of a trace, without the server's answers.
export function planLines(seed: number, cases: number): PlannedLine[] {
  const g = new Gen(seed);
  const out: PlannedLine[] = [];
  for (let k = 0; k < cases; k++) {
    const ms = g.members();
    const x = g.ident(ms);
    const t = g.target(x, ms);
    const heard = g.chance(0.3);
    const other = t.mgr.id;
    const calls: StepCall[] = [
      {
        step: "Spawn",
        room: g.pick(TRACE_ROOMS),
        stop: g.pick(AGENT_ACCESS_STOPS),
      },
      { step: "Kill" },
      { step: "SetAccess", stop: g.pick(AGENT_ACCESS_STOPS) },
      { step: "SetManager" },
      { step: "Message" },
      { step: "InstrAgent" },
      { step: "Revive", room: g.pick(TRACE_ROOMS) },
      { step: "Answer" },
      { step: "InstrMember", who: g.pick([x.m.id, other]) },
      { step: "InstrOffice" },
      { step: "InstrRoom", room: g.pick(TRACE_ROOMS) },
      {
        step: "Notes",
        scope: g.pick(["all", "room", "member"] as const),
        who: g.pick([x.m.id, other]),
      },
      {
        step: "Memory",
        scope: g.pick(["all", "room", "member"] as const),
        room: g.pick(TRACE_ROOMS),
        who: g.pick([x.m.id, other]),
      },
      {
        step: "Task",
        scope: g.chance(0.3) ? "all" : "room",
        room: g.pick(TRACE_ROOMS),
      },
      { step: "Chat", room: g.pick(TRACE_ROOMS) },
      { step: "Schedule", target: g.chance(0.5) },
      // A run's s1 is its own schedule: its member's, made by no agent.
      x.kind === "run"
        ? {
            step: "Hook",
            target: g.chance(0.5) ? "agent" : "sched",
            schedOwner: x.m.id,
            schedMaker: false,
          }
        : {
            step: "Hook",
            target: g.chance(0.5) ? "agent" : "sched",
            schedOwner: g.pick([x.m.id, other]),
            schedMaker: reachAgentOf(x) !== null && g.chance(0.5),
          },
      { step: "RegisterApp" },
      {
        step: "CreateMember",
        role: g.chance(0.5) ? "member" : "owner",
        packed: g.chance(0.5),
      },
      { step: "OwnerBrowser", other },
    ];
    // One state per distinct opts of the case: x, t and heard are the
    // case's, so equal opts are the same office.
    const worlds = new Map<string, TlaValue>();
    for (const call of calls) {
      // An agent that is live cannot be revived: worldDeps would hold it
      // both live and killed, which is no state of the model.
      if (call.step === "Revive" && ownAgent(x, t)) continue;
      const opts = stateOpts(x, call, heard);
      const key = JSON.stringify(opts);
      let state = worlds.get(key);
      if (!state) {
        state = tlaState(x, t, opts);
        worlds.set(key, state);
      }
      out.push({ step: call.step, x, t, call, heard, state });
    }
  }
  return out;
}

// The module TraceLines.tla. Many lines share an office, so each office is
// written once, in States, and a line names it by its index:
// Lines == <<[step, actor, args, allowed, state |-> k], ..>>. A state object
// is printed once (the lines of a case share it); equal text across cases is
// one office too.
export function tlaModule(lines: readonly TraceLine[]): string {
  const states: string[] = [];
  const index = new Map<string, number>();
  const printed = new Map<TlaValue, number>();
  const rows = lines.map((l) => {
    if (l.tla.kind !== "record" || l.state.kind !== "record")
      throw new Error("a line is a record");
    let k = printed.get(l.state);
    if (k === undefined) {
      const text = printTla(l.state);
      k = index.get(text);
      if (k === undefined) {
        states.push(text);
        k = states.length;
        index.set(text, k);
      }
      printed.set(l.state, k);
    }
    const call: Record<string, TlaValue> = {};
    for (const [f, v] of Object.entries(l.tla.fields))
      if (!Object.hasOwn(l.state.fields, f)) call[f] = v;
    return printTla(rec({ ...call, state: { kind: "number", value: k } }));
  });
  return [
    "---------------------------- MODULE TraceLines ----------------------------",
    "\\* Written by formal/authority/trace.ts. Do not edit.",
    `States == <<\n${states.join(",\n")}\n>>`,
    `Lines == <<\n${rows.join(",\n")}\n>>`,
    "=============================================================================",
    "",
  ].join("\n");
}

if (import.meta.main) {
  const [out, seed, cases] = process.argv.slice(2);
  if (!out) throw new Error("usage: bun formal/authority/trace.ts <out.tla>");
  const lines = traceLines(
    seed ? Number(seed) : TRACE_SEED,
    cases ? Number(cases) : TRACE_CASES,
  );
  await Bun.write(out, tlaModule(lines));
}
