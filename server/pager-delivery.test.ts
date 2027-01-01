// Pager delivery: first send, repeat, ack and resolve, the resolved message,
// 429 retry_after and its saved hold, pacing, failure classes, no webhook,
// restart resume, the races between a send and an ack or resolve, the
// member's language, and the leak checks. The pages come from a page book
// in memory (server/test-support/page-book.ts) with the old pager store's
// rules; fetch, the clock and the timers are fakes. No test sends to Discord.

import { describe, it, expect, afterEach } from "bun:test";
import {
  createPageBook,
  pageItemsOf,
  type PageBook,
} from "./test-support/page-book.ts";
import {
  captureConsole,
  linesOf,
  restoreConsole,
} from "./test-support/console-lines.ts";
import { pagerPageItem } from "./page-items.ts";
import {
  createPagerDelivery,
  pagerLink,
  PAGER_SEND_SPACING_MS,
  type PagerDeliveryService,
} from "./pager-delivery.ts";
import {
  PAGER_DEFAULT_REPEAT_MINUTES,
  type PagerMemberSettings,
} from "./pager-settings.ts";
import { translatorFor } from "../shared/i18n/translate.ts";
import type { PagerEntry, PagerSource } from "../shared/types.ts";

const MIN = 60_000;
const GAP = PAGER_SEND_SPACING_MS;
const TOKEN = "SeCrEtWeBhOoKtOkEn_abcd";
const URL_ = `https://discord.com/api/webhooks/123456789012345678/${TOKEN}`;
const DISCORD_ID = "112233445566778899";
const ORIGIN = "https://office.example.com";
const SECRET_BODY = "response-body-marker";
const en = translatorFor("en").t;
const es = translatorFor("es").t;

const source: PagerSource = {
  kind: "agent",
  agentId: "agent-1",
  name: "Bot",
  roomId: "room-a",
};

// Manual clock and timers: advance() fires due timers in order.
function fakeTime(start = 1_000_000) {
  let t = start;
  let seq = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => t,
    scheduler: {
      setTimeout(fn: () => void, ms: number) {
        const id = ++seq;
        timers.set(id, { at: t + ms, fn });
        return id;
      },
      clearTimeout(id: unknown) {
        timers.delete(id as number);
      },
    },
    pending: () => timers.size,
    async advance(ms: number) {
      const end = t + ms;
      for (;;) {
        await settle();
        const due = [...timers.entries()]
          .filter(([, v]) => v.at <= end)
          .sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        t = Math.max(t, due[1].at);
        due[1].fn();
      }
      t = end;
      await settle();
    },
  };
}

// Let queued sends run to completion.
const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
};

interface Call {
  url: string;
  at: number;
  init: RequestInit;
  body: {
    content: string;
    allowed_mentions: { parse: string[]; users?: string[] };
    embeds?: Array<{
      title: string;
      url: string;
      description?: string;
      footer?: { text: string };
    }>;
  };
}

// Responds from a script, then 204. hold() parks every request until the
// returned release() runs, for the in-flight races.
function fakeFetch(now: () => number) {
  const calls: Call[] = [];
  const script: Array<() => Response | Promise<Response>> = [];
  let inFlight = 0;
  let maxInFlight = 0;
  let gate: Promise<void> | null = null;
  return {
    calls,
    script,
    get maxInFlight() {
      return maxInFlight;
    },
    hold() {
      let release!: () => void;
      gate = new Promise((r) => (release = r));
      return () => {
        gate = null;
        release();
      };
    },
    fetch: async (url: string, init: RequestInit): Promise<Response> => {
      calls.push({
        url,
        at: now(),
        init,
        body: JSON.parse(init.body as string),
      });
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        if (gate) await gate;
        const next = script.shift();
        return next ? await next() : new Response(null, { status: 204 });
      } finally {
        inFlight--;
      }
    },
  };
}

const services: PagerDeliveryService[] = [];
afterEach(() => {
  for (const s of services.splice(0)) s.stop();
  restoreConsole();
});

const RINGS = {
  pagesRing: true,
  askRings: "once",
  messageRings: "every",
  answerRings: "every",
} as const;
const WITH_WEBHOOK: PagerMemberSettings = {
  repeatMinutes: PAGER_DEFAULT_REPEAT_MINUTES,
  ...RINGS,
  webhookUrl: URL_,
  discordUserId: DISCORD_ID,
};
const NO_WEBHOOK: PagerMemberSettings = {
  repeatMinutes: 5,
  ...RINGS,
};

