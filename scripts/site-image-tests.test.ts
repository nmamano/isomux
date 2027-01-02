// scripts/site-image-tests.ts runs the steps of the site image: the two
// builds, the version step and the site tests. Each case runs the real script
// as a process, in a small repository whose steps only record that they ran.
// So the script imports nothing but node: modules and what Bun gives.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const SCRIPT = join(import.meta.dir, "site-image-tests.ts");
const TEST_FILES = [
  "api/_one.test.ts",
  "api/_two.test.ts",
  "site-host/blog.test.ts",
  "site-host/deploy/egress-proxy.test.ts",
  "site-host/server.test.ts",
];
const BUILDS = ["demo", "docs", "version"];

// What one step writes about itself. The environment picks the step that
// fails or hangs.
const RECORD = `
import { appendFileSync, readdirSync, readFileSync } from "node:fs";
export function record(step: string): void {
  const stat = readFileSync("/proc/self/stat", "utf8");
  appendFileSync(process.env.STEP_LOG!, JSON.stringify({
    step,
    cwd: process.cwd(),
    site: readdirSync("site").sort(),
    page: readFileSync("site/index.html", "utf8"),
    pid: process.pid,
    group: Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[2]),
  }) + "\\n");
}
export async function step(name: string, code: number): Promise<void> {
  record(name);
  if (process.env.HANG_AT === name) await Bun.sleep(60_000);
  if (process.env.FAIL_AT === name) process.exit(code);
}
`;

type Step = {
  step: string;
  cwd: string;
  site: string[];
  page: string;
  pid: number;
  group: number;
};

let scratch = "";
beforeAll(() => {
  scratch = realpathSync(mkdtempSync(join(tmpdir(), "site-image-tests-")));
});
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

function write(root: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

function git(root: string, ...args: string[]): void {
  const { exitCode, stderr } = Bun.spawnSync(["git", ...args], {
    cwd: root,
    stdout: "ignore",
    stderr: "pipe",
  });
  if (exitCode !== 0) throw new Error(`git ${args[0]}: ${stderr}`);
}

/**
 * A repository with the script, its steps and, after the add, one edited, one
 * new, one deleted and one ignored file in site/.
 */
function repository(testFiles = TEST_FILES): string {
  const root = mkdtempSync(join(scratch, "repo-"));
  const siteTest = (path: string) => `
    import { expect, it } from "bun:test";
    import { installed } from "installed-package";
    import { record } from ${JSON.stringify(`${"../".repeat(path.split("/").length - 1)}record.ts`)};
    record(${JSON.stringify(path)});
    it("passes", () => {
      expect(installed).toBe(true);
      expect(process.env.FAIL_AT).not.toBe(${JSON.stringify(path)});
    });`;
  write(root, {
    ".gitignore": "node_modules\nsite/demo/\nsite/docs/\nsite/old-build.html\n",
    "package.json": JSON.stringify({
      type: "module",
      scripts: {
        "build:demo": "bun run scripts/build-demo.ts",
        "build:docs": "bun run scripts/build-docs.ts",
      },
    }),
    "record.ts": RECORD,
    "scripts/build-demo.ts": `
      import { mkdirSync } from "node:fs";
      import { step } from "../record.ts";
      await step("demo", 3);
      mkdirSync("site/demo");`,
    "scripts/build-docs.ts": `
      import { mkdirSync } from "node:fs";
      import { step } from "../record.ts";
      await step("docs", 4);
      mkdirSync("site/docs");`,
    "site-host/version-assets.ts": `
      import { readFileSync, writeFileSync } from "node:fs";
      import { step } from "../record.ts";
      await step("version", 5);
      const page = process.argv[2] + "/index.html";
      writeFileSync(page, readFileSync(page, "utf8") + " versioned");`,
    "site/index.html": "committed",
    "site/deleted.html": "",
    // A test that is not one of the image's.
    "scripts/other.test.ts": siteTest("scripts/other.test.ts"),
    ...Object.fromEntries(testFiles.map((path) => [path, siteTest(path)])),
    "node_modules/installed-package/package.json": JSON.stringify({
      name: "installed-package",
      main: "index.js",
      type: "module",
    }),
    "node_modules/installed-package/index.js": "export const installed = true;",
  });
  copyFileSync(SCRIPT, join(root, "scripts/site-image-tests.ts"));
  git(root, "init", "-q");
  git(root, "add", "-A");
  write(root, {
    "site/index.html": "edited",
    "site/new página.html": "",
    "site/old-build.html": "",
  });
  rmSync(join(root, "site/deleted.html"));
  return root;
}

/** Each file of a checkout with its text, without .git. */
function contents(root: string): Record<string, string> {
  const files: Record<string, string> = {};
  for (const path of readdirSync(root, { recursive: true }) as string[]) {
    if (path === ".git" || path.startsWith(".git/")) continue;
    const full = join(root, path);
    files[path] = statSync(full).isFile() ? readFileSync(full, "utf8") : "";
  }
  return files;
}

/** Starts the script of `root` with a temp folder of its own. */
function start(
  root: string,
  args: string[] = [],
  env: Record<string, string> = {},
) {
  const run = mkdtempSync(join(scratch, "run-"));
  const temp = join(run, "tmp");
  const log = join(run, "steps");
  mkdirSync(temp);
  writeFileSync(log, "");
  const proc = Bun.spawn(
    [process.execPath, join(root, "scripts/site-image-tests.ts"), ...args],
    {
      cwd: root,
      env: { ...process.env, TMPDIR: temp, STEP_LOG: log, ...env },
      stdout: "ignore",
      stderr: "pipe",
      // A process group of its own, as scripts/ci.ts starts a stage.
      detached: true,
    },
  );
  return {
    proc,
    temp,
    steps: (): Step[] =>
      readFileSync(log, "utf8")
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => JSON.parse(line)),
  };
}

