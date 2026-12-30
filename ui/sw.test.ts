// The service worker's push handler (ui/sw.js): a ring of an ask closes the
// rings that are no longer open (task e1479b89).
//
// Pins: only notifications with a ring's tag are closed, and only when the
// push lists the open ones; the new notification shows first and shows
// whatever the clearing does, because Safari drops a subscription whose
// pushes show nothing; each notification carries when it was shown.
//
// Seam: the worker's own source, run with a fake global scope.

import { expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const SOURCE = readFileSync(join(import.meta.dir, "sw.js"), "utf-8");

interface Shown {
  tag: string;
  data: { url?: unknown; at?: unknown };
  close(): void;
}

function worker(
  opts: { list?: () => Promise<Shown[]>; refuseClose?: boolean } = {},
) {
  const events: string[] = [];
  let shown: Shown[] = [];
  const add = (tag: string, data: Shown["data"] = {}) => {
    const note: Shown = {
      tag,
      data,
      close() {
        events.push(`close ${tag}`);
        if (opts.refuseClose) throw new Error("refused");
        shown = shown.filter((n) => n !== note);
      },
    };
    shown.push(note);
  };
  const handlers = new Map<string, (event: unknown) => void>();
  const self = {
    addEventListener: (type: string, fn: (event: unknown) => void) =>
      handlers.set(type, fn),
    location: { origin: "https://office.example.com" },
    skipWaiting: async () => {},
    clients: { claim: async () => {}, matchAll: async () => [] },
    registration: {
      showNotification: async (
        title: string,
        options: { tag?: string; data: Shown["data"] },
      ) => {
        events.push(`show ${title}`);
        add(options.tag ?? "", options.data);
      },
      getNotifications: opts.list ?? (async () => [...shown]),
    },
  };
  // No recording flag: an unreadable store reads as off.
  new Function("self", "indexedDB", SOURCE)(self, {
    open() {
      throw new Error("no store");
    },
  });
  return {
    add,
    events,
    tags: () => shown.map((n) => n.tag),
    last: () => shown.at(-1)!,
    async push(payload: Record<string, unknown>) {
      let work: Promise<unknown> = Promise.resolve();
      handlers.get("push")!({
        data: { json: () => payload },
        waitUntil: (p: Promise<unknown>) => (work = p),
      });
      await work;
    },
  };
}

const ring = (id: string, open?: unknown) => ({
  title: `Ask ${id}`,
  body: "Ops",
  tag: `ring:${id}`,
  url: `/inbox/asks/${id}`,
  renotify: true,
  ...(open === undefined ? {} : { open }),
});
const OTHERS = ["ask:q0:u1", "dm:u2", "turn-end:a1", ""];

it("a ring closes the rings that are not open any more, and nothing else", async () => {
  const w = worker();
  for (const tag of [...OTHERS, "ring:gone", "ring:open"]) w.add(tag);
  const before = Date.now();
  await w.push(ring("new", ["ring:open", "ring:new"]));
  expect(w.tags()).toEqual([...OTHERS, "ring:open", "ring:new"]);
  // The new one shows first.
  expect(w.events).toEqual(["show Ask new", "close ring:gone"]);
  const { data } = w.last();
  expect(data.url).toBe("/inbox/asks/new");
  expect(data.at).toBeGreaterThanOrEqual(before);
  expect(data.at).toBeLessThanOrEqual(Date.now());
});

it("a push with no list of open rings closes nothing", async () => {
  for (const open of [undefined, null, "ring:new"]) {
    const w = worker();
    w.add("ring:old");
    await w.push(ring("new", open));
    expect(w.tags()).toEqual(["ring:old", "ring:new"]);
  }
});

it("the new notification shows, and the push ends well, when the clearing fails", async () => {
  const noList = worker({
    list: async () => {
      throw new Error("no list");
    },
  });
  await noList.push(ring("new", ["ring:new"]));
  expect(noList.tags()).toEqual(["ring:new"]);

  // One refused close does not keep the next one from its try.
  const refused = worker({ refuseClose: true });
  refused.add("ring:one");
  refused.add("ring:two");
  await refused.push(ring("new", ["ring:new"]));
  expect(refused.events).toEqual([
    "show Ask new",
    "close ring:one",
    "close ring:two",
  ]);
});
