// What Gmail adds to the message log: the sender and the subject, for the
// member's own read alone, the link to the email, and a source that goes with
// its disconnect. The rest of the store is in message-log.test.ts.

import { Database } from "bun:sqlite";
import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GMAIL_APP } from "../../shared/gmail.ts";
import { openOfficeDatabase } from "../audit-store.ts";
import {
  CHAT,
  note,
  removeMessageLogs,
  rowsOf,
  said,
  storedText,
  testMessageLog,
} from "../test-support/message-log-fixture.ts";
import { messageLink } from "./links.ts";

afterEach(removeMessageLogs);

const GMAIL = { ...CHAT, source: GMAIL_APP, routeId: "g_1", chat: "Primary" };
const EMAIL = { sender: "Ana <ana@shop.example>", subject: "Your bill" };
const U = CHAT.userId;

describe("message log: the sender and the subject of an email", () => {
  const read = (own: boolean) => {
    const { log } = testMessageLog();
    const ref = log.handOver(GMAIL, [note("19b1", EMAIL)]);
    log.settle([ref], { to: "delivered" });
    return log.list({
      scopes: [{ kind: "member", userId: U }],
      limit: 10,
      ...(own ? { linkOf: () => undefined } : {}),
    }).items[0];
  };

  it("are in the member's own read", () => {
    expect(read(true)).toMatchObject({
      source: GMAIL_APP,
      app: GMAIL_APP,
      messageId: "19b1",
      result: "delivered",
      ...EMAIL,
    });
  });

  it("are in no other read", () => {
    const item = read(false);
    expect(item.messageId).toBe("19b1");
    expect(JSON.stringify(item)).not.toMatch(/ana|bill/i);
    expect(Object.keys(item)).not.toContain("sender");
    expect(Object.keys(item)).not.toContain("subject");
  });

  it("stay with the row that a refusal changes, and are absent for another app", () => {
    const { log } = testMessageLog();
    log.refused(GMAIL, [note("19b1", EMAIL)], "agent_gone");
    log.refused(CHAT, [note("2")], "queue_full");
    const items = log.list({
      scopes: [{ kind: "member", userId: U }],
      limit: 10,
      linkOf: () => undefined,
    }).items;
    const email = items.find((i) => i.source === GMAIL_APP);
    const other = items.find((i) => i.source !== GMAIL_APP)!;
    expect(email).toMatchObject({ result: "refused", ...EMAIL });
    expect("sender" in other || "subject" in other).toBe(false);
  });
});

it("message log: the end of a source deletes its rows alone, and its late outcomes write none", () => {
  const { db, log } = testMessageLog();
  const ref = log.handOver(GMAIL, [note("19b1", EMAIL)]);
  log.handOver({ ...GMAIL, userId: "u-bob" }, [note("19b2", EMAIL)]);
  log.refused(CHAT, [note("2")], "queue_full");
  log.missed(GMAIL, "mail", "age_limit");
  log.removeSource(U, GMAIL_APP);
  log.settle([ref], { to: "refused", reason: "removed" });
  expect(said(log, U)).toEqual(["2: refused queue_full"]);
  expect(rowsOf(log, "u-bob").map((r) => r.messageId)).toEqual(["19b2"]);
  expect(storedText(db)).not.toContain("19b1");
});

it("message log: a database of an older release keeps its rows and takes an email", () => {
  const dir = mkdtempSync(join(tmpdir(), "message-log-old-"));
  try {
    const path = join(dir, "office.sqlite");
    const old = new Database(path, { create: true });
    // As the release before this one made it.
    old.run(`CREATE TABLE message_log (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, member TEXT NOT NULL,
      source TEXT NOT NULL, route_id TEXT NOT NULL, chat TEXT NOT NULL,
      place TEXT NOT NULL, key TEXT NOT NULL, message_id TEXT,
      at INTEGER NOT NULL, agent_id TEXT NOT NULL, agent_name TEXT NOT NULL,
      role TEXT NOT NULL, note TEXT, result TEXT NOT NULL, reason TEXT,
      answer TEXT, ask_id TEXT, ref TEXT, run TEXT,
      UNIQUE(member, source, place, key))`);
    old.run(
      `INSERT INTO message_log(member,source,route_id,chat,place,key,message_id,
         at,agent_id,agent_name,role,result)
       VALUES ('${U}','telegram:5','t_1','Family','c','1','1',1,'a','A',
         'message','delivered')`,
    );
    old.close();
    // Twice: the second start finds the columns.
    openOfficeDatabase(path).close();
    const db = openOfficeDatabase(path);
    const columns = (
      db.query("PRAGMA table_info(message_log)").all() as { name: string }[]
    ).map((c) => c.name);
    expect(columns).toContain("sender");
    expect(columns).toContain("subject");
    expect(
      db.query("SELECT message_id, result, sender FROM message_log").all(),
    ).toEqual([{ message_id: "1", result: "delivered", sender: null }]);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("the link of an email opens it in Gmail; an id that is none of Gmail's has no link", () => {
  const link = (messageId: string | null) =>
    messageLink(
      { source: GMAIL_APP, routeId: "g_1", place: "mail", messageId },
      // The type of a live route gets this app with the code.
      { app: "gmail" } as never,
    );
  expect(link("19b0a1f2c3d4e5f6")).toBe(
    "https://mail.google.com/mail/#all/19b0a1f2c3d4e5f6",
  );
  for (const id of [null, "", "19b0/../x", "javascript:1", "19B?x#y"])
    expect([id, link(id)]).toEqual([id, undefined]);
});
