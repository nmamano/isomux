// The text a Telegram delivery puts in the agent's chat: the server's own
// lines around one data block, with the escaping and cut rules of the
// Discord and WhatsApp blocks (server/messaging/block-json.ts). The whole
// text fits APP_MESSAGE_MAX_CHARS.

import type { TelegramReplyMode } from "../../shared/telegram.ts";
import { APP_MESSAGE_MAX_CHARS } from "../app-message-limits.ts";
import { messagingHead } from "../messaging/block-head.ts";
import { cutTo, escapedJson, escapedLength } from "../messaging/block-json.ts";

// A text is not cut below this many escaped characters while older lines
// can go instead.
const CUT_FLOOR = 500;

export interface TelegramBlockLine {
  // The sender's Telegram name, as data.
  from: string;
  // The sender's Telegram user id.
  fromId: string;
  // The chat and the message: what a reply answers (replyTo).
  chat: string;
  messageId: string;
  text: string;
  // The names of the files the message carried. The saved files go with the
  // delivery as message attachments, so the office's attachment notice gives
  // each agent a path it can read.
  attachments: { name: string }[];
  // The sender changed this message after it was sent.
  edited?: true;
}

export interface TelegramBlockInput {
  routeId: string;
  memberName: string;
  replyMode: TelegramReplyMode;
  // The route's prefix, which the server adds to each reply.
  prefix?: string;
  lines: TelegramBlockLine[];
  // Characters the sender label in front of the text takes.
  reservedChars: number;
}

function headLines(input: TelegramBlockInput): string[] {
  const { routeId, memberName, replyMode, prefix } = input;
  return [
    ...messagingHead({
      routeId,
      memberName,
      mode: replyMode === "bot" ? "direct" : replyMode,
      bot: true,
      prefix,
    }),
    ...(replyMode === "read"
      ? []
      : ["To answer one message, give its messageId as replyTo."]),
  ];
}

export function buildTelegramBlock(input: TelegramBlockInput): string {
  const head = [...headLines(input), "<messaging-data>"];
  const tail = "</messaging-data>";
  const render = (json: string) => [...head, json, tail].join("\n");
  const budget =
    APP_MESSAGE_MAX_CHARS - input.reservedChars - render("").length;

  const messages = input.lines.map((line) => ({
    from: line.from,
    fromId: line.fromId,
    chat: line.chat,
    messageId: line.messageId,
    text: line.text,
    attachments: line.attachments.map((a) => ({ name: a.name })),
    ...(line.edited ? { edited: true as const } : {}),
  }));
  let omitted = 0;
  const encode = () =>
    escapedJson(omitted ? { omitted, messages } : { messages });
  let json = encode();
  const longest = (floor: number) => {
    let pick = -1;
    for (let i = 0; i < messages.length; i++) {
      const length = escapedLength(messages[i].text);
      if (
        length > floor &&
        (pick < 0 || length > escapedLength(messages[pick].text))
      )
        pick = i;
    }
    return pick;
  };
  // Cut the longest text by what is over, never below the floor.
  for (
    let round = 0;
    json.length > budget && round < messages.length * 2;
    round++
  ) {
    const i = longest(CUT_FLOOR);
    if (i < 0) break;
    const over = json.length - budget;
    const share = Math.max(CUT_FLOOR, escapedLength(messages[i].text) - over);
    messages[i].text = cutTo(messages[i].text, share);
    json = encode();
  }
  // Still over (many lines): the oldest lines go.
  while (json.length > budget && messages.length > 1) {
    messages.shift();
    omitted++;
    json = encode();
  }
  // One line left and still over: its text is cut to what fits.
  if (json.length > budget && messages.length === 1) {
    const over = json.length - budget;
    messages[0].text = cutTo(
      messages[0].text,
      Math.max(0, escapedLength(messages[0].text) - over),
    );
    json = encode();
  }
  return render(json);
}
