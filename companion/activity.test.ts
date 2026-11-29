// Who uses which app now (the tray's lines), and the activity log file that
// replaces the console window as the member's record.
import { test, expect, afterAll } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ACTIVE_MS, activityLog, createActivity } from "./activity";

const dir = mkdtempSync(join(tmpdir(), "companion-activity-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("an agent counts as using its last app until ACTIVE_MS after its last action", () => {
  let now = 1_000_000;
  const activity = createActivity(() => now);
  const helper = { id: "a1", name: "Helper" };
  activity.used(helper, "Paint");
  activity.used(helper, "Character Map");
  expect(activity.current()).toEqual([
    { agent: "Helper", app: "Character Map" },
  ]);
  now += ACTIVE_MS - 1;
  expect(activity.current()).toHaveLength(1);
  // Another action keeps it active from then on.
  activity.used(helper, "Character Map");
  now += ACTIVE_MS - 1;
  expect(activity.current()).toHaveLength(1);
  now += 2;
  expect(activity.current()).toEqual([]);
});

test("agents are told apart by id, and show their latest name", () => {
  let now = 0;
  const activity = createActivity(() => now);
  activity.used({ id: "a1", name: "Helper" }, "Paint");
  activity.used({ id: "a2", name: "Helper" }, "Notepad");
  activity.used({ id: "a1", name: "Helper 2" }, "Paint");
  const current = activity.current();
  expect(current).toHaveLength(2);
  expect(current).toContainEqual({ agent: "Helper 2", app: "Paint" });
  expect(current).toContainEqual({ agent: "Helper", app: "Notepad" });
  now += ACTIVE_MS + 1;
  activity.used({ id: "a2", name: "Helper" }, "Notepad");
  expect(activity.current()).toEqual([{ agent: "Helper", app: "Notepad" }]);
});

test("the log appends whole lines and keeps one older file past the size limit", () => {
  const path = join(dir, "activity.log");
  const old = join(dir, "activity.old.log");
  const log = activityLog(path, 100);
  // 28 bytes a line with its line end: three or four lines a file.
  const lines = Array.from(
    { length: 12 },
    (_, i) => `line ${String(i).padStart(2, "0")} ${"x".repeat(19)}`,
  );
  for (const line of lines) log(line);
  expect(existsSync(old)).toBe(true);
  const current = readFileSync(path, "utf8");
  const older = readFileSync(old, "utf8");
  // Each file stays near the limit (a line may cross it).
  expect(Buffer.byteLength(current)).toBeLessThanOrEqual(100 + 28);
  expect(Buffer.byteLength(older)).toBeLessThanOrEqual(100 + 28);
  // The lines kept are whole, in order and with none missing between the
  // two files, up to the newest.
  const kept = (older + current).split("\n").filter(Boolean);
  const order = kept.map((line) => lines.indexOf(line.slice(-lines[0].length)));
  expect(order).not.toContain(-1);
  expect(order.length).toBeGreaterThanOrEqual(4);
  expect(order).toEqual(order.map((_, i) => order[0] + i));
  expect(order.at(-1)).toBe(11);
  // A second rotation replaced the old file.
  expect(older).not.toContain(lines[0]);
});

test("a log that cannot be written does not throw", () => {
  const blocker = join(dir, "not-a-dir");
  writeFileSync(blocker, "");
  const log = activityLog(join(blocker, "activity.log"), 100);
  // A throw here fails the test.
  log("one");
  log("two");
  expect(existsSync(join(blocker, "activity.log"))).toBe(false);
});
