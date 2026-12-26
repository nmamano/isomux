// The two cards of company sign-in in the owners' Inbox (task ab6183d8, part 2,
// slice 3): when each opens, for whom, and when it closes.
//
// What this freezes:
//   - a card goes to the owners who are not paused, and to nobody else;
//   - a dismissed card comes back only for something new, and at most one new
//     card about paused members opens in 15 minutes;
//   - one lost answer, or what concerns one member alone, rings nobody.
//
// The office's own wiring is in test-support/company-sign-in-owners.test.ts.

import { describe, expect, it } from "bun:test";
import {
  FAILING_CARD_AFTER_MS,
  PAUSED_CARD_EVERY_MS,
  createOwnerCards,
} from "./owner-cards.ts";
import type { FailingCheck } from "./check.ts";
import type { PausedMember } from "./paused.ts";
import type { Standing } from "./rules.ts";

const MIN = 60_000;
const OFFICE_WIDE = [
  "unreachable",
  "bad_issuer",
  "bad_token",
  "provider_error",
] as const;
const ONE_MEMBER = [
  "other_account",
  "too_many_groups",
  "earlier_client",
] as const;

type Card = "paused" | "unchecked";
interface User {
  id: string;
  role: "owner" | "member";
  standing: Standing;
}

// Two owners and three members, and an Inbox that keeps one card of a kind for
// each person.
function rig() {
  const users: User[] = [
    { id: "olga", role: "owner", standing: "open" },
    { id: "omar", role: "owner", standing: "open" },
    ...["mia", "max", "mel"].map((id): User => ({
      id,
      role: "member",
      standing: "open",
    })),
  ];
  const r = {
    users,
    paused: [] as PausedMember[],
    failing: [] as FailingCheck[],
    checks: { possible: true, good: true },
    now: 1_800_000_000_000,
    saves: true,
    // "<card> <person>": what is open now, and each one that opened.
    open: new Map<string, string>(),
    opened: [] as string[],
    keys: new Set<string>(),
    texts: [] as string[],
    onChange: () => {},
    user: (id: string) => users.find((u) => u.id === id)!,
    refuse(id: string) {
      r.user(id).standing = "refused";
      r.paused.push({
        userId: id,
        standing: "refused",
        since: r.now,
        cause: "provider",
        detail: `gone: ${id}`,
        told: false,
      });
    },
    hold(id: string, reason: FailingCheck["reason"] | null = "unreachable") {
      r.user(id).standing = "hold";
      r.paused.push({
        userId: id,
        standing: "hold",
        since: r.now,
        cause: reason ? "not_checked" : "sign_in_again",
        detail: null,
        told: false,
      });
      if (reason) r.fails(id, reason);
    },
    ends(id: string) {
      r.user(id).standing = "open";
      r.paused = r.paused.filter((p) => p.userId !== id);
      r.failing = r.failing.filter((f) => f.userId !== id);
    },
    fails(
      userId: string,
      reason: FailingCheck["reason"],
      // Minutes since the last good answer, and the failed answers in a row.
      age = 24 * 60,
      answers = 2,
    ) {
      r.failing = r.failing.filter((f) => f.userId !== userId);
      r.failing.push({
        userId,
        reason,
        detail: `text about ${userId}`,
        since: r.now,
        answers,
        lastGoodAt: r.now - age * MIN,
      });
    },
    // The person clicks Dismiss.
    dismiss: (card: Card, id: string) =>
      expect(r.open.delete(`${card} ${id}`)).toBe(true),
    settle(minutes = 0) {
      r.now += minutes * MIN;
      cards.settle();
      return [...r.open.keys()].sort();
    },
  };
  const pager = (card: Card) => ({
    raise(userId: string, key: string, title: string, body: string) {
      if (!r.saves) return false;
      r.keys.add(key);
      r.texts.push(title, body);
      const id = `${card} ${userId}`;
      if (!r.open.has(id)) r.opened.push(id);
      r.open.set(id, title + body);
      r.onChange();
      return true;
    },
    close(userId: string) {
      if (r.open.delete(`${card} ${userId}`)) r.onChange();
    },
  });
  const cards = createOwnerCards({
    users: () => r.users,
    paused: () => r.paused,
    failing: () => r.failing,
    checks: () => r.checks,
    noteTold: (ids) => {
      for (const p of r.paused)
        if (p.standing === "refused" && ids.includes(p.userId)) p.told = true;
    },
    pagers: { paused: pager("paused"), unchecked: pager("unchecked") },
    now: () => r.now,
  });
  return r;
}
const both = (card: Card) => [`${card} olga`, `${card} omar`];

