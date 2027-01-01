// The conformance block of Provisioning.tla against the control-plane code it
// copies. A status, phase, outcome, prefix or hold that changes in TypeScript
// fails here until the spec decides about it. Each model action names the
// code it stands for on a `\* code: <path> <function>` line, and that
// function must still exist. The guards themselves are not compared:
// formal/provisioning/README.md says how they are kept honest.

import { describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import {
  intentStamp,
  INTENT_STAMP_PREFIX,
} from "../../control-plane/contabo/adapter.ts";
import { CREATE_ARMED_PHASE } from "../../control-plane/create-latch.ts";
import {
  CUSTOMER_CANCELLATION_REASON,
  GONE_STATES,
} from "../../control-plane/lifecycle.ts";
import { PROVISIONING_STATUSES } from "../../control-plane/provisioning-start.ts";
import { UNPAID_OPENING_HOLD_MS } from "../../control-plane/reservation-hold.ts";
import {
  createIntentId,
  prepareCreateRun,
} from "../../control-plane/run-preparation.ts";
import { SpawnExec } from "../../control-plane/ssh.ts";
import type { InstanceRow } from "../../control-plane/store.ts";
import { NEVER_PAID } from "../../control-plane/stripe/reconcile.ts";
import { HANDLED_EVENT_TYPES } from "../../control-plane/stripe/webhook.ts";
import {
  afterBlock,
  num,
  parseConformanceBlock,
  str,
  stringSet,
  type TlaValue,
} from "../tla-literal.ts";

const ROOT = join(import.meta.dir, "../..");
const SPEC = readFileSync(join(import.meta.dir, "Provisioning.tla"), "utf8");
const DEFS = parseConformanceBlock(SPEC);
const NAMES = [...DEFS.keys()];

function def(name: string): TlaValue {
  const value = DEFS.get(name);
  if (!value) throw new Error(`${name} is not in the conformance block`);
  return value;
}
const setOf = (name: string): string[] => stringSet(def(name), name);
const strOf = (name: string): string => str(def(name), name);
const numOf = (name: string): number => num(def(name), name);
const sorted = (items: Iterable<string>): string[] => [...items].sort();

// ---- TypeScript side, read through the compiler's syntax tree ----

const files = new Map<string, ts.SourceFile>();
function source(path: string): ts.SourceFile {
  let file = files.get(path);
  if (!file) {
    file = ts.createSourceFile(
      path,
      readFileSync(join(ROOT, path), "utf8"),
      ts.ScriptTarget.Latest,
      true,
    );
    files.set(path, file);
  }
  return file;
}

function nodes(root: ts.Node): ts.Node[] {
  const all: ts.Node[] = [];
  const visit = (node: ts.Node): void => {
    all.push(node);
    node.forEachChild(visit);
  };
  visit(root);
  return all;
}

function fail(node: ts.Node, why: string): never {
  const file = node.getSourceFile();
  const { line } = file.getLineAndCharacterOfPosition(node.getStart());
  throw new Error(`${file.fileName}:${line + 1}: ${why}: ${node.getText()}`);
}

function stringLiteral(node: ts.Node): string {
  if (!ts.isStringLiteral(node) && !ts.isNoSubstitutionTemplateLiteral(node))
    fail(node, "not a string literal");
  return node.text;
}

// The strings of `const NAME = new Set([...])` or `const NAME = [...]`,
// exported or not.
function constStrings(path: string, name: string): string[] {
  const decls = nodes(source(path)).filter(
    (n): n is ts.VariableDeclaration =>
      ts.isVariableDeclaration(n) &&
      ts.isIdentifier(n.name) &&
      n.name.text === name,
  );
  if (decls.length !== 1 || !decls[0]!.initializer)
    throw new Error(`${path}: ${decls.length} consts named ${name}`);
  let init = decls[0]!.initializer!;
  if (ts.isNewExpression(init) && init.arguments?.length === 1)
    init = init.arguments[0]!;
  if (!ts.isArrayLiteralExpression(init)) fail(init, "not a list of strings");
  return sorted(init.elements.map(stringLiteral));
}

// The literal values of property `prop` across the members of a union type
// alias, or the literal union an interface gives property `prop`.
function propLiterals(path: string, typeName: string, prop: string): string[] {
  const all = nodes(source(path));
  const memberProp = (members: ts.NodeArray<ts.TypeElement>): ts.TypeNode => {
    const found = members.find(
      (m): m is ts.PropertySignature =>
        ts.isPropertySignature(m) &&
        ts.isIdentifier(m.name) &&
        m.name.text === prop,
    );
    if (!found?.type) throw new Error(`${path}: ${typeName} has no ${prop}`);
    return found.type;
  };
  const literals = (type: ts.TypeNode): string[] => {
    const parts = ts.isUnionTypeNode(type) ? type.types : [type];
    return parts.map((t) => {
      if (!ts.isLiteralTypeNode(t)) fail(t, "not a literal type");
      return stringLiteral(t.literal);
    });
  };
  const iface = all.find(
    (n): n is ts.InterfaceDeclaration =>
      ts.isInterfaceDeclaration(n) && n.name.text === typeName,
  );
  if (iface) return sorted(literals(memberProp(iface.members)));
  const alias = all.find(
    (n): n is ts.TypeAliasDeclaration =>
      ts.isTypeAliasDeclaration(n) && n.name.text === typeName,
  );
  if (!alias) throw new Error(`${path}: no type ${typeName}`);
  if (!ts.isUnionTypeNode(alias.type)) fail(alias, "not a union");
  return sorted(
    alias.type.types.flatMap((member) => {
      if (!ts.isTypeLiteralNode(member)) fail(member, "not an object type");
      return literals(memberProp(member.members));
    }),
  );
}

// Every function or method declaration of a file, by name.
function functionsOf(path: string): ts.FunctionLikeDeclaration[] {
  return nodes(source(path)).filter(
    (n): n is ts.FunctionLikeDeclaration =>
      (ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n)) &&
      n.name !== undefined &&
      ts.isIdentifier(n.name),
  );
}

