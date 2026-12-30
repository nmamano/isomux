// Telegram updates into block lines for the routed agent.
//
// One message becomes one line of a data block (server/telegram/block.ts)
// to the agent of the chat's route. The rules, in order:
//   * a loop whose bot the member disconnected, or connected again, hands
//     nothing over and writes nothing (mayHandOver);
//   * an update already delivered is dropped (the offset and the seen ring
//     are two belts: a crash between the delivery and the offset write
//     repeats it);
//   * every chat that writes is recorded for the member's chats seen, so it
//     can be routed;
//   * a chat with no live route is ignored: a stranger who found the bot
//     reaches no agent;
//   * the bot's own messages, and other bots', are dropped;
//   * an attachment is downloaded; then the first two rules run again, the
//     chat's route is looked up and checked again, and the file is saved in
//     that route's agent's files and sent with the delivery; the line names
//     it. A Telegram file link holds the bot token, so it never reaches the
//     agent;
//   * a group that Telegram upgrades to a supergroup gets a new chat id: its
//     route and its chats-seen row move to the new id.
//
// An edit is delivered as its own line, marked edited: a member who fixes a
// typo expects the agent to see the fixed line.

import type { TelegramChatSeen, TelegramRoute } from "../../shared/telegram.ts";
import type { Attachment } from "../../shared/types.ts";
import type { IdRing } from "../whatsapp/routes-store.ts";
import type { InboundLog, MessageNote } from "../messaging/message-log.ts";
import type { UnreadableReason } from "../../shared/message-log.ts";
import type { TelegramMessage, TelegramUpdate, TelegramUser } from "./api.ts";
import type { TelegramBlockLine } from "./block.ts";

export interface TelegramInboundDeps {
  // The bot these updates come from.
  botId: string;
  // Whether this bot's loop may hand a message over now: the member did not
  // disconnect it, and no newer loop of the same bot reads it (Telegram
  // offers the message to that one again, and its token is the good one).
  mayHandOver(): boolean;
  route(chat: string): TelegramRoute | null;
  seen: IdRing;
  // Company sign-in paused the member: why mayHandOver is false.
  paused?(): boolean;
  // Whether a loop reads this bot now, this one or a newer one.
  connected?(): boolean;
  // The message log, bound to the member and the bot.
  log?: InboundLog<TelegramRoute>;
  // Hands one line and its saved files to the route's agent; false when the
  // agent refused it. notes: the line, for the message log.
  deliver(
    route: TelegramRoute,
    line: TelegramBlockLine,
    attachments: Attachment[],
    notes: MessageNote[],
  ): boolean;
  // Records that the bot saw a chat.
  rememberChat(chat: TelegramChatSeen): void;
  // Downloads a Telegram file: its bytes, or null when it has none.
  download(fileId: string): Promise<Uint8Array | null>;
  // Saves the bytes in the agent's files: the saved file, or null when it
  // could not be saved.
  saveFile(agentId: string, name: string, bytes: Uint8Array): Attachment | null;
  // A group became a supergroup: its chat id changed from `from` to `to`.
  moveChat(from: string, to: string): void;
  now(): number;
}

export interface TelegramInbound {
  handle(updates: readonly TelegramUpdate[]): Promise<void>;
}

// The id that decides "already delivered": chat and message id, and whether
// it is an edit. Telegram numbers the messages of private chats and basic
// groups per bot, so there two bots repeat an id. A supergroup or a channel
// has one numbering for all: there the id finds what another bot delivered.
export function updateKey(
  botId: string,
  update: TelegramUpdate,
): string | null {
  const message = update.message ?? update.edited_message;
  if (!message) return null;
  const edit = update.edited_message ? "e" : "m";
  const { id, type } = message.chat;
  const chat = type === "private" || type === "group" ? `${botId}/${id}` : id;
  return `${edit}:${chat}:${message.message_id}:${message.edit_date ?? 0}`;
}

function senderName(user: TelegramUser | undefined): string {
  if (!user) return "";
  return [user.first_name, user.last_name].filter(Boolean).join(" ");
}

// The file of a message, the name the agent sees and the size Telegram gives.
function attachmentOf(
  message: TelegramMessage,
): { fileId: string; name: string; size?: number } | null {
  if (message.document)
    return {
      fileId: message.document.file_id,
      size: message.document.file_size,
      name: message.document.file_name ?? "document",
    };
  const photo = message.photo?.at(-1);
  if (photo)
    return { fileId: photo.file_id, name: "photo.jpg", size: photo.file_size };
  if (message.voice)
    return {
      fileId: message.voice.file_id,
      name: "voice.ogg",
      size: message.voice.file_size,
    };
  if (message.audio)
    return {
      fileId: message.audio.file_id,
      size: message.audio.file_size,
      name: message.audio.file_name ?? "audio",
    };
  if (message.video)
    return {
      fileId: message.video.file_id,
      size: message.video.file_size,
      name: message.video.file_name ?? "video.mp4",
    };
  return null;
}

// Telegram gives a bot no file over this size.
const TELEGRAM_DOWNLOAD_MAX_BYTES = 20 * 1024 * 1024;

