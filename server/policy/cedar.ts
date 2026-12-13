// The Cedar engine of the policy core: @cedar-policy/cedar-wasm with the
// rules of rules/*.cedar and rules/policy.cedarschema.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ACTION_TYPES, type PolicyRequest } from "./core.ts";

type CedarWasm = typeof import("@cedar-policy/cedar-wasm/nodejs");

export interface CedarAnswer {
  allow: boolean;
  // The policy ids that determined the answer (permits on allow, forbids on
  // deny; none on a default deny).
  reasons: string[];
  // Evaluation errors, by policy id.
  errors: string[];
}

const RULE_DIR = join(import.meta.dir, "rules");

let wasm: CedarWasm | null = null;
let loaded = false;
// A load was tried in this process (the boot's, or the first decision's).
let tried = false;
// Loads so far, failed ones too.
let loads = 0;

// The loaded set's policies with their action scopes (null: every action),
// and the actions whose set this load has preparsed. A load replaces both
// together; the WASM keeps the sets of an earlier load under the same ids
// until a preparse writes over them, so "prepared" is per load.
type Scoped = readonly (readonly [string, string, string[] | null])[];
let scopes: Scoped = [];
let prepared = new Set<string>();

// The checked policies of the last few rule texts, keyed by the schema text
// and the policy text: a test that plants a rule set and puts the shipped one
// back reloads the same texts again and again, and parse and validate cost
// most of a load. Written only after a text passes.
const CHECKED_KEPT = 4;
const checked = new Map<string, Scoped>();

// Cedar's answers by request. Cedar is pure for a loaded set and an office
// has few distinct fact sets, so nearly every call hits: a miss costs about
// 0.3 ms, and an MCP request lists its tools with about 25 decisions.
// Cleared at each load.
const ANSWERS_KEPT = 1024;
const answers = new Map<string, CedarAnswer>();

// The WASM module, loaded at the first use (Bun compiles it synchronously from
// the package's nodejs build). Not a static import: every module that reaches
// a decision imports this one, and a test process that never decides need not
// compile the WASM.
function cedarWasm(): CedarWasm {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy, see above
  wasm ??= require("@cedar-policy/cedar-wasm/nodejs") as CedarWasm;
  return wasm;
}

// The shipped rules: every rules/*.cedar file, joined in name order.
export function shippedPolicyText(): string {
  return readdirSync(RULE_DIR)
    .filter((name) => name.endsWith(".cedar"))
    .sort()
    .map((name) => readFileSync(join(RULE_DIR, name), "utf8"))
    .join("\n");
}

export function shippedSchemaText(): string {
  return readFileSync(join(RULE_DIR, "policy.cedarschema"), "utf8");
}

function errorText(errors: readonly { message: string }[]): string {
  return errors.map((e) => e.message).join("; ");
}

// The policies of `text` keyed by their @id annotation, which Cedar's
// answers then name. Every policy needs one, and each id once.
function policiesById(cedar: CedarWasm, text: string): Record<string, string> {
  const parts = cedar.policySetTextToParts(text);
  if (parts.type !== "success")
    throw new Error(`policy rules do not parse: ${errorText(parts.errors)}`);
  const out: Record<string, string> = {};
  for (const policy of parts.policies) {
    const id = /^\s*@id\("([^"]+)"\)/m.exec(policy)?.[1];
    if (!id)
      throw new Error(`a policy rule has no @id: ${policy.slice(0, 80)}`);
    if (Object.hasOwn(out, id)) throw new Error(`policy id ${id} is repeated`);
    out[id] = policy;
  }
  return out;
}

// The actions a policy applies to (its action scope), read from the
// author's text, held to one-line heads; null for every action. Throws on a
// head in any other shape. policySetTextToParts returns each policy as
// written, so the grammar is strict and has no free text in which a false
// match could hide. One policyToJson call per policy cost a third of a load.
const ANNOTATION = String.raw`@[A-Za-z_][A-Za-z0-9_]*(?:\("(?:[^"\\\n]|\\.)*"\))?\s*`;
const IDENT = "[A-Za-z_][A-Za-z0-9_]*";
const ACTION = String.raw`Action::"[^"\\\n]*"`;
const HEAD = new RegExp(
  `^\\s*(?:${ANNOTATION})*(?:permit|forbid) \\(principal(?: is ${IDENT})?, action(?: == (${ACTION})| in \\[(${ACTION}(?:, ${ACTION})*)\\])?, resource(?: is ${IDENT})?\\)(?=[\\s;]|$)`,
);
export function policyActionScope(policy: string): string[] | null {
  const head = HEAD.exec(policy);
  if (!head)
    throw new Error(
      `a policy rule's head is not in the form the loader reads; write it on one line as permit|forbid (principal[ is Type], action[ == Action::"id" | in [Action::"id", ...]], resource[ is Type]): ${policy.slice(0, 120)}`,
    );
  const list = head[1] ?? head[2];
  if (list === undefined) return null;
  return [...list.matchAll(/Action::"([^"]*)"/g)].map((m) => m[1]);
}

// The policies of `text` whose action scope has `action`, by @id: the set
// the Cedar checker analyses for it (scripts/policy-proofs.ts).
export function policiesForAction(
  text: string,
  action: string,
): Record<string, string> {
  const cedar = cedarWasm();
  return Object.fromEntries(
    Object.entries(policiesById(cedar, text)).filter(([, policy]) => {
      const actions = policyActionScope(policy);
      return actions === null || actions.includes(action);
    }),
  );
}

