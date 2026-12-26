// Row 14 of the policy core, the folder rules of the folder and web stops
// (task 00d83732 slice 14): may an agent at those stops keep a folder
// (folder.keep), may an agent at another stop, a schedule or an app work in
// a folder that overlaps one of theirs (folder.overlap), and does anything
// work inside the office state (folder.state). Cedar decides
// (rules/folder.cedar); the loader (folders.ts) does the path geometry with
// server/folder-geometry.ts and gives Cedar only booleans and finite class
// strings. There is no shadow (Isomux PM: Cedar reads only finite classes;
// the geometry stays the same TS), so this grid is the check.
//
// The oracle is the TS as it decided before the switch, frozen in
// server/test-support/folders-frozen.ts. The grid runs on a real temp tree
// with symlinks: the home folder, the office state, a provider home, a room
// folder and a symlink to it (one room names the folder as written, another
// by the symlink), a room with no folder, agents in each of the 8 overlapper
// classes and at stops with and without a folder, a schedule and an app.
// Whole answers (the refusal text too) are compared with the frozen copy.

import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AgentAccess } from "../../shared/agent-access.ts";
import {
  confinedFolderRefusal,
  folderOverlapRefusal,
  isFolderFailure,
  stateFolderRefusal,
  type FolderAnswer,
  type FolderRuleAgent,
  type FolderRuleState,
} from "../agent-folder-rules.ts";
import { liveFolderGeometry, type FolderGeometry } from "../folder-geometry.ts";
import {
  frozenConfinedFolderRefusal,
  frozenFolderOverlapRefusal,
  frozenStateFolderRefusal,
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
  POLICY_ENGINE_ERROR,
  POLICY_FACTS_INVALID,
  type FolderActorFacts,
  type FolderPlaceFacts,
  type PolicyRequest,
} from "./core.ts";
import {
  keepAnswer,
  loadKeepFacts,
  loadOverlapFacts,
  loadStateFacts,
  overlapAnswer,
  overlapperClass,
  SHARER_CLASS,
  stateAnswer,
} from "./folders.ts";
import { takePolicyEvents } from "./policy-events.ts";
import { PROPERTY_CHECKS } from "./proofs.ts";

type FolderReq = Extract<
  PolicyRequest,
  { action: "folder.keep" | "folder.overlap" | "folder.state" }
>;

beforeAll(() => {
  loadCedarPolicies();
}, 30_000);

let planted = false;
afterEach(() => {
  if (planted) restoreShippedCedarPolicies();
  planted = false;
});

// ------------------------------------------------------------ the tree

const T = realpathSync(mkdtempSync(join(tmpdir(), "folders-grid-")));
afterAll(() => rmSync(T, { recursive: true, force: true }));

const HOME = join(T, "home");
const OTHER_HOME = join(T, "other-home");
const STATE = join(HOME, "state");
const PROVIDER = join(HOME, ".claude");
const W = join(T, "w");
const ROOM = join(W, "room");
const ROOM_LINK = join(W, "room-link"); // -> ROOM
const LINK_STATE = join(W, "link-state"); // -> STATE/sub
const LINK_PROVIDER = join(W, "link-provider"); // -> PROVIDER/sub
const SCHED = join(W, "sched");
const APP = join(W, "app");
const OTHER = join(W, "other");
const MISSING = join(W, "missing");
for (const dir of [
  OTHER_HOME,
  join(STATE, "sub"),
  join(PROVIDER, "sub"),
  join(ROOM, "sub"),
  SCHED,
  APP,
  join(OTHER, "sub"),
])
  mkdirSync(dir, { recursive: true });
symlinkSync(ROOM, ROOM_LINK);
symlinkSync(join(STATE, "sub"), LINK_STATE);
symlinkSync(join(PROVIDER, "sub"), LINK_PROVIDER);

// Room A names the folder as written; room B names the same folder by the
// symlink (two rooms with one folder, C5); room C has another folder; room
// N has none.
const ROOM_CWD: Record<string, string | null> = {
  A: ROOM,
  B: ROOM_LINK,
  C: OTHER,
  N: null,
};

const agent = (
  id: string,
  access: AgentAccess | undefined,
  roomId: string,
  cwd: string,
): FolderRuleAgent => ({
  id,
  name: `agent ${id}`,
  roomId,
  cwd,
  ...(access === undefined ? {} : { access }),
});

// Seen from room A at ROOM, their classes are, in order: "", "below",
// "room", "below+room", "same", "below+same", "room+same",
// "below+room+same"; then a web agent of room A there, one with no stop
// (Standard for keep, none for overlap), and two in room C's folder.
const AGENTS: FolderRuleAgent[] = [
  agent("std-B-sub", "standard", "B", join(ROOM, "sub")),
  agent("fold-B-sub", "folder", "B", join(ROOM, "sub")),
  agent("std-A-sub", "standard", "A", join(ROOM, "sub")),
  agent("fold-A-sub", "folder", "A", join(ROOM, "sub")),
  agent("std-B-room", "standard", "B", ROOM),
  agent("fold-B-link", "folder", "B", ROOM_LINK),
  agent("priv-A-room", "privileged", "A", ROOM),
  agent("office-A-room", "office", "A", ROOM),
  agent("web-A-room", "web", "A", ROOM),
  agent("none-A-room", undefined, "A", ROOM),
  agent("chat-C-other", "chat", "C", OTHER),
  agent("fold-N-other", "folder", "N", join(OTHER, "sub")),
];
const SCHEDULE = { name: "nightly", cwd: SCHED };
const THE_APP = { name: "dash", cwd: APP };

