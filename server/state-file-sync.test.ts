// A state file survives a hard stop (task 2de19c87). After a power cut, ext4
// can keep a rename and lose the data of the renamed file: the file then has
// its right size and holds only zero bytes. So each writer syncs the bytes of
// its temp file before the rename.
//
// No test can cut the power, so these record the two calls: the bytes that a
// sync put on disk, and the bytes that the rename published. A rename is safe
// when they are the same.
//
// Not covered here, no cheap call reaches it: writeState of
// office-move-in.ts.
//
// MUTANT per row: that writer with no sync, or with the sync before its last
// write or after its rename.

import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import * as fs from "fs";
import * as fsp from "fs/promises";
import { basename, join } from "path";
import { tmpdir } from "os";
import { atomicWriteFileSync } from "./persistence.ts";
import { writeFileAtomic } from "./agent-runner/atomic-write.ts";
import { withAuditContextSync } from "./audit-context.ts";
import { createMemoryStore } from "./memory-store.ts";
import {
  forgetMemberOsUser,
  recordMemberOsUser,
  reloadMemberOsUsers,
} from "./member-os-users.ts";
import {
  openSeenRing,
  rememberChatSeen,
  writeBot,
  writeOffset,
  writeRoutes as writeTelegramRoutes,
} from "./telegram/store.ts";
import { writeBots } from "./discord/store.ts";
import {
  ensureMemberDir,
  writeChatTimes,
  writeLink,
} from "./whatsapp/store.ts";
import { writeRoutes as writeWhatsAppRoutes } from "./whatsapp/routes-store.ts";
import { openChatLog } from "./whatsapp/chat-log.ts";
import { createPostedStore } from "./messaging/posted.ts";
import { mintMoveCode } from "./office-move.ts";
import { writeMoveInSwapFile } from "./office-move-swap.ts";
import { writeUnitsRecord } from "./office-move-units.ts";
import { writeMemberUnitsRecord } from "./office-move-members.ts";
import { writeMoveInOutside } from "./office-move-outside.ts";
import { pauseCopiedOffice } from "./office-copy-pause.ts";
import { configureCodexHooks } from "./backends/codex/safety-hook-install.ts";

let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(join(tmpdir(), "state-file-sync-"));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const read = (path: string) => fs.readFileSync(path, "utf8");

// Each file that `write` published by a rename, and whether the bytes it
// published were synced first.
async function published(
  write: () => unknown,
): Promise<{ file: string; synced: boolean }[]> {
  const seen: { file: string; synced: boolean }[] = [];
  // Temp path -> its bytes at its last sync.
  const synced = new Map<string, string>();
  const noteSync = (fd: number) => {
    const path = fs.readlinkSync(`/proc/self/fd/${fd}`);
    synced.set(path, read(path));
  };
  const noteRename = (from: fs.PathLike, to: fs.PathLike) => {
    const temp = fs.realpathSync(String(from));
    seen.push({
      file: basename(String(to)),
      synced: synced.get(temp) === read(temp),
    });
  };
  const real = {
    fsync: fs.fsyncSync,
    rename: fs.renameSync,
    renameAsync: fsp.rename,
  };
  const probe = await fsp.open(root, "r");
  const handle = Object.getPrototypeOf(probe) as fsp.FileHandle;
  await probe.close();
  const spies = [
    spyOn(fs, "fsyncSync").mockImplementation((fd) => {
      real.fsync(fd);
      noteSync(fd);
    }),
    spyOn(fs, "renameSync").mockImplementation((from, to) => {
      noteRename(from, to);
      real.rename(from, to);
    }),
    spyOn(fsp, "rename").mockImplementation(async (from, to) => {
      noteRename(from, to);
      await real.renameAsync(from, to);
    }),
  ];
  const handleSync = handle.sync;
  handle.sync = async function (this: fsp.FileHandle) {
    await handleSync.call(this);
    noteSync(this.fd);
  };
  try {
    await write();
  } finally {
    handle.sync = handleSync;
    for (const spy of spies) spy.mockRestore();
  }
  return seen;
}

const USER = "u1";
const saved = (...files: string[]) =>
  files.map((file) => ({ file, synced: true }));