function setup(
  opts: {
    settings?: Partial<PagerMemberSettings>;
    noWebhook?: boolean;
    pages?: PagerEntry[];
    language?: "en" | "es";
    time?: ReturnType<typeof fakeTime>;
  } = {},
) {
  const time = opts.time ?? fakeTime();
  const net = fakeFetch(time.now);
  const events: PagerEntry[] = [];
  const holds: number[] = [];
  const state = {
    settings: opts.noWebhook
      ? { ...NO_WEBHOOK }
      : { ...WITH_WEBHOOK, ...(opts.settings ?? {}) },
    settingsError: null as Error | null,
    // Company sign-in paused the member, now.
    paused: false,
  };
  let svc: PagerDeliveryService;
  const store: PageBook = createPageBook({
    ...(opts.pages ? { pages: opts.pages } : {}),
    now: time.now,
    onChange: (e) => events.push(e),
    // The engine reads page items (server/page-items.ts), as office-managers
    // hands them over.
    onRaised: (e, k) => svc.onRaised(pagerPageItem(e), k),
    onTransitioned: (e, to) => svc.onTransitioned(pagerPageItem(e), to),
  });
  const boot = () => {
    const next = createPagerDelivery({
      store: pageItemsOf(store),
      settings: () => {
        if (state.settingsError) throw state.settingsError;
        return state.settings;
      },
      paused: (userId) => userId === "u1" && state.paused,
      setHoldUntil: (_userId, at) => {
        holds.push(at);
        state.settings = { ...state.settings, holdUntil: at };
      },
      translator: () => (opts.language === "es" ? es : en),
      fetch: net.fetch,
      now: time.now,
      scheduler: time.scheduler,
      officeOrigin: () => ORIGIN,
      roomName: (id) => (id === "room-a" ? "Ops" : null),
    });
    services.push(next);
    return next;
  };
  svc = boot();
  const raise = (
    title = "Disk full",
    extra: { body?: string; key?: string } = {},
  ) => {
    const r = store.raise({
      source,
      targetUserId: "u1",
      fields: { title, ...extra },
    });
    if (r.outcome === "too_many") throw new Error("too many");
    return r.entry;
  };
  return {
    time,
    net,
    store,
    get svc() {
      return svc;
    },
    events,
    holds,
    state,
    raise,
    // A page wherever it is now: a resolved page with nothing owed has moved
    // from memory to the archive.
    anyPage: async (id: string) =>
      store.get(id) ?? (await store.findArchived(id)),
    // A restart: the old service stops, a new one boots over the same store.
    restart() {
      svc.stop();
      svc = boot();
      svc.start();
    },
  };
}

describe("pager delivery: first send", () => {
  it("a new page reaches the webhook once, with the mention and the link", async () => {
    const s = setup();
    // allowed_mentions names only the member, whatever the title holds.
    const title = "Disk full @everyone @here <@&999> <@555555555555555555>";
    const page = s.raise(title, { body: "90% used" });
    await settle();
    expect(s.net.calls).toHaveLength(1);
    const call = s.net.calls[0];
    expect(call.url).toBe(URL_);
    expect(call.init.method).toBe("POST");
    expect(call.init.redirect).toBe("error");
    expect(call.body.content).toBe(`<@${DISCORD_ID}> ${title}`);
    expect(call.body.allowed_mentions).toEqual({
      parse: [],
      users: [DISCORD_ID],
    });
    const embed = call.body.embeds![0];
    expect(embed.url).toBe(`${ORIGIN}/?pager=${page.id}`);
    expect(embed.description).toBe("90% used");
    expect(embed.footer!.text).toContain("Ops");
    expect(embed.footer!.text).toContain("Bot");
    expect(s.store.get(page.id)!.delivery).toEqual({
      state: "delivered",
      sends: 1,
      lastAttemptAt: s.time.now(),
    });
    // The delivery change reached the event stream.
    expect(s.events.at(-1)!.delivery.state).toBe("delivered");
  });

  it("without a Discord user ID there is no mention at all", async () => {
    const s = setup({ settings: { discordUserId: undefined } });
    s.raise("@everyone look");
    await settle();
    expect(s.net.calls[0].body.allowed_mentions).toEqual({ parse: [] });
    expect(s.net.calls[0].body.content).not.toContain("<@");
  });

  it("a re-raise sends nothing at once; the next repeat carries the new text", async () => {
    const s = setup();
    s.raise("v1", { key: "k" });
    await settle();
    s.raise("v2", { key: "k", body: "new body" });
    await settle();
    expect(s.net.calls).toHaveLength(1);
    await s.time.advance(5 * MIN);
    expect(s.net.calls).toHaveLength(2);
    expect(s.net.calls[1].body.content).toContain("v2");
    expect(s.net.calls[1].body.embeds![0].description).toBe("new body");
  });

  it("a re-raise of an acked page sends nothing and does not restart repeats", async () => {
    const s = setup();
    const page = s.raise("v1", { key: "k" });
    await settle();
    s.store.ack(page.id, "Morgan");
    s.raise("v2", { key: "k" });
    await s.time.advance(60 * MIN);
    expect(s.net.calls).toHaveLength(1);
  });
});

