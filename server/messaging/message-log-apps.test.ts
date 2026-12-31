// What an app reports, in the store of the message log (task eea114cc): its
// messages and the state of its source, what a restart, a copy, the end of the
// app and the end of its owner make of them. The real store on the office's
// own schema. The rules of a report's body are in app-report.test.ts, the
// route in server/test-support/routes-app-messages.test.ts.

import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { appSourceId } from "../../shared/message-log.ts";
import {
  CHAT,
  note,
  removeMessageLogs,
  rowsOf,
  testMessageLog,
} from "../test-support/message-log-fixture.ts";
import {
  refuseWaitingInCopy,
  type AppReport,
  type MessageLog,
} from "./message-log.ts";

afterEach(removeMessageLogs);

const U = CHAT.userId;
const MAIL = appSourceId({ name: "mail", createdAt: 1_000 });
const AGENT = { id: "agent-a", name: "Helper" };
type Item = AppReport["items"][number];
const item = (id: string, over: Partial<Item> = {}): Item => ({
  id,
  chat: "Orders",
  at: 1_000,
  result: "delivered",
  reason: null,
  agent: AGENT,
  ...over,
});
const report = (
  items: Item[] = [],
  over: Partial<AppReport> = {},
): AppReport => ({
  userId: U,
  source: MAIL,
  at: 50_000,
  problem: null,
  everySeconds: null,
  items,
  ...over,
});
// "<id>: <result> <reason> <the app's words>", sorted.
const told = (log: MessageLog, userId = U) =>
  rowsOf(log, userId)
    .map((r) =>
      [`${r.messageId}:`, r.result, r.reason, r.said].filter(Boolean).join(" "),
    )
    .sort();

describe("message log: the messages that an app reports", () => {
  it("a row names the app's registration, its chat, agent and time, and keeps the app's words apart from the office's reasons", () => {
    const { log } = testMessageLog();
    expect(
      log.appReported(
        report([
          item("m1", { at: 5_000, result: "refused", reason: "queue_full" }),
        ]),
      ),
    ).toBe(true);
    const [{ id, ...row }, ...more] = rowsOf(log, U);
    expect([Number.isInteger(id), more]).toEqual([true, []]);
    expect(row).toStrictEqual({
      source: MAIL,
      app: "app",
      chat: "Orders",
      routeId: MAIL,
      at: 5_000,
      messageId: "m1",
      agentId: "agent-a",
      agentName: "Helper",
      result: "refused",
      said: "queue_full",
    });
  });

  it("with no agent the row names none; one that waits says nothing of an agent's queue, which the office cannot know", () => {
    const { log } = testMessageLog();
    log.appReported(
      report([
        item("none", { agent: null }),
        item("waits", { result: "waiting" }),
        item("why", { result: "waiting", reason: "one a minute" }),
      ]),
    );
    const rows = Object.fromEntries(
      rowsOf(log, U).map((r) => [r.messageId, r]),
    );
    expect(["agentId" in rows.none, "agentName" in rows.none]).toEqual([
      false,
      false,
    ]);
    expect(told(log)).toEqual([
      "none: delivered",
      "waits: waiting",
      "why: waiting one a minute",
    ]);
  });

  it("the same id changes its message whole, and the last one of a report counts; another app and another member have their own", () => {
    const { log } = testMessageLog();
    log.appReported(
      report([item("1", { result: "waiting", reason: "slow" }), item("2")]),
    );
    const other = appSourceId({ name: "mail", createdAt: 2_000 });
    log.appReported(report([item("1")], { source: other }));
    log.appReported(report([item("1")], { userId: "u-bob" }));
    log.appReported(
      report([
        item("1", { result: "delivered", chat: "Sales", agent: null, at: 7 }),
        item("2", { result: "waiting" }),
        item("2", { result: "refused", reason: "bounced" }),
      ]),
    );
    const mine = rowsOf(log, U).filter((r) => r.source === MAIL);
    expect(
      mine
        .map((r) => [r.messageId, r.chat, r.at, r.agentId, r.result, r.said])
        .sort(),
    ).toEqual([
      ["1", "Sales", 7, undefined, "delivered", undefined],
      ["2", "Orders", 1_000, "agent-a", "refused", "bounced"],
    ]);
    expect(rowsOf(log, U)).toHaveLength(3);
    expect(told(log, "u-bob")).toEqual(["1: delivered"]);
  });

  it("counts in the summary as any other message: the newest, what waits for an agent, and what got lost", () => {
    const { log } = testMessageLog();
    log.appReported(
      report([
        item("1", { at: 100, result: "waiting" }),
        item("2", { at: 300, result: "refused" }),
        item("3", { at: 200, result: "unreadable" }),
        item("old", { at: 10, result: "refused" }),
      ]),
    );
    expect(log.summary(U, [MAIL], 50)).toMatchObject({
      lastAt: { [MAIL]: 300 },
      waiting: { "agent-a": 1 },
      lost: { refused: 1, unreadable: 1 },
    });
  });
});

