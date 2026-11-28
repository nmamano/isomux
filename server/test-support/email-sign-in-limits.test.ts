// The wall's email field: rate limits, the office day cap and the deferred
// queue, at their module boundary (task 3be8a01f, part 3).
//
// What this freezes:
//   - per address 1 a minute, 3 an hour, 10 a day; per client 10 an hour;
//     office-wide 300 an hour; windows slide on the injected clock;
//   - a refused input counts against the client and office limits only;
//   - countClient false (every visitor shares one address) skips only the
//     per-client limit, never the office-wide one;
//   - the office day cap is 10 x matchable + 20 mails, refuses past it, says
//     "first refusal today" once, and starts again the next day;
//   - the queue runs jobs one at a time after the caller's turn, caps the
//     pending jobs at 500, survives a job that throws, drops pending jobs on
//     stop, and takes jobs again after a stop (the next boot in the process).
//
// No server. Zero LLM.

import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import {
  EMAIL_LINK_LIMITS,
  admitEmailLinkRequest,
  officeDayCap,
  takeOfficeDayMail,
  _testSetEmailLinkClock,
  _testResetEmailSignInLimits,
} from "../mail/email-sign-in-limits.ts";
import {
  MAX_PENDING_JOBS,
  enqueueEmailSignIn,
  stopEmailSignInQueue,
  _testEmailSignInIdle,
  _testHoldEmailSignInQueue,
} from "../mail/email-sign-in-queue.ts";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const BASE = Date.UTC(2026, 10, 30, 9, 0, 0);

let offset = 0;
function at(ms: number) {
  offset = ms;
}

beforeEach(() => {
  _testResetEmailSignInLimits();
  offset = 0;
  _testSetEmailLinkClock(() => BASE + offset);
});
afterEach(() => {
  _testResetEmailSignInLimits();
  try {
    stopEmailSignInQueue();
  } catch {
    // The stub is a no-op; nothing to undo.
  }
});

const valid = (email: string, client = "198.51.100.1") =>
  admitEmailLinkRequest({ client, countClient: true, email });
const refused = (client = "198.51.100.1", countClient = true) =>
  admitEmailLinkRequest({ client, countClient, email: null });

describe("email link limits: per address", () => {
  it("1 a minute, 3 an hour, 10 a day, on a sliding window", () => {
    // One client per request, so only the address limits can refuse.
    let n = 0;
    const ask = (t: number) => {
      at(t);
      return valid("pia@example.com", `203.0.113.${++n}`);
    };
    expect(ask(0)).toBe(true);
    expect(ask(59_000)).toBe(false); // second in the same minute
    expect(ask(61_000)).toBe(true);
    expect(ask(2 * MIN + 2000)).toBe(true);
    expect(ask(3 * MIN + 3000)).toBe(false); // fourth in the hour
    // The window slides: an hour after the first, one slot is free again.
    expect(ask(HOUR + 1000)).toBe(true);
  });

  it("10 a day; a refused request does not count, so the day frees up a day after the first", () => {
    let n = 0;
    const ask = (t: number) => {
      at(t);
      return valid("dan@example.com", `203.0.113.${100 + ++n}`);
    };
    // 25 minutes apart: never more than 3 in any hour.
    for (let i = 0; i < 10; i++)
      expect({ i, ok: ask(i * 25 * MIN) }).toEqual({ i, ok: true });
    expect(ask(10 * 25 * MIN)).toBe(false);
    expect(ask(DAY + MIN)).toBe(true);
  });

  it("another address is not affected", () => {
    expect(valid("pia@example.com", "203.0.113.1")).toBe(true);
    expect(valid("pia@example.com", "203.0.113.2")).toBe(false);
    expect(valid("ana@example.com", "203.0.113.3")).toBe(true);
  });
});

describe("email link limits: per client", () => {
  it("10 requests an hour, refused inputs included, and the window slides", () => {
    for (let i = 0; i < 9; i++) {
      at(i * 1000);
      expect(refused()).toBe(true);
    }
    at(9000);
    expect(valid("first@example.com")).toBe(true); // the 10th
    at(10_000);
    expect(valid("second@example.com")).toBe(false); // the 11th
    // Another client is not affected.
    expect(valid("second@example.com", "198.51.100.2")).toBe(true);
    // Past the hour of every request above.
    at(HOUR + 11_000);
    expect(valid("third@example.com")).toBe(true);
  });

  it("a refused input does not count against any address", () => {
    for (let i = 0; i < 5; i++) {
      at(i * MIN);
      refused(`192.0.2.${i}`);
    }
    at(5 * MIN);
    expect(valid("pia@example.com", "192.0.2.99")).toBe(true);
  });

  it("countClient false skips the client limit only", () => {
    for (let i = 0; i < 20; i++) {
      at(i * 1000);
      expect(
        admitEmailLinkRequest({
          client: "127.0.0.1",
          countClient: false,
          email: `user${i}@example.com`,
        }),
      ).toBe(true);
    }
  });
});

