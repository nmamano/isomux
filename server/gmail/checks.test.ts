// The checks of a mailbox: each new email reaches its route's agent once, an
// old one never does, and a check that Google does not let finish loses
// nothing. Against the stand-in for Google, through the real Google client and
// the real routes.

import { afterEach, describe, expect, it } from "bun:test";
import { googleSays, tabLabel } from "../test-support/gmail-fake-api.ts";
import {
  DAY,
  endGmailBenches,
  GmailBench,
  HOUR,
  MINUTE,
  SAM,
  SECOND,
} from "../test-support/gmail-fixture.ts";
import { readPosition, writePosition } from "./store.ts";
import { GMAIL_CHECK_MS, GMAIL_SLOW_FROM } from "./supervisor.ts";

afterEach(endGmailBenches);

const inbox = (...more: string[]) => ["INBOX", ...more];

describe("which emails reach an agent", () => {
  it("one that came after the connection, and none from before it", async () => {
    const bench = new GmailBench();
    bench.now -= MINUTE;
    bench.google.mail();
    bench.now += MINUTE;
    await bench.connect();
    expect(bench.got()).toEqual([]);

    const mail = bench.google.mail({ fromName: "Ana" });
    await bench.check();
    expect(bench.got()).toEqual([`mail: ${mail.id}`]);
    expect(bench.delivered[0].text).toContain(mail.text);
    expect(bench.delivered[0].notes[0]).toMatchObject({
      messageId: mail.id,
      at: mail.at,
      role: "message",
      subject: mail.subject,
    });
    expect(bench.delivered[0].notes[0].sender).toContain(mail.from);
  });

  it("a reply alone, not the old emails of its thread", async () => {
    const bench = new GmailBench();
    bench.now -= DAY;
    const first = bench.google.mail();
    for (let i = 0; i < 3; i++)
      bench.google.mail({ threadId: first.threadId, at: bench.now + i });
    bench.now += DAY;
    await bench.connect();
    const reply = bench.google.mail({ threadId: first.threadId });
    await bench.check();
    expect(bench.got()).toEqual([`mail: ${reply.id}`]);
  });

  it("all seven new emails of one thread, oldest first", async () => {
    const bench = new GmailBench();
    bench.now -= DAY;
    const old = bench.google.mail();
    bench.now += DAY;
    await bench.connect();
    const ids: string[] = [];
    for (let i = 0; i < 7; i++) {
      ids.push(bench.google.mail({ threadId: old.threadId }).id);
      bench.now += SECOND;
    }
    await bench.check();
    expect(bench.got()).toEqual([`mail: ${ids.join(" ")}`]);
  });

  it("every email of a check with more than one page", async () => {
    const bench = new GmailBench();
    await bench.connect();
    const ids = Array.from({ length: 120 }, () => bench.google.mail().id);
    await bench.check();
    await bench.check();
    expect(bench.delivered.flatMap((d) => d.ids).toSorted()).toEqual(
      ids.toSorted(),
    );
  });

  it("once, over many checks and a restart", async () => {
    const bench = new GmailBench();
    await bench.connect();
    const first = bench.google.mail();
    await bench.check();
    await bench.restart();
    const second = bench.google.mail();
    await bench.check();
    await bench.check();
    await bench.restart(20 * MINUTE);
    await bench.check();
    expect(bench.got()).toEqual([`mail: ${first.id}`, `mail: ${second.id}`]);
  });

  it("one that Gmail's search finds only minutes after it came", async () => {
    const bench = new GmailBench();
    await bench.connect();
    // The next check is over before the search has it.
    const mail = bench.google.mail({ foundFrom: bench.now + 7 * MINUTE });
    await bench.check();
    expect(bench.got()).toEqual([]);
    await bench.check();
    expect(bench.got()).toEqual([`mail: ${mail.id}`]);
  });

  it("not an archived one that comes along with its thread", async () => {
    const bench = new GmailBench();
    await bench.connect();
    const shown = bench.google.mail();
    bench.google.mail({
      threadId: shown.threadId,
      labels: [tabLabel("primary")],
    });
    await bench.check();
    expect(bench.got()).toEqual([`mail: ${shown.id}`]);
    expect(bench.supervisor.status(SAM)!.others).toBe(0);
  });

  it("an archived one under the label of a route", async () => {
    const bench = new GmailBench();
    bench.google.box.labels.push({ id: "Label_1", name: "Bills / 2027" });
    await bench.connect({
      kind: "label",
      labelId: "Label_1",
      name: "Bills / 2027",
    });
    const mail = bench.google.mail({ labels: ["Label_1"] });
    await bench.check();
    expect(bench.got()).toEqual([`mail: ${mail.id}`]);
  });

  it("by Google's clock, when the office's is an hour fast", async () => {
    const bench = new GmailBench();
    bench.googleAhead = -HOUR;
    await bench.connect();
    const first = bench.google.mail({ at: bench.now - HOUR });
    await bench.check();
    const second = bench.google.mail({ at: bench.now - HOUR });
    await bench.check();
    expect(bench.got()).toEqual([`mail: ${first.id}`, `mail: ${second.id}`]);
  });

  it("the others, when one was deleted before it was read", async () => {
    const bench = new GmailBench();
    await bench.connect();
    const gone = bench.google.mail();
    const kept = bench.google.mail();
    bench.google.intercept = (call) => {
      if (call.name === "get_message")
        bench.google.box.mails = bench.google.box.mails.filter(
          (m) => m.id !== gone.id,
        );
      return undefined;
    };
    await bench.check();
    expect(bench.got()).toEqual([`mail: ${kept.id}`]);
    expect(bench.state()).toEqual({ state: "connected" });
  });
});

