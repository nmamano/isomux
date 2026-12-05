// Row 13 of the policy core, the secret family (task 00d83732 slice 13):
// which proxy connection swaps which secret (secret.swap, decided by the
// server when it builds the proxy snapshot), and which app reads which vault
// secret as a raw value (secret.appRead, app-secrets.ts envFor). Cedar
// decides (rules/secret.cedar, facts from secrets.ts); there is no shadow
// (Isomux PM's standing ruling: finite facts switch directly), so this grid
// is the check.
//
// The oracle is the TS as it decided before the switch, frozen in
// server/test-support/secrets-frozen.ts. The grid covers every connection
// kind (not a member's; a uid with one member; a uid with two) against
// office secrets and member secrets of a tied and an untied member, and every
// app (no owner; an owner) against office secrets and the secrets of its
// owner and of another member, with grants that name it, another app, or
// its name at another creation time. A part checks the snapshot's sets and
// that the proxy child reaches no policy code.

import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { AppGrant, SecretScope } from "../secret-store.ts";
import {
  loadCedarPolicies,
  restoreShippedCedarPolicies,
  setCedarPoliciesForTest,
  shippedPolicyText,
  unloadCedarPoliciesForTest,
} from "./cedar.ts";
import { decide, POLICY_FACTS_INVALID, type PolicyRequest } from "./core.ts";
import { takePolicyEvents } from "./policy-events.ts";
import { PROPERTY_CHECKS } from "./proofs.ts";
import {
  appReadAllowed,
  grantKey,
  loadAppReadFacts,
  loadSwapFacts,
  swapAllowed,
  swapSets,
} from "./secrets.ts";
import {
  frozenAppReads,
  frozenMayUse,
  type FrozenConnectionSet,
} from "../test-support/secrets-frozen.ts";

beforeAll(() => {
  loadCedarPolicies();
}, 30_000);

let planted = false;
afterEach(() => {
  if (planted) restoreShippedCedarPolicies();
  planted = false;
});

// ------------------------------------------------------------ secret.swap

// The connections: not a member's, a uid with Alice, a uid with Alice and
// Bob (task 12c796b2: members may share one).
const CONNECTIONS: { name: string; userIds: string[] | null }[] = [
  { name: "all", userIds: null },
  { name: "alice's uid", userIds: ["alice"] },
  { name: "alice and bob's uid", userIds: ["alice", "bob"] },
];
// Office, a tied member's, and an untied member's.
const PROXY_SCOPES = ["office", "user:alice", "user:bob", "user:carol"];

const frozenSet = (userIds: string[] | null): FrozenConnectionSet =>
  userIds === null
    ? { kind: "all" }
    : { kind: "member", userIds: new Set(userIds) };

