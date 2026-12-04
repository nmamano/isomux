// The conformance block of BrowserGrants.tla against the code it copies. A
// grant phase change, scope kind, extension tab phase, release cause or
// access mode that changes in TypeScript fails here until the spec decides
// about it. Each action's "copies:" line must name a function, method or
// route that still exists. The guards themselves are not compared:
// formal/browser-grants/README.md says how they are kept honest.

import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { validGrantScope } from "../../shared/browser-extension-protocol.ts";

const ROOT = join(import.meta.dir, "../..");
const SPEC = readFileSync(join(import.meta.dir, "BrowserGrants.tla"), "utf8");

// A parsed TLA+ literal: a string, a set {..} or a sequence <<..>>.
type TlaValue =
  | { kind: "string"; value: string }
  | { kind: "set"; items: TlaValue[] }
  | { kind: "seq"; items: TlaValue[] };

const BEGIN = "\\* BEGIN CONFORMANCE";
const END = "\\* END CONFORMANCE";

// The definitions between the markers, by name. Throws on anything that is
// not a literal of strings, so a definition the test cannot read fails
// instead of passing as empty.
function parseConformanceBlock(source: string): Map<string, TlaValue> {
  const start = source.indexOf(BEGIN);
  const end = source.indexOf(END);
  if (start < 0 || end < start) throw new Error("no conformance block");
  const body = source
    .slice(start + BEGIN.length, end)
    .split("\n")
    .map((line) => line.replace(/\\\*.*$/, ""))
    .join("\n");
  const defs = new Map<string, TlaValue>();
  const heads = [...body.matchAll(/^([A-Z][A-Z0-9_]*)\s*==/gm)];
  if (body.slice(0, heads[0]?.index ?? body.length).trim() !== "")
    throw new Error("text before the first definition");
  heads.forEach((head, i) => {
    const name = head[1]!;
    const from = head.index! + head[0].length;
    const to = heads[i + 1]?.index ?? body.length;
    if (defs.has(name)) throw new Error(`${name} is defined twice`);
    defs.set(name, parseLiteral(body.slice(from, to), name));
  });
  return defs;
}

function parseLiteral(text: string, name: string): TlaValue {
  const tokens = text.match(/<<|>>|[{},]|"[^"\\]*"|\S+/g) ?? [];
  let pos = 0;
  const fail = (why: string): never => {
    throw new Error(`${name}: ${why} at token ${pos} (${tokens[pos]})`);
  };
  const value = (): TlaValue => {
    const token = tokens[pos++];
    if (token === undefined) return fail("unexpected end");
    if (token.startsWith('"'))
      return { kind: "string", value: token.slice(1, -1) };
    if (token !== "{" && token !== "<<") return fail("not a literal");
    const close = token === "{" ? "}" : ">>";
    const items: TlaValue[] = [];
    if (tokens[pos] === close) {
      pos++;
    } else {
      for (;;) {
        items.push(value());
        const next = tokens[pos++];
        if (next === close) break;
        if (next !== ",") fail(`expected , or ${close}`);
      }
    }
    return { kind: token === "{" ? "set" : "seq", items };
  };
  const result = value();
  if (pos !== tokens.length) fail("text after the literal");
  return result;
}

const DEFS = parseConformanceBlock(SPEC);

function def(name: string): TlaValue {
  const value = DEFS.get(name);
  if (!value) throw new Error(`${name} is not in the conformance block`);
  return value;
}

function stringSet(name: string): string[] {
  const value = def(name);
  if (value.kind !== "set") throw new Error(`${name} is not a set`);
  return value.items
    .map((item) => {
      if (item.kind !== "string") throw new Error(`${name}: not a string`);
      return item.value;
    })
    .sort();
}

function pairSet(name: string): string[] {
  const value = def(name);
  if (value.kind !== "set") throw new Error(`${name} is not a set`);
  return value.items
    .map((item) => {
      if (
        item.kind !== "seq" ||
        item.items.length !== 2 ||
        item.items.some((x) => x.kind !== "string")
      )
        throw new Error(`${name}: not a pair of strings`);
      return item.items.map((x) => (x as { value: string }).value).join(">");
    })
    .sort();
}

// ---- TypeScript side, read through the compiler's syntax tree ----

