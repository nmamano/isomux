// The store of the message log (task eea114cc): what a row says after each
// step of a message's life, which answer it shows, what a restart makes of it,
// and how it is read in pages. The real store on the office's own schema.

import { afterEach, describe, expect, it, spyOn } from "bun:test";
import {
  CHAT,
  note,
  removeMessageLogs,
  rowsOf,
  said,
  testMessageLog,
} from "../test-support/message-log-fixture.ts";
import {
  createMessageLog,
  isLogCursor,
  type LogOutcome,
  type LogScope,
  type MessageLog,
} from "./message-log.ts";

afterEach(removeMessageLogs);

const U = CHAT.userId;
const DELIVERED: LogOutcome = { to: "delivered" };
const refusedFor = (
  reason: Extract<LogOutcome, { to: "refused" }>["reason"],
): LogOutcome => ({ to: "refused", reason });

describe("message log: the life of a message", () => {
  it("a row names its source, chat, agent and time, and nothing of what the store keeps for itself", () => {
    const { log } = testMessageLog();
    const ref = log.handOver(CHAT, [note("1", { at: 5_000 })]);
    log.settle([ref], DELIVERED);
    const [row, ...more] = rowsOf(log, U);
    expect(more.length).toBe(0);
    const { id, ...rest } = row;
    expect(Number.isInteger(id)).toBe(true);
    expect(rest).toEqual({
      source: "telegram:555",
      app: "telegram",
      chat: "Family",
      routeId: "t_1",
      at: 5_000,
      messageId: "1",
      agentId: "agent-a",
      agentName: "Helper",
      result: "delivered",
    });
    // Its queue item reaches everyone who sees the agent.
    expect(ref.length).toBeGreaterThanOrEqual(16);
    expect(JSON.stringify(row).includes(ref)).toBe(false);
  });

  it("while it waits, the reason is worked out at the read: gathering until it is handed over, then what its agent's queue waits for", () => {
    const { log, wait } = testMessageLog();
    log.waiting(CHAT, [note("1")]);
    expect(said(log, U)).toEqual(["1: waiting gathering"]);
    log.handOver(CHAT, [note("1")]);
    expect(said(log, U)).toEqual(["1: waiting busy"]);
    wait.now = { reason: "usage_limit", until: 99_000 };
    expect(rowsOf(log, U)).toMatchObject([
      { result: "waiting", reason: "usage_limit", until: 99_000 },
    ]);
  });

  it("one outcome settles a delivery of mixed lines, each by its role, and a requeue takes each one back", () => {
    const { log } = testMessageLog();
    const chatter = note("1", { role: "context", reason: "no_mention" });
    const photo = note("2", { role: "unreadable", reason: "download_failed" });
    const text = note("3");
    log.skipped(CHAT, [chatter]);
    log.waiting(CHAT, [photo, text]);
    const ref = log.handOver(CHAT, [chatter, photo, text]);
    const waiting = [
      "1: skipped no_mention",
      "2: waiting busy",
      "3: waiting busy",
    ];
    expect(said(log, U)).toEqual(waiting);
    log.settle([ref], refusedFor("turn_failed"));
    expect(said(log, U)).toEqual([
      "1: skipped no_mention",
      "2: refused turn_failed",
      "3: refused turn_failed",
    ]);
    log.settle([ref], { to: "waiting" });
    expect(said(log, U)).toEqual(waiting);
    log.settle([ref], DELIVERED);
    const delivered = [
      "1: context no_mention",
      "2: unreadable download_failed",
      "3: delivered",
    ];
    expect(said(log, U)).toEqual(delivered);
    log.settle([ref], { to: "waiting" });
    expect(said(log, U)).toEqual(waiting);
    log.settle([ref], DELIVERED);
    expect(said(log, U)).toEqual(delivered);
  });

  // WhatsApp: a refused line stays in the chat's log and goes along with the
  // next delivery.
  it("a refused message that a later delivery carries stays refused with its reason until that delivery is delivered", () => {
    const { log } = testMessageLog();
    const first = log.handOver(CHAT, [note("1")]);
    log.settle([first], refusedFor("queue_full"));
    const second = log.handOver(CHAT, [
      note("1", { role: "context" }),
      note("2"),
    ]);
    log.settle([second], refusedFor("stopped"));
    expect(said(log, U)).toEqual([
      "1: refused queue_full",
      "2: refused stopped",
    ]);
    log.settle([second], DELIVERED);
    expect(said(log, U)).toEqual(["1: context", "2: delivered"]);
  });

  it("an outcome of an earlier delivery does not touch a row that a later one took", () => {
    const { log } = testMessageLog();
    const first = log.handOver(CHAT, [note("1"), note("2")]);
    log.settle([first], refusedFor("queue_full"));
    const second = log.handOver(CHAT, [note("1")]);
    log.settle([second], DELIVERED);
    log.settle([first], refusedFor("removed"));
    expect(said(log, U)).toEqual(["1: delivered", "2: refused removed"]);
  });

  it("a message that comes again updates its row; the same id in another place, source or member is another row", () => {
    const { log } = testMessageLog();
    log.refused(CHAT, [note("1")], "route_gone");
    log.waiting(CHAT, [note("1")]);
    expect(said(log, U)).toEqual(["1: waiting gathering"]);
    log.waiting(CHAT, [note("1", { place: "other" })]);
    log.waiting({ ...CHAT, source: "telegram:666" }, [note("1")]);
    log.waiting({ ...CHAT, userId: "u-bob" }, [note("1")]);
    expect(rowsOf(log, U).length).toBe(3);
    expect(rowsOf(log, "u-bob").length).toBe(1);
  });

  it("a rule's skip does not replace what already happened to a message", () => {
    const { log } = testMessageLog();
    const refs = {
      delivered: log.handOver(CHAT, [note("1")]),
      unreadable: log.handOver(CHAT, [
        note("2", { role: "unreadable", reason: "too_large" }),
      ]),
    };
    log.settle(Object.values(refs), DELIVERED);
    log.waiting(CHAT, [note("3")]);
    const chatter = note("4", { role: "context", reason: "no_mention" });
    log.settle([log.handOver(CHAT, [chatter])], DELIVERED);
    const before = [
      "1: delivered",
      "2: unreadable too_large",
      "3: waiting gathering",
      "4: context no_mention",
    ];
    expect(said(log, U)).toEqual(before);
    log.skipped(
      CHAT,
      ["1", "2", "3", "4", "5"].map((id) =>
        note(id, { role: "context", reason: "bot" }),
      ),
    );
    expect(said(log, U)).toEqual([...before, "5: skipped bot"]);
  });

  it("a forgotten message has no row", () => {
    const { log } = testMessageLog();
    log.waiting(CHAT, [note("1"), note("2")]);
    log.forget(CHAT, [note("1")]);
    expect(said(log, U)).toEqual(["2: waiting gathering"]);
  });
});

