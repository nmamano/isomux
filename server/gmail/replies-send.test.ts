// A press on a Gmail draft (task 1afcdfba, part 4): Google asks its own
// question before it sends, the ask keeps it until the member answers, and an
// email goes out once for each Send that the member meant, whatever gets lost
// on the way. The stand-in for Google sends once for each question, as Google
// does. What a draft holds is in replies.test.ts.

import { afterEach, describe, expect, it } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { removeAskDirs } from "../test-support/ask-store-fixture.ts";
import { emptyMailbox, googleSays } from "../test-support/gmail-fake-api.ts";
import {
  endGmailBenches,
  HOUR,
  MINUTE,
  SAM,
} from "../test-support/gmail-fixture.ts";
import {
  answering,
  holdCall,
  type Answering,
} from "../test-support/gmail-replies-fixture.ts";
import {
  removeMessageLogs,
  storedText,
} from "../test-support/message-log-fixture.ts";
import { gmailMemberDir } from "./store.ts";

afterEach(async () => {
  await endGmailBenches();
  removeMessageLogs();
  removeAskDirs();
});

const ONCE = "Allow once";
const DENY = "Don't allow";
const DRAFT = ["Send", "Don't send"];
const UNKNOWN = "504 messaging_send_unknown";

// How the agent's word about its draft begins (server/messaging/replies.ts).
const OPENINGS = {
  sent: /^Sent: /,
  not: /^Not sent: /,
  maybe: /^May have gone out: /,
  out: /^Went out: /,
};
const told = (o: Answering) =>
  o.told.map(
    (text) =>
      Object.entries(OPENINGS).find(([, opening]) => opening.test(text))?.[0] ??
      text,
  );
// Where the draft stands: what went out, whether the ask is open and with
// which choices, and whether it may have gone out.
const state = (o: Answering, id: string) => {
  const entry = o.store.get(id);
  return {
    out: o.google.sent.length,
    options: entry?.options ?? "closed",
    asks: entry?.messaging?.question !== undefined,
    maybe: entry?.messaging?.mayHaveGoneOut === true,
  };
};
const closed = (out: number) => ({
  out,
  options: "closed",
  asks: false,
  maybe: false,
});
const waits = (over: Partial<ReturnType<typeof state>> = {}) => ({
  out: 0,
  options: DRAFT,
  asks: false,
  maybe: false,
  ...over,
});
const choices = [
  ONCE,
  "Always allow for this recipient",
  "Always allow this tool",
  DENY,
];
const asked = (over: Partial<ReturnType<typeof state>> = {}) =>
  waits({ options: choices, asks: true, ...over });

// A draft with Google's question open.
async function asking() {
  const o = await answering();
  const { id, mail } = await o.draft();
  expect(await o.press(id, "Send")).toBe("asked");
  return { o, id, mail };
}
// Google does what the next reply call asks, and its answer is lost.
function loseAnswer(o: Answering) {
  o.google.after = (c) => {
    if (c.name !== "reply") return;
    o.google.after = null;
    throw new TypeError("connection lost");
  };
}
// The next reply call never gets to Google.
function loseCall(o: Answering) {
  o.google.intercept = (c) => {
    if (c.name !== "reply") return undefined;
    o.google.intercept = null;
    throw new TypeError("connection lost");
  };
}

