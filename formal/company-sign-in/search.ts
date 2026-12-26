// A complete search of one configuration of a model in this folder, in plain
// Bun: every order of the model's steps from its first state, breadth first, so
// a path it prints is a shortest one. A model is a TypeScript file:
//   state: top-level `let`s that hold plain data (no undefined, no class). A
//          step gives a let a new value and never changes the old one in place;
//          the state is frozen, so that throws;
//   steps: exported arrow functions whose parameters are unions of literals. A
//          step that is not possible changes nothing;
//   rules: exported arrow functions with no parameter that return a boolean.
// Only the lets are the state: rules.ts keeps nothing between two calls (load()
// refuses a let, an object, an empty list, a new or a call at the top level, and
// an import with a value), and a value that JSON does not keep throws.
// The same file runs in tla-ts (README.md).

import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

const RULES = join(import.meta.dir, "../../server/company-sign-in/rules.ts");

// [text, its replacement]; the text must occur once, in any layout.
export type Edit = [string, string];

export interface Search {
  // The model's file name, without .tla.ts.
  model: string;
  constants?: Record<string, number | boolean | string>;
  // Changes of the model or of rules.ts: a planted bug, or its control.
  edits?: { model?: Edit[]; rules?: Edit[] };
  // Only these rules; else all.
  rules?: string[];
  // More rules, as the text of an expression: "never X", to see X reached.
  extra?: Record<string, string>;
  // Stops at the first broken rule. The format of the states is not checked:
  // the full search of the configuration does that.
  first?: boolean;
  maxStates?: number;
}

export interface SearchResult {
  states: number;
  // False when maxStates stopped it.
  complete: boolean;
  // The shortest path to a state that breaks the rule.
  broken: Record<string, string[]>;
  // How often each step changed something. A step with 0 never ran.
  taken: Record<string, number>;
}

// The formatter moves line breaks and indents, and ends a list that it breaks
// with a comma.
function inAnyLayout(text: string): RegExp {
  const tokens = text.match(/\w+|[^\w\s]/g) ?? [];
  const parts = tokens.map((token, i) => {
    if (/\w/.test(token))
      return i > 0 && /\w/.test(tokens[i - 1])
        ? `\\s+${token}`
        : `\\s*${token}`;
    return `${")]}".includes(token) ? "\\s*,?" : ""}\\s*\\${token}`;
  });
  return new RegExp(parts.join("").replace(/^\\s[*+]/, ""), "g");
}

export function applyEdits(
  source: string,
  edits: Edit[],
  where: string,
): string {
  for (const [from, to] of edits) {
    const text = inAnyLayout(from);
    const count = source.match(text)?.length ?? 0;
    if (count !== 1)
      throw new Error(`${where}: found ${count} times, not once: ${from}`);
    source = source.replace(text, () => to);
  }
  return source;
}

function withConstants(
  source: string,
  constants: NonNullable<Search["constants"]>,
): string {
  for (const [name, value] of Object.entries(constants)) {
    const line = new RegExp(`^(const ${name}: \\w+ = )[^;]+;`, "m");
    if (!line.test(source)) throw new Error(`no constant ${name}`);
    source = source.replace(line, `$1${JSON.stringify(value)};`);
  }
  return source;
}

interface Shape {
  state: string[];
  steps: [string, unknown[][]][];
  rules: string[];
}

