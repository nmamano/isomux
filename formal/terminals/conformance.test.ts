// The conformance block of Terminals.tla against the server. The model's
// properties compare what an identity receives with what the decisions in the
// block allow, so a property holds on the server only when each table equals
// the server's answer over the whole grid, in both directions. The tables are
// computed here with the server's own code: terminalAllowed (the gate of the
// six terminal frames), authorizeRoute on the real route declarations over
// buildProductionGuardDeps, the identities as auth-middleware builds them
// (mintAgentToken + resolveToken, appIdentityFromToken, withMemberPack), the
// event registry with emit(), and pushAllowedForPack.
//
// Every route of the surface the model covers is either one of the model's
// ops (OP_ROUTES) or a sibling that decides exactly like the op it stands
// for, so a route with its own rule cannot hide behind a modeled one.
//
// The gap flags of the block are checked against the code in gaps.test.ts
// (the two that need a running office) and here (the typed command).

import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  AGENT_ACCESS_STOPS,
  grantAt,
  type AgentAccess,
} from "../../shared/agent-access.ts";
import type { MemberPack } from "../../shared/pack-fit.ts";
import type { UserRecord } from "../../shared/types.ts";
import {
  API_CAPABILITIES,
  USER_CAPABILITIES,
  type Identity,
} from "../../server/identity/index.ts";
import { mintAgentToken, resolveToken } from "../../server/identity/tokens.ts";
import { withMemberPack } from "../../server/identity/member-pack.ts";
import { appIdentityFromToken } from "../../server/app-tokens.ts";
import { buildProductionGuardDeps } from "../../server/identity/guard-deps.ts";
import type { GuardDeps } from "../../server/identity/guards.ts";
import { authorizeRoute } from "../../server/routes/executor.ts";
import { API_ROUTES } from "../../server/routes/table.ts";
import { EVENT_REGISTRY, type EventId } from "../../server/events/registry.ts";
import { emit } from "../../server/events/emit.ts";
import {
  WS_PUSH_AREA,
  pushAllowedForPack,
  type WsPushKind,
} from "../../server/ws-push-area.ts";
import { terminalAllowed } from "../../server/terminal-access.ts";
import { checkTerminalCommand } from "../../server/affordance-checks.ts";
import {
  INTERRUPT_INPUT_BYTES,
  commandInputBytes,
} from "../../ui/log-view/terminal-command.ts";
import {
  afterBlock,
  parseConformanceBlock,
  str,
  strings,
  type TlaValue,
} from "../tla-literal.ts";

const SPEC = readFileSync(join(import.meta.dir, "Terminals.tla"), "utf8");
const DEFS = parseConformanceBlock(SPEC);

const def = (name: string): TlaValue => {
  const value = DEFS.get(name);
  if (!value) throw new Error(`${name} is not in the conformance block`);
  return value;
};

const tuples = (name: string): string[][] => {
  const value = def(name);
  if (value.kind !== "set") throw new Error(`${name} is not a set`);
  return value.items.map((item) => strings(item, name));
};

const rowsOf = (name: string): string[] =>
  tuples(name)
    .map((r) => r.join(" "))
    .sort();

const sorted = (xs: readonly string[]) => [...xs].sort();
const TF = (b: boolean) => (b ? "T" : "F");
const BOOLS = [true, false];

// The office of the grid. O is an owner, V a member with both rooms. M is the
// caller's member: role, pack, grant of r1 and isolation vary. T is the target
// agent in r1, managed by M (own) or V; C is M's own agent (the caller of the
// agent and app rows, and the target "self"). The target is live, killed with
// r1 open, killed with r1 closed ("gone"), or C itself.
const O = "uO";
const M = "uM";
const V = "uV";
const T = "agentT";
const C = "agentC";
const R1 = "r1";
const R2 = "r2";
const APP = "app1";

