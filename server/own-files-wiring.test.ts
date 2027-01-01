// The files of the owner's own changes through the update checker (task
// 5371cbf1): GET /api/office/update gives them to an owner, and no
// update_status names one, because that event goes to every member's tab. The
// checker reads the checkout that it runs from, so the child process runs a
// copy of it in a repository of its own.

import { afterAll, beforeAll, expect, it } from "bun:test";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { OwnFiles, UpdateStatusWire } from "../shared/types.ts";

const ROOT = resolve(import.meta.dir, "..");

const CHILD = `
globalThis.fetch = async () => new Response("{}", { status: 500 });
const { rmSync, writeFileSync } = await import("node:fs");
const root = process.env.PROBE_ROOT;
const m = await import(root + "/server/update-checker.ts");
const frames = [];
m.onUpdateChange((s) => frames.push(s));
m.startUpdateChecker();
const seen = [];
const look = async () => {
  await m.refreshOwnChanges();
  seen.push({ files: m.getOwnFiles(), own: m.getUpdateStatus().ownChanges?.files ?? null });
};
await look();
writeFileSync(root + "/secret-plan.txt", "x");
await look();
rmSync(root + "/secret-plan.txt");
await look();
console.log("PROBE " + JSON.stringify({ seen, frames }));
process.exit(0);
`;

let dir = "";
let copy = "";
const git = (...args: string[]) => {
  const r = Bun.spawnSync(
    ["git", "-c", "user.name=T", "-c", "user.email=t@example.com", ...args],
    { cwd: copy, stderr: "pipe" },
  );
  if (r.exitCode !== 0)
    throw new Error(`git ${args[0]}: ${r.stderr.toString()}`);
};
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "own-files-wiring-"));
  copy = join(dir, "isomux");
  mkdirSync(copy);
  for (const folder of ["server", "shared"])
    cpSync(join(ROOT, folder), join(copy, folder), {
      recursive: true,
      filter: (path) =>
        !/\.test\.tsx?$|\/(test-support|node_modules)$/.test(path),
    });
  symlinkSync(join(ROOT, "node_modules"), join(copy, "node_modules"));
  writeFileSync(join(copy, ".gitignore"), "/server\n/shared\n/node_modules\n");
  git("init", "-q");
  git("add", ".gitignore");
  git("commit", "-qm", "release");
  git("tag", "v2026.12.30");
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

it("an owner's read has the names as they are now; the event to every tab has the numbers only", async () => {
  const proc = Bun.spawn([process.execPath, "-e", CHILD], {
    cwd: copy,
    env: {
      PATH: process.env.PATH ?? "",
      HOME: dir,
      ISOMUX_HOME: join(dir, "state"),
      ISOMUX_UPDATE_CONF: join(dir, "none.conf"),
      PROBE_ROOT: copy,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  const line = out.split("\n").find((l) => l.startsWith("PROBE "));
  if (!line) throw new Error(`the child gave no result: ${err.slice(0, 2000)}`);
  const { seen, frames } = JSON.parse(line.slice(6)) as {
    seen: { files: OwnFiles | null; own: number | null }[];
    frames: UpdateStatusWire[];
  };
  const file = { path: "secret-plan.txt", open: true };
  expect(seen).toEqual([
    { files: null, own: null },
    { files: { files: [file], more: 0 }, own: 1 },
    // No name stays behind.
    { files: null, own: null },
  ]);
  expect(frames.some((f) => f.ownChanges?.files === 1)).toBe(true);
  expect(JSON.stringify(frames)).not.toContain("secret-plan");
});