describe("the card of the paused members", () => {
  it("opens for each open owner at a refusal, once, and closes when nobody is paused", () => {
    const r = rig();
    expect(r.settle()).toEqual([]);
    r.refuse("mia");
    expect(r.settle()).toEqual(both("paused"));
    r.dismiss("paused", "olga");
    expect(r.settle(20)).toEqual(["paused omar"]);
    r.ends("mia");
    expect(r.settle(1)).toEqual([]);
    expect(r.opened).toHaveLength(2);
    // The next person who leaves is new.
    r.refuse("max");
    expect(r.settle(20)).toEqual(both("paused"));
  });

  it("goes to no paused owner, and leaves a person who is no owner any more", () => {
    const r = rig();
    r.refuse("omar");
    expect(r.settle()).toEqual(["paused olga"]);
    r.ends("omar");
    r.refuse("mia");
    expect(r.settle(20)).toEqual(both("paused"));
    r.user("omar").role = "member";
    expect(r.settle(1)).toEqual(["paused olga"]);
  });

  it("waits for an owner when all of them are paused", () => {
    const r = rig();
    r.refuse("olga");
    r.refuse("omar");
    expect(r.settle()).toEqual([]);
    expect(r.paused.map((p) => p.told)).toEqual([false, false]);
    r.ends("olga");
    expect(r.settle(1)).toEqual(["paused olga"]);
  });

  it("is one card for a group of refusals, also when an owner dismisses it in the middle", () => {
    const r = rig();
    r.refuse("mia");
    r.settle();
    r.dismiss("paused", "olga");
    r.dismiss("paused", "omar");
    r.refuse("max");
    expect(r.settle(5)).toEqual([]);
    r.refuse("mel");
    expect(r.settle(PAUSED_CARD_EVERY_MS / MIN - 6)).toEqual([]);
    expect(r.settle(1)).toEqual(both("paused"));
    r.dismiss("paused", "olga");
    r.dismiss("paused", "omar");
    expect(r.settle(60)).toEqual([]);
    expect(r.opened).toHaveLength(4);
  });

  it("closes a card from before the start of the office", () => {
    const r = rig();
    for (const card of [...both("paused"), ...both("unchecked")])
      r.open.set(card, "");
    expect(r.settle()).toEqual([]);
  });

  // A machine can start with a wrong clock and correct it later.
  it("opens for the next refusal also when the clock goes back", () => {
    const r = rig();
    r.refuse("mia");
    r.settle();
    r.dismiss("paused", "olga");
    r.dismiss("paused", "omar");
    r.refuse("max");
    expect(r.settle(-10 * 60)).toEqual(both("paused"));
  });

  it("does not come back for a refusal that an open card listed", () => {
    const r = rig();
    r.refuse("mia");
    r.settle();
    // The open cards list Max too.
    r.refuse("max");
    r.settle(20);
    r.dismiss("paused", "olga");
    r.dismiss("paused", "omar");
    expect(r.settle(20)).toEqual([]);
  });

  it("opens at a hold only after a check could not tell, and once for an outage", () => {
    const r = rig();
    // At a start after two days off nobody was asked yet, and a member with no
    // refresh token is never asked.
    r.hold("mia", null);
    r.hold("max", null);
    expect(r.settle()).toEqual([]);
    r.checks.good = false;
    r.fails("max", "unreachable");
    expect(r.settle(1)).toContain("paused olga");
    r.dismiss("paused", "olga");
    r.dismiss("paused", "omar");
    r.fails("max", "unreachable", 24 * 60, 40);
    expect(r.settle(60).filter((c) => c.startsWith("paused"))).toEqual([]);
    // It ends, and a new one begins.
    r.ends("max");
    r.checks.good = true;
    expect(r.settle(1)).toEqual([]);
    r.hold("max");
    expect(r.settle(60)).toContain("paused olga");
  });

  it.each([...ONE_MEMBER, "no_provider"] as const)(
    "lists a member on hold for %s",
    (reason) => {
      const r = rig();
      r.hold("mia", reason);
      expect(r.settle()).toContain("paused olga");
    },
  );

  it("names nobody, and rings with no text of the provider", () => {
    const r = rig();
    r.refuse("mia");
    r.hold("max");
    r.settle();
    expect(r.texts.length).toBeGreaterThan(0);
    for (const text of r.texts) expect(text).not.toMatch(/mia|max|text about/i);
    expect(r.keys.size).toBe(2);
  });
});

