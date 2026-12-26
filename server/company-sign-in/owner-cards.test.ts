// The cards of company sign-in in the owners' Inbox (task ab6183d8, part 2,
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
  SEATS_CARD_EVERY_MS,
  SECRET_CARD_BEFORE_MS,
  WAITING_CARD_EVERY_MS,
  createOwnerCards,
} from "./owner-cards.ts";
import type { FailingCheck } from "./check.ts";
import type { PausedMember } from "./paused.ts";
import type { Standing } from "./rules.ts";
import type { SeatRefusal } from "./seats.ts";
import type { SecretEnd } from "./settings.ts";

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

type Card =
  "paused" | "unchecked" | "keptOwner" | "seats" | "waiting" | "secret";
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
    kept: null as string | null | undefined,
    now: 1_800_000_000_000,
    saves: true,
    // "<card> <person>": what is open now, and each one that opened.
    open: new Map<string, string>(),
    opened: [] as string[],
    keys: new Set<string>(),
    texts: [] as string[],
    onChange: () => {},
    // What seats.ts says.
    seats: null as SeatRefusal | null | undefined,
    noSeat(kind: SeatRefusal["kind"] = "full") {
      r.seats = { kind, at: r.now };
    },
    // What waiting.ts says: undefined while the files cannot be read.
    waits: [] as { told: boolean }[] | undefined,
    comes: () => void r.waits!.push({ told: false }),
    // What settings.ts says: undefined while the file cannot be read.
    secret: null as SecretEnd | null | undefined,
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
    keptOwner: () => r.kept,
    seatRefusal: () => r.seats,
    waiting: () =>
      r.waits && {
        any: r.waits.length > 0,
        news: r.waits.some((w) => !w.told),
      },
    noteWaitingTold: () => r.waits?.forEach((w) => (w.told = true)),
    secretEnd: () => r.secret,
    noteSecretTold: (stage) => void (r.secret!.told = stage),
    pagers: {
      paused: pager("paused"),
      unchecked: pager("unchecked"),
      keptOwner: pager("keptOwner"),
      seats: pager("seats"),
      waiting: pager("waiting"),
      secret: pager("secret"),
    },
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

describe("the card of an owner who stays only as the last", () => {
  it("opens once for each open owner, and closes when it is over", () => {
    const r = rig();
    r.user("omar").standing = "hold";
    r.kept = "olga";
    expect(r.settle()).toEqual(["keptOwner olga"]);
    expect(r.settle(60)).toEqual(["keptOwner olga"]);
    // It names nobody: the ask history keeps it for good.
    expect(r.texts.join(" ")).not.toContain("olga");
    r.kept = null;
    expect(r.settle()).toEqual([]);
    expect(r.opened).toHaveLength(1);
  });

  it("comes back after a dismiss only when it was over in between", () => {
    const r = rig();
    r.kept = "olga";
    expect(r.settle()).toEqual(both("keptOwner"));
    r.dismiss("keptOwner", "olga");
    r.dismiss("keptOwner", "omar");
    expect(r.settle(24 * 60)).toEqual([]);
    r.kept = null;
    r.settle();
    r.kept = "olga";
    expect(r.settle()).toEqual(both("keptOwner"));
  });

  it("stays over a restart until the office knows the groups again", () => {
    const r = rig();
    for (const card of both("keptOwner")) r.open.set(card, "");
    r.kept = undefined;
    expect(r.settle()).toEqual(both("keptOwner"));
    r.kept = null;
    expect(r.settle()).toEqual([]);
  });

  it("leaves a person who is no owner any more, and is tried again when it could not be saved", () => {
    const r = rig();
    r.kept = "olga";
    r.saves = false;
    expect(r.settle()).toEqual([]);
    r.saves = true;
    expect(r.settle()).toEqual(both("keptOwner"));
    r.user("omar").role = "member";
    expect(r.settle()).toEqual(["keptOwner olga"]);
  });
});

