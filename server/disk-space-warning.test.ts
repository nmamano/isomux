// When the owners get a low-disk card, and what is recorded (task 520f054c).
// Seam: createDiskSpaceWarnings() on fake disks, a fake Inbox and fake
// records. The real Inbox, the records file and the real disk read are in
// test-support/office-disk-space.test.ts.

import { describe, expect, it, spyOn } from "bun:test";
import {
  createDiskSpaceWarnings,
  diskLimitBytes,
  diskSpaceCardKey,
  type DiskLevel,
  type DiskRecords,
  type DiskSpaceWarningDeps,
  type FolderDisk,
  type WatchedFolder,
} from "./disk-space-warning.ts";
import type { StorageCategoryId } from "../shared/contract-shapes.ts";
import { formatBytes } from "../shared/i18n/number.ts";
import type { StorageUsage } from "./storage-usage.ts";

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;
const DATA = "/srv/office";

type FakeDisk = { free: number; size?: number; memory?: boolean };
type Raise = { user: string; key: string; title: string; body: string };

// Disks by mount point, in GiB: a folder is on the longest one that holds it.
function world(disks: Record<string, FakeDisk>, folders?: WatchedFolder[]) {
  const w = {
    disks,
    folders: (folders ?? [
      { path: DATA, use: "office" },
      { path: "/tmp", use: "temp" },
    ]) as WatchedFolder[] | null,
    users: [{ id: "olga", role: "owner" }],
    categories: [] as { id: StorageCategoryId; path: string; bytes: number }[],
    saved: {} as DiskRecords,
    // Folders whose read hangs until the test ends it, or fails.
    hung: new Map<string, () => void>(),
    broken: new Set<string>(),
    reads: [] as string[],
    raises: [] as Raise[],
    open: new Set<string>(),
    usageCalls: 0,
    saveCalls: 0,
    cardsSaved: true,
    saveFails: false,
    raiseFailsFor: new Set<string>(),
  };
  const diskOf = (path: string): FolderDisk => {
    const mount = Object.keys(w.disks)
      .filter((m) => m === "/" || path === m || path.startsWith(`${m}/`))
      .sort((a, b) => b.length - a.length)[0];
    const { free, size = 100, memory = false } = w.disks[mount];
    return {
      mount,
      memory,
      space: { availableBytes: free * GIB, sizeBytes: size * GIB },
    };
  };
  const pagerOf = (level: DiskLevel) => ({
    raise(user: string, key: string, title: string, body: string) {
      // Each card goes to the pager of its level: "critical" rings.
      expect(key.startsWith(diskSpaceCardKey(level, ""))).toBe(true);
      if (w.raiseFailsFor.has(user)) return false;
      w.raises.push({ user, key, title, body });
      w.open.add(`${user} ${key}`);
      return true;
    },
    close: (user: string, key: string) => void w.open.delete(`${user} ${key}`),
  });
  const deps: DiskSpaceWarningDeps = {
    folders: () => w.folders,
    async read(path) {
      w.reads.push(path);
      if (w.broken.has(path)) throw new Error("EIO");
      if (w.hung.has(path))
        await new Promise<void>((done) => w.hung.set(path, done));
      return diskOf(path);
    },
    usage(): StorageUsage {
      w.usageCalls++;
      return {
        stateRoot: DATA,
        measuredAt: 1,
        stateRootBytes: 0,
        categories: w.categories.map((c) => ({
          ...c,
          available: true,
          files: 1,
        })),
        agents: [
          {
            agentId: "agent-secret-id",
            transcriptBytes: 1,
            attachmentBytes: 1,
            sessions: 1,
            lastActivityAt: null,
          },
        ],
      };
    },
    pagers: { low: pagerOf("low"), critical: pagerOf("critical") },
    cardsSaved: () => w.cardsSaved,
    users: () => w.users,
    load: () => structuredClone(w.saved),
    save(records) {
      w.saveCalls++;
      if (w.saveFails) throw new Error("ENOSPC");
      w.saved = structuredClone(records);
    },
    readTimeoutMs: 20,
  };
  let warnings = createDiskSpaceWarnings(deps);
  return Object.assign(w, {
    deps,
    // The office restarts: only the saved records are left.
    restart() {
      warnings = createDiskSpaceWarnings(deps);
    },
    // The keys of the cards a check opens, in order.
    async check(): Promise<string[]> {
      const before = w.raises.length;
      await warnings.check();
      return w.raises.slice(before).map((r) => r.key);
    },
    checkTwiceAtOnce: () => Promise.all([warnings.check(), warnings.check()]),
    openKeys: () => [...w.open].map((o) => o.slice(o.indexOf(" ") + 1)).sort(),
  });
}
type World = ReturnType<typeof world>;

