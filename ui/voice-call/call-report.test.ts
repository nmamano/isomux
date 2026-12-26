// How the events of a call reach the server log (task cfa90da8). Which events
// there are is call-hearing.test.ts.

import { expect, it } from "bun:test";
import {
  MAX_CALL_REPORT_EVENTS,
  type CallReportEvent,
} from "../../shared/voice.ts";
import { REPORT_EVERY_MS, callReporter } from "./call-report.ts";

type Post = { events: CallReportEvent[]; last: boolean };

// Each post waits for its answer: ok() or fail().
function setup(post?: () => Promise<void>) {
  let now = 700_000;
  const posts: (Post & { ok(): Promise<void>; fail(): Promise<void> })[] = [];
  const reporter = callReporter({
    now: () => now,
    post: (events, last) => {
      const { promise, resolve, reject } = Promise.withResolvers<void>();
      const settle = async () => {
        for (let i = 0; i < 10; i++) await Promise.resolve();
      };
      posts.push({
        events: structuredClone(events),
        last,
        ok: () => (resolve(), settle()),
        fail: () => (reject(new Error("offline")), settle()),
      });
      return post?.() ?? promise;
    },
  });
  return {
    reporter,
    posts,
    names: () => posts.map(({ events }) => events.map(({ name }) => name)),
    pass(ms: number) {
      for (let t = 0; t < ms; t += 100) {
        now += 100;
        reporter.tick();
      }
    },
  };
}

it("goes every few seconds with the seconds since the start, and not at all when nothing happened", async () => {
  const { reporter, posts, pass } = setup();
  reporter.note({ name: "start" });
  pass(1_500);
  reporter.note({ name: "hold", reason: "sound" });
  expect(posts).toHaveLength(0);
  pass(REPORT_EVERY_MS);
  expect(posts).toHaveLength(1);
  const [{ events, last }] = posts;
  expect(last).toBe(false);
  expect(events).toMatchObject([
    { name: "start" },
    { name: "hold", reason: "sound" },
  ]);
  expect(events[0].at).toBeCloseTo(0, 1);
  expect(events[1].at).toBeCloseTo(1.5, 1);
  await posts[0].ok();
  pass(4 * REPORT_EVERY_MS);
  expect(posts).toHaveLength(1);
});

// A bad connection is when the log is needed.
it("keeps the events of a post that failed, in order, for the next one", async () => {
  const { reporter, posts, names, pass } = setup();
  reporter.note({ name: "live" });
  pass(REPORT_EVERY_MS);
  reporter.note({ name: "turn" });
  // The first one has no answer yet: nothing goes twice.
  pass(REPORT_EVERY_MS);
  expect(
    names()
      .flat()
      .filter((name) => name === "live"),
  ).toHaveLength(1);
  await posts[0].fail();
  for (const post of posts.slice(1)) await post.ok();
  pass(REPORT_EVERY_MS + 100);
  expect(names().at(-1)).toContain("live");
  if (posts.length === 2) expect(names()[1]).toEqual(["live", "turn"]);
  expect(posts.at(-1)!.events[0].at).toBeCloseTo(0, 1);
});

it("is cut into posts that the server takes, and what is left goes at once at the end", async () => {
  const { reporter, posts, pass } = setup(() => Promise.resolve());
  const count = MAX_CALL_REPORT_EVENTS + 20;
  for (let i = 0; i < count; i++) reporter.note({ name: "turn" });
  for (let i = 0; i < 4; i++) {
    pass(REPORT_EVERY_MS);
    await Promise.resolve();
  }
  reporter.note({ name: "end", reason: "hungUp" });
  reporter.close();
  const sizes = posts.map(({ events }) => events.length);
  expect(Math.max(...sizes)).toBe(MAX_CALL_REPORT_EVENTS);
  expect(sizes.reduce((a, b) => a + b, 0)).toBe(count + 1);
  expect(posts.at(-1)).toMatchObject({
    events: [{ name: "end", reason: "hungUp" }],
    last: true,
  });
});

// The page can be going away: no tick comes any more.
it("sends all that is left at the end, also when a post has no answer yet", () => {
  const { reporter, posts, names, pass } = setup();
  reporter.note({ name: "live" });
  pass(REPORT_EVERY_MS);
  expect(posts).toHaveLength(1);
  for (let i = 0; i < MAX_CALL_REPORT_EVENTS; i++)
    reporter.note({ name: "turn" });
  reporter.note({ name: "end", reason: "silence" });
  reporter.close();
  const after = names().slice(1).flat();
  expect(after.filter((name) => name === "turn")).toHaveLength(
    MAX_CALL_REPORT_EVENTS,
  );
  expect(after.at(-1)).toBe("end");
  expect(posts.slice(1).every(({ last }) => last)).toBe(true);
});

it("lets no failure of a post out", async () => {
  const { reporter, posts, pass } = setup(() => {
    throw new Error("no fetch");
  });
  reporter.note({ name: "live" });
  pass(2 * REPORT_EVERY_MS);
  expect(posts.length).toBeGreaterThan(0);
  reporter.note({ name: "end", reason: "voice" });
  // A throw here, or a rejection that nobody takes, fails the test.
  reporter.close();
  await new Promise((resolve) => setTimeout(resolve, 0));
});
