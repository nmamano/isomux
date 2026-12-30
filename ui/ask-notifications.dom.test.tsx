// The page clears the rings of asks that are no longer open
// (ui/ask-notifications.ts, task e1479b89).
//
// Pins: only a ring's notification closes, and only one the caller's list is
// new enough to judge; WebKit refuses a close in the first 30 s, so a run
// that tried one runs once more, with the newest list; a browser with no
// notifications is no error.
//
// Seam: a fake service worker registration that refuses early closes, and
// fake timers.

import { afterEach, beforeEach, expect, it, jest } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { closeStaleRings, resetAskNotificationsForTests, RING_CLOSE_AGAIN_MS } =
  await import("./ask-notifications.ts");

const REFUSES_MS = 30_000;

interface Note {
  tag: string;
  data?: { at?: number };
  shownAt: number;
}
let notes: Note[] = [];
let reads = 0;
let list: () => Promise<unknown[]> = async () => [];

function show(tag: string, at = Date.now()) {
  notes.push({ tag, data: { at }, shownAt: at });
}
const tags = () => notes.map((n) => n.tag);

beforeEach(() => {
  jest.useFakeTimers();
  resetAskNotificationsForTests();
  notes = [];
  reads = 0;
  list = async () => {
    reads++;
    return notes.map((n) => ({
      tag: n.tag,
      data: n.data,
      close() {
        if (Date.now() - n.shownAt < REFUSES_MS) return;
        notes = notes.filter((o) => o !== n);
      },
    }));
  };
  const registration = { getNotifications: () => list() };
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: {
      ready: Promise.resolve(registration),
      getRegistration: async () => registration,
    },
  });
});
afterEach(() => {
  resetAskNotificationsForTests();
  jest.useRealTimers();
  delete (navigator as unknown as Record<string, unknown>).serviceWorker;
});

async function pass(ms: number) {
  jest.advanceTimersByTime(ms);
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

it("closes the rings of what is no longer open, and no other notification", async () => {
  const others = ["ask:q0:u1", "dm:u2", "turn-end:a1", ""];
  for (const tag of [...others, "ring:gone", "ring:q1", "ring:permission:p1"])
    show(tag);
  // One from a worker that did not note the time yet.
  notes.push({ tag: "ring:old", shownAt: 0 });
  await pass(60_000);
  await closeStaleRings(["q1", "permission:p1"], Date.now());
  expect(tags()).toEqual([...others, "ring:q1", "ring:permission:p1"]);
});

it("leaves a ring that is newer than the list: the page slept and does not know its ask", async () => {
  const listAt = Date.now();
  await pass(60_000);
  show("ring:new");
  await pass(60_000);
  await closeStaleRings([], listAt);
  expect(tags()).toEqual(["ring:new"]);
  await closeStaleRings([], Date.now());
  expect(tags()).toEqual([]);
});

it("tries a refused close once more, with the newest list", async () => {
  show("ring:q1");
  show("ring:q2");
  await pass(10_000);
  // The member answers q1 ten seconds after the ring.
  await closeStaleRings(["q2"], Date.now());
  expect(tags()).toEqual(["ring:q1", "ring:q2"]);
  await pass(1_000);
  await closeStaleRings([], Date.now());
  expect(tags()).toEqual(["ring:q1", "ring:q2"]);
  await pass(RING_CLOSE_AGAIN_MS);
  expect(tags()).toEqual([]);
});

it("plans no run when there was nothing to close, and no chain of runs", async () => {
  show("ring:q1");
  await pass(60_000);
  await closeStaleRings(["q1"], Date.now());
  await pass(10 * RING_CLOSE_AGAIN_MS);
  expect(reads).toBe(1);
  // A browser that never closes: one more run, and no third.
  show("ring:stuck", Date.now());
  notes.at(-1)!.shownAt = Infinity;
  await closeStaleRings(["q1"], Date.now());
  for (let i = 0; i < 5; i++) await pass(RING_CLOSE_AGAIN_MS);
  expect(reads).toBe(3);
  expect(tags()).toEqual(["ring:q1", "ring:stuck"]);
});

it("is no error in a browser with no notifications", async () => {
  list = async () => {
    throw new Error("not allowed");
  };
  await closeStaleRings([], Date.now());
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: {
      ready: new Promise(() => {}),
      getRegistration: async () => undefined,
    },
  });
  await closeStaleRings([], Date.now());
  delete (navigator as unknown as Record<string, unknown>).serviceWorker;
  await closeStaleRings([], Date.now());
});
