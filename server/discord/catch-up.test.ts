// The Discord catch-up through the real supervisor, routes, store and inbound
// path (task babd3421). Discord sends READY with no server, then each server's
// list (GUILD_CREATE): the office knows a message's place only from there. Pins
// that what people post while the office is away reaches the agent once, that no
// live message passes an unread one, and when the delivery says that messages
// are missing. One case runs the real gateway child. The parts in isolation:
// inbound.test.ts, supervisor.test.ts and gateway.test.ts.

import { afterEach, describe, expect, it, spyOn } from "bun:test";
import type { DiscordRoute } from "../../shared/discord.ts";
import {
  BOT,
  GENERAL,
  GUILD,
  HOUR,
  MEMBER,
  OTHER,
  SERVER,
  T0,
  THREAD,
  discordRoute,
  discordWorld,
  settle,
  type DiscordOffice,
  type DiscordWorld,
  type PostOptions,
} from "../test-support/discord-office.ts";
import {
  DISCORD_CATCHUP_PAGES,
  DISCORD_CATCHUP_PAGE_SIZE,
  DISCORD_CONTEXT_MAX,
  DISCORD_MAX_AGE_MS,
} from "./inbound.ts";

const CAP = DISCORD_CATCHUP_PAGES * DISCORD_CATCHUP_PAGE_SIZE;
const ASK: PostOptions = { mentionsBot: true };
const wholeServer = discordRoute({
  id: "d_server",
  scope: "server",
  targetId: GUILD,
  name: "all",
});
const mentions = discordRoute({ trigger: "mention" });

let worlds: DiscordWorld[] = [];
const quieted: ReturnType<typeof spyOn>[] = [];
afterEach(() => {
  for (const w of worlds) w.remove();
  worlds = [];
  for (const s of quieted.splice(0)) s.mockRestore();
});
function world(...routes: DiscordRoute[]) {
  const w = discordWorld(routes.length > 0 ? routes : undefined);
  worlds.push(w);
  return w;
}
// The failures a case makes on purpose are logged.
function expectLogs(): void {
  for (const method of ["warn", "error"] as const)
    quieted.push(spyOn(console, method).mockImplementation(() => {}));
}

const got = (channel: string, said: string[], note = false) => ({
  in: channel,
  said,
  note,
});
const byChannel = (a: { in: string }, b: { in: string }) =>
  a.in < b.in ? -1 : 1;
// The lines that count in what the agent got.
const counted = (w: DiscordWorld) =>
  w.take().map((d) => ({
    said: d.said.filter((s) => !s.startsWith("(")),
    note: d.note,
  }));