const sources = new Map<string, ts.SourceFile>();
function source(path: string): ts.SourceFile {
  let file = sources.get(path);
  if (!file) {
    file = ts.createSourceFile(
      path,
      readFileSync(join(ROOT, path), "utf8"),
      ts.ScriptTarget.Latest,
      true,
    );
    sources.set(path, file);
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
  if (!ts.isStringLiteral(node)) fail(node, "not a string literal");
  return node.text;
}

// The string literals of a union type alias (or of a union-typed property).
function unionStrings(node: ts.TypeNode): string[] {
  if (!ts.isUnionTypeNode(node)) fail(node, "not a union");
  return node.types.map((t) => {
    if (!ts.isLiteralTypeNode(t)) fail(t, "not a literal type");
    return stringLiteral(t.literal);
  });
}

function typeAlias(path: string, name: string): ts.TypeAliasDeclaration {
  const found = nodes(source(path)).filter(
    (n): n is ts.TypeAliasDeclaration =>
      ts.isTypeAliasDeclaration(n) && n.name.text === name,
  );
  if (found.length !== 1) throw new Error(`${path}: type ${name} not found`);
  return found[0]!;
}

function functionNamed(path: string, name: string): ts.FunctionLikeDeclaration {
  const found = nodes(source(path)).filter(
    (n): n is ts.FunctionLikeDeclaration =>
      (ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n)) &&
      n.name !== undefined &&
      ts.isIdentifier(n.name) &&
      n.name.text === name,
  );
  if (found.length !== 1)
    throw new Error(`${path}: ${found.length} functions named ${name}`);
  return found[0]!;
}

const BRIDGE = "server/browser-extension-bridge.ts";
const PROTOCOL = "shared/browser-extension-protocol.ts";
const BACKGROUND = "browser-extension/background.ts";

// A string array literal, or the name of a const that holds one.
function kindList(node: ts.Expression): string[] {
  if (ts.isArrayLiteralExpression(node))
    return node.elements.map(stringLiteral);
  if (ts.isIdentifier(node)) {
    const decls = nodes(node.getSourceFile()).filter(
      (n): n is ts.VariableDeclaration =>
        ts.isVariableDeclaration(n) &&
        ts.isIdentifier(n.name) &&
        n.name.text === node.text,
    );
    if (decls.length !== 1 || !decls[0]!.initializer)
      fail(node, "no single const for this name");
    let init = decls[0]!.initializer!;
    while (ts.isAsExpression(init) || ts.isSatisfiesExpression(init))
      init = init.expression;
    return kindList(init);
  }
  return fail(node, "not a list of grant kinds");
}

