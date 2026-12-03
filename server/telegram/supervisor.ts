// The supervisor: one bot per member, one poll loop per bot.
//
// Telegram needs no child process and no QR handshake, so this is much smaller
// than the Discord or WhatsApp supervisors: it keeps the token, starts and
// stops the loop, routes what arrives, and reports a status the Integrations
// card can show. A refused token or a second poller ends the loop for good and
// the status says why, instead of restarting into the same refusal.
//
// A chat is only ever reached through its row: the inbound path asks the
// supervisor for the member's row of that chat, so a group the bot was added
// to later reaches no agent until the member routes it.

import type { TelegramApi, TelegramUpdate } from "./api.ts";
import { createTelegramApi } from "./api.ts";
import {
  createTelegramInbound,
  type TelegramInbound,
} from "./inbound.ts";
import {
  createTelegramPollLoop,
  type TelegramPollLoop,
} from "./transport.ts";
import type { TelegramClock } from "./transport.ts";
import {
  listBotMembers,
  openSeenRing,
  readBot,
  readOffset,
  removeBot,
  saveAttachment,
  telegramMemberDir,
  writeBot,
  writeOffset,
  type StoredTelegramBot,
} from "./store.ts";
import {
  type TelegramBot,
  type TelegramBotReason,
  type TelegramBotStatus,
  type TelegramChatSeen,
  type TelegramRoute,
} from "../../shared/telegram.ts";
import { extname } from "path";

export interface TelegramSupervisorDeps {
  stateRoot: string;
  clock: TelegramClock;
  // The API client for a token; the tests pass one bound to a fake fetch.
  api?: (token: string) => TelegramApi;
  // Queues a text to the row's agent; false when the agent refused it.
  deliver(userId: string, route: TelegramRoute, text: string): boolean;
  // The member's live rows, read from the store by the routes module.
  routes(userId: string): TelegramRoute[];
  // Records a seen chat for the Integrations card.
  rememberChat(userId: string, chat: TelegramChatSeen): void;
  // The offer behind a button, when this office placed it.
  resolveTap?(userId: string, data: string): { prompt: string; option: string } | null;
  // The member's bot as it now stands, for the live event stream. Null means
  // there is no bot any more.
  emitStatus?(userId: string, bot: TelegramBot | null): void;
  onError?(userId: string, error: unknown): void;
  now(): number;
}

interface MemberRuntime {
  bot: StoredTelegramBot;
  api: TelegramApi;
  loop: TelegramPollLoop;
  status: TelegramBotStatus;
}

export interface TelegramSupervisor {
  // Start a loop for every member with a stored bot.
  boot(): void;
  status(userId: string): TelegramBot | null;
  // Validates the token with getMe, stores it, and starts the loop.
  connect(userId: string, token: string): Promise<TelegramBot>;
  disconnect(userId: string): void;
  // The member edited their rows: nothing to restart, the loop reads them.
  setRoutes(userId: string): void;
  chatsSeen(userId: string): TelegramChatSeen[];
  // Sends one message to a routed chat, with the row's prefix.
  send(userId: string, route: TelegramRoute, text: string, keyboard?: { inline_keyboard: { text: string; callback_data: string }[][] }): Promise<{ messageId: number }>;
  shutdown(): Promise<void>;
}

