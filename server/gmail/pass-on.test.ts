// An agent passes an email of its Gmail route on to an agent that the member
// listed (task 1afcdfba, part 3): what each refusal is for and in which order,
// what the other agent gets, and what changes while Google is asked. The
// mailbox is the bench of the checks, on the real routes, the real message log
// and the real delivery; the agents' queues are a list here. The whole office,
// with its queue and /mcp, is in server/test-support/routes-gmail.test.ts.

import { afterEach, describe, expect, it } from "bun:test";
import type { GmailMatch } from "../../shared/gmail.ts";
import type { EnqueueResult } from "../internal-types.ts";
import { createMessagingDelivery } from "../messaging/delivery.ts";
import {
  endGmailBenches,
  GmailBench,
  HOUR,
  MINUTE,
  PRIMARY,
  SAM,
} from "../test-support/gmail-fixture.ts";
import { googleSays, type FakeMail } from "../test-support/gmail-fake-api.ts";
import {
  removeMessageLogs,
  rowsOf,
  testMessageLog,
} from "../test-support/message-log-fixture.ts";
import { createGmailPassOn, type GmailPassOnDeps } from "./pass-on.ts";

afterEach(async () => {
  await endGmailBenches();
  removeMessageLogs();
});

const SHOP: GmailMatch = { kind: "sender", value: "shop.example" };

interface Queued {
  agentId: string;
  text: string;
  ref: string;
  sender: unknown;
}

// Sam's mailbox with a route of Primary to "mail", which may pass email to
// "trips" and "bank". Each email waits in its agent's queue until `take`.
async function office(over: Partial<GmailPassOnDeps> = {}) {
  const bench = new GmailBench();
  const { log } = testMessageLog();
  const queue: Queued[] = [];
  const { deliverMessages } = createMessagingDelivery({
    log,
    agentName: (id) => `name of ${id}`,
    enqueue: (agentId, { text, logRef, sender }): EnqueueResult => {
      if (bench.full.has(agentId))
        return { ok: false, error: "queue_full", status: 429 };
      queue.push({ agentId, text, ref: logRef, sender });
      return { ok: true, queued: true };
    },
  });
  const deliver: GmailPassOnDeps["deliver"] = (userId, route, text, notes) =>
    deliverMessages("gmail", "gmail", { userId, route, text, notes });
  bench.hand = (route, text, notes) => deliver(SAM, route, text, notes);
  const passOn = createGmailPassOn({
    routes: bench.routes,
    email: (userId, id) => bench.supervisor.email(userId, id),
    log,
    deliver,
    memberName: () => "Sam",
    agentName: (id) => `name of ${id}`,
    ...over,
  });
  await bench.connect(null);
  const route = bench.route(PRIMARY, "mail");
  const list = (passTo: string[] | null, routeId = route) => {
    const res = bench.routes.update(SAM, routeId, { passTo });
    if (!res.ok) throw new Error(res.error);
  };
  list(["trips", "bank"]);

  // "ok", or the status and the code of the refusal.
  const pass = async (
    messageId: unknown,
    agentId: unknown,
    as = "mail",
    routeId = route,
  ) => {
    const res = await passOn.passOn(as, routeId, { messageId, agentId });
    return res.ok ? "ok" : `${res.status} ${res.code}`;
  };
  // A new email that the next check gives its agent.
  const email = async (over: Partial<FakeMail> = {}) => {
    const mail = bench.google.mail({ text: "Your flight is at noon", ...over });
    await bench.check();
    return mail;
  };
  // The agents' turns take all that waits.
  const take = () =>
    log.settle(
      queue.map((q) => q.ref),
      { to: "delivered" },
    );
  const of = (agentId: string) => queue.filter((q) => q.agentId === agentId);
  // "<agent>: <result>" of each row of the email, in any order.
  const rows = (id: string) =>
    rowsOf(log, SAM)
      .filter((r) => r.messageId === id)
      .map((r) => `${r.agentId}: ${r.result}`)
      .sort();
  return { bench, log, queue, route, list, pass, email, take, of, rows };
}
type Office = Awaited<ReturnType<typeof office>>;

const reads = (o: Office) => o.bench.google.count("get_message");

