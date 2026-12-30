// The messages that agents posted on their Discord and Telegram routes (task
// bf6e1771), so an agent can edit or delete its own message and no other:
// the bot could change the messages of every agent. One file per route,
// <member's app directory>/posted/<routeId>.json, with the last
// POSTED_PER_ROUTE_MAX messages and their texts, 0600 and written
// atomically. It goes with the route.

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from "fs";
import { join } from "path";
import { writeSyncedFileSync } from "../persistence/base.ts";

export const POSTED_PER_ROUTE_MAX = 100;

export interface PostedMessage {
  routeId: string;
  agentId: string;
  // The bot that posted it.
  botId: string;
  // The Discord channel or thread, or the Telegram chat, it is in.
  place: string;
  // The app's message ids. More than one only for a Telegram album: a
  // message per file, the text on the last.
  ids: string[];
  // As the agent wrote it, without the route's prefix.
  text: string;
  // The texts of edits whose end is not known: the message may show one of
  // them instead of `text`.
  pending?: string[];
  // It has files.
  files?: true;
  // The ask whose Send posted it.
  askId?: string;
  at: number;
}

// What names a message to change: found only when all of it matches.
export interface PostedQuery {
  routeId: string;
  messageId: string;
  agentId: string;
  botId: string;
  // Compared when given.
  place?: string;
}

// An edit under way: its text is on disk among the pending ones, so a
// restart or a lost answer leaves the message marked. Neither call throws; a
// write that fails leaves the text pending.
export interface PostedEdit {
  // The message shows the new text now.
  done(): void;
  // The app refused the edit: the pending texts are as before it.
  refused(): void;
}

export interface PostedStore {
  // Never throws: the message went out. Does nothing when the route is gone,
  // or when the message is in the list already.
  add(userId: string, message: PostedMessage): void;
  find(userId: string, query: PostedQuery): PostedMessage | null;
  // The message that the Send of an ask posted.
  byAsk(userId: string, routeId: string, askId: string): PostedMessage | null;
  // Saves the new text as pending. Null when that could not be saved: the
  // edit must then not go out.
  beginEdit(
    userId: string,
    routeId: string,
    messageId: string,
    text: string,
  ): PostedEdit | null;
  // The message is gone from the app. Never throws.
  remove(userId: string, routeId: string, messageId: string): void;
}

export interface PostedStoreDeps {
  // The app's name in a log line.
  app: string;
  // The member's directory of the app; throws for a bad user id.
  dir(userId: string): string;
  // Whether the member still has the route.
  hasRoute(userId: string, routeId: string): boolean;
}

const POSTED_DIR = "posted";

// A route id names a file: only one the server mints (d_1a2b, t_1a2b).
const ROUTE_ID_RE = /^[A-Za-z0-9_-]+$/;

const isStrings = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === "string");

function isPosted(v: unknown): v is PostedMessage {
  if (typeof v !== "object" || v === null) return false;
  const m = v as Record<string, unknown>;
  return (
    typeof m.routeId === "string" &&
    typeof m.agentId === "string" &&
    typeof m.botId === "string" &&
    typeof m.place === "string" &&
    isStrings(m.ids) &&
    m.ids.length > 0 &&
    typeof m.text === "string" &&
    (m.pending === undefined || isStrings(m.pending)) &&
    (m.askId === undefined || typeof m.askId === "string") &&
    typeof m.at === "number"
  );
}

// The route is gone: its list goes, with the copy that a failed write can
// leave. `dir` is the member's directory of the app. Never throws.
export function removePosted(dir: string, routeId: string): void {
  if (!ROUTE_ID_RE.test(routeId)) return;
  const file = join(dir, POSTED_DIR, `${routeId}.json`);
  for (const path of [file, tmpOf(file)])
    try {
      rmSync(path, { force: true });
    } catch (error) {
      console.error(
        `[messaging] the messages of a removed route were not deleted (${codeOf(error)})`,
      );
    }
}

const tmpOf = (file: string) => `${file}.tmp`;