const LOW = diskSpaceCardKey("low", "/");
const CRITICAL = diskSpaceCardKey("critical", "/");

it.each([
  // [disk GiB, low GiB, critical GiB]: 10% and 5%, at most 10 and 2 GiB.
  [20, 2, 1],
  [40, 4, 2],
  [100, 10, 2],
  [4000, 10, 2],
])(
  "a disk of %d GiB is low under %d GiB and critical under %d",
  (size, low, critical) => {
    expect(diskLimitBytes("low", size * GIB)).toBeCloseTo(low * GIB, 0);
    expect(diskLimitBytes("critical", size * GIB)).toBeCloseTo(
      critical * GIB,
      0,
    );
  },
);

// Free GiB on a 100 GiB disk (limits 10 and 2, ends 15 and 3) at each check,
// with the cards it opens and the cards open after it.
const steps: [string, [number, string[], string[]][]][] = [
  [
    "at each limit and just under it",
    [
      [10, [], []],
      [9.99, [LOW], [LOW]],
      [2, [], [LOW]],
      [1.99, [CRITICAL], [CRITICAL]],
      [0, [], [CRITICAL]],
    ],
  ],
  [
    "straight to critical: one card, not two",
    [
      [50, [], []],
      [1, [CRITICAL], [CRITICAL]],
      [1, [], [CRITICAL]],
    ],
  ],
  [
    "around the low limit: again only after it ended",
    [
      [9, [LOW], [LOW]],
      [14.99, [], [LOW]],
      [9, [], [LOW]],
      [15, [], []],
      [12, [], []],
      [9, [LOW], [LOW]],
    ],
  ],
  [
    "around the critical limit: again only after it ended",
    [
      [1, [CRITICAL], [CRITICAL]],
      [2.99, [], [CRITICAL]],
      [1, [], [CRITICAL]],
      // Better, so no new card, and still low.
      [3, [], []],
      [9, [], []],
      [1, [CRITICAL], [CRITICAL]],
    ],
  ],
  [
    "critical, then all clear, then low",
    [
      [1, [CRITICAL], [CRITICAL]],
      [15, [], []],
      [9, [LOW], [LOW]],
    ],
  ],
];
for (const restarts of [false, true])
  it.each(steps)(
    `warns once per level${restarts ? ", with a restart before each check" : ""}: %s`,
    async (_name, sequence) => {
      const w = world({ "/": { free: 50 } });
      const seen: typeof sequence = [];
      for (const [free] of sequence) {
        if (restarts) w.restart();
        w.disks["/"].free = free;
        const opened = await w.check();
        seen.push([free, opened, w.openKeys()]);
      }
      expect(seen).toEqual(sequence);
    },
  );

it("two checks at once open one card", async () => {
  const w = world({ "/": { free: 1 } });
  await w.checkTwiceAtOnce();
  expect(w.raises.map((r) => r.key)).toEqual([CRITICAL]);
});

describe("who gets it", () => {
  it("each owner and no other member; the end closes it for everybody", async () => {
    const w = world({ "/": { free: 9 } });
    w.users = [
      { id: "olga", role: "owner" },
      { id: "mia", role: "member" },
      { id: "otto", role: "owner" },
    ];
    await w.check();
    expect([...w.open].sort()).toEqual([`olga ${LOW}`, `otto ${LOW}`]);

    w.users[2].role = "member";
    w.disks["/"].free = 50;
    await w.check();
    expect([...w.open]).toEqual([]);
  });

  it("waits for the first owner, and measures nothing before", async () => {
    const w = world({ "/": { free: 9 } });
    w.users = [{ id: "mia", role: "member" }];
    expect(await w.check()).toEqual([]);
    expect(w.saved).toEqual({});
    expect(w.usageCalls).toBe(0);

    w.users.push({ id: "olga", role: "owner" });
    expect(await w.check()).toEqual([LOW]);
  });

  it("tries again until every owner has it, with one measurement", async () => {
    const w = world({ "/": { free: 9 } });
    w.users.push({ id: "otto", role: "owner" });
    w.raiseFailsFor.add("otto");
    await w.check();
    await w.check();
    expect(w.saved).toEqual({});
    expect(w.open.has(`otto ${LOW}`)).toBe(false);

    w.raiseFailsFor.clear();
    await w.check();
    expect(w.open.has(`otto ${LOW}`)).toBe(true);
    expect(w.saved).toEqual({ "/": "low" });
    expect(await w.check()).toEqual([]);
    expect(w.usageCalls).toBe(1);
  });
});