describe("pager delivery: the member's language", () => {
  it("the words around the title follow the member; title and body do not", async () => {
    const s = setup({ language: "es" });
    const page = s.raise("Disk full", { body: "90% used" });
    await settle();
    await s.time.advance(5 * MIN);
    const repeat = s.net.calls[1].body;
    expect(repeat.content).toBe(
      `<@${DISCORD_ID}> ${es("pager.discord.stillOpen", { title: "Disk full" })}`,
    );
    expect(repeat.content).not.toBe(
      `<@${DISCORD_ID}> ${en("pager.discord.stillOpen", { title: "Disk full" })}`,
    );
    expect(repeat.embeds![0].title).toBe("Disk full");
    expect(repeat.embeds![0].description).toBe("90% used");
    s.store.resolve(page.id, "Bot");
    await s.time.advance(GAP);
    expect(s.net.calls[2].body.content).toBe(
      es("pager.discord.resolved", { title: "Disk full" }),
    );
    const test = s.svc.sendTest("u1");
    await s.time.advance(GAP);
    expect(await test).toEqual({ delivered: true });
    expect(s.net.calls[3].body.content).toBe(
      `<@${DISCORD_ID}> ${es("pager.discord.test")}`,
    );
  });
});

describe("pager delivery: repeat", () => {
  it("an open page repeats at the interval and stops on ack", async () => {
    const s = setup();
    const page = s.raise();
    await settle();
    await s.time.advance(5 * MIN - 1);
    expect(s.net.calls).toHaveLength(1);
    await s.time.advance(1);
    expect(s.net.calls).toHaveLength(2);
    expect(s.net.calls[1].body.content).toBe(
      `<@${DISCORD_ID}> ${en("pager.discord.stillOpen", { title: "Disk full" })}`,
    );
    await s.time.advance(5 * MIN);
    expect(s.net.calls).toHaveLength(3);
    s.store.ack(page.id, "Morgan");
    await s.time.advance(60 * MIN);
    expect(s.net.calls).toHaveLength(3);
    expect(s.time.pending()).toBe(0);
    expect(s.store.get(page.id)!.delivery.sends).toBe(3);
  });

  it("follows the member's interval", async () => {
    const s = setup({ settings: { repeatMinutes: 15 } });
    s.raise();
    await settle();
    await s.time.advance(14 * MIN);
    expect(s.net.calls).toHaveLength(1);
    await s.time.advance(1 * MIN);
    expect(s.net.calls).toHaveLength(2);
  });

  it("never: one send and no repeats", async () => {
    const s = setup({ settings: { repeatMinutes: null } });
    s.raise();
    await settle();
    await s.time.advance(24 * 60 * MIN);
    expect(s.net.calls).toHaveLength(1);
    expect(s.time.pending()).toBe(0);
  });
});

