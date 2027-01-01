import { afterEach, describe, expect, it } from "bun:test";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
// Loaded here, so no test pays for it: both configs import it.
import "typescript-eslint";
import { installedPackagesProblem } from "./installed-packages.mjs";

// A worktree keeps the packages of the day it was made, while a rebase brings
// a new bun.lock: ESLint was then green there and red in CI (task 44f76d7b).

const REPO = resolve(import.meta.dir, "..");
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function tempDir(name: string): string {
  const dir = mkdtempSync(join(tmpdir(), name));
  dirs.push(dir);
  return dir;
}

function write(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

/**
 * A checkout whose packages match its bun.lock: a dependency, a scoped one, an
 * alias, and a devDependency. The lock also holds a second version of "plain"
 * nested under another package, before and after its own entry.
 */
const LOCKED = {
  plain: "plain@1.2.0",
  "@scope/typed": "@scope/typed@2.0.1",
  alias: "npm-name@3.1.0",
  linter: "linter@4.0.0",
};
const INSTALLED: Record<string, string> = {
  plain: "1.2.0",
  "@scope/typed": "2.0.1",
  alias: "3.1.0",
  linter: "4.0.0",
};

function checkout(
  change: {
    installed?: Record<string, string | undefined>;
    locked?: Record<string, string | undefined>;
  } = {},
): string {
  // The space: the printed command must still name one folder.
  const root = join(tempDir("installed-packages-test-"), "a checkout");
  write(
    join(root, "package.json"),
    JSON.stringify({
      dependencies: {
        plain: "1.2.0",
        "@scope/typed": "2.0.1",
        alias: "npm:npm-name@3.1.0",
      },
      devDependencies: { linter: "4.0.0" },
    }),
  );
  const entry = (key: string, resolved: string) =>
    `    "${key}": ["${resolved}", "", { "dependencies": { "@other/dep": "^7.0.0", "plain": "^9.0.0" } }, "sha512-AAAA=="],\n`;
  const entries = Object.entries({ ...LOCKED, ...change.locked })
    .filter((pair): pair is [string, string] => pair[1] !== undefined)
    .map(([key, resolved]) => entry(key, resolved));
  write(
    join(root, "bun.lock"),
    [
      '{\n  "lockfileVersion": 1,\n  "packages": {\n',
      entry("consumer/plain", "plain@9.9.9"),
      ...entries,
      entry("linter/plain", "plain@9.9.9"),
      "  }\n}\n",
    ].join("\n"),
  );
  for (const [name, version] of Object.entries({
    ...INSTALLED,
    ...change.installed,
  }))
    if (version !== undefined)
      write(
        join(root, "node_modules", name, "package.json"),
        JSON.stringify({ name, version }),
      );
  return root;
}

/** The names of LOCKED that a problem mentions. */
const named = (problem: string | undefined) =>
  Object.keys(LOCKED).filter((name) => problem?.includes(name));

describe("installedPackagesProblem", () => {
  it("finds nothing when every package has its bun.lock version", () => {
    expect(installedPackagesProblem(checkout())).toBeUndefined();
  });

  it.each([
    ["an older dependency", "plain", "1.1.9", "1.2.0"],
    ["a newer dependency", "plain", "1.3.0", "1.2.0"],
    ["a scoped dependency", "@scope/typed", "2.0.0", "2.0.1"],
    ["an alias", "alias", "3.0.0", "3.1.0"],
    ["a devDependency", "linter", "3.9.0", "4.0.0"],
  ])("names %s, and no package that matches", (_, name, installed, locked) => {
    const problem = installedPackagesProblem(
      checkout({ installed: { [name]: installed } }),
    );
    expect(named(problem)).toEqual([name]);
    expect(problem).toContain(installed);
    expect(problem).toContain(locked);
  });

  it("names a package that is not installed, with its bun.lock version", () => {
    const problem = installedPackagesProblem(
      checkout({ installed: { linter: undefined } }),
    );
    expect(named(problem)).toEqual(["linter"]);
    expect(problem).toContain("4.0.0");
  });

  it("names a package that bun.lock does not hold", () => {
    // "plain" still has its nested entries, which are not its own.
    const problem = installedPackagesProblem(
      checkout({ locked: { plain: undefined } }),
    );
    expect(named(problem)).toEqual(["plain"]);
  });

  it("names every package that differs", () => {
    const problem = installedPackagesProblem(
      checkout({ installed: { plain: "1.0.0", linter: undefined } }),
    );
    expect(named(problem)).toEqual(["plain", "linter"]);
  });

  it("ends with a command that installs the lockfile in that checkout", async () => {
    const root = checkout({ installed: { plain: "1.0.0" } });
    const problem = installedPackagesProblem(root) ?? "";
    const command = problem.slice(problem.lastIndexOf("bun install"));
    // The shell's own reading of the command, with bun as a function.
    const shell = Bun.spawn(
      ["sh", "-c", `bun() { printf '%s\\n' "$@"; }\n${command}`],
      { stdout: "pipe" },
    );
    expect(
      (await new Response(shell.stdout).text()).trim().split("\n"),
    ).toEqual(["install", "--frozen-lockfile", "--cwd", root]);
  });
});

/**
 * A copy of this repository's lint files with its real packages. With
 * `drift`, bun.lock asks for another version of a package that is installed.
 */
function lintRoot(drift: boolean): string {
  const root = tempDir("installed-packages-lint-");
  for (const file of [
    "package.json",
    "bun.lock",
    "eslint.config.js",
    "control-plane/web/eslint.config.mjs",
    "scripts/installed-packages.mjs",
    "scripts/lint-parts.mjs",
    "scripts/lint.ts",
    "scripts/heap-report.ts",
    "scripts/heap-preload.cjs",
  ]) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    copyFileSync(join(REPO, file), join(root, file));
  }
  symlinkSync(join(REPO, "node_modules"), join(root, "node_modules"));
  if (drift) {
    const path = join(root, "bun.lock");
    const lock = readFileSync(path, "utf8");
    const changed = lock.replace(
      /^( {4}"typescript-eslint": \["typescript-eslint@)[^"]+"/m,
      '$10.0.1"',
    );
    if (changed === lock) throw new Error("no typescript-eslint in bun.lock");
    writeFileSync(path, changed);
  }
  return root;
}

// ESLint loads one of these however it starts, also when the per-file gate or
// an editor runs it without lint.ts. The import runs in this process, whose
// cwd is the real repository: a check of the cwd would miss the drift.
describe.each(["eslint.config.js", "control-plane/web/eslint.config.mjs"])(
  "%s",
  (file) => {
    const load = (root: string) =>
      import(join(root, file)) as Promise<{ default: unknown }>;

    it("loads only when the packages match bun.lock", async () => {
      expect((await load(lintRoot(false))).default).toBeArray();
      const root = lintRoot(true);
      const error = await load(root).then(
        () => undefined,
        (reason: unknown) => reason,
      );
      expect(error).toBeInstanceOf(Error);
      const { message } = error as Error;
      expect(message).toContain("typescript-eslint");
      expect(message).toContain("0.0.1");
      expect(message).toContain(root);
    });
  },
);

describe("scripts/lint.ts", () => {
  /** Runs lint.ts with a `bun` on PATH that records that ESLint started. */
  async function lint(root: string, args: string[]) {
    const bin = join(root, "bin");
    const started = join(root, "eslint-started");
    mkdirSync(bin);
    writeFileSync(join(bin, "bun"), `#!/bin/sh\necho x >> '${started}'\n`);
    chmodSync(join(bin, "bun"), 0o755);
    const child = Bun.spawn(
      [process.execPath, join(root, "scripts/lint.ts"), ...args],
      {
        cwd: root,
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          ISOMUX_HEAP_REPORT: undefined,
        },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return {
      code,
      output: stdout + stderr,
      eslintStarted: existsSync(started),
    };
  }

  it.each([[[]], [["--web"]], [["--fix"]]])(
    "starts ESLint only when the packages match bun.lock %j",
    async (args: string[]) => {
      expect(await lint(lintRoot(false), args)).toMatchObject({
        code: 0,
        eslintStarted: true,
      });
      const drifted = await lint(lintRoot(true), args);
      expect(drifted).toMatchObject({ code: 1, eslintStarted: false });
      expect(drifted.output).toContain("0.0.1");
    },
  );
});
