// Telegram updates into agent deliveries.
//
// One update becomes one message to one agent, in the chat's routed row. The
// rules, in order:
//   * a chat with no live row is ignored (a stranger who found the bot gets
//     nothing), but recorded for the member's "chats" list so it can be routed;
//   * an update id already delivered is dropped (the offset and the ring are
//     two belts: a crash between the delivery and the offset write repeats it);
//   * the bot's own messages are dropped;
//   * a tap on an inline button is always answered, even when its card has
//     expired: Telegram spins the button until someone answers, and a spinner
//     is what a member reads as "frozen";
//   * an attachment is named in the text and downloaded beside the member's
//     state, never left as a dangling Telegram file id.
//
// Edited messages are delivered too, prefixed as edits, because a member who
// fixes a typo expects the agent to see the fixed line.

import { formatMessagingSenderPrefix } from "../../shared/identity.ts";
import {
  TELEGRAM_APP,
  type TelegramChatSeen,
  type TelegramRoute,
} from "../../shared/telegram.ts";
import type { IdRing } from "../whatsapp/routes-store.ts";
import type {
  TelegramCallbackQuery,
  TelegramMessage,
  TelegramUpdate,
} from "./api.ts";

export const TELEGRAM_MAX_TEXT = 8_000;

export interface TelegramInboundDeps {
  route(chat: string): TelegramRoute | null;
  seen: IdRing;
  // Queues the text to the row's agent; false when the agent refused it.
  deliver(route: TelegramRoute, text: string): boolean;
  // Records that the bot saw a chat, for the Integrations card's list.
  rememberChat(chat: TelegramChatSeen): void;
  // Always called for a tap, before anything else can fail.
  answerTap(callbackId: string, text: string): Promise<void> | void;
  // The offer behind a button's callback_data, when this office placed the
  // card. Null for a card from an older process or another office.
  resolveTap?(data: string): { prompt: string; option: string } | null;
  // Downloads an attachment and returns the local path, or null.
  saveAttachment(
    fileId: string,
    suggestedName: string,
  ): Promise<string | null> | string | null;
  now(): number;
}

export interface TelegramInboundResult {
  delivered: number;
  answeredTaps: number;
  ignored: number;
}

export interface TelegramInbound {
  handle(updates: readonly TelegramUpdate[]): Promise<TelegramInboundResult>;
}

// The id that decides "already delivered". A message is identified by chat and
// message id (Telegram numbers per chat), a tap by its callback id.
export function updateKey(update: TelegramUpdate): string | null {
  const callback: TelegramCallbackQuery | undefined = update.callback_query;
  if (callback) return `c:${callback.id}`;
  const message = update.message ?? update.edited_message;
  if (!message) return null;
  const edit = update.edited_message ? "e" : "m";
  return `${edit}:${message.chat.id}:${message.message_id}`;
}

// What the agent reads. The sender prefix names the app, so an agent knows
// how this text can be answered; the name is the row's, never the contact's,
// so a stranger cannot forge the label.
export function renderMessage(
  app: string,
  route: TelegramRoute,
  message: TelegramMessage,
  attachment: string | null,
  edited = false,
): string {
  const body = (message.text ?? message.caption ?? "").trim();
  const lines = [formatMessagingSenderPrefix(app, route.name)];
  if (body) lines.push(body.slice(0, TELEGRAM_MAX_TEXT));
  if (attachment) lines.push(`\n[attachment: ${attachment}]`);
  if (!body && !attachment) lines.push("(a message with no readable content)");
  if (edited) lines.push("\n(edited by the sender)");
  return lines.join("\n");
}

function attachmentName(message: TelegramMessage): string | null {
  if (message.document)
    return message.document.file_name ?? "document";
  if (message.photo) return "photo";
  if (message.voice) return "voice";
  if (message.audio) return "audio";
  if (message.video) return "video";
  return null;
}

function attachmentFileId(message: TelegramMessage): string | null {
  if (message.document) return message.document.file_id;
  if (message.photo) return message.photo.at(-1)?.file_id ?? null;
  if (message.voice) return message.voice.file_id;
  if (message.audio) return message.audio.file_id;
  if (message.video) return message.video.file_id;
  return null;
}

// A tap's answer text: the card's own option when the card is known, and an
// honest "expired" when it is not. Never silence.
export function renderTapAnswer(option: string | null): string {
  if (!option) return "That card expired — reply with a number.";
  return `Recorded: ${option}`;
}

export function renderTapDelivery(
  prompt: string,
  option: string | null,
): string {
  return [
    `DECISION ANSWER — ${prompt}`,
    `→ ${option ?? "(card expired; no answer recorded)"}`,
  ].join("\n");
}

export function createTelegramInbound(
  deps: TelegramInboundDeps,
): TelegramInbound {
  async function one(update: TelegramUpdate): Promise<"delivered" | "tap" | "ignored"> {
    const key = updateKey(update);
    if (!key) return "ignored";
    if (deps.seen.has(key)) return "ignored";

    const callback = update.callback_query;
    if (callback) {
      const resolved = deps.resolveTap?.(callback.data ?? "") ?? null;
      // Answer first: everything below can fail, and a spinner cannot.
      try {
        await deps.answerTap(
          callback.id,
          renderTapAnswer(resolved ? resolved.option : null),
        );
      } catch {
        // The tap is spent either way; a failed answer is not worth a retry
        // that would answer twice.
      }
      deps.seen.add(key);
      const chat = callback.message?.chat;
      if (!chat) return "tap";
      const route = deps.route(String(chat.id));
      if (!route || route.dead) return "tap";
      const delivered = deps.deliver(
        route,
        renderTapDelivery(
          resolved?.prompt ?? "a decision",
          resolved?.option ?? null,
        ),
      );
      return delivered ? "tap" : "ignored";
    }

    const message = update.message ?? update.edited_message;
    if (!message) return "ignored";
    const chat = message.chat;
    const chatId = String(chat.id);

    deps.rememberChat({
      chat: chatId,
      type: chat.type,
      title: chat.title ?? chat.first_name ?? chat.username ?? chatId,
      lastAt: deps.now(),
    });

    const route = deps.route(chatId);
    if (!route || route.dead) return "ignored";
    if (message.from?.is_bot) return "ignored";

    const name = attachmentName(message);
    let attachment: string | null = null;
    const fileId = attachmentFileId(message);
    if (name && fileId) {
      try {
        attachment = await deps.saveAttachment(fileId, name);
      } catch {
        attachment = name; // name it even when the download failed
      }
    }
    const text = renderMessage(
      TELEGRAM_APP,
      route,
      message,
      attachment,
      Boolean(update.edited_message),
    );
    if (!deps.deliver(route, text)) return "ignored";
    deps.seen.add(key);
    return "delivered";
  }

  return {
    async handle(updates) {
      const result: TelegramInboundResult = {
        delivered: 0,
        answeredTaps: 0,
        ignored: 0,
      };
      for (const update of updates) {
        const outcome = await one(update);
        if (outcome === "delivered") result.delivered += 1;
        else if (outcome === "tap") result.answeredTaps += 1;
        else result.ignored += 1;
      }
      return result;
    },
  };
}
