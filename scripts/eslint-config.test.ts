import { expect, it } from "bun:test";
import { createRequire } from "node:module";
import { dirname, relative, resolve } from "node:path";
import { ESLint } from "eslint";
import tseslint from "typescript-eslint";
import {
  type Part,
  callPart,
  eslintCall,
  lintShell,
} from "./lint-shell-fixture";

// Type-aware lint is off on test code: checking the types of the tests
// costs about 1 GB of ESLint heap (task abf51744), and ESLint builds its
// programs from tsconfig.eslint.ui.json for ui/ and tsconfig.eslint.json for
// the rest, which hold only the files typed lint checks (tasks 6a872fe1 and
// e183e6d1). These cases guard both sides of that cut. A
// misplaced disableTypeChecked (a block without `files`, a glob too wide)
// turns type-aware lint off on production code while lint stays green, and a
// lint tsconfig that holds files typed lint skips costs heap silently: only a
// check of the resolved config sees either.

type RuleMeta = { meta: { docs?: { requiresTypeChecking?: boolean } } };

// typescript-eslint types its plugin as a CompatiblePlugin, without rules.
const { rules } = tseslint.plugin as unknown as {
  rules: Record<string, RuleMeta>;
};
const TYPE_AWARE = Object.entries(rules)
  .filter(([, rule]) => rule.meta.docs?.requiresTypeChecking)
  .map(([name]) => `@typescript-eslint/${name}`);

// Pinned for all of control-plane/** by eslint.config.js.
const PROMISE_FENCE = [
  "@typescript-eslint/no-floating-promises",
  "@typescript-eslint/no-misused-promises",
  "@typescript-eslint/await-thenable",
  "@typescript-eslint/return-await",
];

const LINT_TSCONFIG = "tsconfig.eslint.json";
const LINT_UI_TSCONFIG = "tsconfig.eslint.ui.json";
/** The tsconfig typed lint reads for a file: ui/ has a program of its own. */
const lintTsconfig = (file: string) =>
  file.startsWith("ui/") ? LINT_UI_TSCONFIG : LINT_TSCONFIG;

const root = resolve(import.meta.dir, "..");
// The root config only. ESLint looks up a config from each file's folder, so
// without this a file in a folder with its own config (control-plane/web,
// prototypes) resolves to that config, though `eslint .` from the root
// ignores the folder.
const eslint = new ESLint({
  cwd: root,
  overrideConfigFile: resolve(root, "eslint.config.js"),
});

type ResolvedConfig = {
  languageOptions: {
    parserOptions: {
      project?: unknown;
      projectService?: unknown;
      tsconfigRootDir?: string;
    };
  };
  rules: Record<string, unknown>;
};

/**
 * The tsconfig ESLint builds a file's program from, relative to the
 * repository, or null for none. Anything other than one path is returned as
 * it is, so a check against a path fails on it.
 */
function lintProgram(config: ResolvedConfig): unknown {
  const { project, tsconfigRootDir } = config.languageOptions.parserOptions;
  if (project === undefined || project === null || project === false)
    return null;
  if (typeof project !== "string") return project;
  return relative(root, resolve(tsconfigRootDir ?? root, project));
}

// The web package's own config, as `bun run lint:web` runs it from the root.
const webEslint = new ESLint({
  cwd: root,
  overrideConfigFile: resolve(root, "control-plane/web/eslint.config.mjs"),
});

/** undefined when ESLint does not lint the file. */
async function typeAware(file: string, linter: ESLint = eslint) {
  const config = (await linter.calculateConfigForFile(file)) as
    ResolvedConfig | undefined;
  if (config === undefined) return undefined;
  const on = TYPE_AWARE.filter((name) => {
    const entry = config.rules[name];
    const severity = Array.isArray(entry) ? entry[0] : entry;
    return severity !== undefined && severity !== 0 && severity !== "off";
  });
  return {
    project: lintProgram(config),
    // The project service ignores `project` and types each file with the
    // nearest tsconfig.json, which holds every test.
    projectService: Boolean(
      config.languageOptions.parserOptions.projectService,
    ),
    on,
  };
}

