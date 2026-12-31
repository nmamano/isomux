// The text a Discord delivery puts in the agent's chat (task 7fd44c30): the
// server's own lines around one data block, with the escaping and cut rules
// of the WhatsApp block (server/messaging/block-json.ts). The whole text fits
// APP_MESSAGE_MAX_CHARS: a text far over its share is cut first, longest
// first; then the oldest lines go, and the JSON says how many.

import { APP_MESSAGE_MAX_CHARS } from "../app-message-limits.ts";
import { messagingHead } from "../messaging/block-head.ts";
import { cutTo, escapedJson, escapedLength } from "../messaging/block-json.ts";

// A text is not cut below this many escaped characters while older lines
// can go instead.
const CUT_FLOOR = 500;

export interface DiscordBlockLine {
  // The author's display name.
  from: string;
  authorId: string;
  // The channel or thread name.
  channel: string;
  // The channel or thread the message was posted in, and its id: where a
  // reply goes (channelId) and what it answers (replyTo).
  channelId: string;
  messageId: string;
  // https://discord.com/channels/<guild>/<channel>/<message>
  link: string;
  text: string;
  attachments: { name: string; url: string }[];
  // A line that did not wake the agent (a "mention" route).
  context?: true;
}

export interface DiscordBlockInput {
  routeId: string;
  memberName: string;
  replyMode: "bot" | "read" | "ask";
  // The route's prefix, which the server adds to each reply.
  prefix?: string;
  // The catch-up left messages unread (page cap or age limit).
  gap?: boolean;
  // A reply must name its channel: the route is a forum, a category or a
  // server (slice 2). The head says to take it from the line's channelId.
  channelRequired?: boolean;
  lines: DiscordBlockLine[];
  // Characters the sender label in front of the text takes.
  reservedChars: number;
}

function headLines(input: DiscordBlockInput): string[] {
  const { routeId, memberName, replyMode, prefix, gap, channelRequired } =
    input;
  return [
    ...messagingHead({
      routeId,
      memberName,
      mode: replyMode === "bot" ? "direct" : replyMode,
      bot: true,
      prefix,
    }),
    ...(channelRequired && replyMode !== "read"
      ? ["Each reply needs the channelId of the message it answers."]
      : []),
    ...(gap ? ["Isomux missed some earlier messages in this channel."] : []),
  ];
}

export function buildDiscordBlock(input: DiscordBlockInput): string {
  const head = [...headLines(input), "<messaging-data>"];
  const tail = "</messaging-data>";
  const render = (json: string) => [...head, json, tail].join("\n");
  const budget =
    APP_MESSAGE_MAX_CHARS - input.reservedChars - render("").length;

  const messages = input.lines.map((line) => ({
    from: line.from,
    authorId: line.authorId,
    channel: line.channel,
    channelId: line.channelId,
    messageId: line.messageId,
    link: line.link,
    text: line.text,
    attachments: line.attachments.map((a) => ({ name: a.name, url: a.url })),
    ...(line.context ? { context: true as const } : {}),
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