describe("the card that no seat is free", () => {
  const DAY = SEATS_CARD_EVERY_MS / MIN;
  const dismissBoth = (r: ReturnType<typeof rig>) => {
    r.dismiss("seats", "olga");
    r.dismiss("seats", "omar");
  };

  it("opens for each open owner, and closes when the refusal is over", () => {
    const r = rig();
    expect(r.settle()).toEqual([]);
    r.user("omar").standing = "refused";
    r.noSeat();
    expect(r.settle()).toEqual(["seats olga"]);
    expect(r.settle(3 * DAY)).toEqual(["seats olga"]);
    r.seats = null;
    expect(r.settle()).toEqual([]);
  });

  it("comes at most once a day, and only for a person who was refused since", () => {
    const r = rig();
    r.noSeat();
    r.settle();
    dismissBoth(r);
    // Nobody else came.
    expect(r.settle(DAY + 60)).toEqual([]);
    r.noSeat();
    expect(r.settle()).toEqual(both("seats"));
    dismissBoth(r);
    r.now += 60 * MIN;
    r.noSeat();
    expect(r.settle()).toEqual([]);
    expect(r.settle(DAY - 61)).toEqual([]);
    expect(r.settle(1)).toEqual(both("seats"));
  });

  it("does not come twice a day also when a seat was free in between", () => {
    const r = rig();
    r.noSeat();
    r.settle();
    r.seats = null;
    expect(r.settle(60)).toEqual([]);
    r.noSeat();
    expect(r.settle()).toEqual([]);
    expect(r.settle(DAY)).toEqual(both("seats"));
  });

  it("comes also when the clock goes back", () => {
    const r = rig();
    r.noSeat();
    r.settle();
    dismissBoth(r);
    r.now -= 10 * 60 * MIN;
    r.noSeat();
    expect(r.settle()).toEqual(both("seats"));
  });

  it("stays over a restart until the office knows more", () => {
    const r = rig();
    for (const card of both("seats")) r.open.set(card, "");
    r.seats = undefined;
    expect(r.settle()).toEqual(both("seats"));
    r.seats = null;
    expect(r.settle()).toEqual([]);
  });

  it("is tried again when it could not be saved, and tells the two reasons apart", () => {
    const texts: string[][] = [];
    for (const kind of ["full", "other"] as const) {
      const r = rig();
      r.saves = false;
      r.noSeat(kind);
      expect(r.settle()).toEqual([]);
      r.saves = true;
      expect(r.settle(1)).toEqual(both("seats"));
      texts.push(r.texts.slice(0, 2));
    }
    expect(texts[0]).not.toEqual(texts[1]);
  });
});

describe("the card of the people who wait", () => {
  const EVERY = WAITING_CARD_EVERY_MS / MIN;
  const dismissBoth = (r: ReturnType<typeof rig>) => {
    r.dismiss("waiting", "olga");
    r.dismiss("waiting", "omar");
  };

  it("opens for each open owner, and closes when nobody waits", () => {
    const r = rig();
    expect(r.settle()).toEqual([]);
    r.user("omar").standing = "hold";
    r.comes();
    expect(r.settle()).toEqual(["waiting olga"]);
    r.waits = [];
    expect(r.settle()).toEqual([]);
    expect([...r.keys]).toEqual(["company-sign-in:waiting"]);
  });

  it("tells of each person once, and is one for a crowd", () => {
    const r = rig();
    r.comes();
    r.settle();
    dismissBoth(r);
    expect(r.settle(3 * EVERY)).toEqual([]);
    r.comes();
    expect(r.settle()).toEqual(both("waiting"));
    r.dismiss("waiting", "olga");
    r.comes();
    // Who comes in the middle is told when the time is over.
    expect(r.settle(EVERY - 1)).toEqual(["waiting omar"]);
    expect(r.settle(1)).toEqual(both("waiting"));
    dismissBoth(r);
    expect(r.settle(3 * EVERY)).toEqual([]);
  });

  it("comes also when the clock goes back", () => {
    const r = rig();
    r.comes();
    r.settle();
    dismissBoth(r);
    r.now -= 10 * 60 * MIN;
    r.comes();
    expect(r.settle()).toEqual(both("waiting"));
  });

  it("stays as it is while the files cannot be read, also over a restart", () => {
    const r = rig();
    for (const card of both("waiting")) r.open.set(card, "");
    r.waits = undefined;
    expect(r.settle()).toEqual(both("waiting"));
    r.waits = [{ told: true }];
    expect(r.settle()).toEqual(both("waiting"));
    r.waits = [];
    expect(r.settle()).toEqual([]);
  });

  it("is tried again when it could not be saved, or no owner is open", () => {
    const r = rig();
    r.comes();
    r.saves = false;
    expect(r.settle()).toEqual([]);
    r.saves = true;
    r.user("olga").standing = r.user("omar").standing = "hold";
    expect(r.settle(1)).toEqual([]);
    expect(r.waits).toEqual([{ told: false }]);
    r.user("olga").standing = "open";
    expect(r.settle(1)).toEqual(["waiting olga"]);
  });
});

