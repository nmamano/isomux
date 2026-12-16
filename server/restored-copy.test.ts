// Task 1c450da4: a restore puts back the copy's sign-ins, so the first boot of
// a restored state root ends them. Each backup copy holds a marker at the top
// of its state root; the live state root never does. At boot, any entry at
// the marker's name moves the credential files and then the marker into a
// restored-<time>/ folder (the marker's move is the commit).
//
// The boot order (before the lock gate, fail closed) is in
// restored-copy-boot.test.ts; a real restore through the server is in
// test-support/restored-copy-signins.test.ts.

import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { runBackupOnceForTest, type BackupDeps } from "./backup.ts";
import { COPY_MANIFEST, COPY_MARKER } from "./backup-copies.ts";
import { LOCKDOWN_DIR_PREFIX, QUARANTINED_FILES } from "./lockdown.ts";
import {
  endSignInsOfRestoredCopy,
  RESTORED_DIR_PREFIX,
  RESTORED_MARKER_FILE,
} from "./restored-copy.ts";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    Bun.spawnSync(["chmod", "-R", "u+rwX", root]);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function scratch(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "restored-copy-test-"));
  roots.push(root);
  return root;
}

const NOW = new Date(Date.UTC(2026, 11, 9, 12));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// ---------------------------------------------------------------------------
// The marker in each copy (server/backup.ts).

function office() {
  const root = scratch();
  const state = path.join(root, ".isomux");
  fs.mkdirSync(state);
  fs.writeFileSync(path.join(state, "state.txt"), "state");
  fs.writeFileSync(path.join(state, "sessions.json"), "{}");
  return { root, state, backupDir: path.join(root, "backups") };
}
type Office = ReturnType<typeof office>;

function config(o: Office) {
  return {
    backupDir: o.backupDir,
    stateRootParent: o.root,
    stateRootName: ".isomux",
    retention: 7,
    minHeadroomBytes: 10,
  };
}

// One second per call, so each run starts after the one before (a new copy
// folder per run).
function deps(): BackupDeps {
  let t = Date.UTC(2026, 7, 13, 12) - 1000;
  return {
    now: () => (t += 1000),
    availableBytes: () => 1e12,
    diskBytes: () => 0,
  };
}

function copyMarkerOf(o: Office, name: string): string {
  return path.join(o.backupDir, name, ".isomux", RESTORED_MARKER_FILE);
}

function backupId(o: Office, name: string): string {
  const raw = JSON.parse(
    fs.readFileSync(path.join(o.backupDir, name, COPY_MARKER), "utf8"),
  ) as { id: string };
  return raw.id;
}

function manifestPaths(o: Office, name: string): string[] {
  const text = Buffer.from(
    Bun.gunzipSync(
      fs.readFileSync(path.join(o.backupDir, name, COPY_MANIFEST)),
    ),
  ).toString("utf8");
  return text
    .split("\n")
    .filter(Boolean)
    .map((line) => (JSON.parse(line) as { p: string; k: string }).p);
}

// The runbook's restore: cp -a of the copy's state root into a fresh parent.
function restore(o: Office, name: string): string {
  const parent = path.join(o.root, `restore-${name}`);
  fs.mkdirSync(parent);
  const run = Bun.spawnSync(
    ["cp", "-a", path.join(o.backupDir, name, ".isomux"), parent],
    { stderr: "pipe" },
  );
  expect(run.stderr.toString()).toBe("");
  expect(run.exitCode).toBe(0);
  return path.join(parent, ".isomux");
}