describe("on a full disk", () => {
  it("a record that cannot be saved opens no second card, and is saved later", async () => {
    const w = world({ "/": { free: 0 } });
    w.saveFails = true;
    expect(await w.check()).toEqual([CRITICAL]);
    expect(await w.check()).toEqual([]);
    expect(w.saveCalls).toBeGreaterThan(1);

    w.saveFails = false;
    expect(await w.check()).toEqual([]);
    expect(w.saved).toEqual({ "/": "critical" });
    const calls = w.saveCalls;
    await w.check();
    expect(w.saveCalls).toBe(calls);
  });

  it("the record waits for the card: a restart before the card is saved opens it again", async () => {
    const w = world({ "/": { free: 0 } });
    w.cardsSaved = false;
    expect(await w.check()).toEqual([CRITICAL]);
    expect(await w.check()).toEqual([]);
    expect(w.saved).toEqual({});

    w.restart();
    expect(await w.check()).toEqual([CRITICAL]);
    w.cardsSaved = true;
    expect(await w.check()).toEqual([]);
    expect(w.saved).toEqual({ "/": "critical" });
    w.restart();
    expect(await w.check()).toEqual([]);
  });
});

describe("more than one disk", () => {
  const agents: WatchedFolder[] = [
    { path: DATA, use: "office" },
    { path: "/work/project-of-mia", use: "agents" },
  ];
  const LOW_WORK = diskSpaceCardKey("low", "/work");
  const CRITICAL_WORK = diskSpaceCardKey("critical", "/work");

  it("each has its own level and card, and the card names its mount point", async () => {
    const w = world({ "/": { free: 50 }, "/work": { free: 9 } }, agents);
    expect(await w.check()).toEqual([LOW_WORK]);
    expect(w.raises[0].body).toContain("/work");
    w.disks["/"].free = 1;
    expect(await w.check()).toEqual([CRITICAL]);
    expect(w.saved).toEqual({ "/": "critical", "/work": "low" });
    w.disks["/work"].free = 50;
    await w.check();
    expect(w.openKeys()).toEqual([CRITICAL]);
    expect(w.saved).toEqual({ "/": "critical" });
  });

  // Two mounts of one disk (btrfs subvolumes, a Mac's volumes): the same
  // size, and free space read a moment apart (64 MiB at most).
  it("two mounts of one disk are one card, under the first", async () => {
    const w = world(
      { "/": { free: 9 }, "/work": { free: 9 - (60 * MIB) / GIB } },
      agents,
    );
    expect(await w.check()).toEqual([LOW]);
    expect(w.saved).toEqual({ "/": "low", "/work": "low" });
  });

  it.each([
    ["another size", { free: 9, size: 101 }],
    ["free space further apart", { free: 9 - (70 * MIB) / GIB }],
  ])("two disks with %s are two cards", async (_name, work) => {
    const w = world({ "/": { free: 9 }, "/work": work }, agents);
    expect((await w.check()).sort()).toEqual([LOW, LOW_WORK].sort());
  });

  it("one disk whose mounts read apart in one check opens no second card", async () => {
    const w = world({ "/": { free: 9 }, "/work": { free: 9 } }, agents);
    await w.check();
    w.disks["/work"].free = 8;
    expect(await w.check()).toEqual([]);
    w.disks["/work"].free = 9;
    expect(await w.check()).toEqual([]);
    expect(w.openKeys()).toEqual([LOW]);
  });

  // The first check read them apart, so the card that rang is under the
  // second mount: it must not close while the disk is almost full.
  it("two disks that turn out to be one keep the critical card, and close it at the end", async () => {
    const w = world({ "/": { free: 9 }, "/work": { free: 1 } }, agents);
    await w.check();
    expect(w.openKeys()).toEqual([LOW, CRITICAL_WORK].sort());
    w.disks["/"].free = 1;
    expect(await w.check()).toEqual([]);
    expect(w.saved).toEqual({ "/": "critical", "/work": "critical" });
    expect(w.openKeys()).toEqual([CRITICAL_WORK]);

    w.disks["/"].free = 50;
    w.disks["/work"].free = 50;
    await w.check();
    expect(w.openKeys()).toEqual([]);
    expect(w.saved).toEqual({});
  });

  it("a disk no folder is on any more: its card closes and its record goes", async () => {
    const w = world({ "/": { free: 50 }, "/work": { free: 9 } }, agents);
    await w.check();
    w.folders = agents.slice(0, 1);
    await w.check();
    expect(w.openKeys()).toEqual([]);
    expect(w.saved).toEqual({});
  });
});

