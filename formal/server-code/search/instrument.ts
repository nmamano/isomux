// instrument.ts: one model with its server code, as plain functions whose whole memory can be read.
// 1. Bun puts the model and its code into one text. 2. Private fields get a symbol as their name, and each catch reports a write to a frozen constant.
// 3. TypeScript writes async functions, generators, loops over iterables and classes as plain functions (ES5): the place where a function waits and
// each half-made value get a name. 4. runtime.js stands in front: promises, timers and weak collections as plain code. 5. Each function tells the
// values that it holds, and the call that each changing one belongs to.
import { dirname } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import ts from "typescript";
const TS = require.resolve("typescript");
type Node = import("typescript").Node;
type Sym = import("typescript").Symbol;
type Expression = import("typescript").Expression;
const K = ts.SyntaxKind;
export type Built = {
  code: string;
  shared: string;
  notes: string[];
  refused: string[];
  actions: [string, unknown[]][];
  rules: string[];
  unsure: string[];
  names: string[];
};
const libFiles = new Map<string, import("typescript").SourceFile>();
const program = (
  name: string,
  text: string,
  options: import("typescript").CompilerOptions,
  libs: boolean,
) => {
  const file = ts.createSourceFile(
      name,
      text,
      99,
      true,
      name.endsWith(".js") ? ts.ScriptKind.JS : ts.ScriptKind.TS,
    ),
    dir = dirname(TS) + "/";
  const lib = (n: string) => {
    const f = dir + n.split("/").pop();
    if (!n.includes("lib.") || !existsSync(f)) return undefined;
    let s = libFiles.get(n);
    if (!s)
      libFiles.set(
        n,
        (s = ts.createSourceFile(n, readFileSync(f, "utf8"), 99, true)),
      );
    return s;
  };
  const host: import("typescript").CompilerHost = {
    getSourceFile: (n) => (n === name ? file : libs ? lib(n) : undefined),
    writeFile: () => {},
    getDefaultLibFileName: () => "/lib.esnext.d.ts",
    useCaseSensitiveFileNames: () => true,
    getCanonicalFileName: (n) => n,
    getCurrentDirectory: () => "/",
    getNewLine: () => "\n",
    fileExists: (n) => n === name,
    readFile: () => undefined,
  };
  const p = ts.createProgram(
    [name],
    {
      noLib: !libs,
      noResolve: true,
      target: 99,
      module: 99,
      types: [],
      ...options,
    },
    host,
  );
  return { file: p.getSourceFile(name)!, checker: p.getTypeChecker() };
};
// The steps (exported functions with their finite parameters) and the rules (no parameter, a boolean). Each other export is refused.
const surface = (text: string) => {
  const { file, checker } = program(
    "/m.ts",
    text,
    { strict: true, lib: ["lib.esnext.d.ts"] },
    true,
  );
  const actions: [string, unknown[]][] = [],
    rules: string[] = [],
    refused: string[] = [],
    unsure: string[] = [];
  const literals = (type: any): unknown[] => {
    if (type.isUnion()) return type.types.flatMap(literals);
    if (type.isStringLiteral() || type.isNumberLiteral()) return [type.value];
    if (type.intrinsicName === "true" || type.intrinsicName === "false")
      return [type.intrinsicName === "true"];
    throw new Error(checker.typeToString(type));
  };
  const add = (name: string, fn: Node | undefined) => {
    if (
      !fn ||
      !(
        ts.isArrowFunction(fn) ||
        ts.isFunctionExpression(fn) ||
        ts.isFunctionDeclaration(fn)
      )
    ) {
      refused.push(`the export ${name} is no function that can be read`);
      return;
    }
    const out = checker.typeToString(
      checker.getReturnTypeOfSignature(
        checker.getSignatureFromDeclaration(fn)!,
      ),
    );
    if (fn.parameters.length === 0) {
      if (["boolean", "true", "false"].includes(out)) {
        rules.push(name);
        return;
      }
      if (
        out === "any" ||
        out === "unknown" ||
        (/\bboolean\b|\btrue\b|\bfalse\b/.test(out) &&
          !out.startsWith("Promise"))
      ) {
        unsure.push(name);
        return;
      }
    }
    if (/^(Promise<)?(boolean|true|false)>?$/.test(out)) {
      refused.push(
        `${name} answers ${out}: a rule has no parameter and does not wait; a step answers nothing`,
      );
      return;
    }
    let all: unknown[][] = [[]];
    for (const p of fn.parameters) {
      let values: unknown[];
      try {
        values = literals(checker.getTypeAtLocation(p));
      } catch (e) {
        refused.push(
          `a parameter of ${name} has no finite type: ${(e as Error).message}`,
        );
        return;
      }
      all = all.flatMap((a) => values.map((v) => [...a, v]));
    }
    for (const a of all) actions.push([name, a]);
  };
  for (const s of file.statements) {
    if (ts.isExportAssignment(s) || ts.isExportDeclaration(s)) {
      if (!(s as any).isTypeOnly)
        refused.push(
          "an export list: write `export` in front of each step and rule",
        );
      continue;
    }
    if (!(
      ts.canHaveModifiers(s) &&
      ts.getModifiers(s)?.some((m) => m.kind === K.ExportKeyword)
    ))
      continue;
    if (ts.isFunctionDeclaration(s)) add(s.name!.text, s);
    else if (ts.isVariableStatement(s))
      for (const d of s.declarationList.declarations)
        add(d.name.getText(), d.initializer);
    else if (!ts.isTypeAliasDeclaration(s) && !ts.isInterfaceDeclaration(s))
      refused.push(
        "an export that is no step and no rule: " + s.getText().slice(0, 60),
      );
  }
  return { actions, rules, refused, unsure };
};
type Edit = [number, number, number, number, string]; // from, to, order at one place (closers first), sequence, text
const applied = (text: string, edits: Edit[]) => {
  edits.sort((a, b) => a[0] - b[0] || a[2] - b[2] || a[3] - b[3]);
  let out = "",
    at = 0;
  for (const [from, to, , , s] of edits) {
    out += text.slice(at, from) + s;
    at = Math.max(at, to);
  }
  return out + text.slice(at);
};
const isFn = (n: Node): n is import("typescript").FunctionLikeDeclaration =>
  ts.isFunctionLike(n) && "body" in n && (n as any).body !== undefined;
