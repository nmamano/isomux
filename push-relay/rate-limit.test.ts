// What the relay's limits hold in memory. How they count is in relay.test.ts.
import { expect, it } from "bun:test";
import { createRateLimit } from "./rate-limit.ts";

const setup = (maxKeys: number) => {
  const state = { now: 0 };
  const limit = createRateLimit({
    burst: 2,
    perMinute: 60,
    maxKeys,
    now: () => state.now,
  });
  return { limit, state };
};

it("forgets a key when its bucket is full again", () => {
  const { limit, state } = setup(100);
  for (let i = 0; i < 50; i++) limit.take(`key ${i}`);
  expect(limit.size()).toBe(50);
  state.now = 2000;
  limit.take("new");
  expect(limit.size()).toBe(1);
});

it("holds at most maxKeys: the one that was not used for longest goes", () => {
  const { limit } = setup(2);
  for (const key of ["a", "b", "a"]) expect(limit.take(key)).toBe(0);
  // It takes the place of b. The bucket of a is still empty.
  expect(limit.take("c")).toBe(0);
  expect(limit.size()).toBe(2);
  expect(limit.take("a")).toBe(1);
});
