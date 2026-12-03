// The supervisor: one loop per stored bot, a refused token that stays refused,
// and a chat that reaches an agent only through its row.

import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import {
  createTelegramSupervisor,
  type TelegramSupervisorDeps,
} from "./supervisor.ts";
import { readBot, readRoutes, writeBot, writeRoutes } from "./store.ts";
import {
  TelegramApiError,
  type TelegramApi,
  type TelegramUpdate,
} from "./api.ts";
import type { TelegramRoute } from "../../shared/telegram.ts";

const roots: string[] = [];
function root(): string {
  const dir = mkdtempSync(join(tmpdir(), "isomux-telegram-"));
  roots.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const ROUTE: TelegramRoute = {
  id: "r1",
  chat: "783915467",
  name: "Dmitri",
  agentId: "agent-1",
  createdAt: 1,
};

function fakeApi(overrides: Partial<TelegramApi> = {}): TelegramApi {
  return {
    getMe: async () => ({
      id: 555,
      is_bot: true,
      first_name: "Office",
      username: "office_bot",
    }),
    getUpdates: async () => [],
    sendMessage: async () => ({ messageId: 1 }),
    answerCallbackQuery: async () => {},
    getFile: async () => ({ file_id: "f", file_path: "documents/f" }),
    downloadFile: async () => new Uint8Array(),
    ...overrides,
  };
}

function harness(api: TelegramApi) {
  const stateRoot = root();
  const delivered: { userId: string; text: string }[] = [];
  const statuses: string[] = [];
  const deps: TelegramSupervisorDeps = {
    stateRoot,
    clock: {
      now: () => 1_000,
      setTimeout: () => 0,
      clearTimeout: () => {},
    },
    api: () => api,
    deliver: (userId, _route, text) => {
      delivered.push({ userId, text });
      return true;
    },
    routes: () => [ROUTE],
    rememberChat: () => {},
    emitStatus: (userId, bot) =>
      statuses.push(`${userId}:${bot ? bot.status.state : "none"}`),
    now: () => 1_000,
  };
  return {
    stateRoot,
    supervisor: createTelegramSupervisor(deps),
    delivered,
    statuses,
  };
}

describe("createTelegramSupervisor", () => {
  test("connect validates the token, stores it and reports the bot", async () => {
    const { supervisor, stateRoot } = harness(fakeApi());
    const bot = await supervisor.connect("u1", "123:token");
    expect(bot.username).toBe("office_bot");
    expect(readBot(stateRoot, "u1")?.token).toBe("123:token");
    await supervisor.shutdown();
  });

  test("a refused token leaves no bot behind", async () => {
    const { supervisor, stateRoot } = harness(
      fakeApi({
        getMe: async () => {
          throw new TelegramApiError("unauthorized", "Unauthorized");
        },
      }),
    );
    await expect(supervisor.connect("u1", "bad")).rejects.toThrow();
    expect(readBot(stateRoot, "u1")).toBeNull();
    await supervisor.shutdown();
  });

  test("boot starts a loop for a stored bot", async () => {
    const stateRoot = root();
    writeBot(stateRoot, "u1", {
      id: "555",
      username: "office_bot",
      name: "Office",
      token: "123:token",
      addedAt: 1,
    });
    const delivered: string[] = [];
    const supervisor = createTelegramSupervisor({
      stateRoot,
      clock: { now: () => 0, setTimeout: () => 0, clearTimeout: () => {} },
      api: () =>
        fakeApi({
          getUpdates: async () => [
            {
              update_id: 1,
              message: {
                message_id: 1,
                date: 1,
                chat: { id: 783915467, type: "private" },
                from: { id: 1, is_bot: false, first_name: "Dmitri" },
                text: "hi",
              },
            } satisfies TelegramUpdate,
          ],
        }),
      deliver: (_userId, _route, text) => {
        delivered.push(text);
        return true;
      },
      routes: () => [ROUTE],
      rememberChat: () => {},
      now: () => 0,
    });
    supervisor.boot();
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
    expect(delivered[0]).toContain("hi");
    await supervisor.shutdown();
  });

  test("disconnect removes the token and stops reporting a bot", async () => {
    const { supervisor, stateRoot } = harness(fakeApi());
    await supervisor.connect("u1", "123:token");
    supervisor.disconnect("u1");
    expect(readBot(stateRoot, "u1")).toBeNull();
    expect(supervisor.status("u1")).toBeNull();
    await supervisor.shutdown();
  });

  test("send uses the row's prefix", async () => {
    const sent: string[] = [];
    const { supervisor } = harness(
      fakeApi({
        sendMessage: async ({ text }) => {
          sent.push(text);
          return { messageId: 9 };
        },
      }),
    );
    await supervisor.connect("u1", "123:token");
    await supervisor.send("u1", { ...ROUTE, prefix: "Office" }, "done");
    expect(sent[0]).toBe("Office\ndone");
    await supervisor.shutdown();
  });
});

// A stored row must survive a round trip; the supervisor reads it per update.
test("routes are read from the member's file", () => {
  const stateRoot = root();
  writeRoutes(stateRoot, "u1", [ROUTE]);
  expect(readRoutes(stateRoot, "u1")).toEqual([ROUTE]);
});
