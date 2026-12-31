// The owners' Inbox cards when a disk the office uses gets full (task
// 520f054c): a quiet one when it is low, one that rings when it is almost
// full. Once per level, also over a restart; again only after that level
// ended. On a disk that stays full nothing can be saved, so there a restart
// opens the card once more.
//
// Not seen: a disk that has free bytes but no free inodes.

import { errMessage } from "../shared/errors.ts";
import { formatBytes } from "../shared/i18n/number.ts";
import { keyFrom, translatorFor } from "../shared/i18n/translate.ts";
import { CATEGORY_KEYS } from "../shared/storage-labels.ts";
import type { DiskSpace } from "./disk-space.ts";
import type { StorageCategory, StorageUsage } from "./storage-usage.ts";

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;

export type DiskLevel = "low" | "critical";

export const DISK_SPACE_OFFICE = { feature: "disk", name: "Disk" } as const;

export function diskSpaceCardKey(level: DiskLevel, mount: string): string {
  return `disk:${level}:${mount}`;
}

const LIMITS: Record<DiskLevel, { share: number; atMost: number }> = {
  low: { share: 0.1, atMost: 10 * GIB },
  critical: { share: 0.05, atMost: 2 * GIB },
};
// A level ends at this many times its limit, so a disk that moves around the
// limit warns once.
const END_FACTOR = 1.5;

// The free space below which a disk is at `level`.
export function diskLimitBytes(level: DiskLevel, sizeBytes: number): number {
  const { share, atMost } = LIMITS[level];
  return Math.min(sizeBytes * share, atMost);
}

const RANK: Record<DiskLevel | "ok", number> = { ok: 0, low: 1, critical: 2 };

function levelNow(was: DiskLevel | "ok", space: DiskSpace): DiskLevel | "ok" {
  for (const level of ["critical", "low"] as const) {
    const limit = diskLimitBytes(level, space.sizeBytes);
    const end = RANK[was] >= RANK[level] ? limit * END_FACTOR : limit;
    if (space.availableBytes < end) return level;
  }
  return "ok";
}

// What a folder is for: the office's data, an agent's work, or temporary
// files.
export type FolderUse = "office" | "agents" | "temp";

export interface WatchedFolder {
  path: string;
  use: FolderUse;
}

export interface FolderDisk {
  // The folder the disk is mounted at. The device number can change at a
  // reboot, so this names the disk.
  mount: string;
  // The disk is memory (tmpfs).
  memory: boolean;
  space: DiskSpace;
}

// null: a disk that has no free space by design (read-only, or no size).
export type ReadFolderDisk = (path: string) => Promise<FolderDisk | null>;

// The level each disk was warned at, by mount point.
export type DiskRecords = Record<string, DiskLevel>;

export interface DiskSpacePager {
  // False when the card could not be opened: the next check tries again.
  raise(userId: string, key: string, title: string, body: string): boolean;
  close(userId: string, key: string): void;
}

export interface DiskSpaceWarningDeps {
  // In the order they are read, the office's data first. null: the agents
  // are not restored yet, so there is no check.
  folders(): WatchedFolder[] | null;
  read: ReadFolderDisk;
  // The storage page's measurement. It walks the whole state root: called
  // once for each card that is about to open.
  usage(): StorageUsage;
  // "low" rings nobody, "critical" rings.
  pagers: Record<DiskLevel, DiskSpacePager>;
  // Whether every card is on the disk; tries the save again when one is not
  // (AskStore.saveKept). The records are saved only after the cards.
  cardsSaved(): boolean;
  users(): readonly { id: string; role: string }[];
  load(): DiskRecords;
  // May throw: the records in memory move all the same.
  save(records: DiskRecords): void;
  // A read that takes longer has hung (DISK_READ_TIMEOUT_MS).
  readTimeoutMs?: number;
}

export const DISK_READ_TIMEOUT_MS = 5_000;

export interface DiskSpaceWarnings {
  // Reads every disk once. One check at a time; never rejects.
  check(): Promise<void>;
}

// Two mounts of one disk (btrfs subvolumes, a Mac's volumes, a container's
// folders on the host's disk) have the same size and, read a moment apart,
// about the same free space.
const SAME_DISK_BYTES = 64 * MIB;

interface Disk extends Omit<FolderDisk, "mount"> {
  // Its card opens under the first.
  mounts: string[];
  uses: Set<FolderUse>;
}