interface Place {
  name: string;
  agents: FolderRuleAgent[];
  schedules: { name: string; cwd: string }[];
  apps: { name: string; cwd: string }[];
}
// None; each agent alone; all in order and in reverse (the first offender
// names the text); the schedule alone; the app alone; a sharer before
// offenders; the schedule and the app together (their order).
const PLACES: Place[] = [
  { name: "empty", agents: [], schedules: [], apps: [] },
  ...AGENTS.map((a) => ({
    name: a.id,
    agents: [a],
    schedules: [],
    apps: [],
  })),
  {
    name: "all",
    agents: AGENTS,
    schedules: [SCHEDULE],
    apps: [THE_APP],
  },
  {
    name: "all reversed",
    agents: [...AGENTS].reverse(),
    schedules: [SCHEDULE],
    apps: [THE_APP],
  },
  { name: "schedule", agents: [], schedules: [SCHEDULE], apps: [] },
  { name: "app", agents: [], schedules: [], apps: [THE_APP] },
  {
    name: "schedule and app",
    agents: [],
    schedules: [SCHEDULE],
    apps: [THE_APP],
  },
  {
    name: "sharer, then offender",
    agents: [AGENTS[7], AGENTS[4], AGENTS[0]],
    schedules: [],
    apps: [],
  },
];

const stateOf = (place: Place): FolderRuleState => ({
  stateRoot: STATE,
  homes: [OTHER_HOME, HOME],
  providerHomes: [PROVIDER, join(HOME, ".codex")],
  homesComplete: true,
  memberPathsOf: () => null,
  agents: place.agents,
  roomCwd: (roomId) => ROOM_CWD[roomId] ?? null,
  schedules: place.schedules,
  apps: place.apps,
});

const ANY_FOLDER = { roomFolderOnly: false, managerId: null };

const FOLDERS = [
  T,
  HOME,
  STATE,
  join(STATE, "sub"),
  LINK_STATE,
  PROVIDER,
  join(PROVIDER, "sub"),
  LINK_PROVIDER,
  W,
  ROOM,
  ROOM_LINK,
  join(ROOM, "sub"),
  SCHED,
  APP,
  OTHER,
  join(OTHER, "sub"),
  MISSING,
];

// The keep actors: a new agent of each room, and an agent of the place
// itself (its own folder never counts against it).
const KEEP_ACTORS = [
  { id: "actor", name: "Actor", roomId: "A" },
  { id: "actor", name: "Actor", roomId: "B" },
  { id: "actor", name: "Actor", roomId: "C" },
  { id: "actor", name: "Actor", roomId: "N" },
  { id: "fold-A-sub", name: "agent fold-A-sub", roomId: "A" },
  { id: "office-A-room", name: "agent office-A-room", roomId: "A" },
];

// The overlap actors: a schedule or an app (null); agents of each room at
// stops below Standard, at Standard, and at a folder stop (itself one of
// the place's agents).
const OVERLAP_SELVES: ({
  id: string;
  roomId: string;
  access: AgentAccess;
} | null)[] = [
  null,
  { id: "actor", roomId: "A", access: "office" },
  { id: "actor", roomId: "A", access: "chat" },
  { id: "actor", roomId: "A", access: "standard" },
  { id: "actor", roomId: "B", access: "office" },
  { id: "actor", roomId: "C", access: "office" },
  { id: "actor", roomId: "N", access: "office" },
  { id: "fold-A-sub", roomId: "A", access: "folder" },
  { id: "web-A-room", roomId: "A", access: "web" },
];

// Every string anywhere in a request that holds a "/": a path Cedar would
// read (P2).
function slashes(value: unknown, at = ""): string[] {
  if (typeof value === "string") return value.includes("/") ? [at] : [];
  if (Array.isArray(value))
    return value.flatMap((v, i) => slashes(v, `${at}[${i}]`));
  if (value && typeof value === "object")
    return Object.entries(value).flatMap(([k, v]) => [
      ...(k.includes("/") ? [`${at}.<key>`] : []),
      ...slashes(v, `${at}.${k}`),
    ]);
  return [];
}

const show = (a: FolderAnswer) =>
  isFolderFailure(a) ? `failure ${a.failure}` : String(a);

// Each boolean fact of `req`, and each class string present or absent.
function reachOf(
  req: FolderReq,
  reached: Set<string>,
  classes: readonly string[],
) {
  for (const [k, v] of Object.entries(req.principal))
    reached.add(`principal.${k}=${String(v)}`);
  for (const [k, v] of Object.entries(req.resource))
    if (typeof v === "boolean") reached.add(`resource.${k}=${String(v)}`);
  for (const c of classes)
    reached.add(
      `class "${c}" ${req.resource.overlappers.includes(c) ? "in" : "out"}`,
    );
}

const ALL_CLASSES = [
  "",
  "below",
  "below+room",
  "below+room+same",
  "below+same",
  "room",
  "room+same",
  "same",
];
const BELOW_CLASSES = ALL_CLASSES.filter((c) => c.startsWith("below"));

const bothWays = (keys: string[]) =>
  keys.flatMap((k) => [`${k}=false`, `${k}=true`]).sort();

// ------------------------------------------------------------ the grid

