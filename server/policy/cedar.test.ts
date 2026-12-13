// The Cedar engine's load: the action scopes read from the rule text, the
// per-action sets prepared after each load, and a reload of a text it has
// seen before. The decisions themselves are core.test.ts's.

import { afterEach, beforeAll, describe, expect, test } from "bun:test";

import {
  cedarDecide,
  cedarLoadCount,
  cedarLoaded,
  loadCedarPolicies,
  policyActionScope,
  restoreShippedCedarPolicies,
  setCedarPoliciesForTest,
  shippedPolicyText,
} from "./cedar.ts";
import { routeRequest } from "./facts.ts";

type CedarWasm = typeof import("@cedar-policy/cedar-wasm/nodejs");
// eslint-disable-next-line @typescript-eslint/no-require-imports -- the module cedar.ts loads
const cedar = require("@cedar-policy/cedar-wasm/nodejs") as CedarWasm;

beforeAll(() => {
  loadCedarPolicies();
}, 30_000);

let planted = false;
afterEach(() => {
  if (planted) restoreShippedCedarPolicies();
  planted = false;
});
function plant(text: string): void {
  planted = true;
  setCedarPoliciesForTest(text);
}

// The policies of a rule text, as the load splits them.
function partsOf(text: string): string[] {
  const parts = cedar.policySetTextToParts(text);
  if (parts.type !== "success") throw new Error("the text does not parse");
  return parts.policies;
}

// Cedar's own reading of a policy's action scope.
function jsonScope(policy: string): string[] | null {
  const json = cedar.policyToJson(policy);
  if (json.type !== "success") throw new Error("policyToJson failed");
  const scope = json.json.action as
    | { op: "All" }
    | { op: "==" | "in"; entity?: { id: string }; entities?: { id: string }[] };
  if (scope.op === "All") return null;
  return [
    ...(scope.entity ? [scope.entity.id] : []),
    ...(scope.entities ?? []).map((e) => e.id),
  ];
}

// The scope, or "threw".
function scopeOrThrew(policy: string): string[] | null | "threw" {
  try {
    return policyActionScope(policy);
  } catch {
    return "threw";
  }
}

// A request each action answers: with no token limits, the shipped rules
// allow both.
const call = () => routeRequest("route.call", undefined, undefined);
const area = () =>
  routeRequest("route.area", undefined, { area: "logs", level: "read" });

// A rule set that forbids one route action. Two of them differ only in the
// action name, which has the same length for both actions, and they have the
// same ids.
const forbidding = (action: "route.call" | "route.area") =>
  `${shippedPolicyText()}\n@id("planted-forbid")\nforbid (principal, action == Action::"${action}", resource);\n`;

describe("policyActionScope", () => {
  test("agrees with Cedar's policyToJson on every shipped policy", () => {
    const policies = partsOf(shippedPolicyText());
    // The enabling condition: the whole shipped set, with both head shapes.
    expect(policies.length).toBeGreaterThan(100);
    const shapes = new Set(policies.map((p) => jsonScope(p)?.length ?? 0));
    expect(shapes.has(1)).toBe(true);
    expect([...shapes].some((n) => n > 1)).toBe(true);
    const diffs = policies
      .map((p) => ({ p, got: scopeOrThrew(p), want: jsonScope(p) }))
      .filter(({ got, want }) => JSON.stringify(got) !== JSON.stringify(want));
    expect(diffs.slice(0, 5)).toEqual([]);
  });

  test("reads the three head shapes it accepts", () => {
    const cases: [string, string[] | null][] = [
      [
        `@id("one")\npermit (principal, action == Action::"route.call", resource);`,
        ["route.call"],
      ],
      [
        `@id("list")\nforbid (principal is Caller, action in [Action::"route.call", Action::"route.area"], resource is Route)\nwhen { principal.known };`,
        ["route.call", "route.area"],
      ],
      [`@id("all")\nforbid (principal, action, resource);`, null],
    ];
    for (const [policy, want] of cases)
      expect({ policy, got: scopeOrThrew(policy) }).toEqual({
        policy,
        got: want,
      });
  });

  test("reads the head, never an action named in the condition", () => {
    const policy = `@id("cond")\npermit (principal, action, resource)\nwhen { action == Action::"route.area" };`;
    expect(scopeOrThrew(policy)).toBeNull();
  });

  test("reads the head after the annotations, never a head in the text before it", () => {
    // A strict reader may refuse the second annotation; it never reads it.
    const noted = `@id("note")\n@note("permit (principal, action == Action::\\"route.area\\", resource)")\npermit (principal, action == Action::"route.call", resource);`;
    expect(["threw", JSON.stringify(["route.call"])]).toContain(
      ((got) => (got === "threw" ? got : JSON.stringify(got)))(
        scopeOrThrew(noted),
      ),
    );
    // A comment between the annotations and the head is in the policy's
    // text. Read as the head, it would narrow a rule for every action to
    // one action.
    const commented = `@id("comment")\n// permit (principal, action == Action::"route.area", resource)\nforbid (principal, action, resource);`;
    expect(partsOf(commented)).toEqual([commented]);
    expect(["threw", "null"]).toContain(
      ((got) => (got === "threw" ? got : JSON.stringify(got)))(
        scopeOrThrew(commented),
      ),
    );
  });

  test("throws on every other head shape", () => {
    const heads = [
      // A head across lines.
      `permit (\n  principal,\n  action == Action::"route.call",\n  resource\n);`,
      // A comment in the head.
      `permit (principal, action == Action::"route.call" // why\n, resource);`,
      // A principal string that holds an action scope.
      `permit (principal == Caller::"a, action == Action::\\"route.area\\"", action == Action::"route.call", resource);`,
      // One action with `in` and no list.
      `permit (principal, action in Action::"route.call", resource);`,
      // A namespaced action.
      `permit (principal, action == Isomux::Action::"route.call", resource);`,
      // An escaped quote in the action id.
      `permit (principal, action == Action::"route\\".call", resource);`,
    ];
    for (const head of heads) {
      const policy = `@id("odd")\n${head}`;
      // The enabling condition: Cedar reads the policy.
      expect(partsOf(policy)).toHaveLength(1);
      expect({ head, got: scopeOrThrew(policy) }).toEqual({
        head,
        got: "threw",
      });
    }
  });
});

