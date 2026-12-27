// The preload's watch over files that share a process (file-boundary.ts): a
// file that leaves the environment changed fails the process by name, and the
// file after it gets it put back. Fake timers, the clock and spies the preload
// leaves to bun, which puts them back between files since 1.5: the canaries
// below fail if a bun upgrade stops doing that.
import { afterAll, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { envChanges } from "./file-boundary.ts";
import { parseFileTimes } from "../../scripts/test-cost.ts";
import {
  FILE_TIMES_ENV,
  SHARED_PROCESS_ENV,
} from "../../scripts/test-shards.ts";

const REPO = join(import.meta.dir, "../..");
const dir = mkdtempSync(join(tmpdir(), "isomux-file-boundary-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const file = (name: string, body: string) => {
  const path = join(dir, `${name}.test.ts`);
  writeFileSync(
    path,
    `import { expect, jest, setSystemTime, spyOn, test } from "bun:test";\n${body}\n`,
  );
  return path;
};

// The next file sees none of it.
const clean = file(
  "clean",
  `test("clean", () => {
  expect(process.env.ISOMUX_BOUNDARY_PROBE).toBeUndefined();
  expect(jest.isFakeTimers()).toBe(false);
  expect(Math.abs(Date.now() - (performance.timeOrigin + performance.now()))).toBeLessThan(60_000);
});`,
);

// As a shared process of scripts/test-shards.ts runs them, or (shared:
// false) as a gate runs several files in one process.
async function run(paths: string[], shared = true, times = "") {
  // No env option: the child gets this process's start environment, without
  // what the preload set, and runs the preload itself.
  const env = [
    `${SHARED_PROCESS_ENV}=${shared ? "1" : ""}`,
    `${FILE_TIMES_ENV}=${times}`,
  ];
  const child = Bun.spawn(["env", ...env, "bun", "test", ...paths], {
    cwd: REPO,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  const text = out + err;
  return {
    code,
    text,
    // The leak lines of the run's end.
    leaks: text
      .split("\n")
      .filter((line) => / left .* for the next file$/.test(line)),
    warnings: text
      .split("\n")
      .filter((line) => /^warning: .* left .* \(put back\)$/.test(line)),
    failed: text.split("\n").filter((line) => line.startsWith("(fail) ")),
    passed: Number(/^ (\d+) pass$/m.exec(text)?.[1]),
  };
}

it("names the file that left the environment, and puts it back for the next file", async () => {
  const leaker = file(
    "env",
    `test("env", () => { process.env.ISOMUX_BOUNDARY_PROBE = "1"; });`,
  );
  const r = await run([leaker, clean]);
  expect({ code: r.code, leaks: r.leaks, failed: r.failed }, r.text).toEqual({
    code: 1,
    leaks: [
      expect.stringContaining(
        "env.test.ts left process.env ISOMUX_BOUNDARY_PROBE for the next file",
      ),
    ],
    // Only the run's end: the next file passed.
    failed: [expect.stringMatching(/^\(fail\) \(unnamed\)/)],
  });
}, 60_000);

// Canary: bun, not the preload, puts back fake timers and the clock.
it("the file after one that left fake timers on and the clock set gets real ones", async () => {
  const timers = file(
    "timers",
    `test("timers", () => {
  jest.useFakeTimers();
  expect(jest.isFakeTimers()).toBe(true);
});`,
  );
  const clock = file(
    "clock",
    `test("clock", () => {
  setSystemTime(new Date("2020-01-01"));
  expect(new Date().getUTCFullYear()).toBe(2020);
});`,
  );
  for (const leaker of [timers, clock]) {
    const r = await run([leaker, clean]);
    expect(
      { code: r.code, passed: r.passed, leaks: r.leaks, failed: r.failed },
      r.text,
    ).toEqual({ code: 0, passed: 2, leaks: [], failed: [] });
  }
}, 60_000);

// Canary: bun, not the preload, puts back spies and module mocks.
it("the file after one that left spies and a module mock gets the real ones", async () => {
  writeFileSync(
    join(dir, "probe-module.ts"),
    `export const who = () => "real";\n`,
  );
  const spies = file(
    "spies",
    `import { mock } from "bun:test";
import * as os from "node:os";
mock.module("./probe-module.ts", () => ({ who: () => "mocked" }));
test("spies", async () => {
  spyOn(console, "info").mockImplementation(() => {
    throw new Error("the spy of the file before");
  });
  spyOn(os, "hostname").mockReturnValue("spied");
  expect(os.hostname()).toBe("spied");
  expect((await import("./probe-module.ts")).who()).toBe("mocked");
});`,
  );
  const real = file(
    "real",
    `import * as os from "node:os";
import { who } from "./probe-module.ts";
test("real console", () => {
  expect(() => console.info("")).not.toThrow();
});
test("real module namespace", () => {
  expect(os.hostname()).not.toBe("spied");
});
test("real module", () => {
  expect(who()).toBe("real");
});`,
  );
  const r = await run([spies, real]);
  expect({ code: r.code, passed: r.passed, failed: r.failed }, r.text).toEqual({
    code: 0,
    passed: 4,
    failed: [],
  });
}, 60_000);

it("outside a shared process, puts a leak back and warns, and the run passes", async () => {
  const leaker = file(
    "env-elsewhere",
    `test("env", () => { process.env.ISOMUX_BOUNDARY_PROBE = "1"; });`,
  );
  const r = await run([leaker, clean], false);
  expect({ code: r.code, leaks: r.leaks, failed: r.failed }, r.text).toEqual({
    code: 0,
    leaks: [],
    failed: [],
  });
  expect(r.warnings).toEqual([
    expect.stringContaining(
      "env-elsewhere.test.ts left process.env ISOMUX_BOUNDARY_PROBE",
    ),
  ]);
}, 60_000);

it("does not count the names the Claude Agent SDK sets for itself", async () => {
  const sdk = file(
    "sdk",
    `test("sdk", () => {
  process.env.CLAUDE_AGENT_SDK_VERSION = "0.0.0";
  process.env.NoDefaultCurrentDirectoryInExePath = "1";
});`,
  );
  const r = await run([sdk, clean]);
  expect({ code: r.code, leaks: r.leaks }, r.text).toEqual({
    code: 0,
    leaks: [],
  });
}, 60_000);

it("passes files that leave nothing, and prints each file's time", async () => {
  const restores = file(
    "restores",
    `const was = process.env.ISOMUX_BOUNDARY_PROBE;
test("sets and puts back", () => {
  process.env.ISOMUX_BOUNDARY_PROBE = "1";
  jest.useFakeTimers();
  jest.useRealTimers();
  if (was === undefined) delete process.env.ISOMUX_BOUNDARY_PROBE;
});`,
  );
  const r = await run([restores, clean]);
  expect(r.code, r.text).toBe(0);
  const times = r.text
    .split("\n")
    .filter((line) => /^file time \S+ \[\d+\.\d\ds\]$/.test(line));
  expect(times.map((line) => line.split(" ")[2]!.split("/").at(-1))).toEqual([
    "restores.test.ts",
    "clean.test.ts",
  ]);
}, 60_000);

// A test that starts a bun test of its own runs it on files in a temp folder,
// and that run can get the variable too: only this repository's files count.
it("adds the times of this repository's test files, and no other file's, to the file that FILE_TIMES_ENV names", async () => {
  const times = join(dir, "file-times");
  // Another process of the run wrote first.
  writeFileSync(times, "file time server/earlier.test.ts [1.00s]\n");
  const own = ["shared/blob-version.test.ts", "shared/agent-access.test.ts"];
  const r = await run([`./${own[0]}`, clean, `./${own[1]}`], true, times);
  expect(r.code, r.text).toBe(0);
  expect(r.text).toContain("clean.test.ts [");
  const written = parseFileTimes(readFileSync(times, "utf8"));
  expect([...written.keys()].sort()).toEqual(
    ["server/earlier.test.ts", ...own].sort(),
  );
  // The times only inform: a file that cannot be written fails no test.
  const lost = await run([`./${own[0]}`], true, join(dir, "missing", "times"));
  expect(lost.code, lost.text).toBe(0);
}, 60_000);

it("lists the names whose value differs, added, removed or changed", () => {
  expect(
    envChanges({ A: "1", B: "2", C: "3" }, { A: "1", B: "x", D: "4" }),
  ).toEqual(["B", "C", "D"]);
});
