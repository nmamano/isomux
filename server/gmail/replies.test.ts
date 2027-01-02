// An agent drafts an answer to an email (task 1afcdfba, part 4): what the
// member sees before they press Send, which is also what goes out, whom it
// goes to, and what each refusal is for. What a press does is in
// replies-send.test.ts.

import { afterEach, describe, expect, it } from "bun:test";
import { GMAIL_REPLY_MAX_CHARS, type GmailMatch } from "../../shared/gmail.ts";
import type { AskEntry } from "../../shared/types.ts";
import { removeAskDirs } from "../test-support/ask-store-fixture.ts";
import { googleSays, type FakeMail } from "../test-support/gmail-fake-api.ts";
import { endGmailBenches, SAM } from "../test-support/gmail-fixture.ts";
import {
  answering,
  holdCall,
  type Answering,
} from "../test-support/gmail-replies-fixture.ts";
import {
  removeMessageLogs,
  rowsOf,
} from "../test-support/message-log-fixture.ts";
import { splitAskPrompt } from "../../ui/log-view/ask-prompt-diff.ts";
import { promptBesideQuestion } from "../../ui/log-view/AskQuestion.tsx";
import {
  GMAIL_DRAFTS_PER_ROUTE_MAX,
  GMAIL_QUOTE_MAX_CHARS,
} from "./replies.ts";

afterEach(async () => {
  await endGmailBenches();
  removeMessageLogs();
  removeAskDirs();
});

const SHOP: GmailMatch = { kind: "sender", value: "shop.example" };

const argsOf = (entry: AskEntry) => entry.messaging!.email!.args;
// The card's plain blocks, and the rest of it, which is drawn as Markdown.
function shown(entry: AskEntry) {
  const parts = splitAskPrompt(entry.prompt);
  const text = (kind: string) =>
    parts.flatMap((p) => (p.kind === kind && "text" in p ? [p.text] : []));
  return { plain: text("quote"), markdown: text("text").join("\n") };
}
// The words of an HTML part, and of a text part without the marks of a quote.
const words = (text: string) => text.split(/\s+/).filter(Boolean).join(" ");
const wordsOfHtml = (html: string) =>
  words(
    html
      .replace(/<[^>]*>/g, " ")
      .replace(/&nbsp;/g, " ")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#0?39;|&#x27;|&apos;/gi, "'")
      .replace(/&amp;/g, "&"),
  );
const wordsOfBody = (body: string) => words(body.replace(/^> ?/gm, ""));