describe("loadCedarPolicies", () => {
  test("a rule whose head it cannot read fails the load", () => {
    const text = `${shippedPolicyText()}\n@id("planted-wide")\nforbid (\n  principal,\n  action == Action::"route.call",\n  resource\n);\n`;
    // The enabling condition: the rule is valid Cedar.
    expect(partsOf(text).length).toBe(partsOf(shippedPolicyText()).length + 1);
    planted = true;
    expect(() => setCedarPoliciesForTest(text)).toThrow();
  });

  test("each load prepares its own set for every action, whichever was decided before", () => {
    expect(cedarDecide(call()).allow).toBe(true);
    expect(cedarDecide(area()).allow).toBe(true);
    plant(forbidding("route.call"));
    expect(cedarDecide(call())).toMatchObject({
      allow: false,
      reasons: ["planted-forbid"],
    });
    expect(cedarDecide(area()).allow).toBe(true);
    // Same length, same ids, the other action.
    plant(forbidding("route.area"));
    expect(cedarDecide(call()).allow).toBe(true);
    expect(cedarDecide(area())).toMatchObject({
      allow: false,
      reasons: ["planted-forbid"],
    });
    restoreShippedCedarPolicies();
    expect(cedarDecide(call()).allow).toBe(true);
    expect(cedarDecide(area()).allow).toBe(true);
  });

  test("a reload of a text seen before decides by that text", () => {
    const before = cedarLoadCount();
    for (let round = 0; round < 2; round++) {
      plant(forbidding("route.call"));
      expect(cedarDecide(call()).allow).toBe(false);
      expect(cedarDecide(area()).allow).toBe(true);
      plant(forbidding("route.area"));
      expect(cedarDecide(call()).allow).toBe(true);
      expect(cedarDecide(area()).allow).toBe(false);
      restoreShippedCedarPolicies();
      expect(cedarDecide(call()).allow).toBe(true);
      expect(cedarDecide(area()).allow).toBe(true);
    }
    // Each reload is a load, also of a text seen before.
    expect(cedarLoadCount()).toBe(before + 6);
  });

  test("a failed load leaves the set before it in use, for every action", () => {
    // route.area is decided for the first time after the failed load.
    plant(
      `${forbidding("route.call")}@id("planted-area")\nforbid (principal, action == Action::"route.area", resource);\n`,
    );
    expect(cedarDecide(call())).toMatchObject({
      allow: false,
      reasons: ["planted-forbid"],
    });
    const bad = [
      // A head it cannot read.
      `${shippedPolicyText()}\n@id("planted-wide")\nforbid (\n  principal,\n  action == Action::"route.call",\n  resource\n);\n`,
      // An action the schema does not have.
      `${shippedPolicyText()}\n@id("planted-unknown")\nforbid (principal, action == Action::"no.such.action", resource);\n`,
    ];
    // Twice each: a text that failed is checked again, never remembered.
    for (const text of bad)
      for (let round = 0; round < 2; round++) {
        expect(() => setCedarPoliciesForTest(text)).toThrow();
        expect(cedarLoaded()).toBe(true);
      }
    expect(cedarDecide(area())).toMatchObject({
      allow: false,
      reasons: ["planted-area"],
    });
    expect(cedarDecide(call())).toMatchObject({
      allow: false,
      reasons: ["planted-forbid"],
    });
  });
});
