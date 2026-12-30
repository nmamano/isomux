// A member's Telegram files, in STATE_ROOT/telegram/<userId>/:
//   bot.json     - the connected bot and its token (a credential store:
//                  server/credential-store-paths.ts, excluded from backups)
//   routes.json  - the chats routed to agents
//   offset.json  - the next update id the poll loop asks for, of the bot in
//                  bot.json
//   seen.json    - the last updates delivered, by any bot the member had
//                  since the last disconnect, against a repeat
//   chats.json   - the chats the bot has seen, newest first, capped
//   sent.json    - the reply drafts that went out, against a second Send
// Files are 0600 and written atomically. A file that does not parse reads as
// empty, never as a crash.
//
// The offset is the whole delivery guarantee. Telegram repeats an update
// until the next getUpdates names a higher offset, so the loop writes the
// offset only after the update has been handed to the agent. A crash then
// redelivers (the seen ring suppresses the duplicate) and never loses.

import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
} from "fs";
import { join } from "path";
import { WHATSAPP_ID_RING_MAX, type IdRing } from "../whatsapp/routes-store.ts";
import {
  isTelegramChatId,
  TELEGRAM_CHATS_SEEN_MAX,
  type TelegramChatSeen,
  type TelegramRoute,
} from "../../shared/telegram.ts";
import { writeSyncedFileSync } from "../persistence/base.ts";

export interface StoredTelegramBot {
  id: string;
  username: string;
  name: string;
  token: string;
  addedAt: number;
}

const BOT_FILE = "bot.json";
const ROUTES_FILE = "routes.json";
const OFFSET_FILE = "offset.json";
const CHATS_FILE = "chats.json";
const SEEN_FILE = "seen.json";
export const SENT_FILE = "sent.json";
// Telegram's own limit on a chat title.
const CHAT_TITLE_MAX = 128;

export function telegramRoot(stateRoot: string): string {
  return join(stateRoot, "telegram");
}

// A user id names a directory: refuse anything that could leave the root.
export function telegramMemberDir(stateRoot: string, userId: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(userId))
    throw new Error("invalid user id for a Telegram directory");
  return join(telegramRoot(stateRoot), userId);
}

function ensureDir(path: string): void {
  mkdirSync(path, { recursive: true, mode: 0o700 });
}

export function readBot(
  stateRoot: string,
  userId: string,
): StoredTelegramBot | null {
  const path = join(telegramMemberDir(stateRoot, userId), BOT_FILE);
  try {
    const raw = JSON.parse(
      readFileSync(path, "utf8"),
    ) as Partial<StoredTelegramBot>;
    if (
      typeof raw.id !== "string" ||
      typeof raw.token !== "string" ||
      typeof raw.username !== "string"
    )
      return null;
    return {
      id: raw.id,
      username: raw.username,
      name: typeof raw.name === "string" ? raw.name : raw.username,
      token: raw.token,
      addedAt: typeof raw.addedAt === "number" ? raw.addedAt : 0,
    };
  } catch {
    return null;
  }
}

export function writeBot(
  stateRoot: string,
  userId: string,
  bot: StoredTelegramBot,
): void {
  const dir = telegramMemberDir(stateRoot, userId);
  ensureDir(dir);
  const path = join(dir, BOT_FILE);
  const tmp = `${path}.${process.pid}.tmp`;
  writeSyncedFileSync(tmp, JSON.stringify(bot, null, 2), 0o600);
  renameSync(tmp, path);
}

export function removeBot(stateRoot: string, userId: string): void {
  rmSync(telegramMemberDir(stateRoot, userId), {
    recursive: true,
    force: true,
  });
}

export function readRoutes(stateRoot: string, userId: string): TelegramRoute[] {
  const path = join(telegramMemberDir(stateRoot, userId), ROUTES_FILE);
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as unknown;
    if (!Array.isArray(raw)) return [];
    return raw.filter((row): row is TelegramRoute => {
      if (!row || typeof row !== "object") return false;
      const r = row as Partial<TelegramRoute>;
      return (
        typeof r.id === "string" &&
        typeof r.chat === "string" &&
        isTelegramChatId(r.chat) &&
        typeof r.agentId === "string" &&
        typeof r.name === "string" &&
        (r.replyMode === "bot" ||
          r.replyMode === "read" ||
          r.replyMode === "ask")
      );
    });
  } catch {
    return [];
  }
}

export function writeRoutes(
  stateRoot: string,
  userId: string,
  routes: readonly TelegramRoute[],
): void {
  const dir = telegramMemberDir(stateRoot, userId);
  ensureDir(dir);
  const path = join(dir, ROUTES_FILE);
  const tmp = `${path}.${process.pid}.tmp`;
  writeSyncedFileSync(tmp, JSON.stringify(routes, null, 2), 0o600);
  renameSync(tmp, path);
}