describe("discord catch-up: where it starts", () => {
  it("what people post in a text channel and in an active thread while the office is stopped reaches the agent once, and only what a route covers is read", async () => {
    const w = world();
    const first = w.open();
    await first.connect([THREAD]);
    first.say(GENERAL, "before");
    await w.quiet();
    await first.stop();
    expect(w.take()).toEqual([got(GENERAL, ["before"])]);

    w.post(GENERAL, "in the channel 1");
    w.post(GENERAL, "in the channel 2");
    w.post(THREAD, "in the thread");
    w.post(OTHER, "not routed");
    w.reads = [];
    const office = w.open();
    office.ready();
    await w.quiet();
    expect(w.reads).toEqual([]);
    office.guild([THREAD]);
    office.guild([], { ...SERVER, id: "1200000000000000002" });
    await w.quiet();
    expect(w.take().sort(byChannel)).toEqual([
      got(GENERAL, ["in the channel 1", "in the channel 2"]),
      got(THREAD, ["in the thread"]),
    ]);
    expect(w.reads.map((r) => r.channelId).sort()).toEqual([GENERAL, THREAD]);
    office.say(GENERAL, "after");
    await w.quiet();
    expect(w.take()).toEqual([got(GENERAL, ["after"])]);
  });

  // The order and the process boundary of the real thing: READY, the server
  // list and a live message in one go, through the child's stdout.
  it("the real gateway child: READY, then the server list, then a live message", async () => {
    const w = world();
    w.post(GENERAL, "missed in the channel");
    w.post(THREAD, "missed in the thread");
    let seq = 0;
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (req, srv) =>
        srv.upgrade(req) ? undefined : new Response("no", { status: 400 }),
      websocket: {
        open: (ws) =>
          void ws.send(
            JSON.stringify({ op: 10, d: { heartbeat_interval: 30_000 } }),
          ),
        message(ws, text) {
          if ((JSON.parse(String(text)) as { op: number }).op !== 2) return;
          const send = (t: string, d: unknown) =>
            ws.send(JSON.stringify({ op: 0, t, s: ++seq, d }));
          send("READY", {
            v: 10,
            session_id: "s",
            user: { id: BOT, username: "Office Bot", bot: true },
            guilds: [{ id: GUILD, unavailable: true }],
          });
          send("GUILD_CREATE", {
            id: GUILD,
            name: "Isomux",
            roles: [],
            channels: [
              { id: GENERAL, name: "general", type: 0, parent_id: null },
            ],
            threads: [{ id: THREAD, parent_id: GENERAL, type: 11 }],
          });
          const live = w.post(GENERAL, "live");
          send("MESSAGE_CREATE", {
            id: live.id,
            guild_id: GUILD,
            channel_id: GENERAL,
            type: 0,
            content: live.content,
            author: { id: live.author.id, username: live.author.name },
          });
          sent = true;
        },
      },
    });
    let sent = false;
    w.block = true;
    const office = w.open(`ws://127.0.0.1:${server.port}/`);
    try {
      const end = Date.now() + 4_000;
      while (!(sent && w.held.length > 0)) {
        if (Date.now() > end) throw new Error("no read after the server list");
        await Bun.sleep(5);
      }
      await w.endReads();
      await w.quiet();
      // The live event may come through the pipe after the reads: it is in
      // the page too, so it never makes a second delivery.
      await Bun.sleep(50);
      await w.quiet();
      expect(w.take().sort(byChannel)).toEqual([
        got(GENERAL, ["missed in the channel", "live"]),
        got(THREAD, ["missed in the thread"]),
      ]);
    } finally {
      await office.stop();
      server.stop(true);
    }
  }, 10_000);

  it("a message that comes between READY and the server list is delivered once", async () => {
    const w = world();
    const office = w.open();
    office.ready();
    office.say(GENERAL, "early");
    await w.quiet();
    office.guild();
    await w.quiet();
    expect(w.take()).toEqual([got(GENERAL, ["early"])]);
  });

  it("a server that comes back from an outage is caught up again, with no repeat", async () => {
    const w = world();
    const office = w.open();
    await office.connect();
    office.say(GENERAL, "before");
    await w.quiet();
    w.post(GENERAL, "in the outage");
    office.guild();
    await w.quiet();
    expect(w.take()).toEqual([
      got(GENERAL, ["before"]),
      got(GENERAL, ["in the outage"]),
    ]);
  });
});