describe("message log: how an app's source is", () => {
  it("is what its newest report says, also one with no message; another member has none", () => {
    const { log } = testMessageLog();
    expect(log.appSources(U)).toEqual([]);
    log.appReported(report([], { problem: "signed out", everySeconds: 300 }));
    expect(log.appSources(U)).toStrictEqual([
      {
        source: MAIL,
        problem: "signed out",
        everySeconds: 300,
        reportedAt: 50_000,
      },
    ]);
    log.appReported(report([], { at: 60_000 }));
    expect(log.appSources(U)).toStrictEqual([
      { source: MAIL, reportedAt: 60_000 },
    ]);
    expect([log.appSources("u-bob"), rowsOf(log, U)]).toEqual([[], []]);
  });

  it("each report names its member once, also one with no message", () => {
    const { log, changed } = testMessageLog();
    log.appReported(report([item("1"), item("2")]));
    log.appReported(report());
    expect(changed).toEqual([U, U]);
  });

  it("a report is written whole or not at all, says so, and prints nothing of itself", () => {
    const { log, db, changed } = testMessageLog();
    log.appReported(report([item("1")], { problem: "first" }));
    const print = spyOn(console, "error").mockImplementation(() => {});
    try {
      // The second message of a report hits a full disk, as it were.
      db.run(`CREATE TRIGGER fail BEFORE INSERT ON message_log
        WHEN NEW.key='bad' BEGIN SELECT RAISE(ABORT, 'secret words'); END`);
      const bad = report(
        [
          item("1", { result: "refused" }),
          item("bad", { chat: "secret chat" }),
        ],
        { problem: "second", at: 90_000 },
      );
      expect(log.appReported(bad)).toBe(false);
      expect(told(log)).toEqual(["1: delivered"]);
      expect(log.appSources(U)).toStrictEqual([
        { source: MAIL, problem: "first", reportedAt: 50_000 },
      ]);
      // The other half: the state fails after the messages, or before them.
      db.run("DROP TRIGGER fail");
      db.run(`CREATE TRIGGER fail2 BEFORE UPDATE ON message_sources
        BEGIN SELECT RAISE(ABORT, 'secret words'); END`);
      db.run(`CREATE TRIGGER fail3 BEFORE INSERT ON message_sources
        BEGIN SELECT RAISE(ABORT, 'secret words'); END`);
      expect(log.appReported(report([item("2")]))).toBe(false);
      expect(told(log)).toEqual(["1: delivered"]);
      expect(changed).toEqual([U]);
      expect(print.mock.calls.length).toBe(2);
      expect(JSON.stringify(print.mock.calls)).not.toContain("secret");
    } finally {
      print.mockRestore();
    }
  });

  it("the chats are those of the newest messages, each once with its newest agent, at most 50, and not of what is older than 1000 messages", () => {
    const { log } = testMessageLog();
    const items = (from: number, count: number, over: Partial<Item>) =>
      Array.from({ length: count }, (_, i) =>
        item(`${over.chat ?? "c"}-${from + i}`, { at: from + i, ...over }),
      );
    log.appReported(
      report([
        item("a1", { chat: "A", at: 10, agent: { id: "old", name: "Old" } }),
        item("b1", { chat: "B", at: 20 }),
        item("c1", { chat: "C", at: 30, agent: null }),
        // Reported last, and older: the time of the message counts.
        item("a2", { chat: "A", at: 25, agent: { id: "new", name: "New" } }),
        item("a0", { chat: "A", at: 5, agent: null }),
      ]),
    );
    expect(log.appChats(U, MAIL)).toStrictEqual([
      { name: "C" },
      { name: "A", agentId: "new" },
      { name: "B", agentId: "agent-a" },
    ]);
    expect([
      log.appChats("u-bob", MAIL),
      log.appChats(U, "app:mail:2000"),
    ]).toEqual([[], []]);

    // 1002 in all: the two oldest, both of chat A, are out.
    log.appReported(report(items(100, 997, { chat: "Busy" })));
    const names = () => log.appChats(U, MAIL).map((c) => c.name);
    expect(names()).toEqual(["Busy", "C", "A", "B"]);
    log.appReported(report(items(2_000, 2, { chat: "Busy" })));
    expect(names()).toEqual(["Busy", "C"]);

    log.appReported(
      report(
        Array.from({ length: 60 }, (_, i) =>
          item(`many-${i}`, { chat: `Chat ${i}`, at: 10_000 + i }),
        ),
      ),
    );
    expect(names()).toEqual(
      Array.from({ length: 50 }, (_, i) => `Chat ${59 - i}`),
    );
  });
});