describe("the card that the office cannot check", () => {
  it.each(["bad_client", "no_provider"] as const)(
    "opens at once for %s",
    (reason) => {
      const r = rig();
      r.fails("mia", reason, 1, reason === "no_provider" ? 0 : 1);
      expect(r.settle()).toEqual(both("unchecked"));
    },
  );

  it.each(OFFICE_WIDE)(
    "opens for %s when the last good answer is over an hour old, at the second failed answer",
    (reason) => {
      const hour = FAILING_CARD_AFTER_MS / MIN;
      const r = rig();
      r.fails("mia", reason, hour - 1, 4);
      expect(r.settle()).toEqual([]);
      // An office that was off: the first answer after its start.
      r.fails("mia", reason, 5 * hour, 1);
      expect(r.settle()).toEqual([]);
      // Not one of each: the same member.
      r.fails("max", reason, hour - 1, 4);
      expect(r.settle()).toEqual([]);
      r.fails("mia", reason, hour + 1, 2);
      expect(r.settle()).toEqual(both("unchecked"));
    },
  );

  it.each(ONE_MEMBER)(
    "does not open for %s, and does not stay open for it",
    (reason) => {
      const r = rig();
      r.fails("mia", reason, 23 * 60, 90);
      expect(r.settle()).toEqual([]);
      r.fails("max", "bad_client");
      expect(r.settle()).toEqual(both("unchecked"));
      r.ends("max");
      expect(r.settle(1)).toEqual([]);
    },
  );

  it("goes to no paused owner, and leaves a person who is no owner any more", () => {
    const r = rig();
    r.user("omar").standing = "refused";
    r.fails("mia", "bad_client");
    expect(r.settle()).toEqual(["unchecked olga"]);
    r.user("olga").role = "member";
    expect(r.settle()).toEqual([]);
  });

  it("opens once in an outage, and again in the next one", () => {
    const r = rig();
    const dismissed = () => {
      r.dismiss("unchecked", "olga");
      r.dismiss("unchecked", "omar");
    };
    r.fails("mia", "bad_client");
    r.settle();
    dismissed();
    r.fails("mia", "bad_client", 24 * 60, 9);
    r.fails("max", "bad_client", 24 * 60, 9);
    expect(r.settle(60)).toEqual([]);
    // A lighter one is the same outage.
    r.ends("max");
    r.fails("mia", "unreachable", 24 * 60, 10);
    expect(r.settle(60)).toEqual([]);
    r.ends("mia");
    expect(r.settle(1)).toEqual([]);
    r.fails("mia", "bad_client");
    expect(r.settle(1)).toEqual(both("unchecked"));
  });

  it("says something else when the reason gets graver", () => {
    const r = rig();
    const says = () => new Set([...r.open.values()]);
    r.fails("mia", "unreachable");
    r.settle();
    const first = says();
    r.fails("mia", "bad_client");
    r.settle();
    const second = says();
    r.fails("mia", "no_provider", 60, 0);
    r.settle();
    const third = says();
    // The same text for both owners each time.
    expect([first.size, second.size, third.size]).toEqual([1, 1, 1]);
    expect(new Set([...first, ...second, ...third]).size).toBe(3);
  });

  it("stays open over a restart until a check was good", () => {
    const r = rig();
    r.fails("mia", "bad_client");
    r.settle();
    // The new process knows of no failure yet.
    r.failing = [];
    r.checks.good = false;
    expect(r.settle()).toEqual(both("unchecked"));
    r.checks.good = true;
    expect(r.settle()).toEqual([]);
  });

  it("closes when nobody is left to check, with no good answer", () => {
    const r = rig();
    r.checks.good = false;
    r.fails("mia", "bad_client");
    r.settle();
    r.failing = [];
    r.checks.possible = false;
    expect(r.settle()).toEqual([]);
  });
});

describe("both cards", () => {
  it("are tried again when they could not be saved", () => {
    const r = rig();
    r.saves = false;
    r.refuse("mia");
    r.fails("max", "bad_client");
    expect(r.settle()).toEqual([]);
    expect(r.paused[0].told).toBe(false);
    r.saves = true;
    expect(r.settle(0.5)).toEqual([...both("paused"), ...both("unchecked")]);
  });

  it("take a call from inside themselves, and a throw of what they read", () => {
    const r = rig();
    // Each change of an ask can bring the next call.
    let inside = 0;
    r.onChange = () => {
      if (++inside < 10) r.settle();
    };
    r.refuse("mia");
    expect(r.settle()).toEqual(both("paused"));
    expect(inside).toBe(2);
    r.ends("mia");
    expect(r.settle()).toEqual([]);
    expect(inside).toBe(4);
    const paused = r.paused;
    Object.defineProperty(r, "paused", {
      configurable: true,
      get() {
        throw new Error("no records");
      },
    });
    r.settle();
    // And it works again after it.
    Object.defineProperty(r, "paused", { value: paused, writable: true });
    r.refuse("max");
    expect(r.settle(20)).toEqual(both("paused"));
  });
});