describe("folder.keep: the Cedar rules", () => {
  // MUTANT: in the rules, drop the home, state, provider home, room folder,
  // sharer, schedule or app condition, or let "below+same" share (C5); in
  // the loader, drop a fact or the self exclusion; in the text map, reorder
  // two texts or name the first agent instead of the first offender (each
  // dies on the list).
  test("answer as the frozen confinedFolderRefusal on every actor, folder and place, text included", () => {
    const wrong: string[] = [];
    const reached = new Set<string>();
    const leaks: string[] = [];
    const answers = new Set<string>();
    for (const place of PLACES) {
      const state = stateOf(place);
      for (const actor of KEEP_ACTORS)
        for (const roomFolderOnly of [false, true])
          for (const folder of FOLDERS) {
            const opts = { roomFolderOnly, managerId: null };
            const cell = `${place.name} / ${actor.id}@${actor.roomId}${roomFolderOnly ? " rfo" : ""} / ${folder.slice(T.length) || "/"}`;
            const ts = frozenConfinedFolderRefusal(actor, folder, state, opts);
            const live = confinedFolderRefusal(actor, folder, state, opts);
            const { request } = loadKeepFacts(actor, folder, state, opts);
            answers.add(ts === null ? "allow" : "deny");
            reachOf(request, reached, ALL_CLASSES);
            for (const at of slashes(request)) leaks.push(`${cell}: ${at}`);
            // A failure (facts-invalid, engine) differs from both.
            if (live !== ts)
              wrong.push(`${cell}: frozen ${String(ts)}, live ${show(live)}`);
          }
    }
    expect(leaks).toEqual([]);
    expect([...answers].sort()).toEqual(["allow", "deny"]);
    // P1: each boolean and each of the 8 classes both ways.
    expect([...reached].sort()).toEqual(
      [
        ...bothWays([
          "principal.belowStandard",
          "principal.isAgent",
          "principal.roomFolderOnly",
          "principal.roomHasFolder",
          "resource.insideState",
          "resource.isHome",
          "resource.isRoomFolder",
          "resource.overlapsApp",
          "resource.overlapsProviderHome",
          "resource.overlapsSchedule",
          "resource.overlapsState",
        ]).filter(
          // keep's foreign facts are always false.
          (k) =>
            k !== "principal.belowStandard=true" &&
            k !== "principal.isAgent=true" &&
            k !== "resource.insideState=true",
        ),
        ...ALL_CLASSES.flatMap((c) => [`class "${c}" in`, `class "${c}" out`]),
      ].sort(),
    );
    expect(wrong).toEqual([]);
    expect(takePolicyEvents()).toEqual([]);
  });

  // A home folder that holds no office state and no provider home: only the
  // home rule refuses it. MUTANT: drop the home condition from the rules
  // (dies on the list; in the grid the state rule refuses HOME too).
  test("a home folder apart from the state and the provider homes is refused", () => {
    const home = join(T, "home-apart");
    mkdirSync(home, { recursive: true });
    const state = { ...stateOf(PLACES[0]), homes: [HOME, home] };
    const wrong: string[] = [];
    for (const actor of KEEP_ACTORS)
      for (const roomFolderOnly of [false, true]) {
        const opts = { roomFolderOnly, managerId: null };
        const ts = frozenConfinedFolderRefusal(actor, home, state, opts);
        const live = confinedFolderRefusal(actor, home, state, opts);
        if (ts === null || live !== ts)
          wrong.push(
            `${actor.id}@${actor.roomId} ${roomFolderOnly}: frozen ${String(ts)}, live ${show(live)}`,
          );
      }
    expect(wrong).toEqual([]);
    // Enabling condition: no other fact refuses it.
    const { resource } = loadKeepFacts(
      KEEP_ACTORS[0],
      home,
      state,
      ANY_FOLDER,
    ).request;
    expect(resource).toEqual({
      isHome: true,
      insideState: false,
      overlapsState: false,
      overlapsProviderHome: false,
      isRoomFolder: false,
      overlappers: [],
      overlapsSchedule: false,
      overlapsApp: false,
    });
  });

  // P1: a symlink that crosses into the state root and one that crosses into
  // a provider home are judged by where they point.
  test("a symlink into the office state or a provider home is judged by where it points", () => {
    const state = stateOf(PLACES[0]);
    const actor = KEEP_ACTORS[0];
    // Enabling condition: as written, neither link is inside what it points to.
    expect([
      resolve(LINK_STATE).startsWith(STATE),
      resolve(LINK_PROVIDER).startsWith(PROVIDER),
    ]).toEqual([false, false]);
    const facts = (folder: string) =>
      loadKeepFacts(actor, folder, state, ANY_FOLDER).request.resource;
    expect([
      facts(LINK_STATE).overlapsState,
      facts(LINK_PROVIDER).overlapsProviderHome,
      loadStateFacts(LINK_STATE, STATE).resource.insideState,
    ]).toEqual([true, true, true]);
    for (const folder of [LINK_STATE, LINK_PROVIDER])
      expect(
        confinedFolderRefusal(actor, folder, state, ANY_FOLDER),
      ).toBeString();
    expect(stateFolderRefusal(LINK_STATE, STATE)).toBeString();
  });

  // An engine folder that is not there yet, below a link: the folder the link
  // leads to would hold it. MUTANT: a path that does not exist is judged as
  // written, in the geometry or in the frozen copy.
  test("a part that does not exist yet is judged below where its parent points", () => {
    const target = join(T, "dotfiles", "config");
    mkdirSync(target, { recursive: true });
    const home = join(T, "linked-home");
    mkdirSync(home);
    symlinkSync(target, join(home, ".config"));
    const engine = join(home, ".config", "opencode");
    const state = { ...stateOf(PLACES[0]), providerHomes: [engine] };
    // Enabling condition: the engine folder is not there.
    expect(existsSync(engine)).toBe(false);
    for (const [folder, refused] of [
      [target, true],
      [join(target, "opencode", "plugins"), true],
      [join(target, "other"), false],
      [join(home, "project"), false],
    ] as const) {
      const live = confinedFolderRefusal(
        KEEP_ACTORS[0],
        folder,
        state,
        ANY_FOLDER,
      );
      expect([folder, typeof live === "string"]).toEqual([folder, refused]);
      expect(
        frozenConfinedFolderRefusal(KEEP_ACTORS[0], folder, state, ANY_FOLDER),
      ).toBe(live as string | null);
    }
  });

  // C5 and the sharer rule, stated without the oracle. MUTANT: a rule edit
  // that changes TS and Cedar together.
  test("the spec cells", () => {
    const place = (agents: FolderRuleAgent[]) =>
      stateOf({ name: "", agents, schedules: [], apps: [] });
    const keeps = (agents: FolderRuleAgent[], roomId = "A", folder = ROOM) =>
      confinedFolderRefusal(
        { id: "actor", name: "Actor", roomId },
        folder,
        place(agents),
        ANY_FOLDER,
      ) === null;
    // Agents below Standard of one room share its folder.
    expect(keeps([agent("x", "office", "A", ROOM)])).toBe(true);
    expect(keeps([agent("x", "folder", "A", ROOM_LINK)])).toBe(true);
    // C5: room B has the same folder; its agent below Standard there is not
    // a sharer of room A's.
    expect(keeps([agent("x", "office", "B", ROOM)])).toBe(false);
    expect(keeps([agent("x", "office", "B", ROOM)], "B")).toBe(true);
    // At Standard, or below the folder, never a sharer.
    expect(keeps([agent("x", "standard", "A", ROOM)])).toBe(false);
    expect(keeps([agent("x", "office", "A", join(ROOM, "sub"))])).toBe(false);
    // The home folder and the state never; a room with no folder only
    // without a pack.
    expect(keeps([], "A", HOME)).toBe(false);
    expect(keeps([], "A", join(STATE, "sub"))).toBe(false);
    expect(
      confinedFolderRefusal(
        { id: "a", name: "A", roomId: "N" },
        OTHER,
        place([]),
        { roomFolderOnly: true, managerId: null },
      ) === null,
    ).toBe(false);
    expect(
      confinedFolderRefusal(
        { id: "a", name: "A", roomId: "N" },
        OTHER,
        place([]),
        ANY_FOLDER,
      ) === null,
    ).toBe(true);
  });
});

