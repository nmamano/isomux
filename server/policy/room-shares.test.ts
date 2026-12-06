// Row 14, the room-folder sharers and the pack folder (task 00d83732 slice
// 14b): an agent that shares its room's folder does not leave the room while
// a sharer is at the folder or web stop (folder.moveShare); a room's folder
// does not change while it is shared and a sharer at a folder stop has a
// manager with no pack (folder.roomChange); a member with a pack sets no
// folder but the one the agent has (folder.packSet, agents.spawn and
// agents.update). Cedar decides on classes and booleans; the sharers
// (roomFolderSharers), the folder compare and sameAgentFolder stay TS.
//
// The oracle is the TS as it decided before the switch, frozen in
// server/test-support/folders-frozen.ts: every sharer list of up to three
// agents from the stops that decide, with and without the agent itself, and
// every pack, folder and request shape. Whole answers are compared, text
// included.

import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { AgentAccess } from "../../shared/agent-access.ts";
import {
  frozenMoveShareRefusal,
  frozenRoomCwdChangeRefusal,
  frozenSpawnPackFolderRefused,
  frozenUpdatePackFolderRefused,
  type FrozenSharer,
} from "../test-support/folders-frozen.ts";
import {
  loadCedarPolicies,
  restoreShippedCedarPolicies,
  setCedarPoliciesForTest,
  shippedPolicyText,
  unloadCedarPoliciesForTest,
} from "./cedar.ts";
import {
  decide,
  onDecision,
  POLICY_ENGINE_ERROR,
  POLICY_FACTS_INVALID,
  type PolicyRequest,
} from "./core.ts";
import {
  isFolderFailure,
  moveShareAnswer,
  packSetAllowed,
  roomChangeAnswer,
  sharerClass,
  type FolderAnswer,
} from "./folders.ts";
import { takePolicyEvents } from "./policy-events.ts";
import { PROPERTY_CHECKS } from "./proofs.ts";

type ShareReq = Extract<
  PolicyRequest,
  { action: "folder.moveShare" | "folder.roomChange" | "folder.packSet" }
>;

beforeAll(() => {
  loadCedarPolicies();
}, 30_000);

let planted = false;
afterEach(() => {
  if (planted) restoreShippedCedarPolicies();
  planted = false;
});

// The requests Cedar sees during `fn`.
function seen<T>(fn: () => T): { value: T; requests: ShareReq[] } {
  const requests: ShareReq[] = [];
  const off = onDecision((req) => {
    if (
      req.action === "folder.moveShare" ||
      req.action === "folder.roomChange" ||
      req.action === "folder.packSet"
    )
      requests.push(req as ShareReq);
  });
  try {
    return { value: fn(), requests };
  } finally {
    off();
  }
}

function reach(
  req: ShareReq,
  reached: Set<string>,
  classes: Record<string, readonly string[]>,
) {
  for (const [k, v] of Object.entries(req.principal))
    reached.add(`principal.${k}=${String(v)}`);
  for (const [k, v] of Object.entries(req.resource)) {
    if (typeof v === "boolean") reached.add(`resource.${k}=${String(v)}`);
    else if (Array.isArray(v))
      for (const c of classes[k] ?? [])
        reached.add(`${k} "${c}" ${v.includes(c) ? "in" : "out"}`);
  }
}

const show = (a: FolderAnswer) =>
  isFolderFailure(a) ? `failure ${a.failure}` : String(a);

// The stops a sharer can be at: sharers are below Standard; folder and web
// have a folder.
const SHARER_STOPS: AgentAccess[] = ["chat", "office", "folder", "web"];

// Every list of 0 to 3 sharers, named s0.. in order, and each with or
// without the agent "self" at each stop, at the front or the back.
function sharerLists(): FrozenSharer[][] {
  const lists: FrozenSharer[][] = [[]];
  const grow = (prefix: FrozenSharer[], n: number) => {
    if (n === 0) return;
    for (const access of SHARER_STOPS) {
      const next = [
        ...prefix,
        { id: `s${prefix.length}`, name: `Sharer ${prefix.length}`, access },
      ];
      lists.push(next);
      grow(next, n - 1);
    }
  };
  grow([], 3);
  const withSelf: FrozenSharer[][] = [];
  for (const list of lists)
    for (const access of SHARER_STOPS) {
      const self = { id: "self", name: "Self", access };
      withSelf.push([self, ...list], [...list, self]);
    }
  return [...lists, ...withSelf];
}

