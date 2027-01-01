// Picks the scoped tests for `scripts/ci-remote.sh --gate` from a diff, so a
// worker does not name them from memory. The gate runs the CLI below from the
// checkout under test and adds the paths the worker names.
//
//   bun scripts/gate-tests.ts
//
// prints `base <sha>` (or `base none` with no main), then one line per test
// the remote runs, `cp <path>` per control-plane test (they need Postgres, so
// they run in a step of their own), `lint <path>` per changed source file for
// ESLint, `web` when the diff can break control-plane/web, and `shell` when it
// touches a shell script.
import { Glob } from "bun";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { posix } from "node:path";
import { SHEBANG } from "./shell-pipe-grep.ts";
import { TEST_FILE } from "./test-shards.ts";

/** What the selector reads: the tracked files at HEAD and the changed paths. */
export type GateTestsInput = {
  /** Every path tracked at HEAD. */
  files: string[];
  /** A tracked file's text, or undefined when it cannot be read. */
  read: (path: string) => string | undefined;
  /** Paths the diff adds, changes, deletes or renames (both names). */
  changed: string[];
  /** Whole-tree tests: test path -> globs of the files it reads. */
  wholeTree: Record<string, string[]>;
  /** Path-list tests: test path -> globs of the lists of paths it resolves. */
  pathLists: Record<string, string[]>;
};

export type GateTests = {
  /** Test files the remote gate runs. */
  tests: string[];
  /** Selected tests under control-plane/: they need Postgres. */
  controlPlaneTests: string[];
  /** The diff can break control-plane/web: run `bun run ci:web`. */
  web: boolean;
  /**
   * The diff touches a shell script, or what `bun run shellcheck` reads: run
   * it.
   */
  shell: boolean;
  /**
   * Changed source files at HEAD for ESLint, less those under
   * control-plane/web, which ci:web lints whole.
   */
  lint: string[];
};

/**
 * A hub: a module, not changed, with more importers than this, tests
 * included (load edges do not count, so a load edge never makes a hub that
 * stops a walk without it), and more test files than this behind them (the
 * tests a walk from it with no stop would select). The walk stops at a hub.
 * Its own tests run only when it imports a changed file directly: a change
 * to shared/i18n/en.ts runs the tests of translate.ts, but not the 147 tests
 * of server/test-support/harness.ts that a longer path reaches. Without a stop,
 * any copy edit selected 687 of 1149 test files. A facade that many modules
 * import with few tests behind them, such as
 * control-plane/web/lib/services.server.ts, is no hub. Past a hub, a test
 * that reaches a changed source file still runs when its file name shares a
 * word (nameWords) with that file's name: a change to server/message-queue.ts
 * runs server/test-support/queue-reliability.test.ts, which reaches it only
 * through harness.ts. Over the last 150 commits on main, on the tree of
 * 2026-11-17 (1473 test files), the tests this selects per commit: median
 * 287, p90 669, max 842 (median 267, p90 658, max 836 without the name
 * match).
 */
export const HUB_IMPORTERS = 20;

/**
 * Tests that read the tree by walking it, not by importing it: test path ->
 * globs of the files it reads. A test that calls Bun.Glob, `git ls-files` or
 * readdirSync over the repository, or walks an import graph from an entry
 * file, belongs here, also when a helper module it imports does the walk.
 * treeWalkers finds most of them, and gate-tests.test.ts fails on one in
 * neither this table nor NOT_WHOLE_TREE.
 */