describe("folder.overlap: the Cedar rules", () => {
  // MUTANT: in the rules, let a schedule, an app or an agent at Standard
  // share, or let "below+same" share (C5); in the loader, count an agent at
  // a stop with no folder (C3) or drop the self exclusion (each dies on the
  // list).
  test("answer as the frozen folderOverlapRefusal on every actor, folder and place, text included", () => {
    const wrong: string[] = [];
    const reached = new Set<string>();
    const leaks: string[] = [];
    const answers = new Set<string>();
    for (const place of PLACES) {
      const state = stateOf(place);
      for (const self of OVERLAP_SELVES)
        for (const folder of FOLDERS) {
          const cell = `${place.name} / ${self ? `${self.id}@${self.roomId}:${self.access}` : "workload"} / ${folder.slice(T.length) || "/"}`;
          const ts = frozenFolderOverlapRefusal(folder, self, state);
          const live = folderOverlapRefusal(folder, self, state);
          const { request } = loadOverlapFacts(folder, self, state);
          answers.add(ts === null ? "allow" : "deny");
          reachOf(request, reached, BELOW_CLASSES);
          for (const at of slashes(request)) leaks.push(`${cell}: ${at}`);
          if (live !== ts)
            wrong.push(`${cell}: frozen ${String(ts)}, live ${show(live)}`);
        }
    }
    expect(leaks).toEqual([]);
    expect([...answers].sort()).toEqual(["allow", "deny"]);
    expect([...reached].sort()).toEqual(
      [
        ...bothWays(["principal.belowStandard", "principal.isAgent"]),
        // overlap's foreign facts are always false.
        ...[
          "principal.roomFolderOnly",
          "principal.roomHasFolder",
          "resource.insideState",
          "resource.isHome",
          "resource.isRoomFolder",
          "resource.overlapsApp",
          "resource.overlapsProviderHome",
          "resource.overlapsSchedule",
          "resource.overlapsState",
        ].map((k) => `${k}=false`),
        ...BELOW_CLASSES.flatMap((c) => [
          `class "${c}" in`,
          `class "${c}" out`,
        ]),
      ].sort(),
    );
    expect(wrong).toEqual([]);
    expect(takePolicyEvents()).toEqual([]);
  });

  // C3, without the oracle. MUTANT: the loader counts every agent, or the
  // rules let a workload share.
  test("the spec cells", () => {
    const place = (agents: FolderRuleAgent[]) =>
      stateOf({ name: "", agents, schedules: [], apps: [] });
    const works = (
      self: { id: string; roomId: string; access: AgentAccess } | null,
      agents: FolderRuleAgent[],
      folder = ROOM,
    ) => folderOverlapRefusal(folder, self, place(agents)) === null;
    const folderAgent = agent("x", "folder", "A", ROOM);
    // A schedule or an app never works in a folder agent's folder.
    expect(works(null, [folderAgent])).toBe(false);
    expect(works(null, [folderAgent], W)).toBe(false);
    // An agent below Standard of its room shares the room folder; at
    // Standard, of another room (C5), or below the folder, it does not.
    expect(
      works({ id: "s", roomId: "A", access: "office" }, [folderAgent]),
    ).toBe(true);
    expect(
      works({ id: "s", roomId: "A", access: "standard" }, [folderAgent]),
    ).toBe(false);
    expect(
      works({ id: "s", roomId: "B", access: "office" }, [folderAgent]),
    ).toBe(false);
    expect(
      works(
        { id: "s", roomId: "A", access: "office" },
        [folderAgent],
        join(ROOM, "sub"),
      ),
    ).toBe(false);
    // Only an agent at a folder stop counts (C3).
    expect(works(null, [agent("x", "office", "A", ROOM)])).toBe(true);
    expect(works(null, [agent("x", undefined, "A", ROOM)])).toBe(true);
  });
});