export function createTelegramSupervisor(
  deps: TelegramSupervisorDeps,
): TelegramSupervisor {
  const runtimes = new Map<string, MemberRuntime>();
  const chats = new Map<string, TelegramChatSeen[]>();
  const apiFor = deps.api ?? ((token: string) => createTelegramApi(token));

  function botView(member: MemberRuntime): TelegramBot {
    return {
      id: member.bot.id,
      username: member.bot.username,
      name: member.bot.name,
      addedAt: member.bot.addedAt,
      status: member.status,
    };
  }

  function emit(userId: string, member: MemberRuntime | null): void {
    deps.emitStatus?.(userId, member ? botView(member) : null);
  }

  function routeOf(userId: string, chat: string): TelegramRoute | null {
    const row = deps.routes(userId).find((r) => r.chat === chat) ?? null;
    return row && !row.dead ? row : null;
  }

  function start(userId: string, bot: StoredTelegramBot): MemberRuntime {
    const api = apiFor(bot.token);
    const seen = openSeenRing(deps.stateRoot, userId);
    const inbound: TelegramInbound = createTelegramInbound({
      route: (chat) => routeOf(userId, chat),
      seen,
      deliver: (route, text) => deps.deliver(userId, route, text),
      rememberChat: (chat) => {
        const list = chats.get(userId) ?? [];
        const next = list.filter((row) => row.chat !== chat.chat);
        next.unshift(chat);
        chats.set(userId, next.slice(0, 50));
        deps.rememberChat(userId, chat);
      },
      answerTap: (callbackId, text) =>
        api.answerCallbackQuery(callbackId, text),
      resolveTap: (data) => deps.resolveTap?.(userId, data) ?? null,
      saveAttachment: async (fileId, name) => {
        const file = await api.getFile(fileId);
        if (!file.file_path) return null;
        const bytes = await api.downloadFile(file.file_path);
        return saveAttachment(
          deps.stateRoot,
          userId,
          fileId,
          extname(name || file.file_path) || ".bin",
          bytes,
        );
      },
      now: () => deps.now(),
    });

    const member: MemberRuntime = {
      bot,
      api,
      status: { state: "connecting" },
      loop: createTelegramPollLoop({
        clock: deps.clock,
        poll: (offset, seconds, signal) =>
          api.getUpdates(offset, seconds, signal),
        deliver: async (updates: readonly TelegramUpdate[]) => {
          await inbound.handle(updates);
        },
        readOffset: () => readOffset(deps.stateRoot, userId),
        writeOffset: (offset) => writeOffset(deps.stateRoot, userId, offset),
        onStatus: (state, reason) => {
          member.status =
            state === "connected"
              ? { state: "connected" }
              : { state: "dead", reason: (reason as TelegramBotReason) ?? "crash_loop" };
          emit(userId, member);
        },
        onError: (error) => deps.onError?.(userId, error),
      }),
    };
    runtimes.set(userId, member);
    member.loop.start();
    return member;
  }

  return {
    boot() {
      for (const userId of listBotMembers(deps.stateRoot)) {
        const bot = readBot(deps.stateRoot, userId);
        if (bot) start(userId, bot);
      }
    },

    status(userId) {
      const member = runtimes.get(userId);
      if (member) return botView(member);
      const bot = readBot(deps.stateRoot, userId);
      return bot
        ? {
            id: bot.id,
            username: bot.username,
            name: bot.name,
            addedAt: bot.addedAt,
            status: { state: "dead", reason: "crash_loop" },
          }
        : null;
    },

    async connect(userId, token) {
      const api = apiFor(token);
      const me = await api.getMe();
      const bot: StoredTelegramBot = {
        id: String(me.id),
        username: me.username ?? me.first_name,
        name: me.first_name,
        token,
        addedAt: deps.now(),
      };
      const existing = runtimes.get(userId);
      if (existing) {
        existing.loop.stop();
        runtimes.delete(userId);
      }
      writeBot(deps.stateRoot, userId, bot);
      start(userId, bot);
      return botView(runtimes.get(userId)!);
    },

    disconnect(userId) {
      const member = runtimes.get(userId);
      if (member) {
        member.loop.stop();
        runtimes.delete(userId);
      }
      removeBot(deps.stateRoot, userId);
      emit(userId, null);
    },

    setRoutes() {
      // The inbound path reads the rows on every update, so a route change
      // needs no restart and no allowlist push.
    },

    chatsSeen(userId) {
      return chats.get(userId) ?? [];
    },

    async send(userId, route, text, keyboard) {
      const member = runtimes.get(userId);
      const api = member?.api ?? (() => {
        const bot = readBot(deps.stateRoot, userId);
        return bot ? apiFor(bot.token) : null;
      })();
      if (!api) throw new Error("telegram bot is not connected");
      const prefix = route.prefix ? `${route.prefix}\n` : "";
      return api.sendMessage({
        chat: route.chat,
        text: `${prefix}${text}`.slice(0, 4_000),
        keyboard,
        disablePreview: true,
      });
    },

    async shutdown() {
      for (const member of runtimes.values()) member.loop.stop();
      await Promise.all(
        [...runtimes.values()].map((member) => member.loop.settled()),
      );
      runtimes.clear();
    },
  };
}

export { telegramMemberDir };
