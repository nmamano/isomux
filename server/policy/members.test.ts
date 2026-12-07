// member.change (task 00d83732 slice 22): who revokes a sign-in link or a
// session, and who changes a member's role or access. Cedar decides on two
// actor booleans and one target boolean; no shadow (the PM's standing ruling
// for finite facts), so these grids are the check. The oracle is the TS as
// it decided before the switch, frozen in
// server/test-support/members-frozen.ts. No answer changes. The routes and
// the step asks that name a member for the same change are
// server/test-support/members-office.test.ts.

import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";

import type { TokenScope } from "../identity/index.ts";
import {
  frozenInviteOwnerOrSelf,
  frozenSessionOwnerOrSelf,
  frozenUpdateRefusal,
} from "../test-support/members-frozen.ts";
import {
  plantFactsInvalid,
  restorePlantedPolicies,
} from "../test-support/policy-plant.ts";
import { loadCedarPolicies, restoreShippedCedarPolicies } from "./cedar.ts";
import {
  decide,
  onDecision,
  POLICY_FACTS_INVALID,
  POLICY_IDS,
  type PolicyRequest,
} from "./core.ts";
import { memberChange, type MemberUse } from "./members.ts";
import { takePolicyEvents } from "./policy-events.ts";
import { PROPERTY_CHECKS } from "./proofs.ts";

beforeAll(() => {
  loadCedarPolicies();
}, 30_000);

afterEach(() => {
  restorePlantedPolicies();
  restoreShippedCedarPolicies();
  takePolicyEvents();
});

type MemberRequest = Extract<PolicyRequest, { action: "member.change" }>;

const USES: MemberUse[] = ["invite-revoke", "session-revoke", "role", "access"];
const REVOKES = new Set<string>(["invite-revoke", "session-revoke"]);
const SCOPES: TokenScope[] = ["user", "agent", "cron-run", "app", "api"];

function outcome(req: PolicyRequest): "allow" | "deny" | "invalid" {
  const d = decide(req);
  if (d.allow) return "allow";
  return d.code === POLICY_FACTS_INVALID ? "invalid" : "deny";
}

// The member.change decisions while fn runs.
function decided<T>(fn: () => T): { value: T; requests: MemberRequest[] } {
  const requests: MemberRequest[] = [];
  const off = onDecision((r) => {
    if (r.action === "member.change") requests.push(r);
  });
  try {
    return { value: fn(), requests };
  } finally {
    off();
  }
}

// ------------------------------------------------- the facts, restated

interface Facts {
  use: string;
  isOfficeOwner: boolean;
  userScope: boolean;
  own: boolean;
}

const request = (f: Facts): MemberRequest => ({
  action: "member.change",
  principal: { isOfficeOwner: f.isOfficeOwner, userScope: f.userScope },
  resource: { use: f.use, own: f.own },
  context: {},
});

// The facts the loader can give (round 2): one of the four uses; own only
// on a revoke use and only below office owner.
const valid = (f: Facts) =>
  (USES as string[]).includes(f.use) &&
  (!f.own || (REVOKES.has(f.use) && !f.isOfficeOwner));

// The old rules restated on the facts: a revoke for an office owner or the
// caller's own; a role or access change for an office owner in a "user"
// scope.
const old = (f: Facts) =>
  REVOKES.has(f.use)
    ? f.isOfficeOwner || f.own
    : f.userScope && f.isOfficeOwner;

function* everyFacts(): Generator<Facts> {
  for (const use of [...USES, "nope"])
    for (const isOfficeOwner of [false, true])
      for (const userScope of [false, true])
        for (const own of [false, true])
          yield { use, isOfficeOwner, userScope, own };
}

describe("member.change: the Cedar rules on every combination of facts", () => {
  // MUTANT: any term of the permit or of member-facts-invalid (dies on its
  // cells).
  test("valid facts answer as the old TS rule, every other combination is policy_facts_invalid", () => {
    const wrong: string[] = [];
    const seen = new Set<string>();
    for (const f of everyFacts()) {
      const want = !valid(f) ? "invalid" : old(f) ? "allow" : "deny";
      const got = outcome(request(f));
      if (got !== want)
        wrong.push(`${JSON.stringify(f)}: ${got}, want ${want}`);
      seen.add(`${f.use} ${want}`);
    }
    expect(wrong).toEqual([]);
    // The grid's own coverage: each use both admits and refuses.
    for (const use of USES)
      expect([use, seen.has(`${use} allow`), seen.has(`${use} deny`)]).toEqual([
        use,
        true,
        true,
      ]);
    takePolicyEvents();
  });
});