describe("pager delivery: resolve", () => {
  it("resolve stops the repeat and sends one resolved message without a ping", async () => {
    const s = setup();
    const page = s.raise("Disk full");
    await settle();
    s.store.resolve(page.id, "Bot");
    await s.time.advance(GAP);
    expect(s.net.calls).toHaveLength(2);
    const resolved = s.net.calls[1].body;
    expect(resolved.content).toBe(
      en("pager.discord.resolved", { title: "Disk full" }),
    );
    expect(resolved.allowed_mentions).toEqual({ parse: [] });
    expect(resolved.embeds![0].url).toBe(pagerLink(ORIGIN, page.id));
    expect((await s.anyPage(page.id))!.delivery.resolvedNotice).toBe("done");
    // Nothing more is owed, so the page left memory for the archive.
    expect(s.store.get(page.id)).toBeNull();
    expect((await s.store.findArchived(page.id))?.state).toBe("resolved");
    await s.time.advance(60 * MIN);
    expect(s.net.calls).toHaveLength(2);
    expect(s.time.pending()).toBe(0);
  });

  it("a resolved message refused by Discord is not retried", async () => {
    const s = setup();
    const page = s.raise();
    await settle();
    s.net.script.push(() => new Response(null, { status: 404 }));
    s.store.resolve(page.id, "Bot");
    await s.time.advance(60 * MIN);
    expect(s.net.calls).toHaveLength(2);
    expect((await s.anyPage(page.id))!.delivery).toMatchObject({
      state: "failed",
      lastFailure: "http_4xx",
      resolvedNotice: "done",
    });
    // A failed message is done too: the page left memory for the archive.
    expect(s.store.get(page.id)).toBeNull();
    expect((await s.store.findArchived(page.id))?.state).toBe("resolved");
  });
});

describe("pager delivery: races with a send in flight", () => {
  it("a resolve during the first send: the send records over the latest state, then the resolved message goes", async () => {
    const s = setup();
    const release = s.net.hold();
    const page = s.raise();
    await settle();
    expect(s.net.calls).toHaveLength(1);
    s.store.resolve(page.id, "Bot");
    release();
    await settle();
    // The page send kept the pending mark the resolve wrote meanwhile.
    expect(s.store.get(page.id)!.delivery).toMatchObject({
      state: "delivered",
      sends: 1,
      resolvedNotice: "pending",
    });
    await s.time.advance(GAP);
    expect(s.net.calls).toHaveLength(2);
    expect(s.net.calls[1].body.allowed_mentions).toEqual({ parse: [] });
    expect((await s.anyPage(page.id))!.delivery.resolvedNotice).toBe("done");
    await s.time.advance(60 * MIN);
    expect(s.net.calls).toHaveLength(2);
  });

  it("an ack during a repeat send stops the repeats after it lands", async () => {
    const s = setup();
    const page = s.raise();
    await settle();
    const release = s.net.hold();
    await s.time.advance(5 * MIN);
    expect(s.net.calls).toHaveLength(2);
    s.store.ack(page.id, "Morgan");
    release();
    await s.time.advance(60 * MIN);
    expect(s.net.calls).toHaveLength(2);
    expect(s.time.pending()).toBe(0);
    expect(s.store.get(page.id)!.state).toBe("acked");
  });

  it("an ack cancels a send still waiting in the queue", async () => {
    const s = setup();
    const release = s.net.hold();
    s.raise("one");
    const two = s.raise("two");
    await settle();
    expect(s.net.calls).toHaveLength(1);
    s.store.ack(two.id, "Morgan");
    release();
    await s.time.advance(60 * MIN);
    expect(s.net.calls.map((c) => c.body.content)).not.toContainEqual(
      expect.stringContaining("two"),
    );
  });
});

