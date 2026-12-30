// Which member a step ask may name (task 00d83732 slice 18b, row 18 of
// internal-docs/policy-core-design.md): step.name at its 12 sites, through
// the real create check (createStepAsks().check: complete, then
// actionRefusal). Cedar decides (rules/step.cedar) on finite facts; no
// shadow (the PM's standing ruling for finite facts), so this grid is the
// check. The oracle is the TS as it decided before the switch, frozen in
// server/test-support/step-naming-frozen.ts. No answer changes: status,
// code and message are the old ones on every cell. The facts-level grid and
// the facts-invalid domain are in server/policy/step-asks.test.ts.

import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createAskStore } from "./asks.ts";
import { createAskFilePersistence } from "./ask-persistence.ts";
import {
  loadCedarPolicies,
  restoreShippedCedarPolicies,
  unloadCedarPoliciesForTest,
} from "./policy/cedar.ts";
import {
  onDecision,
  POLICY_ENGINE_ERROR,
  POLICY_FACTS_INVALID,
} from "./policy/core.ts";
import { takePolicyEvents } from "./policy/policy-events.ts";
import type { OAuthSignInState } from "./mcp-oauth-tokens.ts";
import { createStepAsks, type StepRunDeps } from "./step-asks.ts";
import {
  plantFactsInvalid,
  restorePlantedPolicies,
} from "./test-support/policy-plant.ts";
import {
  frozenStepNaming,
  type FrozenNamingKind,
} from "./test-support/step-naming-frozen.ts";

beforeAll(() => {
  loadCedarPolicies();
}, 30_000);