describe("discord catch-up: no live message passes an unread one", () => {
  it("every covered channel and thread is held from the server list on, until its own read ends", async () => {
    const w = world(wholeServer);
    const places = [GENERAL, OTHER, THREAD];
    for (const id of places) w.post(id, "missed");
    w.block = true;
    const office = w.open();
    office.ready();
    // No step in between: the holds are there before the next event.
    office.guild([THREAD]);
    for (const id of places) office.say(id, "live");
    await w.quiet();
    expect(w.held.length).toBeGreaterThan(0);
    expect(w.take()).toEqual([]);
    expect(w.cursors()).toEqual({});
    await w.endReads();
    await w.quiet();
    expect(w.take().sort(byChannel)).toEqual(
      places.map((id) => got(id, ["missed", "live"])).sort(byChannel),
    );
  });

  it("a burst that waits when the session drops is delivered once, by the next session's catch-up", async () => {
    const w = world();
    const office = w.open();
    await office.connect();
    office.say(GENERAL, "waits");
    w.post(GENERAL, "missed");
    office.ready();
    await w.quiet();
    expect(w.take()).toEqual([]);
    office.guild();
    await w.quiet();
    expect(w.take()).toEqual([got(GENERAL, ["waits", "missed"])]);
  });

  for (const how of ["ok", "failed"] as const)
    for (const when of [
      "before the new server list",
      "after the new server list",
      "after the new read",
    ] as const)
      it(`a new session while a catch-up runs: the old read, which ends ${how} ${when}, feeds, notes and releases nothing`, async () => {
        const w = world();
        w.post(GENERAL, "missed");
        w.block = true;
        const office = w.open();
        await office.connect();
        expect(w.held).toHaveLength(1);
        const old = w.held.shift()!;
        office.say(GENERAL, "live 1");
        office.ready();
        if (when === "before the new server list") {
          old.end(how);
          await w.quiet();
          expect(w.take()).toEqual([]);
        }
        office.guild();
        await settle();
        office.say(GENERAL, "live 2");
        if (when === "after the new server list") old.end(how);
        await w.quiet();
        expect(w.held).toHaveLength(1);
        expect(w.take()).toEqual([]);
        await w.endReads();
        if (when === "after the new read") old.end(how);
        await w.quiet();
        expect(w.take()).toEqual([
          got(GENERAL, ["missed", "live 1", "live 2"]),
        ]);
      });

  it("a new session ends the old catch-up: the channels it had not read yet are read once, by the new one", async () => {
    const w = world(wholeServer);
    const places = [GENERAL, OTHER, THREAD];
    for (const id of places) w.post(id, "missed");
    w.block = true;
    const office = w.open();
    await office.connect([THREAD]);
    expect(w.reads).toHaveLength(1);
    office.ready();
    office.guild([THREAD]);
    await settle();
    expect(w.reads).toHaveLength(2);
    // The old read ends first; the new one still waits.
    w.held.shift()!.end();
    await settle();
    expect(w.reads).toHaveLength(2);
    await w.endReads();
    await w.quiet();
    expect(
      w.reads
        .slice(1)
        .map((r) => r.channelId)
        .sort(),
    ).toEqual(places);
    expect(w.take().sort(byChannel)).toEqual(
      places.map((id) => got(id, ["missed"])).sort(byChannel),
    );
  });

  it("an office that stops while a catch-up runs delivers nothing of that channel; the next one delivers it all", async () => {
    const w = world();
    w.post(GENERAL, "missed");
    w.block = true;
    const first = w.open();
    await first.connect();
    first.say(GENERAL, "live");
    await first.stop();
    expect(w.take()).toEqual([]);
    expect(w.cursors()).toEqual({});
    w.block = false;
    const office = w.open();
    await office.connect();
    await w.quiet();
    expect(w.take()).toEqual([got(GENERAL, ["missed", "live"])]);
  });
});

describe("discord catch-up: threads the server list does not name", () => {
  // Discord does not say whether THREAD_UPDATE or the message comes first.
  const orders: Record<string, (o: DiscordOffice, w: DiscordWorld) => void> = {
    "the update, then the message": (o) => {
      o.thread(THREAD, "updated");
      o.say(THREAD, "live");
    },
    "the message, then the update": (o) => {
      o.say(THREAD, "live");
      o.thread(THREAD, "updated");
    },
    "a thread a reply looked up, the message, then the update": (o) => {
      o.sup.view(MEMBER, BOT)!.addThread(GUILD, THREAD, GENERAL);
      o.say(THREAD, "live");
      o.thread(THREAD, "updated");
    },
    "the update alone": (o, w) => {
      w.post(THREAD, "live");
      o.thread(THREAD, "updated");
    },
  };
  for (const [name, happen] of Object.entries(orders))
    it(`a thread that comes back from the archive is held and read once: ${name}`, async () => {
      const w = world();
      w.post(THREAD, "missed");
      const office = w.open();
      await office.connect();
      w.block = true;
      w.reads = [];
      happen(office, w);
      await w.quiet();
      expect(w.take()).toEqual([]);
      expect(w.reads).toEqual([{ channelId: THREAD }]);
      await w.endReads();
      await w.quiet();
      expect(w.take()).toEqual([got(THREAD, ["missed", "live"])]);
      office.thread(THREAD, "updated");
      await settle();
      expect(w.reads).toHaveLength(1);
      // The next session does not know it either.
      office.ready();
      office.guild();
      w.post(THREAD, "missed again");
      office.thread(THREAD, "updated");
      await w.quiet();
      expect(w.take()).toEqual([got(THREAD, ["missed again"])]);
    });

  it("a thread that is new, or that the bot could not see before, is not read: also not at its later updates", async () => {
    const w = world();
    const office = w.open();
    await office.connect();
    w.reads = [];
    w.post(THREAD, "before the bot saw it");
    office.thread(THREAD, "created");
    office.say(THREAD, "live");
    office.thread(THREAD, "updated");
    await w.quiet();
    expect(w.reads).toEqual([]);
    expect(w.take()).toEqual([got(THREAD, ["live"])]);
  });

  it("an updated thread no route covers is not read", async () => {
    const w = world();
    const office = w.open();
    await office.connect();
    w.reads = [];
    w.post(THREAD, "not routed");
    office.thread(THREAD, "updated", OTHER);
    await w.quiet();
    expect(w.reads).toEqual([]);
    expect(w.take()).toEqual([]);
  });

  it("a listed thread whose route was dead is not read when the route lives again: what was dropped on purpose stays dropped", async () => {
    const w = world({ ...discordRoute(), dead: "agent_gone" });
    const office = w.open();
    await office.connect([THREAD]);
    office.say(THREAD, "dropped");
    w.setRoutes([discordRoute()]);
    office.thread(THREAD, "updated");
    office.say(THREAD, "live");
    await w.quiet();
    expect(w.take()).toEqual([got(THREAD, ["live"])]);
    expect(w.reads).toEqual([]);
  });
});