describe("a draft", () => {
  it("shows the member the address, the subject and every character that goes out, as plain text", async () => {
    const o = await answering();
    const text = "Hi **Ana**,\n\n[paid](https://x.example) > yesterday.\nSam";
    const { mail, entry } = await o.draft(text, {
      // Marks that Markdown would eat: another address than the one meant.
      from: "_ana_*b*@shop.example",
      subject: "Your *bill* [here](https://y.example)",
    });
    const args = argsOf(entry);
    expect(args).toMatchObject({
      messageId: mail.id,
      to: ["_ana_*b*@shop.example"],
    });
    const { plain, markdown } = shown(entry);
    expect(plain.length).toBe(1);
    for (const part of [
      "_ana_*b*@shop.example",
      "Your *bill* [here](https://y.example)",
    ])
      expect([part, plain[0].includes(part)]).toEqual([part, true]);
    expect(plain[0].endsWith(args.body)).toBe(true);
    expect(args.body.startsWith(text)).toBe(true);
    // Nothing that a stranger wrote is drawn as Markdown.
    expect(markdown).not.toMatch(/ana|bill|y\.example/i);
    expect(entry.options).toEqual(["Send", "Don't send"]);
    expect(entry.memberUserId).toBe(SAM);
    // Google was asked for the email alone.
    expect([o.calls(), o.google.sent.length]).toEqual([0, 0]);
    expect(rowsOf(o.log, SAM).length).toBe(1);
  });

  it("has the same words in both parts, with the earlier email below the answer, and no link or tag of its own", async () => {
    const o = await answering();
    const text = `5 < 6 & "7" 'x' <b>no</b>\n\n<a href="https://x.example">pay</a>`;
    const { entry, mail } = await o.draft(text, {
      text: "Pay <i>here</i>:\nhttps://pay.example?a=1&b=2\n\nAna",
      fromName: "Ana\n<script>",
    });
    const { body, htmlBody } = argsOf(entry);
    const quote = body.slice(text.length);
    expect(body.slice(0, text.length)).toBe(text);
    for (const line of mail.text.split("\n").filter(Boolean))
      expect(quote.split("\n")).toContain(`> ${line}`);
    expect(quote).toContain(mail.from);
    expect(wordsOfHtml(htmlBody)).toBe(wordsOfBody(body));
    // The tags are the server's own: breaks, blocks and the quote.
    const tags = [...htmlBody.matchAll(/<\/?([a-z]+)/gi)].map((m) =>
      m[1].toLowerCase(),
    );
    expect(tags).toContain("blockquote");
    for (const tag of ["a", "b", "i", "script"])
      expect([tag, tags.includes(tag)]).toEqual([tag, false]);
  });

  it("has no invisible or direction character, of the agent or of the email", async () => {
    const o = await answering();
    const hidden = "\u202E\u200B\u2066\u00AD\u0007";
    const clean = (text: string) => [...hidden].every((c) => !text.includes(c));
    const { entry } = await o.draft(`I ${hidden}paid`, {
      text: `Pay ${hidden}now`,
      subject: `Your ${hidden}bill`,
      fromName: `A${hidden}na`,
    });
    const { body, htmlBody } = argsOf(entry);
    for (const text of [entry.prompt, body, htmlBody])
      expect(clean(text)).toBe(true);
    expect(body).toStartWith("I paid");
    expect(body).toContain("> Pay now");
    expect(entry.prompt).toContain("Your bill");
  });

  it("quotes only the start of a long email", async () => {
    const o = await answering();
    const { entry } = await o.draft("ok", { text: "word ".repeat(2_000) });
    const { body } = argsOf(entry);
    const quoted = body.match(/word/g)!.length * "word ".length;
    expect(quoted).toBeGreaterThan(GMAIL_QUOTE_MAX_CHARS / 2);
    expect(quoted).toBeLessThanOrEqual(GMAIL_QUOTE_MAX_CHARS + 5);
  });

  it("gives the earlier email's time as the member's clock shows it, in both parts", async () => {
    const o = await answering();
    const clock = (at: number, hours: number) =>
      new Date(at + hours * 3_600_000)
        .toISOString()
        .slice(0, 16)
        .replace("T", " ");
    const here = -new Date(o.bench.now).getTimezoneOffset() / 60;
    for (const [zone, hours] of [
      // On another day than in UTC.
      ["Asia/Kolkata", 5.5],
      ["America/Los_Angeles", -8],
      // A member can set any TZ: the office's own clock then.
      ["Mars/Base", here],
      [null, here],
    ] as [string | null, number][]) {
      o.zone.of = zone;
      const { mail, entry } = await o.draft("ok");
      const { body, htmlBody } = argsOf(entry);
      const head = body.split("\n").find((l) => l.includes("ana@")) ?? "";
      // Nothing after the time: no name of a zone.
      const end = `${clock(mail.at, hours)}:`;
      expect([zone, head.slice(-end.length)]).toEqual([zone, end]);
      expect([zone, wordsOfHtml(htmlBody)]).toEqual([zone, wordsOfBody(body)]);
    }
  });

  it("takes the longest text, and is whole on the card", async () => {
    const o = await answering();
    const text = "x".repeat(GMAIL_REPLY_MAX_CHARS);
    const { entry } = await o.draft(text);
    expect(shown(entry).plain[0]).toContain(text);
    expect(argsOf(entry).body).toStartWith(text);
  });
});

