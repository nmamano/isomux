// The low-disk warning (disk-space-warning.ts) on the real office: its
// folders, its cards in the Inbox, its records in
// <STATE_ROOT>/disk-space.json.

import { constants, readFileSync } from "node:fs";
import { access, realpath, stat, statfs } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { STATE_ROOT } from "./config.ts";
import { diskSpace } from "./disk-space.ts";
import {
  createDiskSpaceWarnings,
  type DiskLevel,
  type DiskRecords,
  type DiskSpaceWarningDeps,
  type DiskSpaceWarnings,
  type FolderDisk,
  type FolderUse,
  type WatchedFolder,
} from "./disk-space-warning.ts";
import { noteLoopActivity } from "./event-loop-stall.ts";
import { atomicWriteFileSync } from "./persistence.ts";
import { listUsers } from "./users.ts";

export const DISK_SPACE_FILE = join(STATE_ROOT, "disk-space.json");
export const DISK_SPACE_CHECK_MS = 60_000;

const TMPFS_MAGIC = 0x01021994;

const errCode = (err: unknown) => (err as NodeJS.ErrnoException | null)?.code;

// The nearest folder at or above `path` that exists and can be reached: a
// folder can be gone, or in the closed home of a member with their own OS
// user.
async function reachable(path: string): Promise<string> {
  for (let at = path; ; at = dirname(at))
    try {
      return await realpath(at);
    } catch (err) {
      const code = errCode(err) ?? "";
      if (at === dirname(at) || !["ENOENT", "ENOTDIR", "EACCES"].includes(code))
        throw err;
    }
}

export async function readFolderDisk(path: string): Promise<FolderDisk | null> {
  const folder = await reachable(path);
  const { dev } = await stat(folder);
  let mount = folder;
  while (mount !== dirname(mount) && (await stat(dirname(mount))).dev === dev)
    mount = dirname(mount);
  const readOnly = await access(folder, constants.W_OK).then(
    () => false,
    (err) => errCode(err) === "EROFS",
  );
  if (readOnly) return null;
  const space = await diskSpace(folder);
  if (space.sizeBytes === 0) return null;
  const memory =
    process.platform === "linux" &&
    Number((await statfs(folder)).type) === TMPFS_MAGIC;
  return { mount, memory, space };
}

const KNOWN_LEVELS: Record<DiskLevel, true> = { low: true, critical: true };

// A missing or broken file, or a broken record in it, is no record.
function load(): DiskRecords {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(DISK_SPACE_FILE, "utf8"));
  } catch {
    return {};
  }
  return Object.fromEntries(
    Object.entries(value && typeof value === "object" ? value : {}).filter(
      ([, level]) =>
        typeof level === "string" && Object.hasOwn(KNOWN_LEVELS, level),
    ),
  );
}

export interface OfficeDiskSpaceWarnings extends DiskSpaceWarnings {
  // Checks now and every minute, until stop.
  start(): void;
  stop(): void;
}

export function createOfficeDiskSpaceWarnings({
  agentFolders,
  ...deps
}: Pick<DiskSpaceWarningDeps, "read" | "usage" | "pagers" | "cardsSaved"> & {
  // The folder of each live agent; null until the agents are restored.
  agentFolders: () => string[] | null;
}): OfficeDiskSpaceWarnings {
  const warnings = createDiskSpaceWarnings({
    ...deps,
    folders() {
      const agents = agentFolders();
      if (!agents) return null;
      const folders = new Map<string, FolderUse>([[STATE_ROOT, "office"]]);
      const add = (use: FolderUse, paths: string[]) => {
        for (const path of paths)
          if (!folders.has(path)) folders.set(path, use);
      };
      add("temp", [tmpdir(), "/tmp"]);
      add("agents", [homedir(), ...agents]);
      return [...folders].map(([path, use]): WatchedFolder => ({ path, use }));
    },
    users: listUsers,
    load,
    save: (records) =>
      atomicWriteFileSync(
        DISK_SPACE_FILE,
        JSON.stringify(records, null, 2),
        0o600,
      ),
  });
  let timer: ReturnType<typeof setInterval> | undefined;
  return {
    ...warnings,
    start() {
      const check = () => {
        noteLoopActivity("timer", "disk-space");
        void warnings.check();
      };
      check();
      clearInterval(timer);
      timer = setInterval(check, DISK_SPACE_CHECK_MS);
      timer.unref?.();
    },
    stop: () => clearInterval(timer),
  };
}