// Private names as symbols, and a report from each catch.
const opened = (text: string, refused: string[], classes: Set<string>) => {
  const { file, checker } = program("/a.js", text, { allowJs: true }, false);
  const edits: Edit[] = [],
    symbols = new Map<string, string>();
  let seq = 0;
  const own = (n: import("typescript").PrivateIdentifier) => {
    let at = 0;
    for (let c: Node = n; c; c = c.parent)
      if (
        ts.isClassLike(c) &&
        c.members.some(
          (m) =>
            m.name && ts.isPrivateIdentifier(m.name) && m.name.text === n.text,
        )
      ) {
        at = c.pos;
        break;
      }
    const name = `__p${at}_${n.text.slice(1)}`;
    symbols.set(name, n.text);
    return name;
  };
  const visit = (n: Node) => {
    if (ts.isPrivateIdentifier(n)) {
      const name = own(n),
        p = n.parent;
      if (
        ts.isPropertyAccessExpression(p) &&
        !p.questionDotToken &&
        p.expression.kind !== K.ThisKeyword
      ) {
        edits.push(
          [
            p.expression.getStart(),
            p.expression.getStart(),
            1,
            seq++,
            "__own(",
          ],
          [
            p.expression.getEnd(),
            p.expression.getEnd(),
            0,
            seq++,
            `, ${name})`,
          ],
        );
      }
      if (ts.isPropertyAccessExpression(p)) {
        const dot = p.questionDotToken
          ? p.questionDotToken.getStart()
          : text.lastIndexOf(".", n.getStart());
        edits.push([
          dot,
          n.getEnd(),
          1,
          seq++,
          `${p.questionDotToken ? "?." : ""}[${name}]`,
        ]);
      } else if (ts.isBinaryExpression(p))
        edits.push([n.getStart(), n.getEnd(), 1, seq++, name]);
      else edits.push([n.getStart(), n.getEnd(), 1, seq++, `[${name}]`]);
      return;
    }
    // The clock stands still, or is the model's own (modelClock). A random number is always one half.
    if (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression)) {
      const w = n.expression.text + "." + n.name.text;
      if (w === "Date.now" || w === "performance.now") {
        edits.push([n.getStart(), n.getEnd(), 1, seq++, "__now"]);
        return;
      }
      if (w === "Math.random") {
        edits.push([n.getStart(), n.getEnd(), 1, seq++, "__half"]);
        return;
      }
    }
    if (
      ts.isNewExpression(n) &&
      ts.isIdentifier(n.expression) &&
      n.expression.text === "Date" &&
      !n.arguments?.length
    ) {
      edits.push([n.getStart(), n.getEnd(), 1, seq++, "new Date(__now())"]);
      return;
    }
    // TypeScript writes this one wrong for ES5.
    if (
      ts.isIdentifier(n) &&
      n.text === "arguments" &&
      !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) &&
      !(ts.isPropertyAssignment(n.parent) && n.parent.name === n)
    ) {
      let f: Node = n.parent;
      while (f && !isFn(f)) f = f.parent;
      if (f && ts.isArrowFunction(f))
        refused.push("`arguments` in an arrow function");
    }
    if (ts.isCatchClause(n)) {
      if (!n.variableDeclaration)
        edits.push(
          [n.block.getStart(), n.block.getStart(), 1, seq++, "(__e) "],
          [
            n.block.getStart() + 1,
            n.block.getStart() + 1,
            1,
            seq++,
            " __caught(__e);",
          ],
        );
      else if (ts.isIdentifier(n.variableDeclaration.name))
        edits.push([
          n.block.getStart() + 1,
          n.block.getStart() + 1,
          1,
          seq++,
          ` __caught(${n.variableDeclaration.name.text});`,
        ]);
      else {
        const d = n.variableDeclaration;
        edits.push(
          [d.getStart(), d.getEnd(), 1, seq++, "__e"],
          [
            n.block.getStart() + 1,
            n.block.getStart() + 1,
            1,
            seq++,
            ` __caught(__e); const ${d.getText()} = __e;`,
          ],
        );
      }
    }
    if (ts.isTryStatement(n) && n.finallyBlock) {
      if (!n.catchClause)
        edits.push([
          n.tryBlock.getEnd(),
          n.tryBlock.getEnd(),
          1,
          seq++,
          " catch (__e) { __caught(__e); throw __e; }",
        ]);
      const leaves = (x: Node): boolean =>
        !isFn(x) &&
        (ts.isReturnStatement(x) ||
          ts.isBreakOrContinueStatement(x) ||
          !!ts.forEachChild(x, leaves));
      if (leaves(n.finallyBlock))
        refused.push("a finally block that returns or jumps");
    }
    if (
      ts.isObjectLiteralExpression(n) &&
      n.properties.some(ts.isAccessor) &&
      n.properties.some(ts.isSpreadAssignment)
    )
      refused.push("an object with a spread and an accessor");
    if (
      n.kind === K.SuperKeyword &&
      ts.isPropertyAccessExpression(n.parent) &&
      !(
        ts.isCallExpression(n.parent.parent) &&
        n.parent.parent.expression === n.parent
      )
    )
      refused.push("super." + n.parent.name.text + " as a value");
    if (
      ts.isHeritageClause(n) &&
      /^(Promise|WeakMap|WeakSet|WeakRef|Proxy|RegExp|Function|ArrayBuffer|DataView|\w+Array)$/.test(
        n.types[0]?.expression.getText() ?? "",
      )
    )
      refused.push("a class that extends " + n.types[0].expression.getText());
    if (n.kind === K.SuperKeyword && ts.isElementAccessExpression(n.parent))
      refused.push("super[...]");
    ts.forEachChild(n, visit);
  };
  visit(file);
  // A name that is read before its line: the language throws, ES5 gives undefined. So where a function can run that early (it stands in the value of its
  // own name, or above the line in the same function), each read asks first if the line has run.
  let number = 0;
  const lines = (n: Node) => {
    if (ts.isClassLike(n)) classes.add(n.name?.text ?? "class_1");
    if (
      ts.isVariableStatement(n) &&
      n.declarationList.flags & ts.NodeFlags.BlockScoped
    ) {
      let fn: Node = n.parent;
      while (!ts.isSourceFile(fn) && !isFn(fn)) fn = fn.parent;
      const names = new Set<Sym>();
      const take = (b: Node) => {
        if (ts.isIdentifier(b)) {
          const s = checker.getSymbolAtLocation(b);
          if (s) names.add(s);
        } else
          ts.forEachChild(b, (c) => {
            if (ts.isBindingElement(c)) take(c.name);
          });
      };
      for (const d of n.declarationList.declarations) take(d.name);
      const reads: import("typescript").Identifier[] = [],
        range = ts.isSourceFile(fn) ? n : n.parent;
      const look = (m: Node, deep: boolean) => {
        if (m.getStart() >= n.getEnd()) return;
        if (
          ts.isIdentifier(m) &&
          deep &&
          [...names].some((s) => s.name === m.text)
        ) {
          const q = m.parent,
            s = ts.isShorthandPropertyAssignment(q)
              ? checker.getShorthandAssignmentValueSymbol(q)
              : checker.getSymbolAtLocation(m);
          if (
            (s &&
              names.has(s) &&
              !(
                ts.isBinaryExpression(q) &&
                q.left === m &&
                q.operatorToken.kind >= K.FirstAssignment &&
                q.operatorToken.kind <= K.LastAssignment
              ) &&
              !ts.isPrefixUnaryExpression(q) &&
              !ts.isPostfixUnaryExpression(q) &&
              !ts.isForInStatement(q) &&
              !ts.isForOfStatement(q) &&
              !ts.isArrayLiteralExpression(q)) ||
            (s &&
              names.has(s) &&
              ts.isArrayLiteralExpression(q) &&
              !ts.isBinaryExpression(q.parent)) ||
            (s &&
              names.has(s) &&
              ts.isPrefixUnaryExpression(q) &&
              q.operator !== K.PlusPlusToken &&
              q.operator !== K.MinusMinusToken)
          )
            reads.push(m);
        }
        ts.forEachChild(m, (c) => look(c, deep || isFn(m)));
      };
      if (
        ts.isBlock(n.parent) ||
        ts.isSourceFile(n.parent) ||
        ts.isCaseClause(n.parent)
      )
        look(range, false);
      if (reads.length > 0) {
        const flag = `__ready${++number}`;
        edits.push(
          [n.getStart(), n.getStart(), 1, seq++, `let ${flag} = false; `],
          [n.getEnd(), n.getEnd(), 0, seq++, ` ${flag} = true;`],
        );
        for (const r of reads)
          edits.push([
            r.getStart(),
            r.getEnd(),
            1,
            seq++,
            `${ts.isShorthandPropertyAssignment(r.parent) ? r.text + ": " : ""}(${flag} ? ${r.text} : __early(${JSON.stringify(r.text)}))`,
          ]);
      }
    }
    ts.forEachChild(n, lines);
  };
  lines(file);
  return (
    [...symbols]
      .map(
        ([name, label]) =>
          `const ${name} = __private(${JSON.stringify(label)});\n`,
      )
      .join("") + applied(text, edits)
  );
};
const RESERVED =
  /^(arguments|eval|await|break|case|catch|class|const|continue|debugger|default|delete|do|else|enum|export|extends|false|finally|for|function|if|implements|import|in|instanceof|interface|let|new|null|package|private|protected|public|return|static|super|switch|this|throw|true|try|typeof|var|void|while|with|yield)$/;
