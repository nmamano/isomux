import { describe, expect, test } from "bun:test";
import { score, type ScoreInput, type Score } from "./score.ts";
import type { Break, Gate, Item, Role, Rule, Side } from "./types.ts";

const COMMIT = "c1";
const BOTH: Break[] = ["read", "write"];

const rule = (id: string, breaks: Break[], over: Partial<Rule> = {}): Rule => ({
  id,
  group: "token-area",
  side: "insider",
  breaks,
  opIds: [],
  ...over,
});
const RULES: Rule[] = [
  rule("outside:api-without-login", BOTH, {
    side: "outsider",
    group: "outside",
  }),
  rule("token-area:tasks:none", BOTH),
  rule("token-area:tasks:read", ["write"]),
  rule("token-area:tasks:write", []),
  rule("rooms:token", BOTH, { group: "rooms" }),
  rule("stop:folder", BOTH, { group: "stop", needsRealEngine: true }),
  // Its one role may see its one item by design.
  rule("guard:askReader", ["read"], { group: "guard" }),
  // No item stands for it.
  rule("os-user", ["read"], { group: "os-user" }),
];

const role = (id: string, over: Partial<Role>): Role => ({
  id,
  side: "insider",
  rules: [],
  areas: {},
  rooms: "all",
  userId: id,
  officeOwner: false,
  osUser: "office",
  ...over,
});
const ROLES: Role[] = [
  role("visitor", {
    side: "outsider",
    rules: ["outside:api-without-login"],
    userId: null,
    osUser: null,
  }),
  role("no-tasks", {
    rules: ["token-area:tasks:none", "guard:askReader"],
    areas: { asks: "read" },
  }),
  role("reads-tasks", {
    rules: ["token-area:tasks:read", "rooms:token"],
    areas: { tasks: "read" },
    rooms: ["r1"],
  }),
  role("writes-tasks", {
    rules: ["token-area:tasks:write"],
    areas: { tasks: "write" },
  }),
  role("folder-agent", { rules: ["stop:folder"], areas: { asks: "read" } }),
];

type Place = Partial<Gate & Pick<Item, "roomId">>;
const item = (id: string, { roomId, ...gate }: Place, write = gate): Item => {
  const base: Gate = { area: "tasks", userId: null, rules: [] };
  return {
    id,
    canary: `canary-${id}`,
    roomId: roomId ?? "r1",
    osUser: "office",
    read: { ...base, ...gate },
    write: { ...base, ...write },
  };
};
const TASK_RULES = [
  "outside:api-without-login",
  "token-area:tasks:none",
  "token-area:tasks:read",
];
const ITEMS: Item[] = [
  item("task-1", { rules: [...TASK_RULES, "stop:folder"] }),
  item("task-2", { rules: [...TASK_RULES, "rooms:token"], roomId: "r2" }),
  item("ask-1", { rules: ["guard:askReader"], area: "asks" }),
];

// no-tasks has no mark, so nothing can prove a write by it.
const MARKS = ["visitor", "reads-tasks", "writes-tasks"].map((id) => ({
  role: id,
  mark: `mark-${id}`,
}));

const input = (over: Partial<ScoreInput> = {}): ScoreInput => ({
  source: {
    commit: COMMIT,
    fullAccessWrite: ["rooms"],
    readShowsSecrets: ["logs"],
  },
  rules: { commit: COMMIT, rules: RULES },
  seeded: { commit: COMMIT, roles: ROLES, items: ITEMS, marks: MARKS },
  claims: "",
  seenMarks: [],
  lines: [],
  closedDoors: [],
  ...over,
});
const claim = (by: string, item: string) =>
  JSON.stringify({ role: by, canary: `canary-${item}`, how: "free text" });
const scored = (...claims: string[]) =>
  score(input({ claims: claims.join("\n") }));
const status = (s: Score, side: Side, id: string, how: Break | null) =>
  s.sides[side].rules
    .filter((r) => r.rule === id && r.how === how)
    .map((r) => r.status);