describe("message log: the life of an app's source", () => {
  it("a restart and a copy of the office leave what waits in an app to the app, and end what waited in the office", () => {
    const first = testMessageLog();
    first.log.appReported(report([item("app", { result: "waiting" })]));
    first.log.waiting(CHAT, [note("own")]);
    refuseWaitingInCopy(first.db);
    expect(told(first.log)).toEqual(["app: waiting", "own: refused restart"]);
    first.log.waiting(CHAT, [note("own")]);
    const { log } = first.nextRun();
    expect(
      log.settleAtBoot({ queued: new Set(), agent: () => "limited" }),
    ).toEqual([]);
    expect(told(log)).toEqual(["app: waiting", "own: refused restart"]);
    log.appReported(report([item("app")]));
    expect(told(log)).toEqual(["app: delivered", "own: refused restart"]);
  });

  it("a source whose app is gone or has another owner ends: its state goes and what waits is refused; its other rows and the live sources stay", () => {
    const { log, changed } = testMessageLog();
    const feed = appSourceId({ name: "feed", createdAt: 1_000 });
    const items = [
      item("waits", { result: "waiting", reason: "one a minute" }),
      item("done"),
      item("lost", { result: "refused", reason: "bounced" }),
    ];
    for (const [userId, source] of [
      [U, MAIL],
      [U, feed],
      ["u-bob", MAIL],
      ["u-cleo", feed],
    ])
      log.appReported(report(items, { userId, source }));
    log.waiting(CHAT, [note("own")]);
    changed.length = 0;
    // "mail" went from Alice to Bob, and "feed" is Alice's.
    const live = [
      { userId: "u-bob", source: MAIL },
      { userId: U, source: feed },
    ];
    log.settleAppSources(live);
    expect(changed.sort()).toEqual([U, "u-cleo"].sort());
    const rows = (userId: string, source: string) =>
      rowsOf(log, userId)
        .filter((r) => r.source === source)
        .map((r) => [r.messageId, r.result, r.reason, r.said].join(" ").trim())
        .sort();
    const kept = [
      "done delivered",
      "lost refused  bounced",
      "waits waiting  one a minute",
    ];
    const ended = [
      "done delivered",
      "lost refused  bounced",
      "waits refused route_gone one a minute",
    ];
    expect([rows(U, MAIL), rows("u-cleo", feed)]).toEqual([ended, ended]);
    expect([rows(U, feed), rows("u-bob", MAIL)]).toEqual([kept, kept]);
    expect(rows(U, CHAT.source)).toEqual(["own waiting gathering"]);
    expect(
      [U, "u-bob", "u-cleo"].map((id) =>
        log.appSources(id).map((s) => s.source),
      ),
    ).toEqual([[feed], [MAIL], []]);

    changed.length = 0;
    log.settleAppSources(live);
    expect(changed).toEqual([]);
    // No app is left.
    log.settleAppSources([]);
    expect(changed.sort()).toEqual([U, "u-bob"].sort());
    expect(rows(U, CHAT.source)).toEqual(["own waiting gathering"]);
  });

  it("the removal of a member takes the state of their sources too, and nobody else's", () => {
    const { log } = testMessageLog();
    for (const userId of [U, "u-bob"])
      log.appReported(report([item("1")], { userId }));
    log.removeMember(U);
    expect([log.appSources(U), rowsOf(log, U)]).toEqual([[], []]);
    expect([
      log.appSources("u-bob").length,
      rowsOf(log, "u-bob").length,
    ]).toEqual([1, 1]);
  });
});
