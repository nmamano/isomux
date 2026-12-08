// The manifest of each model: formal/<model>/sources.json lists the code the
// model copies, with a fingerprint per symbol (or per file). The nightly job
// (formal/nightly.ts) compares the fingerprints with main and files a task
// when the code moved; formal/sources.test.ts checks that every listed path
// and symbol still resolves. formal/README.md, "How a model stays in step
// with the code".
//
//   bun formal/sources.ts record <model> [--at <rev>]
//       rewrite the model's fingerprints from the code at <rev> (default:
//       the working tree). Run it only after you read the model against
//       that code.
//   bun formal/sources.ts drift [<model>...]
//       list what moved since the fingerprints were recorded

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

// One file the model copies: the symbols it copies, or the whole file.
export interface SourceEntry {
  path: string;
  // symbol name -> fingerprint of its normalized text
  symbols?: Record<string, string>;
  // fingerprint of the whole file, for an entry without symbols: a
  // TypeScript file's token text (wholeText), any other file's bytes
  file?: string;
}

export interface Manifest {
  // The repository the paths live in, when not this one ("isomux-loop").
  repo?: string;
  // The commit the fingerprints were taken at, when `record --at` took them
  // from git. Absent when they came from the working tree: the commit that
  // last changed sources.json then marks them.
  recordedAt?: string;
  sources: SourceEntry[];
}

// Reads a file of a repository (undefined: this one) as main has it; null
// when the file does not exist.
export type Read = (repo: string | undefined, path: string) => string | null;

export interface DriftItem {
  path: string;
  symbol?: string;
  kind: "changed" | "gone";
}

const CLOSERS = new Set([
  ts.SyntaxKind.CloseParenToken,
  ts.SyntaxKind.CloseBracketToken,
  ts.SyntaxKind.CloseBraceToken,
  ts.SyntaxKind.GreaterThanToken,
]);

// The tokens of a declaration, comments and trivia left out, joined by one
// space; a trailing comma before a closer is dropped. A reflow by prettier
// or a comment edit gives the same text. The tokens are the leaves of the
// parsed tree, so a template literal's text stays whole.
function tokenText(node: ts.Node, sf: ts.SourceFile): string {
  const tokens: { kind: ts.SyntaxKind; text: string }[] = [];
  const visit = (n: ts.Node) => {
    if (
      n.kind >= ts.SyntaxKind.FirstJSDocNode &&
      n.kind <= ts.SyntaxKind.LastJSDocNode
    )
      return;
    const children = n.getChildren(sf);
    if (children.length > 0) {
      for (const c of children) visit(c);
      return;
    }
    if (n.kind === ts.SyntaxKind.SyntaxList) return;
    if (CLOSERS.has(n.kind) && tokens.at(-1)?.kind === ts.SyntaxKind.CommaToken)
      tokens.pop();
    tokens.push({ kind: n.kind, text: n.getText(sf) });
  };
  visit(node);
  return tokens.map((t) => t.text).join(" ");
}