describe("a disk that cannot be read", () => {
  const folders: WatchedFolder[] = [
    { path: DATA, use: "office" },
    { path: "/nfs/a", use: "agents" },
    { path: "/nfs/b", use: "agents" },
    { path: "/home/c", use: "agents" },
  ];
  const NFS = diskSpaceCardKey("low", "/nfs");
  const count = (w: World, path: string) =>
    w.reads.filter((p) => p === path).length;

  it("a hung read holds back the agents' folders only, and starts no second one", async () => {
    const w = world({ "/": { free: 50 }, "/nfs": { free: 9 } }, folders);
    w.hung.set("/nfs/a", () => {});
    await w.check();
    await w.check();
    expect(w.reads.filter((p) => p !== DATA)).toEqual(["/nfs/a"]);

    w.disks["/"].free = 1;
    expect(await w.check()).toEqual([CRITICAL]);
    // The measurement is sync and can reach the dead mount: it waits too.
    expect(w.usageCalls).toBe(0);

    // It answers at last: the next check reads all of them again.
    const answer = w.hung.get("/nfs/a")!;
    w.hung.clear();
    answer();
    await Bun.sleep(1);
    expect(await w.check()).toEqual([NFS]);
    expect(count(w, "/nfs/a")).toBe(2);
    expect(count(w, "/home/c")).toBe(1);
  });

  it("a folder whose read hangs is not read again, whatever it is for", async () => {
    const w = world({ "/": { free: 50 } });
    w.hung.set("/tmp", () => {});
    await w.check();
    await w.check();
    expect([count(w, "/tmp"), count(w, DATA)]).toEqual([1, 2]);
  });

  it.each(["hung", "broken"] as const)(
    "a %s read ends no warning and drops no record",
    async (how) => {
      const w = world({ "/": { free: 50 }, "/nfs": { free: 9 } }, folders);
      expect(await w.check()).toEqual([NFS]);
      for (const path of ["/nfs/a", "/nfs/b"])
        if (how === "hung") w.hung.set(path, () => {});
        else w.broken.add(path);
      expect(await w.check()).toEqual([]);
      expect(w.openKeys()).toEqual([NFS]);
      expect(w.saved).toEqual({ "/nfs": "low" });
    },
  );

  it("before the agents are restored nothing is read or dropped", async () => {
    const w = world({ "/": { free: 50 } }, folders);
    w.saved = { "/nfs": "low" };
    w.folders = null;
    w.restart();
    await w.check();
    expect(w.reads).toEqual([]);
    expect(w.saved).toEqual({ "/nfs": "low" });
  });
});

it.each(["folders", "users", "load", "usage"] as const)(
  "a throw in %s does not reach the timer, and the next check warns",
  async (name) => {
    const logged = spyOn(console, "error").mockImplementation(() => {});
    try {
      const w = world({ "/": { free: 1 } });
      const real = w.deps[name];
      let threw = 0;
      w.deps[name] = (() => {
        threw++;
        throw new Error("down");
      }) as never;
      w.restart();
      await w.check();
      expect(threw).toBeGreaterThan(0);
      w.deps[name] = real as never;
      await w.check();
      expect(w.raises.map((r) => r.key)).toEqual([CRITICAL]);
    } finally {
      logged.mockRestore();
    }
  },
);

