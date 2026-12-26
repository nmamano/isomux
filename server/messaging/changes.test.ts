// An agent edits or deletes its own message on a Discord or a Telegram route
// (task bf6e1771): which messages it can change, the order of the checks, the
// cap, each answer of the app, the saved text around an edit, and the ask on
// a route with the Send step. The contract is the same for both apps, so each
// case runs on both; what only one app has is at the end. The rig goes down
// to the app's HTTP requests (server/test-support/messaging-change-rig.ts).
// The list itself: posted.test.ts. The requests' own shape:
// server/discord/rest.test.ts and server/telegram/api.test.ts.

import { afterEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, renameSync, rmSync } from "fs";
import {
  DISCORD_DRAFTS_PER_ROUTE_MAX,
  DISCORD_REPLY_MAX_CHARS,
  DISCORD_SENDS_MAX,
  DISCORD_SENDS_WINDOW_MS,
} from "../discord/replies.ts";
import {
  TELEGRAM_CAPTION_MAX_CHARS,
  TELEGRAM_DRAFTS_PER_ROUTE_MAX,
  TELEGRAM_REPLY_MAX_CHARS,
  TELEGRAM_SENDS_MAX,
  TELEGRAM_SENDS_WINDOW_MS,
} from "../telegram/replies.ts";
import {
  BOT,
  CHAT,
  CHAT2,
  SIDE,
  THREAD,
  U,
  changeRig,
  outcome,
  type ChangeApp,
  type ChangeRig,
} from "../test-support/messaging-change-rig.ts";
import {
  DELETE_OPTION,
  DONT_DELETE_OPTION,
  DONT_EDIT_OPTION,
  EDIT_OPTION,
} from "./changes.ts";
import type { MessagingAnswerInput, MessagingAnswerResult } from "./replies.ts";

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});
function rig(app: ChangeApp): ChangeRig {
  const t = changeRig(app);
  roots.push(t.root);
  return t;
}

const LIMITS = {
  discord: {
    text: DISCORD_REPLY_MAX_CHARS,
    sends: DISCORD_SENDS_MAX,
    windowMs: DISCORD_SENDS_WINDOW_MS,
    drafts: DISCORD_DRAFTS_PER_ROUTE_MAX,
  },
  telegram: {
    text: TELEGRAM_REPLY_MAX_CHARS,
    sends: TELEGRAM_SENDS_MAX,
    windowMs: TELEGRAM_SENDS_WINDOW_MS,
    drafts: TELEGRAM_DRAFTS_PER_ROUTE_MAX,
  },
};

// What a restarted server knows of the message's text.
function saved(t: ChangeRig, routeId: string, messageId: string) {
  const m = t.restarted().find(U, {
    routeId,
    messageId,
    agentId: "agent-a",
    botId: t.place === CHAT ? "555" : BOT,
  });
  return m && { text: m.text, pending: m.pending ?? [] };
}

// The list file of the route cannot be read or written while `run` runs.
async function withBrokenList(
  t: ChangeRig,
  routeId: string,
  run: () => Promise<unknown>,
) {
  const file = t.listFile(routeId);
  renameSync(file, `${file}.kept`);
  mkdirSync(`${file}/in-the-way`, { recursive: true });
  try {
    await run();
  } finally {
    rmSync(file, { recursive: true });
    renameSync(`${file}.kept`, file);
  }
}

// The next request waits at the app until `release`.
function hold(t: ChangeRig) {
  const reached = Promise.withResolvers<void>();
  const held = Promise.withResolvers<void>();
  t.h.during = () => {
    t.h.during = null;
    reached.resolve();
    return held.promise;
  };
  return { reached: reached.promise, release: held.resolve };
}

const refusalOf = (r: MessagingAnswerResult) =>
  r.kind === "deliver" ? (r.refusal?.code ?? "no refusal") : `fail ${r.code}`;

