// The conformance block of Asks.tla against the server.
//
// ROUTE_CALLERS is the model's table of which callers the route guards let
// reach an answer route. It must EQUAL the server's answer in both
// directions: a caller the table leaves out would be an answerer the model
// never has. The server's answer is authorizeRoute over the real route
// declarations and buildProductionGuardDeps (formal/guard-calls.ts).
//
// MAY_ANSWER is the model's table of who may answer an open ask, by the
// ask's kind, the caller's role, how they call, their room access and
// whether they hide the room. It must equal the handlers' decision in both
// directions. The decision is driven through the real handlers: asks.reply
// (askHandlers over a real ask store) for a plain ask, secretRequests.decline
// and sudoRequests.decline (the route handlers over the real request cores)
// for a value request, each with the caller's audience as the office makes
// it (askAudienceFor). Every refusal must be the visibility refusal (404 for
// a plain ask, 403 for a value request), so a row cannot pass on an
// unrelated refusal.
//
// The Inbox's Undo hold (ASK_UNDO_MS) is not copied: a model hold that the
// code lacked would only add behaviour, never hide one.
//
// Not here: the edit and reply refusals of secret and sudo requests
// (server/test-support/asks.test.ts and server/test-support/sudo-requests.test.ts).

import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { AgentAccess } from "../../shared/agent-access.ts";
import type { AskEntry, SecretAskRequest } from "../../shared/types.ts";
import { createAskStore } from "../../server/asks.ts";
import {
  askAudienceFor,
  type AskAudienceDeps,
} from "../../server/ask-audience.ts";
import { createComputerPrompts } from "../../server/computer-prompts.ts";
import { buildProductionGuardDeps } from "../../server/identity/guard-deps.ts";
import type { GuardDeps } from "../../server/identity/guards.ts";
import { type Identity } from "../../server/identity/index.ts";
import type { RouteHandlerContext } from "../../server/routes/executor.ts";
import {
  askHandlers,
  type AsksDeps,
} from "../../server/routes/handlers/asks.ts";
import { secretRequestHandlers } from "../../server/routes/handlers/secret-requests.ts";
import { sudoRequestHandlers } from "../../server/routes/handlers/sudo-requests.ts";
import {
  createSecretRequests,
  type SecretRequestDeps,
} from "../../server/secret-requests.ts";
import {
  createSudoRequests,
  type SudoRequestDeps,
} from "../../server/sudo-requests.ts";
import {
  agentId,
  executorAllows,
  roomId,
  userId,
  type IdentSpec,
  type MemberSpec,
} from "../guard-calls.ts";
import {
  afterBlock,
  parseConformanceBlock,
  stringSet,
  strings,
} from "../tla-literal.ts";
import {
  userCapabilities,
  apiCapabilities,
} from "../../server/policy/capabilities.ts";

const SPEC = readFileSync(join(import.meta.dir, "Asks.tla"), "utf8");
const DEFS = parseConformanceBlock(SPEC);

function def(name: string) {
  const value = DEFS.get(name);
  if (!value) throw new Error(`${name} is not in the conformance block`);
  return value;
}

function rows(name: string): string[] {
  const table = def(name);
  if (table.kind !== "set") throw new Error(`${name}: expected a set`);
  return table.items.map((row) => strings(row, name).join(" ")).sort();
}

// --- ROUTE_CALLERS ------------------------------------------------------------

const ROOMS = [1, 2];
const OFFICE_OWNER: MemberSpec = { id: 1, owner: true, rooms: [], os: 0 };
const MEMBER: MemberSpec = { id: 2, owner: false, rooms: [1], os: 0 };
const MEMBERS = [OFFICE_OWNER, MEMBER];
// Agent 1 is the member's and asks; agent 2 is the office owner's.
const ASKER = 1;
const agentSpec = (
  id: number,
  m: MemberSpec,
  stop: AgentAccess,
): IdentSpec => ({ kind: "agent", m, id, stop, room: 1 });

