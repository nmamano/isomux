// The mark of a clean stop (task 60278d44). What a boot does with the answer
// is in test-support/background-wake.test.ts and restart-wake.test.ts.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { RESTART_WAKE_AGAIN_MS } from "./restart-wake.ts";
import {
  CLEAN_STOPS_MAX,
  createStopMark,
  readStopMark,
  type StopMarkRecord,
} from "./stop-mark.ts";

const ENTRY_POINT = `${import.meta.dir}/isomux-office.ts`;
const T = 1_800_000_000_000;
const MINUTE = 60_000;

let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "isomux-stop-mark-"));
  file = join(dir, "clean-stop.json");
});
afterEach(() => {
  chmodSync(dir, 0o700);
  rmSync(dir, { recursive: true, force: true });
});

const onDisk = (path = file) =>
  JSON.parse(readFileSync(path, "utf8")) as StopMarkRecord;

describe("readStopMark", () => {
  const recent = (n: number) =>
    Array.from({ length: n }, (_, i) => T - (n - i) * MINUTE);
  const ahead = recent(CLEAN_STOPS_MAX).map((t) => t + 10 * MINUTE);
  const HOUR_OLD = T - RESTART_WAKE_AGAIN_MS;

  test.each<[string, StopMarkRecord, boolean, number[]]>([
    ["a clean stop", { clean: true, stops: [] }, true, [T]],
    ["no clean stop", { clean: false, stops: [T - 1] }, false, [T - 1]],
    [
      "the last clean stop that counts",
      { clean: true, stops: recent(CLEAN_STOPS_MAX - 1) },
      true,
      [...recent(CLEAN_STOPS_MAX - 1), T],
    ],
    [
      "one more",
      { clean: true, stops: recent(CLEAN_STOPS_MAX) },
      false,
      recent(CLEAN_STOPS_MAX),
    ],
    [
      "one more, when the oldest is an hour old",
      { clean: true, stops: [HOUR_OLD, ...recent(CLEAN_STOPS_MAX - 1)] },
      true,
      [...recent(CLEAN_STOPS_MAX - 1), T],
    ],
    [
      "one more, when the oldest is just not an hour old",
      { clean: true, stops: [HOUR_OLD + 1, ...recent(CLEAN_STOPS_MAX - 1)] },
      false,
      [HOUR_OLD + 1, ...recent(CLEAN_STOPS_MAX - 1)],
    ],
    [
      "one more, on a clock that jumped back",
      { clean: true, stops: ahead },
      false,
      ahead,
    ],
  ])("%s", (_, raw, counts, stops) => {
    expect(readStopMark(raw, T)).toEqual({
      counts,
      next: { clean: false, stops },
    });
  });

  test("an entry that is no time is left out of the list", () => {
    const stops = [String(T - 1), null, T - 1, {}];
    expect(readStopMark({ clean: true, stops }, T)).toEqual({
      counts: true,
      next: { clean: false, stops: [T - 1, T] },
    });
  });

  test.each<[string, unknown]>([
    ["null", null],
    ["a list", [true]],
    ["clean is no boolean", { clean: "true", stops: [] }],
    ["stops is no list", { clean: true, stops: "x" }],
  ])("a damaged record does not count: %s", (_, raw) => {
    expect(readStopMark(raw, T)).toEqual({
      counts: false,
      next: { clean: false, stops: [] },
    });
  });
});

