import { Database } from "bun:sqlite";
import { chmodSync, existsSync, mkdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { STATE_ROOT } from "./config.ts";
import type { AuditEntry, AuditFilter, AuditPage } from "../shared/audit.ts";

export const OFFICE_DATABASE = "office.sqlite";
export type AuditWrite = Omit<AuditEntry, "sequence" | "time"> & {
  time?: number;
};

// Member memory rows were targeted memory:boss:<id> before task f41c93e9 and
// memory:member:<id> since. A filter on either name finds both, so a member
// memory's whole history stays listable for a restore.
function memberMemoryTargets(targetId: string): string[] {
  const match = /^memory:(boss|member):(.*)$/.exec(targetId);
  if (!match) return [targetId];
  return [`memory:member:${match[2]}`, `memory:boss:${match[2]}`];
}

export function openOfficeDatabase(path: string): Database {
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path, { create: true });
  try {
    chmodSync(path, 0o600);
    // WAL with synchronous=NORMAL fsyncs at checkpoints, not on every commit;
    // a commit can be lost only to an OS crash or power loss, never to a
    // process crash.
    db.exec(
      "PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;",
    );
    const version = db.query("PRAGMA user_version").get() as {
      user_version: number;
    };
    if (version.user_version > 1)
      throw new Error("Unsupported office database version");
    db.transaction(() => {
      db.exec(`CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, record TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS audit (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT, time INTEGER NOT NULL,
        actor_kind TEXT NOT NULL, actor_id TEXT NOT NULL, owner_id TEXT,
        operation TEXT NOT NULL, record TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS audit_targets (
        sequence INTEGER NOT NULL REFERENCES audit(sequence), target TEXT NOT NULL,
        PRIMARY KEY(sequence, target));
      CREATE INDEX IF NOT EXISTS audit_actor ON audit(actor_kind, actor_id, sequence);
      CREATE INDEX IF NOT EXISTS audit_owner ON audit(owner_id, sequence);
      CREATE INDEX IF NOT EXISTS audit_operation ON audit(operation, sequence);
      CREATE INDEX IF NOT EXISTS audit_time ON audit(time, sequence);
      CREATE INDEX IF NOT EXISTS audit_target ON audit_targets(target, sequence);
      CREATE TABLE IF NOT EXISTS github_links (
        id TEXT PRIMARY KEY, room_id TEXT NOT NULL UNIQUE,
        repo_key TEXT NOT NULL UNIQUE, record TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS github_issues (
        repo_key TEXT NOT NULL, number INTEGER NOT NULL, record TEXT NOT NULL,
        PRIMARY KEY(repo_key, number));
      CREATE TABLE IF NOT EXISTS ask_history (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL,
        agent_id TEXT NOT NULL, member_user_id TEXT, closed_at INTEGER NOT NULL,
        record TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS ask_history_agent ON ask_history(agent_id, seq);
      CREATE INDEX IF NOT EXISTS ask_history_id ON ask_history(id);
      CREATE TABLE IF NOT EXISTS ask_history_members (
        ask_id TEXT NOT NULL, user_id TEXT NOT NULL,
        PRIMARY KEY(ask_id, user_id));
      CREATE INDEX IF NOT EXISTS ask_history_members_user
        ON ask_history_members(user_id);
      CREATE TABLE IF NOT EXISTS ask_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, ask_id TEXT NOT NULL,
        agent_id TEXT NOT NULL, record TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS ask_events_ask ON ask_events(ask_id, seq);
      CREATE INDEX IF NOT EXISTS ask_events_agent ON ask_events(agent_id, seq);
      CREATE TABLE IF NOT EXISTS ask_history_pages (
        page_id TEXT PRIMARY KEY, ask_id TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS message_log (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, member TEXT NOT NULL,
        source TEXT NOT NULL, route_id TEXT NOT NULL, chat TEXT NOT NULL,
        place TEXT NOT NULL, key TEXT NOT NULL, message_id TEXT,
        at INTEGER NOT NULL, agent_id TEXT NOT NULL, agent_name TEXT NOT NULL,
        role TEXT NOT NULL, note TEXT, result TEXT NOT NULL, reason TEXT,
        answer TEXT, ask_id TEXT, ref TEXT, run TEXT,
        sender TEXT, subject TEXT, passed_by TEXT,
        UNIQUE(member, source, place, key));
      CREATE INDEX IF NOT EXISTS message_log_member
        ON message_log(member, at, seq);
      CREATE INDEX IF NOT EXISTS message_log_source
        ON message_log(member, source, at, seq);
      CREATE INDEX IF NOT EXISTS message_log_route
        ON message_log(route_id, agent_id, member, at, seq);
      CREATE INDEX IF NOT EXISTS message_log_route_source
        ON message_log(route_id, agent_id, member, source, at, seq);
      CREATE INDEX IF NOT EXISTS message_log_message
        ON message_log(route_id, message_id);
      CREATE INDEX IF NOT EXISTS message_log_problems
        ON message_log(member, at, seq)
        WHERE result IN ('refused','unreadable','too_old');
      CREATE INDEX IF NOT EXISTS message_log_route_problems
        ON message_log(route_id, agent_id, member, at, seq)
        WHERE result IN ('refused','unreadable','too_old');
      CREATE INDEX IF NOT EXISTS message_log_waiting
        ON message_log(run) WHERE result = 'waiting';
      CREATE INDEX IF NOT EXISTS message_log_ref
        ON message_log(ref) WHERE ref IS NOT NULL;
      CREATE INDEX IF NOT EXISTS message_log_ask
        ON message_log(ask_id) WHERE ask_id IS NOT NULL;
      PRAGMA user_version=1;`);
      // A log of an older release has no such columns.
      const columns = db.query("PRAGMA table_info(message_log)").all() as {
        name: string;
      }[];
      for (const name of ["sender", "subject", "passed_by"])
        if (!columns.some((c) => c.name === name))
          db.run(`ALTER TABLE message_log ADD COLUMN ${name} TEXT`);
    })();
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function createAuditStore(db: Database) {
  function insert(input: AuditWrite): number {
    const entry = {
      ...input,
      time: input.time ?? Date.now(),
      targets: [...new Set(input.targets)],
    };
    const result = db
      .query(
        `INSERT INTO audit(time,actor_kind,actor_id,owner_id,operation,record) VALUES (?,?,?,?,?,?)`,
      )
      .run(
        entry.time,
        entry.actor.kind,
        entry.actor.id,
        entry.actor.ownerId ?? null,
        entry.operation,
        JSON.stringify(entry),
      );
    const sequence = Number(result.lastInsertRowid);
    for (const target of entry.targets)
      db.query("INSERT INTO audit_targets(sequence,target) VALUES (?,?)").run(
        sequence,
        target,
      );
    return sequence;
  }
  function list(filter: AuditFilter = {}, tasksOnly = false): AuditPage {
    const where: string[] = tasksOnly
      ? [
          "operation IN ('tasks.create','tasks.update','tasks.claim','tasks.done','tasks.delete','tasks.restore')",
        ]
      : [];
    const args: (string | number)[] = [];
    for (const [key, column] of [
      ["actorKind", "actor_kind"],
      ["actorId", "actor_id"],
      ["ownerId", "owner_id"],
      ["operation", "operation"],
    ] as const) {
      if (filter[key] !== undefined) {
        where.push(`${column}=?`);
        args.push(filter[key]);
      }
    }
    if (filter.targetId !== undefined) {
      const targets = memberMemoryTargets(filter.targetId);
      where.push(
        `sequence IN (SELECT sequence FROM audit_targets WHERE target IN (${targets.map(() => "?").join(",")}))`,
      );
      args.push(...targets);
    }
    for (const [key, op, column] of [
      ["from", ">=", "time"],
      ["to", "<=", "time"],
      ["before", "<", "sequence"],
    ] as const) {
      if (filter[key] !== undefined) {
        where.push(`${column}${op}?`);
        args.push(filter[key]);
      }
    }
    const limit = Math.max(1, Math.min(1000, filter.limit ?? 100));
    args.push(limit + 1);
    const rows = db
      .query(
        `SELECT sequence,record FROM audit ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY sequence DESC LIMIT ?`,
      )
      .all(...args) as { sequence: number; record: string }[];
    const more = rows.length > limit;
    const items = rows
      .slice(0, limit)
      .map(
        (r) =>
          ({ ...JSON.parse(r.record), sequence: r.sequence }) as AuditEntry,
      );
    return {
      items,
      nextBefore: more ? items[items.length - 1].sequence : null,
    };
  }
  // The rows of the listed operations that changed a member's integrations
  // and were made by someone else: not the member, nor their agents, tokens,
  // cronjobs or apps (task 7a3b4114). Filtered here, not on a capped page:
  // other rows target the member's id too, and must not crowd these out.
  function memberChanges(query: {
    userId: string;
    operations: readonly string[];
    since: number;
    limit: number;
  }): AuditEntry[] {
    if (query.operations.length === 0) return [];
    const rows = db
      .query(
        `SELECT sequence,record FROM audit
         WHERE sequence IN (SELECT sequence FROM audit_targets WHERE target=?)
           AND operation IN (${query.operations.map(() => "?").join(",")})
           AND time>=?
           AND NOT (actor_kind='member' AND actor_id=?)
           AND (owner_id IS NULL OR owner_id<>?)
         ORDER BY sequence DESC LIMIT ?`,
      )
      .all(
        query.userId,
        ...query.operations,
        query.since,
        query.userId,
        query.userId,
        query.limit,
      ) as { sequence: number; record: string }[];
    return rows.map(
      (r) => ({ ...JSON.parse(r.record), sequence: r.sequence }) as AuditEntry,
    );
  }
  return { db, insert, append: db.transaction(insert), list, memberChanges };
}
export type AuditStore = ReturnType<typeof createAuditStore>;
let singleton: { path: string; inode: number; store: AuditStore } | undefined;
export function officeAuditStore(): AuditStore {
  const path = join(STATE_ROOT, OFFICE_DATABASE);
  // Test roots can be replaced between harnesses. Never retain an unlinked DB.
  if (
    singleton &&
    (!existsSync(path) || statSync(path).ino !== singleton.inode)
  ) {
    singleton.store.db.close();
    singleton = undefined;
  }
  if (!singleton)
    singleton = {
      path,
      store: createAuditStore(openOfficeDatabase(path)),
      inode: statSync(path).ino,
    };
  return singleton.store;
}
export function recordAudit(input: AuditWrite): void {
  // A file/process mutation has already succeeded. An audit failure must not
  // turn it into a retryable HTTP failure and run that action twice.
  try {
    officeAuditStore().append(input);
  } catch (error) {
    console.error("[audit] could not record completed write", error);
  }
}