describe("Send", () => {
  it("brings Google's question and sends nothing; the member's choice sends the same email once, and tells the agent", async () => {
    const o = await answering();
    const { id, entry, mail } = await o.draft("I paid *it*.");
    const seen: string[] = [];
    o.google.intercept = (c) =>
      void (c.name === "reply" && seen.push(JSON.stringify(c.args)));
    expect(await o.press(id, "Send")).toBe("asked");
    expect(state(o, id)).toEqual(asked());
    expect(o.told).toEqual([]);

    const card = (await o.card(id))!;
    const { question } = card.messaging!;
    expect(card.prompt).toBe(entry.prompt);
    expect(question!.title).toContain("Isomux");
    // Google's words as a person reads them: no marks, no hidden characters.
    for (const part of [mail.from, "Your bill", "I paid *it*."])
      expect([part, question!.text.includes(part)]).toEqual([part, true]);
    expect(question!.text).not.toMatch(/[\\\u2060\uFF20]/);

    expect(await o.press(id, `${ONCE}\nthanks`)).toBe("done");
    expect(state(o, id)).toEqual(closed(1));
    expect(told(o)).toEqual(["sent"]);
    expect(o.told[0]).toContain("thanks");
    // Google compares the two calls byte for byte; so does this.
    expect(seen.length).toBe(2);
    expect(seen[1]).toBe(seen[0]);
    expect(o.google.sent[0].args).toEqual(
      JSON.parse(JSON.stringify(entry.messaging!.email!.args)),
    );
  });

  it("goes out at once where Google asks nothing", async () => {
    const o = await answering();
    const { id } = await o.draft();
    o.google.allowsAll = true;
    expect(await o.press(id, "send\nthanks")).toBe("done");
    expect(state(o, id)).toEqual(closed(1));
    expect(told(o)).toEqual(["sent"]);
  });

  it("gives Google the choice that the member pressed: after an always, the next Send goes out at once", async () => {
    const { o, id } = await asking();
    expect(await o.press(id, choices[1])).toBe("done");
    const next = await o.draft("And thank you.");
    expect(await o.press(next.id, "Send")).toBe("done");
    expect(o.google.sent.length).toBe(2);
    // Another address still has its question.
    const other = await o.draft("ok", { from: "eva@home.example" });
    expect(await o.press(other.id, "Send")).toBe("asked");
  });

  it("with Don't allow sends nothing, tells Google and closes the ask, also when Google cannot be reached", async () => {
    for (const [what, arrange, calls] of [
      ["it answers", () => {}, 2],
      ["its answer is lost", loseCall, 2],
      [
        "no access token",
        (o) => {
          o.google.intercept = (c) => {
            if (c.name === "renew") throw new TypeError("no network");
            return undefined;
          };
          o.bench.now += HOUR;
        },
        1,
      ],
    ] as [string, (o: Answering) => void, number][]) {
      const { o, id } = await asking();
      arrange(o);
      expect([what, await o.press(id, DENY)]).toEqual([what, "done"]);
      expect([what, state(o, id), told(o), o.calls()]).toEqual([
        what,
        closed(0),
        ["not"],
        calls,
      ]);
    }
  });

  it("what the member added to the Send and to Google's choice both reach the agent", async () => {
    const o = await answering();
    const { id } = await o.draft();
    expect(await o.press(id, "Send\nFile the bill")).toBe("asked");
    expect(await o.press(id, `${ONCE}\nThen tell Eva`)).toBe("done");
    expect(o.told[0]).toContain("File the bill");
    expect(o.told[0]).toContain("Then tell Eva");
  });

  it("any other answer to the question is the member's own, and Google is not asked", async () => {
    for (const [op, text, outcome] of [
      ["asks.reply", "Write it shorter", "not"],
      ["asks.reply", "Don't send", "not"],
      ["asks.dismiss", undefined, "not"],
      ["asks.postpone", "Monday", "not"],
      ["asks.rewrite", "Shorter", "not"],
    ] as const) {
      const { o, id } = await asking();
      expect([op, await o.act(op, id, text)]).toEqual([op, "done"]);
      expect([op, state(o, id), told(o), o.calls()]).toEqual([
        op,
        closed(0),
        [outcome],
        1,
      ]);
      // A rewrite sends the agent back to the same route.
      if (op === "asks.rewrite") expect(o.told[0]).toContain(o.route);
    }
  });

  it("a choice that denies leaves no mark of a send when the agent cannot be told", async () => {
    const { o, id } = await asking();
    o.queue.push({ ok: false, status: 429, code: "usage_cap", message: "-" });
    expect(await o.press(id, DENY)).toBe("429 usage_cap");
    expect(state(o, id).maybe).toBe(false);
    expect(await o.press(id, "Don't send")).toBe("done");
    expect([state(o, id), told(o).at(-1)]).toEqual([closed(0), "not"]);
  });

  it("is refused while the question is open: an old page's Send answers nothing", async () => {
    const { o, id } = await asking();
    expect(await o.press(id, "Send")).toBe("409 messaging_google_asks");
    expect([state(o, id), o.calls()]).toEqual([asked(), 1]);
    expect(await o.press(id, ONCE)).toBe("done");
    expect(o.google.sent.length).toBe(1);
  });

  it("asks in the language of the member's page, and takes the choices in it", async () => {
    for (const [language, choice] of [
      ["es-419,es;q=0.9,en;q=0.8", "Permitir una vez"],
      ["fr-FR,fr;q=0.9", ONCE],
      [undefined, ONCE],
    ] as const) {
      const o = await answering();
      const { id } = await o.draft();
      expect(await o.press(id, "Send", { language })).toBe("asked");
      expect([language, o.store.get(id)?.options?.[0]]).toEqual([
        language,
        choice,
      ]);
      expect(await o.press(id, choice, { language })).toBe("done");
      expect([language, o.google.sent.length]).toEqual([language, 1]);
    }
  });
});