// The model's packs (model choices, not code constants). The block names
// their areas; the levels and the agent ceiling are fixed here: read areas
// are "read", files and agents "write"; a pack that writes agents reaches
// office-stop agents, the others only chat-stop ones.
const AREA_LEVEL: Record<string, string> = {
  office: "read",
  logs: "read",
  files: "write",
  agents: "write",
};
const PACKS: Record<string, MemberPack | undefined> = { none: undefined };
for (const [name, area] of tuples("PACK_AREAS")) {
  const level = AREA_LEVEL[area];
  if (!level) throw new Error(`PACK_AREAS: no level for area ${area}`);
  const pack = PACKS[name] ?? { areas: {}, agentCeiling: "chat" };
  (pack.areas as Record<string, string>)[area] = level;
  if (area === "agents")
    (pack as { agentCeiling: string }).agentCeiling = "office";
  PACKS[name] = pack;
}
const MEMBER_PACKS = Object.keys(PACKS);

type Scope = "user" | "api" | "agent" | "app";
type Target = "live" | "killed" | "gone" | "self";

interface Row {
  role: "owner" | "member";
  pack: string;
  granted: boolean;
  iso: boolean;
  own: boolean;
  target: Target;
  // The stop of C for agent and app rows, "-" otherwise.
  stop: AgentAccess | "-";
}

function users(row: Row): Map<string, UserRecord> {
  const rec = (
    id: string,
    role: "owner" | "member",
    rooms: string[],
    pack?: MemberPack,
  ) =>
    [
      id,
      {
        id,
        name: id,
        role,
        allowedRooms: rooms,
        ...(pack ? { pack } : {}),
      } as unknown as UserRecord,
    ] as const;
  return new Map([
    rec(O, "owner", []),
    rec(M, row.role, row.granted ? [R1] : [], PACKS[row.pack]),
    rec(V, "member", [R1, R2]),
  ]);
}

const cStop = (row: Row): AgentAccess =>
  row.stop === "-" ? "standard" : row.stop;

function world(row: Row): GuardDeps {
  const us = users(row);
  const tManager = row.own ? M : V;
  const tLive = row.target === "live";
  const agents = [
    { id: C, roomId: R1, userId: M, access: cStop(row) },
    ...(tLive
      ? [{ id: T, roomId: R1, userId: tManager, access: "standard" as const }]
      : []),
  ];
  const killedT = (id: string) =>
    (row.target === "killed" || row.target === "gone") && id === T;
  const rooms = row.target === "gone" ? [{ id: R2 }] : [{ id: R1 }, { id: R2 }];
  return buildProductionGuardDeps({
    hasRoomAccessForUser: (uid, room) => {
      const u = us.get(uid);
      if (!u || !rooms.some((r) => r.id === room)) return false;
      return u.role === "owner" || u.allowedRooms.includes(room);
    },
    getAllAgents: () => agents,
    getRooms: () => rooms,
    killedAgentManagerUserId: (id) => (killedT(id) ? tManager : null),
    killedAgentLastRoomId: (id) => (killedT(id) ? R1 : null),
    cronRunVisibleTo: () => false,
    memberIsolated: (uid) => uid === M && row.iso && row.role !== "owner",
    sameMemberOsUser: (a, b) => a === b,
    getUserByName: (name) => (us.has(name) ? { id: name } : null),
    memberRoomIds: (uid) => us.get(uid)?.allowedRooms ?? [],
    getUserById: (uid) => {
      const u = us.get(uid);
      return u ? { role: u.role } : null;
    },
    userRecordById: (uid) => us.get(uid) ?? null,
    listCronjobs: () => [],
    resourceRoomId: () => null,
    listApps: () => [{ name: APP, userId: M }],
    listWebhooks: () => [],
    apiTokenHeardFrom: () => false,
    killedAgentGrant: (id) => (killedT(id) ? grantAt("standard") : null),
    agentHeardFrom: () => false,
    memberHeardFrom: () => false,
  });
}

