// The gate's test cost line (scripts/test-cost.ts): what counts, when it
// warns, then the CLI on a real git repo.

import { afterAll, describe, expect, it } from "bun:test";
import { spawnSync } from "child_process";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import {
  parseFileTimes,
  TEST_COST_WARN_S,
  testCost,
  testCostLines,
  type FileCost,
} from "./test-cost.ts";
import { MAX_WORKERS, WAITING_FILES } from "./test-shards.ts";

const dir = mkdtempSync(join(tmpdir(), "isomux-test-cost-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

it("reads the path and the seconds of each file time line, and no other line", () => {
  // Next.js names a route folder [id], and a path can hold a space.
  const text = `1 pass
file time server/a.test.ts [0.25s]
file time web/[id]/a b.dom.test.tsx [12.50s]
# server/c.test.ts [3.00s]
`;
  expect([...parseFileTimes(text)]).toEqual([
    ["server/a.test.ts", 0.25],
    ["web/[id]/a b.dom.test.tsx", 12.5],
  ]);
});

describe("testCost", () => {
  const A = "server/a.test.ts";
  const B = "server/b.test.ts";
  const WAITS = Object.keys(WAITING_FILES)[0]!;
  type Times = Record<string, number>;
  const cost = (base: string[], head: string[], ci: Times, run: Times) =>
    testCost({
      base,
      head,
      ci: new Map(Object.entries(ci)),
      run: new Map(Object.entries(run)),
    });

  it.each<[string, string[], string[], Times, Times, number, FileCost[]]>([
    [
      "all of a new file",
      [],
      [A],
      {},
      { [A]: 2 },
      2,
      [{ path: A, before: undefined, after: 2 }],
    ],
    // A CI run of this branch has timed it already.
    [
      "all of a new file that the last CI run has",
      [],
      [A],
      { [A]: 2 },
      { [A]: 2 },
      2,
      [{ path: A, before: undefined, after: 2 }],
    ],
    [
      "the difference of an edited file",
      [A],
      [A],
      { [A]: 3 },
      { [A]: 4.5 },
      1.5,
      [{ path: A, before: 3, after: 4.5 }],
    ],
    [
      "nothing for a split",
      [A],
      [A, B],
      { [A]: 5 },
      { [A]: 2, [B]: 3 },
      0,
      [
        { path: A, before: 5, after: 2 },
        { path: B, before: undefined, after: 3 },
      ],
    ],
    [
      "less than nothing for a deleted file",
      [A],
      [],
      { [A]: 2 },
      {},
      -2,
      [{ path: A, before: 2, after: undefined }],
    ],
    // It runs beside the workers.
    [
      "nothing for a file that waits",
      [WAITS],
      [WAITS],
      { [WAITS]: 1 },
      { [WAITS]: 9 },
      0,
      [],
    ],
  ])("counts %s", (_, base, head, ci, run, added, files) => {
    const result = cost(base, head, ci, run);
    expect(result.added).toBe(added);
    expect(result.files.toSorted((a, b) => (a.path < b.path ? -1 : 1))).toEqual(
      files,
    );
    expect(result.unmeasured).toEqual([]);
  });

  // A missing time read as 0 would make the whole file an addition or a cut.
  it.each<[string, string[], string[], Times, Times]>([
    ["an edited file that CI did not time", [A], [A], {}, { [A]: 9 }],
    ["an edited file that the gate did not time", [A], [A], { [A]: 9 }, {}],
    ["a new file that the gate did not time", [], [A], {}, {}],
    ["a deleted file that CI did not time", [A], [], {}, {}],
  ])("names %s, and counts 0 for it", (_, base, head, ci, run) => {
    const result = cost(base, [...head, B], ci, { ...run, [B]: 1 });
    expect(result.unmeasured).toEqual([A]);
    expect(result.added).toBe(1);
  });
});

describe("testCostLines", () => {
  const added = (seconds: number, path = "server/a.test.ts"): FileCost => ({
    path,
    before: undefined,
    after: seconds,
  });
  const lines = (files: FileCost[], unmeasured: string[] = []) =>
    testCostLines({
      added: files.reduce((s, f) => s + (f.after ?? 0) - (f.before ?? 0), 0),
      files,
      unmeasured,
    });
  const warns = (out: string[]) => out.some((line) => line.includes("⚠"));

  it("gives the test time and the stage time in one line under the limit", () => {
    const out = lines([added(1.6)]);
    expect(out).toHaveLength(1);
    expect(out[0]).toContain("1.6s");
    expect(out[0]).toContain(`${(1.6 / MAX_WORKERS).toFixed(1)}s`);
    expect(warns(out)).toBe(false);
  });

  it("warns from the limit on, and names the files that added most first", () => {
    expect(warns(lines([added(TEST_COST_WARN_S - 0.1)]))).toBe(false);
    const out = lines([
      { path: "server/little.test.ts", before: 3, after: 3.5 },
      added(TEST_COST_WARN_S - 0.5, "server/much.test.ts"),
    ]);
    expect(out[0]).toContain("⚠");
    const at = (name: string) => out.findIndex((line) => line.includes(name));
    expect(at("much.test.ts")).toBeGreaterThan(0);
    expect(at("little.test.ts")).toBeGreaterThan(at("much.test.ts"));
    // The reader can compare: the time before of an edited file is there.
    expect(out[at("little.test.ts")]).toContain("3.0s");
  });

  it("gives a cut as the seconds it saves, with no warning", () => {
    const out = lines([{ path: "server/a.test.ts", before: 5, after: 1.8 }]);
    expect(out).toHaveLength(1);
    expect(out[0]).toContain("3.2s");
    expect(out[0]).not.toMatch(/-\d/);
    expect(warns(out)).toBe(false);
  });

  it("names an unmeasured file, also when it is the only one", () => {
    const only = lines([], ["server/x.test.ts"]).join("\n");
    expect(only).toContain("server/x.test.ts");
    const beside = lines([added(1)], ["server/x.test.ts"]).join("\n");
    expect(beside).toContain("server/x.test.ts");
    expect(beside).toContain("1.0s");
  });

  it("prints nothing when no changed test file counts", () => {
    expect(lines([])).toEqual([]);
  });
});

describe("the CLI", () => {
  const repo = join(dir, "repo");
  const git = (...args: string[]) => {
    const r = spawnSync("git", args, { cwd: repo, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const commit = (message: string) => {
    git("add", "-A");
    git("commit", "-qm", message);
    return git("rev-parse", "HEAD");
  };
  const put = (name: string, text: string) => {
    writeFileSync(join(dir, name), text);
    return join(dir, name);
  };
  const run = (...args: string[]) => {
    const cli = join(import.meta.dir, "test-cost.ts");
    const r = spawnSync("bun", [cli, ...args], { cwd: repo, encoding: "utf8" });
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  };

  it("compares the test files of the diff, a renamed one too, and says when CI has no times", () => {
    mkdirSync(repo);
    git("init", "-q", "--template=", "-b", "main");
    git("config", "user.email", "probe@probe");
    git("config", "user.name", "Probe");
    for (const name of ["edited", "old-name", "same"])
      writeFileSync(join(repo, `${name}.test.ts`), `// ${name}\n`);
    writeFileSync(join(repo, "source.ts"), "// 1\n");
    const base = commit("base");
    writeFileSync(join(repo, "edited.test.ts"), "// edited again\n");
    writeFileSync(join(repo, "source.ts"), "// 2\n");
    renameSync(join(repo, "old-name.test.ts"), join(repo, "new-name.test.ts"));
    commit("head");

    const runTimes = put(
      "run",
      "file time edited.test.ts [2.50s]\nfile time new-name.test.ts [7.00s]\nfile time same.test.ts [9.00s]\n",
    );
    const ciTimes = put(
      "ci",
      "file time edited.test.ts [1.00s]\nfile time old-name.test.ts [4.00s]\nfile time same.test.ts [1.00s]\n",
    );
    // +1.5 and +7 - 4: a rename that git pairs up would hide the old file.
    const both = run(base, runTimes, ciTimes);
    expect(both.status, both.out).toBe(0);
    expect(both.out).toContain("⚠");
    expect(both.out).toContain("4.5s");
    expect(both.out).toContain("new-name.test.ts");
    expect(both.out).not.toContain("same.test.ts");

    // The first gate on a remote, and one that ran no test (a deleted file).
    const noCi = run(base, runTimes, join(dir, "missing"));
    expect(noCi.status, noCi.out).toBe(0);
    expect(noCi.out.trim().split("\n")).toHaveLength(1);
    expect(noCi.out).not.toContain("⚠");
    const noRun = run(base, join(dir, "missing"), ciTimes);
    expect(noRun.status, noRun.out).toBe(0);
    expect(noRun.out).toContain("new-name.test.ts");
  });
});