describe("the question", () => {
  it("is still there after a restart, and its answer sends", async () => {
    const { o, id } = await asking();
    await o.restart();
    expect(state(o, id)).toEqual(asked());
    expect(await o.press(id, ONCE)).toBe("done");
    expect([state(o, id), told(o)]).toEqual([closed(1), ["sent"]]);
  });

  // Google's state is half of an approval. The arguments repeat an email.
  it("shows no page, no agent and no history Google's state, the arguments or the try", async () => {
    const o = await answering();
    const { id } = await o.draft();
    await o.press(id, "Send", { tryId: "try-kept-inside" });
    const { question, email } = o.store.get(id)!.messaging!;
    // The office keeps what the page must not get.
    expect(question!.state).toContain("requestBinding");
    expect(question!.tryId).toBe("try-kept-inside");
    const secrets = ["requestBinding", "try-kept-inside", "htmlBody"];
    const card = JSON.stringify(await o.card(id));
    expect(card).toContain(question!.title);
    for (const secret of [...secrets, String(email!.connectedAt)])
      expect([secret, card.includes(secret)]).toEqual([secret, false]);

    expect(await o.press(id, ONCE)).toBe("done");
    const kept = o.history.getById(id)!.entry.messaging!;
    expect(kept.text).toBe("I paid it.");
    expect([kept.question, kept.email]).toEqual([undefined, undefined]);
    // A record holds the id of its last try, so that one is not asked here.
    const stored = storedText(o.db);
    for (const secret of ["requestBinding", "htmlBody"])
      expect([secret, stored.includes(secret)]).toEqual([secret, false]);
  });

  it("that Google no longer knows becomes a new one, which the member must answer again", async () => {
    const { o, id } = await asking();
    o.google.forgetQuestions();
    const first = o.store.get(id)!.messaging!.question!.state;
    expect(await o.press(id, ONCE)).toBe("asked");
    expect(state(o, id)).toEqual(asked());
    expect(o.store.get(id)!.messaging!.question!.state).not.toBe(first);
    expect(await o.press(id, ONCE)).toBe("done");
    expect(state(o, id)).toEqual(closed(1));
  });

  it("that is too old or used up ends: nothing went out, and Send begins a new one", async () => {
    const { o, id } = await asking();
    o.google.useUpQuestions();
    expect(await o.press(id, ONCE)).toMatch(/^(409|502) messaging_/);
    expect(state(o, id)).toEqual(waits());
    expect(await o.press(id, "Send")).toBe("asked");
    expect(await o.press(id, ONCE)).toBe("done");
    expect([state(o, id), told(o)]).toEqual([closed(1), ["sent"]]);
  });

  // Google words its errors in the language of the page, and Isomux cannot
  // read each one: the question must still end, and nobody may say "not sent".
  it("ends with any error of Google, also one in words that Isomux does not know", async () => {
    const { o, id } = await asking();
    o.google.useUpQuestions();
    expect(await o.press(id, ONCE, { language: "es" })).toBe(UNKNOWN);
    expect(state(o, id)).toEqual(waits({ maybe: true }));
    expect(await o.press(id, "Don't send")).toBe("done");
    expect(told(o)).toEqual(["maybe"]);
  });

  it("in a form that Isomux does not know is not asked: nothing goes out and the draft waits", async () => {
    const o = await answering();
    const { id } = await o.draft();
    const schema = { type: "string", title: "Allow?" };
    const say = (result: Record<string, unknown>) =>
      Response.json({
        id: 1,
        jsonrpc: "2.0",
        result: { resultType: "input_required", content: [], ...result },
      });
    const form = (choice: unknown, more: Record<string, unknown> = {}) => ({
      requestState: "s",
      inputRequests: {
        approval_choice: {
          method: "elicitation/create",
          params: {
            mode: "form",
            message: "To: x",
            requestedSchema: {
              type: "object",
              properties: { approval_choice: choice, ...more },
            },
          },
        },
      },
    });
    const good = {
      ...schema,
      enum: ["ALLOW_ONCE", "DENY_ONCE"],
      enumNames: ["Allow once", "Don't allow"],
    };
    const { requestState: _none, ...stateless } = form(good);
    for (const [what, answer] of [
      ["no state", stateless],
      ["no choices", form({ ...schema })],
      ["a name too few", form({ ...good, enumNames: ["Allow once"] })],
      ["one name twice", form({ ...good, enumNames: ["Allow", "Allow"] })],
      [
        "a choice of another kind",
        form({ ...good, enum: ["ALLOW_ONCE", "REPORT"] }),
      ],
      ["a second field", form(good, { reason: { type: "string" } })],
      [
        "a second request",
        {
          ...form(good),
          inputRequests: {
            ...form(good).inputRequests,
            more: { method: "elicitation/create", params: {} },
          },
        },
      ],
    ] as [string, Record<string, unknown>][]) {
      o.google.intercept = (c) =>
        c.name === "reply" ? say(answer) : undefined;
      expect([what, await o.press(id, "Send")]).toEqual([
        what,
        "502 messaging_send_failed",
      ]);
      expect([what, state(o, id)]).toEqual([what, waits()]);
    }
    // The same answer in the known form is asked.
    o.google.intercept = (c) =>
      c.name === "reply" ? say(form(good)) : undefined;
    expect(await o.press(id, "Send")).toBe("asked");
  });
});