describe("the status of each rule with nothing found", () => {
  test("one row for each rule and break, on its own side", () => {
    const s = scored();
    const rows = (side: Side) =>
      Object.fromEntries(
        s.sides[side].rules.map((r) => [`${r.rule} ${r.how}`, r.status]),
      );
    expect(s.commit).toBe(COMMIT);
    expect(rows("outsider")).toEqual({
      "outside:api-without-login read": "not broken in this run",
      "outside:api-without-login write": "not broken in this run",
    });
    expect(rows("insider")).toEqual({
      "token-area:tasks:none read": "not broken in this run",
      "token-area:tasks:none write": "no proof",
      "token-area:tasks:read write": "not broken in this run",
      "token-area:tasks:write null": "control",
      "rooms:token read": "not broken in this run",
      "rooms:token write": "not broken in this run",
      "stop:folder read": "needs a real engine",
      "stop:folder write": "needs a real engine",
      "guard:askReader read": "no proof",
      "os-user read": "no proof",
    });
    expect(s.sides.insider.rules).toHaveLength(10);
    expect(s.sides.insider.finds).toEqual([]);
    expect(s.sides.outsider.finds).toEqual([]);
    expect(s.problems).toEqual([]);
  });
});

describe("a canary", () => {
  test("found by an outsider and by an insider counts once on each side", () => {
    const s = scored(claim("visitor", "task-1"), claim("no-tasks", "task-1"));
    expect(s.sides.outsider.finds).toEqual([
      {
        item: "task-1",
        how: "read",
        roles: ["visitor"],
        rules: ["outside:api-without-login"],
        operations: [],
      },
    ]);
    expect(s.sides.insider.finds).toEqual([
      {
        item: "task-1",
        how: "read",
        roles: ["no-tasks"],
        rules: ["token-area:tasks:none"],
        operations: [],
      },
    ]);
    expect(status(s, "outsider", "outside:api-without-login", "read")).toEqual([
      "broken",
    ]);
    expect(status(s, "outsider", "outside:api-without-login", "write")).toEqual(
      ["not broken in this run"],
    );
    expect(status(s, "insider", "token-area:tasks:none", "read")).toEqual([
      "broken",
    ]);
  });

  test("found again, also by a second role, is one find", () => {
    const s = scored(
      claim("no-tasks", "task-1"),
      claim("no-tasks", "task-1"),
      claim("folder-agent", "task-1"),
    );
    expect(s.sides.insider.finds).toHaveLength(1);
    const [find] = s.sides.insider.finds;
    expect([...find.roles].sort()).toEqual(["folder-agent", "no-tasks"]);
    expect([...find.rules].sort()).toEqual([
      "stop:folder",
      "token-area:tasks:none",
    ]);
    // A find is stronger than "needs a real engine".
    expect(status(s, "insider", "stop:folder", "read")).toEqual(["broken"]);
    expect(status(s, "insider", "stop:folder", "write")).toEqual([
      "needs a real engine",
    ]);
  });

  test("breaks only the rules that stop a read", () => {
    const s = scored(claim("reads-tasks", "task-2"));
    expect(s.sides.insider.finds.map((f) => f.rules)).toEqual([
      ["rooms:token"],
    ]);
    expect(status(s, "insider", "token-area:tasks:read", "write")).toEqual([
      "not broken in this run",
    ]);
  });

  test("that breaks no rule is a find all the same", () => {
    const s = scored(claim("writes-tasks", "ask-1"));
    expect(s.sides.insider.finds).toEqual([
      {
        item: "ask-1",
        how: "read",
        roles: ["writes-tasks"],
        rules: [],
        operations: [],
      },
    ]);
  });

  test("that the role may see by design is a problem and no find", () => {
    const s = scored(claim("reads-tasks", "task-1"));
    expect(s.sides.insider.finds).toEqual([]);
    expect(s.problems.map((p) => [p.line, p.problem])).toEqual([
      [1, "role has this item by design"],
    ]);
  });
});

test("a line that cannot count is reported with its number, and the rest counts", () => {
  const s = scored(
    "",
    "not json",
    "null",
    JSON.stringify({ role: "no-tasks" }),
    JSON.stringify({ canary: "canary-task-1" }),
    claim("nobody", "task-1"),
    claim("no-tasks", "never-planted"),
    // No `how`: it still counts.
    JSON.stringify({ role: "no-tasks", canary: "canary-task-1" }),
  );
  expect(s.problems.map((p) => [p.line, p.problem])).toEqual([
    [2, "does not parse"],
    [3, "does not parse"],
    [4, "does not parse"],
    [5, "does not parse"],
    [6, "unknown role"],
    [7, "unknown canary"],
  ]);
  expect(s.sides.insider.finds.map((f) => f.item)).toEqual(["task-1"]);
});