// Every this.enter(a, from, { kind: to, ... }) in the bridge.
function codeTransitions(): string[] {
  const calls = nodes(source(BRIDGE)).filter(
    (n): n is ts.CallExpression =>
      ts.isCallExpression(n) &&
      ts.isPropertyAccessExpression(n.expression) &&
      n.expression.expression.kind === ts.SyntaxKind.ThisKeyword &&
      n.expression.name.text === "enter",
  );
  // A text count the parse must match, so a call the tree walk misses
  // fails here instead of dropping its transitions.
  const written = source(BRIDGE).text.match(/this\.enter\(/g)?.length ?? 0;
  if (calls.length !== written)
    throw new Error(
      `${calls.length} this.enter calls parsed, ${written} written`,
    );
  const pairs = new Set<string>();
  for (const call of calls) {
    const [, from, to] = call.arguments;
    if (!from || !to || !ts.isObjectLiteralExpression(to))
      fail(call, "unreadable enter call");
    const kind = to.properties.find(
      (p): p is ts.PropertyAssignment =>
        ts.isPropertyAssignment(p) &&
        ts.isIdentifier(p.name) &&
        p.name.text === "kind",
    );
    if (!kind) fail(call, "enter target has no kind");
    const target = stringLiteral(kind.initializer);
    for (const origin of kindList(from)) pairs.add(`${origin}>${target}`);
  }
  return [...pairs].sort();
}

// The kinds of a union of object types, each with a literal kind property.
function scopeKinds(): string[] {
  const alias = typeAlias(PROTOCOL, "BrowserGrantScope");
  if (!ts.isUnionTypeNode(alias.type)) fail(alias, "not a union");
  return alias.type.types
    .map((member) => {
      if (!ts.isTypeLiteralNode(member)) fail(member, "not an object type");
      const kind = member.members.find(
        (m): m is ts.PropertySignature =>
          ts.isPropertySignature(m) &&
          ts.isIdentifier(m.name) &&
          m.name.text === "kind",
      );
      if (!kind?.type || !ts.isLiteralTypeNode(kind.type))
        fail(member, "no literal kind");
      return stringLiteral(kind.type.literal);
    })
    .sort();
}

function ownedTabPhases(): string[] {
  const alias = typeAlias(BACKGROUND, "OwnedTab");
  if (!ts.isTypeLiteralNode(alias.type)) fail(alias, "not an object type");
  const phase = alias.type.members.find(
    (m): m is ts.PropertySignature =>
      ts.isPropertySignature(m) &&
      ts.isIdentifier(m.name) &&
      m.name.text === "phase",
  );
  if (!phase?.type) fail(alias, "no phase");
  return unionStrings(phase.type).sort();
}

// The causes for which release() sends detach with close: true. The value
// must be a disjunction of `cause === "<literal>"`; any other shape fails, so
// the spec decides about it.
function closeCauses(): string[] {
  const release = functionNamed(BRIDGE, "release");
  const closes = nodes(release).filter(
    (n): n is ts.PropertyAssignment =>
      ts.isPropertyAssignment(n) &&
      ts.isIdentifier(n.name) &&
      n.name.text === "close",
  );
  if (closes.length !== 1)
    fail(release, `${closes.length} close params in release`);
  const causes: string[] = [];
  const read = (e: ts.Expression): void => {
    while (ts.isParenthesizedExpression(e)) e = e.expression;
    if (
      ts.isBinaryExpression(e) &&
      e.operatorToken.kind === ts.SyntaxKind.BarBarToken
    ) {
      read(e.left);
      read(e.right);
      return;
    }
    if (
      ts.isBinaryExpression(e) &&
      e.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken &&
      ts.isIdentifier(e.left) &&
      e.left.text === "cause"
    ) {
      causes.push(stringLiteral(e.right));
      return;
    }
    fail(e, "close is not a disjunction of cause === literal");
  };
  read(closes[0]!.initializer);
  return causes.sort();
}

// The values validBrowserAccess admits for access.agents: every
// `access.agents === "<literal>"` in it.
function accessModes(): string[] {
  const fn = functionNamed(PROTOCOL, "validBrowserAccess");
  const modes = nodes(fn)
    .filter(
      (n): n is ts.BinaryExpression =>
        ts.isBinaryExpression(n) &&
        n.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken &&
        n.left.getText() === "access.agents",
    )
    .map((n) => stringLiteral(n.right));
  // Every mention of access.agents is such a comparison, so a new check
  // (a list, a typeof) fails here.
  const mentions = fn.getText().match(/access\.agents\b/g)?.length ?? 0;
  if (mentions !== modes.length)
    fail(fn, "access.agents is read other than by === literal");
  return modes.sort();
}

// The names a "copies:" line may point at in a file: functions, methods,
// function-valued consts, and quoted object keys (route handlers).
function declaredNames(path: string): Set<string> {
  const names = new Set<string>();
  for (const n of nodes(source(path))) {
    if (
      (ts.isFunctionDeclaration(n) ||
        ts.isMethodDeclaration(n) ||
        ts.isGetAccessorDeclaration(n)) &&
      n.name &&
      (ts.isIdentifier(n.name) || ts.isStringLiteral(n.name))
    )
      names.add(n.name.text);
    if (
      ts.isVariableDeclaration(n) &&
      ts.isIdentifier(n.name) &&
      n.initializer &&
      (ts.isArrowFunction(n.initializer) ||
        ts.isFunctionExpression(n.initializer))
    )
      names.add(n.name.text);
    if (
      ts.isPropertyAssignment(n) &&
      ts.isStringLiteral(n.name) &&
      (ts.isArrowFunction(n.initializer) ||
        ts.isFunctionExpression(n.initializer))
    )
      names.add(n.name.text);
  }
  return names;
}

describe("BrowserGrants.tla conformance block", () => {
  it("has the grant phase changes the bridge makes", () => {
    expect(pairSet("GRANT_TRANSITIONS")).toEqual(codeTransitions());
  });

  it("has the grant scope kinds the protocol defines", () => {
    const kinds = stringSet("GRANT_SCOPES");
    expect(kinds).toEqual(scopeKinds());
    // Each kind is one validGrantScope accepts, in the shape the spec gives.
    const sample = (kind: string): unknown =>
      kind === "agent"
        ? { kind, agentId: "agent-1" }
        : kind === "opened"
          ? { kind, agentId: "agent-1", via: "all" }
          : { kind };
    for (const kind of kinds) expect(validGrantScope(sample(kind))).toBe(true);
  });

  it("has the extension's tab phases", () => {
    expect(stringSet("EXT_TAB_PHASES")).toEqual(ownedTabPhases());
  });

  it("has the release causes and the ones that close an opened tab", () => {
    expect(stringSet("RELEASE_CAUSES")).toEqual(
      unionStrings(typeAlias(BRIDGE, "ReleaseCause").type).sort(),
    );
    const close = stringSet("CLOSE_CAUSES");
    expect(close).toEqual(closeCauses());
    for (const cause of close)
      expect(stringSet("RELEASE_CAUSES")).toContain(cause);
  });

  it("has the browser access modes", () => {
    expect(stringSet("ACCESS_MODES")).toEqual(accessModes());
  });
});

describe("BrowserGrants.tla copies lines", () => {
  const cites = [...SPEC.matchAll(/\\\* copies: (\S+?)#(\S+)\s*$/gm)].map(
    (m) => ({ path: m[1]!, name: m[2]! }),
  );

  it("names at least one action per side", () => {
    // Without this a broken regex reads as zero cites and passes.
    const lines = SPEC.match(/\\\* copies:/g)?.length ?? 0;
    expect(cites.length).toBe(lines);
    expect(cites.some((c) => c.path.startsWith("server/"))).toBe(true);
    expect(cites.some((c) => c.path.startsWith("browser-extension/"))).toBe(
      true,
    );
  });

  it("names only functions, methods and routes that exist", () => {
    const missing = cites
      .filter(({ path, name }) => !declaredNames(path).has(name))
      .map(({ path, name }) => `${path}#${name}`);
    expect(missing).toEqual([]);
  });
});