describe("the file", () => {
  // One run of the office: its boot, and its stop when it has one.
  function run(now: number, end: "clean stop" | "crash"): boolean {
    const mark = createStopMark(file);
    const counted = mark.take(now);
    if (end === "clean stop") mark.write();
    return counted;
  }

  test("counts for the one boot after a clean stop, not after a crash", () => {
    expect(run(T, "clean stop")).toBe(false);
    expect(run(T + 1, "crash")).toBe(true);
    expect(run(T + 2, "clean stop")).toBe(false);
    expect(run(T + 3, "crash")).toBe(true);
  });

  test("stops that follow each other fast: the limit holds, and ends", () => {
    run(T, "clean stop");
    const counted = Array.from({ length: CLEAN_STOPS_MAX + 2 }, (_, i) =>
      run(T + (i + 1) * MINUTE, "clean stop"),
    );
    expect(counted).toEqual([
      ...Array<boolean>(CLEAN_STOPS_MAX).fill(true),
      false,
      false,
    ]);
    expect(run(T + MINUTE + RESTART_WAKE_AGAIN_MS, "crash")).toBe(true);
  });

  // The records on disk are still those of the run before.
  test("a stop before the boot asked leaves the end of the run before", () => {
    run(T, "crash");
    createStopMark(file).write();
    expect(existsSync(file)).toBe(false);

    run(T, "clean stop");
    createStopMark(file).write();
    expect(run(T + 1, "crash")).toBe(true);
    createStopMark(file).write();
    expect(run(T + 2, "crash")).toBe(false);
  });

  test("a file that does not parse does not count, and the next clean stop does", () => {
    writeFileSync(file, '{"clean": true, "sto');
    expect(run(T, "clean stop")).toBe(false);
    expect(run(T + 1, "crash")).toBe(true);
  });

  // As on a full disk. Else the mark would still be there after a later crash.
  test("a mark that the boot cannot write back does not count, and goes", () => {
    run(T, "clean stop");
    expect(onDisk().clean).toBe(true);
    // Where atomicWriteFileSync puts its temp file.
    mkdirSync(`${file}.tmp`);
    expect(run(T + 1, "crash")).toBe(false);
    rmSync(`${file}.tmp`, { recursive: true });
    expect(run(T + 2, "crash")).toBe(false);
  });

  test.skipIf(process.getuid?.() === 0)(
    "a mark that the boot can neither write back nor remove does not count",
    () => {
      run(T, "clean stop");
      expect(existsSync(file)).toBe(true);
      expect(onDisk().clean).toBe(true);
      chmodSync(file, 0o400);
      chmodSync(dir, 0o500);
      expect(run(T + 1, "crash")).toBe(false);
      expect(onDisk().clean).toBe(true);
    },
  );
});

describe("wiring", () => {
  // The real entry point: startServer alone registers no stop hook. A cold
  // import of the office takes 2-3 s under load (server/process-name.test.ts).
  test("the office takes the mark at its boot, and SIGTERM writes it again", async () => {
    const home = join(dir, "home");
    const root = join(home, ".isomux");
    const mark = join(root, "clean-stop.json");
    mkdirSync(root, { recursive: true, mode: 0o700 });
    writeFileSync(mark, JSON.stringify({ clean: true, stops: [] }));
    const read = () => {
      const { clean, stops } = onDisk(mark);
      return { clean, stops: stops.length };
    };

    const proc = Bun.spawn(["bun", "run", ENTRY_POINT], {
      env: {
        ...process.env,
        HOME: home,
        ISOMUX_HOME: root,
        ISOMUX_BACKUP_DIR: join(dir, "backups"),
        XDG_CONFIG_HOME: join(home, ".config"),
        PORT: "0",
      },
      stdout: "ignore",
      stderr: "pipe",
    });
    const stderr = new Response(proc.stderr).text();
    try {
      const deadline = performance.now() + 15_000;
      while (
        read().clean &&
        proc.exitCode === null &&
        performance.now() < deadline
      )
        await Bun.sleep(20);
      const taken = read();
      const alive = proc.exitCode === null;
      proc.kill("SIGTERM");
      await proc.exited;
      const got = { taken, alive, after: read() };
      const want = {
        taken: { clean: false, stops: 1 },
        alive: true,
        after: { clean: true, stops: 1 },
      };
      if (!Bun.deepEquals(got, want))
        console.error((await stderr).slice(-2000));
      expect(got).toEqual(want);
    } finally {
      if (proc.exitCode === null) proc.kill("SIGKILL");
      await proc.exited;
      await stderr;
    }
  }, 40_000);
});