// The code only: the error's message can hold a path.
const codeOf = (error: unknown) =>
  (error as NodeJS.ErrnoException | null)?.code ?? "error";

export function createPostedStore(deps: PostedStoreDeps): PostedStore {
  // Oldest first. A file that is not there or does not parse reads as empty.
  function read(userId: string, routeId: string): PostedMessage[] {
    if (!ROUTE_ID_RE.test(routeId)) return [];
    try {
      const raw: unknown = JSON.parse(
        readFileSync(
          join(deps.dir(userId), POSTED_DIR, `${routeId}.json`),
          "utf8",
        ),
      );
      return Array.isArray(raw) ? raw.filter(isPosted) : [];
    } catch {
      return [];
    }
  }

  // Whether the list is on disk now. Never for a route that is gone (removed
  // while the app answered), nor for a member whose directory is gone: a
  // late write must not bring the texts back.
  function write(
    userId: string,
    routeId: string,
    messages: PostedMessage[],
  ): boolean {
    try {
      const dir = deps.dir(userId);
      if (
        !ROUTE_ID_RE.test(routeId) ||
        !existsSync(dir) ||
        !deps.hasRoute(userId, routeId)
      )
        return false;
      mkdirSync(join(dir, POSTED_DIR), { recursive: true, mode: 0o700 });
      const file = join(dir, POSTED_DIR, `${routeId}.json`);
      const tmp = tmpOf(file);
      writeSyncedFileSync(tmp, JSON.stringify(messages) + "\n", 0o600);
      renameSync(tmp, file);
      return true;
    } catch (error) {
      console.error(
        `[${deps.app}] the list of posted messages was not saved (${codeOf(error)})`,
      );
      return false;
    }
  }

  // Saves the message with `change` applied; false when it is not in the
  // list or not saved.
  function update(
    userId: string,
    routeId: string,
    messageId: string,
    change: (message: PostedMessage) => PostedMessage,
  ): boolean {
    const messages = read(userId, routeId);
    const index = messages.findIndex((m) => m.ids.includes(messageId));
    if (index < 0) return false;
    messages[index] = change(messages[index]);
    return write(userId, routeId, messages);
  }

  const withPending = (
    { pending: _, ...message }: PostedMessage,
    pending: string[],
  ): PostedMessage => (pending.length > 0 ? { ...message, pending } : message);

  return {
    add(userId, message) {
      // Another bot, or another chat, counts its own Telegram message ids: an
      // old message with an id of this one goes, so an id names one message.
      const same = (m: PostedMessage) =>
        m.ids.some((id) => message.ids.includes(id));
      const messages = read(userId, message.routeId);
      if (
        messages.some(
          (m) =>
            same(m) && m.botId === message.botId && m.place === message.place,
        )
      )
        return;
      const next = [...messages.filter((m) => !same(m)), message];
      write(userId, message.routeId, next.slice(-POSTED_PER_ROUTE_MAX));
    },

    find(userId, query) {
      const found = read(userId, query.routeId).find((m) =>
        m.ids.includes(query.messageId),
      );
      return found &&
        found.routeId === query.routeId &&
        found.agentId === query.agentId &&
        found.botId === query.botId &&
        (query.place === undefined || found.place === query.place)
        ? found
        : null;
    },

    byAsk: (userId, routeId, askId) =>
      read(userId, routeId).find((m) => m.askId === askId) ?? null,

    beginEdit(userId, routeId, messageId, text) {
      let before: string[] = [];
      const saved = update(userId, routeId, messageId, (m) => {
        before = m.pending ?? [];
        return before.includes(text) ? m : withPending(m, [...before, text]);
      });
      if (!saved) return null;
      return {
        done: () => {
          update(userId, routeId, messageId, (m) =>
            withPending({ ...m, text }, []),
          );
        },
        refused: () => {
          update(userId, routeId, messageId, (m) => withPending(m, before));
        },
      };
    },

    remove(userId, routeId, messageId) {
      const messages = read(userId, routeId);
      const kept = messages.filter((m) => !m.ids.includes(messageId));
      if (kept.length < messages.length) write(userId, routeId, kept);
    },
  };
}