const roots: string[] = [];
afterEach(() => {
  restorePlantedPolicies();
  takePolicyEvents();
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

// An office owner, two members (Alice manages agent a1 in most cells) and a
// removed member: no record, no username, never an owner.
const OWNER = "u-owner";
const ALICE = "u-alice";
const BOB = "u-bob";
const GONE = "u-gone";
const USERS: Record<string, string> = {
  owner: OWNER,
  alice: ALICE,
  bob: BOB,
};
const NAME_OF: Record<string, string> = {
  [OWNER]: "owner",
  [ALICE]: "alice",
  [BOB]: "bob",
};

// The state every other check of the create reads. The default passes each
// of them, so a refusal comes from the naming rule alone; a test changes one
// field to reach the check after or before it.
interface World {
  extendable: boolean;
  email: string;
  mcp: { oauth: OAuthSignInState | null } | null;
  strands: boolean;
  lastOwner: boolean;
  roleByGroup: boolean;
  linksWork: boolean;
  authorize: { status: number; code: string; message: string } | null;
}
const WORLD: World = {
  extendable: true,
  email: "old@example.com",
  mcp: { oauth: "needed" },
  strands: false,
  lastOwner: false,
  roleByGroup: false,
  linksWork: true,
  authorize: null,
};

function rig(over: Partial<World> = {}) {
  const world = { ...WORLD, ...over };
  const root = mkdtempSync(join(tmpdir(), "isomux-step-naming-"));
  roots.push(root);
  const reads = { isOfficeOwner: 0, authorizeAs: 0 };
  const record = (userId: string) =>
    NAME_OF[userId]
      ? {
          name: NAME_OF[userId],
          role: userId === OWNER ? ("owner" as const) : ("member" as const),
          allowedRooms: [],
          avatarColor: "#000000",
          avatarVariant: "classic",
        }
      : null;
  const runs = {
    memberIdByName: (name: string) => USERS[name] ?? null,
    member: record,
    memberInvites: () => [
      {
        prefix: "inv1",
        createdAt: 0,
        expiresAt: 1,
        extendable: world.extendable,
      },
    ],
    memberEmail: () => world.email,
    memberSessions: () => [{ prefix: "sess1", createdAt: 0, current: false }],
    memberApiTokens: () => [],
    // tok-<username> is that member's; tok-empty is stored with no member.
    apiToken: (tokenId: string) => {
      if (tokenId === "tok-empty") return { userId: "" };
      const name = tokenId.replace(/^tok-/, "");
      return USERS[name] ? { userId: USERS[name] } : null;
    },
    authorizeAs: () => {
      reads.authorizeAs++;
      return world.authorize;
    },
    signOutStrandsOffice: () => world.strands,
    sessionRevokeStrandsOffice: () => world.strands,
    lastOwner: () => world.lastOwner,
    roleByGroup: () => world.roleByGroup,
    linksWork: () => world.linksWork,
  } as unknown as StepRunDeps;
  const steps = createStepAsks({
    asks: createAskStore({
      persistence: createAskFilePersistence(join(root, "asks.json")),
    }),
    isOfficeOwner: (userId) => {
      reads.isOfficeOwner++;
      return userId === OWNER;
    },
    providerConnected: async () => false,
    mcpServer: () => world.mcp,
    browserPaired: () => false,
    roomLinked: () => false,
    settled: () => {},
    runs,
  });
  return { steps, reads };
}

// A case of the grid: the site (kind and scope), the member the ask is
// for, the agent's manager, and the member the step changes.
interface Cell {
  kind: FrozenNamingKind;
  scope?: "personal" | "office";
  member: string;
  manager: string | null;
  target: string;
}

function body(c: Cell): Record<string, unknown> {
  switch (c.kind) {
    case "sign-in-link-extend":
    case "member-sessions":
    case "sign-in-links-revoke":
      return { kind: c.kind, username: c.target };
    case "member-email":
      return { kind: c.kind, username: c.target, email: "new@example.com" };
    case "provider-sign-in":
      return { kind: c.kind, provider: "claude", scope: c.scope };
    case "mcp-sign-in":
      return { kind: c.kind, name: "srv", scope: c.scope };
    case "browser-pairing":
    case "github-link":
      return { kind: c.kind };
    case "session-revoke":
      return { kind: c.kind, username: c.target, sessionPrefix: "sess1" };
    case "api-token-revoke":
      return { kind: c.kind, tokenId: `tok-${c.target}` };
    case "member-role":
      // A role the target does not have: the step is not done.
      return {
        kind: c.kind,
        username: c.target,
        role: c.target === "owner" ? "member" : "owner",
      };
  }
}

type Answer =
  { ok: true } | { ok: false; status: number; code: string; message?: string };

// The create check of the cell, with the step.name decisions it made and
// the lookups it read.
async function run(
  c: Cell,
  over: Partial<World> = {},
): Promise<{ answer: Answer; decisions: number; reads: Rig["reads"] }> {
  const { steps, reads } = rig(over);
  let decisions = 0;
  const off = onDecision((req) => {
    if (req.action === "step.name") decisions++;
  });
  try {
    const r = await steps.check({
      step: body(c),
      agentId: "a1",
      roomId: "r1",
      managerUserId: c.manager,
      memberUserId: c.member,
      memberNamed: true,
    });
    const answer: Answer = r.ok
      ? { ok: true }
      : { ok: false, status: r.status, code: r.code, message: r.message };
    return { answer, decisions, reads };
  } finally {
    off();
  }
}
type Rig = ReturnType<typeof rig>;

const SITES: { kind: FrozenNamingKind; scope?: "personal" | "office" }[] = [
  { kind: "sign-in-link-extend" },
  { kind: "member-email" },
  { kind: "provider-sign-in", scope: "personal" },
  { kind: "provider-sign-in", scope: "office" },
  { kind: "mcp-sign-in", scope: "personal" },
  { kind: "mcp-sign-in", scope: "office" },
  { kind: "browser-pairing" },
  { kind: "github-link" },
  { kind: "member-sessions" },
  { kind: "sign-in-links-revoke" },
  { kind: "session-revoke" },
  { kind: "api-token-revoke" },
  { kind: "member-role" },
];

const MEMBERS = [OWNER, ALICE, BOB, GONE];
const MANAGERS = [ALICE, OWNER, null];
const TARGETS = ["alice", "bob", "owner"];

function cells(): Cell[] {
  const out: Cell[] = [];
  for (const s of SITES)
    for (const member of MEMBERS)
      for (const manager of MANAGERS)
        for (const target of TARGETS)
          out.push({ ...s, member, manager, target });
  return out;
}

// The kinds whose rule reads only the manager: the office owner role is
// not read for them (lookup economy, D3 of the design).
const managerOnly = (c: Cell) =>
  c.kind === "browser-pairing" ||
  (c.kind === "provider-sign-in" && c.scope === "personal");
// A personal MCP sign-in on an agent with no manager stops at the 409
// no_manager, before the naming rule.
const noManager = (c: Cell) =>
  c.kind === "mcp-sign-in" && c.scope === "personal" && c.manager === null;

const tag = (c: Cell) =>
  `${c.kind}${c.scope ? `/${c.scope}` : ""} member=${c.member} manager=${c.manager} target=${c.target}`;

describe("step.name at the create: the grid", () => {
  // MUTANT: any term of the step-name permit (dies on its cells); a site
  // whose deny is not its old answer (status, code or message); a site that
  // passes the wrong id (the target, the manager) to the loader.
  test("every site answers as the frozen TS rule for every member, manager and target, through one step.name decision", async () => {
    const wrong: string[] = [];
    for (const c of cells()) {
      const { answer, decisions } = await run(c);
      const want: Answer = noManager(c)
        ? {
            ok: false,
            status: 409,
            code: "no_manager",
            message:
              "this agent has no manager, so it has no personal MCP servers",
          }
        : (frozenStepNaming({
            kind: c.kind,
            scope: c.scope,
            memberUserId: c.member,
            managerUserId: c.manager,
            targetUserId: USERS[c.target],
            isOfficeOwner: (id) => id === OWNER,
          }) ?? { ok: true });
      if (JSON.stringify(answer) !== JSON.stringify(want))
        wrong.push(
          `${tag(c)}: ${JSON.stringify(answer)} != ${JSON.stringify(want)}`,
        );
      // The enabling condition: Cedar decides the cell, once.
      const wantDecisions = noManager(c) ? 0 : 1;
      if (decisions !== wantDecisions)
        wrong.push(`${tag(c)}: ${decisions} step.name decisions`);
    }
    expect(wrong).toEqual([]);
    expect(takePolicyEvents()).toEqual([]);
  });

  // The grid's own coverage: each site both admits and refuses somebody,
  // so no site is a constant.
  test("each site admits some cell and refuses some cell", async () => {
    const seen = new Map<string, Set<boolean>>();
    for (const c of cells()) {
      if (noManager(c)) continue;
      const { answer } = await run(c);
      const key = `${c.kind}/${c.scope ?? ""}`;
      if (!seen.has(key)) seen.set(key, new Set());
      seen.get(key)!.add(answer.ok);
    }
    expect([...seen].filter(([, v]) => v.size !== 2).map(([k]) => k)).toEqual(
      [],
    );
    expect(seen.size).toBe(SITES.length);
  });

  // D3: the office owner role is read only where the rule reads it. The
  // eager read of every create is gone.
  // MUTANT: the eager deps.isOfficeOwner(memberUserId) back in complete()
  // of server/step-asks.ts (dies: the manager-only kinds and sign-in-link
  // read it); the loader reads it for a manager-only kind.
  test("the office owner role is read once where the rule reads it, and never for the manager-only kinds or a kind with no naming rule", async () => {
    const wrong: string[] = [];
    for (const c of cells()) {
      const { reads } = await run(c);
      const want = managerOnly(c) || noManager(c) ? 0 : 1;
      if (reads.isOfficeOwner !== want)
        wrong.push(`${tag(c)}: ${reads.isOfficeOwner} reads`);
    }
    expect(wrong).toEqual([]);
  });

  // A kind with no naming rule of its own (its route's guard decides,
  // through authorizeAs) never asks step.name and never reads the role.
  test("a sign-in-link step asks no step.name and reads no owner role", async () => {
    for (const member of [OWNER, BOB]) {
      const { steps, reads } = rig();
      let decisions = 0;
      const off = onDecision((req) => {
        if (req.action === "step.name") decisions++;
      });
      const r = await steps.check({
        step: { kind: "sign-in-link", username: "bob" },
        agentId: "a1",
        roomId: "r1",
        managerUserId: ALICE,
        memberUserId: member,
        memberNamed: true,
      });
      off();
      expect([r.ok, decisions, reads.isOfficeOwner]).toEqual([true, 0, 0]);
    }
  });

  // Who may not make the link does not hear how the member signs in.
  test("a sign-in-link step for a member whom no link signs in is refused, after the route's guard", async () => {
    const forbidden = { status: 403, code: "forbidden", message: "no" };
    const answer = async (over: Partial<World>) => {
      const r = await rig(over).steps.check({
        step: { kind: "sign-in-link", username: "bob" },
        agentId: "a1",
        roomId: "r1",
        managerUserId: ALICE,
        memberUserId: OWNER,
        memberNamed: true,
      });
      return r.ok ? "ok" : [r.status, r.code];
    };
    expect(await answer({ linksWork: false })).toEqual([
      409,
      "company_account_only",
    ]);
    expect(await answer({ linksWork: false, authorize: forbidden })).toEqual([
      403,
      "member_not_allowed",
    ]);
  });
});

describe("step.name at the create: its place among the other checks", () => {
  const code = (a: Answer) => (a.ok ? "ok" : `${a.status} ${a.code}`);

  // The checks before the rule answer first, for anybody.
  // MUTANT: the wrapper moved above the provider check, the 409
  // no_manager or the member lookup (dies: the stranger gets the 403).
  test("a bad provider, a personal MCP sign-in with no manager and an unknown member answer before the rule", async () => {
    const bad = rig();
    const provider = await bad.steps.check({
      step: { kind: "provider-sign-in", provider: "gemini", scope: "office" },
      agentId: "a1",
      roomId: "r1",
      managerUserId: ALICE,
      memberUserId: BOB,
      memberNamed: true,
    });
    expect(provider.ok ? "ok" : `${provider.status} ${provider.code}`).toBe(
      "400 invalid_request",
    );
    const mcp = await run({
      kind: "mcp-sign-in",
      scope: "personal",
      member: BOB,
      manager: null,
      target: "bob",
    });
    expect(code(mcp.answer)).toBe("409 no_manager");
    for (const kind of [
      "sign-in-link-extend",
      "member-email",
      "member-sessions",
      "member-role",
    ] as const) {
      const r = await run({
        kind,
        member: BOB,
        manager: ALICE,
        target: "nobody",
      });
      expect([kind, code(r.answer), r.decisions]).toEqual([
        kind,
        "422 unknown_member",
        0,
      ]);
    }
  });

  // The rule answers before the checks after it: a stranger never learns
  // whether the link, the email, the server, the sessions or the owners
  // would have stopped it.
  // MUTANT: the wrapper moved below the extendable link, the email
  // compare, afterComplete, the strand check or the last-owner check
  // (dies: the stranger gets the 409 or 422).
  test("a stranger gets the rule's refusal where an office owner gets the check after it", async () => {
    const pairs: [Cell, Partial<World>, string][] = [
      [
        {
          kind: "sign-in-link-extend",
          member: BOB,
          manager: ALICE,
          target: "alice",
        },
        { extendable: false },
        "409 no_extendable_link",
      ],
      [
        { kind: "member-email", member: BOB, manager: ALICE, target: "alice" },
        { email: "new@example.com" },
        "409 no_change",
      ],
      [
        {
          kind: "mcp-sign-in",
          scope: "office",
          member: BOB,
          manager: ALICE,
          target: "alice",
        },
        { mcp: null },
        "422 unknown_mcp_server",
      ],
      [
        {
          kind: "member-sessions",
          member: BOB,
          manager: ALICE,
          target: "alice",
        },
        { strands: true },
        "409 would_strand_office",
      ],
      [
        {
          kind: "session-revoke",
          member: BOB,
          manager: ALICE,
          target: "alice",
        },
        { strands: true },
        "409 would_strand_office",
      ],
      [
        { kind: "member-role", member: BOB, manager: ALICE, target: "owner" },
        { lastOwner: true },
        "409 last_owner",
      ],
      [
        { kind: "member-role", member: BOB, manager: ALICE, target: "owner" },
        { roleByGroup: true },
        "409 role_by_group",
      ],
    ];
    for (const [c, over, ownerGets] of pairs) {
      const stranger = await run(c, over);
      const frozen = frozenStepNaming({
        kind: c.kind,
        scope: c.scope,
        memberUserId: c.member,
        managerUserId: c.manager,
        targetUserId: USERS[c.target],
        isOfficeOwner: (id) => id === OWNER,
      });
      // The enabling condition: the old rule refuses the stranger.
      expect([tag(c), frozen === null]).toEqual([tag(c), false]);
      expect([tag(c), stranger.answer] as unknown[]).toEqual([tag(c), frozen]);
      const owner = await run({ ...c, member: OWNER }, over);
      expect([tag(c), code(owner.answer)]).toEqual([tag(c), ownerGets]);
    }
  });

  // authorizeAs (the route's own guard) runs after the rule, only when the
  // rule admits, and its refusal is the site's old answer.
  // MUTANT: authorizeAs before the wrapper (dies: authorizeAs read on a
  // refused cell); authorizeAs's refusal answered with another code.
  test("the route's guard runs only after the rule admits, with the site's old refusal", async () => {
    const refusal = { status: 403, code: "forbidden", message: "no" };
    const kinds = [
      "member-sessions",
      "sign-in-links-revoke",
      "session-revoke",
      "api-token-revoke",
    ] as const;
    for (const kind of kinds) {
      // Refused by the rule: the guard is not asked.
      const other = await run(
        { kind, member: BOB, manager: ALICE, target: "alice" },
        { authorize: refusal },
      );
      expect([kind, other.reads.authorizeAs]).toEqual([kind, 0]);
      // Admitted (the member's own): the guard refuses with the same answer.
      const own = await run(
        { kind, member: BOB, manager: ALICE, target: "bob" },
        { authorize: refusal },
      );
      expect([kind, own.answer, own.reads.authorizeAs]).toEqual([
        kind,
        other.answer,
        1,
      ]);
    }
    const role = await run(
      { kind: "member-role", member: BOB, manager: ALICE, target: "alice" },
      { authorize: refusal },
    );
    expect(role.reads.authorizeAs).toBe(0);
    const ownerRole = await run(
      { kind: "member-role", member: OWNER, manager: ALICE, target: "alice" },
      { authorize: refusal },
    );
    expect([ownerRole.answer, ownerRole.reads.authorizeAs]).toEqual([
      role.answer,
      1,
    ]);
  });

  // D1 of the design: a token stored with no member gives the loader an
  // empty target id, which no step has: a failure (500), never a refusal or
  // an admit, for a member and an office owner alike.
  // MUTANT: the loader passes the empty id through as a target nobody is
  // (a 422 for the member, an admit for the owner) or drops the facts
  // check of the target.
  test("a token stored with no member: 500 with policy_facts_invalid, and the guard is not asked", async () => {
    for (const member of [BOB, OWNER]) {
      const { steps, reads } = rig();
      const r = await steps.check({
        step: { kind: "api-token-revoke", tokenId: "tok-empty" },
        agentId: "a1",
        roomId: "r1",
        managerUserId: ALICE,
        memberUserId: member,
        memberNamed: true,
      });
      expect([
        member,
        r.ok ? "ok" : `${r.status} ${r.code}`,
        reads.authorizeAs,
      ]).toEqual([member, `500 ${POLICY_FACTS_INVALID}`, 0]);
    }
    takePolicyEvents();
  });
});

describe("step.name at the create: a failure of the policy core", () => {
  // Each site, for a member the rule admits and one it refuses.
  const failing = (): Cell[] =>
    SITES.flatMap((s) => [
      { ...s, member: OWNER, manager: OWNER, target: "owner" },
      { ...s, member: BOB, manager: ALICE, target: "alice" },
    ]);

  // MUTANT: nameRefusal reads a failure as an admit or as the deny (dies:
  // the owner gets ok, the stranger the old 403); a site that ignores
  // nameRefusal's 500; authorizeAs asked after a failure.
  test("step-facts-invalid fires: every site answers 500 with the code, and the guard is not asked", async () => {
    // The enabling condition: before the plant, the owner cells pass.
    for (const c of failing().filter((c) => c.member === OWNER))
      expect([tag(c), (await run(c)).answer.ok]).toEqual([tag(c), true]);
    plantFactsInvalid("step-facts-invalid");
    const wrong: string[] = [];
    for (const c of failing()) {
      const { answer, reads } = await run(c);
      const got = answer.ok ? "ok" : `${answer.status} ${answer.code}`;
      if (got !== `500 ${POLICY_FACTS_INVALID}` || reads.authorizeAs !== 0)
        wrong.push(`${tag(c)}: ${got}, guard ${reads.authorizeAs}`);
    }
    expect(wrong).toEqual([]);
    expect(
      takePolicyEvents().every(
        (e) => String(e.kind) === "facts-invalid" && e.action === "step.name",
      ),
    ).toBe(true);
  });

  test("no rules loaded: every site answers 500 with policy_engine_error", async () => {
    unloadCedarPoliciesForTest();
    try {
      const wrong: string[] = [];
      for (const c of failing()) {
        const { answer } = await run(c);
        const got = answer.ok ? "ok" : `${answer.status} ${answer.code}`;
        if (got !== `500 ${POLICY_ENGINE_ERROR}`)
          wrong.push(`${tag(c)}: ${got}`);
      }
      expect(wrong).toEqual([]);
    } finally {
      restoreShippedCedarPolicies();
      takePolicyEvents();
    }
  });
});