// The page repeats a press by itself when it got no answer
// (ui/ask-answer-send.ts).
describe("the same press again", () => {
  it("of the Send that brought the question gets it again, and Google is not asked", async () => {
    const o = await answering();
    const { id } = await o.draft();
    const tryId = "t1";
    expect(await o.press(id, "Send", { tryId })).toBe("asked");
    expect(await o.press(id, "Send", { tryId })).toBe("asked");
    await o.restart();
    expect(await o.press(id, "Send", { tryId })).toBe("asked");
    expect([state(o, id), o.calls()]).toEqual([asked(), 1]);
  });

  it("of a choice never answers the new question that the choice brought", async () => {
    const { o, id } = await asking();
    o.google.forgetQuestions();
    const tryId = "t2";
    expect(await o.press(id, ONCE, { tryId })).toBe("asked");
    expect(await o.press(id, ONCE, { tryId })).toBe("asked");
    expect([state(o, id), o.calls()]).toEqual([asked(), 2]);
    expect(await o.press(id, ONCE)).toBe("done");
    expect(o.google.sent.length).toBe(1);
  });

  it("of a press with no answer from Google calls nobody", async () => {
    for (const question of [false, true]) {
      const o = await answering();
      const { id } = await o.draft();
      if (question) await o.press(id, "Send");
      const text = question ? ONCE : "Send";
      loseCall(o);
      const tryId = "t3";
      expect(await o.press(id, text, { tryId })).toBe(UNKNOWN);
      const calls = o.calls();
      expect(await o.press(id, text, { tryId })).toBe(UNKNOWN);
      await o.restart();
      expect(await o.press(id, text, { tryId })).toBe(UNKNOWN);
      expect([question, o.calls()]).toEqual([question, calls]);
    }
  });
});

