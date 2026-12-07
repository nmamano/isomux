// capability.hold (task 00d83732 slice 23, row 1): the capability set of each
// holder class. Cedar decides on three holder facts and the capability name;
// no shadow (the PM's standing ruling for finite facts), so these grids are
// the check. The oracle is the TS as it gave the sets before the switch,
// frozen in server/test-support/capabilities-frozen.ts. No set changes. The
// memo, the boot warm-up and the identity builders are here too; the HTTP
// sites, the broker and the boot of a real office are
// server/test-support/capabilities-office.test.ts.

import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { appIdentityFromToken, createAppTokenStore } from "../app-tokens.ts";
import type { AgentAccess } from "../../shared/agent-access.ts";
import { identityFromSession } from "../identity/session.ts";
import {
  _testResetTokens,
  mintAgentToken,
  mintRunToken,
  resolveToken,
} from "../identity/tokens.ts";
import {
  FROZEN_API_CAPABILITIES,
  FROZEN_APP_CAPABILITIES,
  FROZEN_RUN_CAPABILITIES,
  FROZEN_USER_CAPABILITIES,
  frozenAgentCapabilities,
  frozenAppCapabilities,
} from "../test-support/capabilities-frozen.ts";
import {
  plantFactsInvalid,
  restorePlantedPolicies,
} from "../test-support/policy-plant.ts";
import {
  loadCedarPolicies,
  restoreShippedCedarPolicies,
  setCedarPoliciesForTest,
  shippedPolicyText,
  unloadCedarPoliciesForTest,
} from "./cedar.ts";
import {
  agentCapabilities,
  apiCapabilities,
  appCapabilities,
  CAP_HOLDER_CLASSES,
  CAPABILITIES,
  capabilityFailureCode,
  CapabilityPolicyFailure,
  capabilitySet,
  runCapabilities,
  userCapabilities,
  warmCapabilities,
  type CapHolder,
} from "./capabilities.ts";
import {
  decide,
  onDecision,
  POLICY_ENGINE_ERROR,
  POLICY_FACTS_INVALID,
  POLICY_IDS,
  type PolicyRequest,
} from "./core.ts";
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

type HoldRequest = Extract<PolicyRequest, { action: "capability.hold" }>;

// The 8 holder classes, stated here and not read from the module under test.
const CLASSES: { label: string; holder: CapHolder }[] = [
  { label: "user", holder: { kind: "user" } },
  { label: "api", holder: { kind: "api" } },
  { label: "agent", holder: { kind: "agent", privileged: false } },
  { label: "privileged agent", holder: { kind: "agent", privileged: true } },
  { label: "cron run", holder: { kind: "cron-run" } },
  { label: "app alone", holder: { kind: "app", ownerAgent: false } },
  {
    label: "app of an agent",
    holder: { kind: "app", ownerAgent: true, privileged: false },
  },
  {
    label: "app of a privileged agent",
    holder: { kind: "app", ownerAgent: true, privileged: true },
  },
];

// The frozen set of a holder class.
function frozen(h: CapHolder): readonly string[] {
  switch (h.kind) {
    case "user":
      return FROZEN_USER_CAPABILITIES;
    case "api":
      return FROZEN_API_CAPABILITIES;
    case "agent":
      return frozenAgentCapabilities(h.privileged === true);
    case "cron-run":
      return FROZEN_RUN_CAPABILITIES;
    case "app":
      return h.ownerAgent === true
        ? frozenAppCapabilities(frozenAgentCapabilities(h.privileged === true))
        : FROZEN_APP_CAPABILITIES;
  }
}

const sorted = (xs: readonly string[]) => [...xs].sort();
const key = (h: CapHolder) =>
  `${h.kind}|${h.privileged === true}|${h.ownerAgent === true}`;

const request = (
  kind: string,
  privileged: boolean,
  ownerAgent: boolean,
  name: string,
): HoldRequest => ({
  action: "capability.hold",
  principal: { kind, privileged, ownerAgent },
  resource: { name },
  context: {},
});

function outcome(req: PolicyRequest): "allow" | "deny" | "invalid" {
  const d = decide(req);
  if (d.allow) return "allow";
  return d.code === POLICY_FACTS_INVALID ? "invalid" : "deny";
}