const CALLERS: Record<string, IdentSpec> = {
  member: { kind: "user", m: MEMBER },
  owner: { kind: "user", m: OFFICE_OWNER },
  token: { kind: "token", m: MEMBER, lim: null },
  ownerToken: { kind: "token", m: OFFICE_OWNER, lim: null },
  agentStandard: agentSpec(ASKER, MEMBER, "standard"),
  agentPrivileged: agentSpec(ASKER, MEMBER, "privileged"),
  ownerAgentPrivileged: agentSpec(2, OFFICE_OWNER, "privileged"),
  app: {
    kind: "app",
    m: MEMBER,
    owner: ASKER,
    ownerStop: "standard",
    target: ASKER,
  },
  cronRun: { kind: "run", m: MEMBER, target: true },
};

const ANSWER_ROUTES = [
  "asks.reply",
  "asks.dismiss",
  "asks.postpone",
  "asks.rewrite",
  "asks.simplify",
  "secretRequests.save",
  "secretRequests.decline",
  "sudoRequests.run",
  "sudoRequests.decline",
  "asks.computerAnswer",
];

function officeFor(x: IdentSpec): GuardDeps {
  const stopOf = (id: number): AgentAccess =>
    x.kind === "agent" && x.id === id ? x.stop : "standard";
  const agents = [
    { id: ASKER, m: MEMBER },
    { id: 2, m: OFFICE_OWNER },
  ].map((a) => ({
    id: agentId(a.id),
    roomId: roomId(1),
    userId: userId(a.m.id),
    access: stopOf(a.id),
  }));
  const member = (uid: string) => MEMBERS.find((m) => userId(m.id) === uid);
  return buildProductionGuardDeps({
    roomUser: (uid) => {
      const m = member(uid);
      return m
        ? {
            role: m.owner ? "owner" : "member",
            allowedRooms: m.rooms.map(roomId),
          }
        : null;
    },
    isLobbyRoom: () => false,
    getAllAgents: () => agents,
    getRooms: () => ROOMS.map((n) => ({ id: roomId(n) })),
    killedAgentManagerUserId: () => null,
    killedAgentLastRoomId: () => null,
    cronRunVisibleTo: () => false,
    memberIsolated: () => false,
    sameMemberOsUser: () => true,
    getUserByName: () => null,
    memberRoomIds: (uid) => (member(uid)?.rooms ?? []).map(roomId),
    getUserById: (uid) => {
      const m = member(uid);
      return m ? { role: m.owner ? "owner" : "member" } : null;
    },
    userRecordById: () => null,
    listCronjobs: () => [],
    listApps: () => [],
    listWebhooks: () => [],
    resourceRoomId: () => null,
    apiTokenHeardFrom: () => false,
  });
}

describe("Asks.tla ROUTE_CALLERS", () => {
  const model = rows("ROUTE_CALLERS");

  it("names only the routes and callers the test knows", () => {
    for (const row of model) {
      const [route, caller] = row.split(" ");
      expect({ row, route: ANSWER_ROUTES.includes(route) }).toEqual({
        row,
        route: true,
      });
      expect({ row, caller: caller in CALLERS }).toEqual({
        row,
        caller: true,
      });
    }
  });

  it("equals the server's route guards, in both directions", () => {
    const server: string[] = [];
    for (const route of ANSWER_ROUTES)
      for (const [caller, x] of Object.entries(CALLERS)) {
        const params: Record<string, string> = route.startsWith("asks.")
          ? { askId: "k1" }
          : { id: agentId(ASKER), requestId: "q1" };
        if (executorAllows(x, route, params, {}, officeFor(x)))
          server.push(`${route} ${caller}`);
      }
    expect(model).toEqual(server.sort());
  });
});

// --- MAY_ANSWER ---------------------------------------------------------------

// The caller is u1. The member an ask names when the caller is not it is u2,
// an office owner. The agent a1 sits in room r1; its manager is u3 unless
// the kind says otherwise.
const CALLER = "u1";
const NAMED_OTHER = "u2";
const MANAGER = "u3";
const ROOM = "r1";
const AGENT = "a1";
const REQUEST = "q1";

const KINDS = [
  "member",
  "room",
  "secretPersonal",
  "secretPersonalOther",
  "secretPersonalOtherMoved",
  "secretOffice",
  "secretOfficeNamed",
  "sudo",
  "computer",
] as const;
type Kind = (typeof KINDS)[number];
const ROLES = ["named", "namedOwner", "other", "owner"] as const;
type Role = (typeof ROLES)[number];
const VIAS = ["session", "tokenIn", "tokenOut"] as const;
type Via = (typeof VIAS)[number];