describe("secret.swap: the Cedar rules", () => {
  // MUTANT: in the rules, let a member connection swap any member secret,
  // refuse an office secret to a member connection, or refuse a member
  // secret to a connection that is not a member's (each dies on the list).
  test("answer as the frozen mayUse on every connection and secret", () => {
    const wrong: string[] = [];
    const answers = new Set<boolean>();
    for (const { name, userIds } of CONNECTIONS)
      for (const scope of PROXY_SCOPES) {
        const ts = frozenMayUse(frozenSet(userIds), { scope });
        const d = decide(loadSwapFacts(userIds, { scope }));
        const live = swapAllowed(userIds, { scope });
        answers.add(ts);
        if (!d.allow && d.code !== "forbidden")
          wrong.push(`${name} / ${scope}: ${d.code} ${d.rule}`);
        else if (d.allow !== ts || (live === true) !== ts)
          wrong.push(
            `${name} / ${scope}: frozen ${ts}, Cedar ${d.allow}, live ${String(live)}`,
          );
      }
    expect(wrong).toEqual([]);
    expect([...answers].sort()).toEqual([false, true]);
    expect(takePolicyEvents()).toEqual([]);
  });

  // The facts the rules read, and every class of each: a connection that is
  // a member's or not; an office or a member secret; a member secret whose
  // member is tied to the uid or not. MUTANT: a loader that drops the ties
  // or the secret's member (dies on the table).
  test("reach every class of every fact the rules read", () => {
    const reached = new Set<string>();
    for (const { userIds } of CONNECTIONS)
      for (const scope of PROXY_SCOPES) {
        const req = loadSwapFacts(userIds, { scope });
        if (req.action !== "secret.swap") throw new Error(req.action);
        expect({
          principal: Object.keys(req.principal).sort(),
          resource: Object.keys(req.resource).sort(),
        }).toEqual({
          principal: ["member", "userIds"],
          resource: ["grants", "scope", "secretUser"],
        });
        const tie =
          req.resource.secretUser === ""
            ? "no member"
            : req.principal.userIds.includes(req.resource.secretUser)
              ? "tied"
              : "untied";
        reached.add(`${req.principal.member} ${req.resource.scope} ${tie}`);
      }
    expect([...reached].sort()).toEqual([
      "false office no member",
      "false user untied",
      "true office no member",
      "true user tied",
      "true user untied",
    ]);
  });

  // MUTANT: a rule edit that changes TS and Cedar together.
  test("the spec cells", () => {
    const allow = (userIds: string[] | null, scope: string) =>
      decide(loadSwapFacts(userIds, { scope })).allow;
    // A member connection never swaps another member's secret.
    expect(allow(["alice"], "user:bob")).toBe(false);
    expect(allow(["alice", "bob"], "user:carol")).toBe(false);
    // Its own members' and the office's.
    expect(allow(["alice", "bob"], "user:bob")).toBe(true);
    expect(allow(["alice"], "office")).toBe(true);
    // A connection that is not a member's swaps every secret.
    expect(allow(null, "user:carol")).toBe(true);
  });
});

// ------------------------------------------------------------ secret.appRead

interface App {
  name: string;
  createdAt: number;
  userId: string | null;
}
const APPS: App[] = [
  { name: "bot", createdAt: 1, userId: "alice" },
  { name: "bot", createdAt: 1, userId: null },
];
const APP_SCOPES: SecretScope[] = [
  { kind: "office" },
  { kind: "user", userId: "alice" },
  { kind: "user", userId: "bob" },
];
// Grants: none, this app, its name at another creation time, another name
// at its creation time, and this app among others.
const GRANTS: AppGrant[][] = [
  [],
  [{ name: "bot", createdAt: 1 }],
  [{ name: "bot", createdAt: 0 }],
  [{ name: "web", createdAt: 1 }],
  [
    { name: "web", createdAt: 1 },
    { name: "bot", createdAt: 1 },
  ],
];
const scopeName = (s: SecretScope) =>
  s.kind === "office" ? "office" : `user:${s.userId}`;