describe("the agent of an email", () => {
  it("is its route's, with one delivery for each route and check", async () => {
    const bench = new GmailBench();
    await bench.connect();
    bench.route({ kind: "sender", value: "school.example" }, "trips");
    const a = bench.google.mail();
    const b = bench.google.mail({ from: "office@mail.school.example" });
    const c = bench.google.mail({ at: bench.now + 1 });
    await bench.check();
    expect(bench.got().toSorted()).toEqual([
      `mail: ${a.id} ${c.id}`,
      `trips: ${b.id}`,
    ]);
  });

  it("never comes from the name that a sender gives itself", async () => {
    const bench = new GmailBench();
    await bench.connect({ kind: "sender", value: "bank.example" });
    bench.google.mail({
      from: "x@evil.example",
      fromName: "help@bank.example",
    });
    await bench.check();
    expect(bench.got()).toEqual([]);
    expect(bench.supervisor.status(SAM)!.others).toBe(1);
  });

  it("is nobody's when the route is dead: a refused row, and no other agent", async () => {
    const bench = new GmailBench();
    await bench.connect();
    const routeId = bench.route(
      { kind: "sender", value: "shop.example" },
      "trips",
    );
    bench.gone.add("trips");
    const mail = bench.google.mail();
    await bench.check();
    await bench.check();
    expect(bench.got()).toEqual([]);
    expect(bench.refused).toEqual([
      { id: mail.id, routeId, reason: "agent_gone" },
    ]);
  });

  it("does not hold the mailbox back when its queue is full", async () => {
    const bench = new GmailBench();
    await bench.connect();
    bench.full.add("mail");
    bench.google.mail();
    await bench.check();
    const at = readPosition(bench.stateRoot, SAM)!.goodAt;
    bench.full.clear();
    const next = bench.google.mail();
    await bench.check();
    expect(bench.got()).toEqual([`mail: ${next.id}`]);
    expect(readPosition(bench.stateRoot, SAM)!.goodAt).toBeGreaterThan(at);
  });

  it("gets no email that went to no route; each is counted once", async () => {
    const bench = new GmailBench();
    await bench.connect();
    for (const tab of ["promotions", "social"] as const)
      bench.google.mail({ labels: inbox(tabLabel(tab)) });
    await bench.check();
    await bench.check();
    await bench.check();
    expect(bench.got()).toEqual([]);
    expect(bench.supervisor.status(SAM)!.others).toBe(2);
    // Another day of the office.
    await bench.restart(DAY);
    expect(bench.supervisor.status(SAM)!.others).toBe(0);
  });
});

