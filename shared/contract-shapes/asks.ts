// Asks request and wire shapes. Re-exported by shared/contract-shapes.ts.
import type {
  CompanyAccessSet,
  MemberViewList,
  ProviderCredential,
} from "../action-steps.ts";
import type { AgentAccess } from "../agent-access.ts";
import type { ApiTokenLimits } from "../api-token-limits.ts";
import type { MemberPack } from "../pack-fit.ts";
import type {
  AskClosure,
  AskEvent,
  AskMemberWire,
  AskOutcome,
  AskRuleSave,
  AskStep,
  TaskPriority,
} from "../types.ts";

// The step of an ask as the agent sends it. Which fields each kind takes:
// STEP_KEYS in server/step-asks.ts. The server completes it to an AskStep.
export interface AskStepReq {
  kind: AskStep["kind"];
  scope?: string;
  provider?: "claude" | "codex";
  // An agent, a member by username, a room.
  agentId?: string;
  username?: string;
  roomId?: string;
  // A sign-in, an API token, a messaging route, a paired browser.
  sessionPrefix?: string;
  tokenId?: string;
  routeId?: string;
  browserId?: string;
  // An MCP server, an app or a new API token.
  name?: string;
  // The changed fields; a messaging-route step's name an agent, a
  // browser-access step's name members, a company-access step's name rooms.
  set?: {
    agentId?: string;
    members?: string[];
    newMembers?: CompanyAccessSet["newMembers"];
  } & Record<string, unknown>;
  limits?: ApiTokenLimits;
  access?: AgentAccess;
  pack?: MemberPack | null;
  role?: "owner" | "member";
  email?: string | null;
  avatarColor?: string;
  avatarVariant?: string;
  grant?: boolean;
  list?: MemberViewList;
  allRooms?: true;
  on?: boolean;
  enabled?: boolean;
  agents?: boolean;
  externalAccess?: boolean;
  publicOrigin?: string;
  expiresInDays?: 30 | 365 | null;
  target?: string;
  olderThanDays?: number;
  keepPerAgent?: number;
  placeName?: string;
  chatName?: string;
  phone?: string;
  trigger?: string;
  replyMode?: string;
  sendDirect?: boolean;
  readOnly?: boolean;
  ownMessages?: boolean;
  includeBots?: boolean;
  react?: boolean;
  prefix?: string;
  line?: string;
  app?: "whatsapp" | "discord" | "telegram";
  botName?: string;
  credential?: ProviderCredential;
  device?: string;
  rooms?: string[];
  osUser?: string;
  existing?: boolean;
}

