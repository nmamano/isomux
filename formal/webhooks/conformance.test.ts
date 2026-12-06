// The conformance block of Webhooks.tla against the server.
//
// WHO_MAY is the model's table of who may create a hook (and so gets its
// secret in the answer), read or rotate its secret, update it and delete it.
// The model's NoFormerHolder law is about who can hold a working secret, so
// the table must EQUAL the server's answer in both directions: a principal
// the table leaves out would be a holder the model never takes rights from.
// The server's answer is authorizeRoute over the real route declarations and
// buildProductionGuardDeps (formal/guard-calls.ts), over one office: the
// hook owner is a plain member with room 1, its target and maker agent sits
// in room 1.
//
// RETRYABLE and OUTCOMES are driven through the real delivery store: a row
// settled with each final outcome, then a claim of the same body.
//
// The webhook sender mark of an enqueue is pinned by
// server/webhooks/ingress.test.ts, not here.

import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AgentAccess } from "../../shared/agent-access.ts";
import type { WebhookDeliveryOutcome } from "../../shared/types.ts";
import { buildProductionGuardDeps } from "../../server/identity/guard-deps.ts";
import type { GuardDeps } from "../../server/identity/guards.ts";
import { createWebhookDeliveryStore } from "../../server/webhooks/deliveries.ts";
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

const SPEC = readFileSync(join(import.meta.dir, "Webhooks.tla"), "utf8");
const DEFS = parseConformanceBlock(SPEC);

function def(name: string) {
  const value = DEFS.get(name);
  if (!value) throw new Error(`${name} is not in the conformance block`);
  return value;
}

// --- WHO_MAY -----------------------------------------------------------------

const ROOMS = [1, 2];
const OFFICE_OWNER: MemberSpec = { id: 1, owner: true, rooms: [], os: 0 };
const OWNER: MemberSpec = { id: 2, owner: false, rooms: [1], os: 0 };
const OTHER_MEMBER: MemberSpec = { id: 3, owner: false, rooms: [2], os: 0 };
const MEMBERS = [OFFICE_OWNER, OWNER, OTHER_MEMBER];

const HOOK = "wh_00000000000000a1";
// Agents: 1 made the hook and is its target, 2 is another agent of the
// owner, 3 is an agent of the other member, 4 an agent of the office owner.
const MAKER = 1;
const agentSpec = (
  id: number,
  m: MemberSpec,
  stop: AgentAccess,
  room: number,
): IdentSpec => ({ kind: "agent", m, id, stop, room });

const PRINCIPALS: Record<string, IdentSpec> = {
  owner: { kind: "user", m: OWNER },
  officeOwner: { kind: "user", m: OFFICE_OWNER },
  otherMember: { kind: "user", m: OTHER_MEMBER },
  makerStandard: agentSpec(MAKER, OWNER, "standard", 1),
  makerChat: agentSpec(MAKER, OWNER, "chat", 1),
  ownerAgent: agentSpec(2, OWNER, "standard", 1),
  otherAgent: agentSpec(3, OTHER_MEMBER, "standard", 2),
  officeOwnerAgent: agentSpec(4, OFFICE_OWNER, "standard", 2),
  tokenArea: { kind: "token", m: OWNER, lim: null },
  // A limited token with every area but webhooks.
  tokenNoArea: {
    kind: "token",
    m: OWNER,
    lim: { areas: { agents: "write", tasks: "write", schedules: "write" } },
  },
};

// The model's operation -> the route that decides it.
const OPERATIONS: Record<string, string> = {
  createSecret: "webhooks.create",
  readSecret: "webhooks.readSecret",
  rotateSecret: "webhooks.rotateSecret",
  update: "webhooks.update",
  delete: "webhooks.delete",
};