export const WHOLE_TREE_TESTS: Record<string, string[]> = {
  "api/_site-agent-readiness.test.ts": ["site/**/*.html"],
  "control-plane/create-latch.test.ts": ["control-plane/*.ts"],
  "control-plane/deploy/image.test.ts": ["control-plane/**/*.ts"],
  "control-plane/stripe/fixtures.test.ts": [
    "control-plane/stripe/fixtures/*.json",
  ],
  "control-plane/stripe/ownership.test.ts": ["control-plane/**/*.ts"],
  "control-plane/web-boundary.test.ts": ["control-plane/**/*.{ts,tsx}"],
  "control-plane/web-reachability.test.ts": ["control-plane/web/**/*.{ts,tsx}"],
  "control-plane/web/lib/i18n/catalog.test.ts": [
    "control-plane/web/**/*.{ts,tsx}",
  ],
  // Walks the imports and the path reads of the code in the container image.
  "deploy/container/context.test.ts": [
    "server/**/*.ts",
    "shared/**/*.ts",
    "companion/**/*.ts",
    "deploy/container/*.ts",
    "api/*.ts",
  ],
  "deploy/install-docs.test.ts": ["**/*.md"],
  "formal/provisioning/conformance.test.ts": ["control-plane/**/*.ts"],
  "scripts/bun-pins.test.ts": ["**/*Dockerfile"],
  "scripts/dependency-pins.test.ts": ["**/package.json"],
  "scripts/eslint-config.test.ts": ["**/*.{ts,tsx,js,mjs,cjs}"],
  // treeWalkers reads every test and each source file a test imports.
  "scripts/gate-tests.test.ts": ["**/*.{ts,tsx,js,jsx,mjs,cjs,mts,cts}"],
  "scripts/hosting-docs.test.ts": ["docs/**/*.md"],
  "scripts/indexnow.test.ts": ["docs/**/*.md"],
  // runProofs lists the rule files of server/policy/rules.
  "scripts/policy-proofs.test.ts": ["server/policy/rules/*.cedar"],
  // A shell script is *.sh or any file with a sh or bash shebang.
  "scripts/shell-pipe-grep.test.ts": ["**"],
  "scripts/site-i18n-check.test.ts": ["docs/**/*.md"],
  "scripts/test-shards.test.ts": ["**/*.test.{ts,tsx}"],
  // A link can have any name, and its target can be any file that goes away.
  "scripts/tracked-links.test.ts": ["**"],
  // Every workflow, and a composite action (action.yml) wherever it lives.
  "scripts/workflow-pins.test.ts": ["**/*.{yml,yaml}"],
  // The files of each type check program, and what the UI programs import.
  "scripts/typecheck-partitions.test.ts": ["**/*.{ts,tsx}"],
  "scripts/use-cases-docs.test.ts": [
    "site/**/*.html",
    "docs/**/*.md",
    "site/use-cases/*",
  ],
  // Read every topic of server/agent-reference.ts, which loads them at import.
  "server/agent-reference.test.ts": ["server/agent-reference/*.md"],
  "server/backends/opencode/authority-broker.prompt-routes.test.ts": [
    "server/agent-reference/*.md",
  ],
  // Only safe-id.ts makes a SafeId.
  "server/session-id-paths.test.ts": ["server/**/*.ts"],
  "server/test-support/routes-table-reference.test.ts": [
    "server/agent-reference/*.md",
  ],
  "server/test-support/system-prompt.test.ts": ["server/agent-reference/*.md"],
  // The site's server loads the functions and the middleware by name.
  "site-host/image-inputs.test.ts": ["api/*.ts", "middleware.ts"],
  // The memories pin check reads every source file of the folder.
  "server/backends/codex/session-bootstrap.test.ts": [
    "server/backends/codex/*.ts",
  ],
  "server/backends/codex/safety-hook-install.test.ts": ["server/**/*.ts"],
  "server/backends/opencode/supervisor.test.ts": [
    "server/backends/opencode/*.ts",
  ],
  "server/skills.test.ts": ["skills/**"],
  // Walk the import graph from an entry they do not import.
  "server/test-support/routes-agent-avatar.test.ts": [
    "server/**/*.ts",
    "shared/**/*.ts",
    "ui/office/*.tsx",
    "ui/components/*.tsx",
  ],
  "ui/first-bundle.test.ts": ["ui/**/*.{ts,tsx}", "shared/**/*.ts"],
  "server/test-support/source-hygiene.test.ts": ["**"],
  "site-host/server.test.ts": ["site/**", "docs/**/*.md"],
  "ui/audit-operations.test.ts": ["server/**/*.ts"],
  "ui/shorten-scan.test.ts": ["ui/**/*.{ts,tsx}"],
};