// --------------------------------------------- the loader, end to end

describe("member.change: the loader and its decision against the frozen TS", () => {
  // MUTANT: own read for an office owner or on "role" and "access" (dies on
  // the read count, and on role/access as facts-invalid); userScope from
  // the record role or always true; a revoke that needs userScope.
  test.each(["invite-revoke", "session-revoke"] as const)(
    "%s: memberChange answers as the frozen precondition, for every scope, role and list answer, and reads the list only below office owner",
    (use) => {
      const wrong: string[] = [];
      for (const scope of SCOPES)
        for (const role of ["owner", "member"] as const)
          for (const listed of [false, true]) {
            const user = { id: "u1", role };
            const list = () =>
              listed ? [{ tokenPrefix: "p1", sessionPrefix: "p1" }] : [];
            const want =
              (use === "invite-revoke"
                ? frozenInviteOwnerOrSelf(
                    {
                      identity: { userId: "u1" },
                      params: { tokenPrefix: "p1" },
                    },
                    () => user,
                    list,
                  )
                : frozenSessionOwnerOrSelf(
                    {
                      identity: { userId: "u1" },
                      params: { sessionPrefix: "p1" },
                    },
                    () => user,
                    list,
                  )) === null;
            let reads = 0;
            const got = decided(() =>
              memberChange({
                use,
                identity: { scope },
                isOfficeOwner: role === "owner",
                own: () => {
                  reads++;
                  return listed;
                },
              }),
            );
            const cell = `${scope} ${role} listed=${listed}`;
            if (got.value !== want) wrong.push(`${cell}: ${String(got.value)}`);
            if (got.requests.length !== 1)
              wrong.push(`${cell}: ${got.requests.length} decisions`);
            if (reads !== (role === "owner" ? 0 : 1))
              wrong.push(`${cell}: ${reads} list reads`);
          }
      expect(wrong).toEqual([]);
      expect(takePolicyEvents()).toEqual([]);
    },
  );

  test.each([
    ["role", { role: "owner" }],
    ["access", { allowedRooms: [] }],
    ["access", { pack: null }],
  ] as const)(
    "%s (%j): memberChange answers as the frozen users.update check, for every scope and caller role, and reads no own",
    (use, changes) => {
      const wrong: string[] = [];
      for (const scope of SCOPES)
        for (const role of ["owner", "member", null] as const) {
          const want =
            frozenUpdateRefusal(changes, { scope, userId: "u1" }, () =>
              role ? { id: "u1", role } : undefined,
            ) === null;
          let reads = 0;
          const got = decided(() =>
            memberChange({
              use,
              identity: { scope },
              isOfficeOwner: role === "owner",
              own: () => {
                reads++;
                return true;
              },
            }),
          );
          const cell = `${scope} ${String(role)}`;
          if (got.value !== want) wrong.push(`${cell}: ${String(got.value)}`);
          if (got.requests.length !== 1 || reads !== 0)
            wrong.push(
              `${cell}: ${got.requests.length} decisions, ${reads} reads`,
            );
        }
      expect(wrong).toEqual([]);
      expect(takePolicyEvents()).toEqual([]);
    },
  );
});

// ------------------------------------------------- a failure of the core

describe("member.change: a failure of the policy core is a failure, never an answer", () => {
  // MUTANT: a failure read as allowed or as refused.
  test.each(USES)("a failure on %s: memberChange returns the code", (use) => {
    const input = {
      use,
      identity: { scope: "user" as const },
      isOfficeOwner: true,
    };
    // The enabling condition: unplanted, an office owner passes every use.
    expect(memberChange(input)).toBe(true);
    plantFactsInvalid(POLICY_IDS.memberFactsInvalid, use);
    expect([use, memberChange(input)]).toEqual([use, POLICY_FACTS_INVALID]);
    const events = takePolicyEvents();
    expect(events.map((e) => [String(e.kind), e.action])).toEqual([
      ["facts-invalid", "member.change"],
    ]);
  });
});

describe("member.change: properties", () => {
  test("member.change has properties that must hold, and their files exist", () => {
    const checks = PROPERTY_CHECKS.filter(
      (c) => c.action === "member.change" && c.expect === "holds",
    );
    expect(checks.length).toBeGreaterThanOrEqual(2);
    const missing = checks
      .map((c) => c.property)
      .filter((p) => !existsSync(join(import.meta.dir, "properties", p)));
    expect(missing).toEqual([]);
  });
});
