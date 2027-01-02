// Web Push delivery (server/web-push-delivery.ts).
//
// Pins: a new page goes to every device of the target member, encrypted for
// each device (decrypted here with the device's private key) and signed with
// VAPID; every page goes, whatever the member's notification rooms (only the
// turn-end push follows them); an open page repeats on the member's interval and
// stops on ack; a resolve sends one replacing "Resolved" message; a boot
// arms repeats one interval out without sending; 404/410 drop the device,
// but not in its first minutes, and other failures stay on it. What rings is the
// member's choice, and where they are decides with it (task 04db1d0c). An
// answer while the member is at the office rings later, when they did not come
// back (task 6ecb3e7b): these tests run on the real server/presence.ts.
//
// Seam: injected fetch, clock and timers; the real store on a temp file.

import { describe, it, expect, afterEach, beforeEach } from "bun:test";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import {
  createWebPushDelivery,
  encodePayload,
  NEW_DEVICE_MS,
  TEST_WAITS_MS,
  type PushPayload,
  type WebPushDeliveryDeps,
  type WebPushDeliveryService,
} from "./web-push-delivery.ts";
import {
  createWebPushFilePersistence,
  createWebPushStore,
  type WebPushStore,
} from "./web-push-store.ts";
import { pagerLink } from "./pager-delivery.ts";
import type {
  AnswerRingMode,
  MessageRingMode,
} from "../shared/contract-shapes.ts";
import { translatorFor } from "../shared/i18n/translate.ts";
import { PAGE_PING_MS, SEEN_ACTIVE_MS } from "../shared/member-input.ts";
import * as presence from "./presence.ts";
import { browserDevice, decrypt } from "./test-support/web-push-receiver.ts";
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
    // Straight to this time, when no timer is due until then: no real wait.
    jump(at: number): boolean {
      if ([...timers.values()].some((v) => v.at <= at)) return false;
      t = at;
      return true;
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

// What the members chose and where they are (server/pager-settings.ts,
// server/presence.ts). A test changes it as it goes.
function memberNow() {
  const choices = {
    pages: true,
    answers: "every" as AnswerRingMode,
    messages: "every" as MessageRingMode,
  };
  return {
    choices,
    unreadable: false,
    choice<K extends keyof typeof choices>(key: K): (typeof choices)[K] {
      if (this.unreadable) throw new Error("the settings cannot be read");
      return choices[key];
    },
    // Members at the office, and "<member> <agent or member of the chat>".
    office: new Set<string>(),
    chats: new Set<string>(),
    // The last input, by member, or by "<member> <member of the chat>".
    used: new Map<string, number>(),
  };
}
type MemberNow = ReturnType<typeof memberNow>;

async function setup(
  opts: {
    status?: (url: string) => number | Promise<number>;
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
    // The iPhones (server/phone-notifications.ts).
    addToPhones?: WebPushDeliveryDeps["phones"]["add"];
    member?: MemberNow;
    // Instead of what `member` says.
    where?: Pick<
      WebPushDeliveryDeps,
      "atOffice" | "inChat" | "inCall" | "lastUse" | "lastChatUse"
    >;
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "web-push-delivery-"));
  dirs.push(dir);
  const time = fakeTime();
  const member = opts.member ?? memberNow();
  const store: WebPushStore = createWebPushStore(
    createWebPushFilePersistence(join(dir, "web-push.json")),
    () => time.now(),
  );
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
    phones: {
      add: opts.addToPhones ?? (() => false),
      test: () => Promise.resolve(null),
      flush: () => Promise.resolve(),
      stop: () => {},
    },
    ringWaits: () => true,
    pages: {
      list: () => [...pages.values()].map(pagerPageItem),
      get: (id) => {
        const entry = pages.get(id);
        return entry ? pagerPageItem(entry) : null;
      },
    },
    repeatMinutes: () => interval.minutes,
    pushRooms: (userId) => opts.pushRooms?.[userId] ?? null,
    pagesRing: () => member.choice("pages"),
    answerRings: () => member.choice("answers"),
    messageRings: () => member.choice("messages"),
    atOffice: (userId) => member.office.has(userId),
    inChat: (userId, chat) =>
      member.chats.has(
        `${userId} ${"agentId" in chat ? chat.agentId : chat.memberId}`,
      ),
    inCall: () => false,
    lastUse: (userId) => member.used.get(userId) ?? null,
    lastChatUse: (userId, memberId) =>
      member.used.get(`${userId} ${memberId}`) ?? null,
    ...opts.where,
    roomAudience: (roomId) => opts.audience?.[roomId] ?? [],
    isLobby: (roomId) => roomId === LOBBY_ROOM_ID,
    paused: (userId) => opts.paused?.has(userId) === true,
    notifRooms: (userId) =>
      Object.hasOwn(notifRooms, userId) ? notifRooms[userId] : null,
    translator: () => en,
    fetch: async (url, init) => {
      calls.push({
        url,
        headers: init.headers as Record<string, string>,
        body: init.body as Uint8Array<ArrayBuffer>,
      });
      const status = (await opts.status?.(url)) ?? 201;
      return new Response(null, { status });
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
  return { store, time, calls, pages, service, member };
}

describe("web push delivery: beside the iPhones", () => {
  it("reaches the browsers also when the phones' part fails", async () => {
    const { store, calls, service, time } = await setup({
      addToPhones: () => {
        throw new Error("the disk is full");
      },
    });
    const d1 = await browserDevice(1);
    await store.upsert("u-morgan", d1.input);
    service.onRaised(page(), "created");
    await time.advance(0);
    expect(calls.map(({ url }) => url)).toEqual([d1.input.endpoint]);
    const ring = {
      title: "Ask",
      body: "",
      tag: "ring",
      url: "/",
      renotify: true,
    };
    expect(await service.sendRing("u-morgan", ring)).toBe(true);
  });
});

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
      mayGet: () => true,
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

// ----- what rings (task 04db1d0c) -----

const HOUR = 60 * MIN;

describe("web push delivery: pages off", () => {
  it("sends no page, repeat or resolved message, and an open page goes on after it", async () => {
    const entry = page();
    const later = page({ id: "1111222233334444", title: "Later" });
    const closed = page({ id: "5555666677778888", title: "Closed" });
    const { store, calls, service, time, pages, member } = await setup({
      pages: [entry, closed],
    });
    const dev = await browserDevice(1);
    await store.upsert("u-morgan", dev.input);
    service.onRaised(entry, "created");
    service.onRaised(closed, "created");
    await time.advance(MIN);
    expect(calls).toHaveLength(2);

    member.choices.pages = false;
    service.rescheduleMember("u-morgan");
    pages.set(later.id, later);
    service.onRaised(later, "created");
    pages.set(closed.id, { ...closed, state: "resolved" });
    service.onTransitioned(pages.get(closed.id)!, "resolved");
    await time.advance(HOUR);
    expect(calls).toHaveLength(2);
    // A test and another kind still go.
    const [{ id }] = store.list("u-morgan");
    expect(await service.sendTest("u-morgan", id)).toEqual({ delivered: true });

    calls.length = 0;
    member.choices.pages = true;
    service.rescheduleMember("u-morgan");
    await time.advance(5 * MIN);
    const sent = await Promise.all(calls.map((c) => decrypt(c.body, dev)));
    expect(new Set(sent.map((p) => p.tag))).toEqual(
      new Set([entry.id, later.id]),
    );
  });
});

describe("web push delivery: an agent's answer", () => {
  // Morgan has one device and sees both rooms at Push. Her agents are in them.
  async function away(answers: AnswerRingMode, over: object = {}) {
    const ctx = await setup({
      pushRooms: { "u-morgan": ["room-a", "room-b"], "u-mia": ["room-a"] },
      audience: { "room-a": ["u-morgan", "u-mia"], "room-b": ["u-morgan"] },
      notifRooms: { "u-morgan": [], "u-mia": [] },
      ...over,
    });
    ctx.member.choices.answers = answers;
    const dev = await browserDevice(1);
    await ctx.store.upsert("u-morgan", dev.input);
    const answer = (id: string, roomId = "room-a", memberId = "u-morgan") =>
      ctx.service.onTurnEnd({ id, name: id, roomId, memberIds: [memberId] });
    return {
      ...ctx,
      dev,
      answer,
      // The agents whose answers rang since the last question.
      rang: async () => {
        await ctx.time.advance(0);
        const tags = await Promise.all(
          ctx.calls
            .splice(0)
            .filter((c) => c.url === dev.input.endpoint)
            .map(async (c) => (await decrypt(c.body, dev)).tag),
        );
        return tags.map((tag) => tag?.replace("turn-end:", "")).sort();
      },
    };
  }

  it("every: is silent in the chat that the member uses, and another agent's rings", async () => {
    const w = await away("every");
    w.member.chats.add("u-morgan a1");
    w.answer("a1");
    expect(await w.rang()).toEqual([]);
    w.answer("a2");
    expect(await w.rang()).toEqual(["a2"]);
  });

  it("every: each answer rings, also while the member uses another page", async () => {
    const w = await away("every");
    w.member.office.add("u-morgan");
    w.answer("a1");
    w.answer("a2", "room-b");
    w.answer("a1");
    expect(await w.rang()).toEqual(["a1", "a1", "a2"]);
  });

  it("once: of ten answers at the same moment one rings, and the next ones of any agent and room are silent", async () => {
    const w = await away("once");
    for (let n = 0; n < 10; n++) w.answer(`a${n}`);
    expect(await w.rang()).toEqual(["a0"]);
    await w.time.advance(HOUR);
    w.answer("b1", "room-b");
    w.answer("a0");
    expect(await w.rang()).toEqual([]);
  });

  it("once: silent at the office, and that is not the first", async () => {
    const w = await away("once");
    w.member.office.add("u-morgan");
    w.answer("a1");
    expect(await w.rang()).toEqual([]);
    w.member.office.clear();
    w.answer("a2");
    expect(await w.rang()).toEqual(["a2"]);
  });

  it("once: rings again only after a use that is newer than the ring", async () => {
    const w = await away("once");
    w.member.used.set("u-morgan", w.time.now() - 1);
    w.answer("a1");
    expect(await w.rang()).toEqual(["a1"]);
    await w.time.advance(MIN);
    // The use of before the ring ends nothing.
    w.answer("a2");
    expect(await w.rang()).toEqual([]);
    w.member.used.set("u-morgan", w.time.now());
    await w.time.advance(MIN);
    w.answer("a3");
    w.answer("a4");
    expect(await w.rang()).toEqual(["a3"]);
  });

  it("once: the silence ends 4 hours after the ring, also with more answers in it", async () => {
    const w = await away("once");
    w.answer("a1");
    expect(await w.rang()).toEqual(["a1"]);
    await w.time.advance(2 * HOUR);
    w.answer("a2");
    await w.time.advance(2 * HOUR - 1);
    w.answer("a3");
    expect(await w.rang()).toEqual([]);
    await w.time.advance(1);
    w.answer("a4");
    expect(await w.rang()).toEqual(["a4"]);
  });

  it("once: an answer that no device took silences nothing", async () => {
    let status = 503;
    const w = await away("once", { status: () => status });
    w.answer("a1");
    expect(await w.rang()).toEqual(["a1"]);
    status = 201;
    w.answer("a2");
    expect(await w.rang()).toEqual(["a2"]);
    w.answer("a3");
    expect(await w.rang()).toEqual([]);
  });

  it("once: each member has their own silence, and what does not ring for another reason is not the first", async () => {
    const w = await away("once");
    const mia = await browserDevice(2);
    await w.store.upsert("u-mia", mia.input);
    // A room that is not at Push for Mia.
    w.answer("b1", "room-b", "u-mia");
    w.answer("a1");
    await w.time.advance(0);
    w.answer("a2", "room-a", "u-mia");
    w.answer("a3", "room-a", "u-mia");
    await w.time.advance(0);
    expect(w.calls.map((c) => c.url)).toEqual([
      w.dev.input.endpoint,
      mia.input.endpoint,
    ]);
  });
});

// Task 6ecb3e7b: a member who walks away from an open page still counts as at
// the office for 5 minutes.
describe("web push delivery: an answer while the member is at the office", () => {
  beforeEach(() => presence._testClearPresence());

  // Morgan has one device, and both rooms at Push. Each page of theirs pings as
  // ui/ws.ts does, so the office hears of an input with the next ping.
  async function desk(
    opts: Parameters<typeof setup>[0] & { mode?: AnswerRingMode } = {},
  ) {
    const ctx = await setup({
      pushRooms: { "u-morgan": ["room-a", "room-b"], "u-mia": ["room-a"] },
      audience: {
        "room-a": ["u-morgan", "u-mia"],
        "room-b": ["u-morgan"],
      },
      where: presence,
      ...opts,
    });
    ctx.member.choices.answers = opts.mode ?? "once";
    const dev = await browserDevice(1);
    await ctx.store.upsert("u-morgan", dev.input);
    const { time } = ctx;
    const pages: { ping: () => void }[] = [];
    // The pings are out of step with the first input, as they can be.
    let nextPing = time.now() + 20_000;
    return {
      ...ctx,
      dev,
      // A page with an input right now.
      open(over: Partial<presence.PresenceState> = {}) {
        const connectionId = `c${pages.length}`;
        let input = time.now();
        const update = (more: Partial<presence.PresenceState>) =>
          presence.setPresence({
            connectionId,
            userId: "u-morgan",
            username: "Morgan",
            device: null,
            avatarColor: "#123456",
            avatarVariant: "classic",
            currentRoomId: "room-a",
            focusedAgentId: null,
            viewMode: "office",
            page: null,
            lastSeenAt: time.now(),
            lastInputAt: input,
            ...over,
            ...more,
          });
        update({});
        let sends = true;
        let visible = true;
        pages.push({
          ping() {
            if (!sends) return;
            presence.notePresenceActivity(connectionId, time.now());
            if (visible) presence.notePresenceInput(connectionId, input);
          },
        });
        return {
          input: () => (input = time.now()),
          hide() {
            visible = false;
            update({
              currentRoomId: null,
              focusedAgentId: null,
              lastInputAt: null,
            });
          },
          close() {
            sends = false;
            presence.removePresence(connectionId);
          },
          goSilent: () => (sends = false),
        };
      },
      async pass(ms: number) {
        const end = time.now() + ms;
        const to = async (at: number) => {
          if (!time.jump(at)) await time.advance(at - time.now());
        };
        await ctx.service.flush();
        while (nextPing <= end) {
          await to(nextPing);
          for (const p of pages) p.ping();
          nextPing += PAGE_PING_MS;
        }
        await to(end);
      },
      answer: (id: string, roomId = "room-a", memberIds = ["u-morgan"]) =>
        ctx.service.onTurnEnd({ id, name: id, roomId, memberIds }),
      // The agents whose answers rang since the last question, in order.
      async rang() {
        await ctx.service.flush();
        return Promise.all(
          ctx.calls
            .splice(0)
            .filter((c) => c.url === dev.input.endpoint)
            .map(async (c) =>
              (await decrypt(c.body, dev)).tag?.replace("turn-end:", ""),
            ),
        );
      },
    };
  }

  // After the last input: no ring yet, as the office may not have heard of a
  // newer one, and the time by which it rang.
  const SILENT_MS = SEEN_ACTIVE_MS + PAGE_PING_MS;
  const RUNG_MS = SEEN_ACTIVE_MS + MIN;
  const OWN_CHAT = { viewMode: "log", focusedAgentId: "a1" } as const;

  it.each([
    ["in that agent's own chat", OWN_CHAT],
    ["on another page", {}],
  ])(
    "%s: rings once when the 5 minutes end, on the iPhones too, and is the first",
    async (_where, view) => {
      const kept: (() => boolean)[] = [];
      const w = await desk({
        addToPhones: (_userId, item) => kept.push(item.waits) > 0,
      });
      w.open(view);
      await w.pass(10_000);
      w.answer("a1");
      await w.pass(SILENT_MS - 10_000);
      expect(await w.rang()).toEqual([]);
      await w.pass(RUNG_MS - SILENT_MS);
      expect(await w.rang()).toEqual(["a1"]);
      expect(kept.map((waits) => waits())).toEqual([true]);
      w.answer("a2");
      await w.pass(2 * RUNG_MS);
      expect(await w.rang()).toEqual([]);
    },
  );

  it.each([
    ["on the same page", 0, 15_000],
    ["on another page", 1, 15_000],
    // The office hears of it only after the 5 minutes, with a ping.
    ["at 4:56", 0, SEEN_ACTIVE_MS - 4_000],
  ])(
    "an input after the answer (%s) means no ring, and the next answer has its own",
    async (_which, page, at) => {
      const w = await desk();
      const pages = [w.open(OWN_CHAT), w.open()];
      await w.pass(10_000);
      w.answer("a1");
      await w.pass(at - 10_000);
      pages[page].input();
      await w.pass(RUNG_MS);
      expect(await w.rang()).toEqual([]);
      w.answer("a2");
      // Away by now, and nothing rang before it.
      expect(await w.rang()).toEqual(["a2"]);
    },
  );

  it("an input before the answer that the office hears of after it only moves the ring", async () => {
    const w = await desk();
    const laptop = w.open();
    // The ping at 20 s said nothing of this one.
    await w.pass(44_000);
    laptop.input();
    await w.pass(500);
    w.answer("a1");
    await w.pass(SILENT_MS - 500);
    expect(await w.rang()).toEqual([]);
    await w.pass(RUNG_MS - SILENT_MS);
    expect(await w.rang()).toEqual(["a1"]);
  });

  describe("several answers", () => {
    const losses = {
      "no access to its room": (rooms: World) =>
        (rooms.audience["room-b"] = []),
      "its room not at Push": (rooms: World) =>
        (rooms.pushRooms["u-morgan"] = ["room-a"]),
    };
    const world = () => ({
      pushRooms: { "u-morgan": ["room-a", "room-b"] } as Record<
        string,
        string[]
      >,
      audience: { "room-a": ["u-morgan"], "room-b": ["u-morgan"] } as Record<
        string,
        string[]
      >,
    });
    type World = ReturnType<typeof world>;

    it("ring once, the newest", async () => {
      const w = await desk();
      w.open();
      for (const id of ["a1", "a2", "a3"]) {
        await w.pass(5_000);
        w.answer(id, id === "a2" ? "room-b" : "room-a");
      }
      await w.pass(2 * RUNG_MS);
      expect(await w.rang()).toEqual(["a3"]);
    });

    it.each(Object.entries(losses))(
      "%s any more: the one before it rings",
      async (_loss, lose) => {
        const rooms = world();
        const w = await desk(rooms);
        w.open();
        await w.pass(5_000);
        w.answer("a1");
        await w.pass(5_000);
        w.answer("b1", "room-b");
        await w.pass(MIN);
        lose(rooms);
        await w.pass(RUNG_MS);
        expect(await w.rang()).toEqual(["a1"]);
      },
    );

    it("the one before it does not ring when the member was back after it", async () => {
      const rooms = world();
      const w = await desk(rooms);
      const laptop = w.open();
      await w.pass(5_000);
      w.answer("a1");
      await w.pass(5_000);
      laptop.input();
      await w.pass(5_000);
      w.answer("b1", "room-b");
      rooms.audience["room-b"] = [];
      await w.pass(RUNG_MS);
      expect(await w.rang()).toEqual([]);
      // Nothing rang, so the next answer is the first.
      w.answer("a2");
      expect(await w.rang()).toEqual(["a2"]);
    });
  });

  it.each(["hide", "close", "goSilent"] as const)(
    "the page is gone inside the 5 minutes (%s): the ring comes no sooner",
    async (gone) => {
      const w = await desk();
      const laptop = w.open(OWN_CHAT);
      await w.pass(10_000);
      w.answer("a1");
      await w.pass(MIN);
      laptop[gone]();
      await w.pass(SILENT_MS - MIN - 10_000);
      expect(await w.rang()).toEqual([]);
      await w.pass(RUNG_MS - SILENT_MS);
      expect(await w.rang()).toEqual(["a1"]);
    },
  );

  it("an answer on the page that is hidden now rings at once, and then the one that waited does not", async () => {
    const w = await desk();
    const laptop = w.open(OWN_CHAT);
    await w.pass(10_000);
    w.answer("a1");
    await w.pass(MIN);
    laptop.hide();
    w.answer("a2");
    expect(await w.rang()).toEqual(["a2"]);
    await w.pass(2 * RUNG_MS);
    expect(await w.rang()).toEqual([]);
  });

  it("an answer in a call with that agent never rings, another agent's does", async () => {
    const w = await desk();
    w.open({ ...OWN_CHAT, callAgentId: "a1" });
    await w.pass(5_000);
    w.answer("a2");
    await w.pass(5_000);
    w.answer("a1");
    await w.pass(RUNG_MS);
    expect(await w.rang()).toEqual(["a2"]);
  });

  it("every: nothing waits, and a change to it in between loses no ring", async () => {
    const every = await desk({ mode: "every" });
    every.open(OWN_CHAT);
    every.answer("a1");
    every.answer("a2");
    await every.pass(2 * RUNG_MS);
    expect(await every.rang()).toEqual(["a2"]);
    presence._testClearPresence();

    const w = await desk();
    w.open();
    w.answer("a1");
    await w.pass(MIN);
    w.member.choices.answers = "every";
    await w.pass(RUNG_MS);
    expect(await w.rang()).toEqual(["a1"]);
  });

  it("each member has their own wait", async () => {
    const w = await desk();
    const mia = await browserDevice(2);
    await w.store.upsert("u-mia", mia.input);
    const morgans = w.open();
    w.open({ userId: "u-mia", username: "Mia" });
    await w.pass(5_000);
    w.answer("a1", "room-a", ["u-morgan", "u-mia"]);
    await w.pass(5_000);
    morgans.input();
    await w.pass(RUNG_MS);
    expect(w.calls.map((c) => c.url)).toEqual([mia.input.endpoint]);
  });

  it("a later ring that no device took silences nothing", async () => {
    let status = 503;
    const w = await desk({ status: () => status });
    w.open();
    w.answer("a1");
    await w.pass(RUNG_MS);
    expect(await w.rang()).toEqual(["a1"]);
    status = 201;
    w.answer("a2");
    expect(await w.rang()).toEqual(["a2"]);
  });

  // A throw in a timer ends the server.
  it("a failure when the wait ends stays in it, and the next answer rings", async () => {
    let broken = false;
    const w = await desk({
      audience: {
        get "room-a"() {
          if (broken) throw new Error("the rooms cannot be read");
          return ["u-morgan"];
        },
      },
    });
    const laptop = w.open();
    w.answer("a1");
    await w.pass(MIN);
    expect(w.time.pending()).toBe(1);
    broken = true;
    await w.pass(RUNG_MS);
    expect(w.time.pending()).toBe(0);
    broken = false;
    // The next one waits again.
    laptop.input();
    await w.pass(MIN);
    w.answer("a2");
    await w.pass(RUNG_MS);
    expect(await w.rang()).toEqual(["a2"]);
  });

  it("the stop of the office ends the wait", async () => {
    const w = await desk();
    w.open();
    w.answer("a1");
    await w.pass(MIN);
    expect(w.time.pending()).toBe(1);
    w.service.stop();
    expect(w.time.pending()).toBe(0);
  });
});

describe("web push delivery: a 1:1 message by the member's choice", () => {
  async function inbox(messages: MessageRingMode, over: object = {}) {
    const ctx = await setup(over);
    ctx.member.choices.messages = messages;
    const dev = await browserDevice(1);
    await ctx.store.upsert("u-morgan", dev.input);
    return {
      ...ctx,
      from: (senderId: string) =>
        ctx.service.onDirectMessage({
          recipientId: "u-morgan",
          senderId,
          title: senderId,
          preview: "hi",
          mayGet: () => true,
        }),
      rang: async () => {
        await ctx.time.advance(0);
        const all = await Promise.all(
          ctx.calls.splice(0).map((c) => decrypt(c.body, dev)),
        );
        // The sends run side by side.
        return all.map((p) => p.title).sort();
      },
    };
  }

  it("every: also in the chat that the recipient uses, as before", async () => {
    const w = await inbox("every");
    w.member.chats.add("u-morgan mia");
    w.from("mia");
    w.from("mia");
    expect(await w.rang()).toEqual(["mia", "mia"]);
  });

  it("off: none rings", async () => {
    const w = await inbox("off");
    w.from("mia");
    w.from("pau");
    expect(await w.rang()).toEqual([]);
    // The same message rings with another choice: nothing else held it.
    w.member.choices.messages = "every";
    w.from("mia");
    expect(await w.rang()).toEqual(["mia"]);
  });

  it("once: the first of each sender rings; the next after a use of that chat, or 4 hours after the ring", async () => {
    const w = await inbox("once");
    w.from("mia");
    w.from("mia");
    w.from("pau");
    w.from("pau");
    expect(await w.rang()).toEqual(["mia", "pau"]);
    await w.time.advance(MIN);
    // At the office, and in Pau's chat: that says nothing of Mia's.
    w.member.office.add("u-morgan");
    w.member.used.set("u-morgan", w.time.now());
    w.member.used.set("u-morgan pau", w.time.now());
    await w.time.advance(MIN);
    w.from("mia");
    w.from("pau");
    expect(await w.rang()).toEqual(["pau"]);
    await w.time.advance(4 * HOUR - 2 * MIN - 1);
    w.from("mia");
    expect(await w.rang()).toEqual([]);
    await w.time.advance(1);
    w.from("mia");
    expect(await w.rang()).toEqual(["mia"]);
  });

  it("once: silent in the chat that the recipient uses, and that is not the first", async () => {
    const w = await inbox("once");
    w.member.chats.add("u-morgan mia");
    w.from("mia");
    w.from("pau");
    expect(await w.rang()).toEqual(["pau"]);
    w.member.chats.clear();
    w.from("mia");
    expect(await w.rang()).toEqual(["mia"]);
  });

  it("once: a message that no device took silences nothing", async () => {
    let status = 503;
    const w = await inbox("once", { status: () => status });
    w.from("mia");
    expect(await w.rang()).toEqual(["mia"]);
    status = 201;
    w.from("mia");
    w.from("mia");
    expect(await w.rang()).toEqual(["mia"]);
  });
});

describe("web push delivery: what rings, at the edges", () => {
  const kinds = {
    page: (w: World) => {
      w.pages.set(page().id, page());
      w.service.onRaised(page(), "created");
    },
    answer: (w: World) =>
      w.service.onTurnEnd({
        id: "a1",
        name: "Bot",
        roomId: "room-a",
        memberIds: ["u-morgan"],
      }),
    message: (w: World) =>
      w.service.onDirectMessage({
        recipientId: "u-morgan",
        senderId: "mia",
        title: "Mia",
        preview: "hi",
        mayGet: () => true,
      }),
  };
  type World = Awaited<ReturnType<typeof setup>>;
  const ROOMS = { "u-morgan": ["room-a"] };
  const opts = () => ({
    pushRooms: { ...ROOMS } as Record<string, string[]>,
    audience: { "room-a": ["u-morgan"] },
  });

  it("every kind rings when the member's choice cannot be read", async () => {
    for (const [kind, send] of Object.entries(kinds)) {
      const w = await setup(opts());
      await w.store.upsert("u-morgan", (await browserDevice(1)).input);
      w.member.unreadable = true;
      send(w);
      await w.time.advance(0);
      expect([kind, w.calls.length]).toEqual([kind, 1]);
    }
  });

  // An iPhone fetches an item later, and asks again if it still waits.
  it("what an iPhone has not fetched yet waits no more once its kind is off", async () => {
    const o = opts();
    const turnOff: Record<string, (w: World) => void> = {
      page: ({ member }) => (member.choices.pages = false),
      answer: () => (o.pushRooms["u-morgan"] = []),
      message: ({ member }) => (member.choices.messages = "off"),
    };
    for (const [kind, send] of Object.entries(kinds)) {
      o.pushRooms["u-morgan"] = ["room-a"];
      const kept: (() => boolean)[] = [];
      const w = await setup({
        ...o,
        addToPhones: (_userId, item) => kept.push(item.waits) > 0,
      });
      // The phones get their items beside a browser.
      await w.store.upsert("u-morgan", (await browserDevice(1)).input);
      send(w);
      await w.time.advance(0);
      expect([kind, kept.map((waits) => waits())]).toEqual([kind, [true]]);
      turnOff[kind](w);
      expect([kind, kept.map((waits) => waits())]).toEqual([kind, [false]]);
    }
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
    await time.advance(NEW_DEVICE_MS);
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

// Google can answer 404 or 410 for the first seconds of a new address, and take
// it after that.
describe("web push delivery: a device that was turned on a moment ago", () => {
  // One device of one member. push.answer: what the push service says from now
  // on; a promise is an answer that is on its way. push.next: its next answers
  // before that.
  async function fresh() {
    const push = {
      answer: 410 as number | Promise<number>,
      next: [] as number[],
    };
    const paused = new Set<string>();
    const ctx = await setup({
      status: () => push.next.shift() ?? push.answer,
      paused,
    });
    const dev = await browserDevice(1);
    const { id } = await ctx.store.upsert("u-morgan", dev.input);
    return {
      ...ctx,
      push,
      paused,
      dev,
      id,
      chat: async () => {
        ctx.service.onDirectMessage({
          recipientId: "u-morgan",
          senderId: "u-mia",
          title: "Mia",
          preview: "hi",
          mayGet: () => true,
        });
        await ctx.time.advance(0);
      },
      // "waits" until the answer is there.
      test: () => {
        const box = { now: "waits" as unknown };
        const work = ctx.service.sendTest("u-morgan", id);
        void work.then((answer) => (box.now = answer));
        return box;
      },
      // Once the push service has got this many messages in all, and the
      // answers that are there are read.
      got: async (count: number) => {
        while (ctx.calls.length < count) await settle();
        await settle();
      },
    };
  }
  const NOT_SENT = { delivered: false, failure: "unreachable" };

  it.each([[404], [410]])(
    "stays when the push service says %p, until it is older",
    async (status) => {
      const { push, chat, store, id, time, calls, service } = await fresh();
      push.answer = status;
      await time.advance(NEW_DEVICE_MS - 1);
      await chat();
      expect(store.get(id)?.lastFailure).toBe("unreachable");
      const ring = { title: "Ring", body: "", url: "/", renotify: true };
      expect(await service.sendRing("u-morgan", ring)).toBe(false);
      // Only a test tries again.
      expect(time.pending()).toBe(0);
      expect(calls.length).toBe(2);

      push.next = [201];
      await chat();
      expect(store.get(id)).not.toBeNull();
      expect(store.get(id)!.lastFailure).toBeUndefined();

      await time.advance(1);
      await chat();
      expect(store.get(id)).toBeNull();
    },
  );

  it.each([[401], [403]])("goes at once at a %p", async (status) => {
    const { push, store, id, test, got } = await fresh();
    push.answer = status;
    const answer = test();
    await got(1);
    expect(answer.now).toEqual({ delivered: false, failure: "gone" });
    expect(store.get(id)).toBeNull();
  });

  it("gets a test again after each wait, until it takes one or the tries end", async () => {
    for (let refusals = 0; refusals <= TEST_WAITS_MS.length + 1; refusals++) {
      const { push, store, id, test, got, time, calls } = await fresh();
      push.next = Array(refusals).fill(410);
      push.answer = 201;
      const answer = test();
      const tries = Math.min(refusals, TEST_WAITS_MS.length);
      for (const [n, ms] of TEST_WAITS_MS.slice(0, tries).entries()) {
        await got(n + 1);
        expect([refusals, n, answer.now]).toEqual([refusals, n, "waits"]);
        await time.advance(ms - 1);
        expect([refusals, calls.length]).toEqual([refusals, n + 1]);
        await time.advance(1);
      }
      await got(tries + 1);
      const taken = refusals <= TEST_WAITS_MS.length;
      expect([refusals, answer.now]).toEqual([
        refusals,
        taken ? { delivered: true } : NOT_SENT,
      ]);
      expect(calls.length).toBe(tries + 1);
      expect(time.pending()).toBe(0);
      const kept = store.get(id);
      expect(kept).not.toBeNull();
      expect(kept!.lastFailure).toBe(taken ? undefined : "unreachable");
    }
  });

  it("gets a test only once more when that one fails in another way, or finds it older", async () => {
    const down = await fresh();
    down.push.next = [410, 503];
    const first = down.test();
    await down.got(1);
    await down.time.advance(TEST_WAITS_MS[0]);
    await down.got(2);
    expect(first.now).toEqual(NOT_SENT);
    expect(down.time.pending()).toBe(0);

    const older = await fresh();
    await older.time.advance(NEW_DEVICE_MS - 1);
    const second = older.test();
    await older.got(1);
    expect(second.now).toBe("waits");
    await older.time.advance(TEST_WAITS_MS[0]);
    await older.got(2);
    expect(second.now).toEqual({ delivered: false, failure: "gone" });
    expect(older.store.get(older.id)).toBeNull();
    expect(older.time.pending()).toBe(0);
  });

  it("gets no other try of a test once it is off, paused, another member's or has new keys", async () => {
    type Fresh = Awaited<ReturnType<typeof fresh>>;
    const ends: Record<string, (d: Fresh) => unknown> = {
      off: ({ store, id }) => store.remove("u-morgan", id),
      paused: ({ paused }) => paused.add("u-morgan"),
      "new keys": async ({ store, dev }) => {
        const { endpoint } = dev.input;
        const { input } = await browserDevice(2);
        return store.upsert("u-morgan", { ...input, endpoint });
      },
      "another member": ({ store, dev }) => store.upsert("u-other", dev.input),
    };
    for (const [how, end] of Object.entries(ends)) {
      const d = await fresh();
      const answer = d.test();
      await d.got(1);
      await end(d);
      d.push.answer = 201;
      await d.time.advance(TEST_WAITS_MS[0]);
      await settle();
      expect([how, answer.now]).toEqual([how, null]);
      expect([how, d.calls.length]).toEqual([how, 1]);
      expect([how, d.time.pending()]).toEqual([how, 0]);
    }
  });

  it("the end of the office answers a test, in a wait and in a send", async () => {
    const waits = await fresh();
    const first = waits.test();
    await waits.got(1);
    waits.service.stop();
    await settle();
    expect(first.now).toEqual(NOT_SENT);
    expect(waits.time.pending()).toBe(0);
    expect(waits.calls.length).toBe(1);

    const sends = await fresh();
    const late = Promise.withResolvers<number>();
    sends.push.answer = late.promise;
    const second = sends.test();
    await sends.got(1);
    sends.service.stop();
    late.resolve(410);
    await settle();
    expect(second.now).toEqual(NOT_SENT);
    expect(sends.time.pending()).toBe(0);
  });

  it("an answer that comes late says nothing about the member who has it now", async () => {
    for (const status of [410, 503]) {
      const { push, store, id, dev, test, got, time } = await fresh();
      await time.advance(NEW_DEVICE_MS);
      const late = Promise.withResolvers<number>();
      push.answer = late.promise;
      test();
      await got(1);
      await store.upsert("u-other", dev.input);
      late.resolve(status);
      await settle();
      const now = store.get(id);
      expect([status, now?.userId, now?.lastFailure]).toEqual([
        status,
        "u-other",
        undefined,
      ]);
    }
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
          mayGet: () => true,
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
