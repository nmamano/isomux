// The supervisor: one bot per member, one poll loop per bot.
//
// Telegram needs no child process and no QR handshake, so this is much smaller
// than the Discord or WhatsApp supervisors: it keeps the token, starts and
// stops the loop, routes what arrives, and reports a status the Integrations
// card can show. A refused token or a second poller ends the loop for good and
// the status says why, instead of restarting into the same refusal.
//
// A chat is only ever reached through its route: the inbound path asks for
// the member's route of that chat, so a group the bot was added to later
// reaches no agent until the member routes it. One bot belongs to one
// member: two pollers of one bot split its updates.
//
// A connect replaces the bot while the old loop may still hold a batch, for
// example during a download. The old loop hands that batch over when its bot
// is another one (Telegram gives it to nobody else), and leaves it to the new
// loop when the bot is the same. After a disconnect it hands nothing over.
//
// While company sign-in pauses the member, no loop runs and the offset stays,
// so Telegram gives the messages of the pause to the loop that starts after it.

import type { Attachment } from "../../shared/types.ts";
import type {
  TelegramApi,
  TelegramSendFile,
  TelegramSent,
  TelegramUpdate,
} from "./api.ts";
import { createTelegramApi } from "./api.ts";
import { buildTelegramBlock } from "./block.ts";
import { formatMessagingSenderPrefix } from "../../shared/identity.ts";
import type { IdRing } from "../whatsapp/routes-store.ts";
import type { InboundLog, MessageNote } from "../messaging/message-log.ts";
import { createTelegramInbound } from "./inbound.ts";
import { createTelegramPollLoop, type TelegramPollLoop } from "./transport.ts";
import type { TelegramClock } from "./transport.ts";
import {
  listBotMembers,
  openSeenRing,
  readBot,
  readChatsSeen,
  readOffset,
  moveChatSeen,
  rememberChatSeen,
  removeBot,
  writeBot,
  writeOffset,
  type StoredTelegramBot,
} from "./store.ts";
import {
  TELEGRAM_APP,
  type TelegramBot,
  type TelegramBotReason,
  type TelegramBotStatus,
  type TelegramChatSeen,
  type TelegramRoute,
  type TelegramRouteProblem,
} from "../../shared/telegram.ts";
import type { PolicyFailure } from "../policy/core.ts";
import { assertMemberOpen } from "../member-removal.ts";

// A connect as a telegram-bot request's save answers it (server/secret-
// requests.ts), with the route's codes (telegramConnectFailure).
export type TelegramConnectResult =
  | { ok: true; bot: TelegramBot }
  | { ok: false; status: 400 | 409; code: string; error: string };

// A connect refused because another member's bot has this bot id.
export class TelegramBotTakenError extends Error {
  readonly code = "bot_taken";
  constructor() {
    super("another member connected this bot");
    this.name = "TelegramBotTakenError";
  }
}

export interface TelegramSupervisorDeps {
  stateRoot: string;
  clock: TelegramClock;
  // The API client for a token; the tests pass one bound to a fake fetch.
  api?: (token: string) => TelegramApi;
  // The message log, bound to the member and the bot.
  log?(userId: string, botId: string): InboundLog<TelegramRoute>;
  // Queues a data block, with the files the message carried, to the route's
  // agent; false when the agent refused it. delivery: the bot, and the lines
  // for the message log.
  deliver(
    userId: string,
    route: TelegramRoute,
    text: string,
    attachments: Attachment[],
    delivery: { botId: string; notes: MessageNote[] },
  ): boolean;
  // The member's routes as stored, read by the routes module.
  routes(userId: string): TelegramRoute[];
  // The route's live check (sender.route): null when its agent may take a
  // message now. A problem marks the route dead; a failure of the policy
  // core marks nothing. Either one reads as no route.
  check(
    userId: string,
    route: TelegramRoute,
  ): TelegramRouteProblem | null | PolicyFailure;
  // Saves a file a chat sent in the agent's own files: the saved file, or
  // null when it could not be saved.
  saveFile(agentId: string, name: string, bytes: Uint8Array): Attachment | null;
  // A group became a supergroup: the member's route of chat `from` moves to
  // chat `to`.
  moveChat(userId: string, from: string, to: string): void;
  // Company sign-in paused this member, now.
  paused(userId: string): boolean;
  // The member's name for the block's head; the user id when absent.
  memberName?(userId: string): string;
  // The member's bot as it now stands, for the live event stream. Null means
  // there is no bot any more.
  emitStatus?(userId: string, bot: TelegramBot | null): void;
  onError?(userId: string, error: unknown): void;
  // A page to the member when the bot goes dead: one per dead state, with a
  // key per (member, bot, reason). A throw never ends the poll loop.
  pager?: TelegramPager;
  now(): number;
}