// The model's lets, steps and rules, read from its text.
function shapeOf(source: string): Shape {
  const file = ts.createSourceFile("model.ts", source, ts.ScriptTarget.ESNext);
  const aliases = new Map<string, ts.TypeNode>();
  for (const s of file.statements)
    if (ts.isTypeAliasDeclaration(s)) aliases.set(s.name.text, s.type);
  const values = (type: ts.TypeNode | undefined): unknown[] => {
    if (type && ts.isUnionTypeNode(type)) return type.types.flatMap(values);
    if (type && ts.isLiteralTypeNode(type)) {
      if (ts.isStringLiteral(type.literal)) return [type.literal.text];
      if (ts.isNumericLiteral(type.literal)) return [Number(type.literal.text)];
    }
    if (type?.kind === ts.SyntaxKind.BooleanKeyword) return [true, false];
    if (
      type &&
      ts.isTypeReferenceNode(type) &&
      ts.isIdentifier(type.typeName)
    ) {
      const alias = aliases.get(type.typeName.text);
      if (alias) return values(alias);
    }
    throw new Error("a step's parameter is not a union of literals");
  };
  const shape: Shape = { state: [], steps: [], rules: [] };
  for (const s of file.statements) {
    if (!ts.isVariableStatement(s)) continue;
    const isExported = s.modifiers?.some(
      (m) => m.kind === ts.SyntaxKind.ExportKeyword,
    );
    for (const d of s.declarationList.declarations) {
      const name = (d.name as ts.Identifier).text;
      if (s.declarationList.flags & ts.NodeFlags.Let) shape.state.push(name);
      if (!isExported || !d.initializer) continue;
      if (!ts.isArrowFunction(d.initializer))
        throw new Error(`${name}: export only arrow functions`);
      const { body, parameters } = d.initializer;
      // A step has a block body; a rule is one expression, or says boolean.
      const isRule =
        parameters.length === 0 &&
        (!ts.isBlock(body) ||
          d.initializer.type?.kind === ts.SyntaxKind.BooleanKeyword);
      if (isRule) shape.rules.push(name);
      else
        shape.steps.push([
          name,
          parameters.reduce<unknown[][]>(
            (all, p) =>
              all.flatMap((args) => values(p.type).map((v) => [...args, v])),
            [[]],
          ),
        ]);
    }
  }
  return shape;
}

// A decision that remembers something would make two states look like one.
function assertPure(source: string, where: string) {
  const file = ts.createSourceFile(where, source, ts.ScriptTarget.ESNext, true);
  const refuse = (node: ts.Node) => {
    throw new Error(`${where} may keep a state: ${node.getText(file)}`);
  };
  const visit = (node: ts.Node) => {
    if (ts.isFunctionLike(node)) return;
    if (
      ts.isNewExpression(node) ||
      ts.isCallExpression(node) ||
      ts.isObjectLiteralExpression(node) ||
      (ts.isArrayLiteralExpression(node) && node.elements.length === 0)
    )
      refuse(node);
    ts.forEachChild(node, visit);
  };
  for (const s of file.statements) {
    if (ts.isImportDeclaration(s) && !s.importClause?.isTypeOnly) refuse(s);
    if (ts.isExportDeclaration(s) && s.moduleSpecifier && !s.isTypeOnly)
      refuse(s);
    if (ts.isVariableStatement(s)) {
      if (!(s.declarationList.flags & ts.NodeFlags.Const)) refuse(s);
      visit(s);
    }
    if (ts.isClassDeclaration(s) || ts.isExpressionStatement(s)) refuse(s);
  }
}

// A state: for each let, the number of its value among the values that let has
// had. Most steps change one or two lets, so only their values are written as
// text, and each text is read back once.
type State = number[];

type Loaded = Record<string, (...args: unknown[]) => unknown> & {
  __get(): State;
  // Whether the saved values say the whole state.
  __exact(state: State): boolean;
  __text(state: State): string;
  __set(state: State): void;
  // Back to the state of the last __set.
  __back(): void;
  __changed(): boolean;
};

let loads = 0;