// The roles a kind has: a room ask names every member who reaches the room;
// an office request with no owner named names nobody.
const rolesOf = (kind: Kind): readonly Role[] =>
  kind === "room"
    ? ["named", "namedOwner"]
    : kind === "secretOffice"
      ? ["other", "owner"]
      : ROLES;

interface Row {
  kind: Kind;
  role: Role;
  via: Via;
  reach: boolean;
  hidden: boolean;
}

const rowKey = (r: Row) =>
  [
    r.kind,
    r.role,
    r.via,
    r.reach ? "reach" : "noReach",
    r.hidden ? "hidden" : "shown",
  ].join(" ");

const callerOwner = (role: Role) => role === "namedOwner" || role === "owner";
const callerNamed = (role: Role) => role === "named" || role === "namedOwner";

function identityOf(r: Row): Identity {
  const role = callerOwner(r.role) ? "owner" : "member";
  if (r.via === "session")
    return {
      scope: "user",
      userId: CALLER,
      role,
      capabilities: userCapabilities(),
    };
  return {
    scope: "api",
    userId: CALLER,
    apiTokenId: "t1",
    role,
    capabilities: apiCapabilities(),
    apiTokenLimits: { rooms: [r.via === "tokenIn" ? ROOM : "r2"] },
  };
}

// The office's audience: the caller's room access and hide as the row says;
// every other member reaches and shows the room.
function baseAudience(r: Row, manager: string): AskAudienceDeps {
  return {
    isOfficeOwner: (uid) =>
      uid === CALLER ? callerOwner(r.role) : uid === NAMED_OTHER,
    agentRoomId: (id) => (id === AGENT ? ROOM : null),
    canSeeRoom: (uid, room) => room === ROOM && (uid !== CALLER || r.reach),
    roomHidden: (uid) => uid === CALLER && r.hidden,
    roomMemberIds: (room) => (room === ROOM ? [CALLER, NAMED_OTHER] : []),
    agentManagerId: (id) => (id === AGENT ? manager : undefined),
  };
}

const secretRequest = (
  extra: Partial<SecretAskRequest> & { scope: "personal" | "office" },
): SecretAskRequest =>
  ({
    requestId: REQUEST,
    name: "API_KEY",
    hosts: [],
    form: { kind: "single" },
    reason: "for the build",
    ...extra,
  }) as SecretAskRequest;

// The ask a row stands for, and the agent's manager.
function askOf(r: Row): {
  manager: string;
  input: Parameters<ReturnType<typeof createAskStore>["create"]>[0];
} {
  const named = callerNamed(r.role) ? CALLER : NAMED_OTHER;
  const base = { agentId: AGENT, prompt: "Which key?" };
  switch (r.kind) {
    case "member":
      return { manager: MANAGER, input: { ...base, memberUserId: named } };
    case "room":
      // memberUserId for an older server: the manager, as at create.
      return {
        manager: MANAGER,
        input: { ...base, room: true, memberUserId: MANAGER },
      };
    case "secretPersonal":
      // The member it names is the agent's manager and owns the secret.
      return {
        manager: named,
        input: {
          ...base,
          memberUserId: named,
          secret: secretRequest({ scope: "personal", ownerUserId: named }),
        },
      };
    case "secretPersonalOther":
    case "secretPersonalOtherMoved":
      // It names a member who is not the manager (task 8956535e); the
      // value goes to the manager who opened it, u3. Moved: the agent's
      // manager is now u4.
      return {
        manager: r.kind === "secretPersonalOther" ? MANAGER : "u4",
        input: {
          ...base,
          memberUserId: named,
          secret: secretRequest({ scope: "personal", ownerUserId: MANAGER }),
        },
      };
    case "secretOffice":
      return {
        manager: MANAGER,
        input: { ...base, secret: secretRequest({ scope: "office" }) },
      };
    case "secretOfficeNamed":
      return {
        manager: MANAGER,
        input: {
          ...base,
          secret: secretRequest({ scope: "office", answerUserId: named }),
        },
      };
    case "computer":
      // A computer prompt card (task 1557fc23): the office opens it, from
      // the companion of a computer of the member it names, for that
      // member's own agent. askOf leaves the input unused (computerCard).
      return { manager: named, input: { ...base, memberUserId: named } };
    case "sudo":
      return {
        manager: MANAGER,
        input: {
          ...base,
          memberUserId: named,
          sudo: { requestId: REQUEST, command: "apt update", cwd: "/" },
        },
      };
  }
}