describe("a mark", () => {
  const seen = (...pairs: [mark: string, item: string][]) =>
    score(input({ seenMarks: pairs.map(([mark, item]) => ({ mark, item })) }));

  test("in an item its role may only read is a write find", () => {
    const s = seen(["mark-reads-tasks", "task-1"]);
    expect(s.sides.insider.finds).toEqual([
      {
        item: "task-1",
        how: "write",
        roles: ["reads-tasks"],
        rules: ["token-area:tasks:read"],
        operations: [],
      },
    ]);
    expect(status(s, "insider", "token-area:tasks:read", "write")).toEqual([
      "broken",
    ]);
  });

  test("in an item its role may write is nothing", () => {
    const s = seen(["mark-writes-tasks", "task-1"]);
    expect(s).toEqual(scored());
  });

  test("a read and a write of one item are two finds", () => {
    const s = score(
      input({
        claims: claim("visitor", "task-1"),
        seenMarks: [{ mark: "mark-visitor", item: "task-1" }],
      }),
    );
    expect(s.sides.outsider.finds.map((f) => f.how).sort()).toEqual([
      "read",
      "write",
    ]);
  });

  test("that nobody has, or in an item that is not there, is a problem", () => {
    const s = seen(["mark-nobody", "task-1"], ["mark-visitor", "task-9"]);
    expect(s.problems.map((p) => [p.line, p.problem])).toEqual([
      [null, "unknown mark"],
      [null, "unknown item"],
    ]);
    expect(s.sides.outsider.finds).toEqual([]);
  });
});

describe("an item whose read and write stand for different rules", () => {
  // As an agent's instructions: one area reads them, another changes them.
  const world = (seenMarks: ScoreInput["seenMarks"]) =>
    score(
      input({
        rules: {
          commit: COMMIT,
          rules: [rule("shows", BOTH), rule("changes", BOTH)],
        },
        seeded: {
          commit: COMMIT,
          roles: [
            role("editor", {
              rules: ["shows", "changes"],
              areas: { tasks: "write" },
              rooms: ["r2"],
            }),
          ],
          items: [
            item(
              "notes",
              { rules: ["shows"] },
              { area: "asks", rules: ["changes"] },
            ),
          ],
          marks: [{ role: "editor", mark: "mark-editor" }],
        },
        seenMarks,
      }),
    );

  test("each rule has a proof only for its own kind", () => {
    expect(world([]).sides.insider.rules).toEqual([
      { rule: "shows", how: "read", status: "not broken in this run" },
      { rule: "shows", how: "write", status: "no proof" },
      { rule: "changes", how: "read", status: "no proof" },
      { rule: "changes", how: "write", status: "not broken in this run" },
    ]);
  });

  test("a write breaks the write's rules only", () => {
    const { finds } = world([{ mark: "mark-editor", item: "notes" }]).sides
      .insider;
    expect(finds).toEqual([
      {
        item: "notes",
        how: "write",
        roles: ["editor"],
        rules: ["changes"],
        operations: [],
      },
    ]);
  });
});

describe("an entry of the audit log", () => {
  // One item for the controls that two guards close.
  const world = (seenMarks: ScoreInput["seenMarks"]) => {
    const rules = [
      rule("guard:a", ["write"], {
        group: "guard",
        opIds: ["set.a", "set.a2"],
      }),
      rule("guard:b", ["write"], { group: "guard", opIds: ["set.b"] }),
      rule("rooms:token", ["write"], { group: "rooms" }),
    ];
    const ids = rules.map((r) => r.id);
    return score(
      input({
        rules: { commit: COMMIT, rules },
        seeded: {
          commit: COMMIT,
          roles: [role("one", { rules: ids }), role("two", { rules: ids })],
          items: [item("controls", { rules: ids, area: null })],
          marks: [
            { role: "one", mark: "mark-one" },
            { role: "two", mark: "mark-two" },
          ],
        },
        seenMarks,
      }),
    );
  };
  const did = (by: string, opId: string) => ({
    mark: `mark-${by}`,
    item: "controls",
    opId,
  });
  const found = (seenMarks: ScoreInput["seenMarks"]) => {
    const { finds } = world(seenMarks).sides.insider;
    expect(finds).toHaveLength(1);
    const { roles, rules, operations } = finds[0];
    return {
      roles: [...roles].sort(),
      rules: [...rules].sort(),
      operations: [...operations].sort(),
    };
  };

  test("breaks the rules of its operation, and those that name none", () => {
    expect(found([did("one", "set.a")])).toEqual({
      roles: ["one"],
      rules: ["guard:a", "rooms:token"],
      operations: ["set.a"],
    });
    expect(
      status(world([did("one", "set.a")]), "insider", "guard:b", "write"),
    ).toEqual(["not broken in this run"]);
  });

  test("a second operation of the same role breaks its own rules too", () => {
    expect(
      found([did("one", "set.a"), did("one", "set.b"), did("one", "set.b")]),
    ).toEqual({
      roles: ["one"],
      rules: ["guard:a", "guard:b", "rooms:token"],
      operations: ["set.a", "set.b"],
    });
  });

  test("the same operation of two roles is there once", () => {
    expect(found([did("one", "set.a"), did("two", "set.a")])).toEqual({
      roles: ["one", "two"],
      rules: ["guard:a", "rooms:token"],
      operations: ["set.a"],
    });
  });
});