function addFolder(disks: Disk[], use: FolderUse, folder: FolderDisk): void {
  const { mount, memory, space } = folder;
  const disk =
    disks.find((d) => d.mounts.includes(mount)) ??
    disks.find(
      (d) =>
        d.memory === memory &&
        d.space.sizeBytes === space.sizeBytes &&
        Math.abs(d.space.availableBytes - space.availableBytes) <=
          SAME_DISK_BYTES,
    );
  if (!disk) {
    disks.push({ mounts: [mount], memory, space, uses: new Set([use]) });
    return;
  }
  disk.uses.add(use);
  if (!disk.mounts.includes(mount)) disk.mounts.push(mount);
}

interface CardText {
  title: string;
  body: string;
}

const USES: readonly [FolderUse, string, string][] = [
  [
    "office",
    "the office's data",
    "the office cannot save chats, tasks or files",
  ],
  ["agents", "agents' folders", "agents cannot save their work"],
  ["temp", "temporary files", "commands that need temporary files fail"],
];

// A mount point with a character that would break the code markup, or that
// nobody can see, is not shown.
const UNSAFE_IN_CODE = /[`\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

// `data`: the Isomux data on this disk. No name of an agent, a member or a
// folder of theirs: only the mount point.
function cardText(
  level: DiskLevel,
  disk: Disk,
  data: readonly StorageCategory[],
): CardText {
  const size = (bytes: number) => formatBytes("en", bytes) ?? "?";
  const { t } = translatorFor("en");
  const uses = USES.filter(([use]) => disk.uses.has(use));
  const holds = new Intl.ListFormat("en-GB").format(uses.map((u) => u[1]));
  const mount = disk.mounts[0];
  const place = UNSAFE_IN_CODE.test(mount)
    ? "on one of the server's disks"
    : disk.memory
      ? `at \`${mount}\``
      : `on the disk at \`${mount}\``;
  const body = [
    `${size(disk.space.availableBytes)} of ${size(disk.space.sizeBytes)} is free ${place}, which holds ${holds}.`,
  ];
  if (level === "critical") body[0] += ` When it is full, ${uses[0][2]}.`;

  if (data.length > 0) {
    const total = data.reduce((sum, c) => sum + c.bytes, 0);
    const largest = data
      // "Everything else" names nothing without the list around it.
      .filter((c) => c.id !== "other-state")
      .sort((a, b) => b.bytes - a.bytes)
      .slice(0, 3)
      .flatMap((c) => {
        const key = keyFrom(CATEGORY_KEYS, c.id);
        return key ? [`${t(key)} (${size(c.bytes)})`] : [];
      });
    body.push(
      `Isomux's own data takes ${size(total)}.` +
        (largest.length > 0 ? ` Largest: ${largest.join(", ")}.` : "") +
        ` The rest is other files, such as agents' build folders.`,
    );
  }

  const steps = [
    ...(data.length > 0 || disk.uses.has("office")
      ? ["free some space in Settings > Housekeeping > Storage"]
      : []),
    "ask an agent to find the largest folders",
    ...(disk.memory ? [] : ["get a bigger disk"]),
  ];
  const advice = new Intl.ListFormat("en-US", { type: "disjunction" }).format(
    steps,
  );
  body.push(`${advice[0].toUpperCase()}${advice.slice(1)}.`);

  return {
    title: `${disk.uses.has("office") ? "The server's disk" : "A disk on the server"} is ${level === "critical" ? "almost full" : "getting full"}`,
    body: body.join("\n\n"),
  };
}