describe("discord catch-up: the note that messages are missing", () => {
  const old = T0 - DISCORD_MAX_AGE_MS - HOUR;
  const route = discordRoute({ createdAt: T0 - 3 * DISCORD_MAX_AGE_MS });
  const chatRoute = { ...route, trigger: "mention" as const };
  const robot = { id: "1600000000000000009", name: "Robot", bot: true };
  const chatter = (w: DiscordWorld, count: number) => {
    for (let i = 0; i < count; i++) w.post(GENERAL, `c${i}`, { at: old });
  };
  // What is over the age limit, oldest first, and whether one of them would
  // have reached the agent as a message that counts.
  const cases: [string, typeof route, (w: DiscordWorld) => void, boolean][] = [
    [
      "a member's message",
      route,
      (w) => void w.post(GENERAL, "old", { at: old }),
      true,
    ],
    [
      "the bot's own message",
      route,
      (w) =>
        void w.post(GENERAL, "old", {
          at: old,
          author: { id: BOT, name: "Office Bot", bot: true },
        }),
      false,
    ],
    [
      "a system message",
      route,
      (w) => void w.post(GENERAL, "old", { at: old, type: 7 }),
      false,
    ],
    [
      "another bot's message",
      route,
      (w) => void w.post(GENERAL, "old", { at: old, author: robot }),
      false,
    ],
    [
      "another bot's message on a route with includeBots",
      { ...route, includeBots: true },
      (w) => void w.post(GENERAL, "old", { at: old, author: robot }),
      true,
    ],
    [
      "chatter on a mention route, over more than a page",
      chatRoute,
      (w) => chatter(w, DISCORD_CATCHUP_PAGE_SIZE + 50),
      false,
    ],
    [
      "a mention below chatter, on the same page",
      chatRoute,
      (w) => {
        w.post(GENERAL, "old", { at: old, ...ASK });
        chatter(w, 3);
      },
      true,
    ],
    [
      "a mention below chatter, on the next page",
      chatRoute,
      (w) => {
        w.post(GENERAL, "old", { at: old, ...ASK });
        chatter(w, DISCORD_CATCHUP_PAGE_SIZE + 50);
      },
      true,
    ],
  ];
  for (const [name, r, past, note] of cases)
    it(`over the age limit, ${name}: ${note ? "a note" : "no note"}`, async () => {
      const w = world(r);
      past(w);
      w.post(GENERAL, "fresh", ASK);
      const office = w.open();
      await office.connect();
      await w.quiet();
      expect(w.take()).toEqual([got(GENERAL, ["fresh"], note)]);
    });

  for (const why of ["refuses", "throws", "is gone"] as const)
    it(`a read that failed is noted once, in the first delivery that is made: the agent ${why} the one before`, async () => {
      expectLogs();
      const w = world();
      w.failReads = true;
      const office = w.open();
      await office.connect();
      if (why === "is gone") w.agentLives = false;
      else w.agentTakes = why;
      office.say(GENERAL, "not taken");
      await w.quiet();
      expect(w.notTaken).toBe(why === "is gone" ? 0 : 1);
      expect(w.take()).toEqual([]);
      w.agentLives = true;
      w.agentTakes = "yes";
      w.setRoutes([discordRoute()]);
      office.say(GENERAL, "next");
      await w.quiet();
      office.say(GENERAL, "later");
      await w.quiet();
      expect(w.take()).toEqual([
        got(GENERAL, ["next"], true),
        got(GENERAL, ["later"]),
      ]);
    });

  it("a complete read after one that failed takes the note away", async () => {
    const w = world();
    w.post(GENERAL, "missed");
    w.failReads = true;
    const office = w.open();
    await office.connect();
    w.failReads = false;
    await office.connect();
    await w.quiet();
    expect(w.take()).toEqual([got(GENERAL, ["missed"])]);
  });
});