async function load(search: Search): Promise<{ model: Loaded; shape: Shape }> {
  const path = join(import.meta.dir, `${search.model}.tla.ts`);
  const extra = Object.entries(search.extra ?? {}).map(
    ([name, text]) => `export const ${name} = (): boolean => ${text};\n`,
  );
  const source =
    withConstants(
      applyEdits(
        readFileSync(path, "utf8"),
        search.edits?.model ?? [],
        search.model,
      ),
      search.constants ?? {},
    ) + extra.join("");
  const decisions = applyEdits(
    readFileSync(RULES, "utf8"),
    search.edits?.rules ?? [],
    "rules.ts",
  );
  assertPure(decisions, "rules.ts");
  const shape = shapeOf(source);
  const lets = shape.state;
  const each = (text: (name: string, i: number) => string, between: string) =>
    lets.map(text).join(between);
  const built = await Bun.build({
    entrypoints: [path],
    target: "bun",
    plugins: [
      {
        name: "edits",
        setup(build) {
          build.onLoad({ filter: /\.tla\.ts$/ }, () => ({
            loader: "ts",
            contents: `${source}
const __freeze = <T>(value: T): T => {
  if (typeof value === "object" && value !== null)
    Object.values(Object.freeze(value)).forEach(__freeze);
  return value;
};
const __numbers = [${each(() => "new Map<string, number>()", ", ")}];
const __texts: string[][] = [${each(() => "[]", ", ")}];
const __values: any[][] = [${each(() => "[]", ", ")}];
const __number = (i: number, value: unknown): number => {
  // As in a list, where JSON writes undefined as null.
  const text = JSON.stringify(value) ?? "null";
  let n = __numbers[i].get(text);
  if (n === undefined) {
    n = __texts[i].push(text) - 1;
    __values[i].push(__freeze(JSON.parse(text)));
    __numbers[i].set(text, n);
  }
  return n;
};
let __state: number[] = [];
${each((_, i) => `let __was${i}: any = __numbers;`, "\n")}
export const __get = () => [
  ${each((v, i) => `${v} === __was${i} ? __state[${i}] : __number(${i}, ${v})`, ",\n  ")}
];
export const __exact = (state: number[]) =>
  ${each((v, i) => `(${v} === __was${i} || Bun.deepEquals(${v}, __values[${i}][state[${i}]], true))`, " &&\n  ")};
export const __text = (state: number[]) =>
  "[" + state.map((n, i) => __texts[i][n]).join(",") + "]";
export const __set = (state: number[]) => {
  __state = state;
  ${each((v, i) => `${v} = __was${i} = __values[${i}][state[${i}]];`, "\n  ")}
};
export const __back = () => {
  ${each((v, i) => `${v} = __was${i};`, "\n  ")}
};
export const __changed = () =>
  ${each((v, i) => `${v} !== __was${i}`, " || ")};
`,
          }));
          build.onLoad({ filter: /company-sign-in\/rules\.ts$/ }, () => ({
            loader: "ts",
            contents: decisions,
          }));
        },
      },
    ],
  });
  if (!built.success) throw new AggregateError(built.logs, "no build");
  const code = await built.outputs[0].text();
  loads += 1;
  const model = (await import(
    `data:text/javascript;base64,${Buffer.from(`${code}\n// ${loads}`).toString("base64")}`
  )) as Loaded;
  return { model, shape };
}

export async function runSearch(search: Search): Promise<SearchResult> {
  const { model, shape } = await load(search);
  const rules = search.rules ?? shape.rules;
  for (const rule of rules)
    if (!shape.rules.includes(rule)) throw new Error(`no rule ${rule}`);
  const max = search.maxStates ?? 300_000;
  const steps = shape.steps.flatMap(([name, all]) =>
    all.map((args) => ({ name, args, text: `${name}(${args.join(", ")})` })),
  );
  const taken: Record<string, number> = Object.fromEntries(
    shape.steps.map(([name]) => [name, 0]),
  );
  const broken: Record<string, string[]> = {};
  const start = model.__get();
  // Each state by its numbers, with the state and the step that first reached
  // it.
  const from = new Map<string, [string, string] | null>([[start.join(), null]]);
  const pathTo = (state: string): string[] => {
    const path: string[] = [];
    for (let at = from.get(state); at; at = from.get(at[0]))
      path.unshift(at[1]);
    return path;
  };
  const check = (state: string) => {
    for (const rule of rules)
      if (!broken[rule] && model[rule]() !== true) broken[rule] = pathTo(state);
  };
  const keep = (state: State) => {
    if (!search.first && !model.__exact(state))
      throw new Error(`JSON does not keep this state: ${model.__text(state)}`);
  };
  keep(start);
  check(start.join());
  let level = [start];
  while (level.length > 0) {
    const next: State[] = [];
    for (const state of level) {
      const before = state.join();
      model.__set(state);
      for (const { name, args, text } of steps) {
        model[name](...args);
        if (!model.__changed()) continue;
        const after = model.__get();
        const key = after.join();
        if (key !== before) taken[name] += 1;
        if (!from.has(key)) {
          keep(after);
          from.set(key, [before, text]);
          next.push(after);
          check(key);
        }
        model.__back();
        if (search.first && Object.keys(broken).length > 0)
          return { states: from.size, complete: false, broken, taken };
        if (from.size >= max)
          return { states: from.size, complete: false, broken, taken };
      }
    }
    level = next;
  }
  return { states: from.size, complete: true, broken, taken };
}