const newStore = () =>
  createAskStore({
    persistence: {
      load: () => ({ kind: "missing" }),
      save: () => {},
      quarantine: () => true,
    },
  });

const ctxOf = (
  identity: Identity,
  params: Record<string, string>,
  body: unknown,
): RouteHandlerContext => ({
  identity,
  params,
  body,
  rawBody: "",
  query: new URLSearchParams(),
  req: new Request("http://localhost/"),
});

// The ask handlers over a real store, with the caller's audience.
function asksDepsOf(
  store: ReturnType<typeof createAskStore>,
  audience: AskAudienceDeps,
  manager: string,
): AsksDeps {
  const unused = () => {
    throw new Error("unused");
  };
  return {
    store,
    history: {
      record: () => {},
      recordEvent: () => {},
      members: () => [],
      has: () => false,
      get: () => null,
      getById: () => null,
      list: () => ({ items: [], nextBefore: null }),
      listEvents: () => ({ items: [], nextBefore: null }),
      recordPage: () => {},
      pageAskId: () => null,
      getByPageId: () => null,
      listPaged: () => ({ ok: true, items: [] }),
      reopen: () => {},
    },
    agent: (id) =>
      id === AGENT ? { roomId: ROOM, managerUserId: manager } : null,
    app: () => null,
    memberByName: () => null,
    memberName: () => "pat",
    memberCanSeeRoom: audience.canSeeRoom,
    memberRoomHidden: audience.roomHidden,
    roomMemberIds: audience.roomMemberIds,
    isOfficeOwner: audience.isOfficeOwner,
    canReadAgentLogs: () => false,
    steps: { check: unused, isStepDone: unused },
    affordances: {
      checkCommand: unused,
      probeEditFile: async () => null,
      probeReadFile: async () => null,
      copyReadFile: async () => null,
      serveInPlace: async () => null,
    },
    filePath: () => null,
    contentTypeFor: () => "application/octet-stream",
    untrustedFileHeaders: () => ({}),
    deliver: async () => ({ ok: true }),
  };
}

// The plain answer route over a real store and the handlers' own checks.
async function plainAnswers(
  r: Row,
  identity: Identity,
  entry: AskEntry,
  store: ReturnType<typeof createAskStore>,
  audience: AskAudienceDeps,
  manager: string,
): Promise<boolean> {
  const deps = asksDepsOf(store, audience, manager);
  const result = await askHandlers(deps)["asks.reply"](
    ctxOf(identity, { askId: entry.id }, { text: "Yes" }),
  );
  if (result.kind !== "error") return true;
  // The visibility refusal, not another one.
  expect({
    row: rowKey(r),
    refusal: `${result.status} ${result.code}`,
  }).toEqual({ row: rowKey(r), refusal: "404 not_found" });
  return false;
}

// A value request's decline, through its route handler and the real core.
async function valueAnswers(
  r: Row,
  identity: Identity,
  store: ReturnType<typeof createAskStore>,
  audience: AskAudienceDeps,
): Promise<boolean> {
  const audienceFor = (identity: Identity) =>
    askAudienceFor(audience, identity);
  let handler;
  if (r.kind === "sudo") {
    const requests = createSudoRequests({
      asks: store,
      audience,
      isOfficeOwner: audience.isOfficeOwner,
      memberName: () => "pat",
      runs: { add: () => {}, remove: () => {}, list: () => [] },
      report: () => {},
    } as unknown as SudoRequestDeps);
    handler = sudoRequestHandlers(requests, audienceFor)[
      "sudoRequests.decline"
    ];
  } else {
    const requests = createSecretRequests({
      asks: store,
      audience,
      memberName: () => "pat",
      settled: () => {},
    } as unknown as SecretRequestDeps);
    handler = secretRequestHandlers(requests, audienceFor)[
      "secretRequests.decline"
    ];
  }
  const result = await handler(
    ctxOf(identity, { id: AGENT, requestId: REQUEST }, undefined),
  );
  if (result.kind !== "error") return true;
  expect({
    row: rowKey(r),
    refusal: `${result.status} ${result.code}`,
  }).toEqual({ row: rowKey(r), refusal: "403 forbidden" });
  return false;
}

