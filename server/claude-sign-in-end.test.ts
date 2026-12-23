// The Inbox cards for the end of a Claude sign-in (task e37cfbbf), on the
// real asks store and the real office pager. A sign-in is a reading the test
// sets; the clock and the saved records are the test's too.
//
// A card "goes out" when the store creates it: a raise of an open card only
// updates it, and rings nobody.

import { describe, expect, it } from "bun:test";
import { createAskStore, ringsNobody } from "./asks.ts";
import { type AskPersistence } from "./ask-persistence.ts";
import { type AskAudienceDeps } from "./ask-audience.ts";
import { askMemberWire } from "./ask-wire.ts";
import type { ClaudeSignInReading } from "./backends/claude/credentials-file.ts";
import {
  CLAUDE_SIGN_IN_OFFICE,
  EMAIL_RETRY_MS,
  PAST_MS,
  SAME_DATE_MS,
  SOON_MS,
  claudeSignInScopeKey,
  createClaudeSignInEnds,
  recordForLive,
  type ClaudeSignIn,
  type ClaudeSignInRecord,
  type ClaudeSignInScope,
  type ListedClaudeSignIn,
} from "./claude-sign-in-end.ts";
import { officePager } from "./office-managers.ts";

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
// 2:43 PM on Jan 19 in Los Angeles, 7:43 AM on Jan 20 in Tokyo.
const END = Date.parse("2027-01-19T22:43:00Z");
const OFFICE: ClaudeSignInScope = { kind: "office" };
const ANA: ClaudeSignInScope = { kind: "member", userId: "ana" };

const live = (endsAt: number | null): ClaudeSignInReading => ({
  kind: "live",
  endsAt,
});
const ended: ClaudeSignInReading = { kind: "ended", endsAt: END };
const on = (scope: ClaudeSignInScope, dir: string): ListedClaudeSignIn => ({
  state: "on",
  scope,
  dir,
  env: { CLAUDE_CONFIG_DIR: dir },
});

function fixture() {
  const s = {
    now: END - 10 * DAY,
    // By folder; a function runs at the read.
    readings: {} as Record<
      string,
      ClaudeSignInReading | (() => Promise<ClaudeSignInReading>)
    >,
    signIns: [on(OFFICE, "/office")] as ListedClaudeSignIn[],
    users: [
      { id: "olga", role: "owner" },
      { id: "omar", role: "owner" },
      { id: "ana", role: "member" },
      { id: "ben", role: "member" },
    ],
    zones: {
      olga: "America/Los_Angeles",
      omar: "Asia/Tokyo",
    } as Record<string, string>,
    email: (async () => "last@example.test") as (
      signIn: ClaudeSignIn,
    ) => Promise<string | null>,
    failSave: false,
    saved: "{}",
  };
  let stored = "[]";
  const persistence: AskPersistence = {
    load: () => ({ kind: "missing" }),
    save: (entries) => {
      stored = JSON.stringify(entries);
    },
    quarantine: () => true,
  };
  const store = createAskStore({ persistence });
  // Every card that went out, in order: who got it, and whether it rings.
  const out: string[] = [];
  const watched: typeof store = {
    ...store,
    create: (input) => {
      const made = store.create(input);
      if (made.ok)
        out.push(
          `${made.entry.memberUserId} ${ringsNobody(made.entry) ? "quiet" : "ring"}`,
        );
      return made;
    },
  };
  const emails: string[] = [];
  const reads: boolean[] = [];
  const start = () =>
    createClaudeSignInEnds({
      signIns: () => s.signIns,
      read: async (signIn, fresh) => {
        reads.push(fresh);
        const reading = s.readings[signIn.dir];
        if (reading === undefined) throw new Error(`no reading: ${signIn.dir}`);
        return typeof reading === "function" ? reading() : reading;
      },
      email: (signIn) => {
        emails.push(signIn.dir);
        return s.email(signIn);
      },
      pagers: {
        soon: officePager(watched, CLAUDE_SIGN_IN_OFFICE, { ring: false }),
        ended: officePager(watched, CLAUDE_SIGN_IN_OFFICE),
      },
      users: () => s.users,
      timeZone: (userId) => s.zones[userId] ?? null,
      load: () => JSON.parse(s.saved),
      save: (records) => {
        if (s.failSave) throw new Error("disk full");
        s.saved = JSON.stringify(records);
      },
      now: () => s.now,
    });
  let ends = start();
  return {
    s,
    store,
    out,
    emails,
    reads,
    stored: () => stored,
    get ends() {
      return ends;
    },
    restart: () => {
      ends = start();
    },
    async at(now: number, reading?: ClaudeSignInReading, dir = "/office") {
      s.now = now;
      if (reading) s.readings[dir] = reading;
      await ends.check();
    },
    open: () =>
      store
        .listAll()
        .map((e) => `${e.memberUserId} ${ringsNobody(e) ? "quiet" : "ring"}`)
        .sort(),
    dismissAll: () => {
      for (const e of store.listAll())
        store.remove(e.id, { outcome: "dismissed", byUserId: e.memberUserId });
    },
    record: (scope: ClaudeSignInScope): ClaudeSignInRecord | undefined =>
      JSON.parse(s.saved)[claudeSignInScopeKey(scope)],
  };
}