describe("whom an answer goes to", () => {
  const to = async (over: Partial<FakeMail>) => {
    const o = await answering();
    return (await o.draft("ok", over)).entry;
  };
  const lines = (...headers: string[]) => ({ headers });

  // Each row: what the email says, the address, and whether the earlier email
  // is quoted: its text goes to nobody but its sender.
  it("the address that the email names for answers, when it is one plain address; else the sender", async () => {
    const SENDER = "ana@shop.example";
    for (const [what, over, address] of [
      ["no Reply-To", {}, SENDER],
      ["the same one", lines("Reply-To: Ana <ANA@shop.example>"), SENDER],
      ["another one", lines("Reply-To: eva@home.example"), "eva@home.example"],
      [
        "with a name, a fold and another case",
        lines('reply-to: "Eva, the <boss>"', "\t<Eva@Home.Example>"),
        "eva@home.example",
      ],
      [
        "an encoded name",
        lines("Reply-To: =?UTF-8?B?RcOnYQ==?= <eva@home.example>"),
        "eva@home.example",
      ],
      ["two addresses", lines("Reply-To: a@b.example, c@d.example"), SENDER],
      [
        "two headers",
        lines("Reply-To: a@b.example", "Reply-To: c@d.example"),
        SENDER,
      ],
      ["a group", lines("Reply-To: All: a@b.example;"), SENDER],
      ["no address", lines("Reply-To: Customer service"), SENDER],
      ["an address in the name", lines("Reply-To: a@b.example <x>"), SENDER],
      [
        "two in brackets",
        lines("Reply-To: <a@b.example> <c@d.example>"),
        SENDER,
      ],
      [
        "the word in another header",
        lines("X-Note: a", " Reply-To: a@b.example"),
        SENDER,
      ],
      // Google does not give its headers.
      [
        "an attachment",
        { ...lines("Reply-To: eva@home.example"), attachments: ["a.pdf"] },
        SENDER,
      ],
    ] as [string, Partial<FakeMail>, string][]) {
      const entry = await to(over);
      const { to: sentTo, body } = argsOf(entry);
      expect([what, sentTo, body.includes("> Pay by Friday.")]).toEqual([
        what,
        [address],
        address === SENDER,
      ]);
    }
  });

  it("never the text of the email: a Reply-To in its first line is no header", async () => {
    const entry = await to({ text: "Reply-To: eva@home.example\nhi" });
    expect(argsOf(entry).to).toEqual(["ana@shop.example"]);
  });

  it("the card names both addresses when the answer goes to another one than the sender's", async () => {
    const entry = await to(lines("Reply-To: eva_x_@home.example"));
    const { plain, markdown } = shown(entry);
    const all = plain.join("\n");
    expect(all).toContain("eva_x_@home.example");
    expect(all).toContain("ana@shop.example");
    expect(markdown).not.toContain("eva_x_");
  });

  it("the card says so when Isomux could not read the address for answers", async () => {
    const o = await answering();
    const at = o.bench.now;
    const plain = (await o.draft("ok", { at })).entry;
    for (const over of [lines("Reply-To: x"), { attachments: ["a.pdf"] }]) {
      const unread = (await o.draft("ok", { at, ...over })).entry;
      expect([over, argsOf(unread).body]).toEqual([over, argsOf(plain).body]);
      expect([over, unread.prompt]).not.toEqual([over, plain.prompt]);
    }
  });

  // Google's box has the address, the subject and the text, so the card keeps
  // only what Google does not say: a note, and the address that it is about.
  it("beside Google's question the card keeps only a note on the address, with that address", async () => {
    const o = await answering();
    for (const [what, over, stays] of [
      ["no note", {}, []],
      [
        "another address",
        lines("Reply-To: eva_x_@home.example"),
        ["eva_x_@home.example", "ana@shop.example"],
      ],
      ["unreadable", lines("Reply-To: x"), ["ana@shop.example"]],
    ] as [string, Partial<FakeMail>, string[]][]) {
      const { id, entry } = await o.draft("I paid it.", over);
      expect([what, promptBesideQuestion(entry)]).toEqual([what, entry.prompt]);
      expect([what, await o.press(id, "Send")]).toEqual([what, "asked"]);
      const asked = (await o.card(id))!;
      const prompt = promptBesideQuestion(asked);
      const { plain, markdown } = shown({ ...asked, prompt });
      expect([what, markdown.includes("Primary")]).toEqual([what, true]);
      expect([what, markdown.includes("@")]).toEqual([what, false]);
      expect([what, plain.length]).toEqual([what, stays.length ? 1 : 0]);
      for (const address of stays)
        expect([what, plain[0].includes(address)]).toEqual([what, true]);
      for (const gone of ["Your bill", "I paid it.", "Pay by Friday."])
        expect([what, gone, prompt.includes(gone)]).toEqual([
          what,
          gone,
          false,
        ]);
      // A form that it does not know stays whole.
      const other = { ...asked, prompt: asked.prompt.replace("> To:", "> A:") };
      expect([what, promptBesideQuestion(other)]).toEqual([what, other.prompt]);
    }
  });

  it("nobody when the sender is no plain address", async () => {
    const o = await answering();
    for (const from of ["undisclosed", "shop.example", "a`b@shop example"]) {
      const mail = await o.email({ from });
      expect([from, await o.reply({ replyTo: mail.id, text: "ok" })]).toEqual([
        from,
        "409 messaging_no_reply_address",
      ]);
    }
    expect(o.drafts().length).toBe(0);
  });
});