describe("the Primary tab", () => {
  const probes = (bench: GmailBench) =>
    bench.google.calls.filter((c) =>
      String(c.args.query).includes("category:primary"),
    ).length;

  it("has the emails of a tab that is off, and Gmail is asked once a day", async () => {
    const bench = new GmailBench();
    bench.google.box.tabsOff.add("updates");
    await bench.connect();
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      ids.push(bench.google.mail({ labels: inbox(tabLabel("updates")) }).id);
      bench.google.mail({ labels: inbox(tabLabel("promotions")) });
      await bench.check();
    }
    expect(bench.got()).toEqual(ids.map((id) => `mail: ${id}`));
    expect(probes(bench)).toBe(2);

    await bench.restart(DAY);
    bench.google.box.tabsOff.clear();
    bench.google.mail({ labels: inbox(tabLabel("updates")) });
    await bench.check();
    expect(bench.got().length).toBe(3);
    expect(probes(bench)).toBe(3);
  });

  it("gives nothing away while the question has no answer", async () => {
    const bench = new GmailBench();
    await bench.connect();
    bench.google.mail({ labels: inbox(tabLabel("promotions")) });
    const primary = bench.google.mail({ at: bench.now + SECOND });
    let broken = 0;
    bench.google.intercept = (call) => {
      if (!String(call.args.query).includes("category:primary"))
        return undefined;
      broken++;
      return googleSays.unavailable();
    };
    await bench.check();
    expect(broken).toBeGreaterThan(0);
    bench.google.intercept = null;
    await bench.check();
    await bench.check();
    expect(bench.got()).toEqual([`mail: ${primary.id}`]);
    expect(bench.supervisor.status(SAM)!.others).toBe(1);
  });

  it("keeps every Primary email when Gmail's answer names all tabs", async () => {
    const bench = new GmailBench();
    bench.google.box.primaryShowsAll = true;
    await bench.connect();
    const a = bench.google.mail({ labels: inbox(tabLabel("promotions")) });
    const b = bench.google.mail({ at: bench.now + SECOND });
    await bench.check();
    expect(bench.got()).toEqual([`mail: ${a.id} ${b.id}`]);
  });
});

describe("the label of a route", () => {
  async function labelled() {
    const bench = new GmailBench();
    const label = { id: "Label_1", name: "Bills" };
    bench.google.box.labels.push(label);
    await bench.connect({ kind: "label", labelId: "Label_1", name: "Bills" });
    return { bench, label };
  }

  it("is followed when the member renames it", async () => {
    const { bench, label } = await labelled();
    label.name = "Invoices";
    await bench.pass(HOUR + GMAIL_CHECK_MS);
    const mail = bench.google.mail({ labels: ["Label_1"] });
    await bench.check();
    expect(bench.got()).toEqual([`mail: ${mail.id}`]);
    expect(bench.routes.rows(SAM)[0].match).toEqual({
      kind: "label",
      labelId: "Label_1",
      name: "Invoices",
    });
  });

  it("is gone when the member deletes it: the route says so", async () => {
    const { bench } = await labelled();
    bench.google.box.labels = [];
    await bench.pass(HOUR + GMAIL_CHECK_MS);
    expect(bench.routes.rows(SAM)[0].dead).toBe("label_gone");
    expect(bench.state()).toEqual({ state: "connected" });
  });
});

describe("a limit of Google", () => {
  it("for a minute, on a later page: nothing is lost, nothing comes twice, and the member sees nothing", async () => {
    const bench = new GmailBench();
    await bench.connect();
    const ids = Array.from({ length: 60 }, () => bench.google.mail().id);
    const at = readPosition(bench.stateRoot, SAM)!.goodAt;
    let limited = 0;
    bench.google.intercept = (call) =>
      call.args.pageToken !== undefined && limited++ === 0
        ? googleSays.minuteLimit()
        : undefined;
    await bench.pass(GMAIL_CHECK_MS);
    expect(limited).toBe(1);
    expect(readPosition(bench.stateRoot, SAM)!.goodAt).toBe(at);
    expect(bench.state()).toEqual({ state: "connected" });
    await bench.pass(2 * MINUTE);
    expect(bench.delivered.flatMap((d) => d.ids).toSorted()).toEqual(
      ids.toSorted(),
    );
    expect(bench.pages).toEqual([]);
  });

  it("for a day: no call until midnight in California, and the state says when", async () => {
    const bench = new GmailBench();
    await bench.connect();
    bench.google.requestsToday = 5_000;
    const mail = bench.google.mail();
    await bench.check();
    const midnight = Date.UTC(2027, 0, 6, 8);
    expect(bench.state()).toMatchObject({
      state: "no_contact",
      until: midnight,
    });
    const calls = bench.google.calls.length;
    await bench.pass(midnight - bench.now - MINUTE);
    expect(bench.google.calls.length).toBe(calls);

    bench.google.requestsToday = 0;
    await bench.pass(GMAIL_CHECK_MS);
    expect(bench.got()).toEqual([`mail: ${mail.id}`]);
    expect(bench.state()).toEqual({ state: "connected" });
  });

  it("is near: a check every 15 minutes, and two of them make no lost contact", async () => {
    const bench = new GmailBench();
    await bench.connect();
    await bench.supervisor.shutdown();
    const position = readPosition(bench.stateRoot, SAM)!;
    writePosition(bench.stateRoot, SAM, {
      ...position,
      requests: { ...position.requests, count: GMAIL_SLOW_FROM },
    });
    await bench.restart();
    const before = bench.google.count("search_threads");
    for (let i = 0; i < 12; i++) {
      await bench.pass(5 * MINUTE);
      expect(bench.state()).toEqual({ state: "connected" });
    }
    const checks = bench.google.count("search_threads") - before;
    expect(checks).toBeGreaterThanOrEqual(3);
    expect(checks).toBeLessThanOrEqual(5);
    // One check fails: 29 minutes without a good one are still no lost contact.
    await bench.pass(5 * MINUTE);
    bench.google.intercept = () => googleSays.unavailable();
    for (let i = 0; i < 3; i++) {
      await bench.pass(5 * MINUTE);
      expect(bench.state()).toEqual({ state: "connected" });
    }
  });
});