// The capability.hold decisions while fn runs.
function holdsAsked<T>(fn: () => T): { value: T; count: number } {
  let count = 0;
  const off = onDecision((r) => {
    if (r.action === "capability.hold") count++;
  });
  try {
    return { value: fn(), count };
  } finally {
    off();
  }
}

// A new rules load: the memo of the previous one no longer answers.
const freshLoad = () => setCedarPoliciesForTest(shippedPolicyText());

// The failure a call threw, or null.
function thrown(fn: () => unknown): unknown {
  try {
    fn();
    return null;
  } catch (err) {
    return err;
  }
}

describe("capability.hold: the Cedar rules on every combination of facts", () => {
  test("the 8 classes answer as the frozen sets; every other holder and an unknown name is policy_facts_invalid", () => {
    const kinds = ["user", "api", "agent", "cron-run", "app", "member", ""];
    const names = [...CAPABILITIES, "unknown:cap", ""];
    const valid = new Set(CLASSES.map((c) => key(c.holder)));
    const wrong: string[] = [];
    let validCells = 0;
    let allowCells = 0;
    for (const kind of kinds)
      for (const privileged of [false, true])
        for (const ownerAgent of [false, true]) {
          const k = key({
            kind: kind as CapHolder["kind"],
            privileged,
            ownerAgent,
          });
          const holder = valid.has(k)
            ? CLASSES.find((c) => key(c.holder) === k)!.holder
            : null;
          for (const name of names) {
            const known = (CAPABILITIES as readonly string[]).includes(name);
            const want =
              holder && known
                ? frozen(holder).includes(name)
                  ? "allow"
                  : "deny"
                : "invalid";
            if (want !== "invalid") validCells++;
            if (want === "allow") allowCells++;
            const got = outcome(request(kind, privileged, ownerAgent, name));
            if (got !== want)
              wrong.push(`${k} ${name || "(empty)"}: ${got}, want ${want}`);
          }
        }
    // The grid reaches every class and name, and allows exactly the frozen
    // cells.
    expect([validCells, allowCells]).toEqual([
      8 * 53,
      CLASSES.reduce((n, c) => n + new Set(frozen(c.holder)).size, 0),
    ]);
    expect(wrong).toEqual([]);
  });

  test("the names are the 53 capabilities, each held by some class", () => {
    expect(new Set(CAPABILITIES).size).toBe(53);
    const held = new Set(CLASSES.flatMap((c) => frozen(c.holder)));
    expect(sorted([...held])).toEqual(sorted(CAPABILITIES));
  });
});

describe("capability.hold: capabilitySet and the wrappers", () => {
  test("each class gets its frozen set, in the order of CAPABILITIES", () => {
    const got = CLASSES.map((c) => [c.label, [...capabilitySet(c.holder)]]);
    const want = CLASSES.map((c) => [
      c.label,
      CAPABILITIES.filter((n) => frozen(c.holder).includes(n)),
    ]);
    expect(got).toEqual(want);
    // An absent flag is false.
    expect(sorted(capabilitySet({ kind: "agent" }))).toEqual(
      sorted(frozenAgentCapabilities(false)),
    );
    expect(sorted(capabilitySet({ kind: "app" }))).toEqual(
      sorted(FROZEN_APP_CAPABILITIES),
    );
  });

  test("each wrapper gives its class's frozen set", () => {
    const got = {
      user: sorted(userCapabilities()),
      api: sorted(apiCapabilities()),
      agent: sorted(agentCapabilities(false)),
      privileged: sorted(agentCapabilities(true)),
      run: sorted(runCapabilities()),
      appAlone: sorted(appCapabilities(null)),
      appOfAgent: sorted(appCapabilities(false)),
      appOfPrivileged: sorted(appCapabilities(true)),
    };
    expect(got).toEqual({
      user: sorted(FROZEN_USER_CAPABILITIES),
      api: sorted(FROZEN_API_CAPABILITIES),
      agent: sorted(frozenAgentCapabilities(false)),
      privileged: sorted(frozenAgentCapabilities(true)),
      run: sorted(FROZEN_RUN_CAPABILITIES),
      appAlone: sorted(FROZEN_APP_CAPABILITIES),
      appOfAgent: sorted(frozenAppCapabilities(frozenAgentCapabilities(false))),
      appOfPrivileged: sorted(
        frozenAppCapabilities(frozenAgentCapabilities(true)),
      ),
    });
  });
});