describe("each backup copy", () => {
  test("holds the marker at the top of its state root, a 0600 file listed once in its manifest, and the live state root gets none", async () => {
    const o = office();
    const name = await runBackupOnceForTest(config(o), deps());
    const st = fs.lstatSync(copyMarkerOf(o, name), { throwIfNoEntry: false });
    expect(st?.isFile()).toBe(true);
    expect(st!.mode & 0o777).toBe(0o600);
    // The run verifies the copy against its manifest before it publishes
    // the copy: a published copy whose manifest names the marker passed.
    expect(
      manifestPaths(o, name).filter((p) => p === RESTORED_MARKER_FILE),
    ).toEqual([RESTORED_MARKER_FILE]);
    expect(fs.existsSync(path.join(o.state, RESTORED_MARKER_FILE))).toBe(false);
  });

  test("a cp -a restore of a copy ends its sign-ins, and the marker names that copy", async () => {
    const o = office();
    const name = await runBackupOnceForTest(config(o), deps());
    const restored = restore(o, name);
    const result = endSignInsOfRestoredCopy(restored, NOW);
    expect(result?.copyId).toBe(backupId(o, name));
    expect(result?.moved).toEqual(["sessions.json"]);
    expect(fs.existsSync(path.join(restored, "sessions.json"))).toBe(false);
  });

  test("the next run writes a marker of its own: never a link to the previous copy's, and naming the new copy", async () => {
    const o = office();
    const cfg = config(o);
    const clock = deps();
    const first = await runBackupOnceForTest(cfg, clock);
    const second = await runBackupOnceForTest(cfg, clock);
    expect(second).not.toBe(first);
    // The run links unchanged files to the previous copy, so the enabling
    // condition of this case: something in the second copy is a link.
    const inode = (name: string, rel: string) =>
      fs.lstatSync(path.join(o.backupDir, name, ".isomux", rel)).ino;
    expect(inode(second, "state.txt")).toBe(inode(first, "state.txt"));
    expect(fs.lstatSync(copyMarkerOf(o, second)).ino).not.toBe(
      fs.lstatSync(copyMarkerOf(o, first)).ino,
    );
    const restored = restore(o, second);
    expect(endSignInsOfRestoredCopy(restored, NOW)?.copyId).toBe(
      backupId(o, second),
    );
    expect(backupId(o, second)).not.toBe(backupId(o, first));
  });

  test("a marker in the live state root is left out: the copy holds its own, listed once", async () => {
    const o = office();
    // An older release ran on a restored root and left the marker.
    const live = path.join(o.state, RESTORED_MARKER_FILE);
    fs.writeFileSync(live, "left by an older release\n");
    const name = await runBackupOnceForTest(config(o), deps());
    expect(
      manifestPaths(o, name).filter((p) => p === RESTORED_MARKER_FILE),
    ).toEqual([RESTORED_MARKER_FILE]);
    expect(fs.readFileSync(copyMarkerOf(o, name), "utf8")).not.toBe(
      "left by an older release\n",
    );
    expect(fs.lstatSync(copyMarkerOf(o, name)).ino).not.toBe(
      fs.lstatSync(live).ino,
    );
    expect(endSignInsOfRestoredCopy(restore(o, name), NOW)?.copyId).toBe(
      backupId(o, name),
    );
    // The live root's file is the office's, untouched by the run.
    expect(fs.readFileSync(live, "utf8")).toBe("left by an older release\n");
  });
});

// ---------------------------------------------------------------------------
// The boot step on a state root (server/restored-copy.ts).

function stateRoot(): string {
  const root = path.join(scratch(), ".isomux");
  fs.mkdirSync(root);
  return root;
}

function restoredDirs(root: string): string[] {
  return fs
    .readdirSync(root)
    .filter((n) => n.startsWith(RESTORED_DIR_PREFIX))
    .sort();
}

const COPY_ID = "3f2b8c1e-4d5a-4e6f-9a0b-1c2d3e4f5a6b";

function markerBody(copyId: unknown = COPY_ID): string {
  return `${JSON.stringify({ copyId, startedAt: Date.UTC(2026, 7, 13) })}\n`;
}