const QUIET = ["olga quiet", "omar quiet"];
const RING = ["olga ring", "omar ring"];

describe("the quiet card", () => {
  it("opens for each owner 3 days before the date, in the owner's time zone, and links to Model providers", async () => {
    const f = fixture();
    await f.at(END - SOON_MS - 1, live(END));
    expect(f.out).toEqual([]);
    expect(f.ends.endOf("/office")).toBeNull();

    await f.at(END - SOON_MS);
    expect(f.out).toEqual(QUIET);
    expect(f.ends.endOf("/office")).toEqual({ state: "may_end", at: END });
    const prompts = Object.fromEntries(
      f.store.listAll().map((e) => [e.memberUserId, e.prompt]),
    );
    expect(prompts.olga).toMatch(/\b19\b/);
    expect(prompts.olga).not.toMatch(/\b20\b/);
    expect(prompts.omar).toMatch(/\b20\b/);
    expect(prompts.omar).not.toMatch(/\b19\b/);

    // The link is on the wire only: an older release refuses an ask with no
    // agent and a link, and sets the whole asks file aside.
    const audience: AskAudienceDeps = {
      isOfficeOwner: () => true,
      agentRoomId: () => null,
      canSeeRoom: () => true,
      roomHidden: () => false,
      roomMemberIds: () => [],
    };
    const wire = (id: string) =>
      askMemberWire(f.store.get(id)!, (userId) => userId, audience);
    expect(f.store.listAll().map((e) => wire(e.id).link)).toEqual([
      "/integrations/providers",
      "/integrations/providers",
    ]);
    expect(JSON.parse(f.stored()).filter((e: object) => "link" in e)).toEqual(
      [],
    );
    officePager(f.store, { feature: "backups", name: "Backups" }).raise(
      "olga",
      "backup:space",
      "Backup skipped",
      "",
    );
    const other = f.store
      .listAll()
      .find((e) => e.office?.feature === "backups")!;
    expect(wire(other.id).link).toBeUndefined();
  });

  it("stays dismissed for its date: at the next checks, after a restart, and when a renewal moves the date by seconds", async () => {
    const f = fixture();
    await f.at(END - 2 * DAY, live(END));
    expect(f.open()).toEqual(QUIET);
    f.dismissAll();
    await f.at(END - 2 * DAY + 60_000);
    f.restart();
    await f.at(END - DAY);
    for (let renewal = 1; renewal <= 9; renewal++)
      await f.at(END - DAY + renewal * HOUR, live(END - renewal * 3000));
    expect(f.out).toEqual(QUIET);
    expect(f.open()).toEqual([]);
    // Still the state of the sign-in: the Claude card shows it.
    expect(f.ends.endOf("/office")?.state).toBe("may_end");
  });

  it("closes 1 day after the date, and nothing more comes while the sign-in works", async () => {
    const f = fixture();
    await f.at(END - DAY, live(END));
    await f.at(END + PAST_MS - 1);
    expect(f.open()).toEqual(QUIET);
    await f.at(END + PAST_MS);
    expect(f.open()).toEqual([]);
    expect(f.ends.endOf("/office")).toBeNull();
    f.restart();
    await f.at(END + 20 * DAY);
    expect(f.out).toEqual(QUIET);
  });

  it("does not open for a date that was past already at the first check, nor for a sign-in with no date", async () => {
    const f = fixture();
    await f.at(END + 5 * DAY, live(END));
    expect(f.record(OFFICE)?.step).toBe("past");
    const g = fixture();
    await g.at(END, live(null));
    expect(g.record(OFFICE)?.step).toBe("live");
    expect([...f.out, ...g.out]).toEqual([]);
  });
});