describe("pager delivery: pacing and 429", () => {
  // Discord's retry_after in seconds, honored in full however long, or the
  // Retry-After header when the body is not JSON.
  for (const [label, respond, waitMs] of [
    [
      "a 429 waits Discord's retry_after",
      () => Response.json({ retry_after: 2.5, global: false }, { status: 429 }),
      2500,
    ],
    [
      "a long retry_after is honored in full",
      () => Response.json({ retry_after: 7200 }, { status: 429 }),
      7_200_000,
    ],
    [
      "a 429 without a JSON body waits the Retry-After header",
      () =>
        new Response("not json", {
          status: 429,
          headers: { "retry-after": "3" },
        }),
      3000,
    ],
  ] as const) {
    it(`${label}, then sends`, async () => {
      const s = setup();
      s.net.script.push(respond);
      const page = s.raise();
      await settle();
      expect(s.net.calls).toHaveLength(1);
      expect(s.store.get(page.id)!.delivery.lastFailure).toBe("rate_limited");
      await s.time.advance(waitMs - 1);
      expect(s.net.calls).toHaveLength(1);
      await s.time.advance(1);
      expect(s.net.calls).toHaveLength(2);
      expect(s.store.get(page.id)!.delivery).toMatchObject({
        state: "delivered",
        sends: 1,
      });
      expect(s.store.get(page.id)!.delivery.lastFailure).toBeUndefined();
    });
  }

  it("the hold is saved and covers new pages, a settings save, the resolved message and a restart", async () => {
    const s = setup();
    s.net.script.push(() =>
      Response.json({ retry_after: 600 }, { status: 429 }),
    );
    const first = s.raise("first");
    await settle();
    expect(s.holds).toEqual([s.time.now() + 600_000]);
    s.raise("second");
    s.svc.rescheduleMember("u1");
    await s.time.advance(60_000);
    expect(s.net.calls).toHaveLength(1);
    s.restart();
    s.store.resolve(first.id, "Bot");
    await s.time.advance(600_000 - 60_000 - 1);
    expect(s.net.calls).toHaveLength(1);
    await s.time.advance(1);
    expect(s.net.calls).toHaveLength(2);
  });

  it("under a hold the test send answers rate_limited at once and sends nothing", async () => {
    const s = setup();
    s.net.script.push(() =>
      Response.json({ retry_after: 600 }, { status: 429 }),
    );
    s.raise();
    await settle();
    let result: unknown = "unsettled";
    void s.svc.sendTest("u1").then((r) => (result = r));
    await settle();
    expect(result).toEqual({ delivered: false, failure: "rate_limited" });
    expect(s.net.calls).toHaveLength(1);
  });

  it("the test send waits its turn behind the spacing", async () => {
    const s = setup();
    s.raise();
    await settle();
    let result: unknown = null;
    void s.svc.sendTest("u1").then((r) => (result = r));
    await settle();
    expect(s.net.calls).toHaveLength(1);
    await s.time.advance(GAP);
    expect(s.net.calls).toHaveLength(2);
    expect(result).toEqual({ delivered: true });
  });
});