// Why the agent gets a message without its content, or null when it reads it.
// A message with none of these fields and no text (a join, a pinned message)
// is no problem.
function unreadable(
  message: TelegramMessage,
  file: { size?: number } | null,
  saved: boolean,
): UnreadableReason | null {
  if (file) {
    if (saved) return null;
    return (file.size ?? 0) > TELEGRAM_DOWNLOAD_MAX_BYTES
      ? "too_large"
      : "download_failed";
  }
  return message.video_note ||
    message.sticker ||
    message.location ||
    message.venue ||
    message.contact ||
    message.poll
    ? "unsupported"
    : null;
}

// The message's row in the message log. An edit has a row of its own.
function noteOf(
  message: TelegramMessage,
  edited: boolean,
): Omit<MessageNote, "role"> {
  const id = String(message.message_id);
  const editDate = message.edit_date ?? message.date;
  return {
    place: String(message.chat.id),
    key: edited ? `e:${id}:${editDate}` : `m:${id}`,
    messageId: id,
    at: (edited ? editDate : message.date) * 1000,
  };
}

function chatTitle(message: TelegramMessage): string {
  const chat = message.chat;
  return (
    chat.title ??
    ([chat.first_name, chat.last_name].filter(Boolean).join(" ") ||
      chat.username ||
      String(chat.id))
  );
}

export function createTelegramInbound(
  deps: TelegramInboundDeps,
): TelegramInbound {
  async function one(update: TelegramUpdate): Promise<void> {
    if (!deps.mayHandOver()) return;
    const key = updateKey(deps.botId, update);
    if (!key || deps.seen.has(key)) return;
    const message = update.message ?? update.edited_message;
    if (!message) return;
    const chat = String(message.chat.id);

    deps.rememberChat({
      chat,
      type: message.chat.type,
      title: chatTitle(message),
      lastAt: deps.now(),
    });

    // Telegram sends the move in both chats: migrate_to_chat_id in the old
    // one, migrate_from_chat_id in the new one. Either may come alone, and
    // the second move finds nothing left to move.
    if (message.migrate_to_chat_id !== undefined)
      deps.moveChat(chat, String(message.migrate_to_chat_id));
    if (message.migrate_from_chat_id !== undefined)
      deps.moveChat(String(message.migrate_from_chat_id), chat);
    if (
      message.migrate_to_chat_id !== undefined ||
      message.migrate_from_chat_id !== undefined
    ) {
      deps.seen.add(key);
      return;
    }

    const note = noteOf(message, update.edited_message !== undefined);
    // The first lookup: a chat that no live route takes downloads nothing.
    const first = deps.route(chat);
    if (!first || first.dead || message.from?.is_bot) {
      if (first && !first.dead)
        deps.log?.skipped(first, [{ ...note, role: "context", reason: "bot" }]);
      deps.seen.add(key);
      return;
    }

    const file = attachmentOf(message);
    if (file) deps.log?.waiting(first, [{ ...note, role: "message" }]);
    const bytes = file
      ? await deps.download(file.fileId).catch(() => null)
      : null;

    // During the download the bot may have changed, and another loop may have
    // delivered this message.
    if (!deps.mayHandOver()) {
      const row = [{ ...note, role: "message" as const }];
      // Telegram offers a paused message again.
      if (deps.paused?.()) deps.log?.refused(first, row, "paused");
      // A newer loop of this bot has it, and writes its row.
      else if (!deps.connected?.()) deps.log?.refused(first, row, "route_gone");
      return;
    }
    if (deps.seen.has(key)) {
      // Another bot of the member delivered it, with a row of its own.
      deps.log?.forget(first, [{ ...note, role: "message" }]);
      return;
    }

    // The route may have changed during the download: the route that takes
    // the chat now, after its check, gets the line and the file, with no
    // await from here to the delivery (as the WhatsApp and Discord flush).
    const route = deps.route(chat);
    if (!route || route.dead) {
      deps.log?.refused(first, [{ ...note, role: "message" }], "route_gone");
      deps.seen.add(key);
      return;
    }
    const attachments: Attachment[] = [];
    if (file && bytes) {
      let saved: Attachment | null = null;
      try {
        saved = deps.saveFile(route.agentId, file.name, bytes);
      } catch {
        saved = null;
      }
      if (saved) attachments.push(saved);
    }
    const line: TelegramBlockLine = {
      from: senderName(message.from),
      fromId: message.from ? String(message.from.id) : "",
      chat,
      messageId: String(message.message_id),
      text: message.text ?? message.caption ?? "",
      // A file that could not be downloaded or saved is still named.
      attachments: file ? [{ name: file.name }] : [],
      ...(update.edited_message ? { edited: true as const } : {}),
    };
    const why = unreadable(message, file, attachments.length > 0);
    const sent: MessageNote = why
      ? { ...note, role: "unreadable", reason: why }
      : { ...note, role: "message" };
    // As on WhatsApp and Discord, a message the agent did not take (it is
    // gone, or its queue is full) is dropped with a log line.
    if (!deps.deliver(route, line, attachments, [sent]))
      console.warn("[telegram] an agent did not take a Telegram delivery");
    deps.seen.add(key);
  }

  return {
    async handle(updates) {
      for (const update of updates) await one(update);
    },
  };
}
