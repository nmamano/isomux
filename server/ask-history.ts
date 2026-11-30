// Ask history (task ff590b5e): every closed ask, with how it closed, in the
// ask_history table of office.sqlite. The asks store (server/asks.ts) holds
// open entries only and records each entry here after it removes it. Kept
// like the logs: no retention cap.
//
// What happened before the close (task 62aa552f), the create and each edit,
// is in the ask_events table, recorded by the store after each change, while
// the ask is open. A record carries its ask's events. The close is also an
// event there, written with the history row in one transaction, so the
// agent's ask log (task 302e7ea4) has every step of its asks.
//
// The page index (task 74e8fc07), ask_history_pages, has one row per page id
// ever given to a paged ask, open or closed: the store writes it at the
// create, and a record of a paged ask writes it too. The compat pager routes
// find a page by its id through it.
//
// A row's `seq` orders the closes and is the list's page cursor. An ask id
// names one ask: the store does not reuse an id that is in the history,
// either table.
//
// LEAF: imports only bun:sqlite, the office database and shared types.

import type { Database } from "bun:sqlite";
import { officeAuditStore } from "./audit-store.ts";
import type {
  AskClosure,
  AskEntry,
  AskEvent,
  AskLogEvent,
} from "../shared/types.ts";

export const ASK_HISTORY_LIMIT_DEFAULT = 50;
export const ASK_HISTORY_LIMIT_MAX = 200;

export interface AskHistoryRecord {
  seq: number;
  entry: AskEntry;
  closure: AskClosure;
  // What happened before the close, oldest first.
  events: AskEvent[];
}

export interface AskHistoryQuery {
  // Only the asks for this member, or that they closed.
  memberUserId?: string;
  // Only rows older than this seq.
  before?: number;
  limit: number;
}

export interface AskEventsQuery {
  // Only this ask's events.
  askId?: string;
  // Only rows older than this seq.
  before?: number;
  limit: number;
}

// An entry of the agent's ask log: the event, its ask and its seq.
export interface AskLogRecord {
  seq: number;
  askId: string;
  event: AskLogEvent;
}

export interface AskHistory {
  // Durable write of the history row and the closed event, both or
  // neither. MUST THROW on failure.
  // memberUserIds: everyone the ask was for at the close (task 9461c464),
  // kept in ask_history_members with the closer.
  record(
    entry: AskEntry,
    closure: AskClosure,
    memberUserIds?: readonly string[],
  ): void;
  // The closed ask is open again (task de3b773c): its history row and members
  // rows go, and `event` is appended to its ask log. Durable write. MUST
  // THROW on failure.
  reopen(
    askId: string,
    agentId: string,
    event: Extract<AskEvent, { kind: "reopened" }>,
  ): void;
  // The members a closed ask was for, and its closer.
  members(askId: string): string[];
  // An event of an ask, open or closed. Durable write. MUST THROW on failure.
  recordEvent(agentId: string, askId: string, event: AskEvent): void;
  has(id: string): boolean;
  // The agent's closed ask with this id, or null.
  get(agentId: string, id: string): AskHistoryRecord | null;
  // The closed ask with this id, whatever its agent, or null.
  getById(id: string): AskHistoryRecord | null;
  // The agent's closed asks, newest close first.
  list(
    agentId: string,
    query: AskHistoryQuery,
  ): { items: AskHistoryRecord[]; nextBefore: number | null };
  // The agent's ask log, open and closed asks, the close included, newest
  // first (task 302e7ea4).
  listEvents(
    agentId: string,
    query: AskEventsQuery,
  ): { items: AskLogRecord[]; nextBefore: number | null };
  // Adds the page index row of a paged ask; a row that exists stays as it
  // is. Durable write. MUST THROW on failure.
  recordPage(pageId: string, askId: string): void;
  // The ask a page id was given to, open or closed, or null.
  pageAskId(pageId: string): string | null;
  // The closed paged ask with this page id, or null (open, or unknown).
  getByPageId(pageId: string): AskHistoryRecord | null;
  // Up to `limit` closed paged asks that `accept` keeps, newest close first.
  // With `beforePageId`, the slice starts after that page, which must be a
  // closed one `accept` keeps; else { ok: false }.
  listPaged(
    query: AskPagedQuery,
  ): { ok: true; items: AskHistoryRecord[] } | { ok: false };
}

export interface AskPagedQuery {
  accept: (record: AskHistoryRecord) => boolean;
  limit: number;
  beforePageId?: string;
}

interface Row {
  seq: number;
  record: string;
}
const parse = (row: Row): AskHistoryRecord => {
  const { entry, closure } = JSON.parse(row.record) as Omit<
    AskHistoryRecord,
    "seq" | "events"
  >;
  return { seq: row.seq, entry, closure, events: [] };
};

