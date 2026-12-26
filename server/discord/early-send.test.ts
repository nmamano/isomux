// Replies between Discord's READY and a server's list (task b917b72b): READY
// names the server, and its channels are not known yet. Every reply path
// answers as for a bot that is not connected: nothing goes out, nothing is
// looked up and a draft stays open. The real supervisor, routes and replies
// (test-support/discord-office.ts). What a Send does after each gateway event
// is formal/messaging/conformance.test.ts, SERVER_AT_SEND.

import { afterEach, describe, expect, it } from "bun:test";
import type { MessagingAnswerResult } from "../messaging/replies.ts";
import {
  AGENT,
  GENERAL,
  GUILD,
  THREAD,
  discordRoute,
  discordWorld,
  settle,
  type DiscordOffice,
  type DiscordWorld,
} from "../test-support/discord-office.ts";

const ROUTE = "d_general";
const NOT_LINKED = "502 messaging_not_linked";

const worlds: DiscordWorld[] = [];
afterEach(() => {
  for (const w of worlds.splice(0)) w.remove();
});

function open(replyMode: "bot" | "ask") {
  // A server route covers the threads of every channel.
  const w = discordWorld([
    discordRoute({ replyMode, scope: "server", targetId: GUILD }),
  ]);
  worlds.push(w);
  return { w, o: w.open() };
}

const codeOf = (r: { ok: boolean; status?: unknown; code?: string }) =>
  r.ok ? "ok" : `${r.status} ${r.code}`;

const say = (o: DiscordOffice, channelId: string, text = "hi") =>
  o.replies.reply(AGENT, ROUTE, { text, channelId });

// A message that the agent posted in `channelId`, by its id.
async function posted(w: DiscordWorld, o: DiscordOffice, channelId: string) {
  const r = await say(o, channelId);
  const id = r.ok && "messageId" in r ? r.messageId : undefined;
  if (id === undefined) throw new Error(`no post: ${codeOf(r)}`);
  w.out.length = 0;
  return id;
}

// The ask that a reply or a change opened.
function askOf(w: DiscordWorld, r: { ok: boolean }) {
  if (!r.ok || !("askId" in r)) throw new Error(`no ask: ${codeOf(r)}`);
  const entry = w.asks.get(r.askId as string);
  if (!entry) throw new Error("no ask");
  return entry;
}

// The member presses the ask's first option: the end of it, and whether the
// reply was marked as on its way.
async function press(
  o: DiscordOffice,
  entry: ReturnType<typeof askOf>,
): Promise<string> {
  let marks = 0;
  const r: MessagingAnswerResult = await o.replies.answer(
    entry,
    { dismissed: false, text: entry.options![0] },
    () => void marks++,
  );
  const end =
    r.kind === "fail"
      ? `open, ${r.status} ${r.code}`
      : r.kind === "deliver" && r.refusal
        ? `closed, ${r.refusal.status} ${r.refusal.code}`
        : r.kind === "deliver" && r.sent
          ? "sent"
          : r.kind;
  return marks > 0 ? `${end}, marked` : end;
}

describe("discord replies before the server's list", () => {
  it("an agent's post, edit and delete are answered as with no connection, with no lookup; they go through once the list came", async () => {
    const { w, o } = open("bot");
    await o.connect();
    const id = await posted(w, o, GENERAL);
    const edit = () =>
      o.replies.change(AGENT, ROUTE, {
        kind: "edit",
        messageId: id,
        text: "new",
      });
    const remove = () =>
      o.replies.change(AGENT, ROUTE, { kind: "delete", messageId: id });
    const all = async () => [
      codeOf(await say(o, GENERAL)),
      codeOf(await say(o, THREAD)),
      codeOf(await edit()),
      codeOf(await remove()),
    ];
    w.archived = [THREAD];
    o.ready();
    expect(await all()).toEqual([
      NOT_LINKED,
      NOT_LINKED,
      NOT_LINKED,
      NOT_LINKED,
    ]);
    expect([w.out, w.lookups]).toEqual([[], []]);
    o.guild();
    await settle();
    expect(await all()).toEqual(["ok", "ok", "ok", "ok"]);
    expect(w.out).toEqual([
      `post ${GENERAL} hi`,
      `post ${THREAD} hi`,
      `edit ${GENERAL} new`,
      `delete ${GENERAL}`,
    ]);
  });

  it("no draft opens; a card of a change stays open, and its next press goes through", async () => {
    const { w, o } = open("ask");
    await o.connect();
    const draft = askOf(w, await say(o, GENERAL));
    expect(await press(o, draft)).toBe("sent, marked");
    const messageId = "1700000000000000011";
    const card = askOf(
      w,
      await o.replies.change(AGENT, ROUTE, {
        kind: "edit",
        messageId,
        text: "new",
      }),
    );
    w.out.length = 0;
    o.ready();
    expect(codeOf(await say(o, GENERAL))).toBe(NOT_LINKED);
    expect(await press(o, card)).toBe(`open, ${NOT_LINKED}`);
    expect(w.out).toEqual([]);
    o.guild();
    await settle();
    expect(await press(o, card)).toBe("sent, marked");
    expect(w.out).toEqual([`edit ${GENERAL} new`]);
  });

  it("a READY that comes while a thread is looked up counts: a Send, a post and an edit end as with no connection, and go through after the list", async () => {
    const { w, o } = open("ask");
    w.archived = [THREAD];
    await o.connect();
    const draft = askOf(w, await say(o, THREAD));
    // A new session forgets the thread.
    const fresh = async () => {
      await o.connect();
      w.lookups.length = 0;
      w.duringLookup = () => o.ready();
    };
    await fresh();
    expect(await press(o, draft)).toBe(`open, ${NOT_LINKED}`);
    // Before the list, a Send looks nothing up.
    expect(await press(o, draft)).toBe(`open, ${NOT_LINKED}`);
    expect([w.lookups, w.out]).toEqual([[THREAD], []]);
    o.guild();
    await settle();
    expect(await press(o, draft)).toBe("sent, marked");
    expect(w.out).toEqual([`post ${THREAD} hi`]);

    w.setRoutes([
      discordRoute({ replyMode: "bot", scope: "server", targetId: GUILD }),
    ]);
    const id = await posted(w, o, THREAD);
    const edit = () =>
      o.replies.change(AGENT, ROUTE, {
        kind: "edit",
        messageId: id,
        text: "new",
      });
    for (const act of [() => say(o, THREAD), edit]) {
      await fresh();
      expect(codeOf(await act())).toBe(NOT_LINKED);
      expect([w.lookups, w.out]).toEqual([[THREAD], []]);
      o.guild();
      await settle();
      expect(codeOf(await act())).toBe("ok");
      w.out.length = 0;
    }
  });

  it("a Send on a route that no longer reaches the agent closes its draft, also before the list", async () => {
    const { w, o } = open("ask");
    await o.connect();
    const draft = askOf(w, await say(o, GENERAL));
    o.ready();
    w.agentLives = false;
    expect(await press(o, draft)).toBe("closed, 409 messaging_route_gone");
    expect(w.out).toEqual([]);
  });
});
