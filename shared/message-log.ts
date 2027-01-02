// The message log (task eea114cc): one row for each message that a member's
// contacts sent in a chat that has an agent, with what happened to it. No row
// holds a message's text or a file's name. Only a Gmail row names the sender
// and the subject, and only its own member reads them.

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

// "unknown": the reply may have gone out. "in_gmail": the member put it in Gmail
// as a draft, and nobody was answered yet. "maybe_in_gmail": Google did not say
// if that worked.
export type MessageAnswer =
  "draft" | "sent" | "approved" | "unknown" | "in_gmail" | "maybe_in_gmail";

export interface MessageLogItem {
  id: number;
  // "whatsapp", "discord:<bot>", "telegram:<bot>" or "gmail".
  source: string;
  app: string;
  // The member's name for the route, when the message came.
  chat: string;
  routeId: string;
  // Epoch ms, as the app gives it; of a gap, when it was found.
  at: number;
  // Absent on a gap.
  messageId?: string;
  agentId: string;
  agentName: string;
  result: MessageResult;
  reason?: MessageReason;
  // With reason usage_limit: when the agent goes on, epoch ms.
  until?: number;
  answer?: MessageAnswer;
  // Gmail only: the name of the agent that passed this email on to agentId.
  passedBy?: string;
  // GET /api/messages/log only, never for an agent.
  // Gmail only: the sender's name and address, and the subject.
  sender?: string;
  subject?: string;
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
  }[];
  // The agents of the member's live routes that cannot run now.
  agents: (AgentStuck & { agentId: string; waiting: number })[];
  // The rows of the last MESSAGES_LOST_MS, without the messages that somebody
  // took out of the queue ("removed").
  lost: { refused: number; unreadable: number };
}

export const MESSAGES_LOST_MS = 24 * 60 * 60_000;

export const MESSAGE_LOG_LIMIT_DEFAULT = 50;
export const MESSAGE_LOG_LIMIT_MAX = 200;