/**
 * Tests that resolve the repository paths a tracked file lists: test path ->
 * globs of the list files. Such a test runs when the diff changes a listed
 * path (a move, a delete, or an edit that renames a symbol the test looks
 * up) or a list file. A list names a path as a JSON string. Add a test that
 * reads a list of repository paths here: no check finds one that is missing.
 */
export const PATH_LIST_TESTS: Record<string, string[]> = {
  // Every path and symbol of each formal model's manifest must resolve.
  "formal/sources.test.ts": ["formal/*/sources.json"],
};

// What treeWalkers takes for a walk of the repository: git ls-files, git
// ls-tree, git grep (argv or shell), a Bun Glob, and readdirSync on an
// uppercase repository constant (ROOT, REPO, REPO_ROOT), bare or in join() or
// resolve(). It misses readdirSync on a lowercase name (most are temp dirs)
// and a walk more than one import away from the test.
const WALK = [
  /\bls-(?:files|tree)\b/,
  /\bgit["'`]?\s*,\s*\[?\s*["'`]grep\b|\bgit grep\b/,
  /\bGlob\s*\(/,
  /\breaddirSync\(\s*(?:(?:join|resolve)\(\s*)?(?:ROOT|REPO|REPO_ROOT)\b/,
];

/**
 * Tests that treeWalkers flags but that do not walk the repository: test
 * path -> why.
 */
export const NOT_WHOLE_TREE: Record<string, string> = {
  // formal/sources.ts lists the manifests of a commit with ls-tree.
  "formal/schedules/conformance.test.ts":
    "imports only normalizedSymbols of formal/sources.ts",
  "formal/sources-merge.test.ts":
    "runs the ls-tree of formal/sources.ts in a temp repo",
  "formal/sources.test.ts":
    "does not run the ls-tree of formal/sources.ts; PATH_LIST_TESTS has it",
  "scripts/ci-remote-gate.test.ts":
    "runs the ls-tree of formal/sources.ts in a temp repo",
  "scripts/prompt-headroom.test.ts":
    "prompt-headroom.ts lists a commit with ls-tree; the test runs it in a temp repo",
  "scripts/private-names.test.ts":
    "private-names.ts runs git grep; the test runs it in a temp repo",
  "scripts/update-deps-sync.test.ts":
    'a list of tool names that holds "git" then "grep"',
  "server/agent-runner/runner.test.ts":
    "isomux-diff.ts runs ls-files in an agent's folder",
  "server/backends/codex/confine-env.test.ts":
    "folder-files.ts globs in an agent's folder",
  "server/backends/opencode/transport-failure.test.ts":
    "globs the logs of a temp state root",
  "server/folder-files.test.ts": "folder-files.ts globs in a temp folder",
  "server/safety-policy-call-text.test.ts":
    "names `git grep` only as a command the safety hook classifies",
  "server/safety-policy-diff-git-grep.test.ts":
    "names `git grep` only as a command the safety hook classifies",
  "server/safety-policy-readers.test.ts": "names `git grep` only in a comment",
  "server/safety-policy-store-search.test.ts":
    "names `git grep` only as a command the safety hook classifies",
  "server/safety-policy-git-end.test.ts":
    "runs git ls-files in copies of a scratch repo",
  "server/safety-policy-git.test.ts":
    "names `git grep` only as a command the safety hook classifies",
  "server/safety-policy-xargs.test.ts":
    "names `git ls-files` only as a command the safety hook classifies",
  "server/safety-policy-unlisted.test.ts":
    "names `git ls-files` only as a command the safety hook classifies",
  "server/safety-policy-unknown-values.test.ts":
    "names `git ls-files` only as a command the safety hook classifies",
  "server/safety-policy-unlisted-fixes.test.ts":
    "names `git ls-tree` only as a command the safety hook classifies",
  "server/test-support/agent-manager.di.test.ts":
    "globs the logs of a temp state root",
  "server/test-support/agent-manager.opencode.live.test.ts":
    "globs the logs of a temp state root",
  "server/test-support/capabilities-office.test.ts":
    "folder-files.ts globs in an agent's folder",
  "server/test-support/live-unit-cleanup.test.ts":
    "matches unit names against a Glob",
};

/**
 * The tracked tests that look like they walk the tree, sorted: a test whose
 * own text, or the text of a non-test module it imports directly, holds a
 * walk signature.
 */
export function treeWalkers(
  files: string[],
  read: (path: string) => string | undefined,
): string[] {
  const resolve = resolver(new Set(files));
  const walks = (text: string) => WALK.some((form) => form.test(text));
  // Many tests import the same module: read and test it once.
  const helpers = new Map<string, boolean>();
  const helperWalks = (module: string): boolean => {
    let found = helpers.get(module);
    if (found === undefined) {
      const text = read(module);
      helpers.set(module, (found = text !== undefined && walks(text)));
    }
    return found;
  };
  return files
    .filter((test) => {
      if (!isTest(test) || !SOURCE.test(test)) return false;
      const text = read(test);
      if (text === undefined) return false;
      if (walks(text)) return true;
      return runtimeImports(test, text, resolve).some(
        (module) => !isTest(module) && helperWalks(module),
      );
    })
    .sort();
}

// The root tsconfig.json's `paths`.
const ALIASES: [string, string][] = [["@shared/", "shared/"]];
const SOURCE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
// What `bun run shellcheck` checks a script with, beside the scripts.
const SHELLCHECK_FILES = new Set([
  ".shellcheckrc",
  "scripts/shellcheck.ts",
  // It finds the scripts.
  "scripts/shell-pipe-grep.ts",
]);
const SUFFIXES = [
  "",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  "/index.ts",
  "/index.tsx",
  "/index.js",
];
// A string literal on one line.
const STRING = /(["'`])((?:(?!\1)[^\\\n]|\\.)*)\1/g;
// One inside an import, require() or mock.module(): an import edge, which the
// import walk follows with its hub stop.
const IMPORT_STRING =
  /(\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*|\bmodule\s*\(\s*)(["'`])(?:(?!\2)[^\\\n]|\\.)*\2/g;
// A load by a computed path: import(), require() or a require function of
// createRequire (nodeRequire, webRequire) on anything but a string literal.
const COMPUTED_LOAD = /(?:\bimport|require)\s*\(\s*[^"'`\s)]/i;

/** The path pieces a test's string literals hold, outside its imports. */
function pathPieces(unimported: string): Set<string> {
  const pieces = new Set<string>();
  for (const [, , body] of unimported.matchAll(STRING))
    // A piece keeps [ and ]: Next.js names a dynamic route directory [id].
    for (const piece of body.split(/[^\w@.[\]-]+/))
      if (piece) pieces.add(piece);
  return pieces;
}

/**
 * A test names a path when its pieces hold the file name and each directory
 * below the deepest one the test and the file share, in any order: a whole
 * literal, a path relative to the test, or join(import.meta.dir, "web",
 * "route.ts").
 */
function namesPath(test: string, pieces: Set<string>, path: string): boolean {
  const dirs = path.split("/");
  if (!pieces.has(dirs.pop()!)) return false;
  const own = test.split("/").slice(0, -1);
  let shared = 0;
  while (shared < dirs.length && dirs[shared] === own[shared]) shared++;
  return dirs.slice(shared).every((d) => pieces.has(d));
}

// Pieces of a file name that say what kind of file it is, not its subject.
const KIND_WORDS = new Set([
  "test",
  "dom",
  "di",
  "live",
  "e2e",
  "index",
  "ts",
  "tsx",
  "js",
  "mjs",
  "cjs",
  "jsx",
]);

/**
 * The words of a file name: camelCase split (an acronym run splits before its
 * last capital, so URLBar is url and bar), lowercased, split on every
 * character that is not a letter or a digit, less KIND_WORDS. The directory
 * names do not count.
 */
function nameWords(path: string): Set<string> {
  const name = path
    .slice(path.lastIndexOf("/") + 1)
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1-$2")
    .toLowerCase();
  return new Set(
    name.split(/[^a-z0-9]+/).filter((w) => w && !KIND_WORDS.has(w)),
  );
}

function isTest(path: string): boolean {
  // Bun skips node_modules and dot directories.
  return (
    TEST_FILE.test(path) &&
    !path.split("/").some((s) => s.startsWith(".") || s === "node_modules")
  );
}

function resolver(files: Set<string>) {
  return (from: string, spec: string): string | undefined => {
    let base: string | undefined;
    for (const [alias, dir] of ALIASES)
      if (spec.startsWith(alias)) base = dir + spec.slice(alias.length);
    if (base === undefined) {
      if (!spec.startsWith("./") && !spec.startsWith("../")) return undefined;
      base = posix.normalize(posix.join(posix.dirname(from), spec));
    }
    for (const suffix of SUFFIXES)
      if (files.has(base + suffix)) return base + suffix;
    // TypeScript lets `./x.js` name x.ts.
    const ts = base.replace(/\.(m?)js$/, ".$1ts");
    if (ts !== base && files.has(ts)) return ts;
    return undefined;
  };
}

const transpilers = new Map<string, Bun.Transpiler>();

/**
 * The tracked files `file` imports at run time: type-only imports change
 * nothing, and a file that does not parse imports nothing (tsc reports it).
 */
function runtimeImports(
  file: string,
  text: string,
  resolve: ReturnType<typeof resolver>,
): string[] {
  const loader = /x$/.test(file) ? "tsx" : /ts$/.test(file) ? "ts" : "js";
  let transpiler = transpilers.get(loader);
  if (!transpiler)
    transpilers.set(loader, (transpiler = new Bun.Transpiler({ loader })));
  let imports: { path: string }[];
  try {
    imports = transpiler.scanImports(text);
  } catch {
    return [];
  }
  const targets: string[] = [];
  for (const { path } of imports) {
    const target = resolve(file, path);
    if (target !== undefined && target !== file) targets.push(target);
  }
  return targets;
}

export function selectGateTests(input: GateTestsInput): GateTests {
  const files = new Set(input.files);
  const changed = new Set(input.changed);
  const selected = new Set<string>();

  for (const [test, globs] of Object.entries(input.wholeTree)) {
    if (!files.has(test) || !isTest(test))
      throw new Error(`whole-tree table: ${test} is not a tracked test file`);
    for (const pattern of globs) {
      const glob = new Glob(pattern);
      if (!input.files.some((f) => glob.match(f)))
        throw new Error(
          `whole-tree table: ${test}: ${pattern} matches no tracked file`,
        );
      if (input.changed.some((f) => glob.match(f))) selected.add(test);
    }
  }

  for (const [test, globs] of Object.entries(input.pathLists)) {
    if (!files.has(test) || !isTest(test))
      throw new Error(`path-list table: ${test} is not a tracked test file`);
    for (const pattern of globs) {
      const glob = new Glob(pattern);
      const lists = input.files.filter((f) => glob.match(f));
      if (lists.length === 0)
        throw new Error(
          `path-list table: ${test}: ${pattern} matches no tracked file`,
        );
      // A list the diff adds, changes or deletes.
      if (input.changed.some((f) => glob.match(f))) selected.add(test);
      for (const list of lists) {
        const text = input.read(list);
        // A list names a path as a JSON string: server/a.ts is not in
        // "server/a.tsx".
        if (
          text !== undefined &&
          input.changed.some((f) => text.includes(JSON.stringify(f)))
        )
          selected.add(test);
      }
    }
  }

  // Reverse runtime import edges: module -> the files that import it.
  const resolve = resolver(files);
  const importers = new Map<string, string[]>();
  // Load edges per module, left out of its importer count.
  const loads = new Map<string, number>();
  const addImporter = (target: string, file: string) => {
    const list = importers.get(target);
    if (list) list.push(file);
    else importers.set(target, [file]);
  };
  // Source files by file name, for the load edges.
  const byName = new Map<string, string[]>();
  for (const file of input.files)
    if (SOURCE.test(file)) {
      const name = file.slice(file.lastIndexOf("/") + 1);
      const list = byName.get(name);
      if (list) list.push(file);
      else byName.set(name, [file]);
    }
  // Modules, not tests, whose strings name a changed path.
  const namers: string[] = [];
  // A module names a path only if its text holds the file name.
  const changedNames = input.changed.map((f) =>
    f.slice(f.lastIndexOf("/") + 1),
  );
  for (const file of input.files) {
    if (!SOURCE.test(file)) continue;
    const text = input.read(file);
    if (text === undefined) continue;
    if (isTest(file)) {
      if (changed.has(file)) selected.add(file);
      const unimported = text.replace(IMPORT_STRING, "");
      const pieces = pathPieces(unimported);
      if (input.changed.some((f) => namesPath(file, pieces, f)))
        selected.add(file);
      // A test that loads a module by a computed path imports each source
      // file it names. One that only reads files as text imports none.
      if (COMPUTED_LOAD.test(unimported))
        for (const piece of pieces)
          for (const target of byName.get(piece) ?? [])
            if (target !== file && namesPath(file, pieces, target)) {
              addImporter(target, file);
              loads.set(target, (loads.get(target) ?? 0) + 1);
            }
    } else if (changedNames.some((name) => text.includes(name))) {
      const pieces = pathPieces(text.replace(IMPORT_STRING, ""));
      if (input.changed.some((f) => namesPath(file, pieces, f)))
        namers.push(file);
    }
    for (const target of runtimeImports(file, text, resolve))
      addImporter(target, file);
  }

  // More than HUB_IMPORTERS test files behind a module: the distinct tests
  // that import it or a module that reaches it, at any depth.
  const crowded = new Map<string, boolean>();
  const manyTestsBehind = (module: string): boolean => {
    let many = crowded.get(module);
    if (many !== undefined) return many;
    const tests = new Set<string>();
    const seen = new Set([module]);
    const queue = [module];
    while (queue.length > 0 && tests.size <= HUB_IMPORTERS)
      for (const f of importers.get(queue.pop()!) ?? [])
        if (!seen.has(f)) {
          seen.add(f);
          if (isTest(f)) tests.add(f);
          else queue.push(f);
        }
    many = tests.size > HUB_IMPORTERS;
    crowded.set(module, many);
    return many;
  };

  // A test also names what a module it imports names, when that module is no
  // hub: a fixture that copies or runs files by path (ci-remote-fixture.ts)
  // names them for each test file that uses it.
  for (const module of namers) {
    const from = importers.get(module) ?? [];
    const hub =
      from.length - (loads.get(module) ?? 0) > HUB_IMPORTERS &&
      manyTestsBehind(module);
    if (!hub) for (const f of from) if (isTest(f)) selected.add(f);
  }

  // The files that import a changed file directly.
  const direct = new Set([...changed].flatMap((f) => importers.get(f) ?? []));
  const queue = [...changed];
  const reached = new Set(queue);
  while (queue.length > 0) {
    const module = queue.pop()!;
    const from = importers.get(module) ?? [];
    const hub =
      !changed.has(module) &&
      from.length - (loads.get(module) ?? 0) > HUB_IMPORTERS &&
      manyTestsBehind(module);
    if (!hub || direct.has(module))
      for (const f of from) if (isTest(f)) selected.add(f);
    if (hub) continue;
    for (const f of from)
      if (!isTest(f) && !reached.has(f)) {
        reached.add(f);
        queue.push(f);
      }
  }

  // A test behind a hub that reaches a changed source file, with no stop,
  // and whose file name shares a word with that file's name.
  for (const file of changed) {
    if (isTest(file) || !SOURCE.test(file)) continue;
    const own = nameWords(file);
    if (own.size === 0) continue;
    const seen = new Set([file]);
    const queue = [file];
    while (queue.length > 0)
      for (const f of importers.get(queue.pop()!) ?? [])
        if (!seen.has(f)) {
          seen.add(f);
          if (!isTest(f)) queue.push(f);
          else if ([...nameWords(f)].some((w) => own.has(w))) selected.add(f);
        }
  }

  // Every file that reaches a changed one, with no stop at hubs.
  let web = input.changed.some((f) => f.startsWith("control-plane/web/"));
  const all = [...changed];
  const seen = new Set(all);
  while (!web && all.length > 0)
    for (const f of importers.get(all.pop()!) ?? [])
      if (!seen.has(f)) {
        if (f.startsWith("control-plane/web/")) web = true;
        seen.add(f);
        all.push(f);
      }

  const tests = [...selected].filter((f) => files.has(f)).sort();
  return {
    tests: tests.filter((f) => !f.startsWith("control-plane/")),
    controlPlaneTests: tests.filter((f) => f.startsWith("control-plane/")),
    web,
    // A deleted *.sh counts: another script can source it.
    shell: input.changed.some(
      (f) =>
        f.endsWith(".sh") ||
        SHELLCHECK_FILES.has(f) ||
        SHEBANG.test(input.read(f) ?? ""),
    ),
    lint: input.changed
      .filter(
        (f) =>
          files.has(f) && SOURCE.test(f) && !f.startsWith("control-plane/web/"),
      )
      .sort(),
  };
}

function git(...args: string[]): string {
  return execFileSync("git", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trimEnd();
}

// -z: git quotes a path with unusual characters otherwise.
function paths(text: string): string[] {
  return text.split("\0").filter(Boolean);
}

function main(): void {
  const top = git("rev-parse", "--show-toplevel");
  let base: string | undefined;
  for (const ref of ["main", "origin/main"])
    try {
      base = git("-C", top, "merge-base", ref, "HEAD");
      break;
    } catch {
      // The next ref.
    }
  if (base === undefined) {
    console.log("base none");
    return;
  }
  const result = selectGateTests({
    files: paths(git("-C", top, "ls-tree", "-r", "-z", "--name-only", "HEAD")),
    read: (path) => {
      try {
        return readFileSync(posix.join(top, path), "utf8");
      } catch {
        return undefined;
      }
    },
    changed: paths(
      git("-C", top, "diff", "-z", "--name-only", "--no-renames", base, "HEAD"),
    ),
    wholeTree: WHOLE_TREE_TESTS,
    pathLists: PATH_LIST_TESTS,
  });
  const out = [
    `base ${base}`,
    ...result.tests,
    ...result.controlPlaneTests.map((f) => `cp ${f}`),
    ...result.lint.map((f) => `lint ${f}`),
  ];
  if (result.web) out.push("web");
  if (result.shell) out.push("shell");
  console.log(out.join("\n"));
}

if (import.meta.main) {
  try {
    main();
  } catch (error) {
    console.error(
      `gate-tests: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(1);
  }
}