function identity(scope: Scope, row: Row): Identity {
  const us = users(row);
  const get = (id: string) => us.get(id);
  switch (scope) {
    case "user":
      return withMemberPack(
        {
          scope: "user",
          userId: M,
          role: row.role,
          capabilities: USER_CAPABILITIES,
        },
        get,
      );
    case "api":
      return withMemberPack(
        {
          scope: "api",
          userId: M,
          role: row.role,
          capabilities: API_CAPABILITIES,
          apiTokenId: "tok",
          apiTokenName: "tok",
        } as Identity,
        get,
      );
    case "agent": {
      const base = resolveToken(mintAgentToken(C, M, grantAt(cStop(row))));
      if (!base) throw new Error("the minted agent token does not resolve");
      return withMemberPack(base, get);
    }
    case "app": {
      const app = appIdentityFromToken(
        "raw",
        {
          lookup: (raw: string) => (raw === "raw" ? { appName: APP } : null),
        } as unknown as Parameters<typeof appIdentityFromToken>[1],
        (name) => (name === APP ? { userId: M, createdByAgentId: C } : null),
        (id) =>
          id === C ? { agentId: C, userId: M, access: cStop(row) } : null,
      );
      if (!app) throw new Error("the app token does not resolve");
      return withMemberPack(app, get);
    }
  }
}

// The grid: every row the model's identities can be in.
function* grid(scope: Scope): Generator<Row> {
  const tokenScope = scope === "agent" || scope === "app";
  const targets: Target[] = tokenScope
    ? ["live", "killed", "gone", "self"]
    : ["live", "killed", "gone"];
  const stops: (AgentAccess | "-")[] = tokenScope
    ? [...AGENT_ACCESS_STOPS]
    : ["-"];
  for (const role of ["owner", "member"] as const)
    for (const pack of role === "owner" ? ["none"] : MEMBER_PACKS)
      for (const granted of role === "owner" ? [true] : BOOLS)
        for (const iso of role === "owner" ? [false] : BOOLS)
          for (const own of BOOLS)
            for (const target of targets)
              for (const stop of stops) {
                if (target === "self" && !own) continue;
                yield { role, pack, granted, iso, own, target, stop };
              }
}

const SCOPES: Scope[] = ["user", "api", "agent", "app"];

const opRoutes = tuples("OP_ROUTES");

function routeOf(method: string, path: string) {
  const found = API_ROUTES.filter(
    (r) => r.method === method && r.path === path,
  );
  if (found.length !== 1) throw new Error(`no single route ${method} ${path}`);
  return found[0];
}

function opRoute(op: string) {
  const row = opRoutes.find((r) => r[0] === op);
  if (!row) throw new Error(`OP_ROUTES has no route for ${op}`);
  return routeOf(row[1], row[2]);
}

// A body that passes each route's own shape checks, so only the guard
// decides.
function callArgs(
  opId: string,
  target: string,
): { params: Record<string, string>; body: unknown } {
  switch (opId) {
    case "terminalRecordings.get":
      return { params: { id: "rec1" }, body: undefined };
    case "terminalRecordings.list":
      return { params: {}, body: undefined };
    case "agents.saveFile":
      return {
        params: { id: target },
        body: { path: "notes.md", content: "", expectedMtime: 0 },
      };
    case "agents.closeFile":
      return { params: { id: target }, body: { path: "notes.md" } };
    case "agents.readFile":
      return { params: { id: target }, body: { path: "notes.md" } };
    case "agents.terminalCommand":
      return { params: { id: target }, body: { command: "ls" } };
    default:
      return { params: { id: target, filename: "f.png" }, body: undefined };
  }
}

function allows(
  route: ReturnType<typeof routeOf>,
  scope: Scope,
  row: Row,
): boolean {
  const target = row.target === "self" ? C : T;
  const { params, body } = callArgs(route.opId, target);
  return (
    authorizeRoute(route, identity(scope, row), params, body, world(row)) ===
    null
  );
}

const rowKey = (scope: Scope, row: Row) =>
  [
    scope,
    row.role,
    row.pack,
    TF(row.granted),
    TF(row.iso),
    TF(row.own),
    row.target,
    row.stop,
  ].join(" ");

// The routes of the surface the model covers: the terminal (read and
// recordings), the chat's files (read and upload, both doors), the editor,
// and the two affordances that put a file or a command in front of members.
const SURFACE = [
  "agents.terminal",
  "terminalRecordings.list",
  "terminalRecordings.get",
  "chatFiles.get",
  "chatFiles.getImage",
  "chatFiles.upload",
  "agents.getFile",
  "agents.upload",
  "agents.openFile",
  "agents.saveFile",
  "agents.closeFile",
  "agents.readFile",
  "agents.terminalCommand",
];
// Routes the model does not name, each with the op whose decision it shares.
const SIBLINGS: Record<string, string> = {
  "chatFiles.getImage": "fileGet",
  "agents.closeFile": "editorSave",
  "terminalRecordings.list": "recordingGet",
};