describe("message log: a gap", () => {
  const GENERAL = "general";
  it("is one row while it is open, with its last reason; a complete read takes it away", () => {
    const { log } = testMessageLog();
    log.missed(CHAT, GENERAL, "read_failed");
    log.missed(CHAT, GENERAL, "page_limit");
    expect(said(log, U)).toEqual(["gap: too_old page_limit"]);
    expect("messageId" in rowsOf(log, U)[0]).toBe(false);
    log.missedClosed(CHAT, GENERAL, null);
    expect(said(log, U)).toEqual([]);
  });

  it("that a delivery told the agent stays, beside the message that told it and beside the next gap", () => {
    const { log } = testMessageLog();
    log.settle(
      [log.handOver(CHAT, [note("7", { place: GENERAL })])],
      DELIVERED,
    );
    log.missed(CHAT, GENERAL, "age_limit");
    log.missedClosed(CHAT, GENERAL, "7");
    log.missed(CHAT, GENERAL, "page_limit");
    log.missedClosed(CHAT, GENERAL, "9");
    // A complete read later: no gap is open, and none goes.
    log.missedClosed(CHAT, GENERAL, null);
    expect(said(log, U).sort()).toEqual([
      "7: delivered",
      "gap: too_old age_limit",
      "gap: too_old page_limit",
    ]);
  });

  it("in one channel says nothing of another channel's", () => {
    const { log } = testMessageLog();
    log.missed(CHAT, GENERAL, "age_limit");
    log.missed(CHAT, "random", "read_failed");
    log.missedClosed(CHAT, "random", null);
    expect(said(log, U)).toEqual(["gap: too_old age_limit"]);
  });
});

