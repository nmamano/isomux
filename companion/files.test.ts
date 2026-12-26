// Removing a small file that something may hold for a moment, as a virus
// scanner does on Windows (task 047761b1). A folder with mode 0500 stands in:
// no file in it can be removed.
import { afterAll, afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { removeOrEmpty } from "./files";

const root = mkdtempSync(join(tmpdir(), "companion-files-"));
let n = 0;
const folders: string[] = [];
afterAll(() => {
  for (const dir of folders) chmodSync(dir, 0o700);
  rmSync(root, { recursive: true, force: true });
});

// The waits between two tries, and what happens during one.
let waits: number[] = [];
let during: (wait: number) => void = () => {};
let sleep: { mockRestore(): void };
beforeEach(() => {
  waits = [];
  during = () => {};
  sleep = spyOn(Bun, "sleepSync").mockImplementation((ms) => {
    waits.push(Number(ms));
    during(waits.length);
  });
});
afterEach(() => sleep.mockRestore());

function file(mode: number, folderMode: number) {
  const dir = join(root, String(++n));
  folders.push(dir);
  mkdirSync(dir);
  const path = join(dir, "office.json");
  writeFileSync(path, "content");
  chmodSync(path, mode);
  chmodSync(dir, folderMode);
  return { dir, path };
}

const noRoot = test.skipIf(process.getuid?.() === 0);

test("a file is removed at once, and an absent one is no error", () => {
  const { path } = file(0o600, 0o700);
  removeOrEmpty(path);
  expect(existsSync(path)).toBe(false);
  removeOrEmpty(path);
  expect(waits).toEqual([]);
});

noRoot("a file held for a moment is removed by a later try", () => {
  const { dir, path } = file(0o400, 0o500);
  during = (wait) => {
    if (wait === 2) chmodSync(dir, 0o700);
  };
  removeOrEmpty(path);
  expect(existsSync(path)).toBe(false);
  expect(waits).toHaveLength(2);
});

noRoot("a file that cannot be removed is emptied after the tries", () => {
  const { path } = file(0o600, 0o500);
  const seen: string[] = [];
  during = () => seen.push(readFileSync(path, "utf8"));
  removeOrEmpty(path);
  expect(readFileSync(path, "utf8")).toBe("");
  // Whole while it still tries to remove it.
  expect(seen.length).toBeGreaterThan(0);
  expect(new Set(seen)).toEqual(new Set(["content"]));
});

noRoot(
  "a file that can be neither removed nor emptied is an error, soon",
  () => {
    const { path } = file(0o400, 0o500);
    expect(() => removeOrEmpty(path)).toThrow(/EACCES|EPERM/);
    expect(readFileSync(path, "utf8")).toBe("content");
    // The caller stops the companion: it blocks for a moment only.
    expect(waits.length).toBeGreaterThan(0);
    expect(waits.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(2000);
  },
);
