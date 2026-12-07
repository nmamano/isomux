import { describe, expect, it } from "bun:test";
import {
  createRepeatRefusalGuard,
  REPEAT_REFUSAL_LIMIT,
  repeatRefusalKey,
} from "./repeat-refusal.ts";

// The rules every engine's guard shares. The engine tests check the wiring.
describe("the repeat refusal guard", () => {
  const read = "read call";
  const shell = "shell call";

  it("keys a call by its tool and its input", () => {
    const key = repeatRefusalKey("read", { path: "/etc/shadow" });
    expect(repeatRefusalKey("read", { path: "/etc/shadow" })).toBe(key);
    expect(repeatRefusalKey("read", { path: "/etc/passwd" })).not.toBe(key);
    expect(repeatRefusalKey("write", { path: "/etc/shadow" })).not.toBe(key);
  });

  // The limit-th refusal of one call stops; the scope then starts again.
  it("trips on the limit-th refusal of the same call, and only then", () => {
    expect(REPEAT_REFUSAL_LIMIT).toBe(3);
    const guard = createRepeatRefusalGuard();
    const trips = Array.from({ length: 6 }, () => guard.refused("s", read));
    expect(trips).toEqual([false, false, true, false, false, true]);
  });

  // Parallel calls: the order inside a step is not fixed, so another
  // refused call between two of the same does not start the count again.
  it("counts each call apart, across other refusals", () => {
    const guard = createRepeatRefusalGuard();
    expect(guard.refused("s", read)).toBe(false);
    expect(guard.refused("s", shell)).toBe(false);
    expect(guard.refused("s", read)).toBe(false);
    expect(guard.refused("s", shell)).toBe(false);
    expect(guard.refused("s", read)).toBe(true);
    // The trip cleared the scope: shell starts again.
    expect(guard.refused("s", shell)).toBe(false);
    expect(guard.refused("s", shell)).toBe(false);
    expect(guard.refused("s", shell)).toBe(true);
  });

  it("starts every count of a scope again when a call of it passes", () => {
    const guard = createRepeatRefusalGuard();
    guard.refused("s", read);
    guard.refused("s", read);
    guard.refused("s", shell);
    guard.refused("s", shell);
    guard.passed("s");
    expect(guard.refused("s", read)).toBe(false);
    expect(guard.refused("s", shell)).toBe(false);
    expect(guard.refused("s", read)).toBe(false);
    expect(guard.refused("s", read)).toBe(true);
  });

  // A subagent and its parent (or two sessions) count apart.
  it("keeps scopes apart", () => {
    const guard = createRepeatRefusalGuard();
    guard.refused("parent", read);
    guard.refused("parent", read);
    expect(guard.refused("child", read)).toBe(false);
    guard.passed("child");
    expect(guard.refused("parent", read)).toBe(true);
  });
});
