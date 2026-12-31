// The store of the message log (shared/message-log.ts), in office.sqlite.
//
// A row is one message, unique on (member, source, place, key): a redelivery
// or a late change updates it. No write throws: a log that fails never stops a
// delivery, and it prints one line with no content. A read may throw.
//
// The link to a delivery is an opaque ref (QueuedMessage.logRef), one per
// delivery. settle(ref) changes only the rows that hold that ref now.
//
// What a row becomes when its delivery is delivered is its `role`, so one
// outcome is right for a delivery of mixed lines:
//   message -> delivered, unreadable -> unreadable, context -> context.
// A "context" line whose delivery does not go through goes back to what it
// was: skipped, or refused with the reason that it had.
//
// A row that an app reports has the role "app" and no run: the app alone says
// what became of its message. It has no place, its route is its source, and
// `note` holds the app's own words.

import type { Database, SQLQueryBindings } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import {
  PROBLEM_RESULTS,
  type AppMessageResult,
  type GapReason,
  type MessageAnswer,
  type MessageLogItem,
  type MessageLogPage,
  type MessageReason,
  type MessageResult,
  type RefusedReason,
  type SkipReason,
  type UnreadableReason,
  type WaitReason,
} from "../../shared/message-log.ts";

export type MessageRole = "message" | "context" | "unreadable";

// One message as the inbound path knows it.
export interface MessageNote {
  // Where in the source, for the unique key. WhatsApp: the route id, never
  // the chat id. Discord: the channel or thread. Telegram: the chat.
  place: string;
  // The message's key in its place: the message id. A Telegram edit has its
  // own ("e:<message id>:<edit date>").
  key: string;
  messageId: string;
  at: number;
  role: MessageRole;
  // role context: why it did not count. role unreadable: why it cannot be
  // read. Kept with the row while it waits.
  reason?: SkipReason | UnreadableReason;
}

// The chat a row is written for.
export interface LogChat {
  userId: string;
  source: string;
  routeId: string;
  chat: string;
  agentId: string;
  agentName: string;
}

export type LogOutcome =
  | { to: "waiting" }
  | { to: "delivered" }
  | { to: "refused"; reason: RefusedReason };

// A reply of an agent on a route. It goes on the row that replyTo names,
// whoever its agent is; without one, on the route's newest delivered or
// unreadable row of this agent (and of `place`, when set).
export interface LogAnswer {
  userId: string;
  routeId: string;
  agentId: string;
  place?: string;
  replyTo?: string;
  // draft: only on a row with no answer or a draft. sent and unknown replace
  // any answer. approved: on the row that has the ask id, else on the row
  // that replyTo names.
  state: "draft" | "sent" | "approved" | "unknown";
  askId?: string;
}

// A change of a draft's ask. It moves only between draft and unknown: sent and
// approved are final. A removal clears only a draft. A reopened ask whose row
// has no other answer shows its draft again.
export interface LogAskChange {
  askId: string;
  kind: "upserted" | "removed";
  mayHaveGoneOut: boolean;
}

// What a waiting row's agent waits for, read with the log.
export interface QueueWait {
  reason: WaitReason;
  until?: number;
}

export type LogScope =
  // Every row of the member.
  | { kind: "member"; userId: string }
  // The rows of one agent on one route.
  | { kind: "route"; userId: string; routeId: string; agentId: string };

// What a link to a row's message is made from.
export interface LinkRow {
  source: string;
  routeId: string;
  place: string;
  // Null on a gap.
  messageId: string | null;
}

export interface MessageLogQuery {
  // Each scope is read on its own index, then merged without doubles.
  scopes: readonly LogScope[];
  problems?: boolean;
  source?: string;
  // An opaque cursor: MessageLogPage.nextBefore.
  before?: string;
  limit: number;
  // The member's own read alone: the items then have askId and url. Gives the
  // address that opens the row's message, if there is one.
  linkOf?(row: LinkRow): string | undefined;
}

