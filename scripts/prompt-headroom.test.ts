// scripts/prompt-headroom.ts: the gate fails the diff that makes a rendered
// system prompt, or the privileged section, grow while it is over
// SYSTEM_PROMPT_WARN_AT of its cap (task 3886eae4). The pure check first,
// then the CLI on a real git repo whose server/system-prompt-size.ts is a
// stub that reads its sizes from a JSON file in the commit. Zero LLM, no
// network.

import { afterEach, describe, expect, it } from "bun:test";
import { spawnSync } from "child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join, relative } from "path";
import {
  PRIVILEGED_SECTION_CAP,
  SYSTEM_PROMPT_CAPS,
  SYSTEM_PROMPT_WARN_AT,
} from "../server/system-prompt-caps.ts";
import type { SystemPromptSizes } from "../server/system-prompt-size.ts";
import { promptHeadroom } from "./prompt-headroom.ts";

const CLI = join(import.meta.dir, "prompt-headroom.ts");
const CAPS: SystemPromptSizes = {
  ...SYSTEM_PROMPT_CAPS,
  privileged: PRIVILEGED_SECTION_CAP,
};
const SIZES = ["claude", "codex", "opencode", "privileged"] as const;
/** The largest size of each that is not over the share. */
const share = (size: keyof SystemPromptSizes) =>
  Math.floor(CAPS[size] * SYSTEM_PROMPT_WARN_AT);
/** Every size `offset` bytes from its share (negative: under it). */
const atShare = (offset: number): SystemPromptSizes => ({
  claude: share("claude") + offset,
  codex: share("codex") + offset,
  opencode: share("opencode") + offset,
  privileged: share("privileged") + offset,
});

describe("promptHeadroom", () => {
  it.each(SIZES)(
    "fails %s when it grows while over the share, with its bytes and cap",
    (size) => {
      const before = atShare(-200);
      const after = { ...before };
      before[size] = share(size) + 10;
      after[size] = share(size) + 11;
      expect(promptHeadroom(before, after)).toEqual([
        {
          size,
          before: share(size) + 10,
          after: share(size) + 11,
          cap: CAPS[size],
        },
      ]);
    },
  );

  it.each(SIZES)(
    "fails %s when it grows from under the share to over it",
    (size) => {
      const before = atShare(-200);
      const after = { ...before, [size]: share(size) + 1 };
      expect(promptHeadroom(before, after)).toEqual([
        {
          size,
          before: share(size) - 200,
          after: share(size) + 1,
          cap: CAPS[size],
        },
      ]);
    },
  );

  // The share is a strict bound, as in the cap test's warning.
  it("passes sizes that grow to the share and no further", () => {
    expect(promptHeadroom(atShare(-200), atShare(0))).toEqual([]);
  });

  it("passes sizes over the share that stay the same or shrink", () => {
    expect(promptHeadroom(atShare(100), atShare(100))).toEqual([]);
    expect(promptHeadroom(atShare(100), atShare(1))).toEqual([]);
  });

  it("reports every size that fails, and only those", () => {
    const before = atShare(50);
    const after = {
      claude: share("claude") + 51,
      codex: share("codex") + 49,
      opencode: share("opencode") + 50,
      privileged: share("privileged") + 60,
    };
    expect(
      promptHeadroom(before, after)
        .map((v) => v.size)
        .sort(),
    ).toEqual(["claude", "privileged"]);
  });

  // Each size has its own cap: a Codex size that is under Claude's share is
  // over Codex's.
  it("measures each size against its own cap", () => {
    const codex = share("codex") + 1;
    expect(codex).toBeLessThan(share("claude"));
    const before = atShare(-500);
    const v = promptHeadroom(before, { ...before, codex, claude: codex });
    expect(v.map((x) => [x.size, x.cap])).toEqual([
      ["codex", SYSTEM_PROMPT_CAPS.codex],
    ]);
  });
});

// --- CLI: bun scripts/prompt-headroom.ts <base>, run in the repo ------------

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

const SIZE_MODULE = "server/system-prompt-size.ts";
const SIZE_FILE = "server/prompt-sizes.json";

type Probe = {
  /** Every measurement writes a line to this file, outside the repo. */
  log: string;
  /** Prints a line on stdout when the module loads. */
  noise?: boolean;
  /** largestSystemPromptSizes throws. */
  throws?: boolean;
  /** The module imports a package from node_modules. */
  usesPackage?: boolean;
};