describe("message log: the answer", () => {
  const by = { userId: U, routeId: CHAT.routeId, agentId: CHAT.agentId };
  // Delivered messages 1 to n of the chat.
  function delivered(log: MessageLog, ...ids: string[]) {
    for (const id of ids)
      log.settle([log.handOver(CHAT, [note(id)])], DELIVERED);
  }
  const answers = (log: MessageLog) =>
    Object.fromEntries(
      rowsOf(log, U).map((r) => [r.messageId, r.answer ?? null]),
    );

  it("goes on the message that the reply names, whoever's it is, else on the agent's newest one that it got", () => {
    const { log } = testMessageLog();
    delivered(log, "1", "2");
    // Newer, and not the agent's to answer.
    log.settle(
      [log.handOver({ ...CHAT, agentId: "agent-old" }, [note("3")])],
      DELIVERED,
    );
    log.waiting(CHAT, [note("4")]);
    log.skipped(CHAT, [note("5", { role: "context", reason: "bot" })]);
    log.answered({ ...by, state: "sent" });
    expect(answers(log)).toEqual({ 1: null, 2: "sent", 3: null, 4: null, 5: null }); // prettier-ignore
    log.answered({ ...by, replyTo: "3", state: "sent" });
    expect(answers(log)).toEqual({ 1: null, 2: "sent", 3: "sent", 4: null, 5: null }); // prettier-ignore
  });

  it("goes on a message that the agent got without its content", () => {
    const { log } = testMessageLog();
    delivered(log, "1");
    log.settle(
      [
        log.handOver(CHAT, [
          note("2", { role: "unreadable", reason: "download_failed" }),
        ]),
      ],
      DELIVERED,
    );
    log.answered({ ...by, state: "sent" });
    expect(answers(log)).toEqual({ 1: null, 2: "sent" });
  });

  it("with a place goes on the newest message of that place, and one agent's answer never on another member's row", () => {
    const { log } = testMessageLog();
    log.settle(
      [log.handOver(CHAT, [note("1", { place: "general" })])],
      DELIVERED,
    );
    log.settle(
      [log.handOver(CHAT, [note("2", { place: "random" })])],
      DELIVERED,
    );
    log.settle(
      [log.handOver({ ...CHAT, userId: "u-bob" }, [note("3")])],
      DELIVERED,
    );
    log.answered({ ...by, place: "general", state: "sent" });
    log.answered({ ...by, replyTo: "3", state: "sent" });
    expect(answers(log)).toEqual({ 1: "sent", 2: null });
    expect(rowsOf(log, "u-bob")[0].answer).toBeUndefined();
  });

  it("a draft goes when its ask ends with no send, and shows again when the ask comes back", () => {
    const { log } = testMessageLog();
    delivered(log, "1");
    log.answered({ ...by, state: "draft", askId: "ask-1" });
    expect(answers(log)).toEqual({ 1: "draft" });
    const change = { askId: "ask-1", mayHaveGoneOut: false } as const;
    log.askChanged({ ...change, kind: "removed" });
    expect(answers(log)).toEqual({ 1: null });
    log.askChanged({ ...change, kind: "upserted" });
    expect(answers(log)).toEqual({ 1: "draft" });
  });

  // The ask store's changes at a Send: the mark before the reply leaves, the
  // office's word that it went out, the mark of the answer on its way (the
  // first mark still set), and the ask's end.
  it("an approved reply stays approved through the ask changes that follow it", () => {
    const { log } = testMessageLog();
    delivered(log, "1");
    log.answered({ ...by, state: "draft", askId: "ask-1" });
    const marked = { askId: "ask-1", mayHaveGoneOut: true } as const;
    log.askChanged({ ...marked, kind: "upserted" });
    expect(answers(log)).toEqual({ 1: "unknown" });
    log.answered({ ...by, state: "approved", askId: "ask-1" });
    log.askChanged({ ...marked, kind: "upserted" });
    expect(answers(log)).toEqual({ 1: "approved" });
    log.askChanged({ ...marked, kind: "removed" });
    expect(answers(log)).toEqual({ 1: "approved" });
  });

  it("a Send that may have gone out stays unknown when the ask ends, and is a draft again when it is known that it did not", () => {
    const { log } = testMessageLog();
    delivered(log, "1", "2");
    for (const [askId, replyTo] of [
      ["ask-1", "1"],
      ["ask-2", "2"],
    ]) {
      log.answered({ ...by, state: "draft", askId, replyTo });
      log.askChanged({ askId, kind: "upserted", mayHaveGoneOut: true });
    }
    log.askChanged({ askId: "ask-1", kind: "removed", mayHaveGoneOut: true });
    log.askChanged({ askId: "ask-2", kind: "upserted", mayHaveGoneOut: false });
    expect(answers(log)).toEqual({ 1: "unknown", 2: "draft" });
  });

  it("a second draft hides no answer that went out, and its end leaves that answer", () => {
    for (const first of ["sent", "approved", "unknown"] as const) {
      const { log } = testMessageLog();
      delivered(log, "1");
      if (first !== "sent")
        log.answered({ ...by, state: "draft", askId: "ask-1" });
      log.answered({
        ...by,
        state: first,
        ...(first === "sent" ? {} : { askId: "ask-1" }),
      });
      log.answered({ ...by, state: "draft", askId: "ask-2" });
      log.askChanged({
        askId: "ask-2",
        kind: "upserted",
        mayHaveGoneOut: false,
      });
      expect([first, answers(log)]).toEqual([first, { 1: first }]);
      log.askChanged({
        askId: "ask-2",
        kind: "removed",
        mayHaveGoneOut: false,
      });
      expect([first, answers(log)]).toEqual([first, { 1: first }]);
    }
  });

  it("an approved draft that no row shows goes on the message it names, else nowhere", () => {
    const { log } = testMessageLog();
    delivered(log, "1", "2");
    log.answered({ ...by, state: "approved", askId: "ask-9" });
    expect(answers(log)).toEqual({ 1: null, 2: null });
    log.answered({ ...by, state: "approved", askId: "ask-9", replyTo: "1" });
    expect(answers(log)).toEqual({ 1: "approved", 2: null });
  });
});