/** Whether a process still runs: a killed one can be a zombie for a moment. */
function alive(pid: number): boolean {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[0] !== "Z";
  } catch {
    return false;
  }
}

const names = (steps: Step[]) => steps.map(({ step }) => step);

describe("on a copy of the checkout", () => {
  let root = "";
  let before: Record<string, string> = {};
  beforeAll(() => {
    root = repository();
    before = contents(root);
  });

  it("builds, versions and then tests what is on disk, and leaves the checkout as it was", async () => {
    const { proc, temp, steps } = start(root);
    const code = await proc.exited;
    const ran = steps();
    expect(names(ran).slice(0, 3)).toEqual(BUILDS);
    // The image's test files, each once, and no other test.
    expect(names(ran).slice(3).sort()).toEqual(TEST_FILES);
    for (const { step, cwd, site, page } of ran.slice(3))
      expect({ step, inTemp: cwd.startsWith(temp), site, page }).toEqual({
        step,
        inTemp: true,
        site: ["demo", "docs", "index.html", "new página.html"],
        page: "edited versioned",
      });
    expect(code).toBe(0);
    expect(contents(root)).toEqual(before);
    expect(readdirSync(temp)).toEqual([]);
  }, 20_000);

  it("stops at the step that fails, with its exit code, and leaves nothing behind", async () => {
    const cases = [
      { failAt: "demo", code: 3, ran: ["demo"] },
      { failAt: "docs", code: 4, ran: ["demo", "docs"] },
      { failAt: "version", code: 5, ran: BUILDS },
      { failAt: "api/_two.test.ts", code: 1, ran: BUILDS },
    ];
    const results = await Promise.all(
      cases.map(async ({ failAt }) => {
        const { proc, temp, steps } = start(root, [], { FAIL_AT: failAt });
        const code = await proc.exited;
        const ran = names(steps()).filter((step) => !step.includes(".test."));
        return { failAt, code, ran, left: readdirSync(temp) };
      }),
    );
    expect(results).toEqual(cases.map((entry) => ({ ...entry, left: [] })));
    expect(contents(root)).toEqual(before);
  }, 20_000);

  it("ends its running step and removes the copy when a signal stops it", async () => {
    const cases = [
      { signal: "SIGINT", code: 130 },
      { signal: "SIGTERM", code: 143 },
      { signal: "SIGHUP", code: 129 },
    ] as const;
    const results = await Promise.all(
      cases.map(async ({ signal }) => {
        const { proc, temp, steps } = start(root, [], { HANG_AT: "docs" });
        try {
          const limit = performance.now() + 8_000;
          while (steps().length < 2 && performance.now() < limit)
            await Bun.sleep(10);
          const running = steps().at(1);
          expect(running?.step).toBe("docs");
          const copied = readdirSync(temp).length;
          proc.kill(signal);
          const code = await proc.exited;
          return {
            signal,
            code,
            copied,
            left: readdirSync(temp),
            stepRuns: alive(running!.pid),
            // CI ends a stage at its ceiling through the stage's group.
            inGroup: running!.group === proc.pid,
          };
        } finally {
          proc.kill("SIGKILL");
        }
      }),
    );
    expect(results).toEqual(
      cases.map((entry) => ({
        ...entry,
        copied: 1,
        left: [],
        stepRuns: false,
        inGroup: true,
      })),
    );
    expect(contents(root)).toEqual(before);
  }, 20_000);

  it("refuses an argument it does not know before any step", async () => {
    const { proc, steps } = start(root, ["--inplace"]);
    expect(await proc.exited).toBe(2);
    expect(names(steps())).toEqual([]);
  });
});

it("with --in-place, builds and versions the checkout itself and keeps the result", async () => {
  const root = repository();
  const { proc, temp, steps } = start(root, ["--in-place"]);
  const code = await proc.exited;
  const ran = steps();
  expect(names(ran).slice(0, 3)).toEqual(BUILDS);
  expect(names(ran).slice(3).sort()).toEqual(TEST_FILES);
  expect([...new Set(ran.map(({ cwd }) => cwd))]).toEqual([root]);
  expect(code).toBe(0);
  expect(readFileSync(join(root, "site/index.html"), "utf8")).toBe(
    "edited versioned",
  );
  expect(readdirSync(join(root, "site"))).toEqual(
    expect.arrayContaining(["demo", "docs"]),
  );
  expect(readdirSync(temp)).toEqual([]);
}, 20_000);

it("fails when it finds no test of the API", async () => {
  const root = repository(
    TEST_FILES.filter((path) => !path.startsWith("api/")),
  );
  const { proc } = start(root);
  expect(await proc.exited).not.toBe(0);
}, 20_000);