export interface TelegramPager {
  raise(userId: string, key: string, title: string, body: string): void;
}

interface MemberRuntime {
  bot: StoredTelegramBot;
  api: TelegramApi;
  loop: TelegramPollLoop;
  // `since` is added by setStatus alone: the first loss, until a poll answers
  // again. A new connect starts with none.
  status: TelegramBotStatus;
}

// What a member has from a connect or the boot to the disconnect; a connect
// of another bot keeps it.
interface MemberRecord {
  // One ring for every loop, so two loops never both deliver a message.
  seen: IdRing;
  current: MemberRuntime;
  // The current loop, and the replaced ones that still hold a batch.
  loops: Set<TelegramPollLoop>;
}

export interface TelegramSupervisor {
  // Start a loop for every member with a stored bot.
  boot(): void;
  status(userId: string): TelegramBot | null;
  // Validates the token with getMe, stores it, and starts the loop. Throws
  // MemberClosedError for a member who is being removed, and rejects when a
  // disconnect came meanwhile.
  connect(userId: string, token: string): Promise<TelegramBot>;
  disconnect(userId: string): void;
  // The member's pause begins: the loop ends and nothing is delivered or sent.
  // The bot, its routes and its position stay. resume starts it again.
  pause(userId: string): void;
  resume(userId: string): void;
  // Whether the member has a bot that may send now: stored, and its loop
  // not dead (a refused token or another poller).
  canSend(userId: string): boolean;
  // The chats the bot has seen, newest first, from the store.
  chatsSeen(userId: string): TelegramChatSeen[];
  // Sends one message to a routed chat, with the route's prefix; replyTo is
  // the message id it answers. With files, one sendFiles call: the text with
  // the prefix is the caption of the last file (task 7ba3ea5d).
  send(
    userId: string,
    route: TelegramRoute,
    text: string,
    replyTo?: string,
    files?: TelegramSendFile[],
  ): Promise<TelegramSent & { botId: string }>;
  // The member's bot as it is now, or null.
  botId(userId: string): string | null;
  // Edits a message that the bot `botId` sent, with the route's prefix; of
  // one with files, the caption. Rejects when that is not the bot now.
  edit(
    userId: string,
    botId: string,
    route: TelegramRoute,
    messageId: string,
    text: string,
    caption: boolean,
  ): Promise<void>;
  // Deletes messages that the bot `botId` sent to the route's chat.
  deleteMessages(
    userId: string,
    botId: string,
    route: TelegramRoute,
    messageIds: string[],
  ): Promise<void>;
  shutdown(): Promise<void>;
}

const INTEGRATIONS_HINT = "To connect it again, open Integrations › Messages.";

// The page body's first sentence per reason, for the bot `name`.
const DEAD_TEXT: Record<TelegramBotReason, (name: string) => string> = {
  token_refused: (name) => `Telegram refused the token of the bot ${name}.`,
  conflict: (name) => `Another program reads the messages of the bot ${name}.`,
  crash_loop: (name) => `The connection of the bot ${name} kept failing.`,
};

