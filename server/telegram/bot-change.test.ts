// A member changes their bot while the old bot's loop still holds a batch (task
// 7826d9bd): another bot, the same bot with a new token, or a disconnect. The
// new bot must hear every message, once.
//
// Seam: the real supervisor, poll loop, inbound path and store files. The fakes
// are Telegram's server, the timers and the agent.

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import {
  TelegramApiError,
  type TelegramApi,
  type TelegramUpdate,
} from "./api.ts";
import {
  readBot,
  readOffset,
  readRoutes,
  telegramMemberDir,
  writeOffset,
  writeRoutes,
} from "./store.ts";
import {
  createTelegramSupervisor,
  type TelegramSupervisorDeps,
} from "./supervisor.ts";
import type { TelegramRoute } from "../../shared/telegram.ts";

const roots: string[] = [];
afterEach(() => {
  for (const dir of roots.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

// Two tokens of bot 111, one of bot 222.
const A = "111:first-token";
const A_NEW = "111:second-token";
const B = "222:other-token";
const botOf = (token: string) => Number(token.split(":")[0]);

const ANN = { id: 55, type: "private" as const, first_name: "Ann" };
const BASIC = { id: -77, type: "group" as const, title: "Basic" };
const SUPER = {
  id: -1001234567890,
  type: "supergroup" as const,
  title: "Super",
};
type Chat = typeof ANN | typeof BASIC | typeof SUPER;

// Update ids are per bot. Bot 111 is far ahead of bot 222.
const A_FIRST = 900_000_000;
const B_FIRST = 400;

function say(
  updateId: number,
  messageId: number,
  text: string,
  over: { chat?: Chat; file?: true } = {},
): TelegramUpdate {
  return {
    update_id: updateId,
    message: {
      message_id: messageId,
      date: 1,
      chat: over.chat ?? ANN,
      from: { id: 7, is_bot: false, first_name: "Ann" },
      ...(over.file
        ? {
            caption: text,
            document: { file_id: `f${messageId}`, file_name: "a.pdf" },
          }
        : { text }),
    },
  };
}

const flush = async () => {
  for (let i = 0; i < 20; i += 1) await new Promise((r) => setImmediate(r));
};

// Telegram's server: the updates that wait for each bot, and one open long poll
// per bot. A poll with a higher offset confirms the older updates, and Telegram
// forgets them; a second poll of one bot ends the first with a 409.
function telegram() {
  interface Poll {
    offset: number;
    answer(updates: TelegramUpdate[]): void;
    refuse(error: unknown): void;
  }
  const waiting = new Map<number, TelegramUpdate[]>();
  const open = new Map<number, Poll>();
  const revoked = new Set<string>();
  const polls: { bot: number; offset: number }[] = [];
  const downloads: { token: string; finish(): void }[] = [];

  function answer(bot: number): void {
    const poll = open.get(bot);
    const ready = (waiting.get(bot) ?? []).filter(
      (u) => u.update_id >= (poll?.offset ?? 0),
    );
    if (!poll || ready.length === 0) return;
    open.delete(bot);
    poll.answer(ready);
  }
  function check(token: string): void {
    if (revoked.has(token))
      throw new TelegramApiError("unauthorized", "Unauthorized");
  }

  return {
    polls,
    downloads,
    waiting: (bot: number) => waiting.get(bot) ?? [],
    revoke: (token: string) => revoked.add(token),
    arrive(bot: number, ...updates: TelegramUpdate[]): void {
      waiting.set(bot, [...(waiting.get(bot) ?? []), ...updates]);
      answer(bot);
    },
    // 25 seconds pass with nothing new: the open poll answers an empty list.
    quiet(bot: number): void {
      const poll = open.get(bot);
      open.delete(bot);
      poll?.answer([]);
    },
    api: (token: string) => {
      const bot = botOf(token);
      return {
        getMe: async () => {
          check(token);
          return {
            id: bot,
            is_bot: true,
            first_name: "Bot",
            username: `bot${bot}`,
          };
        },
        getUpdates: async (
          offset: number,
          _seconds: number,
          signal: AbortSignal,
        ) => {
          check(token);
          polls.push({ bot, offset });
          waiting.set(
            bot,
            (waiting.get(bot) ?? []).filter((u) => u.update_id >= offset),
          );
          open.get(bot)?.refuse(new TelegramApiError("conflict", "Conflict"));
          return await new Promise<TelegramUpdate[]>((resolve, reject) => {
            const poll = { offset, answer: resolve, refuse: reject };
            open.set(bot, poll);
            signal.addEventListener("abort", () => {
              if (open.get(bot) === poll) open.delete(bot);
              reject(new TelegramApiError("network", "aborted"));
            });
            answer(bot);
          });
        },
        getFile: async (id: string) => {
          check(token);
          return { file_id: id, file_path: `documents/${id}` };
        },
        // Ends when the test says so; a revoked token gives a 401 then.
        downloadFile: () => {
          check(token);
          return new Promise<Uint8Array>((resolve, reject) =>
            downloads.push({
              token,
              finish: () => {
                try {
                  check(token);
                  resolve(new Uint8Array([7]));
                } catch (error) {
                  reject(error);
                }
              },
            }),
          );
        },
      } as unknown as TelegramApi;
    },
  };
}

function office() {
  const net = telegram();
  const stateRoot = mkdtempSync(join(tmpdir(), "isomux-telegram-change-"));
  roots.push(stateRoot);
  let timers: { run: () => void; ms: number }[] = [];
  // What the agent got: each message's text, with "+file" when its file came.
  const heard: string[] = [];
  const cards: { bot: string | null; state: string }[] = [];
  const supervisor = createTelegramSupervisor({
    stateRoot,
    paused: () => false,
    clock: {
      now: () => 1000,
      setTimeout: (run: () => void, ms: number) => {
        const timer = { run, ms };
        timers.push(timer);
        return timer;
      },
      clearTimeout: (timer: unknown) => {
        timers = timers.filter((t) => t !== timer);
      },
    },
    api: net.api,
    routes: (userId: string) => readRoutes(stateRoot, userId),
    check: () => null,
    deliver: (
      _userId: string,
      _route: TelegramRoute,
      block: string,
      files: unknown[],
    ) => {
      const line = block.split("\n").at(-2) ?? "";
      for (const m of (JSON.parse(line) as { messages: { text: string }[] })
        .messages)
        heard.push(m.text + (files.length > 0 ? "+file" : ""));
      return true;
    },
    saveFile: (_agentId: string, name: string) => ({
      filename: name,
      originalName: name,
      mediaType: "application/pdf",
      size: 1,
    }),
    moveChat: () => {},
    emitStatus: (
      _userId: string,
      bot: { id: string; status: { state: string } } | null,
    ) =>
      cards.push({ bot: bot?.id ?? null, state: bot?.status.state ?? "none" }),
    onError: () => {},
    now: () => 1,
  } satisfies TelegramSupervisorDeps);

  // Runs every timer up to `most` ms until none is left, a few rounds.
  async function run(most: number): Promise<void> {
    await flush();
    for (let round = 0; round < 10; round += 1) {
      const due = timers.filter((t) => t.ms <= most);
      if (due.length === 0) return;
      timers = timers.filter((t) => t.ms > most);
      for (const timer of due) timer.run();
      await flush();
    }
  }
  const settle = () => run(0);

  return {
    net,
    stateRoot,
    supervisor,
    heard,
    cards,
    settle,
    // Every retry wait passes too.
    later: () => run(Infinity),
    // Routes go with a disconnect: the member routes the chats again.
    route: () =>
      writeRoutes(
        stateRoot,
        "m",
        [ANN, BASIC, SUPER].map((chat, i) => ({
          id: `t_${i}`,
          chat: String(chat.id),
          name: `Chat ${i}`,
          agentId: "a1",
          createdAt: 1,
          replyMode: "ask" as const,
        })),
      ),
    async connect(token: string) {
      await supervisor.connect("m", token);
      await settle();
    },
    // The oldest open download (or the newest) ends.
    async download(which: "oldest" | "newest" = "oldest") {
      const next =
        which === "oldest" ? net.downloads.shift() : net.downloads.pop();
      if (!next) throw new Error("no download is open");
      next.finish();
      await settle();
    },
    // Every download ends, also one that starts meanwhile.
    async downloads() {
      while (net.downloads.length > 0) await this.download();
    },
  };
}

// Bot 111 is connected and routed, and its loop holds `batch`, whose first
// message has a file that still downloads.
async function busyOffice(batch: TelegramUpdate[]) {
  const o = office();
  await o.connect(A);
  o.route();
  o.net.arrive(botOf(A), ...batch);
  await o.settle();
  expect(o.net.downloads.length).toBe(1);
  return o;
}

describe("telegram: another bot is connected", () => {
  test("while the old bot's file downloads: the old batch is still handed over, and the new bot hears its messages from the first one", async () => {
    const o = await busyOffice([
      say(A_FIRST, 1, "old 1", { file: true }),
      say(A_FIRST + 1, 2, "old 2"),
    ]);
    await o.connect(B);
    o.cards.length = 0;
    await o.download();
    expect(o.heard).toEqual(["old 1+file", "old 2"]);

    // The next poll of the new bot reads the stored position.
    o.net.quiet(botOf(B));
    await o.settle();
    o.net.arrive(botOf(B), say(B_FIRST, 9, "new 1"));
    await o.later();
    expect(o.heard).toEqual(["old 1+file", "old 2", "new 1"]);
    expect(o.net.waiting(botOf(B))).toEqual([]);
    expect(readOffset(o.stateRoot, "m")).toBe(B_FIRST + 1);

    // The card speaks of the new bot only, and the old loop polls no more.
    expect(o.cards.filter((c) => c.bot !== "222")).toEqual([]);
    expect(o.supervisor.status("m")?.status.state).toBe("connected");
    expect(o.net.polls.filter((p) => p.bot === botOf(A)).length).toBe(1);
  });

  // Telegram numbers the messages of a private chat and of a basic group for
  // each bot apart, so the new bot's first ids repeat the old one's.
  for (const [name, chat] of [
    ["a private chat", ANN],
    ["a basic group", BASIC],
  ] as const)
    test(`${name}: the new bot's messages are heard also when their ids repeat the old bot's`, async () => {
      const o = office();
      await o.connect(A);
      o.route();
      o.net.arrive(
        botOf(A),
        say(A_FIRST, 1, "old 1", { chat }),
        say(A_FIRST + 1, 2, "old 2", { chat }),
      );
      await o.settle();
      await o.connect(B);
      o.net.arrive(
        botOf(B),
        say(B_FIRST, 1, "new 1", { chat }),
        say(B_FIRST + 1, 2, "new 2", { chat }),
        say(B_FIRST + 2, 3, "new 3", { chat }),
      );
      await o.settle();
      expect(o.heard).toEqual(["old 1", "old 2", "new 1", "new 2", "new 3"]);
    });

  // A supergroup has one numbering for everybody: with both bots in it, each
  // gets its own copy of one message, with one message id.
  test("a supergroup that holds both bots: the new bot's copy of a message the old one handed over is not heard again", async () => {
    const o = office();
    await o.connect(A);
    o.route();
    o.net.arrive(botOf(A), say(A_FIRST, 1, "one", { chat: SUPER }));
    o.net.arrive(
      botOf(B),
      say(B_FIRST, 1, "one", { chat: SUPER }),
      say(B_FIRST + 1, 2, "two", { chat: SUPER }),
    );
    await o.settle();
    await o.connect(B);
    expect(o.heard).toEqual(["one", "two"]);
  });

  test("a supergroup that holds both bots, and both copies download at once: heard once", async () => {
    const o = await busyOffice([
      say(A_FIRST, 1, "one", { chat: SUPER, file: true }),
    ]);
    o.net.arrive(
      botOf(B),
      say(B_FIRST, 1, "one", { chat: SUPER, file: true }),
      say(B_FIRST + 1, 2, "two", { chat: SUPER }),
    );
    await o.connect(B);
    expect(o.net.downloads.length).toBe(2);
    await o.downloads();
    expect(o.heard).toEqual(["one+file", "two"]);
  });

  test("bot.json does not parse: the position of the bot it named is not used", async () => {
    const o = office();
    mkdirSync(telegramMemberDir(o.stateRoot, "m"), { recursive: true });
    writeFileSync(join(telegramMemberDir(o.stateRoot, "m"), "bot.json"), "{");
    writeOffset(o.stateRoot, "m", A_FIRST);
    o.route();
    o.net.arrive(botOf(B), say(B_FIRST, 1, "new 1"));
    await o.connect(B);
    expect(o.heard).toEqual(["new 1"]);
  });
});

describe("telegram: the same bot is connected again", () => {
  const FILES = [
    say(A_FIRST, 1, "one", { file: true }),
    say(A_FIRST + 1, 2, "two", { file: true }),
    say(A_FIRST + 2, 3, "three"),
  ];

  // The usual reason is a new token. The old one is refused from then on, so
  // only the new loop can fetch the files.
  test("with a new token, the old one revoked, while a file downloads: each message is heard once, in order, with its file", async () => {
    const o = await busyOffice(FILES);
    o.net.revoke(A);
    await o.connect(A_NEW);
    await o.downloads();
    await o.later();
    expect(o.heard).toEqual(["one+file", "two+file", "three"]);
    expect(o.net.waiting(botOf(A))).toEqual([]);
    expect(o.supervisor.status("m")?.status.state).toBe("connected");
  });

  for (const first of ["oldest", "newest"] as const)
    test(`the ${first} loop's download ends first: each message is heard once, in order`, async () => {
      const o = await busyOffice(FILES);
      await o.connect(A);
      expect(o.net.downloads.length).toBe(2);
      await o.download(first);
      await o.downloads();
      await o.later();
      expect(o.heard).toEqual(["one+file", "two+file", "three"]);
      expect(o.supervisor.status("m")?.status.state).toBe("connected");
    });

  for (const first of ["oldest", "newest"] as const) {
    test(`another bot, then the first bot again, the ${first} download ends first: heard once`, async () => {
      const o = await busyOffice(FILES);
      await o.connect(B);
      await o.connect(A);
      expect(o.net.downloads.length).toBe(2);
      await o.download(first);
      await o.downloads();
      await o.later();
      expect(o.heard).toEqual(["one+file", "two+file", "three"]);
    });

    test(`the same bot again, then another bot, the ${first} download ends first: heard once`, async () => {
      const o = await busyOffice([say(A_FIRST, 1, "one", { file: true })]);
      await o.connect(A);
      expect(o.net.downloads.length).toBe(2);
      await o.connect(B);
      await o.download(first);
      await o.downloads();
      o.net.arrive(botOf(B), say(B_FIRST, 1, "new 1"));
      await o.later();
      expect(o.heard).toEqual(["one+file", "new 1"]);
    });
  }
});

describe("telegram: the bot is disconnected while a file downloads", () => {
  const BATCH = [
    say(A_FIRST, 1, "old 1", { file: true }),
    say(A_FIRST + 1, 2, "old 2"),
  ];

  test("nothing more is handed over, the member's folder does not come back, and the bot is not polled again", async () => {
    const o = await busyOffice(BATCH);
    o.supervisor.disconnect("m");
    const polls = o.net.polls.length;
    await o.download();
    await o.later();
    expect(o.heard).toEqual([]);
    expect(existsSync(telegramMemberDir(o.stateRoot, "m"))).toBe(false);
    expect(o.net.polls.length).toBe(polls);
    expect(o.supervisor.status("m")).toBeNull();
  });

  // The routes are there again, so only the loop's own end can stop it.
  test("another bot is connected and routed before the download ends: the new bot is heard from its first message, the old batch is not", async () => {
    const o = await busyOffice(BATCH);
    o.supervisor.disconnect("m");
    await o.connect(B);
    o.route();
    await o.download();
    o.net.quiet(botOf(B));
    await o.settle();
    o.net.arrive(botOf(B), say(B_FIRST, 1, "new 1"));
    await o.later();
    expect(o.heard).toEqual(["new 1"]);
    expect(o.supervisor.status("m")?.status.state).toBe("connected");
  });

  test("the same bot is connected again after the download: the old loop does not poll into the new one", async () => {
    const o = await busyOffice(BATCH);
    o.supervisor.disconnect("m");
    await o.download();
    await o.connect(A);
    await o.later();
    expect(o.supervisor.status("m")?.status.state).toBe("connected");
    o.route();
    o.net.arrive(botOf(A), say(A_FIRST + 2, 3, "again"));
    await o.settle();
    expect(o.heard).toEqual(["again"]);
  });
});

// The agent has the message by then, so a second hand-over would repeat it.
test("telegram: the position cannot be saved after a hand-over: the loop asks for the batch again and saves it when it can, and the message is heard once", async () => {
  const o = office();
  await o.connect(A);
  o.route();
  const blocked = join(
    telegramMemberDir(o.stateRoot, "m"),
    `offset.json.${process.pid}.tmp`,
  );
  mkdirSync(blocked);
  o.net.arrive(botOf(A), say(A_FIRST, 1, "one"));
  await o.settle();
  expect(o.heard).toEqual(["one"]);
  expect(readOffset(o.stateRoot, "m")).toBe(0);

  rmSync(blocked, { recursive: true });
  await o.later();
  expect(readOffset(o.stateRoot, "m")).toBe(A_FIRST + 1);
  expect(o.net.waiting(botOf(A))).toEqual([]);
  o.net.arrive(botOf(A), say(A_FIRST + 1, 2, "two"));
  await o.settle();
  expect(o.heard).toEqual(["one", "two"]);
});

describe("telegram: a connect that cannot be saved", () => {
  // The position goes first: a stop between the two writes must never leave
  // the new bot with the old one's position.
  for (const file of ["offset.json", "bot.json"])
    test(`${file} cannot be written: the connect fails, the old bot goes on, and a second connect works`, async () => {
      const o = office();
      await o.connect(A);
      o.route();
      o.net.arrive(botOf(A), say(A_FIRST, 1, "old 1"));
      await o.settle();

      // A folder at the path of the temporary file, as a full disk would do.
      const blocked = join(
        telegramMemberDir(o.stateRoot, "m"),
        `${file}.${process.pid}.tmp`,
      );
      mkdirSync(blocked);
      let failed = false;
      await o.supervisor.connect("m", B).catch(() => (failed = true));
      rmSync(blocked, { recursive: true });
      await o.settle();
      expect(failed).toBe(true);
      expect(readBot(o.stateRoot, "m")?.id).toBe("111");
      expect(o.supervisor.status("m")).toMatchObject({
        id: "111",
        status: { state: "connected" },
      });
      o.net.arrive(botOf(A), say(A_FIRST + 1, 2, "old 2"));
      await o.settle();
      expect(o.heard).toEqual(["old 1", "old 2"]);

      await o.connect(B);
      o.net.arrive(botOf(B), say(B_FIRST, 1, "new 1"));
      await o.settle();
      expect(o.heard).toEqual(["old 1", "old 2", "new 1"]);
    });
});

test("telegram: a shutdown waits for a replaced loop that still hands its batch over", async () => {
  const o = await busyOffice([
    say(A_FIRST, 1, "old 1", { file: true }),
    say(A_FIRST + 1, 2, "old 2"),
  ]);
  await o.connect(B);
  let ended = false;
  const shutdown = o.supervisor.shutdown().then(() => (ended = true));
  await o.settle();
  expect(ended).toBe(false);
  await o.download();
  await shutdown;
  expect(o.heard).toEqual(["old 1+file", "old 2"]);
  expect(readOffset(o.stateRoot, "m")).toBe(0);
});
