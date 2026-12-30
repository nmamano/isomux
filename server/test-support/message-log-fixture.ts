// The real message log (server/messaging/message-log.ts) on a database file of
// its own, and what a test reads of it. The database is made by
// openOfficeDatabase, as the office makes it.

import type { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MESSAGE_LOG_LIMIT_MAX,
  type MessageLogItem,
} from "../../shared/message-log.ts";
import { openOfficeDatabase } from "../audit-store.ts";
import {
  createMessageLog,
  type GapLog,
  type InboundLog,
  type LogChat,
  type MessageLog,
  type MessageNote,
  type QueueWait,
} from "../messaging/message-log.ts";

export const CHAT: LogChat = {
  userId: "u-alice",
  source: "telegram:555",
  routeId: "t_1",
  chat: "Family",
  agentId: "agent-a",
  agentName: "Helper",
};

// Message `id`, sent at `id` seconds when it is a number.
export const note = (
  id: string,
  over: Partial<MessageNote> = {},
): MessageNote => ({
  place: "chat-1",
  key: id,
  messageId: id,
  at: Number.isInteger(Number(id)) ? Number(id) * 1_000 : 1,
  role: "message",
  ...over,
});

const made: { db: Database; dir: string }[] = [];

export function removeMessageLogs(): void {
  for (const { db, dir } of made.splice(0)) {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

export interface TestMessageLog {
  db: Database;
  log: MessageLog;
  // What the agents' queues wait for now.
  wait: { now: QueueWait };
  // The members that the log said changed, in order. onChanged: what the
  // office does with it.
  changed: string[];
  onChanged: { now: () => void };
  // The same database after a restart of the office.
  nextRun(): TestMessageLog;
}

let runs = 0;

function over(db: Database): TestMessageLog {
  const wait: { now: QueueWait } = { now: { reason: "busy" } };
  const changed: string[] = [];
  const onChanged = { now: () => {} };
  const log = createMessageLog({
    db: () => db,
    run: `run-${++runs}`,
    queueWait: () => wait.now,
    changed: (userId) => {
      changed.push(userId);
      onChanged.now();
    },
  });
  return { db, log, wait, changed, onChanged, nextRun: () => over(db) };
}

export function testMessageLog(): TestMessageLog {
  const dir = mkdtempSync(join(tmpdir(), "message-log-"));
  const db = openOfficeDatabase(join(dir, "office.sqlite"));
  made.push({ db, dir });
  return over(db);
}

// Every row of the member, newest first.
export function rowsOf(log: MessageLog, userId: string): MessageLogItem[] {
  return log.list({
    scopes: [{ kind: "member", userId }],
    limit: MESSAGE_LOG_LIMIT_MAX,
  }).items;
}

// "<message id or gap>: <result> <reason>", oldest first.
export function said(log: MessageLog, userId: string): string[] {
  return rowsOf(log, userId)
    .reverse()
    .map((r) =>
      [`${r.messageId ?? "gap"}:`, r.result, r.reason]
        .filter(Boolean)
        .join(" "),
    );
}

// Everything the database holds, as text: what a row must not say.
export function storedText(db: Database): string {
  const tables = db
    .query("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all() as { name: string }[];
  return JSON.stringify(
    tables.map(({ name }) => db.query(`SELECT * FROM "${name}"`).all()),
  );
}

export interface RouteLike {
  id: string;
  name: string;
  agentId: string;
}

// The log as an inbound module gets it, and a delivery as the office wires it:
// one ref per delivery, settled by what the agent's queue answers.
export function boundLog<R extends RouteLike>(
  log: MessageLog,
  userId: string,
  source: string,
): {
  inbound: InboundLog<R> & GapLog<R>;
  deliver(
    route: R,
    notes: readonly MessageNote[],
    answer: "delivered" | "refused",
  ): void;
} {
  const chat = (route: R): LogChat => ({
    userId,
    source,
    routeId: route.id,
    chat: route.name,
    agentId: route.agentId,
    agentName: `name of ${route.agentId}`,
  });
  return {
    inbound: {
      waiting: (route, notes) => log.waiting(chat(route), notes),
      skipped: (route, notes) => log.skipped(chat(route), notes),
      refused: (route, notes, reason) =>
        log.refused(chat(route), notes, reason),
      forget: (route, notes) => log.forget(chat(route), notes),
      missed: (route, place, reason) => log.missed(chat(route), place, reason),
      missedClosed: (route, place, by) =>
        log.missedClosed(chat(route), place, by),
    },
    deliver(route, notes, answer) {
      const ref = log.handOver(chat(route), notes);
      log.settle(
        [ref],
        answer === "delivered"
          ? { to: "delivered" }
          : { to: "refused", reason: "queue_full" },
      );
    },
  };
}