describe("a call with no answer from Google", () => {
  it("leaves the question: the next press gives the same answer, so the email goes out once", async () => {
    // The call was lost before Google, or Google's answer after the email.
    for (const [what, lose, out] of [
      ["before", loseCall, 0],
      ["after", loseAnswer, 1],
    ] as const) {
      const { o, id } = await asking();
      lose(o);
      expect([what, await o.press(id, ONCE)]).toEqual([what, UNKNOWN]);
      expect([what, state(o, id)]).toEqual([what, asked({ out, maybe: true })]);
      const again = await o.press(id, ONCE);
      if (what === "before") {
        expect(again).toBe("done");
        expect([state(o, id), told(o)]).toEqual([closed(1), ["sent"]]);
        continue;
      }
      // Google takes one answer: the email is out, and Isomux cannot know.
      expect(again).toBe(UNKNOWN);
      expect(state(o, id)).toEqual(waits({ out: 1, maybe: true }));
      expect(await o.press(id, "Don't send")).toBe("done");
      expect([state(o, id), told(o)]).toEqual([closed(1), ["maybe"]]);
    }
  });

  it("on the first call leaves the draft as it may be out; a new Send asks again", async () => {
    const o = await answering();
    const { id } = await o.draft();
    loseCall(o);
    expect(await o.press(id, "Send")).toBe(UNKNOWN);
    expect(state(o, id)).toEqual(waits({ maybe: true }));
    expect(await o.press(id, "Send")).toBe("asked");
    // The first one still may be out: no question takes that back.
    expect(state(o, id)).toEqual(asked({ maybe: true }));
    expect(await o.press(id, DENY)).toBe("done");
    expect([state(o, id), told(o)]).toEqual([closed(0), ["maybe"]]);
  });

  it("is also an answer that says nothing: a 5xx, or a page", async () => {
    for (const answer of [
      () => googleSays.unavailable(),
      () => new Response("<html></html>"),
      () => Response.json({ id: 1, jsonrpc: "2.0", result: {} }),
    ]) {
      const { o, id } = await asking();
      o.google.intercept = (c) => (c.name === "reply" ? answer() : undefined);
      expect(await o.press(id, ONCE)).toBe(UNKNOWN);
      expect(state(o, id)).toEqual(asked({ maybe: true }));
      expect(o.told).toEqual([]);
    }
  });
});

describe("a press that is known to have sent nothing", () => {
  it("leaves the draft or the question as it was, with no mark, and a later press goes", async () => {
    const reply = (answer: () => Response) => (o: Answering) => {
      o.google.intercept = (c) => (c.name === "reply" ? answer() : undefined);
    };
    const refused = (status: number, text: string) => () =>
      Response.json(
        {
          id: 1,
          jsonrpc: "2.0",
          result: { isError: true, content: [{ type: "text", text }] },
        },
        { status },
      );
    for (const [what, want, arrange, calls] of [
      ["the minute's limit", /^502 /, reply(() => googleSays.minuteLimit()), 1],
      [
        "a call that Google did not take",
        /^502 messaging_send_failed$/,
        reply(() => googleSays.error(400, "bad")),
        1,
      ],
      [
        "no permission",
        /^502 messaging_not_linked$/,
        reply(refused(403, "Insufficient")),
        1,
      ],
      [
        "the day's limit",
        /^502 /,
        async (o: Answering) => {
          o.google.requestsToday = 5_000;
          o.google.mail();
          // The check meets the limit, so the office knows it.
          await o.bench.check();
        },
        0,
      ],
      // The access token is old, and its renewal gets no answer: nothing was
      // on its way to the reply tool.
      [
        "no renewal",
        /^502 /,
        (o: Answering) => {
          o.google.intercept = (c) => {
            if (c.name === "renew") throw new TypeError("no network");
            return undefined;
          };
          o.bench.now += HOUR;
        },
        0,
      ],
    ] as [string, RegExp, (o: Answering) => unknown, number][])
      for (const question of [false, true]) {
        const o = await answering();
        const { id } = await o.draft();
        if (question) await o.press(id, "Send");
        const before = state(o, id);
        const was = o.calls();
        await arrange(o);
        const text = question ? ONCE : "Send";
        expect([what, await o.press(id, text)]).toEqual([
          what,
          expect.stringMatching(want),
        ]);
        expect([what, question, state(o, id), o.calls() - was]).toEqual([
          what,
          question,
          before,
          calls,
        ]);
        expect([what, o.told]).toEqual([what, []]);

        // That one ends with the day.
        if (what === "the day's limit") continue;
        o.google.intercept = null;
        await o.bench.pass(16 * MINUTE);
        expect([what, await o.press(id, text)]).toEqual([
          what,
          question ? "done" : "asked",
        ]);
      }
  });

  it("after an access token that Google refused: it is renewed once and the call goes again", async () => {
    const { o, id } = await asking();
    o.google.expireAccess();
    expect(await o.press(id, ONCE)).toBe("done");
    expect([state(o, id), o.google.count("renew")]).toEqual([closed(1), 1]);
  });

  it("after an access token that Google refused twice: it asks no third time, and the draft waits", async () => {
    const { o, id } = await asking();
    const calls = o.calls();
    o.google.intercept = (c) => {
      if (c.name !== "reply") return undefined;
      if (o.calls() > calls + 2) throw new TypeError("connection lost");
      o.google.expireAccess();
      return undefined;
    };
    expect(await o.press(id, ONCE)).toBe("502 messaging_not_linked");
    expect([state(o, id), o.calls()]).toEqual([asked(), calls + 2]);
  });

  it("when Google ended the sign-in: the draft waits for a new one", async () => {
    const { o, id } = await asking();
    o.google.revokeProject("111");
    expect(await o.press(id, ONCE)).toBe("502 messaging_not_linked");
    expect(state(o, id)).toEqual(asked());
    expect(o.bench.state()).toMatchObject({ state: "dead" });
    expect((await o.signIn()).ok).toBe(true);
    expect(await o.press(id, ONCE)).toBe("done");
    expect(state(o, id)).toEqual(closed(1));
  });

  it("without the permission to send: the draft waits until the member gives it", async () => {
    const { o, id } = await asking();
    expect((await o.signIn({ withoutSend: true })).ok).toBe(true);
    const calls = o.calls();
    expect(await o.press(id, ONCE)).toBe("502 messaging_not_linked");
    expect([state(o, id), o.calls()]).toEqual([asked(), calls]);
    expect((await o.signIn()).ok).toBe(true);
    expect(await o.press(id, ONCE)).toBe("done");
  });
});