describe("secret.appRead: the Cedar rules", () => {
  // MUTANT: in the rules, give an app a member secret of a member who does
  // not own it, give an app with no owner a member secret, or drop the
  // grant (each dies on the list).
  test("answer as the frozen envFor on every app, scope and grant list", () => {
    const wrong: string[] = [];
    const answers = new Set<boolean>();
    for (const app of APPS)
      for (const scope of APP_SCOPES)
        for (const grants of GRANTS) {
          const cell = `${app.userId ?? "no owner"} / ${scopeName(scope)} / ${JSON.stringify(grants)}`;
          const ts = frozenAppReads(app, scope, grants);
          const d = decide(loadAppReadFacts(app, scope, grants));
          const live = appReadAllowed(app, scope, grants);
          answers.add(ts);
          if (!d.allow && d.code !== "forbidden")
            wrong.push(`${cell}: ${d.code} ${d.rule}`);
          else if (d.allow !== ts || (live === true) !== ts)
            wrong.push(
              `${cell}: frozen ${ts}, Cedar ${d.allow}, live ${String(live)}`,
            );
        }
    expect(wrong).toEqual([]);
    expect([...answers].sort()).toEqual([false, true]);
    expect(takePolicyEvents()).toEqual([]);
  });

  // MUTANT: a loader that drops the owner, the secret's member, or the
  // grants, or keys a grant by name only (dies on the table).
  test("reach every class of every fact the rules read", () => {
    const reached = new Set<string>();
    for (const app of APPS)
      for (const scope of APP_SCOPES)
        for (const grants of GRANTS) {
          const req = loadAppReadFacts(app, scope, grants);
          if (req.action !== "secret.appRead") throw new Error(req.action);
          expect({
            principal: Object.keys(req.principal).sort(),
            resource: Object.keys(req.resource).sort(),
          }).toEqual({
            principal: ["appKey", "appOwner"],
            resource: ["grants", "scope", "secretUser"],
          });
          const { appOwner } = req.principal;
          const { secretUser } = req.resource;
          const owner =
            appOwner === "" && secretUser === ""
              ? "both-empty"
              : appOwner === ""
                ? "owner-empty"
                : secretUser === ""
                  ? "secret-empty"
                  : appOwner === secretUser
                    ? "equal"
                    : "different";
          reached.add(
            `${req.resource.scope} ${owner} ${req.resource.grants.includes(req.principal.appKey)}`,
          );
        }
    const want: string[] = [];
    for (const granted of [false, true])
      for (const [scope, owner] of [
        ["office", "both-empty"],
        ["office", "secret-empty"],
        ["user", "owner-empty"],
        ["user", "equal"],
        ["user", "different"],
      ])
        want.push(`${scope} ${owner} ${granted}`);
    expect([...reached].sort()).toEqual(want.sort());
  });

  test("the spec cells", () => {
    const allow = (app: App, scope: SecretScope, grants: AppGrant[]) =>
      decide(loadAppReadFacts(app, scope, grants)).allow;
    const owned = APPS[0]!;
    const ownerless = APPS[1]!;
    const mine: AppGrant[] = [{ name: "bot", createdAt: 1 }];
    // A member secret only for an app that member owns.
    expect(allow(owned, { kind: "user", userId: "alice" }, mine)).toBe(true);
    expect(allow(owned, { kind: "user", userId: "bob" }, mine)).toBe(false);
    expect(allow(ownerless, { kind: "user", userId: "alice" }, mine)).toBe(
      false,
    );
    // Only a secret whose grant names this registration.
    expect(allow(ownerless, { kind: "office" }, mine)).toBe(true);
    expect(
      allow(owned, { kind: "office" }, [{ name: "bot", createdAt: 0 }]),
    ).toBe(false);
    expect(allow(owned, { kind: "office" }, [])).toBe(false);
  });
});

// ------------------------------------------------------------ facts-invalid

describe("secret.*: the facts no secret, connection or app has", () => {
  const swap = (): Extract<PolicyRequest, { action: "secret.swap" }> => ({
    action: "secret.swap",
    principal: { member: true, userIds: ["alice"] },
    resource: { scope: "user", secretUser: "alice", grants: [] },
    context: {},
  });
  const read = (): Extract<PolicyRequest, { action: "secret.appRead" }> => ({
    action: "secret.appRead",
    principal: { appKey: grantKey("bot", 1), appOwner: "alice" },
    resource: {
      scope: "user",
      secretUser: "alice",
      grants: [grantKey("bot", 1)],
    },
    context: {},
  });
  type Req = ReturnType<typeof swap> | ReturnType<typeof read>;
  const ROWS: [string, () => Req, (r: Req) => void][] = [
    // With no member, so the secretUser row cannot catch it first.
    [
      "an unknown scope (swap)",
      swap,
      (r) => {
        r.resource.scope = "agent";
        r.resource.secretUser = "";
      },
    ],
    [
      "an unknown scope (appRead)",
      read,
      (r) => {
        r.resource.scope = "agent";
        r.resource.secretUser = "";
      },
    ],
    [
      "a member secret with no member",
      swap,
      (r) => (r.resource.secretUser = ""),
    ],
    [
      "an office secret with a member",
      read,
      (r) => {
        r.resource.scope = "office";
      },
    ],
    [
      "a member connection with no member tied",
      swap,
      (r) => ((r as ReturnType<typeof swap>).principal.userIds = []),
    ],
    [
      "a connection that is not a member's with members tied",
      swap,
      (r) => ((r as ReturnType<typeof swap>).principal.member = false),
    ],
    [
      "grants on secret.swap",
      swap,
      (r) => (r.resource.grants = [grantKey("bot", 1)]),
    ],
    [
      "an app with no key",
      read,
      (r) => ((r as ReturnType<typeof read>).principal.appKey = ""),
    ],
  ];
  // MUTANT: drop one condition of secret-facts-invalid (dies on its row).
  test.each(ROWS)(
    "%s: a deny with policy_facts_invalid, recorded as its own kind",
    (_name, make, spoil) => {
      const req = make();
      // Enabling condition: the request before the spoil is valid.
      const before = decide(req);
      expect(before.allow || before.code !== POLICY_FACTS_INVALID).toBe(true);
      takePolicyEvents();
      const spoiled = structuredClone(req);
      spoil(spoiled);
      const d = decide(spoiled);
      expect([d.allow, d.allow ? null : d.code]).toEqual([
        false,
        POLICY_FACTS_INVALID,
      ]);
      expect(takePolicyEvents().map((e) => [String(e.kind), e.action])).toEqual(
        [["facts-invalid", req.action]],
      );
    },
  );
});

