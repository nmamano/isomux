// step.name, the facts (task 00d83732 slice 18b): rules/step.cedar on every
// combination of facts, against the old TS rules restated on the facts, and
// the facts no step can have. The 12 sites run through the real create in
// server/step-asks-naming.test.ts, against the TS frozen in
// server/test-support/step-naming-frozen.ts.

import { beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { loadCedarPolicies } from "./cedar.ts";
import { decide, POLICY_FACTS_INVALID, type PolicyRequest } from "./core.ts";
import { takePolicyEvents } from "./policy-events.ts";
import { PROPERTY_CHECKS } from "./proofs.ts";

beforeAll(() => {
  loadCedarPolicies();
}, 30_000);

type StepReq = Extract<PolicyRequest, { action: "step.name" }>;

const KINDS = [
  "sign-in-link-extend",
  "member-email",
  "provider-sign-in",
  "mcp-sign-in",
  "browser-pairing",
  "github-link",
  "member-sessions",
  "sign-in-links-revoke",
  "session-revoke",
  "api-token-revoke",
  "member-role",
] as const;
const SCOPED = new Set<string>(["provider-sign-in", "mcp-sign-in"]);
const SELF = new Set<string>([
  "member-sessions",
  "sign-in-links-revoke",
  "session-revoke",
  "api-token-revoke",
]);

interface Facts {
  userId: string;
  isOfficeOwner: boolean;
  kind: string;
  scope: string;
  managerId: string;
  targetId: string;
}

const req = (f: Facts): StepReq => ({
  action: "step.name",
  principal: { userId: f.userId, isOfficeOwner: f.isOfficeOwner },
  resource: {
    kind: f.kind,
    scope: f.scope,
    managerId: f.managerId,
    targetId: f.targetId,
  },
  context: {},
});

const managerOnly = (f: Facts) =>
  f.kind === "browser-pairing" ||
  (f.kind === "provider-sign-in" && f.scope === "personal");

// The facts the loader can give, as agreed in the design (D1, D3): a
// member id; a kind of the 11; a scope exactly on the two sign-in kinds; a
// manager only where read, and always on a personal MCP sign-in (the 409
// no_manager comes first); a target exactly on the self kinds; the owner
// role never on the manager-only kinds.
function valid(f: Facts): boolean {
  return (
    f.userId !== "" &&
    (KINDS as readonly string[]).includes(f.kind) &&
    (SCOPED.has(f.kind)
      ? f.scope === "personal" || f.scope === "office"
      : f.scope === "") &&
    (f.managerId === "" ||
      f.kind === "browser-pairing" ||
      f.scope === "personal") &&
    !(
      f.kind === "mcp-sign-in" &&
      f.scope === "personal" &&
      f.managerId === ""
    ) &&
    SELF.has(f.kind) === (f.targetId !== "") &&
    !(f.isOfficeOwner && managerOnly(f))
  );
}

// The old TS rules (server/test-support/step-naming-frozen.ts), restated on
// the facts.
function oldRule(f: Facts): boolean {
  if (managerOnly(f)) return f.managerId === f.userId;
  if (f.kind === "mcp-sign-in" && f.scope === "personal")
    return f.managerId === f.userId || f.isOfficeOwner;
  if (SELF.has(f.kind)) return f.targetId === f.userId || f.isOfficeOwner;
  return f.isOfficeOwner;
}

function* everyFacts(): Generator<Facts> {
  for (const kind of [...KINDS, "sign-in-link"])
    for (const scope of ["", "personal", "office", "room"])
      for (const userId of ["", "u-m"])
        for (const managerId of ["", "u-m", "u-x"])
          for (const targetId of ["", "u-m", "u-x"])
            for (const isOfficeOwner of [false, true])
              yield { userId, isOfficeOwner, kind, scope, managerId, targetId };
}

describe("step.name: the Cedar rules on every combination of facts", () => {
  // MUTANT: any term of the step-name permit or of step-facts-invalid (dies
  // on its cells).
  test("valid facts answer as the old TS rule, and every other combination is policy_facts_invalid", () => {
    const wrong: string[] = [];
    let allowed = 0;
    let refused = 0;
    for (const f of everyFacts()) {
      const d = decide(req(f));
      const got = d.allow
        ? "allow"
        : d.code === POLICY_FACTS_INVALID
          ? "invalid"
          : "deny";
      const want = !valid(f) ? "invalid" : oldRule(f) ? "allow" : "deny";
      if (got !== want)
        wrong.push(`${JSON.stringify(f)}: ${got}, want ${want}`);
      if (want === "allow") allowed++;
      if (want === "deny") refused++;
    }
    expect(wrong.slice(0, 20)).toEqual([]);
    // The grid's own coverage: both answers occur on valid facts.
    expect([allowed > 0, refused > 0]).toEqual([true, true]);
    takePolicyEvents();
  });
});

describe("step.name: the facts no step has", () => {
  type Row = [string, Facts, Partial<Facts>];
  const base = (kind: string, over: Partial<Facts> = {}): Facts => ({
    userId: "u-m",
    isOfficeOwner: false,
    kind,
    scope: "",
    managerId: "",
    targetId: "",
    ...over,
  });
  // Each row spoils one condition only: the facts before it are valid.
  const ROWS: Row[] = [
    ["no member id", base("member-role"), { userId: "" }],
    [
      "a kind with no naming rule",
      base("member-role"),
      { kind: "sign-in-link" },
    ],
    [
      "a sign-in with no scope",
      base("provider-sign-in", { scope: "office" }),
      { scope: "" },
    ],
    [
      "a sign-in with another scope",
      base("mcp-sign-in", { scope: "office" }),
      { scope: "room" },
    ],
    ["a scope on another kind", base("github-link"), { scope: "room" }],
    ["a manager on an owner kind", base("github-link"), { managerId: "u-x" }],
    [
      "a manager on an office sign-in",
      base("mcp-sign-in", { scope: "office" }),
      { managerId: "u-x" },
    ],
    [
      "a personal MCP sign-in with no manager",
      base("mcp-sign-in", { scope: "personal", managerId: "u-x" }),
      { managerId: "" },
    ],
    [
      "a self kind with no target",
      base("session-revoke", { targetId: "u-x" }),
      { targetId: "" },
    ],
    ["a target on another kind", base("member-email"), { targetId: "u-x" }],
    [
      "the owner role on the browser pairing",
      base("browser-pairing", { managerId: "u-x" }),
      { isOfficeOwner: true },
    ],
    [
      "the owner role on a personal provider sign-in",
      base("provider-sign-in", { scope: "personal", managerId: "u-x" }),
      { isOfficeOwner: true },
    ],
  ];
  // MUTANT: drop one condition of step-facts-invalid (dies on its row).
  test.each(ROWS)(
    "%s: a deny with policy_facts_invalid, recorded as its own kind",
    (_name, facts, spoil) => {
      const before = decide(req(facts));
      expect(before.allow || before.code !== POLICY_FACTS_INVALID).toBe(true);
      takePolicyEvents();
      const d = decide(req({ ...facts, ...spoil }));
      expect([d.allow, d.allow ? null : d.code]).toEqual([
        false,
        POLICY_FACTS_INVALID,
      ]);
      expect(takePolicyEvents().map((e) => [String(e.kind), e.action])).toEqual(
        [["facts-invalid", "step.name"]],
      );
    },
  );
});

describe("step.name: the proofs", () => {
  test("the action has a property that must hold, and its file exists", () => {
    const checks = PROPERTY_CHECKS.filter(
      (c) => c.action === "step.name" && c.expect === "holds",
    );
    expect(checks.length).toBeGreaterThan(0);
    const missing = checks
      .map((c) => c.property)
      .filter((p) => !existsSync(join(import.meta.dir, "properties", p)));
    expect(missing).toEqual([]);
  });
});