// What GET /api/messages/sources reads of the log.
export interface MessageLogSummary {
  // The time of each source's newest message.
  lastAt: Record<string, number>;
  // How many messages wait for each agent.
  waiting: Record<string, number>;
  // The rows since the time asked for.
  lost: { refused: number; unreadable: number };
}

// One report of an app, checked. A chat's agent is null when it has none.
export interface AppReport {
  userId: string;
  // appSourceId
  source: string;
  at: number;
  problem: string | null;
  everySeconds: number | null;
  items: {
    id: string;
    chat: string;
    at: number;
    result: AppMessageResult;
    reason: string | null;
    agent: { id: string; name: string } | null;
  }[];
}

// The newest report of an app's source.
export interface AppSourceState {
  source: string;
  problem?: string;
  everySeconds?: number;
  reportedAt: number;
}

export interface MessageLogBootFacts {
  // The refs in every restored queue.
  queued: ReadonlySet<string>;
  // "limited": a resume after a usage limit is pending.
  agent(agentId: string): "gone" | "limited" | "live";
}

export interface MessageLogDeps {
  db(): Database;
  // The id of this office start. A row that waits holds the run that last set
  // it waiting, and the boot settles only the rows of other runs.
  run: string;
  queueWait(agentId: string): QueueWait;
  // A write changed rows of this member. A throw never reaches the write.
  changed?(userId: string): void;
}

export interface MessageLog {
  // It counts, and has no delivery yet.
  waiting(chat: LogChat, notes: readonly MessageNote[]): void;
  // A rule left it out. Never replaces a row that waits, or that is
  // delivered, context or unreadable.
  skipped(chat: LogChat, notes: readonly MessageNote[]): void;
  // It ends with no delivery.
  refused(
    chat: LogChat,
    notes: readonly MessageNote[],
    reason: RefusedReason,
  ): void;
  // No row after all: the agent's own send, or the row of another source.
  forget(chat: LogChat, notes: readonly MessageNote[]): void;
  // Discord's catch-up left messages of `place` out. One row while the gap is
  // open (key "gap:open"); a second call updates it.
  missed(chat: LogChat, place: string, reason: GapReason): void;
  // The gap ends. null: a complete read found everything, and the row goes.
  // A message id: a delivery told the agent, and the row stays with the key
  // "gap:<id>".
  missedClosed(chat: LogChat, place: string, by: string | null): void;
  // One delivery goes to the queue. Writes a row that is missing. Gives the
  // delivery's ref, also when the write failed.
  handOver(chat: LogChat, notes: readonly MessageNote[]): string;
  settle(refs: readonly string[], outcome: LogOutcome): void;
  answered(answer: LogAnswer): void;
  askChanged(change: LogAskChange): void;
  // The waiting rows of earlier runs. Gives the refs that wait for a resume.
  settleAtBoot(facts: MessageLogBootFacts): { agentId: string; ref: string }[];
  // One report of an app: its messages and the state of its source, all or
  // none. False when it was not written.
  appReported(report: AppReport): boolean;
  // `live` is every registration of an app with its owner. The sources of all
  // others end: nobody can tell what became of a message that still waits
  // there. Doing it again changes nothing.
  settleAppSources(live: readonly { userId: string; source: string }[]): void;
  appSources(userId: string): AppSourceState[];
  // The chats of the source's newest messages, newest first.
  appChats(
    userId: string,
    source: string,
  ): { name: string; agentId?: string }[];
  removeMember(userId: string): void;
  list(query: MessageLogQuery): MessageLogPage;
  summary(
    userId: string,
    sources: readonly string[],
    since: number,
  ): MessageLogSummary;
}

// What an inbound module tells the log, bound to its member and source.
export interface InboundLog<Route> {
  waiting(route: Route, notes: readonly MessageNote[]): void;
  skipped(route: Route, notes: readonly MessageNote[]): void;
  refused(
    route: Route,
    notes: readonly MessageNote[],
    reason: RefusedReason,
  ): void;
  forget(route: Route, notes: readonly MessageNote[]): void;
}