describe("capability.hold: the memo", () => {
  test("53 decisions on the first build of a class after a rules load, 0 after; a new load builds again", () => {
    freshLoad();
    const first = holdsAsked(() => capabilitySet({ kind: "user" }));
    const again = holdsAsked(() => capabilitySet({ kind: "user" }));
    const other = holdsAsked(() => capabilitySet({ kind: "api" }));
    const otherAgain = holdsAsked(() => capabilitySet({ kind: "api" }));
    freshLoad();
    const afterLoad = holdsAsked(() => capabilitySet({ kind: "user" }));
    expect([
      first.count,
      again.count,
      other.count,
      otherAgain.count,
      afterLoad.count,
    ]).toEqual([53, 0, 53, 0, 53]);
    // The memo gives the same set, and each class its own.
    expect(again.value).toBe(first.value);
    expect([sorted(first.value), sorted(other.value)]).toEqual([
      sorted(FROZEN_USER_CAPABILITIES),
      sorted(FROZEN_API_CAPABILITIES),
    ]);
  });

  test("the classes have separate memo entries: the 8 builds after a load make 8 x 53 decisions", () => {
    freshLoad();
    const all = holdsAsked(() => CLASSES.map((c) => capabilitySet(c.holder)));
    const again = holdsAsked(() => CLASSES.map((c) => capabilitySet(c.holder)));
    expect([all.count, again.count]).toEqual([8 * 53, 0]);
    expect(again.value.map((s) => sorted(s))).toEqual(
      CLASSES.map((c) => sorted(frozen(c.holder))),
    );
  });
});

describe("capability.hold: a failure of the policy core", () => {
  test("a planted failure throws the code, even with a set built before the plant, and memoises nothing", () => {
    freshLoad();
    capabilitySet({ kind: "user" });
    plantFactsInvalid(POLICY_IDS.capabilityFactsInvalid);
    const err = thrown(() => capabilitySet({ kind: "user" }));
    const second = holdsAsked(() =>
      thrown(() => capabilitySet({ kind: "user" })),
    );
    expect([
      err instanceof CapabilityPolicyFailure,
      capabilityFailureCode(err),
      capabilityFailureCode(second.value),
      second.count > 0,
    ]).toEqual([true, POLICY_FACTS_INVALID, POLICY_FACTS_INVALID, true]);
    // The MCP tool path shows the error's message: it carries the code.
    expect((err as Error).message).toContain(POLICY_FACTS_INVALID);
    expect(takePolicyEvents().some((e) => e.action === "capability.hold")).toBe(
      true,
    );
    restorePlantedPolicies();
    expect(sorted(capabilitySet({ kind: "user" }))).toEqual(
      sorted(FROZEN_USER_CAPABILITIES),
    );
  });

  test("no rules loaded: policy_engine_error", () => {
    unloadCedarPoliciesForTest();
    expect(
      capabilityFailureCode(thrown(() => capabilitySet({ kind: "api" }))),
    ).toBe(POLICY_ENGINE_ERROR);
  });

  test("a holder no class has throws policy_facts_invalid: an app with no owner agent is not privileged", () => {
    const err = thrown(() =>
      capabilitySet({ kind: "app", ownerAgent: false, privileged: true }),
    );
    expect(capabilityFailureCode(err)).toBe(POLICY_FACTS_INVALID);
  });

  test("capabilityFailureCode is null for any other error", () => {
    expect(capabilityFailureCode(new Error(POLICY_FACTS_INVALID))).toBeNull();
    expect(capabilityFailureCode(null)).toBeNull();
  });
});

describe("capability.hold: the boot warm-up", () => {
  test("warmCapabilities builds the 8 classes once per rules load, through the memo", () => {
    expect(sorted(CAP_HOLDER_CLASSES.map(key))).toEqual(
      sorted(CLASSES.map((c) => key(c.holder))),
    );
    freshLoad();
    const warm = holdsAsked(() => warmCapabilities());
    const again = holdsAsked(() => warmCapabilities());
    const after = holdsAsked(() => CLASSES.map((c) => capabilitySet(c.holder)));
    expect([
      warm.value,
      warm.count,
      again.value,
      again.count,
      after.count,
    ]).toEqual([null, 8 * 53, null, 0, 0]);
  });

  test("a failure is the answer, with its code, not a throw", () => {
    plantFactsInvalid(POLICY_IDS.capabilityFactsInvalid);
    const answer = warmCapabilities();
    expect(typeof answer).toBe("string");
    expect(answer).toContain(POLICY_FACTS_INVALID);
  });
});