for (const app of ["discord", "telegram"] as const) {
  const limits = LIMITS[app];

  describe(`${app}: a change at once`, () => {
    it("an edit reaches the message with the route's prefix as it is now, and can come again; a delete takes the message off the list", async () => {
      const t = rig(app);
      const route = t.add();
      const id = await t.post(route.id, "first");
      t.setPrefix(route.id, "Office:");
      expect(await t.edit(route.id, id, "second")).toEqual({
        ok: true,
        status: "edited",
        messageId: id,
      });
      expect(outcome(await t.edit(route.id, id, "third"))).toBe("ok");
      expect(saved(t, route.id, id)).toEqual({ text: "third", pending: [] });
      expect(await t.del(route.id, id)).toEqual({
        ok: true,
        status: "deleted",
        messageId: id,
      });
      expect(t.changes()).toEqual([
        ["edit", t.place, [id], t.prefixed("Office:", "second")],
        ["edit", t.place, [id], t.prefixed("Office:", "third")],
        ["delete", t.place, [id]],
      ]);
      for (const again of [
        await t.edit(route.id, id, "x"),
        await t.del(route.id, id),
      ])
        expect(outcome(again)).toBe("404 messaging_message_unknown");
      expect(t.changes()).toHaveLength(3);
    });

    it("only a message the agent itself posted on that route: another agent's, another route's and an unknown one get one and the same refusal", async () => {
      const t = rig(app);
      const route = t.add();
      const other = t.add({ second: true, name: "second" });
      const mine = await t.post(route.id, "mine");
      t.update(route.id, { agentId: "agent-b" });
      const theirs = await t.post(route.id, "theirs", { agentId: "agent-b" });
      // The route is agent-b's now: it cannot touch agent-a's message, and
      // agent-a has no such route.
      expect(outcome(await t.edit(route.id, mine, "x", "agent-b"))).toBe(
        "404 messaging_message_unknown",
      );
      expect(outcome(await t.edit(route.id, mine, "x"))).toBe("404 not_found");
      t.update(route.id, { agentId: "agent-a" });
      const refusals = [
        await t.edit(route.id, theirs, "x"),
        await t.del(route.id, theirs),
        await t.edit(other.id, mine, "x"),
        await t.del(other.id, mine),
        await t.edit(route.id, "424242", "x"),
        await t.del(route.id, "no id"),
      ];
      for (const r of refusals) expect(r).toEqual(refusals[0]);
      expect(outcome(refusals[0])).toBe("404 messaging_message_unknown");
      expect(t.changes()).toEqual([]);
      // The enabling state: agent-a's own message can change.
      expect(outcome(await t.edit(route.id, mine, "x"))).toBe("ok");
    });

    it("the checks run in order, each on the route as it is now, and a refused change never reaches the app", async () => {
      const t = rig(app);
      const route = t.add();
      const id = await t.post(route.id, "first");
      const both = async (messageId: string, text: unknown) => [
        outcome(await t.edit(route.id, messageId, text)),
        outcome(await t.del(route.id, messageId)),
      ];
      const twice = (code: string) => [code, code];

      // Each state fails every check after its own too.
      t.h.connected = false;
      expect(await both(id, "fine")).toEqual(twice("502 messaging_not_linked"));
      expect(outcome(await t.edit(route.id, id, ""))).toBe("400 invalid_text");
      expect(await both("424242", "")).toEqual(
        twice("404 messaging_message_unknown"),
      );
      t.update(route.id, { replyMode: "read" });
      expect(await both("424242", "")).toEqual(
        twice("409 messaging_read_only"),
      );
      t.h.reaches = false;
      expect(await both("424242", "")).toEqual(
        twice("409 messaging_route_dead"),
      );
      t.agents.delete("agent-a");
      expect(await both("424242", "")).toEqual(twice("404 not_found"));
      expect(t.changes()).toEqual([]);
    });

    it("an edit has the length limit of a new message, the prefix counted; other text is refused", async () => {
      const t = rig(app);
      const route = t.add({ prefix: "Office:" });
      const id = await t.post(route.id, "first");
      const room = limits.text - t.prefixed("Office:", "").length;
      for (const text of ["", " \n ", 5, undefined, "x".repeat(room + 1)])
        expect(outcome(await t.edit(route.id, id, text))).toBe(
          "400 invalid_text",
        );
      expect(outcome(await t.edit(route.id, id, "x".repeat(room)))).toBe("ok");
      expect(t.changes()).toHaveLength(1);
    });

    it("posts and edits share one cap; a delete does not count and still goes at the cap, and the window frees it", async () => {
      const t = rig(app);
      const route = t.add();
      const id = await t.post(route.id, "first");
      const second = await t.post(route.id, "second");
      const third = await t.post(route.id, "third");
      expect(outcome(await t.del(route.id, third))).toBe("ok");
      for (let i = 3; i < limits.sends; i++)
        expect(outcome(await t.edit(route.id, id, `edit ${i}`))).toBe("ok");
      const full = "429 too_many_sends";
      expect(outcome(await t.edit(route.id, id, "one more"))).toBe(full);
      expect(
        outcome(
          await t.replies.reply("agent-a", route.id, { text: "one more" }),
        ),
      ).toBe(full);
      expect(outcome(await t.del(route.id, second))).toBe("ok");
      t.h.clock += limits.windowMs + 1;
      expect(outcome(await t.edit(route.id, id, "later"))).toBe("ok");
    });
  });

  describe(`${app}: the app's answer to a change`, () => {
    for (const [answer, code, pending] of [
      ["refused", "502 messaging_change_refused", []],
      ["rate_limited", "429 too_many_sends", []],
      ["unauthorized", "502 messaging_not_linked", []],
      // The change may have gone through: the text stays pending.
      ["unknown", "504 messaging_send_unknown", ["second"]],
      ["server", "504 messaging_send_unknown", ["second"]],
    ] as [
      "refused" | "rate_limited" | "unauthorized" | "unknown" | "server",
      string,
      string[],
    ][])
      it(`${answer} is ${code}; the message stays on the list, and a later change goes`, async () => {
        const t = rig(app);
        const route = t.add();
        const id = await t.post(route.id, "first");
        t.h.answers.push(answer);
        expect(outcome(await t.edit(route.id, id, "second"))).toBe(code);
        expect(saved(t, route.id, id)).toEqual({ text: "first", pending });
        t.h.answers.push(answer);
        expect(outcome(await t.del(route.id, id))).toBe(code);
        expect(t.changes()).toHaveLength(2);
        expect(outcome(await t.edit(route.id, id, "third"))).toBe("ok");
        expect(saved(t, route.id, id)).toEqual({ text: "third", pending: [] });
        expect(outcome(await t.del(route.id, id))).toBe("ok");
      });

    it("an edit of a message that is gone in the app says so and takes it off the list; a delete of one is done", async () => {
      const t = rig(app);
      const route = t.add();
      const id = await t.post(route.id, "first");
      const second = await t.post(route.id, "second");
      t.h.answers.push("gone");
      expect(outcome(await t.edit(route.id, id, "x"))).toBe(
        "409 messaging_message_gone",
      );
      expect(outcome(await t.edit(route.id, id, "x"))).toBe(
        "404 messaging_message_unknown",
      );
      t.h.answers.push("gone");
      expect(await t.del(route.id, second)).toEqual({
        ok: true,
        status: "deleted",
        messageId: second,
      });
      expect(outcome(await t.del(route.id, second))).toBe(
        "404 messaging_message_unknown",
      );
    });

    it("the new text is saved before the edit leaves; when it cannot be saved, nothing leaves", async () => {
      const t = rig(app);
      const route = t.add();
      const id = await t.post(route.id, "first");
      let during: unknown;
      t.h.during = () => {
        during = saved(t, route.id, id);
      };
      expect(outcome(await t.edit(route.id, id, "second"))).toBe("ok");
      expect(during).toEqual({ text: "first", pending: ["second"] });
      t.h.during = null;
      // posted.test.ts shows that a failed write answers null.
      const begin = t.store.beginEdit;
      t.store.beginEdit = () => null;
      expect(outcome(await t.edit(route.id, id, "third"))).toBe(
        "500 messaging_change_not_saved",
      );
      t.store.beginEdit = begin;
      expect(t.changes()).toHaveLength(1);
      expect(saved(t, route.id, id)).toEqual({ text: "second", pending: [] });
    });

    it("one change of a message at a time: a second one is refused while the first is with the app; another message is free", async () => {
      const t = rig(app);
      const route = t.add();
      const id = await t.post(route.id, "first");
      const other = await t.post(route.id, "other");
      const { reached, release } = hold(t);
      const first = t.edit(route.id, id, "second");
      await Promise.race([reached, first]);
      expect(t.changes()).toHaveLength(1);
      const busy = "409 messaging_change_in_flight";
      expect(outcome(await t.edit(route.id, id, "third"))).toBe(busy);
      expect(outcome(await t.del(route.id, id))).toBe(busy);
      expect(outcome(await t.edit(route.id, other, "x"))).toBe("ok");
      release();
      expect(outcome(await first)).toBe("ok");
      expect(saved(t, route.id, id)).toEqual({ text: "second", pending: [] });
      // Free again after an answer that failed too.
      t.h.answers.push("unknown");
      await t.edit(route.id, id, "third");
      expect(outcome(await t.del(route.id, id))).toBe("ok");
    });

    it("a post that ends after its route was removed leaves no list behind", async () => {
      const t = rig(app);
      const route = t.add();
      await t.post(route.id, "first");
      expect(existsSync(t.listFile(route.id))).toBe(true);
      t.h.during = () => t.remove(route.id);
      await t.post(route.id, "second");
      expect(existsSync(t.listFile(route.id))).toBe(false);
    });
  });

  describe(`${app}: a change with the Send step`, () => {
    // A posted message on a route that has the Send step now.
    async function posted(text = "first") {
      const t = rig(app);
      const route = t.add();
      const id = await t.post(route.id, text);
      t.update(route.id, { replyMode: "ask" });
      return { t, route, id };
    }

    it("an edit opens an ask with the new text, then the old one; nothing leaves until its first option", async () => {
      const { t, route, id } = await posted("old words");
      const entry = await t.asked(t.edit(route.id, id, "new words\nline two"));
      expect(entry).toMatchObject({
        agentId: "agent-a",
        memberUserId: U,
        options: [EDIT_OPTION, DONT_EDIT_OPTION],
        messaging: {
          app,
          routeId: route.id,
          text: "new words\nline two",
          change: { kind: "edit", messageId: id, oldText: "old words" },
        },
      });
      expect(entry.recommended).toBeUndefined();
      const newAt = entry.prompt.indexOf("> new words\n> line two");
      expect(newAt).toBeGreaterThan(-1);
      expect(entry.prompt.indexOf("> old words")).toBeGreaterThan(newAt);
      expect(t.changes()).toEqual([]);

      const { result, before } = await t.press(entry, EDIT_OPTION);
      expect(result).toMatchObject({
        kind: "deliver",
        outcome: "replied",
        sent: true,
        text: expect.stringMatching(/^Edited:/),
      });
      // The mark goes on before the request leaves: only the post was out.
      expect(before).toEqual([1]);
      expect(t.changes()).toEqual([
        ["edit", t.place, [id], "new words\nline two"],
      ]);
      expect(saved(t, route.id, id)).toEqual({
        text: "new words\nline two",
        pending: [],
      });
    });

    it("a delete opens an ask with the text that goes away; its first option, in any case and with a note, does it", async () => {
      const { t, route, id } = await posted("old words\nline two");
      const entry = await t.asked(t.del(route.id, id));
      expect(entry).toMatchObject({
        options: [DELETE_OPTION, DONT_DELETE_OPTION],
        messaging: {
          text: "",
          change: {
            kind: "delete",
            messageId: id,
            oldText: "old words\nline two",
          },
        },
      });
      expect(entry.prompt).toContain("> old words\n> line two");
      expect(t.changes()).toEqual([]);
      const { result, before } = await t.press(
        entry,
        `${DELETE_OPTION.toLowerCase()}\nthanks`,
      );
      expect(result).toMatchObject({
        kind: "deliver",
        sent: true,
        text: expect.stringMatching(/^Deleted:[^]*thanks/),
      });
      expect(before).toEqual([1]);
      expect(t.changes()).toEqual([["delete", t.place, [id]]]);
      expect(saved(t, route.id, id)).toBeNull();
    });

    for (const kind of ["edit", "delete"] as const) {
      const [first, second, other] =
        kind === "edit"
          ? [EDIT_OPTION, DONT_EDIT_OPTION, DELETE_OPTION]
          : [DELETE_OPTION, DONT_DELETE_OPTION, EDIT_OPTION];
      const not = kind === "edit" ? /^Not edited:/ : /^Not deleted:/;
      const ask = (t: ChangeRig, routeId: string, id: string) =>
        t.asked(
          kind === "edit" ? t.edit(routeId, id, "second") : t.del(routeId, id),
        );

      it(`no other answer does the ${kind}: Send, the other change's option, the second option, other words, a dismiss, a postpone, a rewrite`, async () => {
        const { t, route, id } = await posted();
        const plain = (text: string) => ({ dismissed: false, text });
        const answers: [MessagingAnswerInput, string][] = [
          [plain("Send"), "replied"],
          [plain(other), "replied"],
          [plain(second), "replied"],
          [plain("ok, do it"), "replied"],
          [{ dismissed: true, text: first }, "dismissed"],
          [{ ...plain(first), tag: "postpone" }, "postponed"],
          [{ ...plain(first), tag: "rewrite" }, "replied"],
        ];
        for (const [input, want] of answers) {
          const entry = await ask(t, route.id, id);
          const { result, before } = await t.press(entry, input);
          expect({ input, before, result }).toMatchObject({
            before: [],
            result: {
              kind: "deliver",
              outcome: want,
              text: expect.stringMatching(not),
            },
          });
          expect(result).not.toHaveProperty("sent");
          // A rewrite asks for the change again: it names the message.
          if (input.tag === "rewrite" && result.kind === "deliver")
            expect(result.text).toContain(id);
          t.asks.remove(entry.id, { outcome: "withdrawn" });
        }
        expect(t.changes()).toEqual([]);
      });

      const inBotMode = async (
        t: ChangeRig,
        routeId: string,
        run: () => Promise<unknown>,
      ) => {
        t.update(routeId, { replyMode: "bot" });
        await run();
        t.update(routeId, { replyMode: "ask" });
      };
      const cases: [
        string,
        string,
        (t: ChangeRig, routeId: string, id: string) => unknown,
      ][] = [
        [
          "the route goes to another agent",
          "messaging_route_gone",
          (t, r) => t.update(r, { agentId: "agent-b" }),
        ],
        ["the route is removed", "messaging_route_gone", (t, r) => t.remove(r)],
        [
          "the route is read only",
          "messaging_route_gone",
          (t, r) => t.update(r, { replyMode: "read" }),
        ],
        [
          "the route is dead",
          "messaging_route_gone",
          (t) => {
            t.h.reaches = false;
          },
        ],
        [
          "the agent is gone",
          "messaging_route_gone",
          (t) => t.agents.delete("agent-a"),
        ],
        [
          "the message was edited",
          "messaging_message_changed",
          (t, r, id) =>
            inBotMode(t, r, async () =>
              expect(outcome(await t.edit(r, id, "since then"))).toBe("ok"),
            ),
        ],
        [
          "an edit of it was lost",
          "messaging_message_changed",
          (t, r, id) =>
            inBotMode(t, r, () => {
              t.h.answers.push("unknown");
              return t.edit(r, id, "since then");
            }),
        ],
        [
          "the message was deleted",
          "messaging_message_unknown",
          (t, r, id) =>
            inBotMode(t, r, async () =>
              expect(outcome(await t.del(r, id))).toBe("ok"),
            ),
        ],
      ];
      for (const [label, code, then] of cases)
        it(`at the press, ${label}: the ${kind} is refused to the member, the agent is told, and nothing leaves`, async () => {
          const { t, route, id } = await posted();
          const entry = await ask(t, route.id, id);
          await then(t, route.id, id);
          const sent = t.changes().length;
          const { result, before } = await t.press(entry, first);
          expect(refusalOf(result)).toBe(code);
          expect(result).toMatchObject({
            kind: "deliver",
            text: expect.stringMatching(not),
            refusal: { status: 409 },
          });
          expect(result).not.toHaveProperty("sent");
          expect(before).toEqual([]);
          expect(t.changes()).toHaveLength(sent);
        });
    }

    it("the checks of a change come before the ask, and a change counts with the drafts that wait on the route", async () => {
      const { t, route, id } = await posted();
      expect(outcome(await t.edit(route.id, "424242", "x"))).toBe(
        "404 messaging_message_unknown",
      );
      expect(outcome(await t.edit(route.id, id, ""))).toBe("400 invalid_text");
      expect(t.asks.listForAgent("agent-a")).toEqual([]);
      await t.asked(t.edit(route.id, id, "second"));
      await t.asked(t.del(route.id, id));
      const reply = async () =>
        outcome(await t.replies.reply("agent-a", route.id, { text: "hi" }));
      for (let i = 2; i < limits.drafts; i++) expect(await reply()).toBe("ok");
      const full = "429 too_many_drafts";
      expect(outcome(await t.edit(route.id, id, "third"))).toBe(full);
      expect(outcome(await t.del(route.id, id))).toBe(full);
      expect(await reply()).toBe(full);
    });

    it("the prefix grew over the limit since the card: the edit is refused at the press", async () => {
      const { t, route, id } = await posted();
      const entry = await t.asked(
        t.edit(route.id, id, "x".repeat(limits.text - 2)),
      );
      t.setPrefix(route.id, "Office:");
      const { result } = await t.press(entry, EDIT_OPTION);
      expect(refusalOf(result)).toBe("messaging_text_too_long");
      expect(t.changes()).toEqual([]);
    });

    it("a failure that can pass keeps the ask open: no bot, a failed save, a limit, a refused token, the app's refusal, a change in flight", async () => {
      const { t, route, id } = await posted();
      const entry = await t.asked(t.edit(route.id, id, "second"));
      const code = async () =>
        refusalOf((await t.press(entry, EDIT_OPTION)).result);
      t.h.connected = false;
      expect(await code()).toBe("fail messaging_not_linked");
      t.h.connected = true;
      const begin = t.store.beginEdit;
      t.store.beginEdit = () => null;
      expect(await code()).toBe("fail messaging_change_not_saved");
      t.store.beginEdit = begin;
      expect(t.changes()).toEqual([]);
      for (const [answer, want] of [
        ["rate_limited", "fail too_many_sends"],
        ["unauthorized", "fail messaging_not_linked"],
        ["refused", "fail messaging_change_refused"],
      ] as const) {
        t.h.answers.push(answer);
        expect(await code()).toBe(want);
      }
      const { reached, release } = hold(t);
      const press = t.press(entry, EDIT_OPTION);
      await Promise.race([reached, press]);
      expect(await code()).toBe("fail messaging_change_in_flight");
      release();
      expect((await press).result).toMatchObject({ sent: true });
    });

    it("when the mark before the call cannot be saved, nothing leaves, and the new text is not one that the message may show", async () => {
      const { t, route, id } = await posted();
      const entry = await t.asked(t.edit(route.id, id, "second"));
      const before = saved(t, route.id, id);
      await expect(
        t.replies.answer(entry, { dismissed: false, text: EDIT_OPTION }, () => {
          throw new Error("EROFS");
        }),
      ).rejects.toThrow("EROFS");
      expect(t.changes()).toEqual([]);
      expect(saved(t, route.id, id)).toEqual(before);
      // The message is free for the next press.
      expect((await t.press(entry, EDIT_OPTION)).result).toMatchObject({
        sent: true,
      });
    });

    it("a message gone in the app: a delete is done, an edit is refused and closes the ask", async () => {
      const one = await posted();
      const del = await one.t.asked(one.t.del(one.route.id, one.id));
      one.t.h.answers.push("gone");
      expect((await one.t.press(del, DELETE_OPTION)).result).toMatchObject({
        kind: "deliver",
        sent: true,
      });
      expect(saved(one.t, one.route.id, one.id)).toBeNull();
      const two = await posted();
      const edit = await two.t.asked(two.t.edit(two.route.id, two.id, "x"));
      two.t.h.answers.push("gone");
      const { result } = await two.t.press(edit, EDIT_OPTION);
      expect(refusalOf(result)).toBe("messaging_message_gone");
      expect(saved(two.t, two.route.id, two.id)).toBeNull();
    });

    it("after a lost answer the same press can go again, and other words say the edit may have gone through; a press after it is done sends nothing more", async () => {
      const { t, route, id } = await posted();
      const entry = await t.asked(t.edit(route.id, id, "second"));
      t.h.answers.push("unknown");
      expect((await t.press(entry, EDIT_OPTION)).result).toMatchObject({
        kind: "fail",
        status: 504,
        code: "messaging_send_unknown",
      });
      // The asks handler marks the open ask.
      const marked = t.asks.markSendUnknown(entry.id)!;
      expect(marked.messaging?.mayHaveGoneOut).toBe(true);
      expect((await t.press(marked, DONT_EDIT_OPTION)).result).toMatchObject({
        kind: "deliver",
        text: expect.stringMatching(/^May have been edited:/),
      });
      const done = {
        kind: "deliver",
        sent: true,
        text: expect.stringMatching(/^Edited:/),
      };
      expect((await t.press(marked, EDIT_OPTION)).result).toMatchObject(done);
      expect(saved(t, route.id, id)).toEqual({ text: "second", pending: [] });
      // The agent was not told: the member presses once more.
      expect((await t.press(marked, EDIT_OPTION)).result).toMatchObject(done);
      expect(t.changes()).toHaveLength(2);
    });

    it("the card of a message with a lost edit shows both texts, and the press goes while both are as shown", async () => {
      const t = rig(app);
      const route = t.add();
      const id = await t.post(route.id, "first");
      t.h.answers.push("unknown");
      await t.edit(route.id, id, "lost words");
      t.update(route.id, { replyMode: "ask" });
      const entry = await t.asked(t.del(route.id, id));
      expect(entry.messaging.change).toMatchObject({
        oldText: "first",
        oldPending: ["lost words"],
      });
      expect(entry.prompt).toContain("> first");
      expect(entry.prompt).toContain("> lost words");
      expect((await t.press(entry, DELETE_OPTION)).result).toMatchObject({
        kind: "deliver",
        sent: true,
      });
    });

    it("a kind of change this release does not know never goes out, as a change or as a new message; a dismiss closes the ask", async () => {
      const { t, route, id } = await posted();
      const made = await t.asked(t.edit(route.id, id, "second"));
      const change = { ...made.messaging.change!, kind: "pin" };
      const entry = { ...made, messaging: { ...made.messaging, change } };
      for (const text of ["Send", EDIT_OPTION, DELETE_OPTION]) {
        const { result, before } = await t.press(entry, text);
        expect(result).not.toHaveProperty("sent");
        expect(before).toEqual([]);
        // The first option of its card is the approval.
        if (text === EDIT_OPTION)
          expect(refusalOf(result)).toBe("fail messaging_change_unknown");
      }
      expect(
        (await t.press(entry, { dismissed: true, text: undefined })).result,
      ).toMatchObject({ kind: "deliver", outcome: "dismissed" });
      expect(t.h.calls.map((c) => c.op)).toEqual(["post"]);
    });

    it("the Send of a reply tells the agent the message's id, again on a second Send, and the agent can then change that message", async () => {
      const t = rig(app);
      const route = t.add({ replyMode: "ask" });
      const r = await t.replies.reply("agent-a", route.id, { text: "hello" });
      if (!r.ok || !("askId" in r)) throw new Error("no draft");
      const draft = t.asks.get(r.askId)!;
      const first = (await t.press(draft, "Send")).result;
      const id = t.h.calls[0].ids[0];
      const second = (await t.press(draft, "Send")).result;
      for (const result of [first, second])
        expect(result).toMatchObject({
          kind: "deliver",
          sent: true,
          text: expect.stringContaining(id),
        });
      expect(t.h.calls).toHaveLength(1);
      const del = await t.asked(t.del(route.id, id));
      expect(del.messaging.change?.oldText).toBe("hello");
    });

    it("a Send whose message could not be saved still says it went out, also on a second Send", async () => {
      const t = rig(app);
      const route = t.add();
      await t.post(route.id, "first");
      t.update(route.id, { replyMode: "ask" });
      const r = await t.replies.reply("agent-a", route.id, { text: "hello" });
      if (!r.ok || !("askId" in r)) throw new Error("no draft");
      const draft = t.asks.get(r.askId)!;
      const out = { kind: "deliver", sent: true };
      await withBrokenList(t, route.id, async () =>
        expect((await t.press(draft, "Send")).result).toMatchObject(out),
      );
      expect((await t.press(draft, "Send")).result).toMatchObject(out);
      expect(t.h.calls.filter((c) => c.op === "post")).toHaveLength(2);
    });
  });
}

