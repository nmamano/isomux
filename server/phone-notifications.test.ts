// Notifications for the iPhone app (server/phone-notifications.ts): what the
// phone hears when it asks, and when the office has our server wake it.
//
// Seam: injected fetch (our server), clock and timers; the real store on a temp
// file.

import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PushPayload } from "./web-push-delivery.ts";
import {
  createPhoneNotifications,
  WAKE_URL,
  type PhoneItem,
  type PhoneNotificationsService,
} from "./phone-notifications.ts";
import {
  createWebPushFilePersistence,
  createWebPushStore,
} from "./web-push-store.ts";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const dirs: string[] = [];
const services: PhoneNotificationsService[] = [];
afterEach(() => {
  for (const one of services.splice(0)) one.stop();
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

const hash = (letter: string) => letter.repeat(43);
const address = (letter = "A") => `1.${letter.repeat(279)}`;

const wake = (status: number, word: string | null, retryAfter?: number) =>
  new Response(null, {
    status,
    headers: {
      ...(word ? { "isomux-wake": word } : {}),
      ...(retryAfter ? { "retry-after": String(retryAfter) } : {}),
    },
  });

async function setUp() {
  const dir = mkdtempSync(join(tmpdir(), "phone-notifications-"));
  dirs.push(dir);
  let now = 1_798_700_000_000;
  const start = now;
  let seq = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const store = createWebPushStore(
    createWebPushFilePersistence(join(dir, "web-push.json")),
    () => now,
  );
  const office = {
    store,
    // Sessions that ended.
    over: new Set<string>(),
    // Sessions that get nothing just now.
    held: new Set<string>(),
    /** Minutes since the start at which our server was asked. */
    wakes: [] as number[],
    requests: [] as { url: string; init: RequestInit }[],
    answer: (): Response | Promise<Response> => wake(202, "taken"),
    phones: null as unknown as PhoneNotificationsService,
    async go(ms: number) {
      const end = now + ms;
      for (;;) {
        await office.phones.flush();
        const next = [...timers.entries()]
          .filter(([, { at }]) => at <= end)
          .sort(([, a], [, b]) => a.at - b.at)[0];
        if (!next) break;
        timers.delete(next[0]);
        now = Math.max(now, next[1].at);
        next[1].fn();
      }
      now = end;
      await office.phones.flush();
    },
    add(
      over: Partial<PushPayload> & { userId?: string } = {},
      item: Partial<PhoneItem> = {},
    ) {
      const { userId = "ana", ...payload } = over;
      return office.phones.add(userId, {
        payload: { title: "T", body: "", url: "/", renotify: true, ...payload },
        waits: () => true,
        ...item,
      });
    },
    async phone(session = "s1", userId = "ana", letter = "a") {
      const { id } = await store.savePhone(userId, session, {
        secretHash: hash(letter),
        address: address(),
        label: "iPhone",
      });
      return {
        id,
        /** The phone asks; with "shows" it also says that it has it all. */
        asks: (have: string[] = []) => office.phones.news(id, have, false),
        has: (ids: string[]) => office.phones.news(id, ids, true),
        shows() {
          const news = office.phones.news(id, [], false);
          const ids = [...news.items.map((one) => one.id), ...news.more];
          office.phones.news(id, ids, true);
          return news;
        },
      };
    },
  };
  office.phones = createPhoneNotifications({
    store,
    isOver: ({ sessionIdHash }) => office.over.has(sessionIdHash),
    isHeld: ({ sessionIdHash }) => office.held.has(sessionIdHash),
    fetch: async (url, init) => {
      office.wakes.push((now - start) / MIN);
      office.requests.push({ url, init });
      return office.answer();
    },
    now: () => now,
    scheduler: {
      setTimeout(fn, ms) {
        timers.set(++seq, { at: now + ms, fn });
        return seq;
      },
      clearTimeout: (handle) => void timers.delete(handle as number),
    },
  });
  services.push(office.phones);
  return office;
}

const titles = (news: { items: { title: string }[] }) =>
  news.items.map(({ title }) => title);

describe("what the phone hears", () => {
  it("keeps an item until the phone says that it has it", async () => {
    const office = await setUp();
    expect(office.add()).toBe(false);
    const phone = await office.phone();
    expect(
      office.add({
        title: "One",
        body: "B",
        tag: "t1",
        url: "/x",
        renotify: false,
      }),
    ).toBe(true);
    office.add({ title: "Other member", userId: "ben" });
    const first = phone.asks();
    expect(first).toEqual({
      items: [
        {
          id: expect.any(String),
          tag: "t1",
          title: "One",
          body: "B",
          url: "/x",
          sound: false,
        },
      ],
      more: [],
      gone: [],
    } as never);
    // iOS can stop the phone between the answer and the line.
    expect(phone.asks()).toEqual(first);
    office.add({ title: "Two" });
    // Two came after the answer, so "I have it" does not cover it.
    phone.has([first.items[0].id]);
    expect(titles(phone.asks(["not-ours", ""]))).toEqual(["Two"]);
  });

  it("gives the newest of one tag, once more after the phone showed the one before", async () => {
    const office = await setUp();
    const phone = await office.phone();
    office.add({ title: "Old", tag: "t" });
    office.add({ title: "New", tag: "t" });
    expect(titles(phone.shows())).toEqual(["New"]);
    office.add({ title: "Newer", tag: "t" });
    expect(phone.shows()).toMatchObject({
      items: [{ title: "Newer" }],
      gone: [],
    });
    expect(titles(phone.asks())).toEqual([]);
  });

  it("drops what the member saw elsewhere, and takes its line from the phone", async () => {
    const office = await setUp();
    const phone = await office.phone();
    const open = new Set(["a", "b", "c"]);
    for (const tag of open)
      office.add({ title: tag, tag }, { waits: () => open.has(tag) });
    open.delete("a");
    expect(phone.shows()).toMatchObject({
      items: [{ title: "b" }, { title: "c" }],
      gone: [],
    });
    open.delete("b");
    expect(phone.asks()).toEqual({ items: [], more: [], gone: ["b"] });
  });

  it("says that a page is over only when its line can be on the phone", async () => {
    const office = await setUp();
    const phone = await office.phone();
    const end = (tag: string) =>
      office.add({ title: `${tag} is over`, tag }, { isEnd: true });
    office.add({ title: "never asked", tag: "a" });
    end("a");
    expect(titles(phone.asks())).toEqual([]);
    office.add({ title: "shown", tag: "b" });
    phone.shows();
    end("b");
    expect(titles(phone.shows())).toEqual(["b is over"]);
  });

  // The phone showed the line, and its word for it is still on its way or lost.
  it("does not leave a line on the phone when its page changed before the phone's word came", async () => {
    const office = await setUp();
    const phone = await office.phone();
    office.add({ title: "page", tag: "ended" });
    const isOpen = { again: true };
    const again = () =>
      office.add(
        { title: "page 2", tag: "again" },
        { waits: () => isOpen.again },
      );
    again();
    const ids = phone.asks().items.map(({ id }) => id);
    office.add({ title: "over", tag: "ended" }, { isEnd: true });
    again();
    phone.has(ids);
    isOpen.again = false;
    const { items, gone } = phone.asks();
    // Either way the old line goes: its end takes its place, or it is taken away.
    const handled = [...items.map(({ tag }) => tag), ...gone];
    expect(handled.sort()).toEqual(["again", "ended"]);
  });

  it("takes no line away for a late word about an older one with the same tag", async () => {
    const office = await setUp();
    const phone = await office.phone();
    let isOpen = true;
    office.add({ tag: "page" }, { waits: () => isOpen });
    const [older] = phone.asks().items;
    isOpen = false;
    office.add({ title: "Resolved", tag: "page" }, { isEnd: true });
    const [newer] = phone.asks().items;
    phone.has([newer.id]);
    phone.has([older.id]);
    expect(phone.asks().gone).toEqual([]);
  });

  it("keeps the texts of 20 items for a day, pages and rings first, and then their number", async () => {
    const office = await setUp();
    const phone = await office.phone();
    office.add({ title: "page" }, { isUrgent: true });
    for (let n = 1; n <= 21; n++) office.add({ title: `${n}` });
    const full = phone.asks();
    expect([titles(full).length, full.more.length]).toEqual([20, 2]);
    expect(titles(full).slice(0, 2)).toEqual(["page", "3"]);

    await office.go(DAY - 1);
    expect(phone.asks().items).toHaveLength(20);
    office.add({ title: "fresh" });
    await office.go(1);
    const old = phone.asks();
    expect([titles(old), old.more.length]).toEqual([["fresh"], 22]);
    // The phone counted some of them.
    phone.has(old.more.slice(0, 20));
    expect(phone.asks().more).toHaveLength(2);
    await office.go(30 * DAY);
    expect(phone.asks()).toEqual({ items: [], more: [], gone: [] });
  });

  // Else a store that fails for a moment loses the message for good.
  it("keeps an item whose question fails, and shows it when it is answered", async () => {
    const office = await setUp();
    const phone = await office.phone();
    let fails = true;
    const waits = () => {
      if (fails) throw new Error("not now");
      return true;
    };
    office.add({ title: "Asked later", tag: "t1" }, { waits });
    await office.go(0);
    // No wake-up for what nobody may see, but the office tries again.
    expect(office.wakes).toEqual([]);
    fails = false;
    await office.go(MIN);
    expect(office.wakes).toEqual([1]);
    fails = true;
    office.add({ title: "Fine" });
    const first = phone.shows();
    expect([titles(first), first.more, first.gone]).toEqual([["Fine"], [], []]);
    fails = false;
    expect(titles(phone.shows())).toEqual(["Asked later"]);
    // A line that stands does not go for it either.
    fails = true;
    expect(phone.asks().gone).toEqual([]);
  });

  it("gives another member on the same phone nothing of the one before", async () => {
    const office = await setUp();
    await office.phone("s1", "ana");
    office.add({ title: "For Ana" });
    office.over.add("s1");
    // The app gave the same secret again.
    const phone = await office.phone("s2", "ben");
    expect(phone.asks()).toEqual({ items: [], more: [], gone: [] });
    office.add({ title: "For Ben", userId: "ben" });
    expect(titles(phone.asks())).toEqual(["For Ben"]);
  });

  it("forgets a phone whose session is over, and only that one", async () => {
    const office = await setUp();
    const old = await office.phone("s1", "ana", "a");
    const other = await office.phone("s2", "ana", "b");
    office.over.add("s1");
    office.add({ title: "One" });
    await office.go(0);
    expect(office.store.phones("ana").map(({ id }) => id)).toEqual([other.id]);
    expect(office.store.phone(old.id)).toBeNull();
    expect(office.wakes).toEqual([0]);
  });
});

describe("the wake-ups", () => {
  it("tells our server the sealed address and nothing else", async () => {
    const office = await setUp();
    await office.phone();
    office.add({ title: "Secret", body: "text" });
    await office.go(0);
    const [{ url, init }] = office.requests;
    expect(url).toBe(WAKE_URL);
    expect(init).toMatchObject({
      method: "POST",
      body: address(),
      redirect: "error",
      headers: { "content-type": "text/plain", "user-agent": "isomux" },
    });
    expect(Object.keys(init.headers!)).toHaveLength(2);
  });

  it("wakes again after 1, 10 and 60 minutes and then every 6 hours, until the texts end", async () => {
    const office = await setUp();
    await office.phone();
    office.add();
    await office.go(2 * DAY);
    expect(office.wakes).toEqual([0, 1, 11, 71, 431, 791, 1151]);
  });

  it("stops when the phone has it, or when nothing waits any more", async () => {
    const office = await setUp();
    const phone = await office.phone();
    office.add();
    await office.go(0);
    phone.shows();
    await office.go(HOUR);
    expect(office.wakes).toEqual([0]);
    let isOpen = true;
    office.add({}, { waits: () => isOpen });
    await office.go(0);
    isOpen = false;
    await office.go(DAY);
    expect(office.wakes).toEqual([0, 60]);
  });

  it("wakes a phone once a minute at most", async () => {
    const office = await setUp();
    const phone = await office.phone();
    office.add();
    await office.go(10_000);
    office.add();
    expect(office.wakes).toEqual([0]);
    phone.shows();
    await office.go(10_000);
    // The phone asked, so this one needs its own, a minute after the last.
    office.add();
    await office.go(39_000);
    expect(office.wakes).toEqual([0]);
    await office.go(1_000);
    expect(office.wakes).toEqual([0, 1]);
  });

  // A phone that was off, or a wake-up that Apple dropped: nothing says so.
  it("wakes for a new item also when the phone never answered the last wake-up", async () => {
    for (const how of ["the item was over", "its text ended"]) {
      const office = await setUp();
      await office.phone();
      let isOpen = true;
      office.add({ title: "Old" }, { waits: () => isOpen });
      await office.go(0);
      if (how === "the item was over") isOpen = false;
      await office.go(3 * DAY);
      const before = office.wakes.length;
      expect(before).toBeGreaterThan(0);
      office.add({ title: "New" });
      await office.go(2 * MIN);
      expect([how, office.wakes.length > before]).toEqual([how, true]);
    }
  });

  // With the VPN off, the phone hears each wake-up and cannot ask: the office does
  // not know. A page of now must not wait for the next repeat, up to 6 hours away.
  it("wakes for a new item at once while an older one still waits", async () => {
    const office = await setUp();
    await office.phone();
    office.add({ title: "Old" });
    await office.go(90 * MIN);
    expect(office.wakes).toEqual([0, 1, 11, 71]);
    office.add({ title: "New" });
    await office.go(MIN);
    // And its own repeats.
    expect(office.wakes.slice(4)).toEqual([90, 91]);
  });

  it("wakes no phone after the end of its session", async () => {
    const office = await setUp();
    await office.phone();
    office.add();
    await office.go(0);
    office.over.add("s1");
    await office.go(DAY);
    expect(office.wakes).toEqual([0]);
  });

  it("wakes no phone while its member is paused, and wakes it after that", async () => {
    const office = await setUp();
    await office.phone();
    office.held.add("s1");
    office.add();
    await office.go(5 * MIN);
    expect(office.wakes).toEqual([]);
    office.held.clear();
    await office.go(10 * MIN);
    expect(office.wakes).toEqual([11]);
  });

  it("takes only the word of our server, and only 'dead' ends an address", async () => {
    for (const [name, answer, address, failure, next] of [
      ["taken", () => wake(202, "taken"), true, undefined, 1],
      ["dead", () => wake(410, "dead"), false, "unreachable", null],
      ["bad", () => wake(400, "bad"), true, "rejected", 1],
      ["later", () => wake(503, "later", 900), true, "unreachable", 15],
      ["soon", () => wake(429, "later", 5), true, "unreachable", 1],
      ["a page in between", () => wake(410, null), true, "unreachable", 1],
      ["its Retry-After", () => wake(503, null, 900), true, "unreachable", 1],
      [
        "another office's word",
        () => wake(200, "taken"),
        true,
        "unreachable",
        1,
      ],
      [
        "no answer",
        () => Promise.reject(new Error("x")),
        true,
        "unreachable",
        1,
      ],
    ] as const) {
      const office = await setUp();
      const phone = await office.phone();
      office.answer = answer;
      office.add({ title: "Kept" });
      await office.go(0);
      const row = office.store.phone(phone.id);
      expect({
        name,
        address: row?.address !== undefined,
        failure: row?.lastFailure,
      }).toEqual({ name, address, failure });
      await office.go(20 * MIN);
      expect([name, ...office.wakes.slice(1, 2)]).toEqual([
        name,
        ...(next === null ? [] : [next]),
      ]);
      // The phone can still ask by itself.
      expect([name, titles(phone.asks())]).toEqual([name, ["Kept"]]);
    }
  });

  it("keeps a new address that came while our server called the old one dead", async () => {
    const office = await setUp();
    const phone = await office.phone();
    let say = (_: Response) => {};
    office.answer = () => new Promise((done) => (say = done));
    office.add();
    const going = office.go(0);
    while (office.wakes.length === 0) await Bun.sleep(1);
    await office.store.savePhone("ana", "s1", {
      secretHash: hash("a"),
      address: address("B"),
      label: "iPhone",
    });
    say(wake(410, "dead"));
    await going;
    expect(office.store.phone(phone.id)?.address).toBe(address("B"));
  });
});

describe("a test from the settings", () => {
  const TEST = { title: "Test", body: "", url: "/", renotify: true };
  it("wakes at once and says how it went, only for the member's own phone", async () => {
    const office = await setUp();
    const phone = await office.phone();
    office.add({ title: "One" });
    await office.go(1_000);
    expect(await office.phones.test("ana", phone.id, TEST)).toEqual({
      delivered: true,
    });
    expect(office.wakes).toHaveLength(2);
    expect(titles(phone.asks())).toEqual(["One", "Test"]);
    office.answer = () => wake(400, "bad");
    expect(await office.phones.test("ana", phone.id, TEST)).toEqual({
      delivered: false,
      failure: "rejected",
    });
    expect(await office.phones.test("ben", phone.id, TEST)).toBeNull();
    expect(await office.phones.test("ana", "nobody", TEST)).toBeNull();
    office.answer = () => wake(410, "dead");
    await office.phones.test("ana", phone.id, TEST);
    const { length } = office.wakes;
    expect(await office.phones.test("ana", phone.id, TEST)).toEqual({
      delivered: false,
      failure: "unreachable",
    });
    expect(office.wakes).toHaveLength(length);
  });
});
