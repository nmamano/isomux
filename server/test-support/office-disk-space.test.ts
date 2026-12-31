// The low-disk warning on the real office (task 520f054c): the folders it
// watches, the owners' Inbox on a disk that takes no write, the records file
// across cold boots, and the read of a real folder's disk. The rules of the
// cards are in disk-space-warning.test.ts. Seam: startTestServer() with fake
// disks; the harness starts no scheduler, so the test starts the checks.

import { afterEach, expect, it, spyOn } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ringsNobody } from "../asks.ts";
import { STATE_ROOT } from "../config.ts";
import { diskSpaceSync } from "../disk-space.ts";
import { diskSpaceCardKey, type FolderDisk } from "../disk-space-warning.ts";
import { DISK_SPACE_FILE, readFolderDisk } from "../office-disk-space.ts";
import * as managers from "../office-managers.ts";
import { getUserByName } from "../users.ts";
import type { AskMemberWire } from "../../shared/types.ts";
import { startTestServer, type TestServer } from "./harness.ts";

const GIB = 1024 ** 3;
const ASKS_FILE = join(STATE_ROOT, "asks.json");
const LOW = diskSpaceCardKey("low", "/");
const CRITICAL = diskSpaceCardKey("critical", "/");

let server: TestServer | null = null;
const undo: (() => void)[] = [];
afterEach(async () => {
  for (const f of undo.splice(0).reverse()) f();
  await server?.stop();
  server = null;
});

// Free GiB by mount point, each disk of its own size; "/" holds the rest.
async function office(free: Record<string, number>) {
  const reads: string[] = [];
  server = await startTestServer({
    startServer: {
      readFolderDisk: async (path): Promise<FolderDisk> => {
        reads.push(path);
        const mount =
          Object.keys(free).find((m) => m !== "/" && path.startsWith(m)) ?? "/";
        return {
          mount,
          memory: false,
          space: {
            availableBytes: free[mount] * GIB,
            sizeBytes: (100 + Object.keys(free).indexOf(mount)) * GIB,
          },
        };
      },
    },
  });
  const owner = await server.seedOwner("Nil");
  const member = await server.seedMember("Kim");
  return {
    owner,
    member,
    ownerId: getUserByName("Nil")!.id,
    reads,
    links: async (who: { rawSessionId: string }) => {
      const res = await server!.http("/api/asks", {
        rawSessionId: who.rawSessionId,
      });
      expect(res.status).toBe(200);
      return ((await res.json()) as AskMemberWire[]).map((ask) => ask.link);
    },
  };
}

// Every write of the file fails while a directory stands where the atomic
// write puts its temp file.
function block(file: string): () => void {
  mkdirSync(`${file}.tmp`);
  const unblock = () => rmSync(`${file}.tmp`, { recursive: true, force: true });
  undo.push(unblock);
  return unblock;
}

// The open cards, as [key, member id, whether it rings].
const cards = () =>
  managers
    .askStore!.listAll()
    .filter((e) => e.office?.feature === "disk")
    .map((e) => [e.page?.key, e.memberUserId, !ringsNobody(e)]);
const check = () => managers.diskSpaceWarnings.check();
const records = () =>
  existsSync(DISK_SPACE_FILE)
    ? JSON.parse(readFileSync(DISK_SPACE_FILE, "utf8"))
    : null;

it("a full disk: the owner's card opens and rings unsaved, a restart opens it again, and it is recorded once saved", async () => {
  const logged = spyOn(console, "error").mockImplementation(() => {});
  undo.push(() => logged.mockRestore());
  const o = await office({ "/": 0 });
  const unblock = block(ASKS_FILE);
  await check();
  expect(cards()).toEqual([[CRITICAL, o.ownerId, true]]);
  expect(await o.links(o.owner)).toEqual(["/settings/storage"]);
  expect(await o.links(o.member)).toEqual([]);
  // The small records file could be written: it must not run ahead.
  expect(records()).toBeNull();

  server = await server!.restart();
  expect(cards()).toEqual([]);
  await check();
  expect(cards()).toEqual([[CRITICAL, o.ownerId, true]]);

  unblock();
  await check();
  expect(readFileSync(ASKS_FILE, "utf8")).toContain(CRITICAL);
  expect(records()).toEqual({ "/": "critical" });
  expect(statSync(DISK_SPACE_FILE).mode & 0o777).toBe(0o600);

  const [card] = managers.askStore!.listAll();
  managers.askStore!.remove(card.id, {
    outcome: "dismissed",
    byUserId: o.ownerId,
  });
  server = await server!.restart();
  await check();
  expect(cards()).toEqual([]);
});