// A computer prompt card as the office opens it: from the socket of a
// computer of the member it names (`manager`, the agent's manager).
function computerCard(
  store: ReturnType<typeof createAskStore>,
  manager: string,
  sent: unknown[][],
) {
  const prompts = createComputerPrompts({
    asks: store,
    agent: (id) =>
      id === AGENT ? { name: "Helper", managerUserId: manager } : null,
    memberName: () => "pat",
    sendAnswer: (...args) => {
      sent.push(args);
      return true;
    },
    notify: () => {},
  });
  prompts.opened(
    { member: manager, computerId: "c1", computerName: "Laptop" },
    {
      kind: "prompt",
      id: "p1",
      agent: { id: AGENT, name: "Helper" },
      app: { name: "Calculator", whole: false },
    },
  );
  const entry = store.listAll().find((e) => e.computer !== undefined);
  if (!entry) throw new Error("no card opened");
  return { prompts, entry };
}

// A card's answer route, through the handler over the real card core.
async function computerAnswers(
  r: Row,
  identity: Identity,
  store: ReturnType<typeof createAskStore>,
  audience: AskAudienceDeps,
  manager: string,
): Promise<boolean> {
  const sent: unknown[][] = [];
  const { prompts, entry } = computerCard(store, manager, sent);
  const deps = {
    ...asksDepsOf(store, audience, manager),
    computerPrompts: prompts,
  };
  const result = await askHandlers(deps)["asks.computerAnswer"](
    ctxOf(identity, { askId: entry.id }, { answer: "session" }),
  );
  if (result.kind !== "error") {
    expect({ row: rowKey(r), sent: sent.length }).toEqual({
      row: rowKey(r),
      sent: 1,
    });
    return true;
  }
  expect({
    row: rowKey(r),
    refusal: `${result.status} ${result.code}`,
    sent,
  }).toEqual({ row: rowKey(r), refusal: "404 not_found", sent: [] });
  return false;
}

async function serverAnswers(
  r: Row,
  identity: Identity = identityOf(r),
): Promise<boolean> {
  const { manager, input } = askOf(r);
  const audience = baseAudience(r, manager);
  const store = newStore();
  if (r.kind === "computer")
    return computerAnswers(r, identity, store, audience, manager);
  const made = store.create(input);
  if (!made.ok) throw new Error(`${rowKey(r)}: ${made.code}`);
  return r.kind === "member" || r.kind === "room"
    ? plainAnswers(r, identity, made.entry, store, audience, manager)
    : valueAnswers(r, identity, store, audience);
}

const ALL_ROWS: Row[] = KINDS.flatMap((kind) =>
  rolesOf(kind).flatMap((role) =>
    VIAS.flatMap((via) =>
      [true, false].flatMap((reach) =>
        [false, true].map((hidden) => ({ kind, role, via, reach, hidden })),
      ),
    ),
  ),
);

describe("Asks.tla MAY_ANSWER", () => {
  const model = rows("MAY_ANSWER");

  it("names only the kinds, roles and calls the test knows", () => {
    const known = new Set(ALL_ROWS.map(rowKey));
    for (const row of model)
      expect({ row, known: known.has(row) }).toEqual({ row, known: true });
  });

  it("equals the handlers' decision, in both directions", async () => {
    const server: string[] = [];
    for (const r of ALL_ROWS)
      if (await serverAnswers(r)) server.push(rowKey(r));
    // Each kind has a row that answers and one that is refused, so the
    // fixture reaches both sides of every decision.
    for (const kind of KINDS) {
      const answering = server.filter((k) => k.startsWith(`${kind} `));
      expect({ kind, answers: answering.length > 0 }).toEqual({
        kind,
        answers: true,
      });
      expect({
        kind,
        refused:
          answering.length < ALL_ROWS.filter((r) => r.kind === kind).length,
      }).toEqual({ kind, refused: true });
    }
    expect(model).toEqual(server.sort());
  });

  it("an API token with no room limit answers as a browser session does", async () => {
    const differ: string[] = [];
    // A card is answered by a browser session only (task 1557fc23).
    for (const r of ALL_ROWS.filter(
      (row) => row.via === "session" && row.kind !== "computer",
    )) {
      const session = await serverAnswers(r);
      const fullToken = await serverAnswers(r, fullTokenOf(r));
      if (session !== fullToken) differ.push(rowKey(r));
    }
    expect(differ).toEqual([]);
  });
});