describe("the card of the client secret", () => {
  const HOUR = 60;
  const DAY = 24 * HOUR;
  // The start of this day is so many days after the rig's clock, which stands at
  // eight in the morning in UTC.
  const START = Date.UTC(2027, 0, 15);
  const day = (days: number) =>
    new Date(START + days * DAY * MIN).toISOString().slice(0, 10);
  const secret = (days: number): SecretEnd => ({ day: day(days), told: null });
  const dismissBoth = (r: ReturnType<typeof rig>) => {
    r.dismiss("secret", "olga");
    r.dismiss("secret", "omar");
  };

  it("opens for each open owner 30 days before the day begins, and once more 7 days before", () => {
    expect(SECRET_CARD_BEFORE_MS).toEqual({
      month: 30 * DAY * MIN,
      week: 7 * DAY * MIN,
    });
    const r = rig();
    r.secret = secret(31);
    // 16 hours to the start of the 30th day before.
    expect(r.settle()).toEqual([]);
    expect(r.settle(16 * HOUR - 1)).toEqual([]);
    expect(r.settle(1)).toEqual(both("secret"));
    expect([...r.keys]).toEqual(["company-sign-in:secret"]);
    expect(r.texts.join()).toContain("Feb 15, 2027");
    dismissBoth(r);
    expect(r.settle(23 * DAY - 1)).toEqual([]);
    expect(r.settle(1)).toEqual(both("secret"));
    dismissBoth(r);
    expect(r.settle(6 * DAY)).toEqual([]);
    expect(r.settle(2 * DAY)).toEqual([]);
    expect(r.opened).toHaveLength(4);
  });

  it("is one card when the office first looks in the last 7 days, or nobody dismissed the first", () => {
    const late = rig();
    late.secret = secret(5);
    expect(late.settle()).toEqual(both("secret"));
    dismissBoth(late);
    expect(late.settle(DAY)).toEqual([]);
    const open = rig();
    open.secret = secret(20);
    open.settle();
    expect(open.settle(14 * DAY)).toEqual(both("secret"));
    expect(open.opened).toHaveLength(2);
    expect(open.secret.told).toBe("week");
  });

  it("closes when there is no day any more, or one that is far away", () => {
    for (const then of [null, secret(90)]) {
      const r = rig();
      r.secret = secret(20);
      expect(r.settle()).toEqual(both("secret"));
      r.secret = then;
      expect(r.settle(1)).toEqual([]);
      r.secret = secret(20);
      expect(r.settle(1)).toEqual(both("secret"));
    }
  });

  it("stays after the day, which opens none", () => {
    const r = rig();
    r.secret = secret(5);
    r.settle();
    expect(r.settle(10 * DAY)).toEqual(both("secret"));
    for (const over of [0, -1, -400]) {
      const late = rig();
      late.secret = secret(over);
      expect([over, late.settle()]).toEqual([over, []]);
      expect(late.secret.told).toBeNull();
    }
    // The office was off since the first card.
    const off = rig();
    off.secret = { ...secret(-1), told: "month" };
    expect(off.settle()).toEqual([]);
    // One that names another day is wrong now.
    r.secret = secret(-3);
    expect(r.settle(1)).toEqual([]);
  });

  it("names the new day when an owner corrects it", () => {
    const r = rig();
    r.secret = secret(20);
    r.settle();
    r.secret = secret(22);
    expect(r.settle(1)).toEqual(both("secret"));
    expect(r.open.get("secret olga")).toContain("Feb 6, 2027");
    expect(r.open.get("secret olga")).not.toContain("Feb 4, 2027");
  });

  // A machine can start with a wrong clock and correct it later.
  it("does not tell of the 30 days after the 7", () => {
    const r = rig();
    r.secret = { ...secret(20), told: "week" };
    expect(r.settle()).toEqual([]);
  });

  it("stays as it is while the settings cannot be read, also over a restart", () => {
    const r = rig();
    for (const card of both("secret")) r.open.set(card, "");
    r.secret = undefined;
    expect(r.settle()).toEqual(both("secret"));
    r.secret = { ...secret(20), told: "month" };
    expect(r.settle()).toEqual(both("secret"));
    r.secret = null;
    expect(r.settle()).toEqual([]);
  });

  it("is tried again when it could not be saved, or no owner is open", () => {
    const r = rig();
    r.secret = secret(20);
    r.saves = false;
    expect(r.settle()).toEqual([]);
    r.saves = true;
    r.user("olga").standing = r.user("omar").standing = "refused";
    expect(r.settle(1)).toEqual([]);
    expect(r.secret.told).toBeNull();
    r.user("omar").standing = "open";
    expect(r.settle(1)).toEqual(["secret omar"]);
    expect(r.secret.told).toBe("month");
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