describe("gmail pass-on: what the other agent gets", () => {
  it("the email itself as outside data, in a delivery of the route, with who passed it on", async () => {
    const o = await office();
    const mail = await o.email({ subject: "Flight", fromName: "Ana" });
    expect(await o.pass(mail.id, "trips")).toBe("ok");
    const [got, ...more] = o.of("trips");
    expect(more.length).toBe(0);
    expect(got.sender).toEqual({
      kind: "messaging",
      app: "gmail",
      routeId: o.route,
      routeName: "tab mail",
    });
    const [head, data] = got.text.split("<messaging-data>");
    expect(head).toContain("name of mail");
    expect(JSON.parse(data.split("\n")[1])).toMatchObject({
      messages: [
        {
          from: "Ana",
          address: mail.from,
          subject: "Flight",
          text: "Your flight is at noon",
          date: new Date(mail.at).toISOString(),
        },
      ],
    });
    // Nothing else of the mailbox, and the first agent gets nothing more.
    expect(o.of("mail").length).toBe(1);
    expect(o.of("bank").length).toBe(0);
  });

  it("has a row beside the first one, with the same time, sender and subject, as the first delivery had them", async () => {
    const o = await office();
    const mail = await o.email({ subject: "Flight", fromName: "Ana" });
    const { at } = mail;
    // Google can give another time for the same email later.
    mail.at += HOUR;
    expect(await o.pass(mail.id, "trips")).toBe("ok");
    const items = o.log.list({
      scopes: [{ kind: "member", userId: SAM }],
      limit: 10,
      linkOf: () => undefined,
    }).items;
    const same = {
      at,
      messageId: mail.id,
      subject: "Flight",
      chat: "tab mail",
    };
    expect(items).toMatchObject([
      {
        ...same,
        agentId: "trips",
        result: "waiting",
        passedBy: "name of mail",
      },
      { ...same, agentId: "mail" },
    ]);
    expect(items[0].sender).toBe(items[1].sender!);
    expect(items[0].sender).toContain(mail.from);
    expect(o.of("trips")[0].text).toContain(new Date(at).toISOString());
  });

  it("is offered in each delivery of the route: the agents that can take it now, and no line without one", async () => {
    const o = await office();
    o.bench.gone.add("bank");
    await o.email();
    const last = () => o.of("mail").at(-1)!.text.split("<messaging-data>")[0];
    expect(last()).toContain("messaging_pass_on");
    expect(last()).toContain(o.route);
    expect(last()).toContain('"trips"');
    expect(last()).not.toContain('"bank"');
    o.bench.gone.add("trips");
    await o.email();
    expect(last()).not.toContain("messaging_pass_on");
  });
});

