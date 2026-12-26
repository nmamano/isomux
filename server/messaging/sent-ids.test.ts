// The sent ids of a messaging app when the disk fails (task e7402e43): a
// message that went out stays sent. The ring is a fake over a map, and it
// saves the whole list at each add, as the three real ones do. What the
// member and the agent get is in formal/messaging/conformance.test.ts ("a
// failed write after the send").

import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { createSentIds } from "./sent-ids.ts";

const U = "u-alice";
const V = "u-bob";

let logged: string[] = [];
let quiet: ReturnType<typeof spyOn> | null = null;
beforeEach(() => {
  logged = [];
  quiet = spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    logged.push(args.map(String).join(" "));
  });
});
afterEach(() => {
  quiet?.mockRestore();
  quiet = null;
});

function harness() {
  const disk = {
    saved: new Map<string, string[]>(),
    fails: null as null | "open" | "write",
    opens: 0,
  };
  const full = () =>
    Object.assign(new Error("disk full, write of msg-1"), { code: "ENOSPC" });
  const make = () =>
    createSentIds("telegram", (userId) => {
      disk.opens++;
      if (disk.fails === "open") throw full();
      const ids = [...(disk.saved.get(userId) ?? [])];
      return {
        has: (id) => ids.includes(id),
        add(id) {
          if (ids.includes(id)) return;
          ids.push(id);
          if (disk.fails === "write") throw full();
          disk.saved.set(userId, [...ids]);
        },
      };
    });
  return { disk, make };
}

describe("sent ids", () => {
  // MUTANTS: add() without its catch (dies at the add); a catch that forgets
  // the ids (dies on has msg-1); one waiting list for all members (dies on
  // V's has); a log line with the error or the ids (dies on the last two
  // checks).
  for (const fails of ["write", "open"] as const)
    it(`a failed ${fails} at the add: no throw, the ids count at once for that member only, and the log names the app and the error code, not the ids`, () => {
      const { disk, make } = harness();
      const sent = make();
      disk.fails = fails;
      sent.add(U, ["msg-1", "msg-2"]);
      // The disk still fails here.
      expect(["msg-1", "msg-2"].map((id) => sent.of(U).has(id))).toEqual([
        true,
        true,
      ]);
      disk.fails = null;
      expect([sent.of(U).has("msg-3"), sent.of(V).has("msg-1")]).toEqual([
        false,
        false,
      ]);
      expect(logged).toHaveLength(1);
      expect(logged[0]).toMatch(/^\[telegram\].*ENOSPC/);
      expect(logged[0]).not.toContain("msg-");
    });

  // MUTANTS: the next add saves its own ids only; a waiting id goes to
  // another member's list.
  it("the member's next add that works saves the waiting ids too, so they survive a restart", () => {
    const { disk, make } = harness();
    const sent = make();
    disk.fails = "write";
    sent.add(U, ["msg-1", "msg-2"]);
    sent.add(U, ["msg-3"]);
    disk.fails = null;
    sent.add(V, ["other"]);
    expect(disk.saved.get(U)).toBeUndefined();
    sent.add(U, ["msg-4"]);
    expect([...disk.saved.get(U)!].sort()).toEqual([
      "msg-1",
      "msg-2",
      "msg-3",
      "msg-4",
    ]);
    expect(disk.saved.get(V)).toEqual(["other"]);
  });

  // A Send reads this before it posts: "not sent" here is a second post.
  // MUTANT: has() that reads a failed open as "not there".
  it("a ring that cannot be opened is an error for an id it cannot vouch for, never 'not sent'", () => {
    const { disk, make } = harness();
    make().add(U, ["msg-1"]);
    disk.fails = "open";
    expect(() => make().of(U).has("msg-1")).toThrow();
  });

  // A WhatsApp read asks once per line of the chat log.
  // MUTANT: has() that opens the ring at each call.
  it("one of() opens the ring at most once", () => {
    const { disk, make } = harness();
    const sent = make();
    sent.add(U, ["msg-1"]);
    disk.opens = 0;
    const now = sent.of(U);
    expect(["msg-1", "msg-2", "msg-3"].map((id) => now.has(id))).toEqual([
      true,
      false,
      false,
    ]);
    expect(disk.opens).toBe(1);
  });
});