describe("discord only", () => {
  it("a 404 that does not name the message or its channel is a failure: the message stays on the list", async () => {
    const t = rig("discord");
    const route = t.add();
    const id = await t.post(route.id, "first");
    t.h.answers.push("bare_404", "bare_404");
    for (const r of [
      await t.edit(route.id, id, "x"),
      await t.del(route.id, id),
    ])
      expect(outcome(r)).toBe("502 messaging_change_refused");
    expect(outcome(await t.edit(route.id, id, "second"))).toBe("ok");
  });

  it("a message in a thread changes in the thread; one in an archived thread is looked up first", async () => {
    const t = rig("discord");
    const route = t.add();
    t.openThread();
    const id = await t.post(route.id, "first", { channelId: THREAD });
    expect(outcome(await t.edit(route.id, id, "second"))).toBe("ok");
    t.archiveThread();
    expect(outcome(await t.del(route.id, id))).toBe("ok");
    expect(t.h.calls.map((c) => [c.op, c.place])).toEqual([
      ["post", THREAD],
      ["edit", THREAD],
      ["lookup", THREAD],
      ["delete", THREAD],
    ]);
  });

  it("a route that goes to another agent during the lookup of the thread: nothing changes", async () => {
    const t = rig("discord");
    const route = t.add();
    t.openThread();
    const id = await t.post(route.id, "first", { channelId: THREAD });
    t.archiveThread();
    t.h.during = (call) => {
      if (call.op === "lookup") t.update(route.id, { agentId: "agent-b" });
    };
    expect(outcome(await t.edit(route.id, id, "x"))).toBe("404 not_found");
    expect(t.h.calls.map((c) => c.op)).toEqual(["post", "lookup"]);
  });

  it("a route that no longer covers the message's channel cannot change it, at once or at the press", async () => {
    const t = rig("discord");
    const server = t.add({ scope: "server" });
    const id = await t.post(server.id, "first", { channelId: SIDE });
    t.update(server.id, { replyMode: "ask" });
    const entry = await t.asked(t.del(server.id, id));
    // The channel gets a route of its own: the server route covers it no
    // more.
    t.add({ second: true, name: "side" });
    expect(outcome(await t.edit(server.id, id, "x"))).toBe(
      "409 messaging_route_gone",
    );
    expect(refusalOf((await t.press(entry, DELETE_OPTION)).result)).toBe(
      "messaging_route_gone",
    );
    expect(t.changes()).toEqual([]);
  });

  it("a removed bot takes the lists of its routes along", async () => {
    const t = rig("discord");
    const route = t.add();
    await t.post(route.id, "first");
    expect(existsSync(t.listFile(route.id))).toBe(true);
    t.removeDiscordBot();
    expect(existsSync(t.listFile(route.id))).toBe(false);
  });

  it("a refused token on a change marks the bot, as on a post", async () => {
    const t = rig("discord");
    const route = t.add();
    const id = await t.post(route.id, "first");
    t.h.answers.push("unauthorized");
    await t.edit(route.id, id, "x");
    expect(t.h.tokenRefused).toBe(1);
  });
});