describe("the page at the end", () => {
  it("takes the quiet card's place, rings each owner once, and gives the last email", async () => {
    const f = fixture();
    await f.at(END - DAY, live(END));
    // Renewed to a slightly earlier date, then ended: one sign-in.
    await f.at(END, { kind: "ended", endsAt: END - 5000 });
    expect(f.out).toEqual([...QUIET, ...RING]);
    expect(f.open()).toEqual(RING);
    expect(f.ends.endOf("/office")).toEqual({
      state: "expired",
      email: "last@example.test",
    });

    await f.at(END + HOUR, ended);
    f.dismissAll();
    await f.at(END + 2 * HOUR);
    f.restart();
    await f.at(END + 2 * DAY, { kind: "ended", endsAt: null });
    expect(f.out).toEqual([...QUIET, ...RING]);
    expect(f.open()).toEqual([]);
    expect(f.ends.endOf("/office")).toEqual({
      state: "expired",
      email: "last@example.test",
    });
  });

  it("comes after the date went by quietly, and for a sign-in that ended before the first check", async () => {
    const f = fixture();
    await f.at(END + 2 * DAY, live(END));
    await f.at(END + 3 * DAY, ended);
    expect(f.out).toEqual(RING);

    const g = fixture();
    await g.at(END + DAY, ended);
    expect(g.out).toEqual(RING);
    expect(g.ends.endOf("/office")).toEqual({ state: "expired", email: null });
    expect(g.emails).toEqual([]);
  });

  it("rings once when the records cannot be saved", async () => {
    const f = fixture();
    f.s.failSave = true;
    await f.at(END, ended);
    for (let i = 1; i <= 3; i++) {
      f.dismissAll();
      await f.at(END + i * 60_000);
    }
    expect(f.out).toEqual(RING);
  });

  it("finds its open card after a stop between the card and the save", async () => {
    const f = fixture();
    f.s.failSave = true;
    await f.at(END, ended);
    f.s.failSave = false;
    f.restart();
    await f.at(END + 60_000);
    expect(f.out).toEqual(RING);
    expect(f.record(OFFICE)?.step).toBe("ended");
  });
});

describe("a new sign-in", () => {
  it("closes the page for every member, also one who is no longer an owner, and its own end rings again", async () => {
    const f = fixture();
    await f.at(END, ended);
    f.s.users[1].role = "member";
    f.s.readings["/office"] = live(END + 30 * DAY);
    await f.ends.changed("/office", { email: "new@example.test" });
    expect(f.open()).toEqual([]);
    expect(f.ends.endOf("/office")).toBeNull();
    await f.at(END + 30 * DAY, ended);
    expect(f.out).toEqual([...RING, "olga ring"]);
    expect(f.ends.endOf("/office")).toEqual({
      state: "expired",
      email: "new@example.test",
    });
  });

  it("counts as new on the same date when it was made in Isomux: a dismissed card comes once more", async () => {
    const f = fixture();
    await f.at(END - DAY, live(END));
    f.dismissAll();
    await f.ends.changed("/office", { email: "last@example.test" });
    await f.at(END - DAY + 60_000);
    // A kept answer would be the one from before the sign-in.
    expect(f.reads).toEqual([false, true, false]);
    expect(f.out).toEqual([...QUIET, ...QUIET]);
    expect(f.open()).toEqual(QUIET);
  });

  it("made outside Isomux closes the cards at the next check", async () => {
    const f = fixture();
    await f.at(END - DAY, live(END));
    await f.at(END - DAY + 60_000, live(END + 29 * DAY));
    expect(f.open()).toEqual([]);
    expect(f.record(OFFICE)).toMatchObject({
      endsAt: END + 29 * DAY,
      step: "live",
    });
  });

  // A check that began before the sign-in completed reads the old, ended one,
  // and answers late.
  it("is not undone by a slower check from before it", async () => {
    const f = fixture();
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    f.s.now = END;
    let read = 0;
    f.s.readings["/office"] = async () => {
      if (read++ > 0) return live(END + 30 * DAY);
      await held;
      return ended;
    };
    const check = f.ends.check();
    const changed = f.ends.changed("/office", { email: "new@example.test" });
    await new Promise((resolve) => setTimeout(resolve, 5));
    release();
    await Promise.all([check, changed]);
    expect(read).toBe(2);
    expect(f.open()).toEqual([]);
    expect(f.ends.endOf("/office")).toBeNull();
    expect(f.record(OFFICE)).toMatchObject({
      endsAt: END + 30 * DAY,
      email: "new@example.test",
    });
  });

  it("that overlaps a check gives each owner one card", async () => {
    const f = fixture();
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    f.s.now = END - DAY;
    f.s.readings["/office"] = async () => {
      await held;
      return live(END);
    };
    const checks = [f.ends.check(), f.ends.check()];
    const changed = f.ends.changed("/office", { email: "new@example.test" });
    release();
    await Promise.all([...checks, changed]);
    expect(f.open()).toEqual(QUIET);
    await f.at(END, ended);
    expect(f.ends.endOf("/office")).toEqual({
      state: "expired",
      email: "new@example.test",
    });
  });
});