const listName = (list: FrozenSharer[]) =>
  list.map((a) => `${a.id}:${a.access}`).join(",") || "none";

// ------------------------------------------------------------ moveShare

describe("folder.moveShare: the Cedar rules", () => {
  // MUTANT: in the rules, let a sharer at a folder stop leave, or refuse a
  // sharer with no other at a folder stop; in the loader, count the agent
  // itself among the others; in the map, name another sharer than the first
  // other (each dies on the list).
  test("answer as the frozen moveShareRefusal on every sharer list, text included", () => {
    const wrong: string[] = [];
    const reached = new Set<string>();
    const answers = new Set<string>();
    for (const list of sharerLists()) {
      const agent = { id: "self", name: "Self" };
      const ts = frozenMoveShareRefusal(agent, list);
      const { value: live, requests } = seen(() =>
        moveShareAnswer(agent, list),
      );
      for (const r of requests)
        reach(r, reached, { otherSharers: ["", "folder"] });
      answers.add(ts === null ? "allow" : "deny");
      if (live !== ts)
        wrong.push(
          `${listName(list)}: frozen ${String(ts)}, live ${show(live)}`,
        );
    }
    expect([...answers].sort()).toEqual(["allow", "deny"]);
    expect(
      [...reached]
        .filter((k) => /selfSharer|selfFolderStop|otherSharers/.test(k))
        .sort(),
    ).toEqual(
      [
        'otherSharers "" in',
        'otherSharers "" out',
        'otherSharers "folder" in',
        'otherSharers "folder" out',
        "resource.selfFolderStop=false",
        "resource.selfFolderStop=true",
        "resource.selfSharer=false",
        "resource.selfSharer=true",
      ].sort(),
    );
    expect(wrong).toEqual([]);
    expect(takePolicyEvents()).toEqual([]);
  });
});

// ------------------------------------------------------------ roomChange

describe("folder.roomChange: the Cedar rules", () => {
  // MUTANT: in the rules, let a shared folder change with a folder-stop
  // sharer that has no pack, or refuse one whose folder-stop sharers all
  // have a pack, or refuse a folder with one sharer; in the loader, count
  // the pack the wrong way; in the map, name another sharer (each dies on
  // the list).
  test("answer as the frozen roomCwdChangeRefusal on every folder change, sharer list and pack, text included", () => {
    const wrong: string[] = [];
    const reached = new Set<string>();
    const answers = new Set<string>();
    // [old, next]: the same folder, another one, none to one, one to none.
    const changes: [string | null, string | null][] = [
      ["/r", "/r"],
      [null, null],
      ["/r", "/s"],
      [null, "/s"],
      ["/r", null],
    ];
    // Which sharers have a manager with a pack: none, all, the even ones.
    const packs: [string, (id: string) => boolean][] = [
      ["no pack", () => false],
      ["all pack", () => true],
      ["even pack", (id) => /[02]$/.test(id) || id === "self"],
    ];
    for (const [old, next] of changes)
      for (const list of sharerLists())
        for (const [packName, pack] of packs) {
          const sharers = list.map((a) => ({ ...a, userId: a.id }));
          const ts = frozenRoomCwdChangeRefusal(old, next, sharers, (u) =>
            pack(u ?? ""),
          );
          const { value: live, requests } = seen(() =>
            roomChangeAnswer(
              old !== next,
              old !== next
                ? sharers.map((a) => ({ ...a, pack: pack(a.id) }))
                : [],
            ),
          );
          for (const r of requests)
            reach(r, reached, {
              sharers: ["", "folder", "pack", "folder+pack"],
            });
          answers.add(ts === null ? "allow" : "deny");
          if (live !== ts)
            wrong.push(
              `${String(old)}->${String(next)} / ${listName(list)} / ${packName}: frozen ${String(ts)}, live ${show(live)}`,
            );
        }
    expect([...answers].sort()).toEqual(["allow", "deny"]);
    expect(
      [...reached].filter((k) => /changes|shared|sharers /.test(k)).sort(),
    ).toEqual(
      [
        "resource.changes=false",
        "resource.changes=true",
        "resource.shared=false",
        "resource.shared=true",
        ...["", "folder", "pack", "folder+pack"].flatMap((c) => [
          `sharers "${c}" in`,
          `sharers "${c}" out`,
        ]),
      ].sort(),
    );
    expect(wrong).toEqual([]);
    expect(takePolicyEvents()).toEqual([]);
  }, 20_000);

  test("each atom set has one sorted join", () => {
    expect(
      [
        sharerClass({ folder: false, pack: false }),
        sharerClass({ folder: true, pack: false }),
        sharerClass({ folder: false, pack: true }),
        sharerClass({ folder: true, pack: true }),
      ].sort(),
    ).toEqual(["", "folder", "folder+pack", "pack"]);
  });
});

