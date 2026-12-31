// Web Push delivery (server/web-push-delivery.ts).
//
// Pins: a new page goes to every device of the target member, encrypted for
// each device (decrypted here with the device's private key) and signed with
// VAPID; every page goes, whatever the member's notification rooms (only the
// turn-end push follows them); an open page repeats on the member's interval and
// stops on ack; a resolve sends one replacing "Resolved" message; a boot
// arms repeats one interval out without sending; 404/410 drop the device,
// other failures stay on it. A phone in our app is behind the relay, and has
// rules of its own for the message, the answers and the tries
// (internal-docs/mobile-apps.md, section 7).
//
// Seam: injected fetch, clock and timers; the real store on a temp file.

import { describe, it, expect, afterEach } from "bun:test";
import { createHash } from "crypto";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import {
  createWebPushDelivery,
  encodePayload,
  type PushPayload,
  type WebPushDeliveryService,
} from "./web-push-delivery.ts";
import {
  createWebPushFilePersistence,
  createWebPushStore,
  type WebPushStore,
} from "./web-push-store.ts";
import { pagerLink } from "./pager-delivery.ts";
import { translatorFor } from "../shared/i18n/translate.ts";
import {
  browserDevice,
  decrypt,
  phoneDevice,
} from "./test-support/web-push-receiver.ts";
import { base64UrlDecode } from "../shared/web-push.ts";
import type { PushMessage, PushResult } from "../push-relay/push-service.ts";
import { createRelay } from "../push-relay/relay.ts";
import { createSealer } from "../push-relay/seal.ts";
import { pagerPageItem } from "./page-items.ts";
import {
  LOBBY_ROOM_ID,
  type PagerEntry,
  type PagerSource,
} from "../shared/types.ts";

const MIN = 60_000;
const ORIGIN = "https://office.example.com";
const en = translatorFor("en").t;

const agentSource: PagerSource = {
  kind: "agent",
  agentId: "agent-1",
  name: "Bot",
  roomId: "room-a",
};

function page(over: Partial<PagerEntry> = {}): PagerEntry {
  return {
    id: "aaaabbbbccccdddd",
    createdAt: 0,
    lastRaisedAt: 0,
    raiseCount: 1,
    source: agentSource,
    targetUserId: "u-morgan",
    title: "Disk full",
    body: "The data disk is at 99%.",
    state: "open",
    delivery: { state: "not_delivered", sends: 0 },
    ...over,
  };
}

function fakeTime(start = 1_000_000) {
  let t = start;
  // Waits for the sends a timer started (set by setup).
  let drain: () => Promise<void> = async () => {};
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
    setDrain(fn: () => Promise<void>) {
      drain = fn;
    },
    async advance(ms: number) {
      const end = t + ms;
      for (;;) {
        await settle();
        await drain();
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
      await drain();
    },
  };
}

const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};

interface Call {
  at: number;
  url: string;
  headers: Record<string, string>;
  body: Uint8Array<ArrayBuffer>;
}