describe("email link limits: office-wide", () => {
  it("300 requests an hour across all clients, also when the client limit is skipped", () => {
    const limit = EMAIL_LINK_LIMITS.officePerHour;
    expect(limit).toBe(300);
    for (let i = 0; i < limit; i++) {
      at(i * 10);
      // Shared-address mode: the client limit would never stop these.
      expect({ i, ok: refused("127.0.0.1", false) }).toEqual({ i, ok: true });
    }
    at(limit * 10);
    expect(
      admitEmailLinkRequest({
        client: "203.0.113.50",
        countClient: true,
        email: "fresh@example.com",
      }),
    ).toBe(false);
    at(HOUR + 1000);
    expect(valid("fresh@example.com", "203.0.113.51")).toBe(true);
  });
});

describe("email link limits: the office day cap", () => {
  it("is 10 x matchable + 20", () => {
    expect(officeDayCap(0)).toBe(20);
    expect(officeDayCap(3)).toBe(50);
  });

  it("refuses past the cap, says first refusal once, and starts again the next day", () => {
    const cap = officeDayCap(1);
    for (let i = 0; i < cap; i++) {
      at(i * 1000);
      expect({ i, r: takeOfficeDayMail(1) }).toEqual({ i, r: { ok: true } });
    }
    expect(takeOfficeDayMail(1)).toEqual({ ok: false, firstToday: true });
    expect(takeOfficeDayMail(1)).toEqual({ ok: false, firstToday: false });
    at(DAY + 1000);
    expect(takeOfficeDayMail(1)).toEqual({ ok: true });
  });

  it("follows the matchable count of the moment", () => {
    for (let i = 0; i < officeDayCap(0); i++) takeOfficeDayMail(0);
    expect(takeOfficeDayMail(0).ok).toBe(false);
    // A member's address became matchable: the cap is higher now.
    expect(takeOfficeDayMail(1).ok).toBe(true);
  });
});

describe("email link queue", () => {
  it("runs a job after the caller's turn, one at a time, in order", async () => {
    const log: string[] = [];
    let running = 0;
    let overlap = false;
    const job = (name: string) => async () => {
      running++;
      if (running > 1) overlap = true;
      log.push(`start ${name}`);
      await new Promise((r) => setTimeout(r, 5));
      log.push(`end ${name}`);
      running--;
    };
    expect(enqueueEmailSignIn(job("a"))).toBe(true);
    expect(enqueueEmailSignIn(job("b"))).toBe(true);
    log.push("caller returned");
    await _testEmailSignInIdle();
    expect(log).toEqual([
      "caller returned",
      "start a",
      "end a",
      "start b",
      "end b",
    ]);
    expect(overlap).toBe(false);
  });

  it("a job that throws does not stop the next one", async () => {
    let ran = false;
    enqueueEmailSignIn(async () => {
      throw new Error("boom");
    });
    enqueueEmailSignIn(async () => {
      ran = true;
    });
    await _testEmailSignInIdle();
    expect(ran).toBe(true);
  });

  it("holds at most 500 pending jobs", async () => {
    expect(MAX_PENDING_JOBS).toBe(500);
    const release = _testHoldEmailSignInQueue();
    let ran = 0;
    const results: boolean[] = [];
    for (let i = 0; i < MAX_PENDING_JOBS + 1; i++)
      results.push(
        enqueueEmailSignIn(async () => {
          ran++;
        }),
      );
    expect(results.slice(0, MAX_PENDING_JOBS).every(Boolean)).toBe(true);
    expect(results[MAX_PENDING_JOBS]).toBe(false);
    release();
    await _testEmailSignInIdle();
    expect(ran).toBe(MAX_PENDING_JOBS);
  });

  it("a job running across a stop sees stillCurrent turn false; the next job sees true", async () => {
    let resume!: () => void;
    const paused = new Promise<void>((r) => (resume = r));
    let started!: () => void;
    const running = new Promise<void>((r) => (started = r));
    const seen: boolean[] = [];
    enqueueEmailSignIn(async (stillCurrent) => {
      seen.push(stillCurrent());
      started();
      await paused;
      seen.push(stillCurrent());
    });
    await running;
    stopEmailSignInQueue();
    resume();
    await paused;
    await new Promise((r) => setTimeout(r, 0));
    expect(seen).toEqual([true, false]);

    let next = null as boolean | null;
    enqueueEmailSignIn(async (stillCurrent) => {
      next = stillCurrent();
    });
    await _testEmailSignInIdle();
    expect(next).toBe(true);
  });

  it("a stop drops pending jobs, and the queue takes jobs again afterwards", async () => {
    const release = _testHoldEmailSignInQueue();
    let dropped = false;
    enqueueEmailSignIn(async () => {
      dropped = true;
    });
    stopEmailSignInQueue();
    release();
    await _testEmailSignInIdle();
    expect(dropped).toBe(false);

    let later = false;
    expect(
      enqueueEmailSignIn(async () => {
        later = true;
      }),
    ).toBe(true);
    await _testEmailSignInIdle();
    expect(later).toBe(true);
  });
});
