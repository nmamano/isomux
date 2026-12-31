// The Inbox cards for an OpenCode model or key that stops many agents at once
// (task 454d4d15): who gets one, whom it lists, which failures it covers, and
// what ends it. The real ask store and office pager; the agents, schedules
// and keys are the test's. A restart is a new instance on the saved records
// and the same ask store. The turns, the wire and the file around it are in
// test-support/opencode-outages.test.ts.

import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { createAskStore, ringsNobody } from "./asks.ts";
import { officePager } from "./office-managers.ts";
import {
  createOpenCodeOutages,
  OPENCODE_KEY_OFFICE,
  OPENCODE_MODEL_OFFICE,
  type OpenCodeKeys,
  type OpenCodeOutages,
  type OutageAgent,
  type OutageFailure,
  type OutagePager,
  type OutageSchedule,
} from "./opencode-outages.ts";

let quiet: ReturnType<typeof spyOn<Console, "error">>;
beforeEach(() => {
  quiet = spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => quiet.mockRestore());

const PAID = "opencode/paid";
const OTHER = "opencode/other";
const FREE = "opencode/free";
const GO = "opencode-go/paid";

const agent = (
  id: string,
  model: string,
  over: Partial<OutageAgent> = {},
): OutageAgent => ({
  id,
  name: id,
  roomName: "Room",
  userId: "ana",
  model,
  officeFree: false,
  lobby: false,
  ...over,
});
const schedule = (
  id: string,
  model: string,
  userId: string | null = "ana",
): OutageSchedule => ({ id, name: id, userId, model });

function fixture(
  given: { agents?: OutageAgent[]; schedules?: OutageSchedule[] } = {},
) {
  const s = {
    agents: given.agents ?? [agent("a1", PAID), agent("a2", PAID)],
    schedules: given.schedules ?? [],
    keys: { key: null, office: false, fallback: null } as OpenCodeKeys,
    keysUnreadable: false,
    ready: true,
    now: 1_000,
    saved: "[]",
    saves: 0,
    failSave: false,
    asksUnreadable: false,
    // What raise() does: the real store, a save that fails, or a store that
    // opens no card and does not say so (officePager on "too_many_pages").
    raise: "works" as "works" | "unsaved" | "refused",
  };
  const store = createAskStore({
    persistence: {
      load: () => ({ kind: "missing" }),
      save: () => {},
      quarantine: () => true,
    },
  });
  const pagerOf = (office: { feature: string; name: string }): OutagePager => {
    const pager = officePager(store, office, { ring: false });
    return {
      raise: (...args) =>
        s.asksUnreadable || s.raise === "unsaved"
          ? false
          : s.raise === "refused" || pager.raise(...args),
      close: (...args) => {
        if (!s.asksUnreadable) pager.close(...args);
      },
      isOpen: (...args) => {
        if (s.asksUnreadable) throw new Error("the asks cannot be read");
        return pager.isOpen(...args);
      },
    };
  };
  const names = (list: { name: string }[]) =>
    list
      .map((x) => x.name)
      .sort()
      .join(" ");
  const start = () =>
    createOpenCodeOutages({
      ready: () => s.ready,
      agents: () => s.agents,
      schedules: () => s.schedules,
      keys: () => {
        if (s.keysUnreadable) throw new Error("the variables cannot be read");
        return s.keys;
      },
      pagers: {
        key: pagerOf(OPENCODE_KEY_OFFICE),
        model: pagerOf(OPENCODE_MODEL_OFFICE),
      },
      text: (_userId, groups, officeKey) => [
        groups
          .map(
            (g) =>
              `${[g.reason, g.subject].filter(Boolean).join(" ")}: ${names(g.agents)} | ${names(g.schedules)}`,
          )
          .sort()
          .join("; "),
        officeKey ? "office key" : "",
      ],
      now: () => s.now,
      load: () => JSON.parse(s.saved),
      save: (records) => {
        if (s.failSave) throw new Error("disk full");
        s.saves++;
        s.saved = JSON.stringify(records);
      },
    });
  let outages: OpenCodeOutages = start();
  const entry = (userId = "ana", feature?: string) =>
    store
      .listAll()
      .find(
        (e) =>
          e.memberUserId === userId &&
          (feature === undefined || e.office?.feature === feature),
      );
  const failAs =
    (reason: OutageFailure["reason"], defaults: Partial<OutageFailure>) =>
    (id = "a1", model = PAID, over: Partial<OutageFailure> = {}) =>
      outages.failed({
        reason,
        userId: "ana",
        item: { kind: "agent", id },
        model,
        key: null,
        ...defaults,
        ...over,
      });
  return {
    s,
    store,
    entry,
    out: () => outages,
    check: () => outages.check(),
    // Each answers whether the manager's card covers the failure.
    gone: failAs("model_gone", {}),
    noKey: failAs("key_missing", { freeModels: [FREE] }),
    cannotPay: failAs("key_cannot_pay", { freeModels: [FREE], key: "k1" }),
    works(model = PAID, startedAt = s.now + 1, userId = "ana") {
      s.now += 2;
      outages.works({ userId, model, startedAt });
    },
    restart() {
      outages = start();
    },
    // The open cards, "<member> <feature>" to its text.
    cards: () =>
      Object.fromEntries(
        store
          .listAll()
          .map((e) => [`${e.memberUserId} ${e.office!.feature}`, e.prompt]),
      ),
    dismiss(userId = "ana") {
      store.remove(entry(userId)!.id, {
        outcome: "dismissed",
        byUserId: userId,
      });
    },
  };
}
type Fixture = ReturnType<typeof fixture>;

const MODEL_CARD = "ana opencode-model";
const KEY_CARD = "ana opencode-key";

describe("whom a card lists", () => {
  it("a gone model: the manager's agents and schedules on it, also those that did not run, on one card however many fail", () => {
    const f = fixture({
      agents: [
        agent("a1", PAID),
        agent("a2", PAID),
        agent("elsewhere", OTHER),
        agent("ben", PAID, { userId: "ben" }),
        agent("nobody", PAID, { userId: null }),
        // It has its own page, and the office moves a free model itself.
        agent("lobby", PAID, { lobby: true }),
        agent("seeded", PAID, { officeFree: true }),
      ],
      schedules: [
        schedule("s1", PAID),
        schedule("s2", OTHER),
        schedule("s3", PAID, "ben"),
      ],
    });
    expect(f.gone("a1")).toBe(true);
    expect(f.cards()).toEqual({
      [MODEL_CARD]: "model_gone opencode/paid: a1 a2 | s1",
    });
    const card = f.entry()!;
    expect(ringsNobody(card)).toBe(true);
    expect(card.page!.key).toBe(OPENCODE_MODEL_OFFICE.feature);

    expect(f.gone("a2")).toBe(true);
    expect(f.gone("s1", PAID, { item: { kind: "schedule", id: "s1" } })).toBe(
      true,
    );
    expect(f.store.listAll().map((e) => e.id)).toEqual([card.id]);
    expect(f.entry()!.page!.raiseCount ?? 1).toBe(1);

    // Each keeps its own Failed card or page.
    for (const id of ["lobby", "seeded"])
      expect([id, f.gone(id)]).toEqual([id, false]);
    expect(f.gone("nobody", PAID, { userId: null })).toBe(false);
  });

  it("opens no card for an agent that no list has", () => {
    const f = fixture({ agents: [agent("lobby", PAID, { lobby: true })] });
    expect(f.gone("lobby")).toBe(false);
    expect(f.cards()).toEqual({});
  });

  it("a missing key: every model of OpenCode's own providers that is not free, the lobby agent too", () => {
    const f = fixture({
      agents: [
        agent("zen", PAID),
        agent("go", GO),
        agent("lobby", OTHER, { lobby: true }),
        agent("free", FREE),
        agent("seeded", "opencode/seeded", { officeFree: true }),
        agent("gate", "gate/model"),
      ],
      schedules: [schedule("s-go", GO), schedule("s-free", FREE)],
    });
    expect(f.noKey("zen")).toBe(true);
    expect(f.cards()).toEqual({
      [KEY_CARD]: "key_missing: go lobby zen | s-go",
    });
    expect(f.entry()!.page!.key).toBe(OPENCODE_KEY_OFFICE.feature);
  });

  // A key with a balance and no OpenCode Go plan works on opencode/.
  it("a key that cannot pay: only the provider that refused it, which only that provider's turn ends", () => {
    const f = fixture({
      agents: [agent("zen", PAID), agent("go", GO), agent("free", FREE)],
      schedules: [schedule("s-go", GO), schedule("s-zen", PAID)],
    });
    f.s.keys.key = "k1";
    expect(f.cannotPay("go", GO)).toBe(true);
    expect(f.cards()).toEqual({
      [KEY_CARD]: "key_cannot_pay opencode-go: go | s-go",
    });
    f.works(PAID);
    f.check();
    expect(Object.keys(f.cards())).toEqual([KEY_CARD]);

    expect(f.cannotPay("zen", PAID)).toBe(true);
    expect(f.cards()).toEqual({
      [KEY_CARD]:
        "key_cannot_pay opencode-go: go | s-go; key_cannot_pay opencode: zen | s-zen",
    });
    f.works(GO);
    expect(f.cards()).toEqual({
      [KEY_CARD]: "key_cannot_pay opencode: zen | s-zen",
    });
  });

  it("says whether the key that cannot pay is the office's", () => {
    const f = fixture();
    f.s.keys = { key: "k1", office: true, fallback: null };
    f.cannotPay();
    expect(f.cards()[KEY_CARD]).toEndWith("office key");
  });

  it("all gone models of a manager are on one card, apart from the key's card", () => {
    const f = fixture({
      agents: [agent("a1", PAID), agent("a2", OTHER), agent("a3", GO)],
    });
    f.s.keys.key = "k1";
    f.gone("a1");
    const { id } = f.entry()!;
    expect(f.gone("a2", OTHER)).toBe(true);
    f.cannotPay("a3", GO);
    expect(f.cards()).toEqual({
      [MODEL_CARD]:
        "model_gone opencode/other: a2 | ; model_gone opencode/paid: a1 | ",
      [KEY_CARD]: "key_cannot_pay opencode-go: a3 | ",
    });
    f.works(PAID);
    expect(f.cards()[MODEL_CARD]).toBe("model_gone opencode/other: a2 | ");
    expect(f.entry("ana", OPENCODE_MODEL_OFFICE.feature)!.id).toBe(id);
  });

  it("follows the agents and schedules at each check, in the same card, and writes nothing when none changed", () => {
    const f = fixture();
    f.gone();
    const { id } = f.entry()!;
    f.s.agents[1].name = "renamed";
    f.s.agents.push(agent("a3", PAID));
    f.s.schedules.push(schedule("s1", PAID));
    f.check();
    expect(f.cards()).toEqual({
      [MODEL_CARD]: "model_gone opencode/paid: a1 a3 renamed | s1",
    });
    expect(f.entry()!.id).toBe(id);
    const before = [f.entry()!.page!.raiseCount, f.s.saves];
    f.check();
    f.check();
    expect([f.entry()!.page!.raiseCount, f.s.saves]).toEqual(before);
    f.restart();
    f.check();
    expect(f.store.listAll().map((e) => e.id)).toEqual([id]);
  });
});

describe("a failure that no card covers", () => {
  for (const raise of ["unsaved", "refused"] as const)
    it(`when the card did not open (${raise}), and a later check opens it`, () => {
      const f = fixture();
      f.s.raise = raise;
      expect(f.gone()).toBe(false);
      expect(f.cards()).toEqual({});
      f.s.raise = "works";
      f.check();
      expect(Object.keys(f.cards())).toEqual([MODEL_CARD]);
      expect(f.gone("a2")).toBe(true);
    });

  it("when the asks cannot be read", () => {
    const f = fixture();
    f.s.asksUnreadable = true;
    expect(f.gone()).toBe(false);
  });

  // The turn ran on a server from before the member saved the key.
  it("when the cause is over already", () => {
    const f = fixture();
    f.s.keys.key = "k2";
    expect(f.noKey()).toBe(false);
    expect(f.cannotPay()).toBe(false);
    f.check();
    expect(f.cards()).toEqual({});
    // The office key that the fallback can go to is a key of theirs too.
    f.s.keys.fallback = "k1";
    expect(f.cannotPay()).toBe(true);
  });
});

describe("a dismissed card", () => {
  it("stays away for its cause, also after a restart, and still covers its failures", () => {
    const f = fixture();
    f.gone();
    f.dismiss();
    f.check();
    f.restart();
    f.check();
    expect(f.gone("a2")).toBe(true);
    f.s.agents.push(agent("a3", PAID));
    f.check();
    expect(f.cards()).toEqual({});
  });

  it("a new cause opens a card that lists only itself, and the old cause is new after its end", () => {
    const f = fixture({ agents: [agent("a1", PAID), agent("a2", OTHER)] });
    f.gone();
    f.dismiss();
    expect(f.gone("a2", OTHER)).toBe(true);
    expect(f.cards()).toEqual({
      [MODEL_CARD]: "model_gone opencode/other: a2 | ",
    });
    f.works(PAID);
    f.gone("a1");
    expect(f.cards()).toEqual({
      [MODEL_CARD]:
        "model_gone opencode/other: a2 | ; model_gone opencode/paid: a1 | ",
    });
  });
});

describe("the end of a cause", () => {
  // [name, the open cause, what happens, whether the card closes]
  const cases: [string, (f: Fixture) => void, (f: Fixture) => void, boolean][] =
    [
      ["a turn on the model", (f) => f.gone(), (f) => f.works(PAID), true],
      [
        "a turn on another model",
        (f) => f.gone(),
        (f) => f.works(OTHER),
        false,
      ],
      [
        "a turn from before the cause",
        (f) => f.gone(),
        (f) => f.works(PAID, 999),
        false,
      ],
      [
        "another member's turn",
        (f) => f.gone(),
        (f) => f.works(PAID, f.s.now + 1, "ben"),
        false,
      ],
      ["a paid turn with no key", (f) => f.noKey(), (f) => f.works(GO), true],
      [
        "a free turn with no key",
        (f) => f.noKey(),
        (f) => f.works(FREE),
        false,
      ],
      [
        "another provider's turn with no key",
        (f) => f.noKey(),
        (f) => f.works("gate/model"),
        false,
      ],
      [
        "the key is saved",
        (f) => f.noKey(),
        (f) => {
          f.s.keys.key = "k1";
        },
        true,
      ],
      [
        "another key is saved",
        (f) => {
          f.s.keys.key = "k1";
          f.cannotPay();
        },
        (f) => {
          f.s.keys.key = "k2";
        },
        true,
      ],
      [
        "the key is removed",
        (f) => {
          f.s.keys.key = "k1";
          f.cannotPay();
        },
        (f) => {
          f.s.keys.key = null;
        },
        true,
      ],
      // Both keys cannot pay: the member's own is tried again each day.
      [
        "the fallback goes to the office key",
        (f) => {
          f.s.keys.key = "k1";
          f.cannotPay();
        },
        (f) => {
          f.s.keys.fallback = "k9";
        },
        false,
      ],
      [
        "the variables cannot be read",
        (f) => f.noKey(),
        (f) => {
          f.s.keysUnreadable = true;
        },
        false,
      ],
      [
        "no agent is on the model",
        (f) => f.gone(),
        (f) => {
          for (const a of f.s.agents) a.model = OTHER;
        },
        true,
      ],
      [
        "the agents are removed",
        (f) => f.gone(),
        (f) => {
          f.s.agents = [];
        },
        true,
      ],
      [
        "another manager gets the agents",
        (f) => f.gone(),
        (f) => {
          for (const a of f.s.agents) a.userId = "ben";
        },
        true,
      ],
      // A boot before the agents are loaded has an empty list too.
      [
        "the office is not loaded",
        (f) => f.gone(),
        (f) => {
          f.s.agents = [];
          f.s.ready = false;
        },
        false,
      ],
    ];
  for (const [name, open, change, closes] of cases)
    it(`${name}: the card ${closes ? "closes" : "stays"}`, () => {
      const f = fixture();
      open(f);
      expect(Object.keys(f.cards())).toHaveLength(1);
      change(f);
      f.check();
      expect(Object.keys(f.cards())).toHaveLength(closes ? 0 : 1);
      if (closes) expect(JSON.parse(f.s.saved)).toEqual([]);
    });

  it("each fallback key change leaves the same card: it does not open again", () => {
    const f = fixture();
    f.s.keys = { key: "k1", office: false, fallback: "k9" };
    f.cannotPay("a1", PAID, { key: "k9" });
    const { id } = f.entry()!;
    f.cannotPay("a1", PAID, { key: "k1" });
    f.check();
    expect(f.store.listAll().map((e) => e.id)).toEqual([id]);
  });
});

describe("the daily check", () => {
  const found = (
    f: Fixture,
    status: "listed" | "gone",
    userId: string | null = "ana",
    startedAt = f.s.now + 1,
  ) => f.out().checked({ userId, model: PAID, status, startedAt });

  it("opens a card for a model that is gone, and closes it when the model is back", () => {
    const f = fixture({ agents: [], schedules: [schedule("s1", PAID)] });
    found(f, "gone", null);
    expect(f.cards()).toEqual({});
    found(f, "gone");
    expect(f.cards()).toEqual({
      [MODEL_CARD]: "model_gone opencode/paid:  | s1",
    });
    found(f, "listed");
    expect(f.cards()).toEqual({});
  });

  it("closes the card of a failed turn when the model is listed again, also after a restart", () => {
    const f = fixture();
    f.gone();
    expect(Object.keys(f.cards())).toEqual([MODEL_CARD]);
    f.restart();
    found(f, "listed");
    expect(f.cards()).toEqual({});
  });

  // The check reads one folder after the other and tells its results at the
  // end, so its list can be older than the failure.
  it("keeps the card of a turn that failed after the check started, until the next check", () => {
    const f = fixture();
    const startedAt = f.s.now;
    f.s.now += 5;
    f.gone();
    found(f, "listed", "ana", startedAt);
    expect(Object.keys(f.cards())).toEqual([MODEL_CARD]);
    found(f, "listed");
    expect(f.cards()).toEqual({});
  });

  it("brings the free models up to date, but not from a list that did not load", () => {
    const f = fixture({ agents: [agent("a1", PAID), agent("a2", OTHER)] });
    f.noKey();
    f.out().freeModelsListed("ana", [FREE, OTHER]);
    f.check();
    expect(f.cards()).toEqual({ [KEY_CARD]: "key_missing: a1 | " });
    f.out().freeModelsListed("ana", []);
    f.out().freeModelsListed("ben", [FREE, PAID, OTHER]);
    f.check();
    expect(f.cards()).toEqual({ [KEY_CARD]: "key_missing: a1 | " });
    // A later failed turn brings a newer list.
    f.noKey("a1", PAID, { freeModels: [FREE] });
    expect(f.cards()).toEqual({ [KEY_CARD]: "key_missing: a1 a2 | " });
  });
});

it("an agent is down while its cause lasts, also when the card was dismissed", () => {
  const f = fixture({
    agents: [agent("a1", PAID), agent("a2", OTHER)],
  });
  expect(f.out().isDown("a1")).toBe(false);
  f.gone();
  expect(["a1", "a2"].map((id) => f.out().isDown(id))).toEqual([true, false]);
  f.dismiss();
  f.check();
  expect(f.out().isDown("a1")).toBe(true);
  f.works(PAID);
  expect(f.out().isDown("a1")).toBe(false);
});

describe("when something cannot be read or saved", () => {
  it("asks that cannot be read are not a dismissed card", () => {
    const f = fixture();
    f.gone();
    f.s.asksUnreadable = true;
    f.s.agents.push(agent("a3", PAID));
    f.check();
    f.s.asksUnreadable = false;
    f.check();
    expect(f.cards()).toEqual({
      [MODEL_CARD]: "model_gone opencode/paid: a1 a2 a3 | ",
    });
  });

  it("records that cannot be saved bring no second card, and leave none open for good", () => {
    const f = fixture();
    f.s.failSave = true;
    expect(f.gone()).toBe(true);
    f.dismiss();
    expect(f.gone("a2")).toBe(true);
    expect(f.cards()).toEqual({});
    // The next process has no record of the open card.
    f.works(PAID);
    f.gone();
    expect(Object.keys(f.cards())).toEqual([MODEL_CARD]);
    f.restart();
    f.check();
    expect(f.cards()).toEqual({});
  });
});