describe("gmail pass-on: who and what it is refused for", () => {
  it("in its order, with no call to Google and nothing delivered", async () => {
    const o = await office();
    const shop = o.bench.route(SHOP, "mail");
    o.list(["bank"], shop);
    const mine = await o.email({ from: "eva@home.example" });
    const other = await o.email({ from: "ana@shop.example" });
    // No route takes it, so no agent got it.
    const none = await o.email({
      labels: ["INBOX", "CATEGORY_PROMOTIONS"],
    });
    o.bench.full.add("mail");
    const lost = await o.email({ from: "eva@home.example" });
    o.bench.full.clear();
    o.take();
    const before = [reads(o), o.queue.length];

    for (const [name, messageId, agentId, want, as, routeId] of [
      ["another agent's route", mine.id, "trips", "404 not_found", "bank"],
      ["no such route", mine.id, "trips", "404 not_found", "mail", "g_none"],
      ["a number", 5, "trips", "400 invalid_field"],
      ["no agent", mine.id, undefined, "400 invalid_field"],
      ["not listed", mine.id, "x", "403 messaging_pass_on_not_listed"],
      ["the route's own", mine.id, "mail", "403 messaging_pass_on_not_listed"],
      [
        "on the list of another route",
        other.id,
        "trips",
        "403 messaging_pass_on_not_listed",
        "mail",
        shop,
      ],
      ["an unknown email", "19ff", "trips", "404 messaging_email_not_found"],
      ["another route's", other.id, "trips", "404 messaging_email_not_found"],
      ["one with no agent", none.id, "trips", "404 messaging_email_not_found"],
      ["one it never got", lost.id, "trips", "404 messaging_email_not_found"],
      // The checks of the fields come after the route, and the agent's before
      // the email's.
      ["no route, bad field", 5, 5, "404 not_found", "bank"],
      ["both unknown", "19ff", "x", "403 messaging_pass_on_not_listed"],
    ] as const)
      expect([name, await o.pass(messageId, agentId, as, routeId)]).toEqual([
        name,
        want,
      ]);

    // An agent of another member, listed when it was the member's own, and not
    // listed.
    o.bench.theirs.add("trips").add("x");
    expect(await o.pass(mine.id, "trips")).toBe("409 messaging_pass_on_agent");
    expect(await o.pass(mine.id, "x")).toBe("403 messaging_pass_on_not_listed");
    o.bench.theirs.clear();
    o.bench.gone.add("mail");
    expect(await o.pass(5, "trips")).toBe("409 messaging_route_dead");
    // The route stays dead when its agent is back, until the member saves it.
    o.bench.gone.clear();
    expect(await o.pass(mine.id, "trips")).toBe("409 messaging_route_dead");
    expect([reads(o), o.queue.length]).toEqual(before);
  });

  it("once to each agent, while it waits there and after", async () => {
    const o = await office();
    const mail = await o.email();
    expect(await o.pass(mail.id, "trips")).toBe("ok");
    const before = reads(o);
    expect(await o.pass(mail.id, "trips")).toBe(
      "409 messaging_already_passed_on",
    );
    o.take();
    expect(await o.pass(mail.id, "trips")).toBe(
      "409 messaging_already_passed_on",
    );
    expect(reads(o)).toBe(before);
    expect(await o.pass(mail.id, "bank")).toBe("ok");
    expect(o.rows(mail.id)).toEqual([
      "bank: waiting",
      "mail: delivered",
      "trips: delivered",
    ]);
  });

  it("the other agent's queue that refuses it: the member's log says so, and it can be tried again", async () => {
    const o = await office();
    const mail = await o.email();
    o.bench.full.add("trips");
    expect(await o.pass(mail.id, "trips")).toBe(
      "409 messaging_pass_on_refused",
    );
    expect(o.rows(mail.id)).toEqual(["mail: waiting", "trips: refused"]);
    o.bench.full.clear();
    expect(await o.pass(mail.id, "trips")).toBe("ok");
    expect(o.rows(mail.id)).toEqual(["mail: waiting", "trips: waiting"]);
    expect(o.of("trips").length).toBe(1);
  });

  it("an agent that got it this way cannot pass it further, also as the route's agent later", async () => {
    const o = await office();
    const mail = await o.email();
    expect(await o.pass(mail.id, "trips")).toBe("ok");
    o.take();
    expect(await o.pass(mail.id, "bank", "trips")).toBe("404 not_found");
    const res = o.bench.routes.update(SAM, o.route, {
      agentId: "trips",
      passTo: ["bank"],
    });
    expect(res.ok).toBe(true);
    expect(await o.pass(mail.id, "bank", "trips")).toBe(
      "404 messaging_email_not_found",
    );
    expect(o.of("bank").length).toBe(0);
  });

  it("a policy that could not be checked is a 500 with its code, for the route and for the listed agent", async () => {
    const failure = { failure: "policy_engine_error" } as const;
    for (const broken of ["check", "passToProblem"] as const) {
      const bench: { routes?: GmailPassOnDeps["routes"] } = {};
      const o = await office({
        routes: {
          rowMember: (...a) => bench.routes!.rowMember(...a),
          rows: (...a) => bench.routes!.rows(...a),
          check: (...a) =>
            broken === "check" ? failure : bench.routes!.check(...a),
          passToProblem: (...a) =>
            broken === "passToProblem"
              ? failure
              : bench.routes!.passToProblem(...a),
        },
      });
      bench.routes = o.bench.routes;
      const mail = await o.email();
      expect([broken, await o.pass(mail.id, "trips")]).toEqual([
        broken,
        "500 policy_engine_error",
      ]);
      expect(o.of("trips").length).toBe(0);
    }
  });
});