describe("folder.state: the Cedar rules", () => {
  test("answer as the frozen stateFolderRefusal on every folder", () => {
    const wrong: string[] = [];
    const reached = new Set<string>();
    for (const folder of FOLDERS) {
      const ts = frozenStateFolderRefusal(folder, STATE);
      const live = stateFolderRefusal(folder, STATE);
      const request = loadStateFacts(folder, STATE);
      const d = decide(request);
      reached.add(`insideState=${String(request.resource.insideState)}`);
      expect(slashes(request)).toEqual([]);
      if (!d.allow && d.code !== "forbidden")
        wrong.push(`${folder}: ${d.code} ${d.rule}`);
      else if (d.allow !== (ts === null) || live !== ts)
        wrong.push(
          `${folder}: frozen ${String(ts)}, Cedar ${d.allow}, live ${show(live)}`,
        );
    }
    expect(wrong).toEqual([]);
    expect([...reached].sort()).toEqual([
      "insideState=false",
      "insideState=true",
    ]);
    expect(takePolicyEvents()).toEqual([]);
  });
});

// ------------------------------------------------------------ the classes

describe("folder.*: the overlapper classes", () => {
  // MUTANT: an unsorted join, or a sharer class of other atoms.
  test("each atom set has one sorted join, and the sharer is all three", () => {
    const table: string[] = [];
    for (const below of [false, true])
      for (const room of [false, true])
        for (const same of [false, true])
          table.push(overlapperClass({ below, room, same }));
    expect(table.sort()).toEqual(ALL_CLASSES);
    expect(SHARER_CLASS).toBe(
      overlapperClass({ below: true, room: true, same: true }),
    );
  });
});

// ------------------------------------------------------------ P2: the seam

// A geometry on abstract paths: "/g/..." strings, inside by prefix, real
// and resolve the identity, with planted lies.
function lyingGeometry(lies: {
  real?: Record<string, string>;
  resolve?: Record<string, string>;
  overlaps?: [string, string, boolean][];
  inside?: [string, string, boolean][];
}): FolderGeometry {
  const honestInside = (c: string, p: string) =>
    c === p || c.startsWith(`${p}/`);
  const lie = (
    table: [string, string, boolean][] | undefined,
    a: string,
    b: string,
  ) =>
    table?.find(([x, y]) => (x === a && y === b) || (x === b && y === a))?.[2];
  return {
    real: (p) => lies.real?.[p] ?? p,
    resolve: (p) => lies.resolve?.[p] ?? p,
    inside: (c, p) =>
      lies.inside?.find(([x, y]) => x === c && y === p)?.[2] ??
      honestInside(c, p),
    overlaps: (a, b) =>
      lie(lies.overlaps, a, b) ?? (honestInside(a, b) || honestInside(b, a)),
  };
}

const G_STATE: FolderRuleState = {
  stateRoot: "/g/state",
  homes: ["/g/home"],
  providerHomes: ["/g/prov"],
  homesComplete: true,
  memberPathsOf: () => null,
  agents: [agent("o", "folder", "B", "/g/other")],
  roomCwd: (roomId) => (roomId === "A" ? "/g/room" : null),
  schedules: [{ name: "s", cwd: "/g/sched" }],
  apps: [{ name: "a", cwd: "/g/app" }],
};
const G_ACTOR = { id: "actor", name: "Actor", roomId: "A" };
const gKeep = (geo: FolderGeometry, folder = "/g/f") =>
  loadKeepFacts(G_ACTOR, folder, G_STATE, ANY_FOLDER, geo).request;