const WRITERS: {
  name: string;
  files: string[];
  write: () => unknown;
}[] = [
  {
    name: "atomicWriteFileSync",
    files: ["state.json"],
    write: () => atomicWriteFileSync(join(root, "state.json"), "{}"),
  },
  {
    name: "atomicWriteFileSync with a mode",
    files: ["state.json"],
    write: () => atomicWriteFileSync(join(root, "state.json"), "{}", 0o600),
  },
  {
    name: "AgentFs.writeText with atomic",
    files: ["settings.json"],
    write: () => writeFileAtomic(join(root, "settings.json"), "{}", 0o600),
  },
  {
    name: "the memory store",
    files: ["office.md"],
    write: () =>
      withAuditContextSync({ kind: "system" } as never, "test", () => {
        const store = createMemoryStore({ stateRoot: root, audit: () => {} });
        const { version } = store.read("office", null);
        store.replace({
          scope: "office",
          scopeId: null,
          text: "- a line",
          expectedVersion: version,
        });
      }),
  },
  {
    name: "the member OS users",
    files: ["member-os-uid-ties.json", "member-os-users.json"],
    write: () => recordMemberOsUser(USER, { name: "sync-row", uid: 65001 }),
  },
  {
    name: "a Telegram bot",
    files: ["bot.json"],
    write: () =>
      writeBot(root, USER, {
        id: "1",
        username: "b",
        name: "b",
        token: "t",
        addedAt: 1,
      }),
  },
  {
    name: "the Telegram routes",
    files: ["routes.json"],
    write: () => writeTelegramRoutes(root, USER, []),
  },
  {
    name: "the Telegram offset",
    files: ["offset.json"],
    write: () => writeOffset(root, USER, 7),
  },
  {
    name: "the Telegram message ids",
    files: ["seen.json"],
    write: () => openSeenRing(root, USER).add("m1"),
  },
  {
    name: "the Telegram chats",
    files: ["chats.json"],
    write: () =>
      rememberChatSeen(root, USER, {
        chat: "1",
        type: "group",
        title: "T",
        lastAt: 1,
      }),
  },
  {
    name: "a Discord file",
    files: ["bots.json"],
    write: () => writeBots(root, USER, []),
  },
  {
    name: "the WhatsApp link",
    files: ["link.json"],
    write: () => writeLink(root, USER, { phone: "1", linkedAt: 1 }),
  },
  {
    name: "the WhatsApp chat times",
    files: ["chat-times.json"],
    write: () => {
      ensureMemberDir(root, USER);
      writeChatTimes(root, USER, new Map([["c", 1]]));
    },
  },
  {
    name: "the WhatsApp routes",
    files: ["routes.json"],
    write: () => writeWhatsAppRoutes(root, USER, { phone: null, routes: [] }),
  },
  {
    name: "a WhatsApp chat",
    files: ["15550100@s.whatsapp.net.json"],
    write: () => {
      ensureMemberDir(root, USER);
      openChatLog(root, USER, "15550100@s.whatsapp.net").append({
        id: "m1",
        ts: 1,
        from: "a",
        fromMe: false,
        text: "hi",
      });
    },
  },
  {
    name: "the posted messages",
    files: ["t_1a2b.json"],
    write: () =>
      createPostedStore({
        app: "test",
        dir: () => root,
        hasRoute: () => true,
      }).add(USER, {
        routeId: "t_1a2b",
        agentId: "a",
        botId: "1",
        place: "1",
        ids: ["1"],
        text: "hi",
        at: 1,
      }),
  },
  {
    name: "the state of an office move",
    files: ["office-move.json"],
    write: () =>
      mintMoveCode(root, {
        origin: "https://office.example.com",
        by: "a",
        now: new Date(1_000),
      }),
  },
  {
    name: "the swap record of an office move",
    files: ["swap.json"],
    write: () => writeMoveInSwapFile(root, { inputs: {} as never, ops: null }),
  },
  {
    name: "the outside folders of an office move",
    files: ["outside.json"],
    write: () => writeMoveInOutside(root, { staged: ["/a"], created: [] }),
  },
  {
    name: "the unit record of an office move",
    files: ["move-units.json"],
    write: () => writeUnitsRecord(root, []),
  },
  {
    name: "the member unit record of an office move",
    files: ["move-member-units.json"],
    write: () => writeMemberUnitsRecord(root, []),
  },
  {
    name: "the pause of a copied office",
    files: ["copy-setup.json", "cronjobs.json"],
    write: () => {
      fs.mkdirSync(join(root, "cronjobs"));
      fs.writeFileSync(
        join(root, "cronjobs", "cronjobs.json"),
        JSON.stringify([{ id: "j1", name: "J", enabled: true }]),
      );
      pauseCopiedOffice({
        stateRoot: root,
        setup: { secrets: [] } as never,
        now: new Date(1_000),
      });
    },
  },
  {
    name: "the member's Codex hooks and config",
    files: ["hooks.json", "config.toml"],
    write: () => configureCodexHooks(root, "/opt/hook", "hash"),
  },
];

describe("a state file is synced before it takes the place of the old one", () => {
  afterEach(() => {
    reloadMemberOsUsers();
    forgetMemberOsUser(USER);
  });
  for (const w of WRITERS)
    it(w.name, async () => {
      expect(await published(w.write)).toEqual(saved(...w.files));
    });
});

describe("a sync that fails", () => {
  it("keeps the old file and reaches the caller", () => {
    const path = join(root, "state.json");
    atomicWriteFileSync(path, "old");
    const spy = spyOn(fs, "fsyncSync").mockImplementation(() => {
      throw Object.assign(new Error("EIO: i/o error, fsync"), { code: "EIO" });
    });
    try {
      expect(() => atomicWriteFileSync(path, "new")).toThrow("EIO");
    } finally {
      spy.mockRestore();
    }
    expect(read(path)).toBe("old");
    // The next write goes through the leftover temp file.
    atomicWriteFileSync(path, "newer");
    expect(read(path)).toBe("newer");
  });
});