// ------------------------------------------------------------ packSet

describe("folder.packSet: the Cedar rules", () => {
  // D5: each site's own test of "sets a folder". MUTANT: a site test that
  // reads null as no folder on spawn, or a string test on update that
  // counts null; the rules letting a pack set another folder (each dies on
  // the list).
  test("answer as the frozen pack checks of spawn and update, and ask for the folder only when it can decide", () => {
    const wrong: string[] = [];
    const reached = new Set<string>();
    for (const memberPack of [false, true])
      for (const cwd of [undefined, null, "/same", "/other", ""])
        for (const current of [{ cwd: "/same" }, undefined]) {
          const same = (c: string) => c === "/same";
          // spawn: the room's folder is "/same"
          let asked = 0;
          const tsSpawn = frozenSpawnPackFolderRefused(memberPack, cwd, same);
          const { value: liveSpawn, requests: rs } = seen(() =>
            packSetAllowed(memberPack, cwd !== undefined, () => {
              asked++;
              return same(cwd as string);
            }),
          );
          for (const r of rs) reach(r, reached, {});
          if (
            (liveSpawn !== true) !== tsSpawn ||
            asked !== (memberPack && cwd !== undefined ? 1 : 0)
          )
            wrong.push(
              `spawn ${memberPack} ${String(cwd)}: frozen ${tsSpawn}, live ${String(liveSpawn)}, asked ${asked}`,
            );
          // update
          asked = 0;
          const tsUpdate = frozenUpdatePackFolderRefused(
            memberPack,
            cwd,
            current,
            same,
          );
          const { value: liveUpdate, requests: ru } = seen(() =>
            packSetAllowed(memberPack, typeof cwd === "string", () => {
              asked++;
              return !current || same(cwd as string);
            }),
          );
          for (const r of ru) reach(r, reached, {});
          if (
            (liveUpdate !== true) !== tsUpdate ||
            asked !== (memberPack && typeof cwd === "string" ? 1 : 0)
          )
            wrong.push(
              `update ${memberPack} ${String(cwd)} ${current ? "live" : "gone"}: frozen ${tsUpdate}, live ${String(liveUpdate)}, asked ${asked}`,
            );
        }
    expect([...reached].sort()).toEqual([
      "principal.memberPack=false",
      "principal.memberPack=true",
      "resource.sameFolder=false",
      "resource.sameFolder=true",
      "resource.setsFolder=false",
      "resource.setsFolder=true",
    ]);
    expect(wrong).toEqual([]);
    expect(takePolicyEvents()).toEqual([]);
  });
});

// ------------------------------------------------------------ facts-invalid