describe("after a break", () => {
  it("what came in meanwhile", async () => {
    const bench = new GmailBench();
    await bench.connect();
    const mail = bench.google.mail();
    await bench.restart(2 * DAY);
    await bench.check();
    expect(bench.got()).toEqual([`mail: ${mail.id}`]);
    expect(bench.missed).toEqual([]);
  });

  it("the last 3 days, and a gap row", async () => {
    const bench = new GmailBench();
    await bench.connect();
    const routeId = bench.routes.rows(SAM)[0].id;
    bench.google.mail();
    const late = bench.google.mail({ at: bench.now + 4 * DAY });
    await bench.restart(5 * DAY);
    await bench.check();
    expect(bench.got()).toEqual([`mail: ${late.id}`]);
    expect(bench.missed).toEqual([{ routeId, reason: "age_limit" }]);
  });

  it("the newest 200, and a gap row for each route that lost emails", async () => {
    const bench = new GmailBench();
    await bench.connect();
    const trips = bench.route(
      { kind: "sender", value: "school.example" },
      "trips",
    );
    bench.route({ kind: "sender", value: "quiet.example" }, "quiet");
    const mail = bench.routes.rows(SAM)[0].id;
    bench.google.mail({ from: "a@school.example", at: bench.now });
    const ids = Array.from(
      { length: 203 },
      (_, i) => bench.google.mail({ at: bench.now + (i + 1) * SECOND }).id,
    );
    await bench.restart(DAY);
    // The reads of 200 emails pass the limit for a minute.
    await bench.pass(10 * MINUTE);
    expect(bench.delivered.flatMap((d) => d.ids)).toEqual(ids.slice(-200));
    // A check that runs again writes the same row again.
    expect(
      new Set(bench.missed.map((m) => `${m.routeId} ${m.reason}`)),
    ).toEqual(new Set([`${mail} page_limit`, `${trips} page_limit`]));
    // Also when a later check read the rest: the next loss has its own row.
    expect([...bench.openGaps]).toEqual([]);
  });

  it("of a mailbox whose search alone passes the limit for a minute", async () => {
    const bench = new GmailBench();
    await bench.connect({ kind: "sender", value: "shop.example" });
    const mail = bench.google.mail({ from: "ana@shop.example" });
    for (let i = 0; i < 1_100; i++)
      bench.google.mail({ from: "a@list.example" });
    await bench.restart(2 * DAY);
    await bench.pass(20 * MINUTE);
    expect(bench.state()).toEqual({ state: "connected" });
    expect(bench.got()).toEqual([`mail: ${mail.id}`]);
  });
});

it("says how many emails Google held back, by its newest answer and never as a sum", async () => {
  const bench = new GmailBench();
  bench.google.box.omitted = { SECURITY: 2 };
  await bench.connect();
  await bench.check();
  await bench.check();
  expect(bench.supervisor.status(SAM)!.heldBack?.reasons).toEqual({
    SECURITY: 2,
  });
  bench.google.box.omitted = { SECURITY: 1, POLICY: 1 };
  await bench.check();
  expect(bench.supervisor.status(SAM)!.heldBack?.reasons).toEqual({
    SECURITY: 1,
    POLICY: 1,
  });
});

it("never asks Google for anything but reading", async () => {
  const bench = new GmailBench();
  await bench.connect();
  bench.route({ kind: "sender", value: "shop.example" }, "trips");
  bench.google.mail();
  await bench.pass(2 * HOUR);
  expect(
    [...new Set(bench.google.calls.map((c) => c.name))].toSorted(),
  ).toEqual(["get_message", "renew", "search_threads", "token"].toSorted());
});