describe("pager delivery: failures", () => {
  for (const [label, respond, failure] of [
    ["a 404", () => new Response(SECRET_BODY, { status: 404 }), "http_4xx"],
    ["a 500", () => new Response(SECRET_BODY, { status: 500 }), "http_5xx"],
    [
      "a network error that quotes the URL",
      () => {
        throw new Error(`Unable to connect to ${URL_}`);
      },
      "network",
    ],
  ] as const) {
    it(`${label} lands on the record as ${failure}, without the URL or the response body`, async () => {
      const lines = captureConsole();
      const s = setup();
      s.net.script.push(respond);
      const page = s.raise();
      await settle();
      expect(s.store.get(page.id)!.delivery).toEqual({
        state: "not_delivered",
        sends: 0,
        lastAttemptAt: s.time.now(),
        lastFailure: failure,
      });
      const everything = [
        JSON.stringify(s.store.saved),
        JSON.stringify(s.events),
        ...lines,
      ].join("\n");
      expect(everything).not.toContain(TOKEN);
      expect(everything).not.toContain(SECRET_BODY);
      expect(linesOf(lines, "[pager]")).not.toEqual([]);
      // The page was not lost: the next repeat retries.
      await s.time.advance(5 * MIN);
      expect(s.net.calls).toHaveLength(2);
      expect(s.store.get(page.id)!.delivery.state).toBe("delivered");
    });
  }

  it("a settings or record error that quotes the URL is never logged", async () => {
    const lines = captureConsole();
    const s = setup();
    const page = s.raise();
    await settle();
    s.state.settingsError = new Error(`cannot load ${URL_}`);
    await s.time.advance(5 * MIN);
    s.svc.rescheduleMember("u1");
    s.state.settingsError = null;
    const realRecord = s.store.recordDelivery.bind(s.store);
    s.store.recordDelivery = () => {
      throw new Error(`EACCES writing ${URL_}`);
    };
    s.svc.rescheduleMember("u1");
    await s.time.advance(5 * MIN);
    s.store.recordDelivery = realRecord;
    s.store.resolve(page.id, "Bot");
    await s.time.advance(GAP);
    expect(linesOf(lines, "[pager]")).not.toEqual([]);
    expect(lines.join("\n")).not.toContain(TOKEN);
  });

  it("a page store that cannot save does not turn the repeat into a retry loop", async () => {
    captureConsole();
    for (const noWebhook of [false, true]) {
      const s = setup({ noWebhook });
      const realRecord = s.store.recordDelivery.bind(s.store);
      let records = 0;
      s.store.recordDelivery = () => {
        records++;
        throw new Error("EACCES");
      };
      s.raise();
      await settle();
      // The first send, recorded once.
      expect([noWebhook, s.net.calls.length, records]).toEqual([
        noWebhook,
        noWebhook ? 0 : 1,
        1,
      ]);
      // Then the one repeat that was due, and no more.
      await s.time.advance(5 * MIN);
      expect([noWebhook, s.net.calls.length, records]).toEqual([
        noWebhook,
        noWebhook ? 0 : 2,
        noWebhook ? 1 : 2,
      ]);
      s.store.recordDelivery = realRecord;
    }
  });

  it("a failure after a successful send marks the page failed", async () => {
    const s = setup();
    const page = s.raise();
    await settle();
    s.net.script.push(() => new Response(null, { status: 404 }));
    await s.time.advance(5 * MIN);
    expect(s.store.get(page.id)!.delivery).toMatchObject({
      state: "failed",
      sends: 1,
      lastFailure: "http_4xx",
    });
  });

  it("a member with no webhook gets no_webhook; adding one later sends the open page", async () => {
    const s = setup({ noWebhook: true });
    const page = s.raise();
    await settle();
    expect(s.net.calls).toHaveLength(0);
    expect(s.store.get(page.id)!.delivery).toEqual({
      state: "not_delivered",
      sends: 0,
      lastAttemptAt: s.time.now(),
      lastFailure: "no_webhook",
    });
    // No repeat ticks for a member who has nowhere to send.
    expect(s.time.pending()).toBe(0);
    s.state.settings = { ...WITH_WEBHOOK };
    s.svc.rescheduleMember("u1");
    await settle();
    expect(s.net.calls).toHaveLength(1);
    expect(s.store.get(page.id)!.delivery.state).toBe("delivered");
  });
});

describe("pager delivery: repeat setting changes and the owed first send", () => {
  it("with repeats off, a first send that hit a 429 is still owed after a restart", async () => {
    const s = setup({ settings: { repeatMinutes: null } });
    s.net.script.push(() =>
      Response.json({ retry_after: 30 }, { status: 429 }),
    );
    const page = s.raise();
    await settle();
    expect(s.store.get(page.id)!.delivery.lastFailure).toBe("rate_limited");
    s.restart();
    await s.time.advance(29_999);
    expect(s.net.calls).toHaveLength(1);
    await s.time.advance(1);
    expect(s.net.calls).toHaveLength(2);
    expect(s.store.get(page.id)!.delivery).toMatchObject({
      state: "delivered",
      sends: 1,
    });
    await s.time.advance(24 * 60 * MIN);
    expect(s.net.calls).toHaveLength(2);
  });

  it("turning repeats off cancels a repeat already waiting in the queue", async () => {
    const s = setup();
    const page = s.raise();
    await settle();
    await s.time.advance(GAP);
    s.net.script.push(() =>
      Response.json({ retry_after: 600 }, { status: 429 }),
    );
    expect(await s.svc.sendTest("u1")).toMatchObject({
      failure: "rate_limited",
    });
    // The repeat comes due and waits behind the hold.
    await s.time.advance(5 * MIN);
    expect(s.net.calls).toHaveLength(2);
    s.state.settings = { ...s.state.settings, repeatMinutes: null };
    s.svc.rescheduleMember("u1");
    await s.time.advance(10 * MIN);
    expect(s.net.calls).toHaveLength(2);
    expect(s.store.get(page.id)!.delivery.sends).toBe(1);
  });

  it("a longer interval chosen while a repeat waits pushes that repeat out", async () => {
    const s = setup();
    s.raise();
    await settle();
    await s.time.advance(GAP);
    s.net.script.push(() =>
      Response.json({ retry_after: 600 }, { status: 429 }),
    );
    await s.svc.sendTest("u1");
    await s.time.advance(5 * MIN);
    s.state.settings = { ...s.state.settings, repeatMinutes: 30 };
    s.svc.rescheduleMember("u1");
    await s.time.advance(30 * MIN - 5 * MIN - GAP - 1);
    expect(s.net.calls).toHaveLength(2);
    await s.time.advance(1);
    expect(s.net.calls).toHaveLength(3);
  });
});