describe("folder.moveShare, roomChange, packSet: the facts no request has", () => {
  const share = (
    action: "folder.moveShare" | "folder.roomChange",
  ): ShareReq => ({
    action,
    principal: {} as Record<string, never>,
    resource: {
      selfSharer: false,
      selfFolderStop: false,
      otherSharers: [],
      changes: false,
      shared: false,
      sharers: [],
    },
    context: {},
  });
  const move = () => {
    const r = share("folder.moveShare");
    if (r.action !== "folder.packSet") {
      r.resource.selfSharer = true;
      r.resource.otherSharers = ["folder"];
    }
    return r;
  };
  const change = () => {
    const r = share("folder.roomChange");
    if (r.action !== "folder.packSet") {
      r.resource.changes = true;
      r.resource.shared = true;
      r.resource.sharers = ["", "folder+pack"];
    }
    return r;
  };
  const pack = (): ShareReq => ({
    action: "folder.packSet",
    principal: { memberPack: true },
    resource: { setsFolder: true, sameFolder: true },
    context: {},
  });
  type R = { resource: Record<string, unknown> };
  const set = (k: string, v: unknown) => (r: ShareReq) => {
    (r as unknown as R).resource[k] = v;
  };
  // Each row spoils one condition only: the request before it is valid.
  const ROWS: [string, () => ShareReq, (r: ShareReq) => void][] = [
    [
      "an unknown other-sharer class (moveShare)",
      move,
      set("otherSharers", ["pack"]),
    ],
    [
      "an unknown sharer class (roomChange)",
      change,
      set("sharers", ["pack+folder"]),
    ],
    [
      "a non-sharer with a folder stop (moveShare)",
      move,
      (r) => {
        set("selfSharer", false)(r);
        set("otherSharers", [])(r);
        set("selfFolderStop", true)(r);
      },
    ],
    [
      "a non-sharer with other sharers (moveShare)",
      move,
      set("selfSharer", false),
    ],
    ["changes on moveShare", move, set("changes", true)],
    ["shared on moveShare", move, set("shared", true)],
    ["sharers on moveShare", move, set("sharers", ["folder"])],
    ["selfSharer on roomChange", change, set("selfSharer", true)],
    ["selfFolderStop on roomChange", change, set("selfFolderStop", true)],
    ["otherSharers on roomChange", change, set("otherSharers", ["folder"])],
    [
      "an unchanged folder that reads sharers (roomChange)",
      change,
      (r) => {
        set("changes", false)(r);
        set("shared", false)(r);
      },
    ],
    ["shared with no sharer (roomChange)", change, set("sharers", [])],
    [
      "a folder compared that is not set (packSet)",
      pack,
      set("setsFolder", false),
    ],
  ];
  // MUTANT: drop one condition of share-facts-invalid or pack-facts-invalid
  // (dies on its row).
  test.each(ROWS)(
    "%s: a deny with policy_facts_invalid, recorded as its own kind",
    (_name, make, spoil) => {
      const req = make();
      const before = decide(req);
      expect(before.allow || before.code !== POLICY_FACTS_INVALID).toBe(true);
      takePolicyEvents();
      const spoiled = structuredClone(req);
      spoil(spoiled);
      const d = decide(spoiled);
      expect([d.allow, d.allow ? null : d.code]).toEqual([
        false,
        POLICY_FACTS_INVALID,
      ]);
      expect(takePolicyEvents().map((e) => [String(e.kind), e.action])).toEqual(
        [["facts-invalid", req.action]],
      );
    },
  );
});

// ------------------------------------------------------------ the proofs

describe("folder.moveShare, roomChange, packSet: the proofs", () => {
  test("every action has a property that must hold, and its file exists", () => {
    const missing: string[] = [];
    for (const action of [
      "folder.moveShare",
      "folder.roomChange",
      "folder.packSet",
    ] as const) {
      const checks = PROPERTY_CHECKS.filter(
        (c) => c.action === action && c.expect === "holds",
      );
      if (checks.length === 0) missing.push(`${action}: no property`);
      for (const c of checks)
        if (!existsSync(join(import.meta.dir, "properties", c.property)))
          missing.push(`${action}: ${c.property} missing`);
    }
    expect(missing).toEqual([]);
  });
});

// ------------------------------------------------------------ map, failures