// The next offset to ask Telegram for: the last consumed update id plus one.
// 0 means "from the first update it still holds".
export function readOffset(stateRoot: string, userId: string): number {
  const path = join(telegramMemberDir(stateRoot, userId), OFFSET_FILE);
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as { offset?: unknown };
    const value = raw.offset;
    return typeof value === "number" && Number.isFinite(value) && value >= 0
      ? Math.floor(value)
      : 0;
  } catch {
    return 0;
  }
}

// Called only after the update reached the agent.
export function writeOffset(
  stateRoot: string,
  userId: string,
  offset: number,
): void {
  const dir = telegramMemberDir(stateRoot, userId);
  ensureDir(dir);
  const path = join(dir, OFFSET_FILE);
  const tmp = `${path}.${process.pid}.tmp`;
  writeSyncedFileSync(tmp, JSON.stringify({ offset }), 0o600);
  renameSync(tmp, path);
}

// The updates delivered (seen.json), or with SENT_FILE the reply drafts that
// went out: the last WHATSAPP_ID_RING_MAX ids.
export function openSeenRing(
  stateRoot: string,
  userId: string,
  name: string = SEEN_FILE,
): IdRing {
  const dir = telegramMemberDir(stateRoot, userId);
  ensureDir(dir);
  const file = join(dir, name);
  let ids: string[] = [];
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as unknown;
    if (Array.isArray(raw))
      ids = raw.filter((id): id is string => typeof id === "string");
  } catch {
    ids = [];
  }
  const set = new Set(ids);
  return {
    has: (id) => set.has(id),
    add(id) {
      if (set.has(id)) return;
      ids.push(id);
      set.add(id);
      while (ids.length > WHATSAPP_ID_RING_MAX) set.delete(ids.shift()!);
      const tmp = `${file}.${process.pid}.tmp`;
      writeSyncedFileSync(tmp, JSON.stringify(ids), 0o600);
      renameSync(tmp, file);
    },
  };
}

// A member id list for the supervisor's boot sweep: one directory per member
// with a bot file.
export function listBotMembers(stateRoot: string): string[] {
  const root = telegramRoot(stateRoot);
  if (!existsSync(root)) return [];
  try {
    return readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .filter((name) => existsSync(join(root, name, BOT_FILE)));
  } catch {
    return [];
  }
}

// The chats the bot has seen (chats.json), newest first, at most
// TELEGRAM_CHATS_SEEN_MAX. They survive a restart, so the member can route a
// chat that wrote before it. A row keeps only what the card shows.
export function readChatsSeen(
  stateRoot: string,
  userId: string,
): TelegramChatSeen[] {
  const path = join(telegramMemberDir(stateRoot, userId), CHATS_FILE);
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as unknown;
    if (!Array.isArray(raw)) return [];
    const rows: TelegramChatSeen[] = [];
    for (const row of raw) {
      const r = (row ?? {}) as Partial<TelegramChatSeen>;
      if (
        typeof r.chat === "string" &&
        isTelegramChatId(r.chat) &&
        typeof r.type === "string" &&
        typeof r.title === "string" &&
        typeof r.lastAt === "number"
      )
        rows.push({
          chat: r.chat,
          type: r.type,
          title: r.title,
          lastAt: r.lastAt,
        });
    }
    return rows.slice(0, TELEGRAM_CHATS_SEEN_MAX);
  } catch {
    return [];
  }
}

// Records a chat as seen now: it moves to the front, and the oldest beyond
// the cap go.
export function rememberChatSeen(
  stateRoot: string,
  userId: string,
  chat: TelegramChatSeen,
): void {
  const row: TelegramChatSeen = {
    chat: chat.chat,
    type: chat.type.slice(0, 20),
    title: chat.title.slice(0, CHAT_TITLE_MAX),
    lastAt: chat.lastAt,
  };
  const next = [
    row,
    ...readChatsSeen(stateRoot, userId).filter((r) => r.chat !== row.chat),
  ].slice(0, TELEGRAM_CHATS_SEEN_MAX);
  writeChatsSeen(stateRoot, userId, next);
}

function writeChatsSeen(
  stateRoot: string,
  userId: string,
  rows: TelegramChatSeen[],
): void {
  const dir = telegramMemberDir(stateRoot, userId);
  ensureDir(dir);
  const path = join(dir, CHATS_FILE);
  const tmp = `${path}.${process.pid}.tmp`;
  writeSyncedFileSync(tmp, JSON.stringify(rows), 0o600);
  renameSync(tmp, path);
}

// A group became a supergroup: its row takes the new chat id and type. A row
// the new id already has wins, and the old row goes.
export function moveChatSeen(
  stateRoot: string,
  userId: string,
  from: string,
  to: string,
): void {
  if (!isTelegramChatId(to)) return;
  const rows = readChatsSeen(stateRoot, userId);
  if (!rows.some((row) => row.chat === from)) return;
  const next = rows.some((row) => row.chat === to)
    ? rows.filter((row) => row.chat !== from)
    : rows.map((row) =>
        row.chat === from ? { ...row, chat: to, type: "supergroup" } : row,
      );
  writeChatsSeen(stateRoot, userId, next);
}
