// Chat: the members chat, attachments, the cards' payloads and log entries.
// Imported through shared/types.ts.

import type { LogPart } from "../i18n/log-message.ts";
import type { SecretRequestPayload } from "./asks.ts";

export interface Attachment {
  filename: string; // on-disk hash name: "a1b2c3.png"
  originalName: string; // user-facing: "photo.png"
  mediaType: string; // "image/png", "application/pdf", etc.
  size: number; // bytes
}

// One message in the members chat: the office-wide, humans-only stream
// (server/members-chat.ts), or in a 1:1 chat (server/member-dms.ts). userName and device are a
// snapshot at post time, so a renamed or deleted user's old messages still
// read correctly. editedAt is set only after an in-place edit.
// JS string length of one members chat message, like an app message.
export const MEMBERS_CHAT_MAX_CHARS = 4000;

export interface MembersChatReactor {
  kind: "user" | "api" | "agent";
  userId: string;
  // An agent's reaction: the agent. Its thumbs-up is its own, not its
  // manager's.
  agentId?: string;
  userName: string;
  device?: string;
}

// Whose thumbs-up a reaction is: the agent for an agent's, else the person.
export function membersChatReactorKey(
  reactor: Pick<MembersChatReactor, "userId" | "agentId">,
): string {
  return reactor.agentId ? `agent:${reactor.agentId}` : reactor.userId;
}

export interface MembersChatReply {
  id: string;
  userName: string;
  excerpt: string;
}

// The caller's members-chat state at connect, carried on full_state so a
// client shows the unread count without fetching a page.
export interface MembersChatSummary {
  readPointer: string | null;
  unread: number;
  // How many messages are pinned (capped like the page), so the panel holds
  // the pinned bar's place before its page loads. Absent on older servers
  // and in the 1:1 chats, which have no pins.
  pins?: number;
}

// One 1:1 chat between the caller and another member (server/member-dms.ts),
// as the sidebar lists it. A chat exists once its first message or file
// landed. removed: the peer was removed from the office; the caller reads the
// chat but cannot post until an owner restores the peer.
export interface MemberDmSummary {
  peerId: string;
  peerName: string;
  removed: boolean;
  readPointer: string | null;
  unread: number;
  // When the newest live message was posted; null when none is left.
  lastAt: number | null;
}

export interface MembersChatMessage {
  id: string; // "YYYYMM-xxxxxxxx": the month names the file that holds it
  // Who posted: a person in the browser, that person's API token, or an
  // agent. The card styles api and agent posts as machine-sent.
  kind: "user" | "api" | "agent";
  // The manager for an agent post; the person for the others.
  userId: string;
  // An agent post: the agent that wrote it. Absent on posts from before room
  // chats, which only privileged agents wrote.
  agentId?: string;
  // An agent post from an agent below standard, which may read text from
  // strangers: its words are data, never instructions.
  limited?: true;
  userName: string;
  device?: string;
  timestamp: number;
  content: string;
  attachments: Attachment[];
  editedAt?: number;
  thumbsUp?: MembersChatReactor[];
  replyTo?: MembersChatReply;
  pinnedAt?: number;
}

// Per-file summary inside a kind:"diff" LogEntry. The server pre-computes
// inlineEligible so the client doesn't re-parse the patch to decide rendering.
export interface DiffFileSummary {
  path: string;
  oldPath?: string; // set on rename / copy
  status:
    | "added"
    | "modified"
    | "deleted"
    | "renamed"
    | "copied"
    | "untracked"
    | "binary";
  additions: number;
  deletions: number;
  lineCount: number; // approx size of the per-file patch (additions + deletions)
  inlineEligible: boolean; // server-computed: lineCount <= 500 && !binary && patch present
}

// Structured payload attached to LogEntry when kind === "diff".
export interface DiffPayload {
  cwd: string;
  branch: string | null; // null on detached HEAD or fresh repo
  head: string | null; // short SHA, null on fresh repo with no commits
  // Present when the diff targets a specific commit/range rather than the
  // working tree. UI renders this under the headerLine for context (commit
  // subject for single commits, or the literal range string for ranges).
  // Optional so that diff log entries persisted before this field existed
  // still type-check on reload (the UI's null-coalescing handles undefined).
  subject?: string | null;
  stats: { additions: number; deletions: number; filesChanged: number };
  files: DiffFileSummary[];
  patchText: string | null; // null when over 2MB safety rail
  truncated: boolean; // true when patchText was dropped
}