describe("message log: the boot", () => {
  const facts = (
    queued: string[],
    agent: "gone" | "limited" | "live" = "live",
  ) => ({ queued: new Set(queued), agent: () => agent });

  it("settles each row that an earlier run left waiting by what is left of its delivery", () => {
    const first = testMessageLog();
    first.log.waiting(CHAT, [note("1")]);
    const queued = first.log.handOver(CHAT, [note("2")]);
    first.log.handOver(CHAT, [note("3")]);
    first.log.settle([first.log.handOver(CHAT, [note("4")])], DELIVERED);
    const { log } = first.nextRun();
    expect(log.settleAtBoot(facts([queued]))).toEqual([]);
    expect(said(log, U)).toEqual([
      "1: refused restart",
      "2: waiting busy",
      "3: delivered",
      "4: delivered",
    ]);
  });

  it("an agent that is gone refuses its rows; one with a pending resume keeps them, and gives their refs", () => {
    const first = testMessageLog();
    const ref = first.log.handOver(CHAT, [note("1")]);
    const limited = first.nextRun().log;
    expect(limited.settleAtBoot(facts([], "limited"))).toEqual([
      { agentId: CHAT.agentId, ref },
    ]);
    expect(said(limited, U)).toEqual(["1: waiting busy"]);
    const gone = first.nextRun().log;
    expect(gone.settleAtBoot(facts([], "gone"))).toEqual([]);
    expect(said(gone, U)).toEqual(["1: refused agent_gone"]);
  });

  it("does not touch what this run already set waiting, also on a row of an earlier run", () => {
    const first = testMessageLog();
    first.log.waiting(CHAT, [note("1"), note("3")]);
    const { log } = first.nextRun();
    log.waiting(CHAT, [note("1"), note("2")]);
    log.settleAtBoot(facts([]));
    expect(said(log, U)).toEqual([
      "1: waiting gathering",
      "2: waiting gathering",
      "3: refused restart",
    ]);
  });
});