// Asks (internal-docs/asks-design.md). `text` is the prompt on
// create and edit and the answer on reply, so each route also takes the
// text/plain form.
export interface AskCreateReq {
  // A step the member does or runs from the card.
  step?: AskStepReq;
  // Exactly one of text and prompt; prompt is an alias, since the ask names
  // the field prompt.
  text?: string;
  prompt?: string;
  // A member's username, or a list of 1 to 20 (task 9461c464). Absent means
  // the agent's manager.
  member?: string | string[];
  // Every member who reaches the agent's room and does not hide it, read
  // live; not with member. The text/plain form sends room=1.
  room?: true;
  // A paged ask (task 74e8fc07): it rings for every member it is for until
  // one acks or answers it. Fixed at create. The text/plain form sends page=1.
  page?: true;
  // One of OFFICE_LINK_PATHS (shared/office-links.ts).
  link?: string;
  // 1 to 10 answers the member can tap (ASK_OPTIONS_MIN..MAX in server/asks.ts).
  options?: string[];
  // The option the agent recommends, by its text; one of `options`.
  recommended?: string;
  // A built-in answer the agent recommends instead (task 1466ea8b): one of
  // ASK_TAGS, never with `recommended`, and the reply field's text with it.
  recommendedTag?: string;
  recommendedText?: string;
  // The rule the agent suggests for "... and automate" (task 33891b5b).
  // Refused on an ask that cannot be automated. Task 4898c572: one
  // instructions line, as it would be saved.
  automateText?: string;
  // Where automateText would be saved (task 4898c572): agent (default),
  // room or member. Only with automateText.
  automateScope?: string;
  // One of P0-P4, the board's scale (TaskPriority). P1 for a paged ask that
  // sets none.
  priority?: string;
  // Chat affordances, at most ASK_AFFORDANCES_MAX in total: single-line
  // commands, and paths resolved against the agent's cwd.
  commands?: string[];
  editFiles?: string[];
  readFiles?: string[];
}
export interface AskEditReq {
  // At most one of text and prompt; prompt is an alias, since the ask names
  // the field prompt. Absent or "" keeps the ask's prompt.
  text?: string;
  prompt?: string;
  // Absent keeps the ask's link; "" removes it.
  link?: string;
  // Absent keeps the ask's options; [] removes them.
  options?: string[];
  // Goes with options: sent options without it clear the mark. With kept
  // options, one of them; "" removes the mark. A mark removes the tag.
  recommended?: string;
  // Absent keeps the tag; "" removes it with its text; a tag removes the
  // option mark. The text needs a tag, sent or kept.
  recommendedTag?: string;
  recommendedText?: string;
  // Absent keeps it; "" removes it with automateScope.
  automateText?: string;
  // Absent keeps it; needs automateText, sent or kept (task 4898c572).
  automateScope?: string;
  // An instructions-line step only (task 33891b5b): the agent's tuned rule.
  // Every other step is fixed after create.
  step?: AskStepReq;
  // Absent keeps the ask's priority; null or "" removes it.
  priority?: string | null;
  // For each: absent keeps the ask's list; [] removes it.
  commands?: string[];
  editFiles?: string[];
  readFiles?: string[];
}
export interface AskReplyReq {
  text: string;
  // "... and automate" (task 33891b5b): the member's words for the rule;
  // "" asks the agent to propose it. Absent: no automate.
  automate?: string;
  // The agent's suggested rule as the card showed it (task 4898c572): the
  // line is saved before the answer goes. Not with automate.
  rule?: AskRuleSave;
  // The member's device label, as on a chat message (user sessions only).
  device?: string;
  // The ask's updatedAt as the member read it (task 41d23a98): 409
  // ask_changed when the ask changed since. Absent: not checked.
  updatedAt?: number;
  // The try's id, a browser's only: the same id again from the same member is
  // the same answer (task c7fadbcf), so it is taken once.
  clientMessageId?: string;
}

// 204 when the answer is done. A Gmail draft can answer 200 with "question":
// nothing went out, and the ask stays open with Google's own question
// (messaging.question) and its choices as the options.
export interface AskQuestionRes {
  status: "question";
}
// 200 when a Gmail draft ask is done and the answer is a draft in Gmail: the
// ask is closed. url opens it there; absent when it is not known.
export interface AskDraftedRes {
  status: "drafted";
  url?: string;
}

// POST /api/asks/:askId/computer-answer (task 1557fc23): the member's answer
// to a computer prompt card. updatedAt as on the other answers.
export interface AskComputerAnswerReq {
  answer: "session" | "always" | "deny";
  updatedAt?: number;
}