const self = { id: "self", name: "Self", access: "folder" as AgentAccess };
const other = { id: "o", name: "Other", access: "office" as AgentAccess };
const SHARE_ACTIONS =
  '[Action::"folder.moveShare", Action::"folder.roomChange", Action::"folder.packSet"]';

describe("folder.moveShare, roomChange, packSet: the map only names a deny", () => {
  // MUTANT: a map that refuses on a fact after Cedar allowed.
  test("Cedar's allow is the answer, whatever the facts", () => {
    const refused = () => [
      moveShareAnswer(self, [self, other]),
      roomChangeAnswer(true, [
        { ...self, pack: false },
        { ...other, pack: false },
      ]),
      packSetAllowed(true, true, () => false),
    ];
    expect(refused().map((a) => a !== null && a !== true)).toEqual([
      true,
      true,
      true,
    ]);
    planted = true;
    setCedarPoliciesForTest(
      `${shippedPolicyText()}\n@id("test-share-allow-all")\npermit (principal, action in ${SHARE_ACTIONS}, resource);\n`,
    );
    expect(refused()).toEqual([null, null, true]);
    takePolicyEvents();
  });

  // MUTANT: a map that answers null when no fact names the deny.
  test("a deny no fact names is a refusal", () => {
    const allowed = () => [
      moveShareAnswer(self, [self]),
      roomChangeAnswer(false, []),
      packSetAllowed(false, false, () => true),
    ];
    expect(allowed()).toEqual([null, null, true]);
    planted = true;
    setCedarPoliciesForTest(
      `${shippedPolicyText()}\n@id("test-share-deny-all")\nforbid (principal, action in ${SHARE_ACTIONS}, resource);\n`,
    );
    const answers = allowed();
    expect([typeof answers[0], typeof answers[1], answers[2]]).toEqual([
      "string",
      "string",
      false,
    ]);
    takePolicyEvents();
  });
});

describe("folder.moveShare, roomChange, packSet: a failure of the policy core", () => {
  const answers = () => [
    moveShareAnswer(self, [self]),
    moveShareAnswer(self, [self, other]),
    roomChangeAnswer(false, []),
    roomChangeAnswer(true, [
      { ...self, pack: false },
      { ...other, pack: false },
    ]),
    packSetAllowed(true, true, () => true),
    packSetAllowed(true, true, () => false),
  ];
  const kinds = (xs: unknown[]) =>
    xs.map((x) =>
      isFolderFailure(x as FolderAnswer)
        ? (x as { failure: string }).failure
        : x === POLICY_FACTS_INVALID || x === POLICY_ENGINE_ERROR
          ? x
          : x === null || x === true
            ? "allow"
            : "refuse",
    );

  // MUTANT: an answer that reads a failed decision as an allow or a text.
  test("no rules loaded: every decision is a failure", () => {
    expect(kinds(answers())).toEqual([
      "allow",
      "refuse",
      "allow",
      "refuse",
      "allow",
      "refuse",
    ]);
    unloadCedarPoliciesForTest();
    planted = true;
    expect(kinds(answers())).toEqual(Array(6).fill(POLICY_ENGINE_ERROR));
    takePolicyEvents();
  });

  test("facts-invalid: every decision is a failure with its code", () => {
    let text = shippedPolicyText();
    for (const id of [
      '@id("share-facts-invalid")',
      '@id("pack-facts-invalid")',
    ]) {
      const at = text.indexOf(id);
      const unless = text.indexOf("unless {", at);
      expect([id, at > 0, unless > at]).toEqual([id, true, true]);
      // The whole condition in parentheses: pack-facts-invalid is an "||".
      const end = text.indexOf("};", unless);
      text = `${text.slice(0, unless)}unless { false && (${text.slice(unless + "unless {".length, end)}) ${text.slice(end)}`;
    }
    planted = true;
    setCedarPoliciesForTest(text);
    expect(kinds(answers())).toEqual(Array(6).fill(POLICY_FACTS_INVALID));
    expect(
      takePolicyEvents().filter((e) => String(e.kind) !== "facts-invalid"),
    ).toEqual([]);
  });
});