// ------------------------------------------------------------ the proofs

describe("secret.*: the proofs", () => {
  // MUTANT: drop an action's property from proofs.ts (dies on the list).
  test("every secret action has a property that must hold, and its file exists", () => {
    const missing: string[] = [];
    for (const action of ["secret.swap", "secret.appRead"] as const) {
      const checks = PROPERTY_CHECKS.filter(
        (c) => c.action === action && c.expect === "holds",
      );
      if (checks.length === 0) missing.push(`${action}: no property`);
      for (const c of checks)
        if (!existsSync(join(import.meta.dir, "properties", c.property)))
          missing.push(`${action}: ${c.property} missing`);
    }
    expect(missing).toEqual([]);
  });
});

// ------------------------------------------------------------ the snapshot

const proxySecret = (scope: string, placeholder: string) => ({
  scope,
  placeholder,
});
// Two uids, three members (Alice and Bob share 2001); Carol has no uid. An
// office secret, one each for Alice, Bob, Carol, and a second for Alice.
const SNAPSHOT_SECRETS = [
  proxySecret("office", "ph-office"),
  proxySecret("user:alice", "ph-alice"),
  proxySecret("user:alice", "ph-alice-2"),
  proxySecret("user:bob", "ph-bob"),
  proxySecret("user:carol", "ph-carol"),
  proxySecret("user:dave", "ph-dave"),
];
const SNAPSHOT_MEMBERS = [
  { uid: 2001, userId: "alice" },
  { uid: 2001, userId: "bob" },
  { uid: 2002, userId: "dave" },
];

describe("secret.swap: the snapshot's sets", () => {
  // MUTANT: swapSets that keys the sets by member, drops a uid's second
  // member, or lists no entry for a uid whose set is empty (dies on the
  // comparison).
  test("each uid's set and the set of a connection that is not a member's are the frozen mayUse", () => {
    const sets = swapSets(SNAPSHOT_SECRETS, SNAPSHOT_MEMBERS);
    const frozen = (userIds: string[] | null) =>
      SNAPSHOT_SECRETS.filter((s) => frozenMayUse(frozenSet(userIds), s))
        .map((s) => s.placeholder)
        .sort();
    expect({
      all: [...sets.all].sort(),
      byUid: sets.byUid
        .map(({ uid, placeholders }) => ({
          uid,
          placeholders: [...placeholders].sort(),
        }))
        .sort((a, b) => a.uid - b.uid),
    }).toEqual({
      all: frozen(null),
      byUid: [
        { uid: 2001, placeholders: frozen(["alice", "bob"]) },
        { uid: 2002, placeholders: frozen(["dave"]) },
      ],
    });
    // Enabling condition: the sets differ, so a wrong key is seen.
    expect(frozen(["alice", "bob"])).not.toEqual(frozen(["dave"]));
    expect(frozen(null)).not.toEqual(frozen(["alice", "bob"]));
  });

  test("a uid with no secret of its own still has an entry, with the office's secrets", () => {
    const sets = swapSets(
      [proxySecret("office", "ph-office"), proxySecret("user:bob", "ph-bob")],
      [{ uid: 2003, userId: "erin" }],
    );
    expect(sets.byUid).toEqual([{ uid: 2003, placeholders: ["ph-office"] }]);
  });

  // C1: a decision failure leaves the placeholder out and never breaks the
  // snapshot. MUTANT: swapSets that keeps a placeholder on a failure answer,
  // or throws.
  test("a failure of the policy core leaves every placeholder out, and the sets still build", () => {
    const text = shippedPolicyText();
    const at = text.indexOf('@id("secret-facts-invalid")');
    const unless = text.indexOf("unless {", at);
    expect([at > 0, unless > at]).toEqual([true, true]);
    // Enabling condition: the shipped rules put placeholders in every set.
    const before = swapSets(SNAPSHOT_SECRETS, SNAPSHOT_MEMBERS);
    expect(before.all.length).toBeGreaterThan(0);
    expect(before.byUid.every((e) => e.placeholders.length > 0)).toBe(true);
    planted = true;
    setCedarPoliciesForTest(
      `${text.slice(0, unless)}unless { false &&${text.slice(unless + "unless {".length)}`,
    );
    const invalid = swapSets(SNAPSHOT_SECRETS, SNAPSHOT_MEMBERS);
    expect(invalid).toEqual({
      all: [],
      byUid: [
        { uid: 2001, placeholders: [] },
        { uid: 2002, placeholders: [] },
      ],
    });
    expect(
      takePolicyEvents().filter((e) => e.kind !== "facts-invalid"),
    ).toEqual([]);
    unloadCedarPoliciesForTest();
    const unloaded = swapSets(SNAPSHOT_SECRETS, SNAPSHOT_MEMBERS);
    expect([
      unloaded.all,
      unloaded.byUid.flatMap((e) => e.placeholders),
    ]).toEqual([[], []]);
    takePolicyEvents();
  });
});