describe("pager delivery: restart", () => {
  function savedPage(over: Partial<PagerEntry>): PagerEntry {
    return {
      id: "p1",
      createdAt: 0,
      lastRaisedAt: 0,
      raiseCount: 1,
      source,
      targetUserId: "u1",
      title: "Saved",
      state: "open",
      delivery: { state: "delivered", sends: 1 },
      ...over,
    };
  }

  it("resumes the schedule from lastAttemptAt without an immediate send, and not for an acked page", async () => {
    const time = fakeTime();
    const s = setup({
      time,
      pages: [
        savedPage({
          delivery: {
            state: "delivered",
            sends: 1,
            lastAttemptAt: time.now() - 2 * MIN,
          },
        }),
        savedPage({
          id: "a",
          title: "Acked",
          state: "acked",
          acked: { by: "x", at: 0 },
          delivery: {
            state: "delivered",
            sends: 1,
            lastAttemptAt: time.now() - 3 * 60 * MIN,
          },
        }),
      ],
    });
    s.svc.start();
    await settle();
    expect(s.net.calls).toHaveLength(0);
    await s.time.advance(3 * MIN - 1);
    expect(s.net.calls).toHaveLength(0);
    await s.time.advance(1);
    expect(s.net.calls.map((c) => c.body.content)).toEqual([
      expect.stringContaining("Saved"),
    ]);
  });

  it("overdue pages catch up one per PAGER_SEND_SPACING_MS, not in a burst", async () => {
    const time = fakeTime();
    const pages = ["a", "b", "c", "d"].map((id) =>
      savedPage({
        id,
        title: id,
        delivery: {
          state: "delivered",
          sends: 1,
          lastAttemptAt: time.now() - 3 * 60 * MIN,
        },
      }),
    );
    const s = setup({ time, pages });
    const t0 = time.now();
    s.svc.start();
    await s.time.advance(3 * GAP);
    expect(s.net.calls.map((c) => c.at - t0)).toEqual([
      0,
      GAP,
      2 * GAP,
      3 * GAP,
    ]);
    expect(s.net.maxInFlight).toBe(1);
  });

  it("a resolved message pending at shutdown goes out after the restart, once", async () => {
    const s = setup({
      pages: [
        savedPage({
          state: "resolved",
          resolved: { by: "Bot", at: 0 },
          delivery: { state: "delivered", sends: 1, resolvedNotice: "pending" },
        }),
        savedPage({
          id: "old",
          state: "resolved",
          resolved: { by: "Bot", at: 0 },
        }),
      ],
    });
    s.svc.start();
    await settle();
    expect(s.net.calls).toHaveLength(1);
    expect(s.net.calls[0].body.content).toBe(
      en("pager.discord.resolved", { title: "Saved" }),
    );
    expect((await s.anyPage("p1"))!.delivery.resolvedNotice).toBe("done");
    s.restart();
    await s.time.advance(60 * MIN);
    expect(s.net.calls).toHaveLength(1);
  });
});

describe("pager delivery: test page", () => {
  it("sends one message and reports the outcome", async () => {
    const s = setup();
    expect(await s.svc.sendTest("u1")).toEqual({ delivered: true });
    expect(s.net.calls).toHaveLength(1);
    expect(s.net.calls[0].body.content).toBe(
      `<@${DISCORD_ID}> ${en("pager.discord.test")}`,
    );
    expect(s.net.calls[0].body.allowed_mentions).toEqual({
      parse: [],
      users: [DISCORD_ID],
    });
    s.net.script.push(() => new Response(null, { status: 404 }));
    const second = s.svc.sendTest("u1");
    await s.time.advance(GAP);
    expect(await second).toEqual({ delivered: false, failure: "http_4xx" });
  });

  it("a 429 on the test send holds the member's queue", async () => {
    const s = setup();
    s.net.script.push(() =>
      Response.json({ retry_after: 30 }, { status: 429 }),
    );
    expect(await s.svc.sendTest("u1")).toEqual({
      delivered: false,
      failure: "rate_limited",
    });
    s.raise();
    await s.time.advance(30_000 - 1);
    expect(s.net.calls).toHaveLength(1);
    await s.time.advance(1);
    expect(s.net.calls).toHaveLength(2);
  });
});