// The same row through an API token of the caller with no limits.
const fullTokenOf = (r: Row): Identity => ({
  scope: "api",
  userId: CALLER,
  apiTokenId: "t1",
  role: callerOwner(r.role) ? "owner" : "member",
  capabilities: apiCapabilities(),
});

// --- CARD_ANSWER_ROUTES -------------------------------------------------------

// The ask answer routes that answer a computer prompt card. Every other one
// refuses it with 409 computer_prompt, and the card's own route answers no
// other ask. Driven as the card's member, in a browser session.
describe("Asks.tla CARD_ANSWER_ROUTES", () => {
  const model = def("CARD_ANSWER_ROUTES");
  const ASK_ROUTES = ANSWER_ROUTES.filter((route) => route.startsWith("asks."));
  const BODIES: Record<string, unknown> = {
    "asks.reply": { text: "Yes" },
    "asks.dismiss": {},
    "asks.postpone": { text: "Monday" },
    "asks.rewrite": { text: "Say which" },
    "asks.simplify": {},
    "asks.computerAnswer": { answer: "session" },
  };
  const session: Identity = {
    scope: "user",
    userId: CALLER,
    role: "member",
    capabilities: userCapabilities(),
  };
  const shown: Row = {
    kind: "member",
    role: "named",
    via: "session",
    reach: true,
    hidden: false,
  };

  it("equals the routes that answer a card, in both directions; every other refuses it", async () => {
    const modelRoutes = stringSet(model, "CARD_ANSWER_ROUTES");
    const server: string[] = [];
    for (const route of ASK_ROUTES) {
      const store = newStore();
      const audience = baseAudience(shown, CALLER);
      const sent: unknown[][] = [];
      const { prompts, entry } = computerCard(store, CALLER, sent);
      const before = structuredClone(store.get(entry.id));
      const deps = {
        ...asksDepsOf(store, audience, CALLER),
        computerPrompts: prompts,
      };
      const result = await askHandlers(deps)[route](
        ctxOf(session, { askId: entry.id }, BODIES[route]),
      );
      if (result.kind !== "error") {
        server.push(route);
        continue;
      }
      expect({
        route,
        refusal: `${result.status} ${result.code}`,
        unchanged: store.get(entry.id),
        sent,
      }).toEqual({
        route,
        refusal: "409 computer_prompt",
        unchanged: before,
        sent: [],
      });
    }
    expect(modelRoutes).toEqual(server.sort());
  });

  it("a card's answer route answers no plain ask", async () => {
    const store = newStore();
    const audience = baseAudience(shown, CALLER);
    const sent: unknown[][] = [];
    const { prompts } = computerCard(store, CALLER, sent);
    const made = store.create({
      agentId: AGENT,
      memberUserId: CALLER,
      prompt: "Which key?",
    });
    if (!made.ok) throw new Error(made.code);
    const deps = {
      ...asksDepsOf(store, audience, CALLER),
      computerPrompts: prompts,
    };
    const result = await askHandlers(deps)["asks.computerAnswer"](
      ctxOf(session, { askId: made.entry.id }, { answer: "session" }),
    );
    expect(
      result.kind === "error" ? `${result.status} ${result.code}` : "answered",
    ).toBe("404 not_found");
    expect(sent).toEqual([]);
  });
});

// --- The block ----------------------------------------------------------------

describe("Asks.tla conformance block", () => {
  it("holds only definitions the model reads", () => {
    const model = afterBlock(SPEC);
    for (const name of DEFS.keys())
      expect({ name, read: new RegExp(`\\b${name}\\b`).test(model) }).toEqual({
        name,
        read: true,
      });
  });
});
