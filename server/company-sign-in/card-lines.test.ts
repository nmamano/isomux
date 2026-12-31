// The lines that the owners' two list cards of company sign-in hold (task
// 557ce78d): who reads them, and when a card goes out again.
//
// What this freezes:
//   - only an office owner's row has them, and only on a card with a list: they
//     say how many members are paused, which an agent must not learn;
//   - a line has a button for a member only where the card draws one;
//   - a card goes out again for a change alone, and nothing here can stop the
//     check that calls it.
//
// The real lists and pushes are in test-support/company-sign-in-list.test.ts
// and company-sign-in-owners.test.ts.

import { describe, expect, it, spyOn } from "bun:test";
import type { AskAudienceDeps } from "../ask-audience.ts";
import { askAgentWire, askMemberWire } from "../ask-wire.ts";
import type { AskEntry } from "../../shared/types.ts";
import {
  COMPANY_SIGN_IN_OFFICE,
  PAUSED_CARD_KEY,
  SEATS_CARD_KEY,
  WAITING_CARD_KEY,
  type CompanyListCard,
} from "./card-keys.ts";
import * as accounts from "./accounts.ts";
import { companyCardLines, createCardLinesSender } from "./card-lines.ts";
import * as paused from "./paused.ts";
import * as waiting from "./waiting.ts";
import { COMPANY_LINES_MAX } from "../../shared/company-sign-in.ts";

const card = (id: string, key: string, over: object = {}) =>
  ({
    id,
    memberUserId: "olga",
    prompt: "Company sign-in",
    createdAt: 1,
    updatedAt: 1,
    office: COMPANY_SIGN_IN_OFFICE,
    page: { key, state: "quiet", delivery: {} },
    ...over,
  }) as unknown as AskEntry;
const PAUSED = card("paused01", PAUSED_CARD_KEY);
const WAITING = card("waiting1", WAITING_CARD_KEY);
const SEATS = card("seats001", SEATS_CARD_KEY);
// Another feature's page with the same key.
const OTHER = card("other001", PAUSED_CARD_KEY, {
  office: { feature: "backups", name: "Backups" },
});
type Lines = Record<CompanyListCard, boolean[] | undefined>;

describe("the row of a card", () => {
  const audience = (lines: Lines): AskAudienceDeps => ({
    isOfficeOwner: (id) => id === "olga",
    agentRoomId: () => null,
    canSeeRoom: () => true,
    roomHidden: () => false,
    roomMemberIds: () => [],
    agentManagerId: () => undefined,
    companyLines: (which) => lines[which],
  });
  const LINES: Lines = { paused: [true, false], waiting: [false] };
  const read = (entry: AskEntry, readerId?: string | null, lines = LINES) => {
    const wire = askMemberWire(entry, (id) => id, audience(lines), readerId);
    return "companyLines" in wire ? wire.companyLines : "absent";
  };

  it("has the lines of its own list, for an office owner alone", () => {
    expect({
      paused: read(PAUSED, "olga"),
      waiting: read(WAITING, "olga"),
      noList: read(SEATS, "olga"),
      otherFeature: read(OTHER, "olga"),
      member: read(PAUSED, "mia"),
      nobody: read(PAUSED, null),
      agent: read(PAUSED),
      agentRow:
        "companyLines" in askAgentWire(PAUSED, (id) => id, audience(LINES)),
    }).toEqual({
      paused: [true, false],
      waiting: [false],
      noList: "absent",
      otherFeature: "absent",
      member: "absent",
      nobody: "absent",
      agent: "absent",
      agentRow: false,
    });
  });

  it("has none while nobody knows them, or for an empty list", () => {
    const none: Lines = { paused: undefined, waiting: [] };
    expect([read(PAUSED, "olga", none), read(WAITING, "olga", none)]).toEqual([
      "absent",
      "absent",
    ]);
  });
});

describe("the lines of a list", () => {
  // With both lists as `list`, over records that can be read.
  const lines = (which: CompanyListCard, list: object[]) => {
    const spies = [
      spyOn(accounts, "companyAccountsUnreadable").mockReturnValue(false),
      spyOn(paused, "pausedMembers").mockReturnValue(list as never),
      spyOn(waiting, "waitingPeople").mockReturnValue(list as never),
    ];
    try {
      return companyCardLines(which);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  };

  it("of the paused are cut where the list is full", () => {
    const list = Array.from({ length: COMPANY_LINES_MAX + 3 }, (_, i) => ({
      standing: i === 0 ? "refused" : "hold",
    }));
    expect(lines("paused", list)).toEqual(
      Array.from({ length: COMPANY_LINES_MAX }, (_, i) => i === 0),
    );
  });

  it("have a button for a member only where an owner may connect or restore one", () => {
    const person = (member: string | null, may: object) => ({
      wire: { member, connect: false, restore: false, ...may },
    });
    expect(
      lines("waiting", [
        person("Anna", { connect: true }),
        person("Bea", { restore: true }),
        person("Olga", {}),
        person(null, { connect: true }),
        person(null, {}),
      ]),
    ).toEqual([true, true, false, false, false]);
  });
});

describe("a card goes out again", () => {
  function rig(lines: Lines) {
    const r = {
      lines,
      open: [PAUSED, WAITING, SEATS, OTHER],
      sent: [] as string[],
      fails: false,
      turn: (): string[] => [],
    };
    const sender = createCardLinesSender({
      lines: (which) => r.lines[which],
      openAsks: () => r.open,
      send(entry) {
        r.sent.push(entry.id);
        if (r.fails) throw new Error("fixture: a page is gone");
      },
    });
    r.turn = () => {
      r.sent = [];
      sender.settle();
      return r.sent;
    };
    return r;
  }

  it("when its own list changed since the last turn, to every owner who has it", () => {
    const r = rig({ paused: [true], waiting: [false] });
    // A page that connects reads the lines of then.
    expect(r.turn()).toEqual([]);
    expect(r.turn()).toEqual([]);
    r.open.push(card("paused02", PAUSED_CARD_KEY, { memberUserId: "omar" }));
    r.lines = { ...r.lines, paused: [false] };
    expect(r.turn()).toEqual(["paused01", "paused02"]);
    expect(r.turn()).toEqual([]);
    r.lines = { ...r.lines, waiting: [false, false] };
    expect(r.turn()).toEqual(["waiting1"]);
  });

  it("not while the records cannot be read, and then for a change since before", () => {
    const r = rig({ paused: [true], waiting: [false] });
    r.turn();
    r.lines = { paused: undefined, waiting: undefined };
    expect(r.turn()).toEqual([]);
    r.lines = { paused: [true], waiting: [true] };
    expect(r.turn()).toEqual(["waiting1"]);
  });

  it("and a push that fails stops neither the check nor the other cards", () => {
    const log = spyOn(console, "error").mockImplementation(() => {});
    try {
      const r = rig({ paused: [true], waiting: [false] });
      r.open.push(card("paused02", PAUSED_CARD_KEY, { memberUserId: "omar" }));
      r.turn();
      r.fails = true;
      r.lines = { paused: [false], waiting: [true] };
      expect(r.turn()).toEqual(["paused01", "paused02", "waiting1"]);
    } finally {
      log.mockRestore();
    }
  });
});
