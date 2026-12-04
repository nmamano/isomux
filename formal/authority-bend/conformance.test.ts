// The link between the access decision core in Bend 2 (core.bend, built to
// core.mjs) and the server it copies. LAWS.bend proves laws about the Bend
// functions; they say something about the server only while each Bend
// function gives the same answer as its server twin: TypeScript, or for the
// token areas and the pack fit the policy core's Cedar rules (decide). A rule
// that changes in the server fails here until core.bend copies it
// (README.md).

import { describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// @ts-expect-error: compiler output, with no type declarations.
import core from "./core.mjs";
import {
  AGENT_ACCESS_STOPS,
  belowStandard,
  grantAt,
  stopHasFolder,
  stopHasPack,
  stopIncludes,
  type AgentAccess,
} from "../../shared/agent-access.ts";
import {
  API_TOKEN_AREAS,
  intersectAreas,
  writesEqualFullAccess,
  type ApiTokenAccess,
  type ApiTokenArea,
  type ApiTokenAreaLevels,
  type ApiTokenLimits,
} from "../../shared/api-token-limits.ts";
import {
  MEMBER_CEILING_STOPS,
  managerRoomsOf,
  packCountsForRule,
  type FitTarget,
  type MemberPack,
  type PackSender,
} from "../../shared/pack-fit.ts";
import {
  AGENT_CAPABILITIES,
  API_CAPABILITIES,
  APP_CAPABILITIES,
  APP_NEVER_INHERITED,
  PRIVILEGED_AGENT_CAPABILITIES,
  RUN_CAPABILITIES,
  USER_CAPABILITIES,
  agentCapabilities,
  appCapabilities,
  identityHasCapability,
  type Capability,
  type Identity,
} from "../../server/identity/index.ts";
import { withMemberPack } from "../../server/identity/member-pack.ts";
import {
  agentStopRefusal,
  identityFitsAgent,
  packSenderOf,
  writesAsData,
} from "../../server/identity/agent-fit.ts";
import type { UserRecord } from "../../shared/types.ts";
import { API_ROUTES } from "../../server/routes/table.ts";
import { authorizeRoute } from "../../server/routes/executor.ts";
import { buildProductionGuardDeps } from "../../server/identity/guard-deps.ts";
import type { GuardDeps } from "../../server/identity/guards.ts";
import { decide } from "../../server/policy/core.ts";
import {
  fitRequest,
  routeRequest,
  senderFacts,
  targetFacts,
} from "../../server/policy/facts.ts";

// The token-area rule (server/policy/rules/route.cedar) for one route.
// Core.area is the area rule alone: a guard that a replies-only token may
// not pass (memory) adds its own conjunct, so the switch is left out here.
function areaAllowed(
  limits: ApiTokenLimits | undefined,
  area: ApiTokenArea,
  needed: ApiTokenAccess,
): boolean {
  const areasOnly = limits?.repliesOnly
    ? { ...limits, repliesOnly: undefined }
    : limits;
  return decide(routeRequest("route.area", areasOnly, { area, level: needed }))
    .allow;
}

// The pack fit (server/policy/rules/fit.cedar) of a sender with a pack that
// counts, to a live agent other than itself.
function fitsPack(sender: PackSender, target: FitTarget): boolean {
  return decide(
    fitRequest("agent.fit", senderFacts(sender), targetFacts(target), {
      self: false,
      reply: false,
      heardFrom: false,
    }),
  ).allow;
}

// A Bend value as core.mjs passes it: a constructor is {$: name, ...fields}.
type B = { $: string; [field: string]: unknown };
type Fn = (...args: unknown[]) => unknown;
const bend = core as unknown as Record<string, Fn>;
const call = (name: string, ...args: unknown[]): unknown => {
  const fn = bend[name];
  if (!fn) throw new Error(`core.mjs has no def ${name}`);
  return fn(...args);
};
// A Bend Bool result is a JS boolean.
const callBool = (name: string, ...args: unknown[]): boolean => {
  const out = call(name, ...args);
  if (typeof out !== "boolean")
    throw new Error(`${name} gave ${JSON.stringify(out)}, not a boolean`);
  return out;
};

const here = import.meta.dir;
const BEND_SOURCE = readFileSync(join(here, "core.bend"), "utf8");

// ---------------------------------------------------------------------------
// Bend values from TypeScript values
// ---------------------------------------------------------------------------

const con = (name: string, fields: Record<string, unknown> = {}): B => ({
  $: name,
  ...fields,
});
// A Bool is a JS boolean both ways. core.mjs does not check its input: a
// {$: "False"} object is truthy and reads as True, with no error.
const bool = (b: boolean): boolean => b;
const list = (xs: readonly number[]): B =>
  xs.reduceRight<B>((tail, head) => con("Con", { head, tail }), con("Nil"));
const fromList = (x: unknown): number[] => {
  const out: number[] = [];
  let cur = x as B;
  while (cur.$ === "Con") {
    out.push(cur.head as number);
    cur = cur.tail as B;
  }
  if (cur.$ !== "Nil") throw new Error(`not a list: ${JSON.stringify(x)}`);
  return out;
};
const some = (value: unknown): B => con("Some", { value });
const none = (): B => con("None");

const STOP_CON: Record<AgentAccess, string> = {
  chat: "SChat",
  office: "SOffice",
  folder: "SFolder",
  web: "SWeb",
  standard: "SStandard",
  privileged: "SPrivileged",
};
const stop = (s: AgentAccess): B => con(STOP_CON[s]);
const stopFromBend = (x: unknown): AgentAccess => {
  const name = (x as B).$;
  const found = AGENT_ACCESS_STOPS.find((s) => STOP_CON[s] === name);
  if (!found) throw new Error(`not a stop: ${name}`);
  return found;
};

const level = (l: ApiTokenAccess | undefined): B =>
  con(l === "write" ? "LWrite" : l === "read" ? "LRead" : "LNone");
const areas = (levels: ApiTokenAreaLevels | undefined): B =>
  con(
    "Areas",
    Object.fromEntries(
      API_TOKEN_AREAS.map((a) => [a, level(levels ? levels[a] : "write")]),
    ),
  );
const areasFromBend = (x: unknown): ApiTokenAreaLevels => {
  const out: ApiTokenAreaLevels = {};
  for (const a of API_TOKEN_AREAS) {
    const l = ((x as B)[a] as B).$;
    if (l === "LWrite") out[a] = "write";
    else if (l === "LRead") out[a] = "read";
    else if (l !== "LNone") throw new Error(`not a level: ${l}`);
  }
  return out;
};

// Rooms are numbers in Bend and strings in TypeScript.
const roomId = (n: number): string => `r${n}`;
const userId = (n: number): string => `u${n}`;
const agentId = (n: number): string => `a${n}`;

// A member as the tests build one, with its Bend and TypeScript forms.
interface MemberSpec {
  id: number;
  owner: boolean;
  pack?: MemberPack;
  rooms: number[];
  os: number;
}
// The one place that builds a Bend pack, so a change of its shape in
// core.bend is one edit here.
const CEILING_CON: Partial<Record<AgentAccess, string>> = {
  chat: "KChat",
  office: "KOffice",
  folder: "KFolder",
  web: "KWeb",
};
const bendPack = (pack: MemberPack | undefined): B => {
  if (!pack) return con("NoPack");
  const ceiling = CEILING_CON[pack.agentCeiling];
  if (!ceiling) throw new Error(`not a pack ceiling: ${pack.agentCeiling}`);
  return con("Pack", { areas: areas(pack.areas), ceiling: con(ceiling) });
};
const member = (m: MemberSpec): B =>
  con("Member", {
    id: m.id,
    role: con(m.owner ? "ROwner" : "RMember"),
    pack: bendPack(m.pack),
    rooms: list(m.rooms),
    os: m.os,
  });
const userRecord = (m: MemberSpec): UserRecord =>
  ({
    id: userId(m.id),
    name: `member ${m.id}`,
    role: m.owner ? "owner" : "member",
    allowedRooms: m.rooms.map(roomId),
    ...(m.pack ? { pack: m.pack } : {}),
  }) as unknown as UserRecord;

// ---------------------------------------------------------------------------
// Identities: the Bend Ident and the Identity the server builds for it
// ---------------------------------------------------------------------------

interface TokenLimitsSpec {
  // Absent: full access (the token has no limits).
  areas?: ApiTokenAreaLevels;
  rooms?: number[];
  replies?: boolean;
}

type IdentSpec =
  | { kind: "user"; m: MemberSpec }
  | { kind: "token"; m: MemberSpec; lim: TokenLimitsSpec | null }
  | {
      kind: "agent";
      m: MemberSpec;
      id: number;
      stop: AgentAccess;
      room: number;
    }
  | {
      kind: "app";
      m: MemberSpec;
      // The agent that made the app, and its stop while it is live with the
      // app's member as manager (null: gone, or another manager's).
      owner: number | null;
      ownerStop: AgentAccess | null;
      // The agent the app's messages go to by default (messageTargetAgentId
      // ?? createdByAgentId), or none.
      target: number | null;
    }
  | { kind: "run"; m: MemberSpec; target: boolean };

const tsLimits = (lim: TokenLimitsSpec | null): ApiTokenLimits | undefined =>
  lim === null
    ? undefined
    : {
        ...(lim.areas ? { areas: lim.areas } : {}),
        ...(lim.rooms ? { rooms: lim.rooms.map(roomId) } : {}),
        ...(lim.replies ? { repliesOnly: true as const } : {}),
      };

const bendIdent = (x: IdentSpec): B => {
  const m = member(x.m);
  switch (x.kind) {
    case "user":
      return con("User", { m });
    case "token": {
      // No limits is every area at write, every room, not replies only.
      const lim = x.lim ?? {};
      return con("Token", {
        m,
        lim: con("Limits", {
          areas: areas(lim.areas),
          rooms: lim.rooms
            ? con("OnlyRooms", { rooms: list(lim.rooms) })
            : con("AnyRoom"),
          replies: bool(lim.replies === true),
        }),
      });
    }
    case "agent":
      return con("Agent", { m, id: x.id, stop: stop(x.stop), room: x.room });
    case "app":
      return con("AppToken", {
        m,
        target: x.target === null ? none() : some(x.target),
        reach: x.ownerStop === null ? none() : some(stop(x.ownerStop)),
      });
    case "run":
      return con("Run", { m, target: bool(x.target) });
  }
};

// The identity as server/auth-middleware.ts makes it: the token store's (or
// the session's) identity, then withMemberPack.
const tsIdentity = (x: IdentSpec): Identity => {
  const uid = userId(x.m.id);
  const role = x.m.owner ? "owner" : "member";
  let base: Identity;
  switch (x.kind) {
    case "user":
      base = {
        scope: "user",
        userId: uid,
        role,
        capabilities: USER_CAPABILITIES,
      };
      break;
    case "token": {
      const limits = tsLimits(x.lim);
      base = {
        scope: "api",
        userId: uid,
        apiTokenId: "t1",
        role,
        capabilities: API_CAPABILITIES,
        ...(limits ? { apiTokenLimits: limits } : {}),
      };
      break;
    }
    case "agent": {
      // tokens.ts resolveToken and agentTokenLimits: below Standard, the
      // grant's pack, or no area at all at chat.
      const pack = grantAt(x.stop).pack;
      const limits = belowStandard(x.stop)
        ? (pack ?? { areas: {} })
        : undefined;
      base = {
        scope: "agent",
        userId: uid,
        agentId: agentId(x.id),
        role: "member",
        agentAccess: x.stop,
        capabilities: agentCapabilities(x.stop === "privileged"),
        ...(limits ? { apiTokenLimits: limits } : {}),
      };
      break;
    }
    case "app":
      // app-tokens.ts appIdentityFromToken: the owner agent's reach while it
      // is live with the app's member as manager.
      base = {
        scope: "app",
        userId: uid,
        appName: "app",
        role: "member",
        ...(x.owner !== null && x.ownerStop !== null
          ? { ownerAgentId: agentId(x.owner) }
          : {}),
        capabilities:
          x.ownerStop !== null
            ? appCapabilities(agentCapabilities(x.ownerStop === "privileged"))
            : APP_CAPABILITIES,
      };
      break;
    case "run":
      base = {
        scope: "cron-run",
        userId: uid,
        cronjobId: "c1",
        runId: "run1",
        role: "member",
        capabilities: RUN_CAPABILITIES,
      };
      break;
  }
  const rec = userRecord(x.m);
  return withMemberPack(base, (id) => (id === uid ? rec : undefined));
};

// ---------------------------------------------------------------------------
// Inputs: a seeded generator, so a red run repeats
// ---------------------------------------------------------------------------

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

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
    return xs[this.int(0, xs.length - 1)]!;
  }
  subset(xs: readonly number[]): number[] {
    return xs.filter(() => this.chance(0.5));
  }
  // Area levels. Write in a full-access area is rare, so that about half of
  // the packs and token limits count for the messaging rule.
  areaLevels(): ApiTokenAreaLevels {
    const out: ApiTokenAreaLevels = {};
    for (const a of API_TOKEN_AREAS) {
      const write = writesEqualFullAccess(a) ? 0.04 : 0.45;
      const x = this.r();
      if (x < write) out[a] = "write";
      else if (x < write + 0.3) out[a] = "read";
    }
    return out;
  }
  pack(): MemberPack {
    return {
      areas: this.areaLevels(),
      agentCeiling: this.pick(MEMBER_CEILING_STOPS),
    };
  }
  member(id?: number): MemberSpec {
    const owner = this.chance(0.25);
    return {
      id: id ?? this.int(1, 3),
      owner,
      ...(this.chance(0.6) ? { pack: this.pack() } : {}),
      rooms: this.subset(ROOMS),
      os: owner ? 0 : this.pick([0, 0, 1, 2]),
    };
  }
  limits(): TokenLimitsSpec | null {
    if (this.chance(0.15)) return null;
    return {
      ...(this.chance(0.85) ? { areas: this.areaLevels() } : {}),
      ...(this.chance(0.5) ? { rooms: this.subset(ROOMS) } : {}),
      ...(this.chance(0.3) ? { replies: true } : {}),
    };
  }
  ident(): IdentSpec {
    const m = this.member();
    switch (this.int(0, 4)) {
      case 0:
        return { kind: "user", m };
      case 1:
        return { kind: "token", m, lim: this.limits() };
      case 2:
        return {
          kind: "agent",
          m,
          id: this.int(1, 4),
          stop: this.pick(AGENT_ACCESS_STOPS),
          room: this.pick(ROOMS),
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
}

const ROOMS = [1, 2, 3, 4];
const CASES = 3000;

// ---------------------------------------------------------------------------
// The tests
// ---------------------------------------------------------------------------

describe("core.mjs", () => {
  it("is the build of the committed core.bend", () => {
    // check.sh --mjs writes the sha256 of core.bend on line 2. An edit to
    // core.bend without a rebuild fails here, in CI, where bend does not run.
    const header = readFileSync(join(here, "core.mjs"), "utf8").split("\n")[1];
    const sha = createHash("sha256").update(BEND_SOURCE).digest("hex");
    expect(header).toBe(`// core.bend sha256: ${sha}`);
  });

  it("is a pure module: it reaches nothing outside itself", () => {
    // Compiler output runs in CI; it may compute, and nothing else.
    const mjs = readFileSync(join(here, "core.mjs"), "utf8");
    const reaches = mjs.match(
      /\b(import|require|process|fetch|globalThis|eval|Function|Bun|Deno|XMLHttpRequest|WebSocket|setTimeout|setInterval)\b/g,
    );
    expect(reaches).toBeNull();
  });
});

describe("stops", () => {
  it("copy the order and the predicates of shared/agent-access.ts", () => {
    for (const s of AGENT_ACCESS_STOPS) {
      expect(call("Stop.rank", stop(s))).toBe(AGENT_ACCESS_STOPS.indexOf(s));
      expect(callBool("Core.below", stop(s))).toBe(belowStandard(s));
      expect(callBool("Core.has_pack", stop(s))).toBe(stopHasPack(s));
      expect(callBool("Core.has_folder", stop(s))).toBe(stopHasFolder(s));
      expect(callBool("Core.is_chat", stop(s))).toBe(s === "chat");
      expect(callBool("Core.is_privileged", stop(s))).toBe(s === "privileged");
      for (const t of AGENT_ACCESS_STOPS)
        expect(callBool("Core.includes", stop(s), stop(t))).toBe(
          stopIncludes(s, t),
        );
    }
  });
});

describe("areas", () => {
  it("has the areas of API_TOKEN_AREAS, in their order", () => {
    const all = call("Areas.all", con("LWrite")) as B;
    expect(Object.keys(all).filter((k) => k !== "$")).toEqual([
      ...API_TOKEN_AREAS,
    ]);
  });

  it("the token-area rule for every area, held level and route level", () => {
    for (const a of API_TOKEN_AREAS)
      for (const held of [undefined, "read", "write"] as const)
        for (const needed of ["read", "write"] as const) {
          const levels: ApiTokenAreaLevels = held ? { [a]: held } : {};
          expect({
            a,
            held,
            needed,
            ok: callBool("Level.ok", level(held), level(needed)),
          }).toEqual({
            a,
            held,
            needed,
            ok: areaAllowed({ areas: levels }, a, needed),
          });
        }
  });

  it("packCountsForRule on each single write, and on random levels", () => {
    // Each area alone at write pins FULL_ACCESS_WRITE_AREAS area by area.
    for (const a of API_TOKEN_AREAS)
      for (const l of ["read", "write"] as const) {
        const levels: ApiTokenAreaLevels = { [a]: l };
        expect({
          a,
          l,
          counts: callBool("Areas.counts", areas(levels)),
        }).toEqual({
          a,
          l,
          counts: packCountsForRule(levels),
        });
      }
    const g = new Gen(1);
    let counted = 0;
    for (let n = 0; n < CASES; n++) {
      const levels = g.areaLevels();
      const counts = packCountsForRule(levels);
      if (counts) counted++;
      expect(callBool("Areas.counts", areas(levels))).toBe(counts);
    }
    // Both answers are reached.
    expect(counted).toBeGreaterThan(CASES / 5);
    expect(counted).toBeLessThan(CASES - CASES / 5);
  });

  it("intersectAreas on random levels", () => {
    const g = new Gen(2);
    for (let n = 0; n < CASES; n++) {
      const x = g.areaLevels();
      const y = g.areaLevels();
      expect(areasFromBend(call("Areas.inter", areas(x), areas(y)))).toEqual(
        intersectAreas(x, y),
      );
    }
  });

  it("an agent's areas are its token's limits (grantAt, agentTokenLimits)", () => {
    for (const s of AGENT_ACCESS_STOPS) {
      const limits = tsIdentity({
        kind: "agent",
        m: { id: 1, owner: true, rooms: [], os: 0 },
        id: 1,
        stop: s,
        room: 1,
      }).apiTokenLimits;
      const held = call("Core.agent_areas", stop(s));
      for (const a of API_TOKEN_AREAS)
        for (const needed of ["read", "write"] as const)
          expect({
            s,
            a,
            needed,
            ok: callBool("Level.ok", (held as B)[a], level(needed)),
          }).toEqual({
            s,
            a,
            needed,
            ok: areaAllowed(limits, a, needed),
          });
    }
  });
});

// Bend Cap constructor -> server/identity/index.ts Capability.
const CAPS: Record<string, Capability> = {
  CAuditRead: "audit:read",
  COfficeRead: "office:read",
  CAgentManage: "agent:manage",
  CAgentConverse: "agent:converse",
  CAgentSpawn: "agent:spawn",
  CAgentPrivilege: "agent:privilege",
  CRoomManage: "room:manage",
  CViewManage: "view:manage",
  CUserSelf: "user:self",
  CUserEnv: "user:env",
  CIntegrationManage: "integration:manage",
  CUserAdmin: "user:admin",
  CUserCreate: "user:create",
  CUserPrompt: "user:prompt",
  CUserRename: "user:rename",
  CUserPins: "user:pins",
  COfficeAdmin: "office:admin",
  COfficeSettings: "office:settings",
  COfficeRescue: "office:rescue",
  CDeviceManage: "device:manage",
  CInviteManage: "invite:manage",
  CSecretShow: "secret:show",
  CSessionManage: "session:manage",
  CCronRead: "cron:read",
  CCronManage: "cron:manage",
  CCronOwn: "cron:own",
  CEditorUse: "editor:use",
  CFileUpload: "file:upload",
  CTerminalUse: "terminal:use",
  CTaskRead: "task:read",
  CTaskWrite: "task:write",
  CMemoryRead: "memory:read",
  CMemoryWrite: "memory:write",
  CPagerRaise: "pager:raise",
  CPagerRead: "pager:read",
  CPagerWrite: "pager:write",
  CAppRead: "app:read",
  CAppWrite: "app:write",
  CAppMessage: "app:message",
  CAppAsk: "app:ask",
  CWebhookRead: "webhook:read",
  CWebhookWrite: "webhook:write",
  CChatMembers: "chat:members",
  CChatRoom: "chat:room",
  CLogRead: "log:read",
  CVoiceUse: "voice:use",
  CSendAsSelf: "agent:send-as-self",
  CSendAsCron: "agent:send-as-cron",
  CDiscoverAgents: "api:discover-agents",
  CSendMessage: "api:send-message",
  CSendToApiToken: "agent:send-to-api-token",
  CDrainInbox: "api:drain-inbox",
  CSelfAffordance: "self:affordance",
};

// The constructors of `type <name> is Data:` in core.bend.
function bendConstructors(name: string): string[] {
  const block = BEND_SOURCE.split(`\ntype ${name} is Data:\n`)[1];
  if (!block) throw new Error(`core.bend has no type ${name}`);
  const out: string[] = [];
  for (const line of block.split("\n")) {
    const m = /^ {2}(\w+)\{/.exec(line);
    if (!m) break;
    out.push(m[1]!);
  }
  return out;
}

// The members of `export type Capability = ...;` in server/identity/index.ts.
function tsCapabilities(): string[] {
  const src = readFileSync(
    join(here, "../../server/identity/index.ts"),
    "utf8",
  );
  // Its comments hold semicolons and quotes: drop them first.
  const code = src.replace(/\/\/.*$/gm, "");
  const body = /export type Capability =([^;]*);/.exec(code)?.[1] ?? "";
  return [...body.matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
}

describe("capabilities", () => {
  it("the Bend Cap type is the TypeScript Capability type", () => {
    expect(bendConstructors("Cap").sort()).toEqual(Object.keys(CAPS).sort());
    const caps: string[] = Object.values(CAPS);
    expect(caps.sort()).toEqual(tsCapabilities().sort());
  });

  const setOf = (name: string, ...args: unknown[]): string[] =>
    Object.entries(CAPS)
      .filter(([c]) => callBool(name, ...args, con(c)))
      .map(([, cap]) => cap)
      .sort();
  const sorted = (xs: readonly Capability[]): string[] =>
    [...new Set(xs)].sort();

  it("each capability set copies its constant", () => {
    expect(setOf("Caps.user")).toEqual(sorted(USER_CAPABILITIES));
    expect(setOf("Caps.agent")).toEqual(sorted(AGENT_CAPABILITIES));
    expect(setOf("Caps.privileged")).toEqual(
      sorted(PRIVILEGED_AGENT_CAPABILITIES),
    );
    expect(setOf("Caps.run")).toEqual(sorted(RUN_CAPABILITIES));
    expect(setOf("Caps.api")).toEqual(sorted(API_CAPABILITIES));
    expect(setOf("Caps.app_own")).toEqual(sorted(APP_CAPABILITIES));
    expect(setOf("Caps.never_inherited")).toEqual(sorted(APP_NEVER_INHERITED));
  });

  it("an agent's and an app's set follow the agent's stop", () => {
    for (const s of AGENT_ACCESS_STOPS) {
      const own = agentCapabilities(s === "privileged");
      expect(setOf("Caps.of_agent", stop(s))).toEqual(sorted(own));
      expect(setOf("Caps.app", some(stop(s)))).toEqual(
        sorted(appCapabilities(own)),
      );
    }
    expect(setOf("Caps.app", none())).toEqual(sorted(APP_CAPABILITIES));
  });
});

describe("identities", () => {
  // Random identities of every kind, as Bend Ident and as server Identity.
  const g = new Gen(3);
  const cases = Array.from({ length: CASES }, () => {
    const spec = g.ident();
    return { spec, i: bendIdent(spec), id: tsIdentity(spec) };
  });
  const kinds = new Set(cases.map((c) => c.spec.kind));

  it("the inputs reach every identity kind", () => {
    expect([...kinds].sort()).toEqual(["agent", "app", "run", "token", "user"]);
  });

  it("Core.cap is identityHasCapability", () => {
    for (const { spec, i, id } of cases)
      for (const [c, cap] of Object.entries(CAPS))
        expect({ spec, cap, has: callBool("Core.cap", i, con(c)) }).toEqual({
          spec,
          cap,
          has: identityHasCapability(id, cap),
        });
  });

  it("Core.area is the token-area rule on the identity's limits", () => {
    // The identity's limits are its token's, its agent grant's, and its
    // member's pack (memberPackLimits), as withMemberPack makes them. One
    // area and level per identity, in turn: an engine call costs about
    // 0.3 ms, and every area and level still meets about 80 identities.
    const LEVELS = ["read", "write"] as const;
    let limited = 0;
    cases.forEach(({ spec, i, id }, n) => {
      if (id.apiTokenLimits) limited++;
      const a = API_TOKEN_AREAS[n % API_TOKEN_AREAS.length]!;
      const needed =
        LEVELS[Math.floor(n / API_TOKEN_AREAS.length) % LEVELS.length]!;
      expect({
        spec,
        a,
        needed,
        ok: callBool(
          "Core.area",
          i,
          con(`A${a[0]!.toUpperCase()}${a.slice(1)}`),
          level(needed),
        ),
      }).toEqual({
        spec,
        a,
        needed,
        ok: areaAllowed(id.apiTokenLimits, a, needed),
      });
    });
    expect(limited).toBeGreaterThan(CASES / 3);
  });

  it("the messaging rule's sender is packSenderOf", () => {
    let senders = 0;
    for (const { spec, i, id } of cases) {
      const sender = packSenderOf(id);
      const on = callBool("Core.sender_on", i);
      expect({ spec, on }).toEqual({ spec, on: sender !== null });
      if (!sender) continue;
      senders++;
      const rooms = call("Core.sender_rooms", i) as B;
      expect({
        spec,
        ceiling: stopFromBend(call("Core.sender_ceiling", i)),
        areas: areasFromBend(call("Core.areas", i)),
        // A set: the fit rule reads the rooms only as membership.
        rooms:
          rooms.$ === "RAll"
            ? undefined
            : fromList(rooms.rooms).map(roomId).sort(),
      }).toEqual({
        spec,
        ceiling: sender.ceiling,
        areas: sender.areas,
        rooms: sender.rooms ? [...sender.rooms].sort() : undefined,
      });
    }
    expect(senders).toBeGreaterThan(CASES / 5);
    expect(senders).toBeLessThan(CASES - CASES / 5);
  });

  it("Core.writes_as_data is writesAsData", () => {
    for (const { spec, i, id } of cases)
      expect({ spec, data: callBool("Core.writes_as_data", i) }).toEqual({
        spec,
        data: writesAsData(id),
      });
  });

  it("Core.limited is a sender marked limited or replies only", () => {
    // message-queue.ts gives the label "limited" to a sender below
    // Standard; shared/identity.ts marks a replies-only token's device.
    for (const { spec, i, id } of cases)
      expect({ spec, limited: callBool("Core.limited", i) }).toEqual({
        spec,
        limited:
          (id.scope === "agent" &&
            id.agentAccess !== undefined &&
            belowStandard(id.agentAccess)) ||
          (id.scope === "api" && id.apiTokenLimits?.repliesOnly === true),
      });
  });

  it("Core.fits and Core.fits_agent are the pack fit rule and identityFitsAgent", () => {
    // The target: an agent at every stop, in a room, managed by a member.
    const t = new Gen(4);
    let fits = 0;
    let refused = 0;
    for (const { spec, i, id } of cases) {
      const tStop = t.pick(AGENT_ACCESS_STOPS);
      const tRoom = t.pick(ROOMS);
      const tId = t.int(1, 4);
      const mgr = t.member();
      const target: FitTarget = {
        access: tStop,
        ...(grantAt(tStop).pack ? { pack: grantAt(tStop).pack } : {}),
        roomId: roomId(tRoom),
        ...(managerRoomsOf(userRecord(mgr))
          ? { managerRooms: managerRoomsOf(userRecord(mgr)) }
          : {}),
      };
      const sender = packSenderOf(id);
      if (sender) {
        const want = fitsPack(sender, target);
        if (want) fits++;
        else refused++;
        expect({
          spec,
          target,
          fits: callBool("Core.fits", i, stop(tStop), tRoom, member(mgr)),
        }).toEqual({ spec, target, fits: want });
      }
      const bTarget = con("Target", {
        id: tId,
        stop: stop(tStop),
        room: tRoom,
        mgr: member(mgr),
        spawner: none(),
      });
      expect({
        spec,
        target,
        tId,
        fits: callBool("Core.fits_agent", i, bTarget),
      }).toEqual({
        spec,
        target,
        tId,
        fits: identityFitsAgent(id, agentId(tId), {
          agentFitTarget: (a) => (a === agentId(tId) ? target : null),
        }),
      });
    }
    expect(fits).toBeGreaterThan(CASES / 20);
    expect(refused).toBeGreaterThan(CASES / 20);
  });
});

describe("the member ceiling", () => {
  it("Core.above_ceiling is agentStopRefusal", () => {
    const g = new Gen(5);
    let above = 0;
    for (let n = 0; n < CASES; n++) {
      const m = g.member();
      const s = g.pick(AGENT_ACCESS_STOPS);
      const want = agentStopRefusal(userRecord(m), s);
      if (want) above++;
      expect({
        m,
        s,
        above: callBool("Core.above_ceiling", member(m), stop(s)),
      }).toEqual({
        m,
        s,
        above: want,
      });
    }
    expect(above).toBeGreaterThan(CASES / 10);
  });
});

// ---------------------------------------------------------------------------
// Part B: decide against the executor's checks
// ---------------------------------------------------------------------------

interface TargetSpec {
  id: number;
  stop: AgentAccess;
  room: number;
  mgr: MemberSpec;
  spawner: number | null;
}

const lower = (a: AgentAccess, b: AgentAccess): AgentAccess =>
  stopIncludes(a, b) ? b : a;

// The office the guards read: the identity's member, its own agent (or an
// app's owner agent), and the target agent, live or killed.
function worldDeps(
  x: IdentSpec,
  t: TargetSpec | null,
  opts: { killed: boolean; heard: boolean },
): GuardDeps {
  const users = new Map<string, MemberSpec>();
  users.set(userId(x.m.id), x.m);
  if (t) users.set(userId(t.mgr.id), t.mgr);
  const agents: {
    id: string;
    roomId: string;
    userId: string | null;
    spawnedByAgentId?: string;
    access?: AgentAccess;
  }[] = [];
  if (x.kind === "agent")
    agents.push({
      id: agentId(x.id),
      roomId: roomId(x.room),
      userId: userId(x.m.id),
      access: x.stop,
    });
  if (x.kind === "app" && x.owner !== null && x.ownerStop !== null)
    agents.push({
      id: agentId(x.owner),
      roomId: roomId(1),
      userId: userId(x.m.id),
      access: x.ownerStop,
    });
  if (t && !opts.killed && !agents.some((a) => a.id === agentId(t.id)))
    agents.push({
      id: agentId(t.id),
      roomId: roomId(t.room),
      userId: userId(t.mgr.id),
      access: t.stop,
      ...(t.spawner !== null ? { spawnedByAgentId: agentId(t.spawner) } : {}),
    });
  const isKilled = (id: string) => !!t && opts.killed && id === agentId(t.id);
  const heardFrom = (id: string) => !!t && opts.heard && id === agentId(t.id);
  return buildProductionGuardDeps({
    hasRoomAccessForUser: (uid, r) => {
      const u = users.get(uid);
      if (!u || !ROOMS.map(roomId).includes(r)) return false;
      return u.owner || u.rooms.map(roomId).includes(r);
    },
    getAllAgents: () => agents,
    getRooms: () => ROOMS.map((n) => ({ id: roomId(n) })),
    killedAgentManagerUserId: (id) => (isKilled(id) ? userId(t!.mgr.id) : null),
    killedAgentLastRoomId: (id) => (isKilled(id) ? roomId(t!.room) : null),
    cronRunVisibleTo: () => false,
    memberIsolated: (uid) => {
      const u = users.get(uid);
      return !!u && !u.owner && u.os !== 0;
    },
    sameMemberOsUser: (a, b) => {
      const ua = users.get(a);
      const ub = users.get(b);
      return !!ua && !!ub && ua.os === ub.os;
    },
    getUserByName: (name) => {
      const u = [...users.values()].find((m) => `m${m.id}` === name);
      return u ? { id: userId(u.id) } : null;
    },
    memberRoomIds: (uid) => (users.get(uid)?.rooms ?? []).map(roomId),
    getUserById: (uid) => {
      const u = users.get(uid);
      return u ? { role: u.owner ? "owner" : "member" } : null;
    },
    userRecordById: (uid) => {
      const u = users.get(uid);
      return u ? (userRecord(u) as never) : null;
    },
    listCronjobs: () => [{ id: "c1", userId: userId(x.m.id) }],
    listApps: () => [{ name: "app", userId: userId(x.m.id) }],
    listWebhooks: () => [],
    apiTokenHeardFrom: (_tok, aid) => heardFrom(aid),
    killedAgentGrant: (id) => {
      if (!isKilled(id)) return null;
      // A revive gives the agent back at its manager's ceiling at most
      // (memberCeiling.clampedGrant).
      const ceiling =
        !t!.mgr.owner && t!.mgr.pack ? t!.mgr.pack.agentCeiling : null;
      const grant = grantAt(ceiling ? lower(t!.stop, ceiling) : t!.stop);
      const managerRooms = managerRoomsOf(userRecord(t!.mgr));
      return { ...grant, ...(managerRooms ? { managerRooms } : {}) };
    },
    agentHeardFrom: (_recv, writer) => heardFrom(writer),
    memberHeardFrom: (_uid, aid) => heardFrom(aid),
  });
}

const bendTarget = (t: TargetSpec): B =>
  con("Target", {
    id: t.id,
    stop: stop(t.stop),
    room: t.room,
    mgr: member(t.mgr),
    spawner: t.spawner === null ? none() : some(t.spawner),
  });

const routeOf = (opId: string) => {
  const route = API_ROUTES.find((r) => r.opId === opId);
  if (!route) throw new Error(`no route ${opId}`);
  return route;
};

// Whether the executor lets identity x call the route, before the handler.
const executorAllows = (
  x: IdentSpec,
  opId: string,
  params: Record<string, string>,
  body: unknown,
  deps: GuardDeps,
): boolean =>
  authorizeRoute(routeOf(opId), tsIdentity(x), params, body, deps) === null;

// A target agent: the identity's own agent, or another, managed by the
// identity's member (the same record) or by another member.
function genTarget(g: Gen, x: IdentSpec): TargetSpec {
  if (x.kind === "agent" && g.chance(0.1))
    return { id: x.id, stop: x.stop, room: x.room, mgr: x.m, spawner: null };
  // An app's owner agent, as worldDeps places it, or its default target.
  if (
    x.kind === "app" &&
    x.owner !== null &&
    x.ownerStop !== null &&
    g.chance(0.3)
  )
    return { id: x.owner, stop: x.ownerStop, room: 1, mgr: x.m, spawner: null };
  const preferred =
    x.kind === "app" &&
    x.target !== null &&
    x.target !== x.owner &&
    g.chance(0.4)
      ? x.target
      : null;
  const sameMgr = g.chance(0.5);
  const mgr = sameMgr ? x.m : g.member(x.m.id === 3 ? 1 : x.m.id + 1);
  // Another agent: not the identity's own, nor an app's owner agent.
  const taken = x.kind === "agent" ? x.id : x.kind === "app" ? x.owner : null;
  let id = preferred ?? g.int(1, 5);
  if (id === taken) id = taken === 5 ? 1 : taken + 1;
  return {
    id,
    stop: g.pick(AGENT_ACCESS_STOPS),
    room: g.pick(ROOMS),
    mgr,
    spawner: x.kind === "agent" && g.chance(0.4) ? x.id : null,
  };
}

interface Diff {
  step: string;
  x: IdentSpec;
  t?: TargetSpec;
  extra?: unknown;
  bend: boolean;
  server: boolean;
}

function runSteps(
  seed: number,
  n: number,
): {
  diffs: Diff[];
  seen: Record<string, { allowed: number; refused: number }>;
} {
  const g = new Gen(seed);
  const diffs: Diff[] = [];
  const seen: Record<string, { allowed: number; refused: number }> = {};
  const check = (d: Diff) => {
    const c = (seen[d.step] ??= { allowed: 0, refused: 0 });
    if (d.server) c.allowed++;
    else c.refused++;
    if (d.bend !== d.server) diffs.push(d);
  };
  for (let k = 0; k < n; k++) {
    const x = g.ident();
    const i = bendIdent(x);
    const t = genTarget(g, x);
    const tb = bendTarget(t);
    const heard = g.chance(0.3);
    const live = worldDeps(x, t, { killed: false, heard });
    const params = { id: agentId(t.id) };
    // Spawn
    const sRoom = g.pick(ROOMS);
    const sStop = g.pick(AGENT_ACCESS_STOPS);
    check({
      step: "Spawn",
      x,
      extra: { room: sRoom, stop: sStop },
      bend: callBool(
        "Core.decide",
        i,
        con("Spawn", { room: sRoom, stop: stop(sStop) }),
      ),
      // The handler refuses Privileged at spawn (handlers/agents.ts).
      server:
        executorAllows(
          x,
          "agents.spawn",
          {},
          { roomId: roomId(sRoom), access: sStop },
          worldDeps(x, null, { killed: false, heard }),
        ) && sStop !== "privileged",
    });
    // Kill
    check({
      step: "Kill",
      x,
      t,
      bend: callBool("Core.decide", i, con("Kill", { t: tb })),
      server: executorAllows(x, "agents.kill", params, undefined, live),
    });
    // SetAccess
    const aStop = g.pick(AGENT_ACCESS_STOPS);
    check({
      step: "SetAccess",
      x,
      t,
      extra: aStop,
      bend: callBool(
        "Core.decide",
        i,
        con("SetAccess", { t: tb, stop: stop(aStop) }),
      ),
      server: executorAllows(
        x,
        "agents.setAccess",
        params,
        { access: aStop },
        live,
      ),
    });
    // SetManager
    check({
      step: "SetManager",
      x,
      t,
      bend: callBool("Core.decide", i, con("SetManager", { t: tb })),
      server: executorAllows(
        x,
        "agents.setManager",
        params,
        { userId: userId(t.mgr.id) },
        live,
      ),
    });
    // Message
    check({
      step: "Message",
      x,
      t,
      extra: { heard },
      bend: callBool(
        "Core.decide",
        i,
        con("Message", { t: tb, heard: bool(heard) }),
      ),
      // An app messages through apps.sendMessage: its default target, or
      // a chosen agent while it has a live owner agent (the handler).
      server:
        x.kind === "app"
          ? x.target === t.id
            ? executorAllows(x, "apps.sendMessage", {}, { text: "hi" }, live)
            : executorAllows(
                x,
                "apps.sendMessage",
                {},
                { text: "hi", targetAgentId: agentId(t.id) },
                live,
              ) && x.ownerStop !== null
          : executorAllows(
              x,
              "agents.sendMessage",
              params,
              { text: "hi" },
              live,
            ) &&
            // The handler refuses an immediate send to itself (self_send).
            !(x.kind === "agent" && x.id === t.id),
    });
    // InstrAgent
    check({
      step: "InstrAgent",
      x,
      t,
      bend: callBool("Core.decide", i, con("InstrAgent", { t: tb })),
      server: executorAllows(
        x,
        "agents.setInstructions",
        params,
        { instructions: "x" },
        live,
      ),
    });
    // Revive: the target is killed.
    const rRoom = g.pick(ROOMS);
    const dead = worldDeps(x, t, { killed: true, heard: false });
    // The reviveLastRoomAccess precondition (isomux-office.ts), copied: the
    // member reaches the last room, inside the token's rooms.
    const lastRoom = roomId(t.room);
    const user = x.m;
    const pre =
      (user.owner || user.rooms.map(roomId).includes(lastRoom)) &&
      (tsIdentity(x).apiTokenLimits?.rooms?.includes(lastRoom) ?? true);
    check({
      step: "Revive",
      x,
      t,
      extra: { room: rRoom },
      bend: callBool("Core.decide", i, con("Revive", { t: tb, room: rRoom })),
      server:
        executorAllows(
          x,
          "agents.revive",
          params,
          { roomId: roomId(rRoom) },
          dead,
        ) && pre,
    });
    // The office and member steps.
    const other = t.mgr.id;
    const who = g.pick([x.m.id, other]);
    const room = g.pick(ROOMS);
    const scopes: [B, string][] = [
      [con("SAll"), "all"],
      [con("SRoom", { room }), "room"],
      [con("SMember", { id: who }), "member"],
    ];
    const [sc, scName] = g.pick(scopes);
    const bendPart = (name: string, ...args: unknown[]) =>
      callBool(name, ...args);
    const hook = con("Hook", {
      target: g.chance(0.5)
        ? con("HAgent", { t: tb })
        : con("HSched", { owner: g.pick([x.m.id, other]) }),
    });
    const steps: { step: string; s: B; server: () => boolean }[] = [
      {
        step: "Answer",
        s: con("Answer", { t: tb, asked: true }),
        server: () =>
          executorAllows(
            x,
            "asks.reply",
            { askId: "k1" },
            { answer: "y" },
            live,
          ),
      },
      {
        step: "InstrMember",
        s: con("InstrMember", { who }),
        server: () =>
          executorAllows(
            x,
            "users.setInstructions",
            { username: `m${who}` },
            { text: "x" },
            live,
          ),
      },
      {
        step: "InstrOffice",
        s: con("InstrOffice"),
        server: () =>
          executorAllows(x, "office.setInstructions", {}, { text: "x" }, live),
      },
      {
        step: "InstrRoom",
        s: con("InstrRoom", { room }),
        server: () =>
          executorAllows(
            x,
            "rooms.setInstructions",
            { roomId: roomId(room) },
            { text: "x" },
            live,
          ),
      },
      {
        step: "Notes",
        s: con("Notes", { scope: sc }),
        server: () =>
          scName === "all"
            ? executorAllows(
                x,
                "officeEnv.set",
                { name: "K" },
                { value: "v" },
                live,
              )
            : scName === "member"
              ? executorAllows(
                  x,
                  "userEnv.set",
                  { username: `m${who}`, name: "K" },
                  { value: "v" },
                  live,
                )
              : false,
      },
      {
        // memory.append: the scope check is the handler's; the Bend copy
        // stands in for it.
        step: "Memory",
        s: con("Memory", { scope: sc }),
        server: () =>
          executorAllows(x, "memory.append", {}, { text: "x" }, live) &&
          bendPart("Core.memory_scope", i, sc),
      },
      {
        step: "Task",
        s: con("Task", { scope: sc }),
        server: () =>
          executorAllows(x, "tasks.create", {}, { title: "x" }, live) &&
          bendPart("Core.task_scope", i, sc),
      },
      {
        step: "Chat",
        s: con("Chat", { room }),
        server: () =>
          executorAllows(
            x,
            "roomChat.post",
            { roomId: roomId(room) },
            { text: "x" },
            live,
          ) &&
          bendPart("Core.in_reach", i, room) &&
          bendPart("Core.own_room", i, room),
      },
      {
        step: "Schedule",
        s: con("Schedule", { target: g.chance(0.5) ? none() : some(tb) }),
        server: () => true,
      },
      {
        // webhooks.create: the target check (webhookAgentReachable, the
        // schedule's owner) is the handler's; the Bend copy stands in for it.
        step: "Hook",
        s: hook,
        server: () =>
          executorAllows(x, "webhooks.create", {}, { name: "h" }, live) &&
          bendPart("Core.hook_target", i, hook.target),
      },
      {
        step: "RegisterApp",
        s: con("RegisterApp"),
        server: () =>
          executorAllows(x, "apps.register", {}, { name: "app2" }, live),
      },
      {
        step: "CreateMember",
        s: con("CreateMember", {
          role: con(g.chance(0.5) ? "RMember" : "ROwner"),
          packed: g.chance(0.5),
        }),
        server: () => true,
      },
      {
        step: "OwnerBrowser",
        s: con("OwnerBrowser", { cap: con("CUserAdmin") }),
        server: () =>
          executorAllows(
            x,
            "users.setAccess",
            { username: `m${other}` },
            { allowedRooms: [] },
            live,
          ),
      },
    ];
    for (const st of steps) {
      if (st.step === "Schedule") {
        const tgt = (st.s.target as B).$ === "Some";
        check({
          step: "Schedule",
          x,
          t,
          extra: { tgt },
          bend: callBool("Core.decide", i, st.s),
          server:
            executorAllows(
              x,
              "cron.create",
              {},
              tgt ? { agentId: agentId(t.id) } : {},
              live,
            ) &&
            bendPart("Core.not_below", i) &&
            bendPart("Core.schedule_target", i, st.s.target),
        });
        continue;
      }
      if (st.step === "CreateMember") {
        const role = (st.s.role as B).$ === "RMember" ? "member" : "owner";
        const packed = st.s.packed as boolean;
        check({
          step: "CreateMember",
          x,
          extra: { role, packed },
          bend: callBool("Core.decide", i, st.s),
          // The handler refuses a pack on an owner (owner_has_no_pack).
          server:
            executorAllows(
              x,
              "users.create",
              {},
              {
                name: "new",
                role,
                ...(packed
                  ? { pack: { areas: {}, agentCeiling: "chat" } }
                  : {}),
              },
              live,
            ) && !(packed && role === "owner"),
        });
        continue;
      }
      check({
        step: st.step,
        x,
        t,
        extra: { who, room, scName },
        bend: callBool("Core.decide", i, st.s),
        server: st.server(),
      });
    }
  }
  return { diffs, seen };
}

describe("decide and the executor", () => {
  // decide must equal the server on both sides of law 1: a looser copy of
  // the root's decision would hide an escalation, a stricter one a step.
  const { diffs, seen } = runSteps(10, 4000);

  it("reach both answers on every step", () => {
    const thin = Object.entries(seen).filter(
      ([, n]) => n.allowed < 20 || n.refused < 20,
    );
    expect(thin).toEqual([]);
  });

  it("agree on every step", () => {
    const byStep: Record<string, number> = {};
    for (const d of diffs) byStep[d.step] = (byStep[d.step] ?? 0) + 1;
    expect({ byStep, first: diffs.slice(0, 5) }).toEqual({
      byStep: {},
      first: [],
    });
  });
});
