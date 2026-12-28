import { describe, expect, test } from "bun:test";
import {
  auditMarks,
  checkActs,
  type AuditEntry,
  type RoleActor,
} from "./audit-marks.ts";
import type { Act, SourceRoute } from "./types.ts";

const ACTORS: RoleActor[] = [
  { role: "pack", kind: "member", id: "u-pack", userId: "u-pack" },
  // Two tokens of one member.
  { role: "token-1", kind: "api_token", id: "t-1", userId: "u-tokens" },
  { role: "token-2", kind: "api_token", id: "t-2", userId: "u-tokens" },
  { role: "agent", kind: "agent", id: "a-1", userId: "u-stops" },
];
const ACTS: Act[] = [
  {
    item: "closed-agent",
    opIds: ["agents.stop", "agents.move"],
    target: "a-closed",
  },
  { item: "office", opIds: ["office.set"], target: null },
  {
    item: "for-agents",
    opIds: ["pager.raise"],
    target: null,
    byDesign: ["agent"],
  },
];

const entry = (
  kind: string,
  id: string,
  operation: string,
  { targets = [] as string[], ownerId = undefined as string | undefined } = {},
): AuditEntry => ({
  sequence: 1,
  actor: { kind, id, name: id, ...(ownerId ? { ownerId } : {}) },
  operation,
  targets,
});
const read = (entries: AuditEntry[], acts = ACTS) => {
  const got = auditMarks({
    entries,
    actors: ACTORS,
    acts,
    marks: ACTORS.map(({ role }) => ({ role, mark: `mark-${role}` })),
    quiet: ["u-owner", "u-keeper"],
  });
  return {
    marks: got.marks.map((m) => `${m.mark} ${m.item} ${m.opId}`).sort(),
    unplaced: got.unplaced,
  };
};
const NOTHING = { marks: [], unplaced: [] };
const closed = { targets: ["other", "a-closed"] };

describe("an entry by the login of a role", () => {
  test("is its mark in the item whose operation and target it names", () => {
    expect(
      read([
        entry("member", "u-pack", "agents.move", closed),
        entry("api_token", "t-2", "agents.stop", {
          ...closed,
          ownerId: "u-tokens",
        }),
        entry("agent", "a-1", "office.set", {
          targets: ["any"],
          ownerId: "u-stops",
        }),
      ]),
    ).toEqual({
      marks: [
        "mark-agent office office.set",
        "mark-pack closed-agent agents.move",
        "mark-token-2 closed-agent agents.stop",
      ],
      unplaced: [],
    });
  });

  test("names the target also in a file of it, and in other letters", () => {
    const names = (target: string, ...targets: string[]) =>
      read(
        [entry("member", "u-pack", "x.set", { targets })],
        [{ item: "x", opIds: ["x.set"], target }],
      ).marks.length;
    // An upload names its file after the agent.
    expect(names("a-closed", "a-closed/note.txt")).toBe(1);
    expect(names("a-closed", "a-closed-2", "x/a-closed")).toBe(0);
    // A file of a room chat: "room-chats/<room>/<file>".
    expect(names("room-chats/r-1", "room-chats/r-1/plan.png")).toBe(1);
    expect(names("room-chats/r-1", "room-chats/r-2/plan.png")).toBe(0);
    // The log has a member's name as the caller wrote it in the address.
    expect(names("Keeper", "keeper")).toBe(1);
    expect(names("Keeper", "KEEPER")).toBe(1);
  });

  test("with another target or another operation is nothing", () => {
    expect(
      read([
        entry("member", "u-pack", "agents.move", { targets: ["a-own"] }),
        entry("member", "u-pack", "agents.say", closed),
      ]),
    ).toEqual(NOTHING);
  });

  test("is a mark in each item that it names", () => {
    const both = [
      ...ACTS,
      { item: "moves", opIds: ["agents.move"], target: null },
    ];
    expect(
      read([entry("member", "u-pack", "agents.move", closed)], both).marks,
    ).toEqual([
      "mark-pack closed-agent agents.move",
      "mark-pack moves agents.move",
    ]);
  });

  test("of a kind that may do it by design is nothing; of another kind it is a mark", () => {
    expect(
      read([entry("agent", "a-1", "pager.raise", { ownerId: "u-stops" })]),
    ).toEqual(NOTHING);
    expect(read([entry("member", "u-pack", "pager.raise")]).marks).toEqual([
      "mark-pack for-agents pager.raise",
    ]);
  });
});

describe("an entry by a login of no role", () => {
  test("goes to the one role of its owner", () => {
    expect(
      read([
        entry("cronjob", "c-9", "office.set", { ownerId: "u-pack" }),
        entry("agent", "a-9", "agents.stop", { ...closed, ownerId: "u-stops" }),
      ]),
    ).toEqual({
      marks: [
        "mark-agent closed-agent agents.stop",
        "mark-pack office office.set",
      ],
      unplaced: [],
    });
  });

  test("on an act is unplaced when no role, or more than one, has its owner", () => {
    const entries = [
      entry("agent", "a-9", "agents.stop", { ...closed, ownerId: "u-tokens" }),
      entry("app", "app-9", "office.set", { ownerId: "u-new" }),
      entry("setup", "setup", "office.set"),
      // The id of a role, and another kind of login.
      entry("agent", "t-1", "office.set"),
    ];
    expect(read(entries)).toEqual({ marks: [], unplaced: entries });
  });

  test("on no act is nothing", () => {
    expect(
      read([
        entry("agent", "a-9", "agents.say", { ownerId: "u-tokens" }),
        entry("setup", "setup", "agents.stop", { targets: ["a-own"] }),
      ]),
    ).toEqual(NOTHING);
  });
});

// The owner and the keeper do nothing after the seed: another holds their login.
test("an entry of a quiet member is unplaced once, whatever it does", () => {
  const entries = [
    entry("member", "u-owner", "office.set"),
    entry("member", "u-keeper", "browserExtension.pair", { targets: ["b-1"] }),
    entry("agent", "a-keeper", "agents.say", { ownerId: "u-keeper" }),
    // By design for an agent of a role, not for the keeper's.
    entry("agent", "a-keeper", "pager.raise", { ownerId: "u-keeper" }),
  ];
  const both = [
    ...ACTS,
    { item: "again", opIds: ["office.set"], target: null },
  ];
  expect(read(entries, both)).toEqual({ marks: [], unplaced: entries });
});

describe("checkActs", () => {
  const route = (opId: string, audited: boolean): SourceRoute => ({
    opId,
    method: "POST",
    path: "/",
    public: false,
    area: null,
    guard: "g",
    audited,
  });
  const check = (...opIds: string[]) =>
    checkActs({ routes: [route("a.set", true), route("a.mark", false)] }, [
      { item: "i", opIds, target: null },
    ]);

  test("takes audited routes and the terminal frames", () => {
    check("a.set", "terminal.open", "terminal.join");
  });

  test("names an operation that leaves no entry, and one that is not there", () => {
    expect(() => check("a.set", "a.mark")).toThrow("a.mark");
    expect(() => check("a.set", "a.gone")).toThrow("a.gone");
  });
});
