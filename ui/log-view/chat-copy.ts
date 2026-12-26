// The text of chat entries for the copy buttons: one entry, a run of entries,
// or a whole chat.
import type { LogEntry } from "../../shared/types.ts";
import { isNoUpdateReply } from "../../shared/no-update.ts";
import type { Translator } from "../../shared/i18n/translate.ts";
import type { ToolEntryIndex } from "./tool-call-groups.ts";
import {
  markdownToPlainText,
  unescapeDollars,
  type ChatCopyFormat,
} from "./plain-copy.ts";
import {
  describeMessageSender,
  isViewerMessage,
  senderIsHuman,
} from "./message-sender.tsx";

export function findMatchingToolResult(
  toolCallEntry: LogEntry,
  turnEntries: LogEntry[] | undefined,
  index: ToolEntryIndex | null,
): LogEntry | undefined {
  const toolId = toolCallEntry.metadata?.toolId;
  if (!toolId) return undefined;
  if (index) return index.resultByToolUseId.get(toolId);
  if (!turnEntries) return undefined;
  return turnEntries.find(
    (e) => e.kind === "tool_result" && e.metadata?.toolUseId === toolId,
  );
}

// What a turn's copy takes from one entry, or null for an entry it skips (a
// reply that is only the no-update keyword among them).
function copyPart(e: LogEntry): string | null {
  if (e.kind === "user_message") return e.content;
  if (e.kind === "text")
    return isNoUpdateReply(e) ? null : unescapeDollars(e.content);
  if (e.kind === "tool_call")
    return `**${e.content}**\n${toolInputText(e.metadata?.input)}`;
  return null;
}

// Whether serializeEntries has anything to copy from these entries.
export function hasCopyableEntry(entries: LogEntry[]): boolean {
  return entries.some((e) => copyPart(e) !== null);
}

/** Serialize visible conversation entries for the clipboard. */
export function serializeEntries(
  i18n: Translator,
  entries: LogEntry[],
): string {
  const parts: string[] = [];
  for (const e of entries) {
    const part = copyPart(e);
    if (part !== null) parts.push(part);
  }
  return parts.join("\n\n");
}

// What the chat bar's Copy puts on the clipboard: the member and agent
// messages, the viewer's own messages, everything serializeEntries copies, or
// the last exchange. `self` is the viewer's name; only myMessages reads it.
// labelSpeakers names who said what and applies `format`.
export type ChatCopyScope =
  "messages" | "myMessages" | "everything" | "lastExchange";

export function chatCopyText(
  i18n: Translator,
  entries: LogEntry[],
  scope: ChatCopyScope,
  {
    self,
    agentName,
    format,
  }: {
    self?: string | null;
    agentName: string;
    format: ChatCopyFormat;
  },
): string {
  return labelSpeakers(
    i18n,
    chatCopyEntries(entries, scope, self),
    agentName,
    format,
  );
}

export function chatCopyEntries(
  entries: LogEntry[],
  scope: ChatCopyScope,
  self: string | null | undefined,
): LogEntry[] {
  if (scope === "myMessages") {
    // A viewer with no name (an office without sign-in) gets every message a
    // member sent.
    const anyMember = !self?.trim();
    return entries.filter(
      (e) =>
        e.kind === "user_message" &&
        senderIsHuman(e.metadata) &&
        (anyMember || isViewerMessage(e.metadata, self)),
    );
  }
  if (scope === "messages")
    return entries.filter(
      (e) => e.kind === "user_message" || e.kind === "text",
    );
  if (scope === "lastExchange") {
    // A turn starts at any incoming message, whoever sent it: an agent that
    // other agents drive has its last member message hours back.
    const start = entries.findLastIndex((e) => e.kind === "user_message");
    return entries.slice(Math.max(start, 0));
  }
  return entries;
}

// serializeEntries' blocks, each run of one speaker opened by its name: the
// name the chat header shows for a message, `agentName` for the agent's own
// entries. In Markdown the name is bold and a blank line follows, so the
// content's own Markdown (a list, a table) still starts a block. A member's
// message stays as typed in both formats: the chat does not render it.
function labelSpeakers(
  i18n: Translator,
  entries: LogEntry[],
  agentName: string,
  format: ChatCopyFormat,
): string {
  const parts: string[] = [];
  let speaker: string | undefined;
  for (const e of entries) {
    let block: string;
    let who: string;
    if (e.kind === "user_message") {
      block = e.content;
      who =
        describeMessageSender(i18n, e.metadata).label ?? i18n.t("common.you");
    } else if (e.kind === "text" && !isNoUpdateReply(e)) {
      block =
        format === "plain"
          ? markdownToPlainText(e.content)
          : unescapeDollars(e.content);
      who = agentName;
    } else if (e.kind === "tool_call") {
      const name = format === "plain" ? e.content : `**${e.content}**`;
      block = `${name}\n${toolInputText(e.metadata?.input)}`;
      who = agentName;
    } else continue;
    if (who !== speaker) {
      speaker = who;
      if (format === "plain") block = `${who}:\n${block}`;
      else parts.push(`**${escapeMarkdown(who)}:**`);
    }
    parts.push(block);
  }
  return parts.join("\n\n");
}

function toolInputText(input: unknown): string {
  return typeof input === "string" ? input : JSON.stringify(input, null, 2);
}

// A backslash before each ASCII punctuation mark, so a name such as "my_bot*"
// stays literal inside the bold.
function escapeMarkdown(text: string): string {
  return text.replace(/[!-/:-@[-`{-~]/g, "\\$&");
}