/**
 * A stand-in for the size module: it reads SIZE_FILE next to itself, so each
 * commit measures its own sizes, and logs where and how it ran.
 */
function sizeModule(probe: Probe): string {
  return `import { appendFileSync, readFileSync } from "node:fs";
${probe.usesPackage ? 'import { probeOffset } from "headroom-probe-pkg";\n' : "const probeOffset = 0;\n"}
appendFileSync(${JSON.stringify(probe.log)}, JSON.stringify({
  dir: import.meta.dir,
  home: process.env.ISOMUX_HOME ?? null,
  leak: process.env.HEADROOM_PROBE_LEAK ?? null,
}) + "\\n");
${probe.noise ? 'console.log("loading the prompt modules");\n' : ""}
export function largestSystemPromptSizes() {
  ${probe.throws ? 'throw new Error("size-module-threw");' : ""}
  const sizes = JSON.parse(readFileSync(new URL("./prompt-sizes.json", import.meta.url), "utf8"));
  return typeof sizes.claude === "number" ? { ...sizes, claude: sizes.claude + probeOffset } : sizes;
}
`;
}

type Repo = { dir: string; log: string; probe: Probe };

function repo(probe: Partial<Probe> = {}): Repo {
  const dir = mkdtempSync(join(tmpdir(), "isomux-prompt-headroom-"));
  dirs.push(dir);
  const log = join(dir, "probe.log");
  const top = join(dir, "repo");
  mkdirSync(join(top, "server"), { recursive: true });
  mkdirSync(join(top, "shared"));
  mkdirSync(join(top, "docs"));
  git(top, "init", "-q", "-b", "main");
  git(top, "config", "user.email", "probe@probe");
  git(top, "config", "user.name", "Probe");
  writeFileSync(join(top, ".gitignore"), "node_modules\n");
  return { dir: top, log, probe: { log, ...probe } };
}

function commit(dir: string, files: Record<string, string | null>): string {
  const entries = Object.entries(files);
  for (const [path, text] of entries) {
    if (text === null) continue;
    writeFileSync(join(dir, path), text);
    git(dir, "add", path);
  }
  for (const [path, text] of entries)
    if (text === null) git(dir, "rm", "-q", path);
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "change");
  return git(dir, "rev-parse", "HEAD");
}

const sizesJson = (sizes: unknown) => JSON.stringify(sizes) + "\n";

/** A commit with the stub size module and these sizes. */
const measured = (r: Repo, sizes: unknown) =>
  commit(r.dir, {
    [SIZE_MODULE]: sizeModule(r.probe),
    [SIZE_FILE]: sizesJson(sizes),
  });

function cli(
  dir: string,
  args: string[],
  extraEnv: Record<string, string> = {},
) {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env))
    if (v !== undefined && !k.startsWith("GIT_")) env[k] = v;
  Object.assign(env, extraEnv);
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd: dir,
    env,
    encoding: "utf8",
    timeout: 30_000,
  });
  return { status: r.status, out: r.stdout + r.stderr };
}

const lines = (out: string) => out.split("\n").filter(Boolean);

type Run = { dir: string; home: string | null; leak: string | null };
const runs = (r: Repo): Run[] =>
  existsSync(r.log)
    ? lines(readFileSync(r.log, "utf8")).map((l) => JSON.parse(l) as Run)
    : [];