describe("telegram only", () => {
  it("a message with files: an edit changes the caption, on the last file; a delete takes every file, in one request", async () => {
    const t = rig("telegram");
    const route = t.add({ prefix: "Office:" });
    for (const name of ["a.txt", "b.txt", "c.txt"]) t.writeFile(name);
    const id = await t.post(route.id, "album", {
      files: ["a.txt", "b.txt", "c.txt"],
    });
    const ids = t.h.calls[0].ids;
    expect(ids).toHaveLength(3);
    expect(id).toBe(ids[0]);
    expect(outcome(await t.edit(route.id, id, "new caption"))).toBe("ok");
    expect(outcome(await t.del(route.id, id))).toBe("ok");
    expect(t.h.calls.slice(1).map((c) => [c.method, c.ids, c.text])).toEqual([
      ["editMessageCaption", [ids[2]], "Office:\nnew caption"],
      ["deleteMessages", ids, undefined],
    ]);
  });

  it("the caption limit holds for a message with files, at once and at the press", async () => {
    const t = rig("telegram");
    const route = t.add();
    t.writeFile("a.txt");
    const id = await t.post(route.id, "one file", { files: ["a.txt"] });
    const most = "x".repeat(TELEGRAM_CAPTION_MAX_CHARS);
    expect(outcome(await t.edit(route.id, id, `${most}x`))).toBe(
      "400 invalid_text",
    );
    t.update(route.id, { replyMode: "ask" });
    const entry = await t.asked(t.edit(route.id, id, most));
    t.setPrefix(route.id, "Office:");
    expect(refusalOf((await t.press(entry, EDIT_OPTION)).result)).toBe(
      "messaging_text_too_long",
    );
    t.setPrefix(route.id, "");
    expect((await t.press(entry, EDIT_OPTION)).result).toMatchObject({
      sent: true,
    });
  });

  it("the card to delete a message with files is not the card of a plain one: the files go too", async () => {
    const t = rig("telegram");
    const route = t.add();
    t.writeFile("a.txt");
    const withFile = await t.post(route.id, "same", { files: ["a.txt"] });
    const plain = await t.post(route.id, "same");
    t.update(route.id, { replyMode: "ask" });
    const card = await t.asked(t.del(route.id, withFile));
    const plainCard = await t.asked(t.del(route.id, plain));
    expect(card.prompt).not.toBe(plainCard.prompt);
  });

  it("another bot or another chat of the route cannot change the message: its id means another message there", async () => {
    const t = rig("telegram");
    const route = t.add();
    const id = await t.post(route.id, "first");
    t.changeTelegramBot("777");
    expect(outcome(await t.edit(route.id, id, "x"))).toBe(
      "404 messaging_message_unknown",
    );
    t.changeTelegramBot("555");
    t.moveChat(CHAT, CHAT2);
    expect(outcome(await t.del(route.id, id))).toBe(
      "404 messaging_message_unknown",
    );
    expect(t.changes()).toEqual([]);
    t.moveChat(CHAT2, CHAT);
    expect(outcome(await t.edit(route.id, id, "x"))).toBe("ok");
  });
});