export function createDiskSpaceWarnings(
  deps: DiskSpaceWarningDeps,
): DiskSpaceWarnings {
  const timeoutMs = deps.readTimeoutMs ?? DISK_READ_TIMEOUT_MS;
  let records: Map<string, DiskLevel> | null = null;
  let saved = "";
  let saveFailed = false;
  let checking: Promise<void> | null = null;
  // The folders whose read has not returned. Each holds a thread of the pool
  // that all file work of the office shares.
  const hung = new Set<string>();
  // The text of each card that did not reach every owner yet, by its key.
  const waiting = new Map<string, CardText>();

  // "unknown": the read failed or hangs.
  async function read(path: string): Promise<FolderDisk | null | "unknown"> {
    if (hung.has(path)) return "unknown";
    const reading = (async () => deps.read(path))().catch(
      () => "unknown" as const,
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<"late">((done) => {
      timer = setTimeout(() => done("late"), timeoutMs);
    });
    const result = await Promise.race([reading, late]);
    clearTimeout(timer);
    if (result !== "late") return result;
    hung.add(path);
    void reading.then(() => hung.delete(path));
    return "unknown";
  }

  // The kinds of Isomux data on `disk`, or none when it cannot be told. The
  // measurement is sync, so it does not run while a mount hangs.
  async function dataOn(
    disk: Disk,
    known: Map<string, FolderDisk | null | "unknown">,
  ): Promise<StorageCategory[]> {
    if (hung.size > 0) return [];
    try {
      const data: StorageCategory[] = [];
      for (const category of deps.usage().categories) {
        const { path, bytes } = category;
        if (path === null || bytes === 0) continue;
        if (!known.has(path)) known.set(path, await read(path));
        const on = known.get(path);
        if (on && on !== "unknown" && disk.mounts.includes(on.mount))
          data.push(category);
      }
      return data;
    } catch (err) {
      console.error(`[disk-space] cannot measure: ${errMessage(err)}`);
      return [];
    }
  }

  function save(now: Map<string, DiskLevel>): void {
    const next = Object.fromEntries(now);
    const text = JSON.stringify(next);
    // Never ahead of the cards: a record with no card behind it would keep
    // the owners from hearing of the disk after a restart.
    if (text === saved || !deps.cardsSaved()) return;
    try {
      deps.save(next);
      saved = text;
      saveFailed = false;
    } catch (err) {
      if (!saveFailed)
        console.error(
          `[disk-space] the records could not be saved: ${errMessage(err)}`,
        );
      saveFailed = true;
    }
  }

  async function checkAll(): Promise<void> {
    if (!records) {
      const loaded = deps.load();
      records = new Map(Object.entries(loaded));
      saved = JSON.stringify(loaded);
    }
    const folders = deps.folders();
    if (!folders) return;

    // One after another, so that a dead mount with many agents' folders on it
    // takes one thread, not one for each.
    const known = new Map<string, FolderDisk | null | "unknown">();
    const disks: Disk[] = [];
    let unknown = false;
    for (const { path, use } of folders) {
      const disk =
        use === "agents" && hung.size > 0 ? "unknown" : await read(path);
      known.set(path, disk);
      if (disk === "unknown") unknown = true;
      else if (disk) addFolder(disks, use, disk);
    }

    const users = deps.users();
    const owners = users.filter((u) => u.role === "owner");
    // For every member, as one can have lost the owner role.
    const close = (level: DiskLevel, mounts: readonly string[]) => {
      for (const mount of mounts)
        for (const user of users)
          deps.pagers[level].close(user.id, diskSpaceCardKey(level, mount));
    };

    for (const disk of disks) {
      const was = disk.mounts
        .map((mount) => records!.get(mount) ?? "ok")
        .reduce((a, b) => (RANK[a] >= RANK[b] ? a : b));
      const now = levelNow(was, disk.space);
      if (now !== "ok" && RANK[now] > RANK[was]) {
        if (owners.length === 0) continue;
        const key = diskSpaceCardKey(now, disk.mounts[0]);
        const text =
          waiting.get(key) ?? cardText(now, disk, await dataOn(disk, known));
        waiting.set(key, text);
        const opened = owners.map((owner) =>
          deps.pagers[now].raise(owner.id, key, text.title, text.body),
        );
        // Not every owner has it: again at the next check.
        if (opened.includes(false)) continue;
      }
      // The cards of the other levels, under every mount: a disk can have
      // looked like two when its card opened.
      for (const level of ["low", "critical"] as const) {
        for (const mount of disk.mounts)
          waiting.delete(diskSpaceCardKey(level, mount));
        if (level !== now) close(level, disk.mounts);
      }
      for (const mount of disk.mounts)
        if (now === "ok") records.delete(mount);
        else records.set(mount, now);
    }

    // A disk that no folder is on any more.
    if (!unknown) {
      const seen = new Set(disks.flatMap((disk) => disk.mounts));
      for (const mount of [...records.keys()])
        if (!seen.has(mount)) {
          close("low", [mount]);
          close("critical", [mount]);
          records.delete(mount);
        }
    }
    save(records);
  }

  return {
    check() {
      checking ??= checkAll()
        .catch((err) => {
          console.error(`[disk-space] the check failed: ${errMessage(err)}`);
        })
        .finally(() => {
          checking = null;
        });
      return checking;
    },
  };
}