describe("pager delivery: message", () => {
  it("falls back to the room id when the room is gone", async () => {
    const s = setup();
    s.store.raise({
      source: { ...source, roomId: "room-gone" },
      targetUserId: "u1",
      fields: { title: "t" },
    });
    await settle();
    expect(s.net.calls[0].body.embeds![0].footer!.text).toContain("room-gone");
  });
});

// Company sign-in paused the member (task ab6183d8).
describe("pager delivery: a paused member", () => {
  it("gets no first send, repeat or resolved note in the pause, also after a restart; what is owed goes out once after it", async () => {
    const s = setup();
    const known = s.raise("known", { key: "known" });
    const closed = s.raise("closed", { key: "closed" });
    await s.time.advance(GAP);
    expect(s.net.calls).toHaveLength(2);
    s.state.paused = true;
    const fresh = s.raise("fresh", { key: "fresh" });
    s.store.resolve(closed.id, "Morgan");
    await s.time.advance(60 * MIN);
    expect(s.net.calls).toHaveLength(2);
    // Not a failure: nobody tried.
    expect(s.store.get(fresh.id)!.delivery.lastFailure).toBeUndefined();
    s.restart();
    await s.time.advance(60 * MIN);
    expect(s.net.calls).toHaveLength(2);
    s.state.paused = false;
    s.svc.rescheduleMember("u1");
    await s.time.advance(4 * GAP);
    const sent = s.net.calls
      .slice(2)
      .map((c) =>
        ["known", "closed", "fresh"].find((t) =>
          JSON.stringify(c.body).includes(t),
        ),
      )
      .sort();
    expect(sent).toEqual(["closed", "fresh", "known"]);
    expect(s.store.get(known.id)!.delivery.sends).toBe(2);
  });
});

// The member's Pages are Off (task 04db1d0c).
describe("pager delivery: pages off", () => {
  const pages = (s: ReturnType<typeof setup>, on: boolean) => {
    s.state.settings = { ...s.state.settings, pagesRing: on };
    s.svc.rescheduleMember("u1");
  };

  it("sends no page, repeat or resolved message, also after a restart; a test still goes", async () => {
    const s = setup();
    const known = s.raise("known", { key: "known" });
    const closed = s.raise("closed", { key: "closed" });
    await s.time.advance(GAP);
    expect(s.net.calls).toHaveLength(2);
    pages(s, false);
    const fresh = s.raise("fresh", { key: "fresh" });
    s.store.resolve(closed.id, "Morgan");
    await s.time.advance(60 * MIN);
    s.restart();
    await s.time.advance(60 * MIN);
    expect(s.net.calls).toHaveLength(2);
    // Nobody tried, so it is no failure.
    expect(s.store.get(fresh.id)!.delivery.lastFailure).toBeUndefined();
    expect(await s.svc.sendTest("u1")).toEqual({ delivered: true });

    // On again: the open pages go on. A page that was resolved meanwhile is
    // news of the past.
    s.net.calls.length = 0;
    pages(s, true);
    await s.time.advance(4 * GAP);
    const sent = s.net.calls.map((c) =>
      ["known", "closed", "fresh"].find((t) =>
        JSON.stringify(c.body).includes(t),
      ),
    );
    expect(sent.sort()).toEqual(["fresh", "known"]);
    expect(s.store.get(known.id)!.delivery.sends).toBe(2);
    // Nothing is owed for it, so it left memory for the archive.
    expect((await s.anyPage(closed.id))!.delivery.resolvedNotice).toBe("done");
    expect(s.store.get(closed.id)).toBeNull();
  });

  it("stops what waits in the queue", async () => {
    const s = setup();
    const release = s.net.hold();
    s.raise("first", { key: "first" });
    s.raise("second", { key: "second" });
    await settle();
    expect(s.net.calls).toHaveLength(1);
    pages(s, false);
    release();
    await s.time.advance(60 * MIN);
    expect(s.net.calls).toHaveLength(1);
  });
});