function functionNamed(path: string, name: string): ts.FunctionLikeDeclaration {
  const found = functionsOf(path).filter(
    (f) => (f.name as ts.Identifier).text === name,
  );
  if (found.length !== 1)
    throw new Error(`${path}: ${found.length} functions named ${name}`);
  return found[0]!;
}

// The constants a phase may be written with instead of a literal.
const PHASE_CONSTANTS: Record<string, string> = { CREATE_ARMED_PHASE };

// The strings an expression can evaluate to: a literal, a known constant, or
// a conditional of those.
function phaseValues(node: ts.Expression): string[] {
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  if (ts.isConditionalExpression(node))
    return [...phaseValues(node.whenTrue), ...phaseValues(node.whenFalse)];
  if (ts.isIdentifier(node)) {
    const value = PHASE_CONSTANTS[node.text];
    if (value === undefined) fail(node, "an unknown phase constant");
    return [value];
  }
  return [stringLiteral(node)];
}

const isPhase = (node: ts.Node): boolean =>
  (ts.isPropertyAccessExpression(node) && node.name.text === "phase") ||
  (ts.isIdentifier(node) && node.text === "phase");

// Every create evidence phase the create path writes (`phase: ...`) or reads
// (`x.phase === ...`) inside the given nodes.
function phasesIn(roots: ts.Node[]): string[] {
  const phases = new Set<string>();
  for (const node of roots.flatMap(nodes)) {
    if (
      ts.isPropertyAssignment(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === "phase"
    ) {
      for (const v of phaseValues(node.initializer)) phases.add(v);
    } else if (
      ts.isBinaryExpression(node) &&
      [
        ts.SyntaxKind.EqualsEqualsEqualsToken,
        ts.SyntaxKind.ExclamationEqualsEqualsToken,
      ].includes(node.operatorToken.kind)
    ) {
      const other = isPhase(node.left)
        ? node.right
        : isPhase(node.right)
          ? node.left
          : null;
      if (other) for (const v of phaseValues(other)) phases.add(v);
    }
  }
  return sorted(phases);
}

const HANDLERS = "control-plane/handlers.ts";

// ---- the copies ----

describe("Provisioning.tla conformance block", () => {
  it("handles exactly the webhook event types the endpoint handles", () => {
    expect(setOf("HANDLED_EVENT_TYPES")).toEqual(sorted(HANDLED_EVENT_TYPES));
  });

  it("opens a create on exactly the statuses the start gate and its sweep accept", () => {
    expect(setOf("PROVISIONING_STATUSES")).toEqual(
      sorted(PROVISIONING_STATUSES),
    );
  });

  // The model's stall sweep reads PROVISIONING_STATUSES; the code keeps its
  // own SQL copy of the list.
  it("raises a stall on exactly the statuses the start gate accepts", () => {
    const decls = nodes(
      source("control-plane/provisioning-stall-sql.ts"),
    ).filter(
      (n): n is ts.VariableDeclaration =>
        ts.isVariableDeclaration(n) &&
        ts.isIdentifier(n.name) &&
        n.name.text === "PAID_STATUSES",
    );
    if (decls.length !== 1 || !decls[0]!.initializer)
      throw new Error("provisioning-stall-sql.ts: no single PAID_STATUSES");
    const list = /^\(\s*('[a-z_]+'(?:\s*,\s*'[a-z_]+')*)\s*\)$/.exec(
      stringLiteral(decls[0]!.initializer),
    );
    if (!list) fail(decls[0]!, "not a SQL list of quoted statuses");
    expect(
      sorted(list[1]!.split(",").map((s) => s.trim().slice(1, -1))),
    ).toEqual(setOf("PROVISIONING_STATUSES"));
  });

  it("refuses to link exactly the statuses reconcile treats as never paid", () => {
    expect(setOf("NEVER_PAID_STATUSES")).toEqual(sorted(NEVER_PAID));
  });

  // The dunning ladder, the payment lifecycle and the payment notice each
  // keep their own copy of "paid up"; the model has one.
  it("calls paid up what the dunning ladder and both lifecycles call paid up", () => {
    const healthy = setOf("HEALTHY_STATUSES");
    expect([
      constStrings("control-plane/stripe/dunning.ts", "HEALTHY"),
      constStrings("control-plane/lifecycle.ts", "PAID_UP"),
      constStrings("control-plane/payment-notice.ts", "PAID_UP"),
    ]).toEqual([healthy, healthy, healthy]);
  });

  it("calls unpaid what the dunning ladder calls unpaid", () => {
    expect(setOf("UNPAID_STATUSES")).toEqual(
      constStrings("control-plane/stripe/dunning.ts", "UNPAID"),
    );
  });

  it("takes the customer's own cancellation reason from the lifecycle", () => {
    expect(strOf("CUSTOMER_CANCELLATION_REASON")).toBe(
      CUSTOMER_CANCELLATION_REASON,
    );
  });

  // Stripe's cancellation_details.reason enum. The code types it as a plain
  // string, so the check is that the model's set covers every reason the
  // code tells apart, in TypeScript or in SQL.
  it("enumerates every cancellation reason the code compares against", () => {
    const reasons = setOf("CANCELLATION_REASONS");
    const compared = new Set<string>([CUSTOMER_CANCELLATION_REASON]);
    const pattern =
      /(?:cancellation_reason|cancellation_details\??\.reason)\s*(?:===|!==|==|!=|=|<>|is distinct from|is not distinct from)\s*\\?['"]([a-z_]+)\\?['"]/g;
    const files = new Bun.Glob("control-plane/**/*.ts").scanSync(ROOT);
    let scanned = 0;
    for (const path of files) {
      if (path.endsWith(".test.ts") || path.includes("node_modules")) continue;
      scanned++;
      const text = readFileSync(join(ROOT, path), "utf8");
      for (const m of text.matchAll(pattern)) compared.add(m[1]!);
    }
    expect(scanned).toBeGreaterThan(50);
    expect(
      sorted(compared).filter((reason) => !reasons.includes(reason)),
    ).toEqual([]);
  });

  it("gives a create exactly the outcomes a provider can return", () => {
    expect(setOf("CREATE_OUTCOMES")).toEqual(
      propLiterals("control-plane/provider.ts", "CreateOutcome", "outcome"),
    );
  });

  it("gives a find exactly the confidences a provider can claim", () => {
    expect(setOf("FIND_CONFIDENCES")).toEqual(
      propLiterals("control-plane/provider.ts", "FindResult", "confidence"),
    );
  });

  // The latch arms, the coordinator settles, the handler recovers and adopts:
  // every phase any of them writes or branches on.
  it("has exactly the create evidence phases the create path writes and reads", () => {
    const phases = phasesIn([
      source("control-plane/create-latch.ts"),
      source("control-plane/create-coordinator.ts"),
      functionNamed(HANDLERS, "createInstanceHandler"),
      functionNamed(HANDLERS, "quarantineFind"),
    ]);
    expect(phases).toContain(CREATE_ARMED_PHASE);
    expect(setOf("CREATE_PHASES")).toEqual(phases);
  });

  it("treats as gone exactly the asset states the lifecycle treats as gone", () => {
    expect(setOf("GONE_STATES")).toEqual(sorted(GONE_STATES));
  });

  // P3 rests on this: each office's create carries its own intent id, and
  // find matches the provider's display name on that id's stamp.
  it("derives one intent id and one provider stamp per office, as the run preparation does", async () => {
    const root = mkdtempSync(join(tmpdir(), "formal-provisioning-"));
    try {
      const ids = ["inst-a1", "inst-b2"];
      const intents: string[] = [];
      for (const id of ids) {
        const suffix = id.replace(/^inst-/, "");
        const request = await prepareCreateRun(
          {
            runsDir: join(root, "runs"),
            keysDir: join(root, "keys"),
            exec: new SpawnExec(),
            loginUser: "root",
          },
          {
            id,
            run_id: `run-${suffix}`,
            name: `${suffix}.test.isomux.app`,
            plan: "V153",
            region: "EU",
          } as InstanceRow,
        );
        intents.push(request.intentId);
      }
      expect(intents).toEqual(
        ids.map((id) => strOf("INTENT_PREFIX") + id.replace(/^inst-/, "")),
      );
      expect(strOf("INTENT_STAMP_PREFIX")).toBe(INTENT_STAMP_PREFIX);
      const stamps = intents.map(intentStamp);
      expect(stamps).toEqual(
        intents.map((intent) => strOf("INTENT_STAMP_PREFIX") + intent),
      );
      expect(new Set(stamps).size).toBe(ids.length);
      // A later order of the same office has the number in its id.
      expect(createIntentId(ids[0], 2)).toBe(
        intents[0] + strOf("INTENT_ATTEMPT_INFIX") + "2",
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  // TimingHolds: an opening reservation whose session was never recorded is
  // held until Stripe can no longer deliver its completion. Session lifetime
  // and webhook retries are Stripe's limits; the hold is the code's.
  it("holds an unrecorded reservation at least as long as Stripe can still report its payment", () => {
    const hold = numOf("UNPAID_OPENING_HOLD_HOURS");
    expect(hold * 60 * 60 * 1000).toBe(UNPAID_OPENING_HOLD_MS);
    expect(hold).toBeGreaterThanOrEqual(
      numOf("SESSION_LIFETIME_HOURS") + numOf("WEBHOOK_RETRY_HOURS"),
    );
  });

  // A copied constant that the model never reads proves nothing.
  it("uses every name of the block in the model", () => {
    expect(NAMES.length).toBeGreaterThan(0);
    const model = afterBlock(SPEC);
    expect(
      NAMES.filter((name) => !new RegExp(`\\b${name}\\b`).test(model)),
    ).toEqual([]);
  });

  // Each action's `\* code: <path> <function>` line names code that exists,
  // so a rename or a removal in the code sends the reader back to the spec.
  it("names, for each model action, a function that still exists", () => {
    const refs = [...SPEC.matchAll(/\\\* code: (\S+) (\S+)/g)];
    expect(refs.length).toBeGreaterThan(0);
    const missing = refs
      .map(([, path, name]) => ({ path: path!, name: name! }))
      .filter(
        ({ path, name }) =>
          !functionsOf(path).some(
            (f) => (f.name as ts.Identifier).text === name,
          ) &&
          !nodes(source(path)).some(
            (n) =>
              ts.isVariableDeclaration(n) &&
              ts.isIdentifier(n.name) &&
              n.name.text === name,
          ),
      )
      .map(({ path, name }) => `${path} ${name}`);
    expect(missing).toEqual([]);
  });
});
