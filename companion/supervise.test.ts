// The Windows watchdog (task 6d811e71): the rule of the Mac LaunchAgent
// (KeepAlive, SuccessfulExit false). An exit 0 is a stop on purpose and
// stays stopped; any other end of the companion starts it again, at most
// once per RESTART_GAP_MS. What only Windows shows (job objects, the exit
// code of a kill, an update under the watchdog) is in
// companion/scripts/windows-check.ts.
import { expect, test } from "bun:test";
import {
  RESTART_GAP_MS,
  SUPERVISED_FLAG,
  supervise,
  superviseMode,
} from "./supervise";

// A run of the watchdog on a fake clock. Each child "runs" for its given
// time (the clock moves on) and then ends with its code, or start throws.
// After the scripted children, every start exits 0, so a watchdog that does
// not stop when it should still ends and the test can count its starts.
type Child = { ms: number; code: number | null } | "throws";

async function run(children: Child[]) {
  let clock = 0;
  const starts: number[] = [];
  const logs: string[] = [];
  await supervise({
    start: async () => {
      starts.push(clock);
      const child = children[starts.length - 1] ?? { ms: 0, code: 0 };
      if (child === "throws") throw new Error("spawn failed");
      clock += child.ms;
      return child.code;
    },
    sleep: async (ms) => {
      expect(ms).toBeGreaterThanOrEqual(0);
      clock += ms;
    },
    now: () => clock,
    log: (line) => logs.push(line),
  });
  return { starts, logs };
}

test("an exit 0 (Stop agent use, Unpair, a told error, an update) ends the watchdog: no restart", async () => {
  const { starts } = await run([
    { ms: 60_000, code: 0 },
    { ms: 1, code: 1 },
  ]);
  expect(starts).toEqual([0]);
});

test("a non-zero exit or a death by signal starts the companion again, until an exit 0", async () => {
  const { starts, logs } = await run([
    { ms: 60_000, code: 1 },
    { ms: 60_000, code: null },
    { ms: 60_000, code: 0 },
    { ms: 1, code: 1 },
  ]);
  // A child that ran longer than the gap starts again at once.
  expect(starts).toEqual([0, 60_000, 120_000]);
  // One line in the activity log per restart: the member's record of it.
  expect(logs.length).toBe(2);
});

test("a restart waits until RESTART_GAP_MS after the last start, not after the death", async () => {
  const { starts } = await run([
    { ms: 1_000, code: 1 },
    { ms: 0, code: 3 },
    { ms: RESTART_GAP_MS + 5_000, code: 1 },
    { ms: 0, code: 0 },
  ]);
  expect(starts).toEqual([
    0,
    RESTART_GAP_MS,
    2 * RESTART_GAP_MS,
    // The third child ran past the gap: no wait.
    3 * RESTART_GAP_MS + 5_000,
  ]);
});

test("a start that fails ends the watchdog with a log line, first start or restart: no busy loop", async () => {
  const first = await run(["throws", "throws", "throws"]);
  expect(first.starts).toEqual([0]);
  expect(first.logs.length).toBeGreaterThanOrEqual(1);

  const later = await run([{ ms: 60_000, code: 1 }, "throws", "throws"]);
  expect(later.starts).toEqual([0, 60_000]);
  // The restart line, then the failed start's line.
  expect(later.logs.length).toBeGreaterThanOrEqual(2);
});

// A compiled program's argv: ["bun", "<bunfs path>", ...args].
const INSTALLED =
  "C:\\Users\\m\\AppData\\Local\\Isomux\\companion\\isomux-companion.exe";
const compiled = (...args: string[]) => ({
  platform: "win32" as const,
  execPath: INSTALLED,
  argv: ["bun", "B:/~BUN/root/isomux-companion.exe", ...args],
});

test("the watchdog runs only for a plain start of the compiled companion on Windows", () => {
  // The Run key, a double-click and an update's Start-Process pass no flag.
  expect(superviseMode(compiled())).toBe(true);
  // The watchdog's own child, and the flags that do one thing and exit.
  for (const flag of [SUPERVISED_FLAG, "--build", "--unpair"])
    expect(superviseMode(compiled(flag))).toBe(false);
  // bun itself running main.ts (development).
  expect(
    superviseMode({
      platform: "win32",
      execPath: "C:\\Users\\m\\.bun\\bin\\bun.exe",
      argv: ["C:\\Users\\m\\.bun\\bin\\bun.exe", "C:\\src\\companion\\main.ts"],
    }),
  ).toBe(false);
  // The Mac has launchd; Linux runs only in development and tests.
  for (const platform of ["darwin", "linux"] as const)
    expect(
      superviseMode({
        platform,
        execPath: "/Users/m/isomux-companion",
        argv: ["bun", "/$bunfs/root/isomux-companion"],
      }),
    ).toBe(false);
});