describe("folder.*: the loader passes the geometry's answers straight to Cedar (P2)", () => {
  // Each lie flips one relation the geometry answers, against the truth of
  // the paths; the fact follows the lie and nothing else changes. MUTANT: a
  // loader that computes a relation itself, or reads another one (dies on
  // its row).
  const HONEST = gKeep(lyingGeometry({}));
  const KEEP_LIES: [
    string,
    FolderGeometry,
    Partial<FolderPlaceFacts>,
    Partial<FolderActorFacts>,
  ][] = [
    [
      "overlaps state",
      lyingGeometry({ overlaps: [["/g/f", "/g/state", true]] }),
      { overlapsState: true },
      {},
    ],
    [
      "overlaps provider home",
      lyingGeometry({ overlaps: [["/g/f", "/g/prov", true]] }),
      { overlapsProviderHome: true },
      {},
    ],
    [
      "overlaps schedule",
      lyingGeometry({ overlaps: [["/g/f", "/g/sched", true]] }),
      { overlapsSchedule: true },
      {},
    ],
    [
      "overlaps app",
      lyingGeometry({ overlaps: [["/g/f", "/g/app", true]] }),
      { overlapsApp: true },
      {},
    ],
    [
      "overlaps an agent",
      lyingGeometry({ overlaps: [["/g/f", "/g/other", true]] }),
      { overlappers: ["below"] },
      {},
    ],
    [
      "is home",
      lyingGeometry({ real: { "/g/f": "/g/home" } }),
      { isHome: true },
      {},
    ],
    [
      "is the room folder",
      lyingGeometry({
        real: { "/g/f": "/g/room" },
        resolve: { "/g/f": "/g/room" },
      }),
      { isRoomFolder: true },
      {},
    ],
  ];
  test.each(KEEP_LIES)("folder.keep, %s", (_name, geo, place, actor) => {
    // Enabling condition: the honest facts are all false, with a room folder.
    expect(HONEST.resource).toEqual({
      isHome: false,
      insideState: false,
      overlapsState: false,
      overlapsProviderHome: false,
      isRoomFolder: false,
      overlappers: [],
      overlapsSchedule: false,
      overlapsApp: false,
    });
    const req = gKeep(geo);
    expect({ principal: req.principal, resource: req.resource }).toEqual({
      principal: { ...HONEST.principal, ...actor },
      resource: { ...HONEST.resource, ...place },
    });
  });

  // A relation the paths have that the geometry denies: the fact follows the
  // geometry, and so does the decision.
  test("folder.keep: a nested folder the geometry calls apart is allowed; apart folders it calls nested are refused", () => {
    const nested = lyingGeometry({
      overlaps: [["/g/state/x", "/g/state", false]],
    });
    expect(gKeep(nested, "/g/state/x").resource.overlapsState).toBe(false);
    expect(
      keepAnswer(G_ACTOR, "/g/state/x", G_STATE, ANY_FOLDER, nested),
    ).toBeNull();
    expect(
      keepAnswer(G_ACTOR, "/g/state/x", G_STATE, ANY_FOLDER, lyingGeometry({})),
    ).toBeString();
    const apart = lyingGeometry({ overlaps: [["/g/f", "/g/state", true]] });
    expect(
      keepAnswer(G_ACTOR, "/g/f", G_STATE, ANY_FOLDER, lyingGeometry({})),
    ).toBeNull();
    expect(
      keepAnswer(G_ACTOR, "/g/f", G_STATE, ANY_FOLDER, apart),
    ).toBeString();
  });

  test("folder.overlap: the class follows the geometry's overlap and real path", () => {
    const self = { id: "s", roomId: "A", access: "office" as AgentAccess };
    const at = (geo: FolderGeometry, cwd: string) =>
      loadOverlapFacts(cwd, self, G_STATE, geo).request.resource.overlappers;
    // The agent of room B at /g/other: apart, then overlapping by a lie.
    expect(at(lyingGeometry({}), "/g/room")).toEqual([]);
    expect(
      at(
        lyingGeometry({ overlaps: [["/g/room", "/g/other", true]] }),
        "/g/room",
      ),
    ).toEqual(["below"]);
    // "same" follows real: the agent's folder points at the room folder.
    expect(
      at(
        lyingGeometry({
          overlaps: [["/g/room", "/g/other", true]],
          real: { "/g/other": "/g/room" },
        }),
        "/g/room",
      ),
    ).toEqual(["below+same"]);
    expect(
      overlapAnswer(
        "/g/room",
        self,
        G_STATE,
        lyingGeometry({ overlaps: [["/g/room", "/g/other", false]] }),
      ),
    ).toBeNull();
    expect(
      overlapAnswer(
        "/g/room",
        self,
        G_STATE,
        lyingGeometry({ overlaps: [["/g/room", "/g/other", true]] }),
      ),
    ).toBeString();
  });

  test("folder.state: insideState follows the geometry's inside", () => {
    const inside = (geo: FolderGeometry, cwd: string) =>
      loadStateFacts(cwd, "/g/state", geo).resource.insideState;
    expect([
      inside(lyingGeometry({}), "/g/state/x"),
      inside(
        lyingGeometry({ inside: [["/g/state/x", "/g/state", false]] }),
        "/g/state/x",
      ),
      inside(lyingGeometry({}), "/g/f"),
      inside(lyingGeometry({ inside: [["/g/f", "/g/state", true]] }), "/g/f"),
    ]).toEqual([true, false, false, true]);
    expect(
      stateAnswer(
        "/g/f",
        "/g/state",
        lyingGeometry({ inside: [["/g/f", "/g/state", true]] }),
      ),
    ).toBeString();
    expect(
      stateAnswer(
        "/g/state/x",
        "/g/state",
        lyingGeometry({ inside: [["/g/state/x", "/g/state", false]] }),
      ),
    ).toBeNull();
  });

  // P2c and C1: the helpers and the loaders' default are the live geometry
  // object itself, not a copy. MUTANT: a default or a helper with its own
  // real, inside or overlaps (dies on the list).
  test("the helpers and the default use the live geometry", () => {
    const keepIn = join(STATE, "sub");
    const state = stateOf(PLACES[0]);
    const answers = () => [
      confinedFolderRefusal(KEEP_ACTORS[0], keepIn, state, ANY_FOLDER) === null,
      folderOverlapRefusal(
        ROOM,
        null,
        stateOf({ name: "", agents: [AGENTS[1]], schedules: [], apps: [] }),
      ) === null,
      stateFolderRefusal(keepIn, STATE) === null,
    ];
    expect(answers()).toEqual([false, false, false]);
    const saved = { ...liveFolderGeometry };
    try {
      liveFolderGeometry.overlaps = () => false;
      liveFolderGeometry.inside = () => false;
      expect(answers()).toEqual([true, true, true]);
    } finally {
      Object.assign(liveFolderGeometry, saved);
    }
    expect(answers()).toEqual([false, false, false]);
  });

  // C1: the oracle and its geometry do not move with the live code.
  test("the frozen copy imports only types, fs and path, and no production file imports it", () => {
    const frozen = readFileSync(
      join(import.meta.dir, "..", "test-support", "folders-frozen.ts"),
      "utf8",
    );
    const imports = [
      ...frozen.matchAll(/^import\s+(type\s+)?[^;]*?from\s+"([^"]+)"/gms),
    ].map((m) => (m[1] ? "type" : m[2]));
    expect([...new Set(imports)].sort()).toEqual(["fs", "path", "type"]);
    const users: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) {
          if (e.name !== "node_modules" && e.name !== "test-support") walk(p);
        } else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) {
          if (/from\s+["'][^"']*folders-frozen/.test(readFileSync(p, "utf8")))
            users.push(p);
        }
      }
    };
    walk(join(import.meta.dir, ".."));
    expect(users).toEqual([]);
  });
});