describe("a failure of the policy core", () => {
  // MUTANT: a function that answers a failed decision as an allow.
  test("refuses at both decisions: no rules loaded, or facts-invalid", () => {
    const answers = () => [
      swapAllowed(null, { scope: "user:bob" }),
      swapAllowed(["alice"], { scope: "office" }),
      appReadAllowed(
        { name: "bot", createdAt: 1, userId: null },
        { kind: "office" },
        [{ name: "bot", createdAt: 1 }],
      ),
    ];
    expect(answers()).toEqual([true, true, true]);
    unloadCedarPoliciesForTest();
    planted = true;
    expect(answers().filter((a) => a === true)).toEqual([]);
    takePolicyEvents();
    const text = shippedPolicyText();
    const at = text.indexOf('@id("secret-facts-invalid")');
    const unless = text.indexOf("unless {", at);
    setCedarPoliciesForTest(
      `${text.slice(0, unless)}unless { false &&${text.slice(unless + "unless {".length)}`,
    );
    expect(answers()).toEqual([
      POLICY_FACTS_INVALID,
      POLICY_FACTS_INVALID,
      POLICY_FACTS_INVALID,
    ]);
    takePolicyEvents();
  });
});

// ------------------------------------------------------------ the child

// C3: the proxy child holds the secret values and reads only /proc/net/tcp*
// (secrets-design 2.2): it loads no rule and no engine. MUTANT: an import of
// server/policy/ anywhere under the child's entry (dies on the list).
describe("the proxy child", () => {
  test("reaches no module under server/policy/", () => {
    const transpiler = new Bun.Transpiler({ loader: "ts" });
    const entry = resolve(import.meta.dir, "../secret-proxy/main.ts");
    const policyDir = resolve(import.meta.dir) + "/";
    const seen = new Set<string>();
    const queue = [entry];
    while (queue.length > 0) {
      const file = queue.pop()!;
      if (seen.has(file)) continue;
      seen.add(file);
      const imports = transpiler.scanImports(readFileSync(file, "utf8"));
      for (const { path } of imports) {
        if (!path.startsWith(".")) continue;
        const next = resolve(dirname(file), path);
        queue.push(next);
      }
    }
    const reached = [...seen].filter((f) => f.startsWith(policyDir));
    expect(reached).toEqual([]);
    // Enabling condition: the walk followed the child's own imports.
    expect([...seen].some((f) => f.endsWith("/secret-proxy/proxy.ts"))).toBe(
      true,
    );
    expect(seen.size).toBeGreaterThan(3);
  });
});
