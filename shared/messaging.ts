// Messaging apps (task d03a61d8): the apps through which a member's contacts
// write to an agent. Agent-facing names are generic (messaging_reply, page
// `messaging-apps`); the app travels as data, by its id.

// The display name of each app id this release knows. A later release may
// write an id this one does not know (a downgrade): it has no name here.
export const MESSAGING_APP_NAMES: Readonly<Record<string, string>> = {
  whatsapp: "WhatsApp",
  discord: "Discord",
  telegram: "Telegram",
  gmail: "Gmail",
};

export function messagingAppName(app: string): string | undefined {
  return Object.hasOwn(MESSAGING_APP_NAMES, app)
    ? MESSAGING_APP_NAMES[app]
    : undefined;
}

// What an agent may do in a chat, the same three in every app: Read only,
// Drafts for approval, Sends by itself.
export type MessagingRight = "read" | "draft" | "auto";

// The right of a route: WhatsApp's two flags, or the replyMode of Discord and
// Telegram.
export function messagingRight(
  route:
    | { readOnly?: boolean; sendDirect?: boolean }
    | { replyMode: "bot" | "read" | "ask" },
): MessagingRight {
  if ("replyMode" in route)
    return route.replyMode === "ask"
      ? "draft"
      : route.replyMode === "bot"
        ? "auto"
        : "read";
  return route.readOnly ? "read" : route.sendDirect ? "auto" : "draft";
}

// An agent's reply to its route (POST /api/messaging/routes/:routeId/
// messages). channelId and replyTo are Discord's: the channel or thread it
// goes to, and the message it answers.
export interface MessagingReplyReq {
  text: string;
  channelId?: string;
  replyTo?: string;
  // Paths of files to attach, resolved as an ask's readFiles.
  files?: string[];
}

// A draft that waits for the member, or the message sent (messageId on
// Discord).
export type MessagingReplyAccepted =
  | { askId: string; status: "waiting_for_member" }
  | { status: "sent"; messageId?: string };

// An agent's edit of a message it posted on its route (PATCH
// /api/messaging/routes/:routeId/messages/:messageId). A DELETE of the same
// path has no body.
export interface MessagingEditReq {
  text: string;
}

// A change that waits for the member, or one that is done.
export type MessagingChangeAccepted =
  | { askId: string; status: "waiting_for_member" }
  | { status: "edited" | "deleted"; messageId: string };

// An agent passes an email of its Gmail route on, unchanged, to an agent that it
// may write to first (POST /api/messaging/routes/:routeId/pass-on).
export interface MessagingPassOnReq {
  // The email's `id` in the delivery.
  messageId: string;
  agentId: string;
}

// passed_on: the email is in the other agent's queue.
export interface MessagingPassOnAccepted {
  status: "passed_on";
  agentName: string;
}

// The change an ask waits for the member's yes on.
export interface MessagingChangeDraft {
  // "edit" or "delete". A later release may write another kind: it loads,
  // and an approval of it is refused.
  kind: string;
  messageId: string;
  // What the card showed as the message's text when it opened, and as the
  // texts it may show instead (PostedMessage in server/messaging/posted.ts).
  oldText: string;
  oldPending?: string[];
}

// An agent's own live route (GET /api/messaging/routes): one a reply can
// use.
export interface MessagingRouteListed {
  id: string;
  app: "whatsapp" | "discord" | "telegram" | "gmail";
  name: string;
}

export interface MessagingRoutesResult {
  routes: MessagingRouteListed[];
}

// A line of an agent's read of its route (GET /api/messaging/routes/:routeId/
// messages), oldest first. `at` is an ISO time; `agent` marks an agent's own
// send.
export interface MessagingReadLine {
  from: string;
  text: string;
  at: string;
  agent?: true;
  // A message that is not plain text: what it is, for example "photo", and a
  // document's name. text is then its caption, or "".
  kind?: string;
  // savedAs: its name in the agent's files, once saved there.
  attachments?: { name: string; savedAs?: string }[];
}

export interface MessagingReadResult {
  messages: MessagingReadLine[];
}