// The office the guards read. The acting agent is live with the stop its
// spec names (the maker at chat is the same agent as the maker at Standard).
function officeFor(x: IdentSpec): GuardDeps {
  const stopOf = (id: number): AgentAccess =>
    x.kind === "agent" && x.id === id ? x.stop : "standard";
  const agents = [
    { id: MAKER, m: OWNER, room: 1 },
    { id: 2, m: OWNER, room: 1 },
    { id: 3, m: OTHER_MEMBER, room: 2 },
    { id: 4, m: OFFICE_OWNER, room: 2 },
  ].map((a) => ({
    id: agentId(a.id),
    roomId: roomId(a.room),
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
    listWebhooks: () => [
      { id: HOOK, userId: userId(OWNER.id), createdByAgentId: agentId(MAKER) },
    ],
    // isomux-office.ts: a hook's room is its target agent's room.
    resourceRoomId: (kind, id) =>
      kind === "webhook" && id === HOOK ? roomId(1) : null,
    apiTokenHeardFrom: () => false,
  });
}

describe("Webhooks.tla WHO_MAY", () => {
  const table = def("WHO_MAY");
  if (table.kind !== "set") throw new Error("WHO_MAY: expected a set");
  const model = table.items
    .map((pair) => strings(pair, "WHO_MAY"))
    .map(([principal, op]) => `${principal} ${op}`)
    .sort();

  it("names only the principals and operations the test knows", () => {
    for (const row of model) {
      const [principal, op] = row.split(" ");
      expect({ row, principal: principal in PRINCIPALS }).toEqual({
        row,
        principal: true,
      });
      expect({ row, op: op in OPERATIONS }).toEqual({ row, op: true });
    }
  });

  it("equals the server's route guards, in both directions", () => {
    const server: string[] = [];
    for (const [principal, x] of Object.entries(PRINCIPALS))
      for (const [op, opId] of Object.entries(OPERATIONS)) {
        const params: Record<string, string> =
          op === "createSecret" ? {} : { id: HOOK };
        if (executorAllows(x, opId, params, {}, officeFor(x)))
          server.push(`${principal} ${op}`);
      }
    expect(model).toEqual(server.sort());
  });
});

// --- RETRYABLE and OUTCOMES ---------------------------------------------------

// Every final outcome of the code's type. A new outcome fails the type
// check here until it is listed, and then this test until the model has it.
const FINAL: Record<Exclude<WebhookDeliveryOutcome, "pending">, true> = {
  ping: true,
  bad_payload: true,
  no_match: true,
  dispatch_limited: true,
  target_unavailable: true,
  dispatched: true,
};

let dir: string | null = null;
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = null;
});

describe("Webhooks.tla RETRYABLE and OUTCOMES", () => {
  it("lists every final outcome of the code", () => {
    expect(stringSet(def("OUTCOMES"), "OUTCOMES")).toEqual(
      Object.keys(FINAL).sort(),
    );
  });

  it("a later copy of a body retries exactly after a RETRYABLE outcome", () => {
    dir = mkdtempSync(join(tmpdir(), "formal-webhooks-"));
    const store = createWebhookDeliveryStore({ dir, now: () => 1_000 });
    const retried: string[] = [];
    for (const outcome of Object.keys(FINAL) as (keyof typeof FINAL)[]) {
      const input = {
        bodyHash: `sha256:${outcome}`,
        bodySize: 1,
        event: "push",
        deliveryId: "d",
      };
      const first = store.claim(HOOK, input);
      if (first.kind !== "new") throw new Error(`${outcome}: not a new row`);
      expect(
        store.settle(first.log, first.row.id, {
          outcome,
          status: 200,
          ruleIndex: null,
          args: null,
          target: null,
          detail: null,
        }),
      ).toBe(true);
      const again = store.claim(HOOK, input);
      expect({ outcome, kind: again.kind }).not.toEqual({
        outcome,
        kind: "new",
      });
      if (again.kind === "retry") retried.push(outcome);
    }
    expect(retried.sort()).toEqual(stringSet(def("RETRYABLE"), "RETRYABLE"));
  });
});

describe("Webhooks.tla conformance block", () => {
  it("holds only definitions the model reads", () => {
    const model = afterBlock(SPEC);
    for (const name of DEFS.keys())
      expect({ name, read: new RegExp(`\\b${name}\\b`).test(model) }).toEqual({
        name,
        read: true,
      });
  });
});