// On a mention route normal chatter makes no delivery. What the office saw of
// it is not read again: else a busy channel passes the page limit at each
// restart, and the note is false.
describe("discord catch-up: chatter the office has seen", () => {
  const lastChatter = (count: number) =>
    Array.from(
      { length: DISCORD_CONTEXT_MAX },
      (_, i) => `(c${count - DISCORD_CONTEXT_MAX + i})`,
    );

  for (const next of ["a restart", "a new session"] as const)
    it(`${next} after more live chatter than the page limit: a missed mention comes with its context and no note`, async () => {
      expectLogs();
      const w = world(mentions);
      let office = w.open();
      await office.connect();
      // A mention the agent refused holds the cursor back, but only until the
      // next delivery.
      w.agentTakes = "refuses";
      office.say(GENERAL, "refused", ASK);
      await w.quiet();
      w.agentTakes = "yes";
      office.say(GENERAL, "taken", ASK);
      await w.quiet();
      expect(w.take()).toEqual([got(GENERAL, ["taken"])]);
      const count = CAP + 20;
      for (let i = 0; i < count; i++) office.say(GENERAL, `c${i}`);
      if (next === "a restart") {
        await office.stop();
        office = w.open();
      }
      w.post(GENERAL, "asked", ASK);
      await office.connect();
      await w.quiet();
      expect(w.take()).toEqual([
        got(GENERAL, [...lastChatter(count), "asked"]),
      ]);
    });

  it("chatter a catch-up read counts as seen too", async () => {
    const w = world(mentions);
    const more = (from: number, to: number) => {
      for (let i = from; i < to; i++) w.post(GENERAL, `c${i}`);
    };
    more(0, CAP - 50);
    const first = w.open();
    await first.connect();
    await first.stop();
    more(CAP - 50, CAP + 50);
    w.post(GENERAL, "asked", ASK);
    const office = w.open();
    await office.connect();
    await w.quiet();
    expect(w.take()).toEqual([
      got(GENERAL, [...lastChatter(CAP + 50), "asked"]),
    ]);
  });

  // What happens to the mention "asked" in the first session. Later chatter
  // must not count it as seen.
  const unread: Record<
    string,
    (w: DiscordWorld, o: DiscordOffice) => Promise<void>
  > = {
    "its read failed": async (w, o) => {
      w.post(GENERAL, "asked", ASK);
      w.failReads = true;
      await o.connect();
      o.say(GENERAL, "chat");
    },
    "its read still runs": async (w, o) => {
      w.post(GENERAL, "asked", ASK);
      w.block = true;
      await o.connect();
      o.say(GENERAL, "chat");
    },
    "a new session cut its read, and the office stops before the server list":
      async (w, o) => {
        w.post(GENERAL, "asked", ASK);
        w.block = true;
        await o.connect();
        o.say(GENERAL, "chat");
        o.ready();
        await w.endReads();
      },
    "the agent refused it": async (w, o) => {
      await o.connect();
      w.agentTakes = "refuses";
      o.say(GENERAL, "asked", ASK);
      await w.quiet();
      expect(w.notTaken).toBe(1);
      o.say(GENERAL, "chat");
    },
    "its delivery failed": async (w, o) => {
      await o.connect();
      w.agentTakes = "throws";
      o.say(GENERAL, "asked", ASK);
      await w.quiet();
      expect(w.notTaken).toBe(1);
      o.say(GENERAL, "chat");
    },
    "its agent was gone at the delivery": async (w, o) => {
      await o.connect();
      w.agentLives = false;
      o.say(GENERAL, "asked", ASK);
      await w.quiet();
      w.setRoutes([mentions]);
      o.say(GENERAL, "chat");
    },
    "its burst ended between READY and the server list": async (w, o) => {
      await o.connect();
      o.say(GENERAL, "asked", ASK);
      o.ready();
      await w.quiet();
    },
    "no live route took it": async (w, o) => {
      await o.connect();
      w.setRoutes([{ ...mentions, dead: "agent_gone" }]);
      o.say(GENERAL, "asked", ASK);
      await w.quiet();
    },
  };
  for (const [name, happen] of Object.entries(unread))
    it(`a mention the agent did not get is not seen, and the next office delivers it: ${name}`, async () => {
      expectLogs();
      const w = world(mentions);
      const first = w.open();
      await happen(w, first);
      await first.stop();
      expect(w.take()).toEqual([]);
      w.failReads = w.block = false;
      w.agentTakes = "yes";
      w.agentLives = true;
      w.setRoutes([mentions]);
      const office = w.open();
      await office.connect();
      await w.quiet();
      expect(counted(w)).toEqual([{ said: ["asked"], note: false }]);
    });

  it("a crash leaves the old cursor: what was seen or waited is read again", async () => {
    const w = world(mentions);
    const first = w.open();
    await first.connect();
    first.say(GENERAL, "chat");
    first.say(GENERAL, "asked", ASK);
    first.crash();
    const office = w.open();
    await office.connect();
    await w.quiet();
    expect(w.take()).toEqual([got(GENERAL, ["(chat)", "asked"])]);
  });

  it("a disconnected bot leaves no cursor behind at the stop", async () => {
    const w = world(mentions);
    const office = w.open();
    await office.connect();
    office.say(GENERAL, "asked", ASK);
    await w.quiet();
    expect(Object.keys(w.cursors())).toEqual([GENERAL]);
    office.say(GENERAL, "chat");
    expect(await office.sup.disconnect(MEMBER, BOT)).toBe(true);
    await office.stop();
    expect(w.cursors()).toEqual({});
  });

  it("cursors that cannot be written stop neither the deliveries at the stop nor the next session's catch-up", async () => {
    expectLogs();
    const w = world({ ...wholeServer, trigger: "mention" });
    const office = w.open();
    await office.connect();
    for (const id of [GENERAL, OTHER]) office.say(id, "chat");
    w.cursorsFail = true;
    office.ready();
    w.post(GENERAL, "missed", ASK);
    office.guild();
    await settle();
    office.say(OTHER, "asked", ASK);
    await office.stop();
    expect(w.take().sort(byChannel)).toEqual([
      got(GENERAL, ["(chat)", "missed"]),
      got(OTHER, ["(chat)", "asked"]),
    ]);
  });
});

describe("discord catch-up: a pause of company sign-in", () => {
  it("a burst that waits when the pause begins, and what people post in it, come once after it", async () => {
    const w = world();
    const office = w.open();
    await office.connect();
    office.say(GENERAL, "before");
    await w.quiet();
    expect(w.take()).toEqual([got(GENERAL, ["before"])]);
    office.say(GENERAL, "waits");
    w.paused = true;
    office.sup.pause(MEMBER);
    w.post(GENERAL, "in the pause");
    await w.quiet();
    expect(w.take()).toEqual([]);
    w.paused = false;
    office.sup.resume(MEMBER);
    await settle();
    await office.connect();
    await w.quiet();
    expect(w.take()).toEqual([got(GENERAL, ["waits", "in the pause"])]);
  });
});