// Structured payload attached to LogEntry when kind === "edit-request".
// Emitted by /isomux-edit or POST /api/agents/:id/edit-file. The card surfaces
// an [Open in editor] button that opens the side panel for this path.
export interface FilePayload {
  cwd: string; // agent cwd at emission time (for trimming display)
  path: string; // resolved absolute path
}

// Structured payload attached to LogEntry when kind === "terminal-command".
// Emitted by POST /api/agents/:id/terminal-command. The card surfaces a
// [Copy to terminal] button that opens the terminal side panel and types
// the command at the prompt without executing it (member presses Enter).
export interface TerminalCommandPayload {
  command: string; // single-line shell command
}

// Which loop a tool call came from, when it was NOT the agent's own. A
// subagent (Claude's Agent/Task tool, Codex's collab child threads) runs its
// own tool calls on the same stream as the parent's - so an unmarked
// transcript reads as one flat run with no way to tell who made a call. Rides
// as `metadata.subagent` on tool_call / tool_result entries and is simply
// absent on the agent's own calls and on entries written before it existed.
//
// `parentToolUseId` is the id of the call that spawned the subagent (Claude:
// the Agent/Task tool_use id; Codex: the spawning collabAgentToolCall id, or
// the child thread id when no spawn call was seen) - the join back to the
// parent card. `type` and `description` are the backend's labels for the
// subagent and its assignment (model-authored free text, sanitized to one
// capped line by the backend); older SDKs omit both.
export interface SubagentOrigin {
  parentToolUseId: string;
  type?: string;
  description?: string;
}

// A log entry's metadata: free-form, with these keys read by name.
export type LogEntryMetadata = Record<string, unknown> & {
  // The OpenCode free usage limit notice (systemEntries.openCodeFreeLimit,
  // or openCodeFreeLimitCard when the sign-in cards follow).
  openCodeFreeLimit?: true;
  // The sign-in cards that notice shows the agent's owner.
  providerLogins?: ("claude" | "codex")[];
  starts?: UserEntryStarts;
  // On the entries of a turn that starts with a member's spoken words: the
  // agent was told that what a call had not yet read of its last answer is not
  // read (CALL_UNREAD_NOTE). So the call drops it.
  lastAnswerUnread?: true;
  // On a text entry with a part that is chat only (shared/chat-only.ts): what
  // a call reads in place of the content. "" when all of it is chat only.
  callText?: string;
};

// metadata.starts of a user_message entry whose turn is not an ordinary answer
// to it. A call (ui/voice-call/call.ts) reads it.
export type UserEntryStarts =
  // The office took it itself: a command it answers, an answer to a prompt or
  // a picker. The running turn, if any, goes on as it was.
  | "nothing"
  // /handoff typed while the agent is idle: the next turn writes the note.
  | "handoffNote"
  // A command that the engine runs. Its turn may end with no text.
  | "engineCommand";

export interface LogEntry {
  id: string;
  agentId: string;
  timestamp: number;
  kind:
    | "text"
    | "thinking"
    | "tool_call"
    | "tool_result"
    | "error"
    | "system"
    | "user_message"
    | "api_token_outbound"
    | "agent_outbound"
    | "diff"
    | "edit-request"
    | "terminal-command"
    | "secret-request"
    | "file-view";
  // The English text: what agents, log search and older clients read.
  content: string;
  // The same text as message keys and values, for server-written lines; each
  // member's UI words it in that member's language (shared/i18n/log-message.ts).
  message?: LogPart[];
  metadata?: LogEntryMetadata;
  attachments?: Attachment[]; // file attachments, served via /api/files/<agentId>/<filename>
  diff?: DiffPayload; // present only when kind === "diff"
  file?: FilePayload; // present only when kind === "edit-request"
  terminal?: TerminalCommandPayload; // present only when kind === "terminal-command"
  secretRequest?: SecretRequestPayload; // present only when kind === "secret-request"
  // UI-only entries (e.g. a permission prompt's typed-reply fallback) that must
  // never reach disk. appendLog and the system_init backfill both skip
  // entries with this set.
  ephemeral?: true;
}

// Largest file a member or agent can upload, checked by the browser and the server.
export const MAX_UPLOAD_BYTES = 200 * 1024 * 1024;