export function createTelegramSupervisor(
  deps: TelegramSupervisorDeps,
): TelegramSupervisor {
  const records = new Map<string, MemberRecord>();
  let shuttingDown = false;
  // The members whose bridge does not run: from the boot, then from pause and
  // resume alone. What acts for a member asks isPaused, which is also right
  // before pause is called.
  const paused = new Set<string>();
  const isPaused = (userId: string) =>
    paused.has(userId) || deps.paused(userId);
  // Bumped by disconnect: a connect that waits for getMe stops.
  const disconnects = new Map<string, number>();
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

  // A state that is the same as now changes nothing. Each new dead state
  // raises one page.
  function setStatus(
    userId: string,
    member: MemberRuntime,
    next: TelegramBotStatus,
  ): void {
    const was = member.status;
    const reasonOf = (s: TelegramBotStatus) =>
      s.state === "dead" ? s.reason : undefined;
    if (was.state === next.state && reasonOf(was) === reasonOf(next)) return;
    const since = was.state === "connected" ? deps.clock.now() : was.since;
    member.status =
      next.state === "connected" || since === undefined
        ? next
        : { ...next, since };
    emit(userId, member);
    if (next.state === "dead") page(userId, member, next.reason);
  }

  function page(
    userId: string,
    { bot }: MemberRuntime,
    reason: TelegramBotReason,
  ): void {
    try {
      deps.pager?.raise(
        userId,
        `telegram:${userId}:${bot.id}:${reason}`,
        "Telegram bot stopped",
        `${DEAD_TEXT[reason](JSON.stringify(bot.name))} ${INTEGRATIONS_HINT}`,
      );
    } catch {
      console.error("[telegram] a Telegram page was not raised");
    }
  }

  // The live route of a chat: not marked dead, and its check passes now.
  function routeOf(userId: string, chat: string): TelegramRoute | null {
    const row = deps.routes(userId).find((r) => r.chat === chat) ?? null;
    return row && !row.dead && deps.check(userId, row) === null ? row : null;
  }

  // The member's bot now and its API; throws when there is none to send with.
  function liveApi(userId: string): { api: TelegramApi; botId: string } {
    const member = isPaused(userId) ? undefined : records.get(userId)?.current;
    if (member) return { api: member.api, botId: member.bot.id };
    const bot = isPaused(userId) ? null : readBot(deps.stateRoot, userId);
    if (!bot) throw new Error("telegram bot is not connected");
    return { api: apiFor(bot.token), botId: bot.id };
  }

  // The API of the member's bot when it is the bot `botId`; throws when not.
  function apiOf(userId: string, botId: string): TelegramApi {
    const live = liveApi(userId);
    if (live.botId !== botId) throw new Error("telegram bot was changed");
    return live.api;
  }

  const withPrefix = (route: TelegramRoute, text: string) =>
    route.prefix ? `${route.prefix}\n${text}` : text;

  // Ends a member's loop for a new bot or none; the open poll is aborted at
  // once. The loop stays in the record until its batch is done.
  function retire(userId: string): void {
    const record = records.get(userId);
    if (!record) return;
    const { loop } = record.current;
    loop.retire();
    void loop.settled().then(() => record.loops.delete(loop));
  }

  // The member other than userId whose stored bot has this bot id.
  function holderOf(botId: string, userId: string): string | null {
    for (const other of listBotMembers(deps.stateRoot)) {
      if (other === userId) continue;
      if (readBot(deps.stateRoot, other)?.id === botId) return other;
    }
    return null;
  }

  // since: when the contact ended, for a bot that goes on after a pause.
  function start(userId: string, bot: StoredTelegramBot, since?: number): void {
    const api = apiFor(bot.token);
    const seen =
      records.get(userId)?.seen ?? openSeenRing(deps.stateRoot, userId);
    // A pause kept a message back: the position must not pass it.
    let kept = false;
    const inbound = createTelegramInbound({
      botId: bot.id,
      mayHandOver: () => {
        if (isPaused(userId)) {
          kept = true;
          return false;
        }
        return (
          records.get(userId) === record &&
          (record.current === member || record.current.bot.id !== bot.id)
        );
      },
      route: (chat) => routeOf(userId, chat),
      seen,
      deliver: (route, line, attachments, notes) =>
        deps.deliver(
          userId,
          route,
          buildTelegramBlock({
            routeId: route.id,
            routeName: route.name,
            memberName: deps.memberName?.(userId) ?? userId,
            replyMode: route.replyMode,
            lines: [line],
            reservedChars:
              formatMessagingSenderPrefix(TELEGRAM_APP, route.name).length + 1,
          }),
          attachments,
          { botId: bot.id, notes },
        ),
      ...(deps.log ? { log: deps.log(userId, bot.id) } : {}),
      paused: () => isPaused(userId),
      connected: () => records.get(userId)?.current.bot.id === bot.id,
      rememberChat: (chat) => rememberChatSeen(deps.stateRoot, userId, chat),
      moveChat: (from, to) => {
        moveChatSeen(deps.stateRoot, userId, from, to);
        deps.moveChat(userId, from, to);
      },
      download: async (fileId) => {
        const file = await api.getFile(fileId);
        if (!file.file_path) return null;
        return await api.downloadFile(file.file_path);
      },
      saveFile: (agentId, name, bytes) => deps.saveFile(agentId, name, bytes),
      now: () => deps.now(),
    });

    const member: MemberRuntime = {
      bot,
      api,
      status: {
        state: "connecting",
        ...(since === undefined ? {} : { since }),
      },
      loop: createTelegramPollLoop({
        clock: deps.clock,
        poll: (offset, seconds, signal) =>
          api.getUpdates(offset, seconds, signal),
        deliver: async (updates: readonly TelegramUpdate[]) => {
          kept = false;
          await inbound.handle(updates);
          if (kept) throw new Error("company sign-in paused the member");
        },
        readOffset: () => readOffset(deps.stateRoot, userId),
        writeOffset: (offset) => writeOffset(deps.stateRoot, userId, offset),
        // The loop reports connected after each poll: only a change goes
        // out.
        onStatus: (state, reason) =>
          setStatus(
            userId,
            member,
            state === "dead"
              ? {
                  state,
                  reason:
                    (reason as TelegramBotReason | undefined) ?? "crash_loop",
                }
              : { state },
          ),
        onError: (error) => deps.onError?.(userId, error),
      }),
    };
    const record: MemberRecord = records.get(userId) ?? {
      seen,
      current: member,
      loops: new Set(),
    };
    record.current = member;
    record.loops.add(member.loop);
    records.set(userId, record);
    member.loop.start();
  }

  return {
    boot() {
      for (const userId of listBotMembers(deps.stateRoot)) {
        const bot = readBot(deps.stateRoot, userId);
        if (deps.paused(userId)) paused.add(userId);
        else if (bot) start(userId, bot);
      }
    },

    status(userId) {
      const member = records.get(userId)?.current;
      if (member) return botView(member);
      const bot = readBot(deps.stateRoot, userId);
      return bot
        ? {
            id: bot.id,
            username: bot.username,
            name: bot.name,
            addedAt: bot.addedAt,
            status: isPaused(userId)
              ? { state: "connecting" }
              : { state: "dead", reason: "crash_loop" },
          }
        : null;
    },

    async connect(userId, token) {
      const api = apiFor(token);
      const before = disconnects.get(userId);
      const me = await api.getMe();
      // The member's removal can have dropped their bot meanwhile.
      assertMemberOpen(userId);
      if (disconnects.get(userId) !== before)
        throw new Error("the bot was disconnected");
      if (isPaused(userId))
        throw new Error("company sign-in paused the member");
      const bot: StoredTelegramBot = {
        id: String(me.id),
        username: me.username ?? me.first_name,
        name: me.first_name,
        token,
        addedAt: deps.now(),
      };
      if (holderOf(bot.id, userId) !== null) throw new TelegramBotTakenError();
      // Another bot's offset means nothing to this one. It goes first: a
      // crash after it leaves the old bot, which only gets its unread updates
      // again. The old loop ends after the writes, so a failed one leaves it
      // at work.
      if (readBot(deps.stateRoot, userId)?.id !== bot.id)
        writeOffset(deps.stateRoot, userId, 0);
      writeBot(deps.stateRoot, userId, bot);
      // The member's own bot, the same or another: it is replaced, so one
      // poll is open at any time.
      retire(userId);
      start(userId, bot);
      return botView(records.get(userId)!.current);
    },

    disconnect(userId) {
      disconnects.set(userId, (disconnects.get(userId) ?? 0) + 1);
      retire(userId);
      records.delete(userId);
      removeBot(deps.stateRoot, userId);
      emit(userId, null);
    },

    pause(userId) {
      if (paused.has(userId)) return;
      paused.add(userId);
      const member = records.get(userId)?.current;
      if (!member) return;
      retire(userId);
      if (member.status.state === "connected")
        setStatus(userId, member, { state: "connecting" });
    },

    resume(userId) {
      if (!paused.delete(userId) || shuttingDown) return;
      const bot = readBot(deps.stateRoot, userId);
      if (!bot) return;
      const before = records.get(userId)?.current;
      start(
        userId,
        bot,
        before && before.status.state !== "connected"
          ? before.status.since
          : undefined,
      );
    },

    canSend(userId) {
      if (isPaused(userId)) return false;
      const member = records.get(userId)?.current;
      if (member) return member.status.state !== "dead";
      return readBot(deps.stateRoot, userId) !== null;
    },

    chatsSeen(userId) {
      return readChatsSeen(deps.stateRoot, userId);
    },

    botId: (userId) =>
      records.get(userId)?.current.bot.id ??
      readBot(deps.stateRoot, userId)?.id ??
      null,

    async edit(userId, botId, route, messageId, text, caption) {
      await apiOf(userId, botId).editMessage({
        chat: route.chat,
        messageId,
        text: withPrefix(route, text),
        ...(caption ? { caption: true } : {}),
      });
    },

    async deleteMessages(userId, botId, route, messageIds) {
      await apiOf(userId, botId).deleteMessages({
        chat: route.chat,
        messageIds,
      });
    },

    async send(userId, route, text, replyTo, files) {
      const { api, botId } = liveApi(userId);
      const sent =
        files && files.length > 0
          ? await api.sendFiles({
              chat: route.chat,
              caption: withPrefix(route, text),
              ...(replyTo ? { replyTo } : {}),
              files,
            })
          : await api.sendMessage({
              chat: route.chat,
              text: withPrefix(route, text),
              ...(replyTo ? { replyTo } : {}),
              disablePreview: true,
            });
      return { ...sent, botId };
    },

    async shutdown() {
      shuttingDown = true;
      const loops = [...records.values()].flatMap((r) => [...r.loops]);
      for (const loop of loops) loop.stop();
      await Promise.all(loops.map((loop) => loop.settled()));
      records.clear();
    },
  };
}