it("start checks the data folder, the temp and home folders and each agent's folder, and opens a quiet card for a low disk", async () => {
  const work = mkdtempSync(join(tmpdir(), "disk-agent-"));
  undo.push(() => rmSync(work, { recursive: true, force: true }));
  const o = await office({ "/": 50, [work]: 9 });
  for (const name of ["One", "Two"])
    await server!.agentManager.spawn(
      name,
      work,
      "default",
      undefined,
      undefined,
      server!.agentManager.getRooms()[0].id,
      undefined,
      undefined,
      undefined,
      o.owner.username,
      "claude",
      undefined,
      o.ownerId,
    );
  managers.diskSpaceWarnings.start();
  for (let i = 0; i < 200 && cards().length === 0; i++) await Bun.sleep(5);
  expect(cards()).toEqual([[diskSpaceCardKey("low", work), o.ownerId, false]]);
  expect(o.reads[0]).toBe(STATE_ROOT);
  for (const path of [tmpdir(), "/tmp", homedir(), work])
    expect(o.reads.filter((p) => p === path)).toEqual([path]);
});

it("boots on a broken records file, and keeps the good records of a partly broken one", async () => {
  const o = await office({ "/": 9 });
  server = await server!.restart({
    beforeBoot: () =>
      writeFileSync(
        DISK_SPACE_FILE,
        JSON.stringify({ "/": "low", "/gone": "later-level" }),
      ),
  });
  await check();
  expect(cards()).toEqual([]);

  // Broken, and a level this release does not know: no record.
  for (const file of ['{"/":"lo', '{"/":"later-level"}']) {
    server = await server!.restart({
      beforeBoot: () => {
        writeFileSync(DISK_SPACE_FILE, file);
        rmSync(ASKS_FILE, { force: true });
      },
    });
    await check();
    expect(cards()).toEqual([[LOW, o.ownerId, false]]);
    expect(records()).toEqual({ "/": "low" });
  }
});

// The highest folder above `path` that is still on its device.
function mountOf(path: string): string {
  let at = realpathSync(path);
  const { dev } = statSync(at);
  while (at !== "/" && statSync(dirname(at)).dev === dev) at = dirname(at);
  return at;
}

it("reads a real folder's disk, also through a link, for a folder that is gone and for one it may not enter", async () => {
  const dir = mkdtempSync(join(tmpdir(), "disk-read-"));
  const closed = join(dir, "closed");
  mkdirSync(join(closed, "in"), { recursive: true });
  chmodSync(closed, 0o000);
  undo.push(() => {
    chmodSync(closed, 0o700);
    rmSync(dir, { recursive: true, force: true });
  });
  symlinkSync(dir, join(dir, "link"));
  const mount = mountOf(dir);
  const { sizeBytes } = diskSpaceSync(dir);
  for (const path of [
    dir,
    join(dir, "link"),
    join(dir, "gone", "deeper"),
    join(closed, "in"),
  ]) {
    const disk = await readFolderDisk(path);
    expect(disk?.mount).toBe(mount);
    expect(disk?.space.sizeBytes).toBe(sizeBytes);
  }
});

it.skipIf(process.platform !== "linux")(
  "a disk with no size is none, and a disk in memory says so",
  async () => {
    expect(await readFolderDisk("/proc")).toBeNull();
    expect(await readFolderDisk("/dev/shm")).toMatchObject({
      mount: "/dev/shm",
      memory: true,
    });
  },
);
