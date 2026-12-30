// The recent messages of each routed WhatsApp chat on disk (task 682fd65a),
// in STATE_ROOT/whatsapp/<userId>/chats/<chat>.json: the last
// WHATSAPP_CHAT_LOG_MAX messages, the agents' own sends too. A delivery
// (inbound.ts) takes every line not yet delivered, so the lines that did not
// wake the agent survive a restart; messaging_read (replies.ts) reads the
// last lines. Files are 0600 and written atomically; nothing is written when
// the member's directory is gone (an unlink).

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from "fs";
import { join } from "path";
import { APP_MESSAGE_MAX_CHARS } from "../app-message-limits.ts";
import { cutTo, escapedLength } from "../messaging/block-json.ts";
import {
  mediaField,
  messageKindOf,
  type WhatsAppMediaRef,
  type WhatsAppMessageKind,
} from "./protocol.ts";
import { memberDir } from "./store.ts";
import { writeSyncedFileSync } from "../persistence/base.ts";

export const WHATSAPP_CHAT_LOG_MAX = 100;
export const CHAT_LOG_FILE_NAME_MAX = 200;
const CHATS_DIR = "chats";

// A contact (<digits>@s.whatsapp.net or <digits>@lid) or a group (@g.us).
// Only such an id is a file name.
export const WHATSAPP_CHAT_RE =
  /^(?:[0-9]{5,20}@(?:s\.whatsapp\.net|lid)|[0-9-]{5,40}@g\.us)$/;

export interface SavedFile {
  agentId: string;
  name: string;
}

export interface ChatLogLine {
  // The WhatsApp message id.
  id: string;
  ts: number;
  // The sender as a delivery names it (inbound.ts senderOf).
  from: string;
  fromMe: boolean;
  // Cut to APP_MESSAGE_MAX_CHARS at append.
  text: string;
  // A message that is not plain text (protocol.ts), and a document's name,
  // cut to CHAT_LOG_FILE_NAME_MAX at append.
  kind?: WhatsAppMessageKind;
  fileName?: string;
  // The message's file, until the line is delivered (protocol.ts).
  media?: WhatsAppMediaRef;
  // The file as saved, and the agent whose files hold it: after the row
  // moves, the name says nothing to the new agent.
  saved?: SavedFile;
  // Went to the agent in a delivery.
  delivered?: true;
  // An agent's own send: never delivered.
  agent?: true;
}

export interface ChatLog {
  // Oldest first.
  lines(): ChatLogLine[];
  // Adds the line and saves the log; the oldest line goes past the cap.
  // False, with no change, when the id is already logged.
  append(line: ChatLogLine): boolean;
  // Sets the flag on each logged line with one of the ids, with its saved
  // file by id, removes the line's media, and saves once.
  mark(
    ids: Iterable<string>,
    flag: "delivered" | "agent",
    saved?: ReadonlyMap<string, SavedFile>,
  ): void;
}

function isLine(v: unknown): v is ChatLogLine {
  if (typeof v !== "object" || v === null) return false;
  const l = v as Record<string, unknown>;
  return (
    typeof l.id === "string" &&
    typeof l.ts === "number" &&
    typeof l.from === "string" &&
    typeof l.fromMe === "boolean" &&
    typeof l.text === "string"
  );
}

function savedFileOf(v: unknown): SavedFile | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const { agentId, name } = v as Record<string, unknown>;
  return typeof agentId === "string" && typeof name === "string"
    ? { agentId, name }
    : undefined;
}

// Only the known kinds, and the flags that are exactly true. The media stays
// only on a line that a delivery can still take.
function cleanLine(l: ChatLogLine): ChatLogLine {
  const saved = savedFileOf(l.saved);
  const open = l.delivered !== true && l.agent !== true;
  return {
    id: l.id,
    ts: l.ts,
    from: l.from,
    fromMe: l.fromMe,
    text: l.text,
    ...(typeof l.kind === "string" ? { kind: messageKindOf(l.kind) } : {}),
    ...(typeof l.fileName === "string" && l.fileName
      ? { fileName: l.fileName }
      : {}),
    ...(open ? mediaField(l.kind, l.media) : {}),
    ...(saved ? { saved } : {}),
    ...(l.delivered === true ? { delivered: true as const } : {}),
    ...(l.agent === true ? { agent: true as const } : {}),
  };
}

function logFile(stateRoot: string, userId: string, chat: string): string {
  return join(memberDir(stateRoot, userId), CHATS_DIR, `${chat}.json`);
}

// Each call reads the file again: the inbound path and the replies hold
// their own handles on the same log.
export function openChatLog(
  stateRoot: string,
  userId: string,
  chat: string,
): ChatLog {
  const valid = WHATSAPP_CHAT_RE.test(chat);
  const file = valid ? logFile(stateRoot, userId, chat) : "";

  function read(): ChatLogLine[] {
    if (!valid) return [];
    try {
      const raw: unknown = JSON.parse(readFileSync(file, "utf8"));
      return Array.isArray(raw) ? raw.filter(isLine).map(cleanLine) : [];
    } catch {
      return [];
    }
  }

  // Writes nothing when the member's directory is gone, so a late write
  // never brings back an unlinked session.
  function write(lines: ChatLogLine[]): void {
    const dir = memberDir(stateRoot, userId);
    if (!valid || !existsSync(dir)) return;
    mkdirSync(join(dir, CHATS_DIR), { recursive: true, mode: 0o700 });
    const tmp = `${file}.tmp`;
    writeSyncedFileSync(tmp, JSON.stringify(lines) + "\n", 0o600);
    renameSync(tmp, file);
  }

  return {
    lines: read,
    append(line) {
      const lines = read();
      if (lines.some((l) => l.id === line.id)) return false;
      const text =
        line.text.length > APP_MESSAGE_MAX_CHARS
          ? cutTo(line.text, APP_MESSAGE_MAX_CHARS)
          : line.text;
      const fileName =
        line.fileName && escapedLength(line.fileName) > CHAT_LOG_FILE_NAME_MAX
          ? cutTo(line.fileName, CHAT_LOG_FILE_NAME_MAX)
          : line.fileName;
      lines.push(cleanLine({ ...line, text, fileName }));
      while (lines.length > WHATSAPP_CHAT_LOG_MAX) lines.shift();
      write(lines);
      return true;
    },
    mark(ids, flag, saved) {
      const want = new Set(ids);
      const lines = read();
      let changed = false;
      for (const l of lines)
        if (want.has(l.id) && l[flag] !== true) {
          l[flag] = true;
          const file = saved?.get(l.id);
          if (file) l.saved = file;
          delete l.media;
          changed = true;
        }
      if (changed) write(lines);
    },
  };
}

export function removeChatLog(
  stateRoot: string,
  userId: string,
  chat: string,
): void {
  if (!WHATSAPP_CHAT_RE.test(chat)) return;
  rmSync(logFile(stateRoot, userId, chat), { force: true });
}