describe("gmail pass-on: Google", () => {
  it("is asked for one email, with a renewed token when the old one ended", async () => {
    const o = await office();
    const mail = await o.email();
    o.bench.google.expireAccess();
    const before = [reads(o), o.bench.google.count("search_threads")];
    expect(await o.pass(mail.id, "trips")).toBe("ok");
    // The refused read and the good one.
    expect([reads(o), o.bench.google.count("search_threads")]).toEqual([
      before[0] + 2,
      before[1],
    ]);
  });

  it("without the email: it is gone, and nobody gets it", async () => {
    const o = await office();
    const mail = await o.email();
    o.bench.google.box.mails.length = 0;
    expect(await o.pass(mail.id, "trips")).toBe("404 messaging_email_gone");
    expect(o.rows(mail.id)).toEqual(["mail: waiting"]);
  });

  it("with no answer, or for a paused member: a later try works", async () => {
    const o = await office();
    const mail = await o.email();
    const UNAVAILABLE = "502 messaging_gmail_unavailable";
    o.bench.google.intercept = () => googleSays.unavailable();
    expect(await o.pass(mail.id, "trips")).toBe(UNAVAILABLE);
    o.bench.google.intercept = null;
    o.bench.paused.add(SAM);
    const calls = o.bench.google.calls.length;
    expect(await o.pass(mail.id, "trips")).toBe(UNAVAILABLE);
    expect(o.bench.google.calls.length).toBe(calls);
    o.bench.paused.clear();
    expect(o.rows(mail.id)).toEqual(["mail: waiting"]);
    expect(await o.pass(mail.id, "trips")).toBe("ok");
  });

  it("with the day's requests used up is not asked", async () => {
    const o = await office();
    const mail = await o.email();
    o.bench.google.requestsToday = 5_000;
    await o.bench.check();
    expect(o.bench.state()).toMatchObject({ state: "no_contact" });
    const calls = o.bench.google.calls.length;
    expect(await o.pass(mail.id, "trips")).toBe(
      "502 messaging_gmail_unavailable",
    );
    expect(o.bench.google.calls.length).toBe(calls);
  });

  // The supervisor's one timer is that of the next check.
  it("at the limit for a minute answers at once, and the checks go on as before, until a disconnect", async () => {
    const o = await office();
    const mail = await o.email();
    o.bench.google.intercept = () => googleSays.minuteLimit();
    let answer = "none yet";
    void o.pass(mail.id, "trips").then((got) => (answer = got));
    await o.bench.settle();
    expect(answer).toBe("502 messaging_gmail_unavailable");
    o.bench.google.intercept = null;
    const searches = () => o.bench.google.count("search_threads");
    const before = searches();
    await o.bench.pass(15 * MINUTE);
    expect(searches() - before).toBe(3);
    o.bench.supervisor.disconnect(SAM);
    await o.bench.pass(HOUR);
    expect(searches() - before).toBe(3);
  });

  it("with the sign-in ended: the mailbox is dead at once, with its page to the member", async () => {
    const o = await office();
    const mail = await o.email();
    o.bench.google.revokeProject("111");
    expect(await o.pass(mail.id, "trips")).toBe(
      "502 messaging_gmail_unavailable",
    );
    expect(o.bench.state()).toMatchObject({
      state: "dead",
      reason: "signed_out",
    });
    expect(o.bench.pages.length).toBe(1);
    // A dead mailbox is not asked again.
    const calls = o.bench.google.calls.length;
    expect(await o.pass(mail.id, "trips")).toBe(
      "502 messaging_gmail_unavailable",
    );
    expect(o.bench.google.calls.length).toBe(calls);
  });
});

describe("gmail pass-on: a change while Google is asked", () => {
  // The passes wait for Google, `change` runs, then Google answers.
  async function during(
    o: Office,
    passes: () => Promise<string>[],
    change: () => void,
  ): Promise<string[]> {
    const gate = Promise.withResolvers<void>();
    o.bench.google.intercept = (call) =>
      call.name === "get_message" ? gate.promise : undefined;
    const before = reads(o);
    const answers = passes();
    o.bench.held = answers.length;
    await o.bench.settle();
    expect(reads(o) - before).toBe(answers.length);
    change();
    o.bench.held = 0;
    gate.resolve();
    return Promise.all(answers);
  }

  it("of the list, the route, the agent or the mailbox delivers nothing", async () => {
    for (const [name, change, want] of [
      ["the list", (o) => o.list(["bank"]), "403 messaging_pass_on_not_listed"],
      [
        "the listed agent",
        (o) => o.bench.gone.add("trips"),
        "409 messaging_pass_on_agent",
      ],
      [
        "the route's agent",
        (o) => o.bench.routes.update(SAM, o.route, { agentId: "other" }),
        "404 not_found",
      ],
      [
        "the route",
        (o) => o.bench.routes.remove(SAM, o.route),
        "404 not_found",
      ],
      // The log of the mailbox goes with a new one in its place.
      [
        "the log",
        (o) => o.log.removeSource(SAM, "gmail"),
        "404 messaging_email_not_found",
      ],
      ["the connection", (o) => o.bench.supervisor.disconnect(SAM), null],
      ["a pause", (o) => o.bench.supervisor.pause(SAM), null],
    ] as [string, (o: Office) => unknown, string | null][]) {
      const o = await office();
      const mail = await o.email();
      const [answer] = await during(
        o,
        () => [o.pass(mail.id, "trips")],
        () => change(o),
      );
      if (want) expect([name, answer]).toEqual([name, want]);
      else expect([name, answer === "ok"]).toEqual([name, false]);
      expect([name, o.of("trips").length]).toEqual([name, 0]);
    }
  });

  it("two calls for one email and agent deliver it once; for two agents, to each", async () => {
    const o = await office();
    const mail = await o.email();
    const answers = await during(
      o,
      () => [
        o.pass(mail.id, "trips"),
        o.pass(mail.id, "trips"),
        o.pass(mail.id, "bank"),
      ],
      () => {},
    );
    expect(answers.toSorted()).toEqual([
      "409 messaging_already_passed_on",
      "ok",
      "ok",
    ]);
    expect([o.of("trips").length, o.of("bank").length]).toEqual([1, 1]);
  });
});