export interface GapLog<Route> {
  missed(route: Route, place: string, reason: GapReason): void;
  missedClosed(route: Route, place: string, by: string | null): void;
}

// One message or gap as stored. `note` is the note's own reason (or the gap's),
// `reason` that of a refusal. A row shows the one that fits its result. The
// note of an app's row is no reason of ours (MessageLogItem.said).
interface Row {
  seq: number;
  source: string;
  route_id: string;
  chat: string;
  place: string;
  message_id: string | null;
  at: number;
  agent_id: string;
  agent_name: string;
  role: string;
  note: string | null;
  result: MessageResult;
  reason: string | null;
  answer: MessageAnswer | null;
  ask_id: string | null;
  ref: string | null;
}

// How many of a route's newest rows a reply that names no message can go on:
// the log has no limit, and a reply does not answer an older message.
const ANSWER_LOOKBACK = 1000;
// An app's chats are those of this many of its newest messages, up to the most.
const APP_CHATS_LOOKBACK = 1000;
const APP_CHATS_MAX = 50;
const GAP_OPEN = "gap:open";
const gapKey = (id: string) => `gap:${id}`;
const PROBLEMS = `result IN (${PROBLEM_RESULTS.map((r) => `'${r}'`).join(",")})`;

const CURSOR_RE = /^(\d{1,16})\.(\d{1,16})$/;
function parseCursor(before: string): { at: number; seq: number } | null {
  const [, at, seq] = CURSOR_RE.exec(before) ?? [];
  return at === undefined ? null : { at: Number(at), seq: Number(seq) };
}

// False for a string that no nextBefore gives.
export function isLogCursor(before: string): boolean {
  return parseCursor(before) !== null;
}

// In the database of a copied office (task 63490736): the old office still has
// the queues, so nothing that waits here arrives. Without this, settleAtBoot
// finds no queue for these rows and calls them delivered. A message that waits
// in an app stays: the copy has the app's files. An older release's database
// has no log.
export function refuseWaitingInCopy(db: Database): void {
  const table = db
    .query("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?")
    .get("message_log");
  if (!table) return;
  db.query(
    `UPDATE message_log SET result='refused', reason='restart'
     WHERE result='waiting' AND run IS NOT NULL`,
  ).run();
}