// The member's Run of an ask's command (task c3b91695): the command as the
// card shows it, byte for byte.
export interface AskRunCommandReq {
  command: string;
}
// The member's Run of a refused command (task 0faacc4e): the denial's tool
// call id, and the command as the refused card shows it, byte for byte.
export interface DeniedCommandRunReq {
  toolUseId: string;
  command: string;
}
export interface AskDismissReq {
  // What the member typed, sent as the dismissal's reason. Blank or absent:
  // the agent reads "Dismissed".
  text?: string;
  // "... and automate" (task 33891b5b): the member's words for the rule;
  // "" asks the agent to propose it. Absent: no automate.
  automate?: string;
  // The agent's suggested rule as the card showed it (task 4898c572): the
  // line is saved before the answer goes. Not with automate.
  rule?: AskRuleSave;
  device?: string;
  // The ask's updatedAt as the member read it (task 41d23a98): 409
  // ask_changed when the ask changed since. Absent: not checked.
  updatedAt?: number;
  // The try's id, a browser's only: the same id again from the same member is
  // the same answer (task c7fadbcf), so it is taken once.
  clientMessageId?: string;
}
// The member's pick of an ask's priority on its card (task a3c2da07).
export interface AskSetPriorityReq {
  priority: TaskPriority;
}
export interface AskSimplifyReq {
  device?: string;
  // The ask's updatedAt as the member read it (task 41d23a98): 409
  // ask_changed when the ask changed since. Absent: not checked.
  updatedAt?: number;
}
// A rewrite request (task 1466ea8b): what the member wants changed, as
// typed. Blank or absent: the agent reads ASK_SIMPLIFY_TEXT.
export interface AskRewriteReq {
  text?: string;
  // "... and automate" (task 33891b5b): the member's words for the rule;
  // "" asks the agent to propose it. Absent: no automate.
  automate?: string;
  device?: string;
  // The ask's updatedAt as the member read it (task 41d23a98): 409
  // ask_changed when the ask changed since. Absent: not checked.
  updatedAt?: number;
  // The try's id, a browser's only: the same id again from the same member is
  // the same answer (task c7fadbcf), so it is taken once.
  clientMessageId?: string;
}
// A postpone (task 1466ea8b): the member's note, for example when to ask
// again. Blank or absent: the agent reads ASK_POSTPONED_TEXT.
export interface AskPostponeReq {
  text?: string;
  // "... and automate" (task 33891b5b): the member's words for the rule;
  // "" asks the agent to propose it. Absent: no automate.
  automate?: string;
  // The agent's suggested rule as the card showed it (task 4898c572): the
  // line is saved before the answer goes. Not with automate.
  rule?: AskRuleSave;
  device?: string;
  // The ask's updatedAt as the member read it (task 41d23a98): 409
  // ask_changed when the ask changed since. Absent: not checked.
  updatedAt?: number;
  // The try's id, a browser's only: the same id again from the same member is
  // the same answer (task c7fadbcf), so it is taken once.
  clientMessageId?: string;
}
// What an agent reads back: the member wire plus the target's username.
// member is null for an office secret request, which is for every owner.
// member is the first of `members` (task 9461c464), for older readers.
export type AskAgentWire = AskMemberWire & { member: string | null };
// A closed ask (task ff590b5e): the agent wire plus how it closed. `by` is
// the answering member's username, null when there is none or it is gone.
export type AskClosedWire = AskAgentWire & {
  closed: {
    at: number;
    outcome: AskOutcome;
    by: string | null;
    answer?: string;
    taskId?: string;
    app?: string;
    // "... and automate" (task 33891b5b): the member's words for the rule,
    // "" when the agent proposes it.
    automate?: string;
    // The instructions line the member saved for it (task 1b4dfa91).
    rule?: string;
  };
  // What happened before the close, oldest first (task 62aa552f).
  events: AskEventWire[];
};
// An ask event as a route sends it: the member who asked for a rewrite,
// withdrew it, acked a paged ask, answered with automate or changed the
// priority, by username, null when gone.
export type AskEventWire =
  | Exclude<
      AskEvent,
      {
        kind:
          | "edited"
          | "simplify_requested"
          | "simplify_withdrawn"
          | "acked"
          | "answered"
          | "reopened";
      }
    >
  // `by` only on a member's priority change (task a3c2da07).
  | (Omit<Extract<AskEvent, { kind: "edited" }>, "byUserId"> & {
      by?: string | null;
    })
  // An answer with "... and automate" (task 1b4dfa91).
  | ({ kind: "answered"; by: string | null } & Omit<
      Extract<AskEvent, { kind: "answered" }>,
      "kind" | "byUserId"
    >)
  | {
      kind: "simplify_requested" | "simplify_withdrawn" | "acked" | "reopened";
      at: number;
      by: string | null;
      // A rewrite request's words (simplify_requested only).
      text?: string;
      // A "Rewrite and automate" (task 33891b5b): the rule's words.
      automate?: string;
    };
export interface AskHistoryRes {
  asks: AskClosedWire[];
  // The `before` of the next page; null when there is none.
  nextBefore: number | null;
}
// An entry of an agent's ask log (task 302e7ea4), newest first: the event
// as a route sends it, with its ask and its place in the log. A closed
// event's `by` is the answering member's username, null when there is none
// or it is gone.
export type AskLogEventWire = { seq: number; askId: string } & (
  | AskEventWire
  | ({ kind: "closed"; by: string | null } & Omit<AskClosure, "byUserId">)
);
export interface AskEventsRes {
  events: AskLogEventWire[];
  // The `before` of the next page; null when there is none.
  nextBefore: number | null;
}