// ------------------------------------------------------------ facts-invalid

describe("folder.*: the facts no folder, agent, schedule or app has", () => {
  const keep = (): FolderReq => ({
    action: "folder.keep",
    principal: {
      isAgent: false,
      belowStandard: false,
      roomFolderOnly: false,
      roomHasFolder: false,
    },
    resource: {
      isHome: false,
      insideState: false,
      overlapsState: false,
      overlapsProviderHome: false,
      isRoomFolder: false,
      overlappers: [],
      overlapsSchedule: false,
      overlapsApp: false,
    },
    context: {},
  });
  const overlap = (): FolderReq => {
    const r = keep();
    return {
      ...r,
      action: "folder.overlap",
      principal: { ...r.principal, isAgent: true, belowStandard: true },
      resource: { ...r.resource, overlappers: [SHARER_CLASS] },
    };
  };
  const state = (): FolderReq => ({ ...keep(), action: "folder.state" });
  // Each row spoils one condition only: the request before it is valid.
  const ROWS: [string, () => FolderReq, (r: FolderReq) => void][] = [
    [
      "a class that is not a sorted join (keep)",
      keep,
      (r) => (r.resource.overlappers = ["room+below"]),
    ],
    [
      "an unknown atom (keep)",
      keep,
      (r) => (r.resource.overlappers = ["below+x"]),
    ],
    [
      "a room folder with no room folder (keep)",
      keep,
      (r) => (r.resource.isRoomFolder = true),
    ],
    [
      "a workload below Standard (overlap)",
      overlap,
      (r) => {
        r.principal.isAgent = false;
        r.resource.overlappers = ["below"];
      },
    ],
    [
      "a workload with a room class (overlap)",
      overlap,
      (r) => {
        r.principal.isAgent = false;
        r.principal.belowStandard = false;
        r.resource.overlappers = ["below+room"];
      },
    ],
    ["isAgent on keep", keep, (r) => (r.principal.isAgent = true)],
    ["insideState on keep", keep, (r) => (r.resource.insideState = true)],
    [
      "roomFolderOnly on overlap",
      overlap,
      (r) => (r.principal.roomFolderOnly = true),
    ],
    [
      "roomHasFolder on overlap",
      overlap,
      (r) => (r.principal.roomHasFolder = true),
    ],
    ["isHome on overlap", overlap, (r) => (r.resource.isHome = true)],
    [
      "overlapsState on overlap",
      overlap,
      (r) => (r.resource.overlapsState = true),
    ],
    [
      "overlapsProviderHome on overlap",
      overlap,
      (r) => (r.resource.overlapsProviderHome = true),
    ],
    [
      "overlapsSchedule on overlap",
      overlap,
      (r) => (r.resource.overlapsSchedule = true),
    ],
    ["overlapsApp on overlap", overlap, (r) => (r.resource.overlapsApp = true)],
    ["insideState on overlap", overlap, (r) => (r.resource.insideState = true)],
    ["isAgent on state", state, (r) => (r.principal.isAgent = true)],
    [
      "overlappers on state",
      state,
      (r) => (r.resource.overlappers = ["below"]),
    ],
    [
      "roomHasFolder on state",
      state,
      (r) => (r.principal.roomHasFolder = true),
    ],
    ["isHome on state", state, (r) => (r.resource.isHome = true)],
    // C4b, the loader's invariants: on overlap every overlapper is at a
    // folder stop, so below Standard; a workload has no room; on keep,
    // "same" needs a room folder.
    [
      "a class without below (overlap)",
      overlap,
      (r) => (r.resource.overlappers = ["room+same"]),
    ],
    [
      "the empty class (overlap)",
      overlap,
      (r) => (r.resource.overlappers = [""]),
    ],
    [
      "a workload with the empty class (overlap)",
      overlap,
      (r) => {
        r.principal.isAgent = false;
        r.principal.belowStandard = false;
        r.resource.overlappers = [""];
      },
    ],
    [
      '"same" with no room folder (keep)',
      keep,
      (r) => (r.resource.overlappers = ["below+same"]),
    ],
  ];
  // MUTANT: drop one condition of folder-facts-invalid (dies on its row).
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

  test("each of the 8 classes is valid on keep with a room folder", () => {
    const bad: string[] = [];
    for (const c of ALL_CLASSES) {
      const r = keep();
      r.principal.roomHasFolder = true;
      r.resource.overlappers = [c];
      const d = decide(r);
      if (!d.allow && d.code === POLICY_FACTS_INVALID) bad.push(c);
    }
    expect(bad).toEqual([]);
    takePolicyEvents();
  });
});