export function createMessageLog(deps: MessageLogDeps): MessageLog {
  // A write that fails prints its name and SQLite's code, and nothing else:
  // an error's text can hold a value of the row. A write that is kept names the
  // members of the rows that it changed. False when it failed.
  function write(name: string, work: (db: Database) => void): boolean {
    changedMembers.clear();
    try {
      const db = deps.db();
      db.transaction(() => work(db))();
    } catch (err) {
      const code = (err as { code?: unknown } | null)?.code;
      console.error(
        `[messages] ${name} was not written to the message log${typeof code === "string" ? ` (${code})` : ""}`,
      );
      return false;
    }
    for (const userId of [...changedMembers])
      try {
        deps.changed?.(userId);
      } catch (err) {
        console.error("[messages] a change was not told:", err);
      }
    return true;
  }

  // The members whose rows the write that runs now changed.
  const changedMembers = new Set<string>();

  // Runs one statement of a write. Gives how many rows it changed.
  function run(db: Database, sql: string, ...args: SQLQueryBindings[]): number {
    const rows = db.query(`${sql} RETURNING member`).all(...args) as {
      member: string;
    }[];
    for (const { member } of rows) changedMembers.add(member);
    return rows.length;
  }

  // Inserts the note's row with this state, or updates the row it has;
  // `onlyIf` keeps a row that it does not fit as it is.
  function put(
    db: Database,
    chat: LogChat,
    note: Omit<MessageNote, "role" | "messageId" | "reason"> & {
      messageId: string | null;
      role: MessageRole | "gap" | "app";
      reason?: string;
    },
    state: { result: MessageResult; reason?: RefusedReason; ref?: string },
    onlyIf?: string,
  ): void {
    run(
      db,
      `INSERT INTO message_log(member,source,route_id,chat,place,key,message_id,
         at,agent_id,agent_name,role,note,result,reason,ref,run)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(member,source,place,key) DO UPDATE SET
         route_id=excluded.route_id, chat=excluded.chat, at=excluded.at,
         agent_id=excluded.agent_id, agent_name=excluded.agent_name,
         role=excluded.role, note=excluded.note, result=excluded.result,
         reason=excluded.reason, ref=excluded.ref, run=excluded.run
       ${onlyIf ? `WHERE ${onlyIf}` : ""}`,
      chat.userId,
      chat.source,
      chat.routeId,
      chat.chat,
      note.place,
      note.key,
      note.messageId,
      note.at,
      chat.agentId,
      chat.agentName,
      note.role,
      note.reason ?? null,
      state.result,
      state.reason ?? null,
      state.ref ?? null,
      note.role === "app" ? null : deps.run,
    );
  }

  function settleRef(db: Database, ref: string, outcome: LogOutcome): void {
    if (outcome.to === "delivered") {
      run(
        db,
        `UPDATE message_log SET result = CASE role
           WHEN 'message' THEN 'delivered' ELSE role END,
           reason = CASE role WHEN 'context' THEN reason ELSE NULL END
         WHERE ref=?`,
        ref,
      );
      return;
    }
    // The context lines go back to what they were.
    run(
      db,
      `UPDATE message_log SET
         result = CASE WHEN reason IS NULL THEN 'skipped' ELSE 'refused' END
       WHERE ref=? AND role='context' AND result='context'`,
      ref,
    );
    run(
      db,
      `UPDATE message_log SET result=?, reason=?, run=?
       WHERE ref=? AND role<>'context'`,
      outcome.to,
      outcome.to === "refused" ? outcome.reason : null,
      deps.run,
      ref,
    );
  }

  function answer(db: Database, a: LogAnswer): void {
    if (a.state === "approved" && a.askId !== undefined) {
      const changes = run(
        db,
        "UPDATE message_log SET answer='approved' WHERE ask_id=?",
        a.askId,
      );
      if (changes > 0 || a.replyTo === undefined) return;
    }
    const place = a.place ?? null;
    const row = (
      a.replyTo !== undefined
        ? db
            .query(
              `SELECT seq, answer FROM message_log INDEXED BY message_log_message
               WHERE route_id=? AND message_id=? AND member=?
                 AND (? IS NULL OR place=?)
               ORDER BY at DESC, seq DESC LIMIT 1`,
            )
            .get(a.routeId, a.replyTo, a.userId, place, place)
        : db
            .query(
              `SELECT seq, answer FROM (
                 SELECT seq, at, answer, result, place FROM message_log
                 WHERE route_id=? AND agent_id=? AND member=?
                 ORDER BY at DESC, seq DESC LIMIT ${ANSWER_LOOKBACK})
               WHERE result IN ('delivered','unreadable')
                 AND (? IS NULL OR place=?)
               ORDER BY at DESC, seq DESC LIMIT 1`,
            )
            .get(a.routeId, a.agentId, a.userId, place, place)
    ) as { seq: number; answer: MessageAnswer | null } | null;
    if (!row) return;
    if (a.state === "draft" && row.answer !== null && row.answer !== "draft")
      return;
    run(
      db,
      "UPDATE message_log SET answer=?, ask_id=? WHERE seq=?",
      a.state,
      a.askId ?? null,
      row.seq,
    );
  }

  // The rows of one scope, newest first, below the cursor. Each kind of read
  // has its own index (message_log_* in server/audit-store.ts).
  function readScope(
    db: Database,
    scope: LogScope,
    query: MessageLogQuery,
    before: { at: number; seq: number } | null,
    limit: number,
  ): Row[] {
    const where = ["member=?"];
    const args: SQLQueryBindings[] = [scope.userId];
    if (scope.kind === "route") {
      where.push("route_id=?", "agent_id=?");
      args.push(scope.routeId, scope.agentId);
    }
    if (query.source !== undefined) {
      where.push("source=?");
      args.push(query.source);
    }
    if (query.problems) where.push(PROBLEMS);
    if (before) {
      where.push("(at, seq) < (?, ?)");
      args.push(before.at, before.seq);
    }
    const kind = query.problems
      ? "problems"
      : query.source !== undefined
        ? "source"
        : "";
    const index =
      scope.kind === "member"
        ? `message_log_${kind || "member"}`
        : `message_log_route${kind && `_${kind}`}`;
    return db
      .query(
        `SELECT * FROM message_log INDEXED BY ${index}
         WHERE ${where.join(" AND ")} ORDER BY at DESC, seq DESC LIMIT ?`,
      )
      .all(...args, limit) as Row[];
  }

  // askId and url are on the member's own read alone (query.linkOf).
  function itemOf(row: Row, query: MessageLogQuery): MessageLogItem {
    const byApp = row.role === "app";
    const wait: QueueWait | null =
      row.result !== "waiting" || byApp
        ? null
        : row.ref === null
          ? { reason: "gathering" }
          : deps.queueWait(row.agent_id);
    const reason =
      wait?.reason ??
      (row.result === "refused" ? row.reason : byApp ? null : row.note);
    const shown = row.result === "delivered" ? null : reason;
    const url = query.linkOf?.({
      source: row.source,
      routeId: row.route_id,
      place: row.place,
      messageId: row.message_id,
    });
    return {
      id: row.seq,
      source: row.source,
      app: row.source.split(":")[0],
      chat: row.chat,
      routeId: row.route_id,
      at: row.at,
      ...(row.message_id !== null ? { messageId: row.message_id } : {}),
      ...(row.agent_id !== ""
        ? { agentId: row.agent_id, agentName: row.agent_name }
        : {}),
      result: row.result,
      ...(shown !== null ? { reason: shown as MessageReason } : {}),
      ...(byApp && row.note !== null ? { said: row.note } : {}),
      ...(wait?.until !== undefined ? { until: wait.until } : {}),
      ...(row.answer !== null ? { answer: row.answer } : {}),
      ...(query.linkOf && row.answer === "draft" && row.ask_id !== null
        ? { askId: row.ask_id }
        : {}),
      ...(url !== undefined ? { url } : {}),
    };
  }

  return {
    waiting(chat, notes) {
      write("a message", (db) => {
        for (const note of notes) put(db, chat, note, { result: "waiting" });
      });
    },

    skipped(chat, notes) {
      write("a skipped message", (db) => {
        for (const note of notes)
          put(
            db,
            chat,
            note,
            { result: "skipped" },
            "result IN ('skipped','refused')",
          );
      });
    },

    refused(chat, notes, reason) {
      write("a refused message", (db) => {
        for (const note of notes)
          put(db, chat, note, { result: "refused", reason });
      });
    },

    forget(chat, notes) {
      write("a message's removal", (db) => {
        for (const note of notes)
          run(
            db,
            "DELETE FROM message_log WHERE member=? AND source=? AND place=? AND key=?",
            chat.userId,
            chat.source,
            note.place,
            note.key,
          );
      });
    },

    missed(chat, place, reason) {
      write("a gap", (db) =>
        put(
          db,
          chat,
          {
            place,
            key: GAP_OPEN,
            messageId: null,
            at: Date.now(),
            role: "gap",
            reason,
          },
          { result: "too_old" },
        ),
      );
    },

    missedClosed(chat, place, by) {
      write("a gap's end", (db) => {
        const at = [chat.userId, chat.source, place, GAP_OPEN];
        const row = "member=? AND source=? AND place=? AND key=?";
        if (by === null) run(db, `DELETE FROM message_log WHERE ${row}`, ...at);
        else
          run(
            db,
            `UPDATE OR REPLACE message_log SET key=? WHERE ${row}`,
            gapKey(by),
            ...at,
          );
      });
    },

    handOver(chat, notes) {
      const ref = randomBytes(16).toString("hex");
      write("a delivery", (db) => {
        for (const note of notes) {
          if (note.role !== "context") {
            put(db, chat, note, { result: "waiting", ref });
            continue;
          }
          // A line that goes along keeps what it says until it is delivered,
          // and the reason it was left out for when the note names none.
          put(db, chat, note, { result: "skipped" }, "false");
          run(
            db,
            `UPDATE message_log SET
               note=CASE WHEN ?1 IS NULL AND role='context' THEN note ELSE ?1 END,
               role='context', ref=?2, route_id=?3, chat=?4, agent_id=?5,
               agent_name=?6
             WHERE member=?7 AND source=?8 AND place=?9 AND key=?10`,
            note.reason ?? null,
            ref,
            chat.routeId,
            chat.chat,
            chat.agentId,
            chat.agentName,
            chat.userId,
            chat.source,
            note.place,
            note.key,
          );
        }
      });
      return ref;
    },

    settle(refs, outcome) {
      if (refs.length === 0) return;
      write("a delivery's outcome", (db) => {
        for (const ref of refs) settleRef(db, ref, outcome);
      });
    },

    answered(a) {
      write("an answer", (db) => answer(db, a));
    },

    askChanged({ askId, kind, mayHaveGoneOut }) {
      write("a draft's change", (db) => {
        // The row keeps the ask id of a draft that ended: the ask can come
        // back.
        if (kind === "removed")
          run(
            db,
            "UPDATE message_log SET answer=NULL WHERE ask_id=? AND answer='draft'",
            askId,
          );
        else
          run(
            db,
            `UPDATE message_log SET answer=?
             WHERE ask_id=? AND (answer IS NULL OR answer IN ('draft','unknown'))`,
            mayHaveGoneOut ? "unknown" : "draft",
            askId,
          );
      });
    },

    settleAtBoot(facts) {
      const limited: { agentId: string; ref: string }[] = [];
      write("the boot's state", (db) => {
        const rows = db
          .query(
            `SELECT DISTINCT agent_id, ref FROM message_log
             WHERE result='waiting' AND run<>?`,
          )
          .all(deps.run) as { agent_id: string; ref: string | null }[];
        run(
          db,
          `UPDATE message_log SET result='refused', reason='restart'
           WHERE result='waiting' AND ref IS NULL AND run<>?`,
          deps.run,
        );
        for (const { agent_id: agentId, ref } of rows) {
          if (ref === null || facts.queued.has(ref)) continue;
          const state = facts.agent(agentId);
          if (state === "limited") limited.push({ agentId, ref });
          else
            settleRef(
              db,
              ref,
              state === "gone"
                ? { to: "refused", reason: "agent_gone" }
                : { to: "delivered" },
            );
        }
      });
      return limited;
    },

    appReported({ userId, source, at, problem, everySeconds, items }) {
      return write("an app's report", (db) => {
        for (const item of items)
          put(
            db,
            {
              userId,
              source,
              routeId: source,
              chat: item.chat,
              agentId: item.agent?.id ?? "",
              agentName: item.agent?.name ?? "",
            },
            {
              place: "",
              key: item.id,
              messageId: item.id,
              at: item.at,
              role: "app",
              ...(item.reason !== null ? { reason: item.reason } : {}),
            },
            { result: item.result },
          );
        run(
          db,
          `INSERT INTO message_sources(member,source,problem,every_s,reported_at)
           VALUES (?,?,?,?,?)
           ON CONFLICT(member,source) DO UPDATE SET problem=excluded.problem,
             every_s=excluded.every_s, reported_at=excluded.reported_at`,
          userId,
          source,
          problem,
          everySeconds,
          at,
        );
      });
    },

    settleAppSources(live) {
      write("the end of an app's source", (db) => {
        const keep = new Set(live.map((l) => `${l.userId} ${l.source}`));
        const rows = db
          .query("SELECT member, source FROM message_sources")
          .all() as { member: string; source: string }[];
        for (const { member, source } of rows) {
          if (keep.has(`${member} ${source}`)) continue;
          run(
            db,
            "DELETE FROM message_sources WHERE member=? AND source=?",
            member,
            source,
          );
          run(
            db,
            `UPDATE message_log SET result='refused', reason='route_gone'
             WHERE member=? AND source=? AND result='waiting' AND run IS NULL`,
            member,
            source,
          );
        }
      });
    },

    appSources(userId) {
      const rows = deps
        .db()
        .query(
          `SELECT source, problem, every_s, reported_at FROM message_sources
           WHERE member=? ORDER BY source`,
        )
        .all(userId) as {
        source: string;
        problem: string | null;
        every_s: number | null;
        reported_at: number;
      }[];
      return rows.map((row) => ({
        source: row.source,
        ...(row.problem !== null ? { problem: row.problem } : {}),
        ...(row.every_s !== null ? { everySeconds: row.every_s } : {}),
        reportedAt: row.reported_at,
      }));
    },

    appChats(userId, source) {
      const rows = deps
        .db()
        .query(
          `SELECT chat, agent_id FROM message_log INDEXED BY message_log_source
           WHERE member=? AND source=?
           ORDER BY at DESC, seq DESC LIMIT ${APP_CHATS_LOOKBACK}`,
        )
        .all(userId, source) as { chat: string; agent_id: string }[];
      const chats = new Map<string, { name: string; agentId?: string }>();
      for (const row of rows) {
        if (chats.size === APP_CHATS_MAX) break;
        if (!chats.has(row.chat))
          chats.set(row.chat, {
            name: row.chat,
            ...(row.agent_id !== "" ? { agentId: row.agent_id } : {}),
          });
      }
      return [...chats.values()];
    },

    removeMember(userId) {
      write("a member's removal", (db) => {
        run(db, "DELETE FROM message_log WHERE member=?", userId);
        run(db, "DELETE FROM message_sources WHERE member=?", userId);
      });
    },

    // Each query reads its own index, so an open page can ask after each
    // change. A gap has the time it was found, and is no message.
    summary(userId, sources, since) {
      const db = deps.db();
      const lastAt: Record<string, number> = {};
      for (const source of sources) {
        const row = db
          .query(
            `SELECT at FROM message_log INDEXED BY message_log_source
             WHERE member=? AND source=? AND message_id IS NOT NULL
             ORDER BY at DESC, seq DESC LIMIT 1`,
          )
          .get(userId, source) as { at: number } | null;
        if (row) lastAt[source] = row.at;
      }
      const waiting = db
        .query(
          `SELECT agent_id, count(*) AS n
           FROM message_log INDEXED BY message_log_waiting
           WHERE result='waiting' AND member=? GROUP BY agent_id`,
        )
        .all(userId) as { agent_id: string; n: number }[];
      // A message that somebody took out of the queue is not lost: they saw it.
      const lost = db
        .query(
          `SELECT result, count(*) AS n
           FROM message_log INDEXED BY message_log_problems
           WHERE member=? AND at>=? AND ${PROBLEMS}
             AND reason IS NOT 'removed' GROUP BY result`,
        )
        .all(userId, since) as { result: MessageResult; n: number }[];
      const count = (result: MessageResult) =>
        lost.find((row) => row.result === result)?.n ?? 0;
      return {
        lastAt,
        waiting: Object.fromEntries(waiting.map((w) => [w.agent_id, w.n])),
        lost: { refused: count("refused"), unreadable: count("unreadable") },
      };
    },

    list(query) {
      const before =
        query.before === undefined ? null : parseCursor(query.before);
      if (query.before !== undefined && !before)
        throw new Error("not a cursor of the message log");
      const db = deps.db();
      const rows = new Map<number, Row>();
      for (const scope of query.scopes)
        for (const row of readScope(db, scope, query, before, query.limit + 1))
          rows.set(row.seq, row);
      const sorted = [...rows.values()].sort(
        (a, b) => b.at - a.at || b.seq - a.seq,
      );
      const items = sorted.slice(0, query.limit);
      const last = items.at(-1);
      return {
        items: items.map((row) => itemOf(row, query)),
        nextBefore:
          last && sorted.length > query.limit ? `${last.at}.${last.seq}` : null,
      };
    },
  };
}
