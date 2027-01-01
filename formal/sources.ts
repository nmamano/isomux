// The manifest of each model: formal/<model>/sources.json lists the code the
// model copies, with a fingerprint per symbol (or per file). The nightly job
// (formal/nightly.ts) compares the fingerprints with main and files a task
// when the code moved; formal/sources.test.ts checks that every listed path
// and symbol still resolves, and that a commit that changes a manifest
// leaves no new stale fingerprint in it (staleRecords). formal/README.md,
// "How a model stays in step with the code".
//
//   bun formal/sources.ts record <model> [--at <rev>]
//       rewrite the model's fingerprints from the code at <rev> (default:
//       the working tree), as prettier formats it. Run it only after you
//       read the model against that code. <rev> must be a commit in main:
//       CI refuses a recordedAt outside the commit's history.
//   bun formal/sources.ts drift [<model>...]
//       list what moved since the fingerprints were recorded
//   bun formal/sources.ts since <base> [<head>]
//       one line for each model that the diff from commit <base> to commit
//       <head> (default: HEAD) leaves behind (leftBehind), none when there is
//       no such model. Exits 0 either way: scripts/ci-remote.sh --gate prints
//       the lines as a note.

import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as prettier from "prettier";
import ts from "typescript";

// One file the model copies: the symbols it copies, or the whole file.
export interface SourceEntry {
  path: string;
  // symbol name -> fingerprint of its normalized text, as prettier formats
  // the file
  symbols?: Record<string, string>;
  // fingerprint of the whole file as prettier formats it, for an entry
  // without symbols: a TypeScript file's token text (wholeText), any other
  // file's bytes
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

// A file's text as the format pass at the merge leaves it: Isomux Main runs
// prettier on the files a task touched, so a record taken on an unformatted
// branch must hold after it. prettier's output when it formats the path
// under root (a parser for its name, not named by root's .gitignore or
// .prettierignore, as for the prettier CLI), with root's config; else the
// text as it is.
async function formatted(
  path: string,
  text: string,
  root: string,
): Promise<string> {
  const file = join(root, path);
  const info = await prettier.getFileInfo(file, {
    ignorePath: [join(root, ".gitignore"), join(root, ".prettierignore")],
  });
  if (info.ignored || info.inferredParser === null) return text;
  const config = await prettier.resolveConfig(file, { editorconfig: true });
  return prettier.format(text, { ...config, filepath: file });
}

// root: the folder whose prettier config and ignore files apply to the
// manifest's paths (default: this repository). A fingerprint is of the text
// as prettier formats it; the raw text is compared first, so a formatted
// file is never formatted again.
export async function drift(
  manifest: Manifest,
  read: Read,
  root: string = ROOT,
): Promise<DriftItem[]> {
  const found = await driftNow(manifest, read, root);
  return found.map(({ item }) => item);
}

// drift, each item with the fingerprint of its current text, as prettier
// formats it (null when the code is gone).
async function driftNow(
  manifest: Manifest,
  read: Read,
  root: string,
): Promise<{ item: DriftItem; now: string | null }[]> {
  const out: { item: DriftItem; now: string | null }[] = [];
  for (const entry of manifest.sources) {
    const text = read(manifest.repo, entry.path);
    if (!entry.symbols) {
      if (text === null) {
        out.push({ item: { path: entry.path, kind: "gone" }, now: null });
        continue;
      }
      if (fingerprint(wholeText(entry.path, text)) === entry.file) continue;
      const now = fingerprint(
        wholeText(entry.path, await formatted(entry.path, text, root)),
      );
      if (now !== entry.file)
        out.push({ item: { path: entry.path, kind: "changed" }, now });
      continue;
    }
    const raw =
      text === null
        ? new Map<string, string>()
        : normalizedSymbols(entry.path, text);
    let pretty: Map<string, string> | undefined;
    for (const [symbol, fp] of Object.entries(entry.symbols)) {
      const t = raw.get(symbol);
      if (t === undefined) {
        out.push({
          item: { path: entry.path, symbol, kind: "gone" },
          now: null,
        });
        continue;
      }
      if (fingerprint(t) === fp) continue;
      pretty ??= normalizedSymbols(
        entry.path,
        await formatted(entry.path, text!, root),
      );
      const p = pretty.get(symbol);
      const now = p === undefined ? null : fingerprint(p);
      if (now !== fp)
        out.push({ item: { path: entry.path, symbol, kind: "changed" }, now });
    }
  }
  return out;
}

// The manifest with every fingerprint taken from the code as read now, as
// prettier formats it.
export async function record(
  manifest: Manifest,
  read: Read,
  root: string = ROOT,
): Promise<Manifest> {
  const sources: SourceEntry[] = [];
  for (const entry of manifest.sources) {
    const raw = read(manifest.repo, entry.path);
    if (raw === null) throw new Error(`${entry.path}: no such file`);
    const text = await formatted(entry.path, raw, root);
    if (!entry.symbols) {
      sources.push({
        ...entry,
        file: fingerprint(wholeText(entry.path, text)),
      });
      continue;
    }
    const now = normalizedSymbols(entry.path, text);
    const symbols: Record<string, string> = {};
    for (const symbol of Object.keys(entry.symbols)) {
      const t = now.get(symbol);
      if (t === undefined)
        throw new Error(`${entry.path}: no declaration named ${symbol}`);
      symbols[symbol] = fingerprint(t);
    }
    sources.push({ ...entry, symbols });
  }
  return { ...manifest, sources };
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
// server-code/ holds models that run the server's own functions, so it has no
// manifest.
export function modelNames(): string[] {
  return readdirSync(FORMAL, { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name !== "server-code")
    .map((d) => d.name)
    .sort();
}

export function loadManifest(model: string): Manifest {
  return JSON.parse(readFileSync(manifestPath(model), "utf8")) as Manifest;
}

// A Read over git at <rev> (repos maps a repo name to its folder, root is
// this repository's folder), or over the working tree when rev is undefined.
export function gitRead(
  rev: string | undefined,
  repos: Record<string, string> = {},
  root: string = ROOT,
): Read {
  return (repo, path) => {
    const dir = repo === undefined ? root : repos[repo];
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

// A manifest the last commit changed and left with new stale fingerprints:
// drift items, or a recordedAt that is not in HEAD's history.
export type StaleRecord =
  | { model: string; items: DriftItem[] }
  | { model: string; recordedAt: string; notInHistory: true };

// What a drift item was compared with: the symbol ("" for a whole file) and
// the fingerprint the manifest gives it, without the path.
function recordKey(manifest: Manifest, item: DriftItem): string {
  const { symbol } = item;
  const fps = manifest.sources
    .filter((s) => s.path === item.path)
    .map((s) => (symbol === undefined ? s.file : s.symbols?.[symbol]));
  return JSON.stringify([symbol ?? "", fps.find((fp) => fp !== undefined)]);
}

// The records of a model's manifest at HEAD^ that HEAD^'s own code did not
// match.
async function staleBefore(dir: string, model: string): Promise<Set<string>> {
  const read = gitRead("HEAD^", {}, dir);
  const text = read(undefined, `formal/${model}/sources.json`);
  if (text === null) return new Set();
  const manifest = JSON.parse(text) as Manifest;
  const items = await drift(manifest, read, dir);
  return new Set(items.map((d) => recordKey(manifest, d)));
}

// The CI check of the records: for each model of this repository whose
// formal/<model>/sources.json differs between HEAD^ and the working tree of
// <dir>, the drift against the working tree (or at its recordedAt). At the
// merge the squash is one commit on main, so HEAD^..HEAD is the whole task.
// A record that was already stale at HEAD^ and keeps its fingerprint is left
// out, at any path: a commit that only moves listed code edits the manifest's
// paths, and the drift from before stays the nightly's. A manifest with a
// recordedAt gets no such pass: it claims a read at that commit.
// Throws when <dir> is not a git work tree or HEAD has no parent.
export async function staleRecords(dir: string): Promise<StaleRecord[]> {
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", dir, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  let inside = "";
  try {
    inside = git("rev-parse", "--is-inside-work-tree");
  } catch {
    // Not a git folder.
  }
  if (inside !== "true") {
    throw new Error(
      `${dir} is not a git work tree: the check compares the manifests with HEAD^`,
    );
  }
  try {
    git("rev-parse", "--verify", "--quiet", "HEAD^");
  } catch {
    throw new Error(
      `HEAD has no parent in ${dir} (a shallow clone or a first commit): the check compares the manifests with HEAD^`,
    );
  }
  const changed = git(
    "diff",
    "--name-only",
    "--no-renames",
    "HEAD^",
    "--",
    "formal/*/sources.json",
  )
    .split("\n")
    .map((p) => /^formal\/([^/]+)\/sources\.json$/.exec(p)?.[1])
    .filter((m): m is string => m !== undefined)
    .sort();
  const out: StaleRecord[] = [];
  for (const model of changed) {
    const file = join(dir, "formal", model, "sources.json");
    if (!existsSync(file)) continue;
    const manifest = JSON.parse(readFileSync(file, "utf8")) as Manifest;
    if (manifest.repo !== undefined) continue;
    const rev = manifest.recordedAt;
    if (rev !== undefined) {
      const ancestor = spawnSync("git", [
        "-C",
        dir,
        "merge-base",
        "--is-ancestor",
        rev,
        "HEAD",
      ]);
      if (ancestor.status !== 0) {
        out.push({ model, recordedAt: rev, notInHistory: true });
        continue;
      }
    }
    let items = await drift(manifest, gitRead(rev, {}, dir), dir);
    if (items.length > 0 && rev === undefined) {
      const before = await staleBefore(dir, model);
      items = items.filter((d) => !before.has(recordKey(manifest, d)));
    }
    if (items.length > 0) out.push({ model, items });
  }
  return out;
}

// What a diff leaves behind in one model: the listed code that the diff
// changed and the manifest at its end does not match, or why the model could
// not be checked.
export type LeftBehind =
  { model: string; items: DriftItem[] } | { model: string; fault: string };

// The models of <dir>'s repository that the diff from commit <base> to commit
// <head> leaves behind, by name. Drift that <base> has already, with the same
// record and the same code, is not the diff's, at any path. Both commits are
// read from git, manifests included. Throws when git cannot compare them.
export async function leftBehind(
  dir: string,
  base: string,
  head: string,
): Promise<LeftBehind[]> {
  // -z: without it, git quotes a path that is not ASCII.
  const paths = (...args: string[]) =>
    execFileSync("git", ["-C", dir, ...args], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    })
      .split("\0")
      .filter((p) => p !== "");
  const changed = new Set(
    paths("diff", "--name-only", "--no-renames", "-z", base, head, "--"),
  );
  const atHead = gitRead(head, {}, dir);
  const atBase = gitRead(base, {}, dir);
  const out: LeftBehind[] = [];
  for (const file of paths("ls-tree", "-r", "-z", "--name-only", head)) {
    const model = /^formal\/([^/]+)\/sources\.json$/.exec(file)?.[1];
    if (model === undefined) continue;
    // The manifest at one commit, less what the diff cannot have moved: with
    // the same manifest at both commits, the entries of unchanged files.
    const manifestAt = (read: Read): Manifest => {
      const text = read(undefined, file);
      if (text === null) return { sources: [] };
      const manifest = JSON.parse(text) as Manifest;
      const sources = manifest.sources.filter(
        (s) => changed.has(file) || changed.has(s.path),
      );
      return { ...manifest, sources };
    };
    try {
      const manifest = manifestAt(atHead);
      if (manifest.repo !== undefined) continue;
      let found = await driftNow(manifest, atHead, dir);
      if (found.length > 0) {
        const old = manifestAt(atBase);
        const key = (m: Manifest, d: (typeof found)[number]) =>
          JSON.stringify([recordKey(m, d.item), d.now]);
        const before = new Set(
          (await driftNow(old, atBase, dir)).map((d) => key(old, d)),
        );
        found = found.filter((d) => !before.has(key(manifest, d)));
      }
      if (found.length > 0)
        out.push({ model, items: found.map((d) => d.item) });
    } catch (err) {
      const fault = err instanceof Error ? err.message : String(err);
      out.push({ model, fault: fault.split("\n")[0] || "unknown error" });
    }
  }
  return out.sort((a, b) => (a.model < b.model ? -1 : 1));
}

function leftBehindLine(left: LeftBehind): string {
  if ("fault" in left)
    return `⚠ formal: ${left.model}: not checked (${left.fault})`;
  const names = left.items.map(
    (d) => `${d.symbol ?? d.path}${d.kind === "gone" ? " (gone)" : ""}`,
  );
  return `⚠ formal: ${left.model} copies code that this diff changes (${names.join(", ")}): compare the model, then record it or change it`;
}

async function main(args: string[]): Promise<void> {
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
    const dir = manifest.repo === undefined ? ROOT : repoArgs[manifest.repo];
    const { recordedAt: _old, ...next } = await record(
      manifest,
      gitRead(rev, repoArgs),
      dir,
    );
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
      const items = await drift(
        manifest,
        gitRead(rev, repoArgs),
        manifest.repo === undefined ? ROOT : repoArgs[manifest.repo],
      );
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
  if (cmd === "since" && (rest.length === 1 || rest.length === 2)) {
    for (const left of await leftBehind(ROOT, rest[0], rest[1] ?? "HEAD"))
      console.log(leftBehindLine(left));
    return;
  }
  console.error(
    "usage: bun formal/sources.ts record <model> [--at <rev>] [--repo name=dir]\n" +
      "       bun formal/sources.ts drift [<model>...] [--at <rev>] [--repo name=dir]\n" +
      "       bun formal/sources.ts since <base> [<head>]",
  );
  process.exitCode = 2;
}

if (import.meta.main) await main(process.argv.slice(2));