describe("prompt-headroom CLI", () => {
  it("exits 1 and names the size, its bytes and its cap when a size over the share grew", () => {
    const r = repo();
    const before = atShare(-300);
    before.claude = share("claude") + 20;
    const base = measured(r, before);
    commit(r.dir, {
      [SIZE_FILE]: sizesJson({ ...before, claude: share("claude") + 70 }),
    });
    const res = cli(r.dir, [base]);
    expect(res.status, res.out).toBe(1);
    const flagged = lines(res.out).filter((l) => l.includes("✗"));
    expect(flagged, res.out).toHaveLength(1);
    for (const n of [
      share("claude") + 20,
      share("claude") + 70,
      SYSTEM_PROMPT_CAPS.claude,
    ])
      expect(flagged[0]).toContain(String(n));
    expect(flagged[0]).toContain("claude");
    for (const other of ["codex", "opencode", "privileged"])
      expect(flagged[0]).not.toContain(other);
  });

  it("exits 1 for the privileged section growing past the share", () => {
    const r = repo();
    const before = atShare(-300);
    const base = measured(r, before);
    commit(r.dir, {
      [SIZE_FILE]: sizesJson({
        ...before,
        privileged: share("privileged") + 5,
      }),
    });
    const res = cli(r.dir, [base]);
    expect(res.status, res.out).toBe(1);
    const flagged = lines(res.out).filter((l) => l.includes("✗"));
    expect(flagged, res.out).toHaveLength(1);
    expect(flagged[0]).toContain(String(share("privileged") + 5));
    expect(flagged[0]).toContain(String(PRIVILEGED_SECTION_CAP));
  });

  it("exits 0 with one line naming the four sizes at HEAD when none failed", () => {
    const r = repo();
    const base = measured(r, atShare(100));
    const after = {
      claude: share("claude") + 3,
      codex: share("codex") - 7,
      opencode: share("opencode") + 1,
      privileged: share("privileged") - 41,
    };
    commit(r.dir, { [SIZE_FILE]: sizesJson(after) });
    const res = cli(r.dir, [base]);
    expect(res.status, res.out).toBe(0);
    expect(lines(res.out), res.out).toHaveLength(1);
    for (const size of SIZES) expect(res.out).toContain(String(after[size]));
  });

  // Lanes that left main before the size module landed: nothing to compare.
  it("exits 0 with one line when the base has no size module", () => {
    const r = repo();
    const base = commit(r.dir, { "docs/guide.md": "x\n" });
    measured(r, atShare(500));
    const res = cli(r.dir, [base]);
    expect(res.status, res.out).toBe(0);
    expect(lines(res.out), res.out).toHaveLength(1);
    expect(res.out).not.toContain("✗");
  });

  // The gate must not lose the check by deleting the module.
  it("exits 2 when HEAD has no size module", () => {
    const r = repo();
    const base = measured(r, atShare(-100));
    commit(r.dir, { [SIZE_MODULE]: null });
    const res = cli(r.dir, [base]);
    expect(res.status, res.out).toBe(2);
  });

  it("exits 2 and shows the error when the size module throws, at HEAD or at the base", () => {
    const r = repo();
    const base = measured(r, atShare(-100));
    commit(r.dir, { [SIZE_MODULE]: sizeModule({ ...r.probe, throws: true }) });
    const res = cli(r.dir, [base]);
    expect(res.status, res.out).toBe(2);
    expect(res.out).toContain("size-module-threw");

    const r2 = repo({ throws: true });
    const base2 = measured(r2, atShare(-100));
    commit(r2.dir, { [SIZE_MODULE]: sizeModule({ log: r2.log }) });
    const res2 = cli(r2.dir, [base2]);
    expect(res2.status, res2.out).toBe(2);
    expect(res2.out).toContain("size-module-threw");
  });

  it.each([
    ["a size that is not a number", { ...atShare(-100), codex: "7000" }],
    ["a missing size", { claude: 1, codex: 1, opencode: 1 }],
    ["a size that is not finite", { ...atShare(-100), opencode: null }],
    ["not an object", [1, 2, 3, 4]],
  ])("exits 2 when the size module returns %s", (_, bad) => {
    const r = repo();
    const base = measured(r, atShare(-100));
    commit(r.dir, { [SIZE_FILE]: sizesJson(bad) });
    const res = cli(r.dir, [base]);
    expect(res.status, res.out).toBe(2);
  });

  // The sizes are the child's last line: a module that prints while it loads
  // does not break the check.
  it("reads the sizes from the last line the child prints", () => {
    const r = repo({ noise: true });
    const before = atShare(-300);
    const base = measured(r, before);
    commit(r.dir, {
      [SIZE_FILE]: sizesJson({ ...before, codex: share("codex") + 9 }),
    });
    const res = cli(r.dir, [base]);
    expect(res.status, res.out).toBe(1);
    expect(res.out).toContain(String(share("codex") + 9));
  });

  // The gate tests a commit: sizes changed on disk only are not in it.
  it("measures the base and HEAD commits, not the files on disk", () => {
    const r = repo();
    const base = measured(r, atShare(-100));
    commit(r.dir, { "docs/guide.md": "x\n" });
    writeFileSync(join(r.dir, SIZE_FILE), sizesJson(atShare(500)));
    const res = cli(r.dir, [base]);
    expect(res.status, res.out).toBe(0);

    const r2 = repo();
    const base2 = measured(r2, atShare(-100));
    commit(r2.dir, { [SIZE_FILE]: sizesJson(atShare(500)) });
    writeFileSync(join(r2.dir, SIZE_FILE), sizesJson(atShare(-500)));
    const res2 = cli(r2.dir, [base2]);
    expect(res2.status, res2.out).toBe(1);
  });

  // The diff is from the base it is given, not from HEAD's parent.
  it("compares HEAD with the given base across several commits", () => {
    const r = repo();
    const base = measured(r, atShare(-100));
    commit(r.dir, { [SIZE_FILE]: sizesJson(atShare(300)) });
    commit(r.dir, { [SIZE_FILE]: sizesJson(atShare(200)) });
    const res = cli(r.dir, [base]);
    expect(res.status, res.out).toBe(1);
    expect(res.out).toContain(String(share("claude") + 200));
    expect(res.out).toContain(String(share("claude") - 100));
  });

  // Each side runs in a child with a minimal env and its own fresh office
  // home, from a copy of its commit outside the checkout; nothing stays
  // behind. A diff with no server change is measured too.
  it("measures each side once, in a fresh home and a temp copy it removes", () => {
    const r = repo();
    const base = measured(r, atShare(-100));
    commit(r.dir, { "docs/guide.md": "x\n" });
    const callerHome = join(r.dir, "..", "caller-home");
    mkdirSync(callerHome);
    const res = cli(r.dir, [base], {
      ISOMUX_HOME: callerHome,
      HEADROOM_PROBE_LEAK: "leaked",
    });
    expect(res.status, res.out).toBe(0);
    const seen = runs(r);
    expect(seen, res.out).toHaveLength(2);
    for (const run of seen) {
      expect(run.leak).toBeNull();
      expect(run.home).not.toBeNull();
      expect(run.home).not.toBe(callerHome);
      expect(existsSync(run.home!), run.home!).toBe(false);
      expect(existsSync(run.dir), run.dir).toBe(false);
      expect(relative(r.dir, run.dir).startsWith(".."), run.dir).toBe(true);
    }
    expect(seen[0]!.dir).not.toBe(seen[1]!.dir);
    expect(seen[0]!.home).not.toBe(seen[1]!.home);
  });

  // A package import in the prompt's graph resolves from the checkout's
  // node_modules on both sides.
  it("resolves packages from the checkout's node_modules", () => {
    const r = repo({ usesPackage: true });
    const pkg = join(r.dir, "node_modules", "headroom-probe-pkg");
    mkdirSync(pkg, { recursive: true });
    writeFileSync(
      join(pkg, "package.json"),
      JSON.stringify({ name: "headroom-probe-pkg", main: "index.js" }),
    );
    writeFileSync(join(pkg, "index.js"), "exports.probeOffset = 0;\n");
    const before = atShare(-300);
    const base = measured(r, before);
    commit(r.dir, {
      [SIZE_FILE]: sizesJson({ ...before, claude: share("claude") + 4 }),
    });
    const res = cli(r.dir, [base]);
    expect(res.status, res.out).toBe(1);
    expect(res.out).toContain(String(share("claude") + 4));
    expect(runs(r)).toHaveLength(2);
  });

  // ci:remote tests a commit that need not be HEAD (task f0a2e8c3): the
  // head it names is measured, and HEAD is not.
  it("measures the head it is given, not HEAD", () => {
    const r = repo();
    const base = measured(r, atShare(-100));
    const grown = commit(r.dir, { [SIZE_FILE]: sizesJson(atShare(300)) });
    commit(r.dir, { [SIZE_FILE]: sizesJson(atShare(-100)) });
    const res = cli(r.dir, [base, grown]);
    expect(res.status, res.out).toBe(1);
    expect(res.out).toContain(String(share("claude") + 300));
    expect(runs(r)).toHaveLength(2);
    // The same repo with no head given: HEAD has the base's sizes.
    const atHead = cli(r.dir, [base]);
    expect(atHead.status, atHead.out).toBe(0);
  });

  it("exits 2 on a base or head git cannot resolve, or with no base", () => {
    const r = repo();
    const base = measured(r, atShare(-100));
    expect(cli(r.dir, ["no-such-ref"]).status).toBe(2);
    expect(cli(r.dir, [base, "no-such-ref"]).status).toBe(2);
    expect(cli(r.dir, []).status).toBe(2);
    expect(cli(r.dir, ["HEAD", "HEAD", "HEAD"]).status).toBe(2);
  });
});
