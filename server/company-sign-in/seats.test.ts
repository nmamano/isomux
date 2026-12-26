// The seat of a new member, and how long a refusal lasts for the owners' card
// (task ab6183d8, part 3). The seat service itself is in
// test-support/enterprise-seats.test.ts, and the sign-in around it in
// test-support/company-sign-in-new-member.test.ts.

import { afterEach, beforeEach, expect, it, setSystemTime } from "bun:test";
import type {
  EnterpriseOutcome,
  EnterpriseRefusal,
  EnterpriseView,
} from "../enterprise-seats.ts";
import {
  _testResetCompanySeats,
  seatRefusal,
  setCompanySeats,
  withSeat,
} from "./seats.ts";

const T0 = 1_800_000_000_000;
let now = T0;
const pass = (ms = 1000) => setSystemTime(new Date((now += ms)));

// An office in a contract, as Settings shows it.
let view: EnterpriseView;
let refuses: EnterpriseRefusal | null;
let released: number;
const answer = (seats: number, inUse: number) => {
  view.connected = {
    company: "Acme",
    kind: "standard",
    seats,
    inUse,
    offices: 1,
    checkedAt: now,
  };
  view.problem = null;
};

// The office starts, and gives its seats.
function start() {
  _testResetCompanySeats();
  setCompanySeats(() => ({
    view: () => view,
    release: () => void released++,
    // As the real one: it gives the seat back itself after a throw.
    async takeSeat<T>(
      add: () => T | Promise<T>,
    ): Promise<EnterpriseOutcome<T>> {
      return refuses
        ? { ok: false, reason: refuses }
        : { ok: true, value: await add() };
    },
  }));
}

beforeEach(() => {
  now = T0;
  pass(0);
  refuses = null;
  released = 0;
  view = {
    available: true,
    enabled: true,
    locked: false,
    connected: null,
    problem: null,
  };
  // The answer of an hour ago said that seats are free.
  now -= 3_600_000;
  answer(10, 9);
  now = T0;
  start();
});
afterEach(() => {
  setCompanySeats(null);
  _testResetCompanySeats();
  setSystemTime();
});

const joins = () => withSeat(async () => ({ made: true }));
async function refused(reason: EnterpriseRefusal) {
  refuses = reason;
  expect(await joins()).toMatchObject({ ok: false, reason });
  refuses = null;
}

it("gives the seat back when nobody was made, and keeps it for a member", async () => {
  expect(await joins()).toEqual({ ok: true, value: { made: true } });
  expect(released).toBe(0);
  expect(await withSeat(async () => ({ made: false }))).toEqual({
    ok: true,
    value: { made: false },
  });
  expect(released).toBe(1);
  // An office without the setting has nothing to count.
  setCompanySeats(null);
  expect((await joins()).ok).toBe(true);
});

it("does not take the person for refused when the office fails", async () => {
  const failed = withSeat(async () => {
    throw new Error("the disk is full");
  });
  expect(await failed.catch(() => "threw")).toBe("threw");
  expect(seatRefusal()?.kind).toBeUndefined();
});

it.each<[EnterpriseRefusal, "full" | "other"]>([
  ["seats_full", "full"],
  ["bad_secret", "other"],
  ["not_signed", "other"],
  ["rate_limited", "other"],
  ["secret_needed", "other"],
])("%s lasts, although the last good answer is older", async (reason, kind) => {
  if (reason === "secret_needed") view.connected = null;
  pass();
  await refused(reason);
  // The service says nothing new, and Settings shows no problem.
  pass(30 * 60_000);
  expect(seatRefusal()).toEqual({ kind, at: T0 + 1000 });
});

const ends: [string, () => void | Promise<unknown>][] = [
  ["a new person got a seat", joins],
  ["a later answer has a free seat", () => answer(12, 10)],
  ["the setting is off", () => void (view.enabled = false)],
  ["the office can have no contract", () => void (view.available = false)],
];
it.each(ends)("ends when %s", async (_what, end) => {
  pass();
  await refused("seats_full");
  pass();
  expect(seatRefusal()).toMatchObject({ kind: "full" });
  await end();
  expect(seatRefusal()).toBeNull();
  // For good: with all seats taken again, nobody new was refused.
  view.available = view.enabled = true;
  pass();
  answer(10, 10);
  expect(seatRefusal()).toBeNull();
});

it("does not end with an answer that has no free seat, only when that was no reason", async () => {
  pass();
  await refused("seats_full");
  pass();
  answer(10, 10);
  expect(seatRefusal()).toMatchObject({ kind: "full" });
  await refused("bad_secret");
  pass();
  answer(10, 10);
  expect(seatRefusal()).toBeNull();
});

it("does not know after a start, until an answer of this run says that a seat is free", async () => {
  start();
  expect(seatRefusal()).toBeUndefined();
  pass();
  answer(10, 10);
  expect(seatRefusal()).toBeUndefined();
  pass();
  answer(10, 9);
  expect(seatRefusal()).toBeNull();
  // Without a contract it knows at once.
  view.enabled = false;
  start();
  expect(seatRefusal()).toBeNull();
});