it("keeps type-aware lint on production code and off on test code", async () => {
  // The plugin metadata the check depends on.
  expect(TYPE_AWARE).toContain("@typescript-eslint/no-floating-promises");

  for (const file of ["server/agent-turn.ts", "ui/store.tsx"]) {
    const result = await typeAware(file);
    expect({
      file,
      project: result?.project,
      projectService: result?.projectService,
    }).toEqual({ file, project: lintTsconfig(file), projectService: false });
    expect(result?.on).toEqual(
      expect.arrayContaining([
        "@typescript-eslint/no-floating-promises",
        "@typescript-eslint/no-misused-promises",
        "@typescript-eslint/await-thenable",
        "@typescript-eslint/no-unsafe-assignment",
        "@typescript-eslint/unbound-method",
      ]),
    );
  }

  for (const file of [
    "server/agent-turn.test.ts",
    "ui/store.theme.dom.test.tsx",
    "server/test-support/fake-app-supervisor.ts",
    "ui/test-support/dom.ts",
    "scripts/lint.ts",
  ]) {
    const result = await typeAware(file);
    expect({ file, ...result }).toEqual({
      file,
      project: null,
      projectService: false,
      on: [],
    });
  }
}, 20_000);

it("keeps the promise fence on all control-plane code, tests included", async () => {
  for (const file of ["control-plane/boot.ts", "control-plane/boot.test.ts"]) {
    const result = await typeAware(file);
    expect({
      file,
      project: result?.project,
      projectService: result?.projectService,
    }).toEqual({ file, project: LINT_TSCONFIG, projectService: false });
    expect(result?.on).toEqual(expect.arrayContaining(PROMISE_FENCE));
  }

  const test = await typeAware("control-plane/boot.test.ts");
  expect(test?.on.toSorted()).toStrictEqual(PROMISE_FENCE.toSorted());
}, 20_000);

it("types web code against the web tsconfig, tests included, without the project service", async () => {
  // The project service costs about 30% more heap and time than one program
  // from the same tsconfig (task 95b8f29f).
  for (const file of [
    "control-plane/web/app/api/signup/route.ts",
    "control-plane/web/app/account/account-view.tsx",
    "control-plane/web/app/api/signup/route.test.ts",
    "control-plane/web/app/account/email/email-change-confirm.dom.test.tsx",
  ]) {
    const result = await typeAware(file, webEslint);
    expect({
      file,
      project: result?.project,
      projectService: result?.projectService,
    }).toEqual({
      file,
      project: "control-plane/web/tsconfig.json",
      projectService: false,
    });
    expect(result?.on).toEqual(expect.arrayContaining(PROMISE_FENCE));
  }
}, 20_000);

it("does not lint the gitignored .cache folder at the root", async () => {
  // A package cache that an agent writes there holds third-party sources,
  // which fail to parse under this config.
  expect(await eslint.isPathIgnored("server/agent-turn.ts")).toBe(false);
  for (const file of [
    ".cache/bun/react@19.3.1@@@1/index.js",
    ".cache/visuals/x.ts",
  ]) {
    expect({ file, ignored: await eslint.isPathIgnored(file) }).toEqual({
      file,
      ignored: true,
    });
  }
});

// CI's lint runs with --quiet, which hides warnings. The block for all files
// warns only, and ESLint takes the last block that sets a rule: placed after
// the block for this file, it turns the file's limit off with no failure.
it("keeps the line limit of server/agent-manager.ts an error", async () => {
  const config = (await eslint.calculateConfigForFile(
    "server/agent-manager.ts",
  )) as ResolvedConfig | undefined;
  // ESLint resolves "error" to 2.
  expect(config?.rules["max-lines"]).toEqual([2, expect.anything()]);
}, 20_000);

/** The root files of a tsconfig, read by the TypeScript the parser uses. */
function rootFiles(tsconfig: string): string[] {
  const parser = createRequire(import.meta.url).resolve(
    "@typescript-eslint/typescript-estree",
  );
  const ts = createRequire(parser)("typescript") as typeof import("typescript");
  const path = resolve(root, tsconfig);
  const read = ts.readConfigFile(path, (p) => ts.sys.readFile(p));
  if (read.error) throw new Error(`cannot read ${tsconfig}`);
  const parsed = ts.parseJsonConfigFileContent(
    read.config,
    ts.sys,
    dirname(path),
    undefined,
    path,
  );
  return parsed.fileNames.map((file) => relative(root, file));
}

/** The tracked files with an extension ESLint may lint. */
const tracked = Bun.spawnSync(["git", "ls-files"], { cwd: root })
  .stdout.toString()
  .split("\n")
  .filter((file) => /\.([mc]?[jt]s|[jt]sx)$/.test(file));