// A function or method overload signature: a declaration with no body.
function isSignature(node: ts.Node): boolean {
  return (
    (ts.isFunctionDeclaration(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isConstructorDeclaration(node)) &&
    node.body === undefined
  );
}

// Collects the addressable declarations, by name, as lists of nodes (an
// overloaded function or method is one name with several nodes).
function tsDeclarations(path: string, text: string): Map<string, ts.Node[]> {
  const tsx = path.endsWith(".tsx");
  const sf = ts.createSourceFile(
    path,
    text,
    ts.ScriptTarget.Latest,
    true,
    tsx ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const found = new Map<string, { kind: string; nodes: ts.Node[] }>();
  // Overload signatures before one body are one function; a get and a set
  // accessor are one member. Anything else that repeats a name throws.
  const joins = (prev: ts.Node[], node: ts.Node): boolean => {
    if (prev.every((n) => isSignature(n)) && !ts.isAccessor(node)) return true;
    return (
      prev.length === 1 &&
      ts.isAccessor(prev[0]) &&
      ts.isAccessor(node) &&
      prev[0].kind !== node.kind
    );
  };
  const add = (name: string, kind: string, node: ts.Node) => {
    const seen = found.get(name);
    if (!seen) found.set(name, { kind, nodes: [node] });
    else if (
      seen.kind === kind &&
      kind === "function" &&
      joins(seen.nodes, node)
    )
      seen.nodes.push(node);
    else
      throw new Error(
        `${path}: ${name} names two declarations; list the one the model copies under a name that is unique`,
      );
  };
  const functionBody = (outer: string, fn: ts.FunctionDeclaration) => {
    for (const st of fn.body?.statements ?? []) {
      if (ts.isFunctionDeclaration(st) && st.name)
        add(`${outer}.${st.name.text}`, "function", st);
      else if (ts.isVariableStatement(st))
        for (const d of st.declarationList.declarations)
          if (ts.isIdentifier(d.name)) add(`${outer}.${d.name.text}`, "var", d);
    }
  };
  for (const st of sf.statements) {
    if (ts.isFunctionDeclaration(st)) {
      if (!st.name) continue;
      add(st.name.text, "function", st);
      functionBody(st.name.text, st);
    } else if (ts.isClassDeclaration(st) && st.name) {
      const cls = st.name.text;
      add(cls, "class", st);
      for (const m of st.members) {
        const name = ts.isConstructorDeclaration(m)
          ? "constructor"
          : m.name &&
              (ts.isIdentifier(m.name) ||
                ts.isPrivateIdentifier(m.name) ||
                ts.isStringLiteral(m.name))
            ? m.name.text
            : null;
        // Overloads and a get/set pair are one member.
        if (name) add(`${cls}.${name}`, "function", m);
      }
    } else if (ts.isVariableStatement(st)) {
      for (const d of st.declarationList.declarations)
        if (ts.isIdentifier(d.name)) add(d.name.text, "var", d);
    } else if (
      ts.isInterfaceDeclaration(st) ||
      ts.isTypeAliasDeclaration(st) ||
      ts.isEnumDeclaration(st)
    ) {
      add(st.name.text, "type", st);
    }
  }
  return new Map([...found].map(([k, v]) => [k, v.nodes]));
}

// The functions of a shell script: a definition at column 0, `name() {` or
// `function name {`, either on one line or up to the next line that is
// exactly `}`. Here-document bodies are skipped. Text: the lines without
// full-line comments and blank lines, runs of whitespace as one space.
function shellDeclarations(path: string, text: string): Map<string, string> {
  const lines = text.split("\n");
  const inDoc: boolean[] = Array.from(lines, () => false);
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*#/.test(lines[i])) continue;
    const h = /<<(-?)\s*['"]?([A-Za-z_]\w*)['"]?/.exec(
      lines[i].replaceAll("<<<", ""),
    );
    if (!h) continue;
    let j = i + 1;
    const ends = (l: string) => (h[1] ? l.replace(/^\t+/, "") : l) === h[2];
    while (j < lines.length && !ends(lines[j])) inDoc[j++] = true;
    if (j < lines.length) inDoc[j] = true;
    i = j;
  }
  const definition = (line: string) =>
    /^(?:function\s+)?([A-Za-z_][\w-]*)\s*\(\)\s*\{(.*)$/.exec(line) ??
    /^function\s+([A-Za-z_][\w-]*)\s*\{(.*)$/.exec(line);
  const out = new Map<string, string>();
  for (let i = 0; i < lines.length; i++) {
    if (inDoc[i]) continue;
    const m = definition(lines[i]);
    if (!m) continue;
    const body = [lines[i]];
    // A one-line group needs a ; or & before its }.
    if (!/[;&]\s*\}\s*;?\s*$/.test(m[2])) {
      let j = i + 1;
      while (j < lines.length && (inDoc[j] || lines[j] !== "}")) {
        if (!inDoc[j] && definition(lines[j]))
          throw new Error(
            `${path}: ${m[1]} has no closing } at column 0 before the next function`,
          );
        body.push(lines[j++]);
      }
      if (j >= lines.length)
        throw new Error(`${path}: ${m[1]} has no closing } at column 0`);
      body.push(lines[j]);
      i = j;
    }
    if (out.has(m[1]))
      throw new Error(`${path}: ${m[1]} names two shell functions`);
    out.set(
      m[1],
      body
        .filter((l) => !/^\s*(#.*)?$/.test(l))
        .map((l) => l.trim().replace(/\s+/g, " "))
        .join("\n"),
    );
  }
  return out;
}

// The addressable declarations of a TypeScript or shell file, by name, each
// as its text with comments and trivia left out. Throws when a name matches
// two declarations.
export function normalizedSymbols(
  path: string,
  text: string,
): Map<string, string> {
  if (path.endsWith(".sh")) return shellDeclarations(path, text);
  if (!/\.(ts|tsx|mts)$/.test(path))
    throw new Error(`${path}: only .ts, .tsx and .sh files have symbols`);
  const out = new Map<string, string>();
  for (const [name, nodes] of tsDeclarations(path, text))
    out.set(name, nodes.map((n) => tokenText(n, n.getSourceFile())).join(" "));
  return out;
}

// The text a whole-file entry is fingerprinted from: a TypeScript file as
// its tokens (comments, line breaks and indents left out, a trailing comma
// dropped, as for a symbol), any other file as it is.
export function wholeText(path: string, text: string): string {
  if (!/\.(ts|tsx|mts)$/.test(path)) return text;
  const sf = ts.createSourceFile(
    path,
    text,
    ts.ScriptTarget.Latest,
    true,
    path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  return tokenText(sf, sf);
}

export function fingerprint(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export function drift(manifest: Manifest, read: Read): DriftItem[] {
  const out: DriftItem[] = [];
  for (const entry of manifest.sources) {
    const text = read(manifest.repo, entry.path);
    if (!entry.symbols) {
      if (text === null) out.push({ path: entry.path, kind: "gone" });
      else if (fingerprint(wholeText(entry.path, text)) !== entry.file)
        out.push({ path: entry.path, kind: "changed" });
      continue;
    }
    const now =
      text === null
        ? new Map<string, string>()
        : normalizedSymbols(entry.path, text);
    for (const [symbol, fp] of Object.entries(entry.symbols)) {
      const t = now.get(symbol);
      if (t === undefined) out.push({ path: entry.path, symbol, kind: "gone" });
      else if (fingerprint(t) !== fp)
        out.push({ path: entry.path, symbol, kind: "changed" });
    }
  }
  return out;
}

// The manifest with every fingerprint taken from the code as read now.
export function record(manifest: Manifest, read: Read): Manifest {
  return {
    ...manifest,
    sources: manifest.sources.map((entry) => {
      const text = read(manifest.repo, entry.path);
      if (text === null) throw new Error(`${entry.path}: no such file`);
      if (!entry.symbols)
        return { ...entry, file: fingerprint(wholeText(entry.path, text)) };
      const now = normalizedSymbols(entry.path, text);
      const symbols: Record<string, string> = {};
      for (const symbol of Object.keys(entry.symbols)) {
        const t = now.get(symbol);
        if (t === undefined)
          throw new Error(`${entry.path}: no declaration named ${symbol}`);
        symbols[symbol] = fingerprint(t);
      }
      return { ...entry, symbols };
    }),
  };
}

// Files of formal/ outside the model's folder that its check.sh reads.
const SHARED_INPUTS: Record<string, string[]> = {
  authority: ["formal/guard-calls.ts"],
};

// The repository paths whose change makes the nightly re-run the model.
export function modelInputs(model: string, manifest: Manifest): string[] {
  return [
    `formal/${model}/`,
    "formal/tla-literal.ts",
    ...(SHARED_INPUTS[model] ?? []),
    ...(manifest.repo ? [] : manifest.sources.map((s) => s.path)),
  ];
}

const FORMAL = import.meta.dir;
const ROOT = join(FORMAL, "..");

export function manifestPath(model: string): string {
  return join(FORMAL, model, "sources.json");
}

// The models: the folders of formal/.
export function modelNames(): string[] {
  return readdirSync(FORMAL, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
}

export function loadManifest(model: string): Manifest {
  return JSON.parse(readFileSync(manifestPath(model), "utf8")) as Manifest;
}

// A Read over git at <rev> (repos maps a repo name to its folder), or over
// the working tree when rev is undefined.
export function gitRead(
  rev: string | undefined,
  repos: Record<string, string> = {},
): Read {
  return (repo, path) => {
    const dir = repo === undefined ? ROOT : repos[repo];
    if (dir === undefined) throw new Error(`no folder given for repo ${repo}`);
    if (rev === undefined) {
      const file = join(dir, path);
      return existsSync(file) ? readFileSync(file, "utf8") : null;
    }
    try {
      return execFileSync("git", ["-C", dir, "show", `${rev}:${path}`], {
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
        stdio: ["ignore", "pipe", "ignore"],
      });
    } catch {
      return null;
    }
  };
}

function main(args: string[]): void {
  const [cmd, ...rest] = args;
  const at = rest.indexOf("--at");
  const rev = at >= 0 ? rest[at + 1] : undefined;
  const repoArgs: Record<string, string> = {};
  for (let i = 0; i < rest.length; i++)
    if (rest[i] === "--repo") {
      const [name, dir] = rest[i + 1].split("=");
      repoArgs[name] = dir;
    }
  const models = rest.filter(
    (a, i) => !a.startsWith("--") && !rest[i - 1]?.startsWith("--"),
  );
  if (cmd === "record" && models.length === 1) {
    const model = models[0];
    const manifest = loadManifest(model);
    const { recordedAt: _old, ...next } = record(
      manifest,
      gitRead(rev, repoArgs),
    );
    const dir = manifest.repo === undefined ? ROOT : repoArgs[manifest.repo];
    const at =
      rev === undefined
        ? {}
        : {
            recordedAt: execFileSync("git", ["-C", dir, "rev-parse", rev], {
              encoding: "utf8",
            }).trim(),
          };
    const { sources, ...head } = next;
    writeFileSync(
      manifestPath(model),
      JSON.stringify({ ...head, ...at, sources }, null, 2) + "\n",
    );
    console.log(`recorded ${model}${rev ? ` at ${rev}` : ""}`);
    return;
  }
  if (cmd === "drift") {
    let any = false;
    for (const model of models.length ? models : modelNames()) {
      const manifest = loadManifest(model);
      if (
        manifest.repo !== undefined &&
        repoArgs[manifest.repo] === undefined
      ) {
        console.log(`${model}: not checked (no --repo ${manifest.repo}=<dir>)`);
        continue;
      }
      const items = drift(manifest, gitRead(rev, repoArgs));
      for (const d of items) {
        any = true;
        console.log(
          `${model}: ${d.path}${d.symbol ? ` ${d.symbol}` : ""} ${d.kind}`,
        );
      }
    }
    process.exitCode = any ? 1 : 0;
    return;
  }
  console.error(
    "usage: bun formal/sources.ts record <model> [--at <rev>] [--repo name=dir]\n" +
      "       bun formal/sources.ts drift [<model>...] [--at <rev>] [--repo name=dir]",
  );
  process.exitCode = 2;
}

if (import.meta.main) main(process.argv.slice(2));