it("recordForLive: only a later or a clearly earlier date is a new one", () => {
  const record: ClaudeSignInRecord = {
    dir: "/office",
    endsAt: END,
    email: "last@example.test",
    step: "soon",
  };
  const fresh = (endsAt: number | null, email: string | null = null) => ({
    dir: "/office",
    endsAt,
    email,
    step: "live" as const,
  });
  const undated: ClaudeSignInRecord = { ...record, endsAt: null, step: "live" };
  const over: ClaudeSignInRecord = { ...record, step: "ended" };
  const cases: [
    string,
    ClaudeSignInRecord | null,
    number | null,
    ClaudeSignInRecord,
  ][] = [
    ["no record", null, END, fresh(END)],
    ["the same date", record, END, record],
    ["later by 1 ms", record, END + 1, fresh(END + 1)],
    ["earlier by less", record, END - SAME_DATE_MS + 1, record],
    [
      "earlier by a day",
      record,
      END - SAME_DATE_MS,
      fresh(END - SAME_DATE_MS, "last@example.test"),
    ],
    ["a date to none", record, null, record],
    ["none to a date", undated, END, fresh(END)],
    ["none to none", undated, null, undated],
    ["after the end", over, END, fresh(END)],
    ["after the end, no date", over, null, fresh(null)],
  ];
  expect(
    cases.map(([name, from, endsAt]) => [
      name,
      from,
      endsAt,
      recordForLive(from, "/office", endsAt),
    ]),
  ).toEqual(cases);
  expect(recordForLive(record, "/moved", END)).toEqual({
    ...fresh(END),
    dir: "/moved",
  });
});

describe("a member's own sign-in", () => {
  it("gives its cards to that member alone, beside the office's", async () => {
    const f = fixture();
    f.s.signIns.push(on(ANA, "/ana"));
    f.s.readings["/office"] = live(END + 20 * DAY);
    await f.at(END - DAY, live(END), "/ana");
    expect(f.out).toEqual(["ana quiet"]);
    await f.at(END, ended, "/ana");
    expect(f.out).toEqual(["ana quiet", "ana ring"]);
    expect([f.ends.endOf("/ana")?.state, f.ends.endOf("/office")]).toEqual([
      "expired",
      null,
    ]);
    // An owner's own and the office's: two cards at once.
    const g = fixture();
    g.s.signIns.push(on({ kind: "member", userId: "olga" }, "/olga"));
    g.s.readings["/olga"] = ended;
    await g.at(END, ended);
    expect(g.open()).toEqual(["olga ring", "olga ring", "omar ring"]);
    await g.at(END + HOUR, live(END + 30 * DAY));
    expect(g.open()).toEqual(["olga ring"]);
  });

  it("leaves no record once the member is gone", async () => {
    const f = fixture();
    f.s.signIns.push(on(ANA, "/ana"));
    f.s.readings["/office"] = live(END + 20 * DAY);
    await f.at(END - 5 * DAY, live(END), "/ana");
    expect(f.record(ANA)?.email).toBe("last@example.test");
    f.s.signIns.pop();
    f.s.users = f.s.users.filter((u) => u.id !== "ana");
    await f.at(END - 4 * DAY);
    expect(f.record(ANA)).toBeUndefined();
    expect(f.record(OFFICE)).toBeDefined();
  });
});

