// The preload's watch over files that share a process (file-boundary.ts):
// a file that leaves the environment, fake timers or the clock changed fails
// the process by name, and the file after it gets them put back.
import { afterAll, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { envChanges } from "./file-boundary.ts";
import { SHARED_PROCESS_ENV } from "../../scripts/test-shards.ts";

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
async function run(paths: string[], shared = true) {
  // No env option: the child gets this process's start environment, without
  // what the preload set, and runs the preload itself.
  const env = shared ? [`${SHARED_PROCESS_ENV}=1`] : [`${SHARED_PROCESS_ENV}=`];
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

it("names the file that left each kind of state, and puts it back for the next file", async () => {
  const leaks = [
    [
      "env",
      `test("env", () => { process.env.ISOMUX_BOUNDARY_PROBE = "1"; });`,
      "process.env ISOMUX_BOUNDARY_PROBE",
    ],
    [
      "timers",
      `test("timers", () => { jest.useFakeTimers(); });`,
      "fake timers on",
    ],
    [
      "clock",
      `test("clock", () => { setSystemTime(new Date("2020-01-01")); });`,
      "the clock set",
    ],
  ] as const;
  for (const [name, body, what] of leaks) {
    const leaker = file(name, body);
    const r = await run([leaker, clean]);
    expect({ code: r.code, leaks: r.leaks, failed: r.failed }, r.text).toEqual({
      code: 1,
      leaks: [
        expect.stringContaining(
          `${name}.test.ts left ${what} for the next file`,
        ),
      ],
      // Only the run's end: the next file passed.
      failed: [expect.stringMatching(/^\(fail\) \(unnamed\)/)],
    });
  }
}, 60_000);

it("puts back the spies a file left, on a global and on a module namespace", async () => {
  const spies = file(
    "spies",
    `import * as os from "node:os";
test("spies", () => {
  spyOn(console, "info").mockImplementation(() => {
    throw new Error("the spy of the file before");
  });
  spyOn(os, "hostname").mockReturnValue("spied");
  expect(os.hostname()).toBe("spied");
});`,
  );
  const real = file(
    "real",
    `import * as os from "node:os";
test("real console", () => {
  expect(() => console.info("")).not.toThrow();
});
test("real module", () => {
  expect(os.hostname()).not.toBe("spied");
});`,
  );
  const r = await run([spies, real]);
  expect({ code: r.code, passed: r.passed, failed: r.failed }, r.text).toEqual({
    code: 0,
    passed: 3,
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

it("lists the names whose value differs, added, removed or changed", () => {
  expect(
    envChanges({ A: "1", B: "2", C: "3" }, { A: "1", B: "x", D: "4" }),
  ).toEqual(["B", "C", "D"]);
});