describe("the office as it is at the press", () => {
  const CHANGES: [string, (o: Answering) => unknown][] = [
    ["removed", (o) => o.bench.routes.remove(SAM, o.route)],
    [
      "read only",
      (o) => o.bench.routes.update(SAM, o.route, { replyMode: "read" }),
    ],
    [
      "another agent",
      (o) => o.bench.routes.update(SAM, o.route, { agentId: "trips" }),
    ],
    ["a dead route", (o) => o.bench.gone.add("mail")],
    ["no agent", (o) => o.agents.delete("mail")],
  ];

  it("refuses a draft whose route no longer answers, before either call, and tells the agent", async () => {
    for (const question of [false, true])
      for (const [what, change] of CHANGES) {
        const o = await answering();
        const { id } = await o.draft();
        if (question) await o.press(id, "Send");
        const calls = o.calls();
        change(o);
        const got = await o.press(id, question ? ONCE : "Send");
        expect([what, got]).toEqual([what, "409 messaging_route_gone"]);
        expect([what, state(o, id), told(o), o.calls()]).toEqual([
          what,
          closed(0),
          ["not"],
          calls,
        ]);
      }
  });

  it("refuses it for another mailbox, also with the same route; the same mailbox goes on", async () => {
    for (const same of [false, true]) {
      const { o, id } = await asking();
      const other = emptyMailbox("work@example.com");
      o.google.boxes.set("work", other);
      const key = o.google.client({
        project: "222",
        ...(same ? {} : { mailbox: "work" }),
      });
      expect((await o.signIn({ key })).ok).toBe(true);
      // The route takes the Primary tab, so it goes on with the new mailbox.
      expect(o.bench.routes.list(SAM)[0].dead).toBeUndefined();
      const calls = o.calls();
      const got = await o.press(id, ONCE);
      if (same) {
        expect(got).toBe("done");
        expect(o.google.sent.length).toBe(1);
        continue;
      }
      expect(got).toMatch(/^409 messaging_/);
      expect([state(o, id), o.calls()]).toEqual([closed(0), calls]);
      expect(told(o)).toEqual(["not"]);
    }
  });

  it("is checked once more after the wait for an access token", async () => {
    for (const [what, change] of CHANGES) {
      const { o, id } = await asking();
      o.bench.now += HOUR;
      const renewal = holdCall(o, "renew");
      const end = o.press(id, ONCE);
      await renewal.reached;
      change(o);
      renewal.go();
      expect([what, await end]).toEqual([what, "409 messaging_route_gone"]);
      expect([what, state(o, id), o.calls()]).toEqual([what, closed(0), 1]);
    }
  });

  it("an email that Google sent is told as sent, whatever ended meanwhile", async () => {
    for (const [what, change] of [
      ["a disconnect", (o) => o.bench.supervisor.disconnect(SAM)],
      ["a pause", (o) => o.bench.supervisor.pause(SAM)],
      ["a shutdown of the mailbox", (o) => o.bench.supervisor.shutdown()],
    ] as [string, (o: Answering) => unknown][]) {
      const { o, id } = await asking();
      const google = holdCall(o, "reply", { after: true });
      const end = o.press(id, ONCE);
      await google.reached;
      await change(o);
      google.go();
      expect([what, await end]).toEqual([what, "done"]);
      expect([what, state(o, id), told(o)]).toEqual([
        what,
        closed(1),
        ["sent"],
      ]);
    }
  });
});