// plain: no constant is shared, frozen or left out of the key (slower). The search takes this when a frozen constant is written.
/** The model: its file, its text (a case changes the text and not the file) and the plugins that give the bundle its other files. */
export type Source = {
  path: string;
  text: string;
  plugins: import("bun").BunPlugin[];
};
export const build = async (
  { path, text: source, plugins }: Source,
  plain = false,
): Promise<Built> => {
  const { actions, rules, refused, unsure } = surface(source);
  const made = await Bun.build({
    entrypoints: [path],
    target: "bun",
    format: "cjs",
    plugins,
    throw: false,
  });
  if (!made.success) throw new Error(made.logs.join("\n"));
  let text = (await made.outputs[0].text())
    .replace(/^\/\/ @bun[^\n]*\n/, "")
    .trim();
  const head =
    /^\(function\s*\(exports, require, module, __filename, __dirname\)\s*\{/.exec(
      text,
    );
  if (head) text = text.slice(head[0].length, text.lastIndexOf("})"));
  const classes = new Set<string>();
  text = opened(
    text
      .replaceAll("import.meta.url", '"file:///x"')
      .replaceAll("import.meta.dir", '"/x"'),
    refused,
    classes,
  );
  text = ts.transpileModule(text, {
    fileName: "x.js",
    compilerOptions: {
      target: 1,
      module: 99,
      downlevelIteration: true,
      removeComments: true,
      alwaysStrict: true,
      useDefineForClassFields: true,
      ignoreDeprecations: "6.0",
    } as any,
  }).outputText;
  text = text
    .replace(/\(this && this\.(__values|__read|__extends)\)/g, "(__lib.$1)")
    .replace(/\(this && this\.(__\w+)\) \|\| /g, "");
  const runtime = readFileSync(import.meta.dir + "/runtime.js", "utf8"),
    functionsOf = (js: string) =>
      ts
        .createSourceFile("r.js", js, 99)
        .statements.filter(ts.isFunctionDeclaration)
        .map((f) => f.name!.text);
  // The model's own `var setTimeout` would lose against the function of runtime.js, and nobody would see it.
  const taken = new Set(functionsOf(runtime)),
    declared = new Set<string>();
  for (const s of ts.createSourceFile("t.js", text, 99).statements)
    if (ts.isVariableStatement(s))
      for (const d of s.declarationList.declarations) {
        if (ts.isIdentifier(d.name)) declared.add(d.name.text);
      }
    else if (ts.isFunctionDeclaration(s)) declared.add(s.name!.text);
  for (const name of declared)
    if (taken.has(name))
      refused.push(
        `the model has its own ${name}, which has the name of a part of the search: give it another name inside its module`,
      );
  text = runtime + "var __own_end = 0;\n" + text;
  if (
    /\bawait\b(?!["':])/.test(
      text.replace(
        /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|\/(?:[^/\\\n]|\\.)+\/[a-z]*/g,
        "",
      ),
    ) &&
    /\basync function|\basync \(/.test(text)
  )
    refused.push("an async function was left as it is");
  const { file, checker } = program("/b.js", text, { allowJs: true }, false);
  const notes: string[] = [],
    edits: Edit[] = [];
  let seq = 0,
    site = 0;
  const put = (at: number, open: boolean, s: string) =>
    edits.push([at, at, open ? 1 : 0, seq++, s]);
  // Where a declared name lives: a function, a catch, or the top.
  const scopeOf = (d: Node): Node => {
    if (ts.isParameter(d)) return d.parent;
    if (ts.isFunctionExpression(d)) return d;
    let n: Node = d.parent;
    const block = ts.isFunctionDeclaration(d);
    while (
      !ts.isSourceFile(n) &&
      !isFn(n) &&
      !(ts.isCatchClause(n) && n.variableDeclaration === d) &&
      !(block && ts.isBlock(n) && !isFn(n.parent))
    )
      n = n.parent;
    return n;
  };
  // A free name: nothing in the text declares it (TypeScript takes `globalThis.x = 1` for a declaration; it is none).
  const isFree = (s: Sym | null) => {
    const d = s?.valueDeclaration;
    return (
      !d ||
      !(
        ts.isVariableDeclaration(d) ||
        ts.isParameter(d) ||
        ts.isFunctionDeclaration(d) ||
        ts.isFunctionExpression(d)
      )
    );
  };
  const scopes = new Map<Sym, Node | null>();
  const symbolOf = (id: import("typescript").Identifier): Sym | null => {
    const p = id.parent;
    if (
      (ts.isPropertyAccessExpression(p) && p.name === id) ||
      (ts.isPropertyAssignment(p) && p.name === id) ||
      ts.isLabeledStatement(p) ||
      ts.isBreakOrContinueStatement(p) ||
      ((ts.isMethodDeclaration(p) || ts.isAccessor(p)) && p.name === id)
    )
      return null;
    return (
      (ts.isShorthandPropertyAssignment(p)
        ? checker.getShorthandAssignmentValueSymbol(p)
        : checker.getSymbolAtLocation(id)) ?? null
    );
  };
  const local = (s: Sym): Node | null => {
    let scope = scopes.get(s);
    if (scope === undefined) {
      const d = s.valueDeclaration;
      scope =
        !d ||
        ts.isSourceFile(d) ||
        !(
          ts.isVariableDeclaration(d) ||
          ts.isParameter(d) ||
          ts.isFunctionDeclaration(d) ||
          ts.isFunctionExpression(d)
        )
          ? null
          : scopeOf(d);
      if (scope && ts.isSourceFile(scope)) scope = null;
      scopes.set(s, scope);
    }
    return scope;
  };
  // Names that something assigns after their declaration. For the top level also: names whose value the code changes in place.
  const written = new Set<Sym>(),
    inPlace = new Set<Sym>(),
    protos = new Set<Sym>();
  const mark = (n: Node, into: Set<Sym>) => {
    if (ts.isIdentifier(n)) {
      const s = symbolOf(n);
      if (s) into.add(s);
    }
  };
  const base = (n: Node): Node =>
    ts.isPropertyAccessExpression(n) ||
    ts.isElementAccessExpression(n) ||
    ts.isParenthesizedExpression(n)
      ? base(n.expression)
      : n;
  const changing =
    /^(push|pop|shift|unshift|splice|sort|reverse|fill|set|add|delete|clear|copyWithin)$/;
  const targets = (n: Node) => {
    while (ts.isParenthesizedExpression(n)) n = n.expression;
    mark(n, written);
    if (!ts.isIdentifier(n)) mark(base(n), inPlace);
  };
  let past = false; // after runtime.js
  const find = (n: Node) => {
    if (
      ts.isBinaryExpression(n) &&
      n.operatorToken.kind >= K.FirstAssignment &&
      n.operatorToken.kind <= K.LastAssignment
    )
      targets(n.left);
    if (
      (ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) &&
      (n.operator === K.PlusPlusToken || n.operator === K.MinusMinusToken)
    )
      targets(n.operand);
    if (ts.isForInStatement(n)) {
      if (ts.isVariableDeclarationList(n.initializer))
        for (const d of n.initializer.declarations) mark(d.name, written);
      else targets(n.initializer);
    }
    if (ts.isDeleteExpression(n)) mark(base(n.expression), inPlace);
    if (
      ts.isVariableDeclaration(n) &&
      n.initializer &&
      ts.isIdentifier(n.name)
    ) {
      const s = symbolOf(n.name);
      if (s && (s.declarations?.length ?? 0) > 1) written.add(s);
      for (let p: Node = n.parent; p && !isFn(p); p = p.parent)
        if (ts.isIterationStatement(p, false)) {
          mark(n.name, written);
          break;
        }
    }
    if (
      ts.isCallExpression(n) &&
      ts.isPropertyAccessExpression(n.expression) &&
      changing.test(n.expression.name.text)
    )
      mark(base(n.expression), inPlace);
    if (
      ts.isCallExpression(n) &&
      /^(Object\.(assign|freeze|seal|preventExtensions|definePropert(y|ies)|setPrototypeOf)|Reflect\.\w+|__assign)$/.test(
        n.expression.getText(),
      ) &&
      n.arguments[0]
    )
      mark(base(n.arguments[0]), inPlace);
    if (ts.isPropertyAccessExpression(n) && n.name.text === "prototype")
      mark(n.expression, protos);
    if (ts.isNewExpression(n)) mark(n.expression, protos);
    // The objects of the engine are common to all copies.
    if (past) {
      const b =
        ts.isBinaryExpression(n) &&
        n.operatorToken.kind >= K.FirstAssignment &&
        n.operatorToken.kind <= K.LastAssignment &&
        !ts.isIdentifier(n.left)
          ? base(n.left)
          : ts.isDeleteExpression(n)
            ? base(n.expression)
            : null;
      if (
        b &&
        ts.isIdentifier(b) &&
        !/^(globalThis|console|process|exports|module|arguments)$/.test(
          b.text,
        ) &&
        !b.text.startsWith("__")
      ) {
        const s = symbolOf(b);
        let f: Node = n;
        while (f && !isFn(f)) f = f.parent;
        if (isFree(s) && f)
          refused.push(
            "a write to an object of the engine: " + n.getText().slice(0, 50),
          );
      }
      if (
        ts.isPropertyAccessExpression(n) &&
        /^(Map|Set)\.prototype\.(set|add|delete|clear)$/.test(n.getText())
      )
        refused.push(n.getText() + " by hand");
      if (
        ts.isBinaryExpression(n) &&
        n.operatorToken.kind === K.EqualsToken &&
        ts.isPropertyAccessExpression(n.left) &&
        /^(stack|line|column|sourceURL|originalLine|originalColumn)$/.test(
          n.left.name.text,
        ) &&
        /[eE]rr|^e\d?$|^e_/.test(n.left.expression.getText())
      )
        refused.push("a write to an error's " + n.left.name.text);
    }
    if (ts.isVariableDeclaration(n) && n.name.getText() === "__own_end")
      past = true;
    if (
      ts.isCallExpression(n) &&
      n.expression.getText() === "__extends" &&
      n.arguments[0]
    )
      mark(n.arguments[0], protos);
    ts.forEachChild(n, find);
  };
  find(file);
  // The names from outside that a function uses, with the place of each.
  const memo = new Map<Node, Map<Sym, Node>>();
  const used = (fn: Node): Map<Sym, Node> => {
    const known = memo.get(fn);
    if (known) return known;
    const out = new Map<Sym, Node>();
    const walk = (n: Node) => {
      if (ts.isIdentifier(n)) {
        const s = symbolOf(n),
          l = s && local(s);
        if (l) out.set(s!, l);
        return;
      }
      if (n !== fn && isFn(n)) {
        for (const [k, v] of used(n)) out.set(k, v);
        return;
      }
      ts.forEachChild(n, walk);
    };
    ts.forEachChild(fn, walk);
    for (const [s, l] of out)
      if (l === fn || (fn.pos <= l.pos && l.end <= fn.end)) out.delete(s);
    memo.set(fn, out);
    return out;
  };
  // A call of a function whose changing names others hold gets a mark of its own: two functions with one mark share the name.
  const calls = new Map<Node, number>();
  let callNumber = 0;
  const heldBy = (fn: Node) => {
    const names: string[] = [],
      places = new Set<Node>();
    for (const [s, l] of used(fn)) {
      if (ts.isFunctionExpression(l) && s.valueDeclaration === l) {
        names.push(s.name);
        continue;
      }
      names.push(s.name);
      if (written.has(s)) {
        places.add(l);
        if (ts.isCatchClause(l))
          refused.push("a function holds the changing variable of a catch");
      }
    }
    for (const l of places) {
      let at: Node = l;
      while (!isFn(at) && !ts.isSourceFile(at)) at = at.parent;
      if (ts.isSourceFile(at)) continue;
      /* a block at the top level runs once */ if (!calls.has(at))
        calls.set(at, ++callNumber);
      names.push(`__call${calls.get(at)}`);
    }
    return names;
  };
  const hasPlaces = (fn: Node) => [...used(fn)].some(([s]) => written.has(s));
  // Constants: made once for all copies (plain literals), or once per copy (tables with functions in them, and names in capitals). Both are frozen.
  const constant = new Set<Sym>(),
    fixed = new Set<Sym>(),
    shared: string[] = [],
    silent = new Set<string>(),
    fixedNames: string[] = [],
    hoisted = new Set<Node>();
  const top = (e: Expression) => {
    const s = ts.isIdentifier(e) ? symbolOf(e) : null;
    return s;
  };
  const literal = (e: Expression): boolean => {
    if (
      ts.isStringLiteralLike(e) ||
      ts.isNumericLiteral(e) ||
      ts.isBigIntLiteral(e) ||
      [K.TrueKeyword, K.FalseKeyword, K.NullKeyword].includes(e.kind)
    )
      return true;
    if (ts.isRegularExpressionLiteral(e))
      return !/[gy]\w*$/.test(e.text.slice(e.text.lastIndexOf("/")));
    if (ts.isIdentifier(e)) {
      const s = top(e);
      return e.text === "undefined" || (s !== null && constant.has(s));
    }
    if (ts.isVoidExpression(e)) return literal(e.expression);
    if (ts.isParenthesizedExpression(e)) return literal(e.expression);
    if (ts.isPrefixUnaryExpression(e)) return literal(e.operand);
    if (ts.isBinaryExpression(e))
      return (
        [K.PlusToken, K.MinusToken, K.AsteriskToken, K.SlashToken].includes(
          e.operatorToken.kind,
        ) &&
        literal(e.left) &&
        literal(e.right)
      );
    if (ts.isArrayLiteralExpression(e)) return e.elements.every(literal);
    if (ts.isObjectLiteralExpression(e))
      return e.properties.every(
        (x) =>
          ts.isPropertyAssignment(x) &&
          !ts.isComputedPropertyName(x.name) &&
          literal(x.initializer),
      );
    if (ts.isNewExpression(e))
      return (
        ts.isIdentifier(e.expression) &&
        ["Set", "Map"].includes(e.expression.text) &&
        (e.arguments ?? []).length === 1 &&
        (e.arguments ?? []).every(literal)
      );
    return false;
  };
  const still = (e: Expression): boolean => {
    if (literal(e)) return true;
    if (ts.isFunctionExpression(e)) return !hasPlaces(e);
    if (ts.isIdentifier(e)) {
      const s = top(e);
      return (
        s !== null &&
        (fixed.has(s) ||
          silent.has(e.text) ||
          (s.valueDeclaration !== undefined &&
            ts.isFunctionDeclaration(s.valueDeclaration) &&
            ts.isSourceFile(s.valueDeclaration.parent)))
      );
    }
    if (ts.isParenthesizedExpression(e)) return still(e.expression);
    if (ts.isArrayLiteralExpression(e)) return e.elements.every(still);
    if (ts.isObjectLiteralExpression(e))
      return e.properties.every(
        (x) => ts.isPropertyAssignment(x) && still(x.initializer),
      );
    if (ts.isPropertyAccessExpression(e)) return still(e.expression);
    if (ts.isNewExpression(e))
      return (
        ts.isIdentifier(e.expression) &&
        ["Set", "Map"].includes(e.expression.text) &&
        (e.arguments ?? []).length === 1 &&
        (e.arguments ?? []).every(still)
      );
    if (ts.isCallExpression(e))
      return (
        (/^(Object\.freeze|__assign|__spreadArray|__read)$/.test(
          e.expression.getText(),
        ) ||
          (ts.isPropertyAccessExpression(e.expression) &&
            /^(map|filter|flatMap|concat|slice|fromEntries|entries|keys|values|join)$/.test(
              e.expression.name.text,
            ) &&
            (e.expression.expression.getText() === "Object" ||
              still(e.expression.expression)))) &&
        e.arguments.every(still)
      );
    return false;
  };
  const roots: string[] = [];
  let mine = false;
  for (const s of file.statements) {
    if (ts.isVariableStatement(s))
      for (const d of s.declarationList.declarations) {
        if (!ts.isIdentifier(d.name))
          throw new Error("a pattern at the top level");
        if (d.name.text === "__own_end") {
          mine = true;
          continue;
        }
        const name = d.name.text,
          symbol = symbolOf(d.name)!,
          i = d.initializer,
          changed = written.has(symbol) || inPlace.has(symbol);
        if (
          !mine ||
          /^__(create|defProp|getProtoOf|getOwnPropNames|getOwnPropDesc|hasOwnProp|toESM|toCommonJS|toESMCache_\w+|moduleCache|export|esm|require|commonJS|reExport|accessProp|exportSetter|returnValue|name|values|extends|read|spreadArray|assign|awaiter|generator|rest|await|asyncGenerator|asyncValues|asyncDelegator|makeTemplateObject|esDecorate|setFunctionName)$/.test(
            name,
          ) ||
          (name.startsWith("exports_") && text.includes(`__export(${name},`))
        )
          continue;
        if (i && !changed && !plain) {
          const empty =
            (ts.isArrayLiteralExpression(i) && i.elements.length === 0) ||
            (ts.isObjectLiteralExpression(i) && i.properties.length === 0);
          if (!empty && literal(i)) {
            constant.add(symbol);
            silent.add(name);
            shared.push(`const ${name} = __frozen(${i.getText()});`);
            hoisted.add(d);
            edits.push([
              i.getStart(),
              i.getEnd(),
              2,
              seq++,
              `__shared.${name}`,
            ]);
            continue;
          }
          if (ts.isFunctionExpression(i) && !hasPlaces(i)) {
            silent.add(name);
            fixedNames.push(name);
          } else if (!empty && (still(i) || /^[A-Z][A-Z0-9_$]+$/.test(name))) {
            fixed.add(symbol);
            fixedNames.push(name);
          }
        }
        roots.push(name);
      }
    if (ts.isFunctionDeclaration(s) && s.name && mine) {
      const symbol = symbolOf(s.name)!;
      roots.push(s.name.text);
      if (!plain && !written.has(symbol) && !inPlace.has(symbol))
        fixedNames.push(s.name.text);
    }
  }
  // Names in blocks at the top level (if, try, loops, plain blocks): ES5 gives them to the whole file. They are state too.
  const inBlocks = (n: Node, direct: boolean) => {
    if (isFn(n)) return;
    if (
      ts.isVariableDeclaration(n) &&
      !direct &&
      ts.isIdentifier(n.name) &&
      !ts.isCatchClause(n.parent) &&
      !roots.includes(n.name.text)
    )
      roots.push(n.name.text);
    ts.forEachChild(n, (c) =>
      inBlocks(
        c,
        direct &&
          (ts.isSourceFile(n) ||
            ts.isVariableStatement(n) ||
            ts.isVariableDeclarationList(n)),
      ),
    );
  };
  {
    let past = false;
    for (const st of file.statements) {
      if (past) inBlocks(st, ts.isVariableStatement(st));
      else if (
        ts.isVariableStatement(st) &&
        st.declarationList.declarations[0].name.getText() === "__own_end"
      )
        past = true;
    }
  }
  // Each function: its number, what it holds, and the name that the engine would give it.
  const nameFor = (fn: import("typescript").FunctionExpression): string => {
    if (fn.name) return "";
    const p = fn.parent;
    if (
      ts.isVariableDeclaration(p) &&
      p.initializer === fn &&
      ts.isIdentifier(p.name)
    )
      return p.name.text;
    if (
      ts.isBinaryExpression(p) &&
      p.right === fn &&
      p.operatorToken.kind === K.EqualsToken &&
      ts.isIdentifier(p.left)
    )
      return p.left.text;
    if (
      ts.isBinaryExpression(p) &&
      p.right === fn &&
      ts.isPropertyAccessExpression(p.left) &&
      /\.prototype$/.test(p.left.expression.getText())
    )
      return p.left.name.text; // a method
    // A method, as TypeScript writes it: Object.defineProperty(A.prototype, "run", { ..., value: function () {} })
    if (
      ts.isPropertyAssignment(p) &&
      ts.isIdentifier(p.name) &&
      ts.isObjectLiteralExpression(p.parent) &&
      ts.isCallExpression(p.parent.parent) &&
      p.parent.parent.arguments[2] === p.parent &&
      p.parent.parent.expression.getText() === "Object.defineProperty"
    ) {
      const k = p.parent.parent.arguments[1];
      return ts.isStringLiteral(k)
        ? (p.name.text === "value" ? "" : p.name.text + " ") + k.text
        : "";
    }
    if (
      ts.isPropertyAssignment(p) &&
      (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name))
    )
      return p.name.text;
    return "";
  };
  const mentions = (fn: Node, name: string): boolean => {
    let yes = false;
    const walk = (n: Node) => {
      if (yes) return;
      if (ts.isIdentifier(n) && n.text === name) {
        yes = true;
        return;
      }
      ts.forEachChild(n, walk);
    };
    ts.forEachChild(fn, walk);
    return yes;
  };
  const record = (fn: Node) => {
    const names = heldBy(fn);
    return `${++site}${names.length ? `, function () { return [${names.join(", ")}]; }` : ""}`;
  };
  // A function with a prototype that can matter: each declared function (a class is one), and what `new` is used on.
  const isMaker = (
    fn:
      | import("typescript").FunctionExpression
      | import("typescript").FunctionDeclaration,
  ) => {
    if (ts.isFunctionDeclaration(fn)) return true;
    const v = fn.parent,
      s = fn.name ? symbolOf(fn.name) : null,
      t =
        ts.isVariableDeclaration(v) && ts.isIdentifier(v.name)
          ? symbolOf(v.name)
          : null;
    return (!!s && protos.has(s)) || (!!t && protos.has(t));
  };
  // Does the code put names on the global object, or hand that object to somebody? Then each free name is looked up there.
  const ownStart = text.indexOf("var __own_end = 0;"); // the text of runtime.js ends here
  let ownGlobals = false;
  {
    let past = false;
    const look = (n: Node) => {
      if (
        ts.isIdentifier(n) &&
        /^(globalThis|global|self|window)$/.test(n.text) &&
        !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)
      ) {
        const p = n.parent,
          read =
            ts.isPropertyAccessExpression(p) &&
            p.expression === n &&
            !(
              ts.isBinaryExpression(p.parent) &&
              p.parent.left === p &&
              p.parent.operatorToken.kind >= K.FirstAssignment &&
              p.parent.operatorToken.kind <= K.LastAssignment
            ) &&
            !ts.isDeleteExpression(p.parent);
        if (!read && !ts.isTypeOfExpression(p)) ownGlobals = true;
      }
      ts.forEachChild(n, look);
    };
    for (const st of file.statements) {
      if (past) look(st);
      else if (
        ts.isVariableStatement(st) &&
        st.declarationList.declarations[0].name.getText() === "__own_end"
      )
        past = true;
    }
  }
  const tops: string[] = [];
  // The language counts the parameters before the first one with a default value; ES5 has them all.
  const lengthOf = (
    fn:
      | import("typescript").FunctionExpression
      | import("typescript").FunctionDeclaration,
  ): number => {
    const names = fn.parameters.map((q) => q.name.getText());
    let least = -1;
    const at = (e: Node) => {
      if (
        ts.isBinaryExpression(e) &&
        e.operatorToken.kind === K.EqualsEqualsEqualsToken &&
        e.right.getText() === "void 0" &&
        names.includes(e.left.getText())
      ) {
        const i = names.indexOf(e.left.getText());
        if (least < 0 || i < least) least = i;
      }
    };
    for (const st of fn.body?.statements ?? []) {
      if (ts.isExpressionStatement(st) && ts.isStringLiteral(st.expression))
        continue;
      if (ts.isIfStatement(st)) {
        const before = least;
        at(st.expression);
        if (
          least === before &&
          !(
            ts.isBinaryExpression(st.expression) &&
            names.includes(st.expression.left.getText())
          )
        )
          break;
        continue;
      }
      if (ts.isVariableStatement(st)) {
        for (const d of st.declarationList.declarations)
          if (d.initializer && ts.isConditionalExpression(d.initializer))
            at(d.initializer.condition);
        continue;
      }
      break;
    }
    return least;
  };
  const visit = (n: Node) => {
    if (hoisted.has(n)) return;
    let close: (() => void) | null = null;
    if (ts.isFunctionExpression(n)) {
      const name = nameFor(n),
        safe =
          /^[A-Za-z_$][\w$]*$/.test(name) &&
          !RESERVED.test(name) &&
          !mentions(n, name);
      const long = lengthOf(n);
      if (long >= 0) {
        put(n.getStart(), true, "__length(");
      }
      if (name && safe) {
        const at = n.getStart() + "function".length;
        edits.push([at, at, 1, seq++, " " + name]);
      }
      put(n.getStart(), true, "__held(");
      const r = record(n),
        late =
          name && !safe
            ? `${r.includes(",") ? "" : ", undefined"}, ${JSON.stringify(name)}`
            : "";
      close = () =>
        put(
          n.getEnd(),
          false,
          `, ${r}${late})${long >= 0 ? `, ${long})` : ""}`,
        );
    } else if (ts.isFunctionDeclaration(n) && n.name) {
      const block = n.parent,
        r = record(n),
        call = `__held(${n.name.text}, ${r}${isMaker(n) ? `${r.includes(",") ? "" : ", undefined"}, "", true` : ""}); `;
      const long = lengthOf(n),
        sized = long >= 0 ? `__length(${n.name.text}, ${long}); ` : "";
      if (sized) {
        if (ts.isSourceFile(block)) tops.push(sized);
        else if (ts.isBlock(block))
          put(block.getStart() + 1, true, " " + sized);
      }
      // TypeScript's form of a class: (function (_super) { ... function A() {...} ... return A; }(...))
      const last = ts.isBlock(block)
        ? block.statements[block.statements.length - 1]
        : undefined;
      if (
        /^class_\d+$|./.test(n.name.text) &&
        (classes.has(n.name.text) || /^class_\d+$/.test(n.name.text)) &&
        last &&
        ts.isReturnStatement(last) &&
        last.expression &&
        ts.isIdentifier(last.expression) &&
        last.expression.text === n.name.text &&
        ts.isFunctionExpression(block.parent) &&
        !block.parent.name
      )
        put(
          n.body!.getStart() + 1,
          true,
          ` if (!(this instanceof ${n.name.text})) __noNew(${JSON.stringify(n.name.text)});`,
        );
      if (ts.isSourceFile(block)) tops.push(call);
      else if (ts.isBlock(block)) {
        const first = block.statements[0],
          strict =
            first &&
            ts.isExpressionStatement(first) &&
            ts.isStringLiteral(first.expression);
        put(strict ? first.getEnd() : block.getStart() + 1, true, " " + call);
      } else refused.push("a function in an odd place: " + n.name.text);
    } else if (ts.isAccessor(n)) {
      const o = n.parent;
      if (!ts.isObjectLiteralExpression(o))
        refused.push("an accessor outside an object");
    }
    if (ts.isObjectLiteralExpression(n) && n.properties.some(ts.isAccessor)) {
      const list = n.properties.filter(ts.isAccessor).map((p) => {
        if (ts.isComputedPropertyName(p.name))
          refused.push("an accessor with a computed name");
        const r = record(p);
        return `[${JSON.stringify((p.name as any).text)}, ${JSON.stringify(ts.isGetAccessor(p) ? "get" : "set")}, ${r}]`;
      });
      put(n.getStart(), true, "__accessors(");
      close = () => put(n.getEnd(), false, `, [${list.join(", ")}])`);
    }
    if (ts.isMethodDeclaration(n) || ts.isArrowFunction(n) || ts.isClassLike(n))
      refused.push("code that ES5 does not have: " + n.getText().slice(0, 60));
    if (
      ts.isPropertyAccessExpression(n) &&
      /^Object\.definePropert(y|ies)$/.test(n.getText())
    ) {
      edits.push([
        n.getStart(),
        n.getEnd(),
        2,
        seq++,
        n.name.text === "defineProperty" ? "__define" : "__defineAll",
      ]);
      return;
    }
    if (
      ts.isPropertyAccessExpression(n) &&
      /^(Reflect\.(set|deleteProperty|defineProperty|setPrototypeOf|preventExtensions)|Object\.(isFrozen|isSealed|isExtensible)|Reflect\.isExtensible)$/.test(
        n.getText(),
      )
    ) {
      edits.push([
        n.getStart(),
        n.getEnd(),
        2,
        seq++,
        `__asks(${JSON.stringify(n.getText())})`,
      ]);
      return;
    }
    if (
      ts.isPropertyAccessExpression(n) &&
      n.getText() === "Object.create" &&
      !(
        ts.isCallExpression(n.parent) &&
        n.parent.expression === n &&
        n.parent.arguments.length === 1
      )
    ) {
      edits.push([n.getStart(), n.getEnd(), 2, seq++, "__createWith"]);
      return;
    }
    // A free name is a property of the global object: the model can have set its own there.
    if (
      ownGlobals &&
      ts.isIdentifier(n) &&
      !n.text.startsWith("__") &&
      ![
        "undefined",
        "arguments",
        "console",
        "exports",
        "require",
        "module",
        "globalThis",
      ].includes(n.text)
    ) {
      const p = n.parent,
        s = symbolOf(n);
      const place =
        (ts.isPropertyAccessExpression(p) && p.name === n) ||
        (ts.isPropertyAssignment(p) && p.name === n) ||
        ts.isLabeledStatement(p) ||
        ts.isBreakOrContinueStatement(p) ||
        ((ts.isFunctionExpression(p) ||
          ts.isFunctionDeclaration(p) ||
          ts.isVariableDeclaration(p) ||
          ts.isParameter(p)) &&
          p.name === n) ||
        (ts.isAccessor(p) && p.name === n);
      if (
        !place &&
        !s?.declarations?.some(
          (d) => d.pos > ownStart && !isFree({ valueDeclaration: d } as Sym),
        ) &&
        (isFree(s) ||
          (n.pos > ownStart &&
            (s?.valueDeclaration?.pos ?? Infinity) < ownStart))
      ) {
        edits.push([
          n.getStart(),
          n.getEnd(),
          2,
          seq++,
          ts.isShorthandPropertyAssignment(p)
            ? `${n.text}: globalThis.${n.text}`
            : `globalThis.${n.text}`,
        ]);
        return;
      }
    }
    if (
      ts.isCallExpression(n) &&
      /^_super(_\d+)?\.(call|apply)$/.test(n.expression.getText())
    ) {
      const e = n.expression as import("typescript").PropertyAccessExpression;
      edits.push([
        e.getStart(),
        e.getEnd(),
        2,
        seq++,
        e.name.text === "call" ? "__superCall" : "__superApply",
      ]);
      put(n.arguments[0].getStart(), true, `${e.expression.getText()}, `);
      n.arguments.forEach(visit);
      return;
    }
    if (
      ts.isIdentifier(n) &&
      (n.text === "eval" ||
        (n.text === "Function" && ts.isNewExpression(n.parent)))
    ) {
      if (isFree(symbolOf(n))) refused.push("code made at run time: " + n.text);
    }
    ts.forEachChild(n, visit);
    close?.();
  };
  visit(file);
  for (const [fn, number] of calls) {
    const body = (fn as any).body as import("typescript").Block,
      first = body.statements[0],
      strict =
        first &&
        ts.isExpressionStatement(first) &&
        ts.isStringLiteral(first.expression);
    edits.push([
      strict ? first.getEnd() : body.getStart() + 1,
      strict ? first.getEnd() : body.getStart() + 1,
      1,
      -1,
      ` var __call${number} = {};`,
    ]);
  }
  let out = tops.join("") + "\n" + applied(text, edits);
  out += `\nmodule.__fixed = new Set(${JSON.stringify(fixedNames)});\nmodule.__roots = {${[...new Set(roots)].map((r) => `${JSON.stringify(r)}: function () { return ${r}; }`).join(", ")}};\nmodule.__run = __run; module.__idle = function () { return __jobs.length === 0 && __soon.length === 0 && __zero.length === 0; };\n`;
  const names = [...new Set(roots)];
  return {
    code: out,
    shared: `${shared.join("\n")}\nconst __shared = {${[...silent].filter((x) => shared.some((l) => l.startsWith(`const ${x} =`))).join(", ")}};`,
    notes,
    refused: [...new Set(refused)],
    actions,
    rules,
    unsure,
    names,
  };
};