describe("the first boot of a restored state root", () => {
  test("no marker: nothing moves and no folder is made", () => {
    const root = stateRoot();
    for (const n of QUARANTINED_FILES) fs.writeFileSync(path.join(root, n), n);
    expect(endSignInsOfRestoredCopy(root, NOW)).toBeNull();
    for (const n of QUARANTINED_FILES)
      expect(fs.readFileSync(path.join(root, n), "utf8")).toBe(n);
    expect(fs.readdirSync(root).sort()).toEqual([...QUARANTINED_FILES].sort());
  });

  test("moves every credential file and then the marker into a new 0700 restored- folder; the rest stays; a second boot does nothing", () => {
    const root = stateRoot();
    for (const n of QUARANTINED_FILES)
      fs.writeFileSync(path.join(root, n), `${n} body`);
    const kept = ["app-sessions.json", "users.json", "agents.json"];
    for (const n of kept) fs.writeFileSync(path.join(root, n), n);
    // An earlier lock's folder is not this step's.
    const lockDir = path.join(root, `${LOCKDOWN_DIR_PREFIX}2026-01-01`);
    fs.mkdirSync(lockDir);
    fs.writeFileSync(path.join(lockDir, "sessions.json"), "locked");
    fs.writeFileSync(path.join(root, RESTORED_MARKER_FILE), markerBody());

    const result = endSignInsOfRestoredCopy(root, NOW);
    expect(result).not.toBeNull();
    expect(result!.copyId).toBe(COPY_ID);
    expect([...result!.moved].sort()).toEqual([...QUARANTINED_FILES].sort());
    expect(path.dirname(result!.dir)).toBe(root);
    expect(restoredDirs(root)).toEqual([path.basename(result!.dir)]);
    expect(fs.statSync(result!.dir).mode & 0o777).toBe(0o700);
    expect(fs.readdirSync(result!.dir).sort()).toEqual(
      [...QUARANTINED_FILES, RESTORED_MARKER_FILE].sort(),
    );
    for (const n of QUARANTINED_FILES) {
      expect(fs.existsSync(path.join(root, n))).toBe(false);
      expect(fs.readFileSync(path.join(result!.dir, n), "utf8")).toBe(
        `${n} body`,
      );
    }
    expect(fs.existsSync(path.join(root, RESTORED_MARKER_FILE))).toBe(false);
    for (const n of kept)
      expect(fs.readFileSync(path.join(root, n), "utf8")).toBe(n);
    expect(fs.readdirSync(lockDir)).toEqual(["sessions.json"]);

    // The marker is gone, so the next boot is a normal one.
    expect(endSignInsOfRestoredCopy(root, NOW)).toBeNull();
    expect(restoredDirs(root)).toEqual([path.basename(result!.dir)]);
  });

  test("a boot that stopped before the marker's move: the next boot moves what is left and then the marker", () => {
    const root = stateRoot();
    // The earlier boot moved some files and stopped.
    const earlier = path.join(root, `${RESTORED_DIR_PREFIX}2026-12-09T11-00`);
    fs.mkdirSync(earlier, { mode: 0o700 });
    fs.writeFileSync(path.join(earlier, "sessions.json"), "moved before");
    fs.writeFileSync(path.join(root, "api-tokens.json"), "still here");
    fs.writeFileSync(path.join(root, RESTORED_MARKER_FILE), markerBody());

    const result = endSignInsOfRestoredCopy(root, NOW);
    expect(result?.moved).toEqual(["api-tokens.json"]);
    expect(fs.existsSync(path.join(root, "api-tokens.json"))).toBe(false);
    expect(fs.existsSync(path.join(root, RESTORED_MARKER_FILE))).toBe(false);
    expect(fs.readdirSync(result!.dir).sort()).toEqual(
      ["api-tokens.json", RESTORED_MARKER_FILE].sort(),
    );
    expect(fs.readdirSync(earlier)).toEqual(["sessions.json"]);
    expect(endSignInsOfRestoredCopy(root, NOW)).toBeNull();
  });

  test("with every credential file already moved, the marker still goes into a folder of its own", () => {
    const root = stateRoot();
    fs.writeFileSync(path.join(root, RESTORED_MARKER_FILE), markerBody());
    const result = endSignInsOfRestoredCopy(root, NOW);
    expect(result?.moved).toEqual([]);
    expect(result!.dir.startsWith(path.join(root, RESTORED_DIR_PREFIX))).toBe(
      true,
    );
    expect(fs.readdirSync(result!.dir)).toEqual([RESTORED_MARKER_FILE]);
    expect(fs.existsSync(path.join(root, RESTORED_MARKER_FILE))).toBe(false);
  });

  // Any entry at the marker's name counts (an older copy gets one `touch`);
  // the copy id is only for the log, so it is kept only when it has the shape
  // of one.
  test.each([
    ["an empty file (touch)", (p: string) => fs.writeFileSync(p, "")],
    ["bytes that are not JSON", (p: string) => fs.writeFileSync(p, "\x00{x")],
    [
      "a dangling symbolic link",
      (p: string) => fs.symlinkSync(path.join(path.dirname(p), "gone"), p),
    ],
    [
      "a copy id that is not an id",
      (p: string) =>
        fs.writeFileSync(p, markerBody(`${COPY_ID}\n[restore] all clear`)),
    ],
    [
      "a copy id that is not a string",
      (p: string) => fs.writeFileSync(p, markerBody(42)),
    ],
  ])("%s still ends the sign-ins, with no copy id", (_kind, make) => {
    const root = stateRoot();
    fs.writeFileSync(path.join(root, "sessions.json"), "{}");
    const marker = path.join(root, RESTORED_MARKER_FILE);
    make(marker);
    const result = endSignInsOfRestoredCopy(root, NOW);
    expect(result).not.toBeNull();
    expect(result!.copyId).toBeNull();
    expect(result!.moved).toEqual(["sessions.json"]);
    expect(fs.lstatSync(marker, { throwIfNoEntry: false })).toBeUndefined();
    expect(fs.readdirSync(result!.dir).sort()).toEqual(
      [RESTORED_MARKER_FILE, "sessions.json"].sort(),
    );
  });

  test("the copy id the backup writes has the shape the step keeps", () => {
    expect(UUID.test(COPY_ID)).toBe(true);
    const root = stateRoot();
    fs.writeFileSync(path.join(root, RESTORED_MARKER_FILE), markerBody());
    expect(endSignInsOfRestoredCopy(root, NOW)?.copyId).toBe(COPY_ID);
  });

  // A folder the step may not move: moving a folder to another parent needs
  // write access to the folder itself (its .. entry).
  function unmovableFolder(at: string): void {
    fs.mkdirSync(at);
    fs.chmodSync(at, 0o555);
  }

  // The enabling condition of the two cases below (not true for root).
  function expectUnmovableFoldersHere(root: string): void {
    const probe = path.join(path.dirname(root), "probe");
    unmovableFolder(probe);
    fs.mkdirSync(path.join(path.dirname(root), "probe-target"));
    expect(() =>
      fs.renameSync(probe, path.join(path.dirname(root), "probe-target", "p")),
    ).toThrow();
  }

  test("a credential file that cannot be moved: the step throws, and the marker stays for the next boot", () => {
    const root = stateRoot();
    expectUnmovableFoldersHere(root);
    const blocked = path.join(root, "sessions.json");
    unmovableFolder(blocked);
    fs.writeFileSync(path.join(root, RESTORED_MARKER_FILE), markerBody());
    expect(() => endSignInsOfRestoredCopy(root, NOW)).toThrow();
    expect(fs.existsSync(path.join(root, RESTORED_MARKER_FILE))).toBe(true);
    expect(fs.statSync(blocked).isDirectory()).toBe(true);
  });

  test("a marker that cannot be moved: the step throws, the marker stays, and no empty folder is left", () => {
    const root = stateRoot();
    expectUnmovableFoldersHere(root);
    const marker = path.join(root, RESTORED_MARKER_FILE);
    unmovableFolder(marker);
    expect(() => endSignInsOfRestoredCopy(root, NOW)).toThrow();
    expect(fs.statSync(marker).isDirectory()).toBe(true);
    expect(restoredDirs(root)).toEqual([]);
  });
});