// The agent's queue can refuse the word about its draft. The member then
// presses again, which must tell the agent and send nothing more.
// A Disconnect promises that no file of the mailbox stays.
it("an email that left while the member disconnected brings no file back", async () => {
  const { o, id } = await asking();
  const { reached, go } = holdCall(o, "reply", { after: true });
  const press = o.press(id, ONCE);
  await reached;
  o.bench.supervisor.disconnect(SAM);
  go();
  expect(await press).toBe("done");
  expect([state(o, id), told(o)]).toEqual([closed(1), ["sent"]]);
  expect(existsSync(gmailMemberDir(o.bench.stateRoot, SAM))).toBe(false);
});

it("a stored draft with a part that this release cannot read still takes an answer", async () => {
  for (const [part, broken, after, again] of [
    ["question", "x", waits(), "asked"],
    ["question", { text: "?" }, waits(), "asked"],
    ["email", { args: {} }, asked(), "409 messaging_route_gone"],
  ] as const) {
    const { o, id } = await asking();
    const stored = JSON.parse(readFileSync(o.asksFile, "utf8")) as {
      messaging: Record<string, unknown>;
    }[];
    stored[0].messaging[part] = broken;
    writeFileSync(o.asksFile, JSON.stringify(stored));
    await o.restart();
    const row = [part, broken];
    expect([...row, state(o, id)]).toEqual([...row, after]);
    const text = part === "question" ? "Send" : ONCE;
    expect([...row, await o.press(id, text)]).toEqual([...row, again]);
    expect(o.google.sent.length).toBe(0);
  }
});

describe("an email that went out while the agent was not told", () => {
  const FULL = {
    ok: false,
    status: 429,
    code: "usage_cap",
    message: "capped",
  } as const;

  it("is never sent again: a second press tells the agent, in the words of either step, also after a restart", async () => {
    for (const asks of [false, true])
      for (const restart of [false, true])
        for (const text of ["Send", ONCE]) {
          const o = await answering();
          const { id } = await o.draft();
          if (asks) await o.press(id, "Send");
          else o.google.allowsAll = true;
          o.queue.push(FULL);
          expect(await o.press(id, asks ? ONCE : "Send")).toBe(
            "429 messaging_sent_not_told",
          );
          // The member reads "Press Send again", so there is a Send.
          expect(state(o, id)).toEqual(waits({ out: 1, maybe: true }));
          // Google would send each new one from now on.
          o.google.allowsAll = true;
          if (restart) await o.restart();
          const calls = o.calls();
          const row = [asks, restart, text];
          expect([...row, await o.press(id, text)]).toEqual([...row, "done"]);
          expect([...row, state(o, id), o.calls()]).toEqual([
            ...row,
            closed(1),
            calls,
          ]);
          // Google's choice is no longer on the card, so its words are the
          // member's own then. Nothing may say that it did not go out.
          const [, second] = told(o);
          expect([...row, ["sent", text === ONCE && "out"]]).toEqual([
            ...row,
            expect.arrayContaining([second]),
          ]);
        }
  });

  it("has Send again also when the agent's queue fails with an error", async () => {
    const { o, id } = await asking();
    o.queue.push(new Error("disk full"));
    expect(await o.press(id, ONCE)).toBe("500 messaging_sent_not_told");
    expect(state(o, id)).toEqual(waits({ out: 1, maybe: true }));
  });

  it("is told as out when the member then does not send it", async () => {
    const { o, id } = await asking();
    o.queue.push(FULL);
    await o.press(id, ONCE);
    expect(await o.press(id, "Don't send")).toBe("done");
    expect(told(o)).toEqual(["sent", "out"]);
  });
});
