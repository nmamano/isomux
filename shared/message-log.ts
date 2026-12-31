// The message log (task eea114cc): one row for each message that a member's
// contacts sent in a chat that has an agent, with what happened to it, and one
// for each message that an app of the member reports. No row holds a message's
// text, a file's name or a sender's name.

export const MESSAGE_RESULTS = [
  // In its burst, in the wait for its files, or in the agent's queue.
  "waiting",
  "delivered",
  "refused",
  // A rule left it out: no mention, or another bot.
  "skipped",
  // It went along with a later delivery and woke nobody.
  "context",
  // Discord's catch-up left messages out: one row per gap.
  "too_old",
  // The agent got the message without its content.
  "unreadable",
] as const;
export type MessageResult = (typeof MESSAGE_RESULTS)[number];

// The results that ?problems=1 lists.
export const PROBLEM_RESULTS = [
  "refused",
  "unreadable",
  "too_old",
] as const satisfies readonly MessageResult[];

// Why a rule left a message out ("too_old": over 24 hours on arrival).
export type SkipReason = "no_mention" | "bot" | "too_old";
export type UnreadableReason =
  "download_failed" | "too_large" | "view_once" | "unsupported";
export type GapReason = "read_failed" | "age_limit" | "page_limit";
export type RefusedReason =
  | "queue_full"
  | "usage_cap"
  // The agent is stopped, or it is gone.
  | "stopped"
  | "agent_gone"
  // Taken out of the queue, or its agent was killed while it waited.
  | "removed"
  | "killed"
  // The route died, moved away or was unlinked before the delivery.
  | "route_gone"
  // Company sign-in paused the member.
  | "paused"
  // The turn that took it ended in an error with no output.
  | "turn_failed"
  // The server stopped before the message reached a queue, or this office is a
  // copy and the message waited in the old one.
  | "restart"
  | "error";
// Why a message waits. Worked out when the log is read, never stored.
export type WaitReason =
  | "gathering"
  | "busy"
  | "signed_out"
  | "usage_limit"
  | "on_hold"
  | "agent_error";

export type MessageReason =
  SkipReason | UnreadableReason | GapReason | RefusedReason | WaitReason;

// "unknown": the reply may have gone out.
export type MessageAnswer = "draft" | "sent" | "approved" | "unknown";

export interface MessageLogItem {
  id: number;
  // "whatsapp", "discord:<bot>", "telegram:<bot>" or an app's (appSourceId).
  source: string;
  // The part of the source before the first ":".
  app: string;
  // The member's name for the route, when the message came.
  chat: string;
  routeId: string;
  // Epoch ms, as the app gives it; of a gap, when it was found.
  at: number;
  // Absent on a gap.
  messageId?: string;
  // Absent when an app names no agent.
  agentId?: string;
  agentName?: string;
  result: MessageResult;
  reason?: MessageReason;
  // An app's own words on the result: data from outside.
  said?: string;
  // With reason usage_limit: when the agent goes on, epoch ms.
  until?: number;
  answer?: MessageAnswer;
  // GET /api/messages/log only, never for an agent.
  // With answer draft: the draft's ask.
  askId?: string;
  // The message in its app, or the contact's chat; absent when no link opens
  // one of them.
  url?: string;
}

// GET /api/messages/log (the member) and GET /api/messaging/log (an agent),
// newest first. nextBefore is the next page's `before`; null on the last page.
export interface MessageLogPage {
  items: MessageLogItem[];
  nextBefore: string | null;
}

// Why an agent cannot run now, so that its messages wait.
export interface AgentStuck {
  reason: "stopped" | "signed_out" | "usage_limit" | "agent_error";
  // With reason usage_limit: when it goes on, epoch ms.
  until?: number;
}

// GET /api/messages/sources: what the Messages page cannot know from the
// status and the routes of each app.
export interface MessageSourcesResult {
  // Company sign-in paused the member: no app is connected.
  paused: boolean;
  // One for each app or bot that the member has.
  sources: {
    // As MessageLogItem.source.
    id: string;
    // The newest message seen, also of a chat with no agent. Epoch ms.
    lastAt?: number;
    // The chats that have no route; absent while the app has not listed them.
    others?: number;
    // Set on the source of an app that reports its messages.
    app?: AppSource;
  }[];
  // The agents of the member's live routes, and of the chats of their apps,
  // that cannot run now.
  agents: (AgentStuck & { agentId: string; waiting: number })[];
  // The rows of the last MESSAGES_LOST_MS, without the messages that somebody
  // took out of the queue ("removed").
  lost: { refused: number; unreadable: number };
}

// An app that reports its messages, as it is now.
export interface AppSource {
  name: string;
  // The app reports a problem, in its own words.
  problem?: string;
  reportedAt: number;
  // From then on it is late, if it does not report before. Absent when the app
  // does not say how often it reports.
  lateAt?: number;
  // stopped: a person stopped the app. down: it should run and does not.
  // Absent when it runs, and when the office cannot tell.
  service?: "stopped" | "down";
  // The chats of its newest messages, newest first.
  chats: { name: string; agentId?: string }[];
}

// The id of the source of one registration of an app: a later app with the
// same name has another one.
export const appSourceId = (app: { name: string; createdAt: number }) =>
  `app:${app.name}:${app.createdAt}`;

// The name of the app of a source, or null for any other source.
export function appOfSource(source: string): string | null {
  return /^app:([a-z0-9-]+):\d+$/.exec(source)?.[1] ?? null;
}

// What an app can say of a message. "too_old" stands for a gap in Discord.
export const APP_MESSAGE_RESULTS = [
  "waiting",
  "delivered",
  "refused",
  "skipped",
  "context",
  "unreadable",
] as const satisfies readonly MessageResult[];
export type AppMessageResult = (typeof APP_MESSAGE_RESULTS)[number];

export interface AppMessageItem {
  // Unique in the app. A later report of the same id changes the message.
  id: string;
  chat: string;
  // Epoch ms.
  at: number;
  result: AppMessageResult;
  reason?: string;
  // An agent of the app's owner.
  agentId?: string;
}

// POST /api/app/messages
export interface AppMessagesReq {
  state: "ok" | "problem";
  // With state problem.
  problem?: string;
  // How often the app promises to report.
  everySeconds?: number;
  items?: AppMessageItem[];
}

export const APP_MESSAGES_ITEMS_MAX = 100;
export const APP_MESSAGES_ID_MAX = 200;
export const APP_MESSAGES_TEXT_MAX = 120;
export const APP_MESSAGES_EVERY_MIN = 60;
export const APP_MESSAGES_EVERY_MAX = 7 * 24 * 60 * 60;

export const MESSAGES_LOST_MS = 24 * 60 * 60_000;

export const MESSAGE_LOG_LIMIT_DEFAULT = 50;
export const MESSAGE_LOG_LIMIT_MAX = 200;