export function createAskHistory(db: Database): AskHistory {
  // The records with their asks' events, in one query for the page.
  function withEvents(
    agentId: string,
    records: AskHistoryRecord[],
  ): AskHistoryRecord[] {
    if (records.length === 0) return records;
    const ids = records.map((r) => r.entry.id);
    const rows = db
      .query(
        `SELECT ask_id,record FROM ask_events WHERE agent_id=? AND ask_id IN (${ids.map(() => "?").join(",")}) ORDER BY seq`,
      )
      .all(agentId, ...ids) as { ask_id: string; record: string }[];
    const byAsk = new Map<string, AskEvent[]>();
    for (const row of rows) {
      const event = JSON.parse(row.record) as AskLogEvent;
      // The record's closure is the close.
      if (event.kind === "closed") continue;
      const events = byAsk.get(row.ask_id) ?? [];
      events.push(event);
      byAsk.set(row.ask_id, events);
    }
    return records.map((r) => ({ ...r, events: byAsk.get(r.entry.id) ?? [] }));
  }

  function insertEvent(agentId: string, askId: string, event: AskLogEvent) {
    db.query(
      "INSERT INTO ask_events(ask_id,agent_id,record) VALUES (?,?,?)",
    ).run(askId, agentId, JSON.stringify(event));
  }

  // Removes the closed rows of an ask and their members rows; its events
  // and its page index row stay.
  function forget(askId: string) {
    db.query("DELETE FROM ask_history WHERE id=?").run(askId);
    db.query("DELETE FROM ask_history_members WHERE ask_id=?").run(askId);
  }

  const reopen = db.transaction(
    (
      askId: string,
      agentId: string,
      event: Extract<AskEvent, { kind: "reopened" }>,
    ) => {
      forget(askId);
      insertEvent(agentId, askId, event);
    },
  );

  const record = db.transaction(
    (
      entry: AskEntry,
      closure: AskClosure,
      memberUserIds: readonly string[] | undefined,
    ) => {
      // An id names one closed ask: a close left from before a reopen whose
      // history write failed (task de3b773c) gives way to this one.
      forget(entry.id);
      db.query(
        "INSERT INTO ask_history(id,agent_id,member_user_id,closed_at,record) VALUES (?,?,?,?,?)",
      ).run(
        entry.id,
        entry.agentId,
        entry.memberUserId ?? null,
        closure.at,
        JSON.stringify({ entry, closure }),
      );
      insertEvent(entry.agentId, entry.id, { kind: "closed", ...closure });
      // Everyone it was for at the close, and the closer (task 9461c464).
      const members = new Set(
        memberUserIds ??
          (entry.memberUserId === undefined
            ? []
            : [entry.memberUserId, ...(entry.otherMemberUserIds ?? [])]),
      );
      if (closure.byUserId) members.add(closure.byUserId);
      const insertMember = db.query(
        "INSERT OR IGNORE INTO ask_history_members(ask_id,user_id) VALUES (?,?)",
      );
      for (const userId of members) insertMember.run(entry.id, userId);
      if (entry.page?.pageId !== undefined)
        insertPage(entry.page.pageId, entry.id);
    },
  );

  function insertPage(pageId: string, askId: string) {
    db.query(
      "INSERT OR IGNORE INTO ask_history_pages(page_id,ask_id) VALUES (?,?)",
    ).run(pageId, askId);
  }

  const pageAskId = (pageId: string): string | null =>
    (
      db
        .query("SELECT ask_id FROM ask_history_pages WHERE page_id=?")
        .get(pageId) as { ask_id: string } | null
    )?.ask_id ?? null;

  // The newest close of an ask with this id, with its seq.
  const closedRow = (askId: string) =>
    db
      .query(
        "SELECT seq,agent_id,record FROM ask_history WHERE id=? ORDER BY seq DESC LIMIT 1",
      )
      .get(askId) as (Row & { agent_id: string }) | null;

  // Closed paged asks per read of listPaged.
  const PAGED_CHUNK = 100;

  return {
    record(entry, closure, memberUserIds) {
      record(entry, closure, memberUserIds);
    },
    reopen(askId, agentId, event) {
      reopen(askId, agentId, event);
    },
    members(askId) {
      return (
        db
          .query(
            "SELECT user_id FROM ask_history_members WHERE ask_id=? ORDER BY user_id",
          )
          .all(askId) as { user_id: string }[]
      ).map((row) => row.user_id);
    },
    recordEvent: insertEvent,
    has(id) {
      return db
        .query(
          "SELECT 1 FROM ask_history WHERE id=? UNION ALL SELECT 1 FROM ask_events WHERE ask_id=? LIMIT 1",
        )
        .get(id, id)
        ? true
        : false;
    },
    get(agentId, id) {
      const row = db
        .query(
          "SELECT seq,record FROM ask_history WHERE agent_id=? AND id=? ORDER BY seq DESC LIMIT 1",
        )
        .get(agentId, id) as Row | null;
      return row ? withEvents(agentId, [parse(row)])[0] : null;
    },
    getById(id) {
      const row = db
        .query(
          "SELECT seq,agent_id,record FROM ask_history WHERE id=? ORDER BY seq DESC LIMIT 1",
        )
        .get(id) as (Row & { agent_id: string }) | null;
      return row ? withEvents(row.agent_id, [parse(row)])[0] : null;
    },
    list(agentId, { memberUserId, before, limit }) {
      const where = ["agent_id=?"];
      const args: (string | number)[] = [agentId];
      if (memberUserId !== undefined) {
        // Any member it was for, or its closer (ask_history_members); an
        // older server wrote only member_user_id.
        where.push(
          "(member_user_id=? OR id IN (SELECT ask_id FROM ask_history_members WHERE user_id=?))",
        );
        args.push(memberUserId, memberUserId);
      }
      if (before !== undefined) {
        where.push("seq<?");
        args.push(before);
      }
      // One more than the page, to know whether a next page exists.
      args.push(limit + 1);
      const rows = db
        .query(
          `SELECT seq,record FROM ask_history WHERE ${where.join(" AND ")} ORDER BY seq DESC LIMIT ?`,
        )
        .all(...args) as Row[];
      const items = withEvents(agentId, rows.slice(0, limit).map(parse));
      return {
        items,
        nextBefore: rows.length > limit ? items[items.length - 1].seq : null,
      };
    },
    listEvents(agentId, { askId, before, limit }) {
      const where = ["agent_id=?"];
      const args: (string | number)[] = [agentId];
      if (askId !== undefined) {
        where.push("ask_id=?");
        args.push(askId);
      }
      if (before !== undefined) {
        where.push("seq<?");
        args.push(before);
      }
      // One more than the page, to know whether a next page exists.
      args.push(limit + 1);
      const rows = db
        .query(
          `SELECT seq,ask_id,record FROM ask_events WHERE ${where.join(" AND ")} ORDER BY seq DESC LIMIT ?`,
        )
        .all(...args) as { seq: number; ask_id: string; record: string }[];
      const items = rows.slice(0, limit).map((row) => ({
        seq: row.seq,
        askId: row.ask_id,
        event: JSON.parse(row.record) as AskLogEvent,
      }));
      return {
        items,
        nextBefore: rows.length > limit ? items[items.length - 1].seq : null,
      };
    },
    recordPage: insertPage,
    pageAskId,
    getByPageId(pageId) {
      const askId = pageAskId(pageId);
      const row = askId === null ? null : closedRow(askId);
      return row ? withEvents(row.agent_id, [parse(row)])[0] : null;
    },
    listPaged({ accept, limit, beforePageId }) {
      let before: number | undefined;
      if (beforePageId !== undefined) {
        const askId = pageAskId(beforePageId);
        const row = askId === null ? null : closedRow(askId);
        if (!row || !accept(parse(row))) return { ok: false };
        before = row.seq;
      }
      // Closed paged asks newest close first, read in chunks until the
      // filter has kept `limit` of them.
      const items: AskHistoryRecord[] = [];
      for (;;) {
        const rows = db
          .query(
            `SELECT h.seq,h.agent_id,h.record FROM ask_history h JOIN ask_history_pages p ON p.ask_id=h.id${before === undefined ? "" : " WHERE h.seq<?"} ORDER BY h.seq DESC LIMIT ?`,
          )
          .all(
            ...(before === undefined ? [] : [before]),
            PAGED_CHUNK,
          ) as (Row & { agent_id: string })[];
        for (const row of rows) {
          const record = parse(row);
          if (!accept(record)) continue;
          items.push(withEvents(row.agent_id, [record])[0]);
          if (items.length === limit) return { ok: true, items };
        }
        if (rows.length < PAGED_CHUNK) return { ok: true, items };
        before = rows[rows.length - 1].seq;
      }
    },
  };
}

// The history in the office database, resolved on each call: a test can
// replace the database file under a running office (officeAuditStore).
export function officeAskHistory(): AskHistory {
  const current = () => createAskHistory(officeAuditStore().db);
  return {
    record: (entry, closure, memberUserIds) =>
      current().record(entry, closure, memberUserIds),
    reopen: (askId, agentId, event) => current().reopen(askId, agentId, event),
    members: (askId) => current().members(askId),
    recordEvent: (agentId, askId, event) =>
      current().recordEvent(agentId, askId, event),
    has: (id) => current().has(id),
    get: (agentId, id) => current().get(agentId, id),
    getById: (id) => current().getById(id),
    list: (agentId, query) => current().list(agentId, query),
    listEvents: (agentId, query) => current().listEvents(agentId, query),
    recordPage: (pageId, askId) => current().recordPage(pageId, askId),
    pageAskId: (pageId) => current().pageAskId(pageId),
    getByPageId: (pageId) => current().getByPageId(pageId),
    listPaged: (query) => current().listPaged(query),
  };
}