// The preparsed set of each action: the policies whose action scope has it.
// A policy outside an action's scope never applies to it, so the answer is
// the whole set's; evaluating fewer policies makes a call about twice as
// fast. An action's set is preparsed at its first decision after a load.
function setId(action: string): string {
  return `isomux-policy ${action}`;
}

// Parses `text` with the schema, after the schema validates it, and reads
// each policy's action scope. Throws when the text does not pass.
function checkPolicies(cedar: CedarWasm, schema: string, text: string): Scoped {
  const staticPolicies = policiesById(cedar, text);
  const scoped = Object.entries(staticPolicies).map(
    ([id, policy]) => [id, policy, policyActionScope(policy)] as const,
  );
  const valid = cedar.validate({
    schema,
    policies: { staticPolicies },
    validationSettings: { mode: "strict" },
  });
  if (valid.type !== "success")
    throw new Error(`policy rules: ${errorText(valid.errors)}`);
  if (valid.validationErrors.length > 0)
    throw new Error(
      `policy rules do not match the schema: ${valid.validationErrors
        .map((e) => `${e.policyId}: ${e.error.message}`)
        .join("; ")}`,
    );
  return scoped;
}

// Loads the WASM and checks `policyText` (default: the shipped rules) with
// the schema. Throws when the WASM or the text does not load; the set loaded
// before then stays in use.
export function loadCedarPolicies(policyText?: string): void {
  tried = true;
  loads += 1;
  const cedar = cedarWasm();
  const schema = shippedSchemaText();
  const text = policyText ?? shippedPolicyText();
  const key = `${schema}\0${text}`;
  let scoped = checked.get(key);
  if (scoped) checked.delete(key);
  else scoped = checkPolicies(cedar, schema, text);
  checked.set(key, scoped);
  if (checked.size > CHECKED_KEPT) checked.delete(checked.keys().next().value!);
  scopes = scoped;
  prepared = new Set();
  answers.clear();
  loaded = true;
}

// Preparses the loaded set of `action` if this load has not yet.
function prepare(cedar: CedarWasm, action: string): void {
  if (prepared.has(action)) return;
  const own = Object.fromEntries(
    scopes
      .filter(([, , actions]) => actions === null || actions.includes(action))
      .map(([id, policy]) => [id, policy]),
  );
  const p = cedar.preparsePolicySet(setId(action), { staticPolicies: own });
  if (p.type !== "success")
    throw new Error(`policy rules: ${errorText(p.errors)}`);
  prepared.add(action);
}

// Whether a policy set is loaded.
export function cedarLoaded(): boolean {
  return loaded;
}

// Whether a load was tried in this process.
export function cedarLoadTried(): boolean {
  return tried;
}

// Loads so far: a new set (a test's planted one) is a new count.
export function cedarLoadCount(): number {
  return loads;
}

// The request as Cedar JSON: the principal and the resource are one entity
// each, with the facts as attributes (the facts carry only what the rules
// read).
export function toCedar(req: PolicyRequest): {
  principal: { type: string; id: string };
  action: { type: "Action"; id: string };
  resource: { type: string; id: string };
  context: Record<string, unknown>;
  entities: unknown[];
} {
  const types = ACTION_TYPES[req.action];
  const principal = { type: types.principal, id: "principal" };
  const resource = { type: types.resource, id: "resource" };
  return {
    principal,
    action: { type: "Action", id: req.action },
    resource,
    context: { ...req.context },
    entities: [
      { uid: principal, attrs: { ...req.principal }, parents: [] },
      { uid: resource, attrs: { ...req.resource }, parents: [] },
    ],
  };
}

// Cedar's answer for `req` with the loaded set. Throws when none is loaded
// or the call fails.
export function cedarDecide(req: PolicyRequest): CedarAnswer {
  if (!wasm || !loaded) throw new Error("no Cedar policy set is loaded");
  const key = JSON.stringify([
    req.action,
    req.principal,
    req.resource,
    req.context,
  ]);
  const known = answers.get(key);
  if (known) return known;
  prepare(wasm, req.action);
  const fresh = evaluate(wasm, req);
  answers.set(key, fresh);
  // The oldest entry goes (a Map keeps insertion order).
  if (answers.size > ANSWERS_KEPT) answers.delete(answers.keys().next().value!);
  return fresh;
}

function evaluate(cedar: CedarWasm, req: PolicyRequest): CedarAnswer {
  const answer = cedar.statefulIsAuthorized({
    ...toCedar(req),
    preparsedPolicySetId: setId(req.action),
    // No schema: the request is built from typed facts, and schema-based
    // parsing makes a call about 70% slower.
    validateRequest: false,
  } as Parameters<CedarWasm["statefulIsAuthorized"]>[0]);
  if (answer.type !== "success")
    throw new Error(`Cedar: ${errorText(answer.errors)}`);
  const { decision, diagnostics } = answer.response;
  return {
    allow: decision === "allow",
    reasons: [...diagnostics.reason],
    errors: diagnostics.errors.map((e) => `${e.policyId}: ${e.error.message}`),
  };
}

// Test only: load another policy set (a mutant), and put the shipped one
// back.
export function setCedarPoliciesForTest(policyText: string): void {
  loadCedarPolicies(policyText);
}
export function restoreShippedCedarPolicies(): void {
  loadCedarPolicies();
}
// Test only: unload the set, as a failed load leaves it. The next decision
// finds no set and does not try to load again; restoreShippedCedarPolicies
// puts the shipped set back.
export function unloadCedarPoliciesForTest(): void {
  loads += 1;
  loaded = false;
  tried = true;
  answers.clear();
}