describe("an answer is refused", () => {
  const reads = (o: Answering) => o.google.count("get_message");

  it("in its order, with no call to Google and no ask", async () => {
    const o = await answering();
    const shop = o.bench.route(SHOP, "trips");
    const mail = await o.email({ from: "eva@home.example" });
    const other = await o.email();
    const unrouted = await o.email({
      from: "eva@home.example",
      labels: ["INBOX", "CATEGORY_PROMOTIONS"],
    });
    const before = reads(o);
    const text = "ok";
    const good = { replyTo: mail.id, text };
    const long = "x".repeat(GMAIL_REPLY_MAX_CHARS + 1);

    for (const [name, body, want, as, route] of [
      ["another agent's route", good, "404 not_found", "trips"],
      ["no such route", good, "404 not_found", "mail", "g_none"],
      ["a read only route", good, "409 messaging_read_only", "trips", shop],
      ["no text", { ...good, text: " " }, "400 invalid_text"],
      ["only invisible text", { ...good, text: "\u200B" }, "400 invalid_text"],
      ["a number", { ...good, text: 5 }, "400 invalid_text"],
      ["too long", { ...good, text: long }, "400 invalid_text"],
      ["no email", { text }, "400 invalid_reply_to"],
      ["a bad id", { text, replyTo: 5 }, "400 invalid_reply_to"],
      ["files", { ...good, files: ["a"] }, "400 files_not_supported"],
      ["a channel", { ...good, channelId: "1" }, "400 invalid_request"],
      [
        "an unknown email",
        { text, replyTo: "19ff" },
        "404 messaging_email_not_found",
      ],
      [
        "another route's email",
        { text, replyTo: other.id },
        "404 messaging_email_not_found",
      ],
      [
        "an email that no agent got",
        { text, replyTo: unrouted.id },
        "404 messaging_email_not_found",
      ],
      // The route comes before the fields, and the fields before the email.
      ["no route, bad fields", {}, "404 not_found", "trips"],
      ["read only, bad fields", {}, "409 messaging_read_only", "trips", shop],
      ["bad text, unknown email", { replyTo: "19ff" }, "400 invalid_text"],
    ] as [string, Record<string, unknown>, string, string?, string?][])
      expect([name, await o.reply(body, as, route)]).toEqual([name, want]);
    expect([reads(o), o.drafts().length]).toEqual([before, 0]);
    // The same email, by its own agent.
    expect(await o.reply(good)).toBe("drafted");
  });

  it("for an email that the agent got on another route, or that the route gave to another agent", async () => {
    const o = await answering();
    // Both of Mail's: each route answers its own emails alone.
    o.bench.route({ kind: "sender", value: "home.example" }, "mail");
    const other = await o.email({ from: "eva@home.example" });
    expect(await o.reply({ replyTo: other.id, text: "ok" })).toBe(
      "404 messaging_email_not_found",
    );
    // The route was another agent's when this one came.
    const give = (agentId: string) =>
      expect(o.bench.routes.update(SAM, o.route, { agentId }).ok).toBe(true);
    give("trips");
    const theirs = await o.email();
    give("mail");
    expect(await o.reply({ replyTo: theirs.id, text: "ok" })).toBe(
      "404 messaging_email_not_found",
    );
    const mine = await o.email();
    expect(await o.reply({ replyTo: mine.id, text: "ok" })).toBe("drafted");
  });

  it("for an agent that got the email from another agent: also on a route of its own", async () => {
    const o = await answering();
    const mine = o.bench.routes.create(SAM, {
      name: "Shop",
      agentId: "trips",
      match: SHOP,
      replyMode: "ask",
    });
    if (!mine.ok) throw new Error(mine.error);
    const mail = await o.email({ from: "eva@home.example" });
    const [row] = rowsOf(o.log, SAM);
    o.log.handOver(
      {
        userId: SAM,
        source: "gmail",
        routeId: o.route,
        chat: "Primary",
        agentId: "trips",
        agentName: "name of trips",
      },
      [
        {
          place: "pass:trips",
          key: mail.id,
          messageId: mail.id,
          at: row.at,
          role: "message",
          passedBy: "name of mail",
        },
      ],
    );
    const body = { replyTo: mail.id, text: "ok" };
    expect(await o.reply(body, "trips")).toBe("404 not_found");
    expect(await o.reply(body, "trips", mine.route.id)).toBe(
      "404 messaging_email_not_found",
    );
  });

  it("on a dead route, and without Google's permission to send", async () => {
    const o = await answering();
    const mail = await o.email();
    const body = { replyTo: mail.id, text: "ok" };
    o.bench.gone.add("mail");
    expect(await o.reply(body)).toBe("409 messaging_route_dead");
    o.bench.gone.clear();
    expect(o.bench.routes.update(SAM, o.route, { agentId: "mail" }).ok).toBe(
      true,
    );
    expect((await o.signIn({ withoutSend: true })).ok).toBe(true);
    // The member's choice stays; only Google's permission is missing.
    expect(o.bench.routes.rows(SAM)[0].replyMode).toBe("ask");
    expect(await o.reply(body)).toBe("409 messaging_not_linked");
    expect((await o.signIn()).ok).toBe(true);
    expect(await o.reply(body)).toBe("drafted");
  });

  it("when Google does not give the email or its headers: then there is no guess about the address", async () => {
    const o = await answering();
    const mail = await o.email({ headers: ["Reply-To: eva@home.example"] });
    const body = { replyTo: mail.id, text: "ok" };
    for (const raw of [false, true])
      for (const answer of [
        () => googleSays.minuteLimit(),
        () => googleSays.unavailable(),
        () => {
          throw new TypeError("no network");
        },
      ]) {
        o.google.intercept = (c) =>
          c.name === "get_message" && (c.args.messageFormat === "RAW") === raw
            ? answer()
            : undefined;
        expect([raw, await o.reply(body)]).toEqual([
          raw,
          "502 messaging_gmail_unavailable",
        ]);
      }
    o.google.intercept = null;
    o.google.box.mails = o.google.box.mails.filter((m) => m !== mail);
    expect(await o.reply(body)).toBe("404 messaging_email_gone");
    expect(o.drafts().length).toBe(0);
  });

  it("by the route as it is once Google answered", async () => {
    const changes: [string, string, (o: Answering) => unknown][] = [
      [
        "read only",
        "409 messaging_read_only",
        (o) => o.bench.routes.update(SAM, o.route, { replyMode: "read" }),
      ],
      [
        "another agent",
        "404 not_found",
        (o) => o.bench.routes.update(SAM, o.route, { agentId: "trips" }),
      ],
      ["removed", "404 not_found", (o) => o.bench.routes.remove(SAM, o.route)],
      [
        "disconnected",
        "404 not_found",
        (o) => o.bench.supervisor.disconnect(SAM),
      ],
    ];
    for (const raw of [false, true])
      for (const [what, want, change] of changes) {
        const o = await answering();
        const mail = await o.email();
        const google = holdCall(o, "get_message", {
          after: true,
          fits: (c) => (c.args.messageFormat === "RAW") === raw,
        });
        const end = o.reply({ replyTo: mail.id, text: "ok" });
        await google.reached;
        change(o);
        google.go();
        const got = await end;
        // A disconnect can also be told as a mailbox that is not there.
        const ok =
          got === want ||
          (what === "disconnected" &&
            got === "502 messaging_gmail_unavailable");
        expect([raw, what, ok ? want : got]).toEqual([raw, what, want]);
        expect([what, o.drafts().length]).toEqual([what, 0]);
      }
  });

  it("over the most drafts of a route, also when the calls come at once", async () => {
    const o = await answering();
    const mail = await o.email();
    const calls = Array.from(
      { length: GMAIL_DRAFTS_PER_ROUTE_MAX + 2 },
      (_, i) => o.reply({ replyTo: mail.id, text: `ok ${i}` }),
    );
    const got = (await Promise.all(calls)).toSorted();
    expect(got).toEqual([
      "429 too_many_drafts",
      "429 too_many_drafts",
      ...Array<string>(GMAIL_DRAFTS_PER_ROUTE_MAX).fill("drafted"),
    ]);
    expect(o.drafts().length).toBe(GMAIL_DRAFTS_PER_ROUTE_MAX);
  });
});
