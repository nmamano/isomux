// A member's Telegram files, in STATE_ROOT/telegram/<userId>/:
//   bot.json     - the connected bot and its token (a credential store:
//                  server/credential-store-paths.ts, excluded from backups)
//   routes.json  - the chats routed to agents
//   offset.json  - the last update id the poll loop consumed
//   files/       - attachments downloaded from a chat (0600, capped)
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
  writeFileSync,
} from "fs";
import { join } from "path";
import { WHATSAPP_ID_RING_MAX, type IdRing } from "../whatsapp/routes-store.ts";
import { isTelegramChatId, type TelegramRoute } from "../../shared/telegram.ts";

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
const FILES_DIR = "files";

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
    const raw = JSON.parse(readFileSync(path, "utf8")) as Partial<StoredTelegramBot>;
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
  writeFileSync(tmp, JSON.stringify(bot, null, 2), { mode: 0o600 });
  renameSync(tmp, path);
}

export function removeBot(stateRoot: string, userId: string): void {
  rmSync(telegramMemberDir(stateRoot, userId), { recursive: true, force: true });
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
        typeof r.name === "string"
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
  writeFileSync(tmp, JSON.stringify(routes, null, 2), { mode: 0o600 });
  renameSync(tmp, path);
}

// The offset Telegram should start after: 0 means "from the first update it
// still holds".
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
  writeFileSync(tmp, JSON.stringify({ offset }), { mode: 0o600 });
  renameSync(tmp, path);
}

export function openSeenRing(stateRoot: string, userId: string): IdRing {
  const dir = telegramMemberDir(stateRoot, userId);
  ensureDir(dir);
  const file = join(dir, "seen.json");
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
      writeFileSync(tmp, JSON.stringify(ids), { mode: 0o600 });
      renameSync(tmp, file);
    },
  };
}

// Attachment files are kept beside the member's state, one per Telegram file
// id, and the directory is swept to ATTACHMENT_KEEP_MAX entries so a busy
// chat cannot fill the disk.
export const ATTACHMENT_KEEP_MAX = 20;

export function saveAttachment(
  stateRoot: string,
  userId: string,
  fileId: string,
  extension: string,
  bytes: Uint8Array,
): string {
  const dir = join(telegramMemberDir(stateRoot, userId), FILES_DIR);
  ensureDir(dir);
  const safeExt = /^\.[a-z0-9]{1,8}$/i.test(extension) ? extension : ".bin";
  const name = `${fileId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40)}${safeExt}`;
  const path = join(dir, name);
  writeFileSync(path, bytes, { mode: 0o600 });
  try {
    const entries = readdirSync(dir)
      .map((entry) => ({
        entry,
        at: Bun.file(join(dir, entry)).lastModified,
      }))
      .sort((a, b) => a.at - b.at);
    while (entries.length > ATTACHMENT_KEEP_MAX) {
      const oldest = entries.shift();
      if (oldest) rmSync(join(dir, oldest.entry), { force: true });
    }
  } catch {
    // A sweep failure must not lose the file that was just saved.
  }
  return path;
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