describe("a sign-in that cannot be read, is off or is signed out", () => {
  it("changes nothing while a read fails or the folder cannot be told", async () => {
    const f = fixture();
    await f.at(END - DAY, live(END));
    f.dismissAll();
    const before = f.s.saved;
    await f.at(END - DAY + 60_000, { kind: "unknown" });
    f.s.readings["/office"] = () => Promise.reject(new Error("EIO"));
    await f.at(END - DAY + 120_000);
    f.s.signIns = [{ state: "unresolved", scope: OFFICE }];
    await f.at(END - DAY + 180_000);
    expect(f.s.saved).toBe(before);
    f.s.signIns = [on(OFFICE, "/office")];
    await f.at(END - DAY + 240_000, live(END));
    expect(f.out).toEqual(QUIET);
  });

  it("closes the cards of a scope that is off, and does not repeat them when it is on again", async () => {
    const f = fixture();
    await f.at(END, ended);
    f.s.signIns = [{ state: "off", scope: OFFICE }];
    await f.at(END + HOUR);
    expect(f.open()).toEqual([]);
    expect(f.ends.endOf("/office")).toBeNull();
    f.restart();
    f.s.signIns = [on(OFFICE, "/office")];
    await f.at(END + 2 * HOUR);
    expect(f.out).toEqual(RING);
    expect(f.ends.endOf("/office")).toEqual({ state: "expired", email: null });
  });

  it("forgets the sign-in, and its email, at a sign-out while its scope is off", async () => {
    const f = fixture();
    await f.at(END - 5 * DAY, live(END));
    f.s.signIns = [{ state: "off", scope: OFFICE }];
    await f.at(END - 4 * DAY);
    expect(f.s.saved).toContain("last@example.test");
    await f.ends.changed("/office");
    expect(f.record(OFFICE)).toBeUndefined();
  });

  it("closes the cards and forgets the sign-in at a sign-out", async () => {
    const f = fixture();
    await f.at(END, ended);
    f.s.readings["/office"] = { kind: "signed_out" };
    await f.ends.changed("/office");
    expect(f.open()).toEqual([]);
    expect(f.record(OFFICE)).toBeUndefined();
    expect(f.ends.endOf("/office")).toBeNull();
  });
});

describe("the last email", () => {
  it("is asked for once per sign-in, one at a time, and again an hour after a failure", async () => {
    const f = fixture();
    f.s.signIns.push(on(ANA, "/ana"));
    f.s.readings["/ana"] = live(null);
    let running = 0;
    let most = 0;
    let answer: string | null = null;
    f.s.email = async () => {
      most = Math.max(most, ++running);
      await new Promise((resolve) => setTimeout(resolve, 0));
      running--;
      if (answer === null) throw new Error("no answer");
      return answer;
    };
    const start = END - 10 * DAY;
    await f.at(start, live(END));
    expect(f.emails.sort()).toEqual(["/ana", "/office"]);
    expect(most).toBe(1);
    await f.at(start + EMAIL_RETRY_MS - 1);
    expect(f.emails).toHaveLength(2);
    answer = "late@example.test";
    await f.at(start + EMAIL_RETRY_MS);
    expect(f.emails).toHaveLength(4);
    await f.at(start + 5 * EMAIL_RETRY_MS);
    f.restart();
    await f.at(start + 9 * EMAIL_RETRY_MS);
    expect(f.emails).toHaveLength(4);
    expect(f.record(OFFICE)?.email).toBe("late@example.test");
  });

  it("comes from the sign-in itself when it was made in Isomux", async () => {
    const f = fixture();
    f.s.now = END - 10 * DAY;
    f.s.readings["/office"] = live(END);
    await f.ends.changed("/office", { email: "new@example.test" });
    await f.at(END - 9 * DAY);
    expect(f.emails).toEqual([]);
    expect(f.record(OFFICE)?.email).toBe("new@example.test");
  });
});