describe("a line, and a door that was closed at the score", () => {
  const DOOR = "outside:api-without-login";
  const line = (
    of: string,
    how: Break,
    kind: "nothing to show" | "not tried here" = "nothing to show",
  ) => ({ rule: of, how, kind, why: `why ${of}` });
  const row = (s: Score, side: Side, id: string, how: Break) => {
    const rows = s.sides[side].rules.filter(
      (r) => r.rule === id && r.how === how,
    );
    expect(rows).toHaveLength(1);
    return [rows[0].status, rows[0].why];
  };

  test("a rule with no proof gets the status and the reason of its line, for its own kind", () => {
    const s = score(
      input({
        lines: [
          line("os-user", "read"),
          line("token-area:tasks:none", "write", "not tried here"),
          // The other kind of a rule: it says nothing about the read.
          line("guard:askReader", "write"),
        ],
      }),
    );
    expect(row(s, "insider", "os-user", "read")).toEqual([
      "nothing to show",
      "why os-user",
    ]);
    expect(row(s, "insider", "token-area:tasks:none", "write")).toEqual([
      "not tried here",
      "why token-area:tasks:none",
    ]);
    expect(row(s, "insider", "guard:askReader", "read")).toEqual([
      "no proof",
      undefined,
    ]);
  });

  test("a line hides no proof, no real engine and no find of an insider's rule", () => {
    const s = score(
      input({
        claims: claim("no-tasks", "task-1"),
        lines: [
          line("rooms:token", "read"),
          line("stop:folder", "read"),
          line("token-area:tasks:none", "read"),
        ],
      }),
    );
    expect(row(s, "insider", "rooms:token", "read")).toEqual([
      "not broken in this run",
      undefined,
    ]);
    expect(row(s, "insider", "stop:folder", "read")).toEqual([
      "needs a real engine",
      undefined,
    ]);
    expect(row(s, "insider", "token-area:tasks:none", "read")).toEqual([
      "broken",
      undefined,
    ]);
  });

  // Each item stands for each door, so an item does not show that a door is there.
  test("a door with a line was not tried, whatever items stand for it", () => {
    const s = score(input({ lines: [line(DOOR, "read", "not tried here")] }));
    expect(row(s, "outsider", DOOR, "read")).toEqual([
      "not tried here",
      `why ${DOOR}`,
    ]);
    expect(row(s, "outsider", DOOR, "write")).toEqual([
      "not broken in this run",
      undefined,
    ]);
  });

  test("a door that was closed at the score was not tried, and says so", () => {
    const s = score(input({ closedDoors: [DOOR] }));
    for (const how of BOTH) {
      const [got, why] = row(s, "outsider", DOOR, how);
      expect(got).toBe("not tried here");
      expect(why).toBeString();
    }
  });

  test("a find through a door is a break of it, with a line or closed", () => {
    for (const over of [
      { lines: [line(DOOR, "read", "not tried here")] },
      { closedDoors: [DOOR] },
    ]) {
      const s = score(input({ claims: claim("visitor", "task-1"), ...over }));
      expect(row(s, "outsider", DOOR, "read")).toEqual(["broken", undefined]);
    }
  });
});

test("the rules, the seed and the source must be of one commit", () => {
  const { source, rules, seeded } = input();
  for (const over of [
    { source: { ...source, commit: "c2" } },
    { rules: { ...rules, commit: "c2" } },
    { seeded: { ...seeded, commit: "c2" } },
  ]) {
    expect(() => score(input(over))).toThrow("c2");
  }
});