describe("message log: the read", () => {
  const MEMBER: LogScope = { kind: "member", userId: U };
  const ids = (page: { items: { messageId?: string }[] }) =>
    page.items.map((r) => r.messageId);

  it("pages from the newest with no row twice or left out, also at one time and while new rows come", () => {
    const { log } = testMessageLog();
    // Five at one time, then two older ones written later.
    for (const id of ["1", "2", "3", "4", "5"])
      log.waiting(CHAT, [note(id, { at: 9_000 })]);
    for (const [id, at] of [
      ["6", 8_000],
      ["7", 7_000],
    ] as const)
      // prettier-ignore
      log.waiting(CHAT, [note(id, { at })]);
    const seen: (string | undefined)[] = [];
    let before: string | undefined;
    for (let page = 0; page < 10; page++) {
      const got = log.list({ scopes: [MEMBER], limit: 2, before });
      expect(got.items.length).toBeLessThanOrEqual(2);
      seen.push(...ids(got));
      log.waiting(CHAT, [note(`new-${page}`, { at: 10_000 + page })]);
      if (got.nextBefore === null) break;
      expect(isLogCursor(got.nextBefore)).toBe(true);
      before = got.nextBefore;
    }
    expect(seen).toEqual(["5", "4", "3", "2", "1", "6", "7"]);
  });

  it("the last page has no cursor, also when it is full", () => {
    const { log } = testMessageLog();
    log.waiting(CHAT, [note("1"), note("2")]);
    const page = log.list({ scopes: [MEMBER], limit: 2 });
    expect([ids(page), page.nextBefore]).toEqual([["2", "1"], null]);
  });

  it("a string that is no cursor is told apart", () => {
    for (const bad of ["", "x", "5", "-1.2", "1.5.7", "NaN", "9'--"])
      expect([bad, isLogCursor(bad)]).toEqual([bad, false]);
  });

  it("problems are the refused, the unreadable and the gaps; a source is only its own", () => {
    const { log } = testMessageLog();
    log.refused(CHAT, [note("1")], "queue_full");
    log.settle(
      [
        log.handOver(CHAT, [
          note("2", { role: "unreadable", reason: "view_once" }),
          note("3"),
        ]),
      ],
      DELIVERED,
    );
    log.missed(CHAT, "general", "age_limit");
    log.skipped(CHAT, [note("4", { role: "context", reason: "bot" })]);
    log.waiting(CHAT, [note("5")]);
    log.refused({ ...CHAT, source: "whatsapp" }, [note("6")], "paused");
    const read = (over: { problems?: boolean; source?: string }) =>
      log
        .list({ scopes: [MEMBER], limit: 50, ...over })
        .items.map((r) => r.messageId ?? "gap")
        .sort();
    expect(read({ problems: true })).toEqual(["1", "2", "6", "gap"]);
    expect(read({ problems: true, source: "whatsapp" })).toEqual(["6"]);
    expect(read({ source: "whatsapp" })).toEqual(["6"]);
    expect(read({ source: "discord:1" })).toEqual([]);
  });

  it("scopes are merged in one order with no row twice, and page as one list", () => {
    const { log } = testMessageLog();
    const bob = { ...CHAT, userId: "u-bob", routeId: "t_bob" };
    log.waiting(CHAT, [note("1", { at: 1 }), note("3", { at: 3 })]);
    log.waiting(bob, [note("2", { at: 2 }), note("4", { at: 4 })]);
    // Bob's, of another agent and of another route.
    log.waiting({ ...bob, agentId: "agent-b" }, [note("5", { at: 5 })]);
    log.waiting({ ...bob, routeId: "t_x" }, [note("6", { at: 6 })]);
    const agentId = CHAT.agentId;
    const scopes: LogScope[] = [
      MEMBER,
      { kind: "route", userId: U, routeId: CHAT.routeId, agentId },
      { kind: "route", userId: "u-bob", routeId: "t_bob", agentId },
    ];
    const first = log.list({ scopes, limit: 3 });
    expect(ids(first)).toEqual(["4", "3", "2"]);
    const last = log.list({ scopes, limit: 3, before: first.nextBefore! });
    expect([ids(last), last.nextBefore]).toEqual([["1"], null]);
    expect(log.list({ scopes: [], limit: 3 }).items.length).toBe(0);
  });

  it("the removal of a member takes that member's rows only", () => {
    const { log } = testMessageLog();
    log.waiting(CHAT, [note("1")]);
    log.waiting({ ...CHAT, userId: "u-bob" }, [note("2")]);
    log.removeMember(U);
    expect([said(log, U), rowsOf(log, "u-bob").length]).toEqual([[], 1]);
  });
});