describe("capability.hold: the identity builders give the frozen sets", () => {
  let dir = "";
  afterEach(() => {
    _testResetTokens();
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = "";
  });

  test("a member's session, an agent token (both flags) and a run token", () => {
    _testResetTokens();
    const session = identityFromSession({ userId: "u-a", role: "member" });
    const owner = identityFromSession({ userId: "u-b", role: "owner" });
    const plain = resolveToken(mintAgentToken("a-plain", "u-a", false))!;
    const priv = resolveToken(mintAgentToken("a-priv", "u-a", true))!;
    const run = resolveToken(mintRunToken("job-1", "run-1", "u-a"))!;
    expect(
      [session, owner, plain, priv, run].map((i) => [
        i.scope,
        sorted(i.capabilities),
      ]),
    ).toEqual([
      ["user", sorted(FROZEN_USER_CAPABILITIES)],
      ["user", sorted(FROZEN_USER_CAPABILITIES)],
      ["agent", sorted(frozenAgentCapabilities(false))],
      ["agent", sorted(frozenAgentCapabilities(true))],
      ["cron-run", sorted(FROZEN_RUN_CAPABILITIES)],
    ]);
  });

  test("an app token: alone, and with a live owner agent at each stop", () => {
    dir = mkdtempSync(join(tmpdir(), "isomux-caps-app-"));
    const store = createAppTokenStore({ dir, now: () => 1000 });
    const raw = store.mint("hello", "u-a");
    const app = (owner: { userId: string; access: AgentAccess } | null) =>
      appIdentityFromToken(
        raw,
        store,
        () => ({ userId: "u-a", createdByAgentId: "a-1" }),
        () => (owner ? { agentId: "a-1", ...owner } : null),
      )!;
    const rows = [
      ["no owner agent", app(null)],
      // An owner agent of another member gives no reach.
      ["owner of another member", app({ userId: "u-b", access: "privileged" })],
      ["standard owner", app({ userId: "u-a", access: "standard" })],
      ["privileged owner", app({ userId: "u-a", access: "privileged" })],
    ] as const;
    expect(rows.map(([label, i]) => [label, sorted(i.capabilities)])).toEqual([
      ["no owner agent", sorted(FROZEN_APP_CAPABILITIES)],
      ["owner of another member", sorted(FROZEN_APP_CAPABILITIES)],
      [
        "standard owner",
        sorted(frozenAppCapabilities(frozenAgentCapabilities(false))),
      ],
      [
        "privileged owner",
        sorted(frozenAppCapabilities(frozenAgentCapabilities(true))),
      ],
    ]);
  });

  test("a failure throws from the builders, never an unknown caller (null)", () => {
    _testResetTokens();
    dir = mkdtempSync(join(tmpdir(), "isomux-caps-app-"));
    const store = createAppTokenStore({ dir, now: () => 1000 });
    const appRaw = store.mint("hello", "u-a");
    const agentRaw = mintAgentToken("a-plain", "u-a", false);
    const runRaw = mintRunToken("job-1", "run-1", "u-a");
    plantFactsInvalid(POLICY_IDS.capabilityFactsInvalid);
    const codes = [
      () => identityFromSession({ userId: "u-a", role: "member" }),
      () => resolveToken(agentRaw),
      () => resolveToken(runRaw),
      () => appIdentityFromToken(appRaw, store, () => ({ userId: "u-a" })),
    ].map((fn) => capabilityFailureCode(thrown(fn)));
    expect(codes).toEqual([
      POLICY_FACTS_INVALID,
      POLICY_FACTS_INVALID,
      POLICY_FACTS_INVALID,
      POLICY_FACTS_INVALID,
    ]);
  });
});

describe("capability.hold: properties", () => {
  test("capability.hold has 4 properties that must hold, and their files exist", () => {
    const checks = PROPERTY_CHECKS.filter(
      (c) => c.action === "capability.hold" && c.expect === "holds",
    );
    expect(checks.length).toBe(4);
    const missing = checks
      .map((c) => c.property)
      .filter((p) => !existsSync(join(import.meta.dir, "properties", p)));
    expect(missing).toEqual([]);
  });
});