let dirs: string[] = [];
let services: WebPushDeliveryService[] = [];
afterEach(() => {
  for (const s of services) s.stop();
  services = [];
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

async function setup(
  opts: {
    status?: (url: string) => number;
    // The whole answer, instead of a status.
    respond?: (call: Call) => Response | Promise<Response>;
    notifRooms?: Record<string, string[] | null>;
    repeatMinutes?: number | null;
    // Read on every call, so a test can change it.
    interval?: { minutes: number | null };
    // Each member's turn-end push rooms (null: the member is gone), and who
    // can see each room.
    pushRooms?: Record<string, string[] | null>;
    audience?: Record<string, string[]>;
    pages?: PagerEntry[];
    // The members whom company sign-in paused, now.
    paused?: Set<string>;
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "web-push-delivery-"));
  dirs.push(dir);
  const store: WebPushStore = createWebPushStore(
    createWebPushFilePersistence(join(dir, "web-push.json")),
  );
  const time = fakeTime();
  const calls: Call[] = [];
  const pages = new Map((opts.pages ?? []).map((p) => [p.id, p]));
  const notifRooms = opts.notifRooms ?? { "u-morgan": ["room-a"] };
  const interval = opts.interval ?? {
    minutes: opts.repeatMinutes === undefined ? 5 : opts.repeatMinutes,
  };
  // The engine reads page items (server/page-items.ts), as office-managers
  // hands them over; the tests hold pages.
  const engine = createWebPushDelivery({
    store,
    pages: {
      list: () => [...pages.values()].map(pagerPageItem),
      get: (id) => {
        const entry = pages.get(id);
        return entry ? pagerPageItem(entry) : null;
      },
    },
    repeatMinutes: () => interval.minutes,
    pushRooms: (userId) => opts.pushRooms?.[userId] ?? null,
    roomAudience: (roomId) => opts.audience?.[roomId] ?? [],
    isLobby: (roomId) => roomId === LOBBY_ROOM_ID,
    paused: (userId) => opts.paused?.has(userId) === true,
    notifRooms: (userId) =>
      Object.hasOwn(notifRooms, userId) ? notifRooms[userId] : null,
    translator: () => en,
    fetch: async (url, init) => {
      const call: Call = {
        at: time.now(),
        url,
        headers: init.headers as Record<string, string>,
        body: init.body as Uint8Array<ArrayBuffer>,
      };
      calls.push(call);
      if (opts.respond) return opts.respond(call);
      return new Response(null, { status: opts.status?.(url) ?? 201 });
    },
    now: time.now,
    scheduler: time.scheduler,
    officeOrigin: () => ORIGIN,
    roomName: (id) => (id === "room-a" ? "Ops" : null),
  });
  services.push(engine);
  const service = {
    ...engine,
    onRaised: (entry: PagerEntry, kind: "created" | "reraised") =>
      engine.onRaised(pagerPageItem(entry), kind),
    onTransitioned: (entry: PagerEntry, to: "acked" | "resolved") =>
      engine.onTransitioned(pagerPageItem(entry), to),
  };
  time.setDrain(() => engine.flush());
  return { store, time, calls, pages, service };
}

describe("web push delivery: a new page", () => {
  it("goes to each of the member's devices, encrypted and signed", async () => {
    const { store, calls, service, time } = await setup();
    const d1 = await browserDevice(1);
    const d2 = await browserDevice(2);
    const other = await browserDevice(3);
    await store.upsert("u-morgan", d1.input);
    await store.upsert("u-morgan", d2.input);
    await store.upsert("u-other", other.input);

    service.onRaised(page(), "created");
    await time.advance(0);

    expect(calls.map((c) => c.url).sort()).toEqual(
      [d1.input.endpoint, d2.input.endpoint].sort(),
    );
    const keys = await store.vapid();
    for (const call of calls) {
      expect(call.headers["Content-Encoding"]).toBe("aes128gcm");
      expect(Number(call.headers.TTL)).toBeGreaterThan(0);
      expect(call.headers.Authorization).toStartWith("vapid t=");
      expect(call.headers.Authorization).toEndWith(`, k=${keys.publicKey}`);
    }
    const dev = calls[0].url === d1.input.endpoint ? d1 : d2;
    const payload = await decrypt(calls[0].body, dev);
    expect(payload.title).toBe("Disk full");
    expect(payload.body).toContain("The data disk is at 99%.");
    expect(payload.body).toContain("Ops");
    expect(payload.body).toContain("Bot");
    expect(payload.tag).toBe(page().id);
    // A path: the service worker opens it on its own origin.
    expect(payload.url).toBe(pagerLink("", page().id));
    expect(payload.renotify).toBe(true);
  });

  it("goes for every page, whatever the member's notification rooms (PM ruling, 2026-10-16)", async () => {
    const { store, calls, service, time } = await setup({
      notifRooms: { "u-morgan": ["room-b"] },
    });
    const d1 = await browserDevice(1);
    await store.upsert("u-morgan", d1.input);

    // The page's room is not among the member's notification rooms.
    service.onRaised(page(), "created");
    await time.advance(0);
    expect(calls).toHaveLength(1);
    calls.length = 0;

    service.onRaised(
      page({
        id: "1111222233334444",
        source: {
          kind: "app",
          appName: "health",
          registrationGen: 1,
          name: "health",
          roomId: null,
        },
      }),
      "created",
    );
    await time.advance(0);
    expect(calls).toHaveLength(1);
    const payload = await decrypt(calls[0].body, d1);
    expect(payload.body).toContain("health");
    calls.length = 0;

    // The lobby too: turn ends skip it, pages do not.
    service.onRaised(
      page({
        id: "5555666677778888",
        source: { ...agentSource, roomId: LOBBY_ROOM_ID },
      }),
      "created",
    );
    await time.advance(0);
    expect(calls).toHaveLength(1);
  });

  it("sends nothing for a re-raise or a member who is gone", async () => {
    const { store, calls, service, time } = await setup({ notifRooms: {} });
    const d1 = await browserDevice(1);
    await store.upsert("u-morgan", d1.input);
    service.onRaised(page(), "created");
    service.onRaised(page(), "reraised");
    await time.advance(0);
    expect(calls).toHaveLength(0);
  });
});

describe("web push delivery: repeat and resolve", () => {
  it("repeats an open page on the interval and stops on ack", async () => {
    const entry = page();
    const { store, calls, service, time, pages } = await setup({
      pages: [entry],
    });
    const d1 = await browserDevice(1);
    await store.upsert("u-morgan", d1.input);
    service.onRaised(entry, "created");
    await time.advance(0);
    expect(calls).toHaveLength(1);

    await time.advance(5 * MIN - 1);
    expect(calls).toHaveLength(1);
    await time.advance(1);
    expect(calls).toHaveLength(2);
    const repeat = await decrypt(calls[1].body, d1);
    expect(repeat.title).toBe(
      en("pager.discord.stillOpen", { title: "Disk full" }),
    );
    expect(repeat.tag).toBe(entry.id);

    pages.set(entry.id, { ...entry, state: "acked" });
    service.onTransitioned(pages.get(entry.id)!, "acked");
    await time.advance(30 * MIN);
    expect(calls).toHaveLength(2);
  });

  it("moves the repeat when the member changes the interval", async () => {
    const entry = page();
    const interval = { minutes: 5 as number | null };
    const { store, calls, service, time } = await setup({
      pages: [entry],
      interval,
    });
    await store.upsert("u-morgan", (await browserDevice(1)).input);
    service.onRaised(entry, "created");
    await time.advance(MIN);
    expect(calls).toHaveLength(1);

    interval.minutes = 20;
    service.rescheduleMember("u-morgan");
    // Not at the old 5 minutes; at 20 after the first push.
    await time.advance(19 * MIN - 1);
    expect(calls).toHaveLength(1);
    await time.advance(1);
    expect(calls).toHaveLength(2);
  });

  it("does not repeat when the member chose never", async () => {
    const entry = page();
    const { store, calls, service, time } = await setup({
      pages: [entry],
      repeatMinutes: null,
    });
    await store.upsert("u-morgan", (await browserDevice(1)).input);
    service.onRaised(entry, "created");
    await time.advance(60 * MIN);
    expect(calls).toHaveLength(1);
    expect(time.pending()).toBe(0);
  });

  it("sends one replacing, silent Resolved message", async () => {
    const entry = page();
    const { store, calls, service, time, pages } = await setup({
      pages: [entry],
    });
    const d1 = await browserDevice(1);
    await store.upsert("u-morgan", d1.input);
    service.onRaised(entry, "created");
    await time.advance(0);
    pages.set(entry.id, { ...entry, state: "resolved" });
    service.onTransitioned(pages.get(entry.id)!, "resolved");
    await time.advance(30 * MIN);
    expect(calls).toHaveLength(2);
    const resolved = await decrypt(calls[1].body, d1);
    expect(resolved.title).toBe(
      en("pager.discord.resolved", { title: "Disk full" }),
    );
    expect(resolved.tag).toBe(entry.id);
    expect(resolved.renotify).toBe(false);
    expect(resolved.body).not.toContain("99%");
  });

  it("on boot, arms open pages one interval out and sends nothing at once", async () => {
    const entry = page();
    const { store, calls, service, time } = await setup({ pages: [entry] });
    await store.upsert("u-morgan", (await browserDevice(1)).input);
    service.start();
    await time.advance(5 * MIN - 1);
    expect(calls).toHaveLength(0);
    await time.advance(1);
    expect(calls).toHaveLength(1);
  });
});

describe("web push delivery: turn ends", () => {
  // Morgan started the turn.
  const bot = {
    id: "agent-1",
    name: "Bot",
    roomId: "room-a",
    memberIds: ["u-morgan"],
  };
  const audience = { "room-a": ["u-morgan"], [LOBBY_ROOM_ID]: ["u-morgan"] };
  // The one member: can see room-a and has it in their push rooms. The
  // sound's notification rooms are empty: a turn-end push does not read them.
  // Each skip case below changes exactly one input.
  const base = {
    pushRooms: { "u-morgan": ["room-a"] } as Record<string, string[] | null>,
    audience,
    notifRooms: { "u-morgan": [] as string[] },
  };

  async function oneDevice(opts: Parameters<typeof setup>[0]) {
    const ctx = await setup(opts);
    const dev = await browserDevice(1);
    await ctx.store.upsert("u-morgan", dev.input);
    return { ...ctx, dev };
  }

  it("goes to a member who started the turn, can see the room and has it in their push rooms", async () => {
    const { calls, service, time, dev } = await oneDevice(base);
    service.onTurnEnd(bot);
    await time.advance(0);
    expect(calls.map((c) => c.url)).toEqual([dev.input.endpoint]);
    const payload = await decrypt(calls[0].body, dev);
    expect(payload.title).toBe(en("push.turnEnd.title", { agent: "Bot" }));
    expect(payload.body).toBe("Ops");
    expect(payload.tag).toBe("turn-end:agent-1");
    expect(payload.url).toBe("/");
    expect(payload.renotify).toBe(true);
  });

  it("goes only to the members who started the turn, not to the rest of the audience", async () => {
    // Morgan and Mia both see room-a and push it; each has one device.
    const ctx = await setup({
      pushRooms: { "u-morgan": ["room-a"], "u-mia": ["room-a"] },
      audience: { "room-a": ["u-morgan", "u-mia"] },
      notifRooms: { "u-morgan": [], "u-mia": [] },
    });
    const morganDev = await browserDevice(1);
    const miaDev = await browserDevice(2);
    await ctx.store.upsert("u-morgan", morganDev.input);
    await ctx.store.upsert("u-mia", miaDev.input);
    const sentTo = async (memberIds: string[]) => {
      ctx.calls.length = 0;
      ctx.service.onTurnEnd({ ...bot, memberIds });
      await ctx.time.advance(0);
      return ctx.calls.map((c) => c.url).sort();
    };
    expect(await sentTo(["u-morgan"])).toEqual([morganDev.input.endpoint]);
    expect(await sentTo(["u-mia"])).toEqual([miaDev.input.endpoint]);
    // A batch that held both members' messages belongs to both.
    expect(await sentTo(["u-morgan", "u-mia"])).toEqual(
      [morganDev.input.endpoint, miaDev.input.endpoint].sort(),
    );
    // A turn no member started (an agent, app, schedule or webhook).
    expect(await sentTo([])).toEqual([]);
  });

  it("skips a room out of the push rooms, a member who cannot see it or is gone, no room, and the lobby", async () => {
    type Agent = Parameters<WebPushDeliveryService["onTurnEnd"]>[0];
    const cases: [string, Parameters<typeof setup>[0], Agent][] = [
      [
        "out of the push rooms",
        { ...base, pushRooms: { "u-morgan": ["room-b"] } },
        bot,
      ],
      ["cannot see the room", { ...base, audience: { "room-a": [] } }, bot],
      ["member gone", { ...base, pushRooms: { "u-morgan": null } }, bot],
      ["agent with no room", base, { ...bot, roomId: null }],
      [
        // Lead ruling: even with the lobby in the push rooms, and for the
        // member's own lobby turn.
        "lobby",
        { ...base, pushRooms: { "u-morgan": ["room-a", LOBBY_ROOM_ID] } },
        { ...bot, roomId: LOBBY_ROOM_ID },
      ],
    ];
    for (const [label, opts, agent] of cases) {
      const { calls, service, time } = await oneDevice(opts);
      service.onTurnEnd(agent);
      await time.advance(0);
      expect([label, calls.length]).toEqual([label, 0]);
    }
  });
});

describe("web push delivery: 1:1 chat messages", () => {
  // Task 019e4d7c: a new 1:1 message goes to every device of the recipient,
  // with no room gate (notification and push rooms are empty here), titled
  // with the sender and showing the preview. One tag per sender: the next
  // message from the same sender replaces the last one.
  it("goes to each device of the recipient, titled with the sender, one tag per sender", async () => {
    const { store, calls, service, time } = await setup({
      notifRooms: { "u-morgan": [] },
      pushRooms: { "u-morgan": [] },
    });
    const phone = await browserDevice(1);
    const laptop = await browserDevice(2);
    const sender = await browserDevice(3);
    await store.upsert("u-morgan", phone.input);
    await store.upsert("u-morgan", laptop.input);
    await store.upsert("u-mia", sender.input);

    const message = (senderId: string, title: string, preview: string) => ({
      recipientId: "u-morgan",
      senderId,
      title,
      preview,
    });
    service.onDirectMessage(message("u-mia", "Mia", "lunch at 1?"));
    await time.advance(0);
    expect(calls.map((c) => c.url).sort()).toEqual(
      [phone.input.endpoint, laptop.input.endpoint].sort(),
    );
    const first = await decrypt(
      calls.find((c) => c.url === phone.input.endpoint)!.body,
      phone,
    );
    expect(first.title).toBe("Mia");
    expect(first.body).toBe("lunch at 1?");
    expect(first.url).toBe("/chats/u-mia");
    expect(first.renotify).toBe(true);
    expect(typeof first.tag).toBe("string");

    calls.length = 0;
    service.onDirectMessage(message("u-mia", "Mia", "or 2"));
    service.onDirectMessage(message("u-pau", "Pau", "hey"));
    await time.advance(0);
    const onPhone = await Promise.all(
      calls
        .filter((c) => c.url === phone.input.endpoint)
        .map((c) => decrypt(c.body, phone)),
    );
    const tagOf = (title: string) =>
      onPhone.find((p) => p.title === title)?.tag;
    expect(onPhone.length).toBe(2);
    expect(tagOf("Mia")).toBe(first.tag);
    expect(tagOf("Pau")).not.toBe(first.tag);
    // Nothing went to the sender's device.
    expect(calls.some((c) => c.url === sender.input.endpoint)).toBe(false);
    // Nothing repeats: a 1:1 message is not a page.
    calls.length = 0;
    await time.advance(60 * MIN);
    expect(calls.length).toBe(0);
  });
});

describe("web push delivery: failures", () => {
  it("drops a device the push service no longer knows; keeps others with the failure", async () => {
    const devs = await Promise.all([1, 2, 3, 4, 5, 6].map(browserDevice));
    const status: Record<string, number> = {
      [devs[0].input.endpoint]: 410,
      [devs[1].input.endpoint]: 404,
      [devs[2].input.endpoint]: 503,
      [devs[3].input.endpoint]: 400,
      [devs[4].input.endpoint]: 401,
      [devs[5].input.endpoint]: 403,
    };
    const { store, service, time } = await setup({
      status: (url) => status[url],
    });
    const recs = [];
    for (const d of devs) recs.push(await store.upsert("u-morgan", d.input));
    service.onRaised(page(), "created");
    await time.advance(0);
    expect(store.get(recs[0].id)).toBeNull();
    expect(store.get(recs[1].id)).toBeNull();
    expect(store.get(recs[2].id)?.lastFailure).toBe("unreachable");
    expect(store.get(recs[3].id)?.lastFailure).toBe("rejected");
    // 401 and 403: the push service refuses the subscription (Lead ruling).
    expect(store.get(recs[4].id)).toBeNull();
    expect(store.get(recs[5].id)).toBeNull();

    // A later success clears the failure.
    status[devs[2].input.endpoint] = 201;
    expect(await service.sendTest("u-morgan", recs[2].id)).toEqual({
      delivered: true,
    });
    expect(store.get(recs[2].id)?.lastFailure).toBeUndefined();
  });
});

// A ring of an ask (task e1479b89). Which asks ring is server/ask-rings.ts.
describe("web push delivery: a ring", () => {
  const ring: PushPayload = {
    title: "Merge it?",
    body: "Ops · Bot",
    tag: "ring:q1",
    url: "/inbox/asks/q1",
    renotify: true,
    open: ["ring:q1", "ring:q2"],
  };

  it("goes to each of the member's devices, and says whether one took it", async () => {
    const down = new Set<string>();
    const paused = new Set<string>();
    const { store, calls, service } = await setup({
      status: (url) => (down.has(url) ? 503 : 201),
      paused,
    });
    // No device.
    expect(await service.sendRing("u-morgan", ring)).toBe(false);
    const d1 = await browserDevice(1);
    const d2 = await browserDevice(2);
    await store.upsert("u-morgan", d1.input);
    await store.upsert("u-morgan", d2.input);
    await store.upsert("u-other", (await browserDevice(3)).input);

    down.add(d1.input.endpoint);
    expect(await service.sendRing("u-morgan", ring)).toBe(true);
    // The answer comes with the first device that took it.
    await service.flush();
    expect(calls.map((c) => c.url).sort()).toEqual(
      [d1.input.endpoint, d2.input.endpoint].sort(),
    );
    const taken = calls.find((c) => c.url === d2.input.endpoint)!;
    expect(await decrypt(taken.body, d2)).toEqual(ring);

    down.add(d2.input.endpoint);
    expect(await service.sendRing("u-morgan", ring)).toBe(false);

    down.clear();
    calls.length = 0;
    paused.add("u-morgan");
    expect(await service.sendRing("u-morgan", ring)).toBe(false);
    expect(calls).toEqual([]);
  });

  it("leaves out the whole list of open rings before it cuts the text: a cut list would close open ones", () => {
    const sent = (open: string[]) =>
      JSON.parse(
        new TextDecoder().decode(encodePayload({ ...ring, open })),
      ) as PushPayload;
    const few = Array.from({ length: 20 }, (_, i) => `ring:${i}`);
    expect(sent(few)).toEqual({ ...ring, open: few });
    const many = Array.from({ length: 500 }, (_, i) => `ring:${i}`);
    const { open: _open, ...rest } = ring;
    expect(sent(many)).toEqual(rest);
  });
});

describe("encodePayload", () => {
  it("ends for any input, also when the rest of the payload is too large", () => {
    const bytes = encodePayload({
      title: "t",
      body: "b",
      url: "/" + "a".repeat(3100),
      renotify: true,
    });
    expect(bytes.length).toBeLessThanOrEqual(3000);
    expect(JSON.parse(new TextDecoder().decode(bytes)).url).toBe("/");
  });

  it("never splits a surrogate pair", () => {
    const bytes = encodePayload({
      title: "t",
      body: "😀".repeat(2000),
      url: "/",
      renotify: true,
    });
    const body: string = JSON.parse(new TextDecoder().decode(bytes)).body;
    expect(body).not.toContain("\uFFFD");
    expect(body.replace(/…$/, "")).toMatch(/^(😀)+$/u);
  });

  it("shortens a long body so the payload fits one record", () => {
    const bytes = encodePayload({
      title: "t",
      body: "界".repeat(5000),
      url: ORIGIN,
      renotify: true,
    });
    expect(bytes.length).toBeLessThanOrEqual(3000);
    const parsed = JSON.parse(new TextDecoder().decode(bytes));
    expect(parsed.title).toBe("t");
    expect(parsed.body.length).toBeGreaterThan(0);
  });
});

// Company sign-in paused the member (task ab6183d8).
describe("web push delivery: a paused member", () => {
  it("gets nothing of any kind, others do, and the device and its repeats go on after it", async () => {
    const paused = new Set(["u-morgan"]);
    const { store, calls, service, time, pages } = await setup({
      paused,
      notifRooms: { "u-morgan": [], "u-other": [] },
      pushRooms: { "u-morgan": ["room-a"], "u-other": ["room-a"] },
      audience: { "room-a": ["u-morgan", "u-other"] },
    });
    const hers = (await browserDevice(1)).input;
    const theirs = (await browserDevice(2)).input;
    await store.upsert("u-morgan", hers);
    await store.upsert("u-other", theirs);
    // Each kind once, to both members.
    const all = async () => {
      for (const [n, to] of ["u-morgan", "u-other"].entries()) {
        const entry = page({ id: `${n}`.repeat(16), targetUserId: to });
        pages.set(entry.id, entry);
        service.onRaised(entry, "created");
        service.onDirectMessage({
          recipientId: to,
          senderId: "u-peer",
          title: "Peer",
          preview: "hello",
        });
      }
      service.onTurnEnd({
        id: "agent-1",
        name: "Bot",
        roomId: "room-a",
        memberIds: ["u-morgan", "u-other"],
      });
      await time.advance(0);
    };
    const to = (device: { endpoint: string }) =>
      calls.filter((c) => c.url === device.endpoint).length;
    await all();
    expect([to(hers), to(theirs)]).toEqual([0, 3]);
    // The repeats of both open pages.
    await time.advance(6 * MIN);
    expect([to(hers), to(theirs)]).toEqual([0, 4]);
    const [device] = store.list("u-morgan");
    expect(await service.sendTest("u-morgan", device.id)).toBeNull();
    expect(to(hers)).toBe(0);
    paused.clear();
    await time.advance(5 * MIN);
    expect(to(hers)).toBe(1);
    calls.length = 0;
    await all();
    expect([to(hers), to(theirs)]).toEqual([3, 3]);
  });
});

// A phone in our app, behind the relay (internal-docs/mobile-apps.md,
// section 7, "Phone, relay and office"). Offices out there cannot be repaired
// later, so these rules are the ones that the relay counts on.
describe("web push delivery: a phone behind the relay", () => {
  const DEAD = { "X-Isomux-Relay": "token-dead" };
  // Longer than the office tries.
  const LATER = 11 * MIN;

  const answer = (status: number, headers: Record<string, string> = {}) =>
    new Response(null, { status, headers });

  const message = (preview: string, senderId = "u-sam") => ({
    recipientId: "u-morgan",
    senderId,
    title: "Sam",
    preview,
  });

  async function until(pred: () => boolean): Promise<void> {
    const deadline = Date.now() + 2_000;
    while (!pred()) {
      if (Date.now() > deadline) throw new Error("until timed out");
      await new Promise((r) => setTimeout(r, 1));
    }
  }

  // Morgan with one phone, and an answer that the test changes.
  async function withPhone(opts: Parameters<typeof setup>[0] = {}) {
    const net = { answer: (): Response => answer(201) };
    const paused = new Set<string>();
    const s = await setup({
      respond: () => net.answer(),
      repeatMinutes: null,
      paused,
      ...opts,
    });
    const phone = await phoneDevice(1);
    const { id } = await s.store.upsert("u-morgan", phone.input);
    return { ...s, net, paused, phone, id };
  }

  it("gets a shorter message with a topic and no office address; a browser's stays as it was", async () => {
    const { calls, service, store, time, phone, id } = await withPhone();
    const browser = await browserDevice(1);
    await store.upsert("u-morgan", browser.input);
    // Fits in the 3,000 bytes of a browser, not in 2,700.
    const body = "a".repeat(2_700);
    service.onRaised(page({ body }), "created");
    await time.advance(0);

    expect(calls).toHaveLength(2);
    const toPhone = calls.find((c) => c.url === phone.input.endpoint)!;
    const toBrowser = calls.find((c) => c.url === browser.input.endpoint)!;
    const claims = (call: Call) =>
      JSON.parse(
        new TextDecoder().decode(
          base64UrlDecode(call.headers.Authorization.split(".")[1])!,
        ),
      ) as { sub: string };

    // 2,700 bytes of text, and the 103 that the encryption adds.
    expect(toPhone.body.length).toBeLessThanOrEqual(2_803);
    const short = await decrypt(toPhone.body, phone);
    expect(short).toMatchObject({ title: "Disk full", tag: page().id });
    expect(short.body).toMatch(/^a{1000,}…$/);
    expect(new URL(claims(toPhone).sub).host).not.toBe(new URL(ORIGIN).host);
    expect(toPhone.headers.Topic).toBe(
      createHash("sha256")
        .update(phone.input.auth + page().id)
        .digest("base64url")
        .slice(0, 32),
    );

    expect((await decrypt(toBrowser.body, browser)).body).toContain(body);
    expect(claims(toBrowser).sub).toBe(ORIGIN);
    expect(toBrowser.headers).not.toHaveProperty("Topic");

    // A message with no tag has no topic.
    calls.length = 0;
    await service.sendTest("u-morgan", id);
    expect(calls).toHaveLength(1);
    expect(calls[0].headers).not.toHaveProperty("Topic");
  });

  // The relay's own code, with a stand-in for Apple.
  it("the relay takes the largest message, and its answer for a dead phone ends the device", async () => {
    const passed: PushMessage[] = [];
    let result: PushResult = "taken";
    const apple = {
      send: async (m: PushMessage) => {
        passed.push(m);
        return result;
      },
      check: async () => true,
      close: async () => {},
    };
    const clock = { now: () => 0 };
    const relay = createRelay({
      origin: "https://push.isomux.com",
      sealer: createSealer([new Uint8Array(32).fill(1)]),
      services: { ios: apple, android: apple },
      now: () => clock.now(),
      log: () => {},
    });
    const { store, service, time, calls } = await setup({
      respond: (call) =>
        relay.fetch(
          new Request(call.url, {
            method: "POST",
            headers: call.headers,
            body: call.body,
          }),
          "192.0.2.1",
        ),
      repeatMinutes: null,
    });
    clock.now = time.now;
    const registered = await relay.fetch(
      new Request("https://push.isomux.com/register", {
        method: "POST",
        body: JSON.stringify({
          phone: "ios",
          token: "ab".repeat(32),
          key: (await store.vapid()).publicKey,
          id: "office-1",
        }),
      }),
      "192.0.2.1",
    );
    const { endpoint } = (await registered.json()) as { endpoint: string };
    const phone = await phoneDevice(1);
    const { id } = await store.upsert("u-morgan", { ...phone.input, endpoint });

    service.onRaised(page({ body: "界".repeat(5_000) }), "created");
    await time.advance(0);
    expect(passed).toHaveLength(1);
    expect(store.get(id)?.lastFailure).toBeUndefined();
    expect(passed[0].topic).toBe(calls[0].headers.Topic);
    const shown = await decrypt(new Uint8Array(passed[0].body), phone);
    expect(shown.title).toBe("Disk full");

    result = "dead";
    service.onRaised(page({ id: "1111222233334444" }), "created");
    await time.advance(0);
    expect(passed).toHaveLength(2);
    expect(store.get(id)).toBeNull();
    expect(store.listAll("u-morgan").map((d) => d.id)).toEqual([id]);
  });

  // What each answer does to a phone and to a browser. `tries`: whether a
  // second one follows.
  type Outcome = { left: "live" | "ended" | "none"; tries: boolean };
  const once = (left: Outcome["left"]): Outcome => ({ left, tries: false });
  const again: Outcome = { left: "live", tries: true };
  const ANSWERS: {
    what: string;
    give: () => Response;
    phone: Outcome;
    browser: Outcome;
  }[] = [
    {
      what: "201",
      give: () => answer(201),
      phone: once("live"),
      browser: once("live"),
    },
    {
      what: "410 with the relay's mark",
      give: () => answer(410, DEAD),
      phone: once("ended"),
      browser: once("none"),
    },
    {
      what: "410 with a mark of a later relay",
      give: () => answer(410, { "X-Isomux-Relay": "address-too-old" }),
      phone: once("ended"),
      browser: once("none"),
    },
    {
      what: "410 with an empty mark",
      give: () => answer(410, { "X-Isomux-Relay": "" }),
      phone: once("ended"),
      browser: once("none"),
    },
    ...[401, 403, 404, 410].map((status) => ({
      what: `${status} with no mark`,
      give: () => answer(status),
      phone: again,
      browser: once("none"),
    })),
    {
      what: "404 with the mark",
      give: () => answer(404, DEAD),
      phone: again,
      browser: once("none"),
    },
    ...[400, 405, 413].map((status) => ({
      what: String(status),
      give: () => answer(status),
      phone: once("live"),
      browser: once("live"),
    })),
    ...[429, 500, 502, 503, 504].map((status) => ({
      what: String(status),
      give: () => answer(status),
      phone: again,
      browser: once("live"),
    })),
    {
      what: "no connection",
      give: () => {
        throw new TypeError("connection refused");
      },
      phone: again,
      browser: once("live"),
    },
  ];
  for (const { what, give, ...expected } of ANSWERS)
    it(`${what}: the phone is ${expected.phone.left}${expected.phone.tries ? " and gets another try" : ""}, a browser is ${expected.browser.left}`, async () => {
      for (const kind of ["phone", "browser"] as const) {
        const { store, calls, service, time } = await setup({
          respond: give,
          repeatMinutes: null,
        });
        const make = kind === "phone" ? phoneDevice : browserDevice;
        const { id } = await store.upsert("u-morgan", (await make(1)).input);
        service.onRaised(page(), "created");
        await time.advance(0);
        expect(calls).toHaveLength(1);
        const live = store.get(id);
        const ended = store.listAll("u-morgan").length > 0;
        const left = live ? "live" : ended ? "ended" : "none";
        // Settings tells of the failure from the first try on.
        if (live) expect(live.lastFailure === undefined).toBe(what === "201");
        await time.advance(LATER);
        expect({ kind, left, tries: calls.length > 1 }).toEqual({
          kind,
          ...expected[kind],
        });
        // An ended phone gets no later message.
        if (left !== "ended") continue;
        service.onRaised(page({ id: "1111222233334444" }), "created");
        await time.advance(LATER);
        expect(calls).toHaveLength(1);
      }
    });

  describe("tries", () => {
    it("go on for 10 minutes with growing pauses, and then stop", async () => {
      const { calls, service, time, net } = await withPhone();
      net.answer = () => answer(503);
      service.onRaised(page(), "created");
      await time.advance(60 * MIN);
      const pauses = calls.slice(1).map((c, i) => c.at - calls[i].at);
      expect(pauses[0]).toBeLessThanOrEqual(10_000);
      expect(pauses).toEqual([...pauses].sort((a, b) => a - b));
      expect(pauses.at(-1)).toBeGreaterThan(pauses[0]);
      // A message waits at most a minute after the relay is back.
      expect(pauses.at(-1)).toBeLessThanOrEqual(MIN);
      const whole = calls.at(-1)!.at - calls[0].at;
      expect(whole).toBeLessThanOrEqual(10 * MIN);
      expect(whole).toBeGreaterThanOrEqual(9 * MIN);
      expect(time.pending()).toBe(0);
    });

    it("bring every message through a relay restart of 3 minutes, once to each phone", async () => {
      const { calls, service, time, net, phone, store, id } = await withPhone();
      const second = await phoneDevice(2);
      await store.upsert("u-morgan", second.input);
      let up = false;
      const taken: Call[] = [];
      net.answer = () => {
        if (!up) throw new TypeError("connection refused");
        taken.push(calls.at(-1)!);
        return answer(201);
      };
      service.onRaised(page(), "created");
      await time.advance(MIN);
      service.onDirectMessage(message("Lunch?"));
      await time.advance(2 * MIN);
      expect(taken).toHaveLength(0);
      expect(store.get(id)?.lastFailure).toBe("unreachable");

      up = true;
      await time.advance(MIN);
      for (const device of [phone, second]) {
        const titles = [];
        for (const call of taken)
          if (call.url === device.input.endpoint)
            titles.push((await decrypt(call.body, device)).title);
        expect(titles.sort()).toEqual(["Disk full", "Sam"]);
      }
      expect(store.get(id)?.lastFailure).toBeUndefined();
      await time.advance(LATER);
      expect(taken).toHaveLength(4);
    });

    it("wait for Retry-After when it is longer than the pause, and end when it goes past the 10 minutes", async () => {
      // From the first try to the second; null: there is none.
      const second = async (retryAfter?: string) => {
        const { calls, service, time, net } = await withPhone();
        net.answer = () =>
          calls.length > 1
            ? answer(201)
            : answer(429, retryAfter ? { "Retry-After": retryAfter } : {});
        service.onRaised(page(), "created");
        await time.advance(LATER);
        expect(calls.length).toBeLessThanOrEqual(2);
        return calls.length > 1 ? calls[1].at - calls[0].at : null;
      };
      const usual = await second();
      expect(usual).toBeGreaterThan(0);
      expect(await second("90")).toBe(90_000);
      expect(await second("1")).toBe(usual);
      expect(await second("601")).toBeNull();
      // Text that is no number of seconds counts as none.
      expect(await second("soon")).toBe(usual);
      expect(await second("-5")).toBe(usual);
    });

    // What happens between the first try and the second.
    type World = Awaited<ReturnType<typeof withPhone>>;
    const BETWEEN: {
      what: string;
      act: (w: World) => unknown;
      goesOn: boolean;
    }[] = [
      { what: "nothing", act: () => {}, goesOn: true },
      {
        what: "the member's sign-out",
        act: ({ store }) => store.removeMember("u-morgan"),
        goesOn: false,
      },
      {
        what: "a removal of the phone",
        act: ({ store, id }) => store.remove("u-morgan", id),
        goesOn: false,
      },
      {
        what: "another member who turns the phone on",
        act: ({ store, phone }) => store.upsert("u-other", phone.input),
        goesOn: false,
      },
      {
        what: "the end of the phone's address",
        act: ({ store, id }) => store.end(id),
        goesOn: false,
      },
      {
        what: "a pause of the member",
        act: ({ paused }) => paused.add("u-morgan"),
        goesOn: false,
      },
      {
        what: "the acknowledgment of the page",
        act: ({ service }) =>
          service.onTransitioned(page({ state: "acked" }), "acked"),
        goesOn: false,
      },
      {
        what: "the acknowledgment of another page",
        act: ({ service }) =>
          service.onTransitioned(
            page({ id: "1111222233334444", state: "acked" }),
            "acked",
          ),
        goesOn: true,
      },
      {
        what: "the stop of the office",
        act: ({ service }) => service.stop(),
        goesOn: false,
      },
    ];
    for (const { what, act, goesOn } of BETWEEN)
      it(`${goesOn ? "go on after" : "end with"} ${what}`, async () => {
        const world = await withPhone();
        const { calls, service, time, net } = world;
        net.answer = () => answer(503);
        service.onRaised(page(), "created");
        await time.advance(1);
        expect(calls).toHaveLength(1);
        await act(world);
        net.answer = () => answer(201);
        await time.advance(LATER);
        expect(calls).toHaveLength(goesOn ? 2 : 1);
      });

    it("use the phone's keys of now", async () => {
      const { calls, service, time, net, store, phone } = await withPhone();
      net.answer = () => answer(503);
      service.onRaised(page(), "created");
      await time.advance(1);
      const next = await phoneDevice(1);
      expect(next.input.endpoint).toBe(phone.input.endpoint);
      await store.upsert("u-morgan", next.input);
      net.answer = () => answer(201);
      await time.advance(LATER);
      expect(calls).toHaveLength(2);
      expect((await decrypt(calls[1].body, next)).title).toBe("Disk full");
    });

    it("of an older message end with a newer one of the same tag, and only those", async () => {
      const { calls, service, time, net, phone } = await withPhone();
      net.answer = () => answer(503);
      service.onDirectMessage(message("one"));
      service.onDirectMessage(message("other", "u-kim"));
      await time.advance(1);
      service.onDirectMessage(message("two"));
      await time.advance(1);
      expect(calls).toHaveLength(3);
      calls.length = 0;
      net.answer = () => answer(201);
      await time.advance(LATER);
      const bodies = [];
      for (const call of calls)
        bodies.push((await decrypt(call.body, phone)).body);
      expect(bodies.sort()).toEqual(["other", "two"]);
    });

    // The older request still runs when the newer one has its answer.
    const LATE: {
      what: string;
      newer: () => Response;
      older: () => Response;
      failure?: "rejected";
      ended?: boolean;
    }[] = [
      {
        what: "a failure does not hide the newer success",
        newer: () => answer(201),
        older: () => answer(503),
      },
      {
        what: "a success does not hide the newer failure",
        newer: () => answer(400),
        older: () => answer(201),
        failure: "rejected",
      },
      {
        what: "a dead address counts all the same",
        newer: () => answer(201),
        older: () => answer(410, DEAD),
        ended: true,
      },
    ];
    for (const { what, newer, older, failure, ended } of LATE)
      it(`with the late answer of an older message: ${what}`, async () => {
        const held = Promise.withResolvers<Response>();
        let n = 0;
        const { calls, service, time, store, id } = await withPhone({
          respond: () => (++n === 1 ? held.promise : newer()),
        });
        service.onDirectMessage(message("one"));
        await until(() => calls.length === 1);
        service.onDirectMessage(message("two"));
        await until(() => calls.length === 2);
        await settle();
        held.resolve(older());
        await service.flush();
        const [device] = store.listAll("u-morgan");
        expect(device.lastFailure).toBe(failure);
        expect(store.get(id) === null).toBe(ended === true);
        await time.advance(LATER);
        expect(calls).toHaveLength(2);
      });
  });

  it("the test notification has one try", async () => {
    const { calls, service, time, net, store, id } = await withPhone();
    net.answer = () => answer(503);
    expect(await service.sendTest("u-morgan", id)).toEqual({
      delivered: false,
      failure: "unreachable",
    });
    await time.advance(LATER);
    expect(calls).toHaveLength(1);

    net.answer = () => answer(410, DEAD);
    expect(await service.sendTest("u-morgan", id)).toEqual({
      delivered: false,
      failure: "gone",
    });
    expect(store.listAll("u-morgan")).toHaveLength(1);
    expect(await service.sendTest("u-morgan", id)).toBeNull();
    expect(calls).toHaveLength(2);
  });

  // server/ask-rings.ts waits for the answer: with none, that member's asks
  // never ring again.
  describe("a ring", () => {
    const ring: PushPayload = {
      title: "Merge it?",
      body: "Ops",
      tag: "ring:q1",
      url: "/inbox/asks/q1",
      renotify: true,
    };
    type World = Awaited<ReturnType<typeof withPhone>>;
    const start = (w: World, payload = ring) => {
      const state = { taken: null as boolean | null };
      void w.service.sendRing("u-morgan", payload).then((taken) => {
        state.taken = taken;
      });
      return state;
    };

    it("counts as taken when a later try arrives, and says nothing before, also when a browser failed", async () => {
      let up = false;
      const world = await withPhone({
        respond: (call) =>
          answer(up && call.url.includes("isomux") ? 201 : 503),
      });
      const { store, time, calls } = world;
      await store.upsert("u-morgan", (await browserDevice(1)).input);
      const sent = start(world);
      await time.advance(3 * MIN);
      expect(calls.length).toBeGreaterThan(2);
      expect(sent.taken).toBeNull();
      up = true;
      await time.advance(MIN);
      expect(sent.taken).toBe(true);
    });

    it("counts as taken with the first device, and the phone still gets it later", async () => {
      let up = false;
      const world = await withPhone({
        respond: (call) =>
          answer(up || !call.url.includes("isomux") ? 201 : 503),
      });
      const { store, time, calls, phone } = world;
      await store.upsert("u-morgan", (await browserDevice(1)).input);
      const sent = start(world);
      await time.advance(1);
      expect(sent.taken).toBe(true);
      up = true;
      calls.length = 0;
      await time.advance(LATER);
      expect(calls.map((c) => c.url)).toEqual([phone.input.endpoint]);
    });

    const ENDS: { what: string; act: (w: World) => unknown }[] = [
      {
        what: "the 10 minutes are over",
        act: ({ time }) => time.advance(LATER),
      },
      {
        what: "the relay refuses it",
        act: ({ net }) => (net.answer = () => answer(400)),
      },
      {
        what: "the phone's address is dead",
        act: ({ net }) => (net.answer = () => answer(410, DEAD)),
      },
      {
        what: "the member signs out",
        act: ({ store }) => store.removeMember("u-morgan"),
      },
      {
        what: "the member is paused",
        act: ({ paused }) => paused.add("u-morgan"),
      },
      {
        what: "a newer ring of the same ask goes out",
        act: (w) => start(w, { ...ring, title: "Merge it now?" }),
      },
      { what: "the office stops", act: ({ service }) => service.stop() },
      {
        what: "the store fails",
        act: ({ store }) => {
          const fail = () => {
            throw new Error("simulated");
          };
          Object.assign(store, { get: fail, list: fail, listAll: fail });
        },
      },
    ];
    for (const { what, act } of ENDS)
      it(`counts as not taken when ${what}`, async () => {
        const world = await withPhone();
        const { time, net } = world;
        net.answer = () => answer(503);
        const sent = start(world);
        await time.advance(1);
        expect(sent.taken).toBeNull();
        await act(world);
        // Before the 10 minutes are over by themselves.
        await time.advance(MIN);
        expect(sent.taken).toBe(false);
      });
  });
});