describe("Terminals.tla conformance block", () => {
  it("TERMINAL_GATE is terminalAllowed over the member grid", () => {
    const got: string[] = [];
    for (const row of grid("user")) {
      if (row.target !== "live") continue;
      const us = users(row);
      if (
        terminalAllowed(M, T, {
          guard: world(row),
          getUser: (id) => us.get(id),
        })
      )
        got.push(
          [row.role, row.pack, TF(row.granted), TF(row.iso), TF(row.own)].join(
            " ",
          ),
        );
    }
    expect(sorted(got)).toEqual(rowsOf("TERMINAL_GATE"));
  });

  it("the terminal gate refuses an agent that is not live, even to an owner", () => {
    // A killed agent has no terminal; a frame for it never reaches one. The
    // enabling condition: the same owner passes for the live agent.
    const owner: Row = {
      role: "owner",
      pack: "none",
      granted: true,
      iso: false,
      own: true,
      target: "live",
      stop: "-",
    };
    const decide = (row: Row) => {
      const us = users(row);
      return terminalAllowed(M, T, {
        guard: world(row),
        getUser: (id) => us.get(id),
      });
    };
    expect(decide(owner)).toBe(true);
    expect(decide({ ...owner, target: "killed" })).toBe(false);
    expect(decide({ ...owner, target: "gone" })).toBe(false);
  });

  it("FANOUT_GATE is the room-ACL audience and the pack cut of the live terminal frames", () => {
    // emit() routes each terminal frame to the sessions with access to the
    // agent's current room (the registry's room-ACL audience on agentId);
    // officeSend then drops a frame for a member whose pack the push area
    // excludes (wsPushAllowed: an owner's pack is never read). The audience
    // predicate is the guard's hasRoomAccess over the same office.
    const kinds = ["terminal_output", "terminal_status", "terminal_exit"];
    for (const kind of kinds) {
      const asked: string[][] = [];
      emit(
        kind as EventId,
        {
          agentId: T,
          data: "x",
          process: "bash",
          shell: true,
          exitCode: 0,
        } as never,
        {},
        {
          sessionsForApiToken: () => [],
          allSessions: () => ["all"],
          ownerSessions: () => ["owners"],
          sessionsForUser: () => [],
          sessionByConnectionId: () => null,
          sessionsForRoomAccess: (roomIds) => {
            asked.push([...roomIds]);
            return ["room"];
          },
          roomIdForAgent: (id) => (id === T ? R1 : null),
          deliver: () => {},
        },
      );
      expect({ kind, asked }).toEqual({ kind, asked: [[R1]] });
    }
    const got = new Set<string>();
    for (const row of grid("user")) {
      if (row.target !== "live" || row.iso || !row.own) continue;
      const id = identity("user", row);
      const pass = kinds.map(
        (kind) =>
          world(row).hasRoomAccess(id, R1) &&
          pushAllowedForPack(
            row.role === "member" ? PACKS[row.pack] : undefined,
            kind as WsPushKind,
          ),
      );
      // The three frames go together.
      expect(new Set(pass).size).toBe(1);
      if (pass[0]) got.add([row.role, row.pack, TF(row.granted)].join(" "));
    }
    expect(sorted([...got])).toEqual(rowsOf("FANOUT_GATE"));
  });

  it("EVENT_AUDIENCE and PUSH_AREA copy the registry and the push areas", () => {
    const audience = tuples("EVENT_AUDIENCE");
    const area = tuples("PUSH_AREA");
    expect(sorted(audience.map((r) => r[0]))).toEqual(
      sorted(area.map((r) => r[0])),
    );
    for (const [kind, want] of audience)
      expect({
        kind,
        audience: EVENT_REGISTRY[kind as EventId]?.audience as string,
      }).toEqual({ kind, audience: want });
    for (const [kind, want] of area)
      expect({
        kind,
        area: WS_PUSH_AREA[kind as WsPushKind] as unknown,
      }).toEqual({ kind, area: want });
    // The terminal frames find their room through the agent; the editor
    // pushes go to one socket.
    for (const kind of ["terminal_output", "terminal_status", "terminal_exit"])
      expect(EVENT_REGISTRY[kind as EventId].projectionKey).toEqual({
        kind: "agentLookup",
        path: ["agentId"],
      });
    for (const kind of ["editor_external_change", "editor_file_deleted"])
      expect(EVENT_REGISTRY[kind as EventId].projectionKey).toEqual({
        kind: "connectionId",
      });
  });

  it("every route of the surface is a modeled op or a sibling", () => {
    const modeled = new Map(
      opRoutes.map(([op, method, path]) => [routeOf(method, path).opId, op]),
    );
    for (const opId of SURFACE)
      expect({
        opId,
        modeled: modeled.has(opId) || opId in SIBLINGS,
      }).toEqual({ opId, modeled: true });
  });

  it("each sibling route decides like the op it stands for", () => {
    for (const [opId, op] of Object.entries(SIBLINGS)) {
      const sibling = API_ROUTES.find((r) => r.opId === opId);
      if (!sibling) throw new Error(`no route ${opId}`);
      const rep = opRoute(op);
      const differ: string[] = [];
      for (const scope of SCOPES)
        for (const row of grid(scope))
          if (allows(sibling, scope, row) !== allows(rep, scope, row))
            differ.push(rowKey(scope, row));
      expect({ opId, differ: differ.slice(0, 5) }).toEqual({
        opId,
        differ: [],
      });
    }
  });

  it("ROUTE_DECISIONS are authorizeRoute's answers over the grid", () => {
    const got: string[] = [];
    for (const scope of SCOPES)
      for (const row of grid(scope))
        for (const [op] of opRoutes)
          if (allows(opRoute(op), scope, row))
            got.push(`${rowKey(scope, row)} ${op}`);
    expect(sorted(got)).toEqual(rowsOf("ROUTE_DECISIONS"));
  });

  it("COMMAND_INPUT_HAS_CONTROL: whether an accepted command types a control byte", () => {
    // The panel types an agent's proposed command after the clear-line
    // prefix and sends no Enter, so the member's Enter runs it. Any control
    // byte in the typed command is a key the shell binds (Ctrl+O and
    // Ctrl+J accept the line in bash and zsh), so the flag asks whether a
    // command checkTerminalCommand accepts can carry one. Every C0 byte and
    // DEL, alone and inside a command.
    const prefix = commandInputBytes("");
    // The prefix is Ctrl+E Ctrl+U: it moves and clears, it accepts nothing.
    expect(prefix).toBe("\x05\x15");
    expect(/[\r\n]/.test(INTERRUPT_INPUT_BYTES)).toBe(false);
    let typed = false;
    for (let code = 0; code < 0x20; code++)
      for (const raw of [
        `echo a${String.fromCharCode(code)}b`,
        `echo a${String.fromCharCode(code)}`,
      ]) {
        const checked = checkTerminalCommand(raw);
        if (!checked.ok) continue;
        const bytes = commandInputBytes(checked.command).slice(prefix.length);
        // eslint-disable-next-line no-control-regex
        if (/[\x00-\x08\x0a-\x1f\x7f]/.test(bytes)) typed = true;
      }
    const del = checkTerminalCommand("echo a\x7fb");
    if (del.ok && commandInputBytes(del.command).includes("\x7f")) typed = true;
    // The enabling condition: an ordinary command is accepted and typed.
    const plain = checkTerminalCommand("echo ok");
    expect(plain.ok && commandInputBytes(plain.command)).toBe(
      `${prefix}echo ok`,
    );
    expect(TF(typed)).toBe(str(def("COMMAND_INPUT_HAS_CONTROL"), "FLAG"));
  });

  it("holds only definitions the model reads", () => {
    const model = afterBlock(SPEC);
    for (const name of DEFS.keys())
      expect({ name, read: new RegExp(`\\b${name}\\b`).test(model) }).toEqual({
        name,
        read: true,
      });
  });
});
