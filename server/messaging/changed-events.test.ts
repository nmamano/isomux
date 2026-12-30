// When an open Messages page is told to read again (task eea114cc): the first
// change at once, a burst as at most one event a second with one after it, and
// nothing once the server stops. Fake clock.

import { describe, expect, it } from "bun:test";
import {
  MESSAGES_CHANGED_MS,
  createMessagesChanged,
} from "./changed-events.ts";

function harness() {
  let now = 1_000_000;
  let timers: { at: number; fn: () => void }[] = [];
  const h = { sent: [] as [string, number][], throws: false };
  const events = createMessagesChanged({
    emit: (userId) => {
      if (h.throws) throw new Error("the socket is gone");
      h.sent.push([userId, now]);
    },
    clock: {
      now: () => now,
      setTimeout: (fn, ms) => {
        const timer = { at: now + ms, fn };
        timers.push(timer);
        return timer;
      },
      clearTimeout: (handle) => {
        timers = timers.filter((t) => t !== handle);
      },
    },
  });
  return {
    h,
    events,
    waiting: () => timers.length,
    advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const due = timers.filter((t) => t.at <= end);
        if (due.length === 0) break;
        const next = due.reduce((a, b) => (b.at < a.at ? b : a));
        timers = timers.filter((t) => t !== next);
        now = Math.max(now, next.at);
        next.fn();
      }
      now = end;
    },
    now: () => now,
  };
}

describe("messages_changed", () => {
  it("goes out at once, then at most once a second while the changes go on, and once more after the last", () => {
    const { h, events, advance, waiting, now } = harness();
    const start = now();
    events.changed("mia");
    expect(h.sent).toEqual([["mia", start]]);
    // Ten changes a second, for 3.05 seconds.
    let last = start;
    for (let i = 0; i < 30; i++) {
      advance(100);
      events.changed("mia");
      last = now();
    }
    advance(10 * MESSAGES_CHANGED_MS);
    const times = h.sent.map(([, at]) => at);
    for (let i = 1; i < times.length; i++)
      expect(times[i] - times[i - 1]).toBeGreaterThanOrEqual(
        MESSAGES_CHANGED_MS,
      );
    // No change is left untold, and none is told twice over.
    expect(times.at(-1)).toBeGreaterThanOrEqual(last);
    expect(times.length).toBeGreaterThanOrEqual(4);
    expect(times.length).toBeLessThanOrEqual(5);
    expect(waiting()).toBe(0);
    // Quiet again: the next one goes at once.
    events.changed("mia");
    expect(h.sent.at(-1)).toEqual(["mia", now()]);
  });

  it("one member's burst holds back no other member's event", () => {
    const { h, events, now } = harness();
    events.changed("mia");
    events.changed("mia");
    events.changed("ned");
    expect(h.sent).toEqual([
      ["mia", now()],
      ["ned", now()],
    ]);
  });

  it("an emit that throws reaches no caller and no timer, and the next event still goes", () => {
    const { h, events, advance } = harness();
    h.throws = true;
    events.changed("mia");
    events.changed("mia");
    advance(MESSAGES_CHANGED_MS);
    expect(h.sent).toEqual([]);
    h.throws = false;
    advance(10 * MESSAGES_CHANGED_MS);
    events.changed("mia");
    expect(h.sent).toHaveLength(1);
  });

  it("nothing goes out after the stop, neither what waited nor a later change", () => {
    const { h, events, advance, waiting } = harness();
    events.changed("mia");
    events.changed("mia");
    expect(waiting()).toBe(1);
    events.stop();
    expect(waiting()).toBe(0);
    events.changed("ned");
    advance(10 * MESSAGES_CHANGED_MS);
    expect(h.sent.map(([userId]) => userId)).toEqual(["mia"]);
  });
});