it("builds each lint program from exactly the files typed lint checks with it", async () => {
  const typed: string[] = [];
  const untyped = new Set<string>();
  const misplaced: { file: string; project: unknown }[] = [];
  for (const file of tracked) {
    const result = await typeAware(file);
    if (result === undefined) continue;
    if (result.on.length === 0) {
      untyped.add(file);
      continue;
    }
    typed.push(file);
    if (result.project !== lintTsconfig(file))
      misplaced.push({ file, project: result.project });
  }
  expect(misplaced).toEqual([]);

  // The checks below see both sides of each program: typed production code
  // and linted files left untyped (the tests).
  for (const file of ["server/agent-turn.ts", "ui/store.tsx"])
    expect(typed).toContain(file);
  for (const file of [
    "server/agent-turn.test.ts",
    "ui/store.theme.dom.test.tsx",
  ])
    expect(untyped.has(file), file).toBe(true);

  for (const tsconfig of [LINT_TSCONFIG, LINT_UI_TSCONFIG]) {
    const roots = new Set(rootFiles(tsconfig));
    const own = new Set(typed.filter((f) => lintTsconfig(f) === tsconfig));
    // A typed file that is not a root gets typed lint only while a root
    // imports it; when none does, lint fails on it with a parse error. Roots
    // for every typed file keep that independent of the import graph.
    const missing = [...own].filter((file) => !roots.has(file));
    // A root typed lint skips, or types with the other program, costs heap and
    // fails nothing. A root ESLint does not lint at all (generated code) may
    // stay: production code imports it, so it is in the program either way.
    const extra = [...roots].filter(
      (file) => untyped.has(file) || (typed.includes(file) && !own.has(file)),
    );
    expect({ tsconfig, missing, extra }).toEqual({
      tsconfig,
      missing: [],
      extra: [],
    });
  }
}, 60_000);

// `bun run lint` lints the repository in parts, each an ESLint process of its
// own (scripts/lint.ts). Lint stays green on a file that no part holds. A file
// linted without types in a part with a program costs that part time, and one
// file with a program in the untyped part costs it the memory of that program.
it("lints each file in one part, by its program", async () => {
  // The calls that lint really makes, so the check sees what ESLint gets.
  const { calls, stderr } = await lintShell("bun run lint", {});
  // ESLint matches the patterns itself: as ignore patterns, which it reads as
  // --ignore-pattern, for the ones it is given and the ones it leaves out.
  const ignoring = (ignorePatterns: string[]) =>
    new ESLint({
      cwd: root,
      overrideConfigFile: resolve(root, "eslint.config.js"),
      ignorePatterns,
    });
  const parts = calls.map((call) => {
    const { paths, ignored } = eslintCall(call);
    const left = ignoring(ignored);
    // "" is the root, which holds every file. ui is a folder, which as a
    // pattern ends with a slash.
    const named = paths.includes("")
      ? undefined
      : ignoring(paths.map((path) => (path === "ui" ? "ui/" : path)));
    return {
      part: callPart(call),
      holds: async (file: string) =>
        !(await left.isPathIgnored(file)) &&
        (named === undefined || (await named.isPathIgnored(file))),
    };
  });
  expect(parts.map(({ part }) => part).sort(), stderr).toEqual([
    "main",
    "ui",
    "untyped",
  ]);

  const seen: Record<Part | "none", number> = {
    main: 0,
    ui: 0,
    untyped: 0,
    none: 0,
  };
  const wrong: unknown[] = [];
  for (const file of tracked) {
    const result = await typeAware(file);
    const expected =
      result === undefined
        ? "none"
        : result.on.length === 0 && result.project === null
          ? "untyped"
          : lintTsconfig(file) === LINT_UI_TSCONFIG
            ? "ui"
            : "main";
    seen[expected]++;
    const held: string[] = [];
    for (const { part, holds } of parts) if (await holds(file)) held.push(part);
    if (held.join() !== (expected === "none" ? "" : expected))
      wrong.push({ file, expected, held });
  }
  expect(wrong).toEqual([]);
  // Every kind was checked: control-plane/web, for one, is in no part.
  for (const [kind, count] of Object.entries(seen))
    expect(count, kind).toBeGreaterThan(100);
}, 60_000);