// ------------------------------------------------------------ the proofs

describe("folder.*: the proofs", () => {
  // MUTANT: drop an action's property from proofs.ts (dies on the list).
  test("every folder action has a property that must hold, and its file exists", () => {
    const missing: string[] = [];
    for (const action of [
      "folder.keep",
      "folder.overlap",
      "folder.state",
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

// ------------------------------------------------------------ the text map

const FOLDER_RULES = readFileSync(
  join(import.meta.dir, "rules", "folder.cedar"),
  "utf8",
);

describe("folder.*: the text map only names a deny (C2)", () => {
  const empty = () => stateOf(PLACES[0]);
  const withFolderAgent = () =>
    stateOf({
      name: "",
      agents: [agent("x", "folder", "B", ROOM)],
      schedules: [],
      apps: [],
    });

  // MUTANT: a map that refuses on a fact after Cedar allowed (dies on the
  // first expect).
  test("Cedar's allow is the answer, whatever the facts", () => {
    const text = shippedPolicyText();
    expect(text.includes(FOLDER_RULES)).toBe(true);
    // Enabling condition: the shipped rules refuse each.
    const refused = () => [
      confinedFolderRefusal(KEEP_ACTORS[0], HOME, empty(), ANY_FOLDER),
      folderOverlapRefusal(ROOM, null, withFolderAgent()),
      stateFolderRefusal(join(STATE, "sub"), STATE),
    ];
    expect(refused().every((a) => typeof a === "string")).toBe(true);
    planted = true;
    setCedarPoliciesForTest(
      `${text.replace(FOLDER_RULES, "")}\n@id("test-folder-allow-all")\npermit (principal, action in [Action::"folder.keep", Action::"folder.overlap", Action::"folder.state"], resource);\n`,
    );
    expect(refused()).toEqual([null, null, null]);
    takePolicyEvents();
  });

  // A deny the map cannot name still refuses, with a text and no failure.
  // MUTANT: a map that answers null when no fact names the deny.
  test("a deny no fact names is a refusal", () => {
    const allowed = () => [
      confinedFolderRefusal(KEEP_ACTORS[0], OTHER, empty(), ANY_FOLDER),
      folderOverlapRefusal(OTHER, null, empty()),
      stateFolderRefusal(OTHER, STATE),
    ];
    expect(allowed()).toEqual([null, null, null]);
    planted = true;
    setCedarPoliciesForTest(
      `${shippedPolicyText()}\n@id("test-folder-deny-all")\nforbid (principal, action in [Action::"folder.keep", Action::"folder.overlap", Action::"folder.state"], resource);\n`,
    );
    const answers = allowed();
    expect(answers.map((a) => typeof a)).toEqual([
      "string",
      "string",
      "string",
    ]);
    // The keep text names the agent; none is the failure text.
    expect((answers[0] as string).includes("Actor")).toBe(true);
    takePolicyEvents();
  });
});

// ------------------------------------------------------------ failures

describe("folder.*: a failure of the policy core", () => {
  const cases = () => {
    const empty = stateOf(PLACES[0]);
    const withFolderAgent = stateOf({
      name: "",
      agents: [agent("x", "folder", "B", ROOM)],
      schedules: [],
      apps: [],
    });
    return [
      // Allowed, then refused, at each decision.
      confinedFolderRefusal(KEEP_ACTORS[0], OTHER, empty, ANY_FOLDER),
      confinedFolderRefusal(KEEP_ACTORS[0], HOME, empty, ANY_FOLDER),
      folderOverlapRefusal(OTHER, null, withFolderAgent),
      folderOverlapRefusal(ROOM, null, withFolderAgent),
      stateFolderRefusal(OTHER, STATE),
      stateFolderRefusal(join(STATE, "sub"), STATE),
    ];
  };
  const kinds = (answers: FolderAnswer[]) =>
    answers.map((a) =>
      isFolderFailure(a) ? a.failure : a === null ? "allow" : "refuse",
    );

  // MUTANT: an answer that reads a failed decision as an allow, or keeps
  // the refusal text of the facts (dies on the list).
  test("no rules loaded: every decision is a failure, never an allow or a text", () => {
    expect(kinds(cases())).toEqual([
      "allow",
      "refuse",
      "allow",
      "refuse",
      "allow",
      "refuse",
    ]);
    unloadCedarPoliciesForTest();
    planted = true;
    expect(kinds(cases())).toEqual(Array(6).fill(POLICY_ENGINE_ERROR));
    takePolicyEvents();
  });

  test("facts-invalid: every decision is a failure with its code", () => {
    const text = shippedPolicyText();
    const at = text.indexOf('@id("folder-facts-invalid")');
    const unless = text.indexOf("unless {", at);
    expect([at > 0, unless > at]).toEqual([true, true]);
    planted = true;
    setCedarPoliciesForTest(
      `${text.slice(0, unless)}unless { false &&${text.slice(unless + "unless {".length)}`,
    );
    expect(kinds(cases())).toEqual(Array(6).fill(POLICY_FACTS_INVALID));
    expect(
      takePolicyEvents().filter((e) => String(e.kind) !== "facts-invalid"),
    ).toEqual([]);
  });
});