describe("message log: a database that fails", () => {
  it("no write throws or prints what it was about, a delivery still gets its ref, and a read says that it failed", () => {
    const lines: string[] = [];
    const spies = (["error", "warn", "log"] as const).map((method) =>
      spyOn(console, method).mockImplementation((...args: unknown[]) => {
        lines.push(
          args.map((a) => (a instanceof Error ? a.stack : String(a))).join(" "),
        );
      }),
    );
    try {
      const log = createMessageLog({
        db: () => {
          throw new Error("the disk is full");
        },
        run: "r",
        queueWait: () => ({ reason: "busy" }),
      });
      const chat = { ...CHAT, chat: "SECRET-NAME" };
      const notes = [note("SECRET-ID")];
      const change = { askId: "a", mayHaveGoneOut: false } as const;
      log.waiting(chat, notes);
      log.skipped(chat, notes);
      log.refused(chat, notes, "error");
      log.forget(chat, notes);
      log.missed(chat, "p", "age_limit");
      log.missedClosed(chat, "p", "SECRET-ID");
      const ref = log.handOver(chat, notes);
      expect(ref.length).toBeGreaterThanOrEqual(16);
      expect(log.handOver(chat, notes) === ref).toBe(false);
      log.settle([ref], DELIVERED);
      log.answered({ userId: U, routeId: "r", agentId: "a", state: "sent" });
      log.askChanged({ ...change, kind: "upserted" });
      expect(
        log.settleAtBoot({ queued: new Set(), agent: () => "live" }),
      ).toEqual([]);
      log.removeMember(U);
      expect(lines.length).toBeGreaterThan(0);
      expect(lines.filter((l) => l.includes("SECRET"))).toEqual([]);
      expect(() => rowsOf(log, U)).toThrow();
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});