describe("the text", () => {
  const size = (gib: number) => formatBytes("en", gib * GIB)!;
  const agents: WatchedFolder[] = [
    { path: DATA, use: "office" },
    { path: "/work/project-of-mia", use: "agents" },
    { path: "/tmp", use: "temp" },
  ];
  const categories = [
    { id: "transcripts" as const, path: `${DATA}/logs`, bytes: 8 * GIB },
    { id: "attachments" as const, path: `${DATA}/logs`, bytes: 1 * GIB },
    { id: "backups" as const, path: "/work/backups", bytes: 7 * GIB },
    { id: "codex-home" as const, path: `${DATA}/codex-home`, bytes: 3 * GIB },
    { id: "memory" as const, path: `${DATA}/memory`, bytes: 0.5 * GIB },
  ];
  // The card of the disk at `mount`.
  async function cardOf(
    mount: string,
    disks: Record<string, FakeDisk>,
    change: (w: World) => void = () => {},
  ) {
    const w = world({ "/": { free: 50, size: 200 }, ...disks }, agents);
    w.categories = categories;
    change(w);
    await w.check();
    const mine = w.raises.filter((r) => r.key.endsWith(`:${mount}`));
    expect(mine).toHaveLength(1);
    return mine[0];
  }
  const textOf = async (...args: Parameters<typeof cardOf>) => {
    const { title, body } = await cardOf(...args);
    return `${title}\n${body}`;
  };

  it("gives the free space, the size and the three largest kinds of Isomux data on that disk", async () => {
    const text = await textOf("/", {
      "/": { free: 9, size: 200 },
      "/work": { free: 50 },
    });
    for (const gib of [9, 200, 8, 3, 1]) expect(text).toContain(size(gib));
    // The fourth, and the one on the other disk.
    expect(text).not.toContain(size(0.5));
    expect(text).not.toContain(size(7));
  });

  it("is written again for each warning", async () => {
    const w = world({ "/": { free: 9 } });
    await w.check();
    w.disks["/"].free = 50;
    await w.check();
    w.disks["/"].free = 7;
    await w.check();
    expect(w.raises.map((r) => r.body.includes(size(7)))).toEqual([
      false,
      true,
    ]);
  });

  it("names no agent, no folder of a member and no other path", async () => {
    const text = await textOf("/work", { "/work": { free: 1 } });
    expect(text).toContain("/work");
    for (const name of ["of-mia", "agent-secret-id", DATA, "/work/backups"])
      expect(text).not.toContain(name);
  });

  it("advises to free space only for a disk with the office or its data on it", async () => {
    const adviceOn = async (
      mount: string,
      ids: StorageCategoryId[],
    ): Promise<string> => {
      const { body } = await cardOf(mount, { [mount]: { free: 9 } }, (w) => {
        w.categories = categories.filter((c) => ids.includes(c.id));
      });
      return body.split("\n\n").at(-1)!;
    };
    const withStep = await adviceOn("/work", ["backups"]);
    // The office's own disk, also when no data was measured on it.
    expect(await adviceOn("/", [])).toBe(withStep);
    const without = await adviceOn("/work", []);
    expect(without.length).toBeLessThan(withStep.length);
  });

  it("speaks of a bigger disk only when it is a disk, not memory", async () => {
    expect(await textOf("/tmp", { "/tmp": { free: 1 } })).toMatch(/bigger/);
    expect(
      await textOf("/tmp", { "/tmp": { free: 1, memory: true } }),
    ).not.toMatch(/bigger/);
  });

  it("at critical says what fails, by what the disk holds", async () => {
    // The sentences only the critical card has, without sizes.
    const added = async (mount: string) => {
      const [low, critical] = await Promise.all(
        [9, 1].map(async (free) => {
          const { body } = await cardOf(
            mount,
            { [mount]: { free, size: 200 } },
            (w) => (w.categories = []),
          );
          return body.replace(/[\d.]+ [KMG]B/g, "N").split(/(?<=\.)\s+/);
        }),
      );
      return critical.filter((line) => !low.includes(line)).join(" ");
    };
    const lines = [await added("/"), await added("/work"), await added("/tmp")];
    expect(lines).not.toContain("");
    expect(new Set(lines).size).toBe(3);
  });

  it("goes out without the Isomux part when the measurement fails", async () => {
    const logged = spyOn(console, "error").mockImplementation(() => {});
    try {
      const text = await textOf("/", { "/": { free: 9 } }, (w) => {
        w.deps.usage = () => {
          throw new Error("EIO");
        };
        w.restart();
      });
      expect(text).toContain(size(9));
      expect(text).not.toContain(size(8));
    } finally {
      logged.mockRestore();
    }
  });

  it.each(["/mnt/a`b", "/mnt/a\nb", "/mnt/a\u001bb"])(
    "does not show a mount point that breaks its markup: %j",
    async (mount) => {
      const w = world({ "/": { free: 50 }, [mount]: { free: 9 } }, [
        { path: DATA, use: "office" },
        { path: `${mount}/x`, use: "agents" },
      ]);
      await w.check();
      expect(w.raises).toHaveLength(1);
      expect(w.raises[0].title + w.raises[0].body).not.toContain(mount);
      expect(w.saved).toEqual({ [mount]: "low" });
    },
  );
});
