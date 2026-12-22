// Phase 1.3 - Load-time migration characterization + the pre-userid backup helper.
//
// Freezes the migrations that fire when the persistence loaders read a
// pre-current on-disk shape: the agents.json shape-detection + field backfills,
// the tasks/cronjobs/runs `device`->`username` + permission-mode coercions, the
// users.json legacy name-keyed -> id-keyed rewrite + field normalization, the
// office-prompt.md / cronjobs-prompt fold-ins, and migrations.ts's one-shot
// pre-userid backup (the boot-order safety surface 3c can perturb).
//
// Same seam discipline as persistence.test.ts: drive the loaders directly
// against a pre-seeded temp STATE_ROOT (NOT the WS harness, which wipes it).
//
// Disk-rewrite precision (a load-time migration either rewrites the file or
// not, and that distinction matters for the refactor):
//   - users.json name-keyed -> id-keyed: rewrites IMMEDIATELY -> asserted on disk.
//   - loadOfficeConfig() w/ legacy office-prompt.md: writes office-config.json
//     ONLY when the legacy prompt is non-empty.
//   - migrateCronjobsPromptFromOfficeConfig(): writes cronjobs-prompt.md ONLY
//     when that file is absent.
//
// Console: the migration paths log intentionally. beforeEach silences
// console.log/error so the lines do not become suite noise, and afterEach
// restores them.
//
// The loadLog legacy `images` -> `attachments` read-time migration
// (persistence.ts) was deferred from the initial 1.3 net (by review agreement)
// as a log/attachment-compat concern rather than part of the room-shape /
// pre-flatten migration story. It is a load-time migration, so it landed back
// here when the deferral was reconciled - see the final describe below.

import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import {
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
  readdirSync,
} from "fs";
import { join } from "path";
import { STATE_ROOT } from "../config.ts";
import { removeStateDir } from "./temp-state.ts";
import { createTaskStore } from "../task-store.ts";
import {
  loadAgents,
  saveAgents,
  loadAgentHistory,
  saveAgentHistory,
  loadOfficeConfig,
  loadLog,
} from "../persistence.ts";
import {
  loadCronjobs,
  loadRuns,
  loadCronjobsPrompt,
  migrateCronjobsPromptFromOfficeConfig,
} from "../cronjob-persistence.ts";
import {
  listUsers,
  getUserById,
  getUserByName,
  updateUserById,
  _testResetUsers,
} from "../users.ts";
import {
  runPreUseridBackupIfNeeded,
  _testResetSentinel,
} from "../migrations.ts";

let origLog: typeof console.log;
let origErr: typeof console.error;

function resetStateRoot(): void {
  removeStateDir(STATE_ROOT);
  mkdirSync(STATE_ROOT, { recursive: true });
  _testResetUsers();
  _testResetSentinel();
}

const stateFile = (rel: string): string => join(STATE_ROOT, rel);

function seed(rel: string, value: unknown): void {
  const path = stateFile(rel);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(
    path,
    typeof value === "string" ? value : JSON.stringify(value, null, 2),
  );
}

beforeEach(() => {
  resetStateRoot();
  origLog = console.log;
  origErr = console.error;
  console.log = () => {};
  console.error = () => {};
});

afterEach(() => {
  console.log = origLog;
  console.error = origErr;
});

const HEX8 = /^[0-9a-f]{8}$/;

// ---------------------------------------------------------------------------
// agents.json shape detection
// ---------------------------------------------------------------------------

describe("agents.json shape detection (Phase 1.3)", () => {
  // An unusable agents.json still boots: one generated default room. A file
  // whose bytes the next saveAgents would destroy (unparseable, or JSON that
  // is not an array) is first renamed aside as agents.json.corrupt-<ms> and
  // logged, so an operator can recover the office. An absent file or `[]`
  // holds nothing to lose and is left where it is.
  const asides = (): string[] =>
    readdirSync(STATE_ROOT).filter((n) => n.startsWith("agents.json.corrupt"));
  for (const [what, content, quarantined] of [
    ["missing file", undefined, false],
    ["empty array", [], false],
    ["non-array JSON", { not: "an array" }, true],
    ["corrupt JSON", "{ this is not valid json", true],
  ] as const) {
    it(`${what} -> one generated default room with no agents, ${quarantined ? "original bytes moved aside" : "nothing moved aside"}`, () => {
      if (content !== undefined) seed("agents.json", content);
      const original =
        content === undefined
          ? null
          : readFileSync(stateFile("agents.json"), "utf-8");
      const errors: string[] = [];
      console.error = (...args: unknown[]) => {
        errors.push(args.map(String).join(" "));
      };

      const rooms = loadAgents();
      expect(rooms.length).toBe(1);
      expect(rooms[0].name).toBe("Room 1");
      expect(rooms[0].prompt).toBeNull();
      expect(rooms[0].agents).toEqual([]);
      expect(rooms[0].id).toMatch(HEX8);

      if (!quarantined) {
        expect(asides()).toEqual([]);
        expect(errors.filter((e) => e.includes("agents.json"))).toEqual([]);
        if (original === null) {
          expect(existsSync(stateFile("agents.json"))).toBe(false);
        } else {
          expect(readFileSync(stateFile("agents.json"), "utf-8")).toBe(
            original,
          );
        }
        return;
      }

      // The original bytes are in exactly one aside file, and the live name
      // is free for the next save.
      if (original === null) throw new Error("quarantined rows seed a file");
      expect(existsSync(stateFile("agents.json"))).toBe(false);
      const moved = asides();
      expect(moved).toHaveLength(1);
      expect(moved[0]).toMatch(/^agents\.json\.corrupt-\d+$/);
      expect(readFileSync(stateFile(moved[0]), "utf-8")).toBe(original);
      expect(errors.some((e) => e.includes("agents.json"))).toBe(true);

      // The save that used to destroy the office writes the default room to
      // agents.json and leaves the aside byte-identical.
      saveAgents(rooms);
      expect(asides()).toEqual(moved);
      expect(readFileSync(stateFile(moved[0]), "utf-8")).toBe(original);
      const saved = JSON.parse(
        readFileSync(stateFile("agents.json"), "utf-8"),
      ) as { id: string }[];
      expect(saved.map((r) => r.id)).toEqual([rooms[0].id]);
    });
  }

  it("legacy array-of-arrays (PersistedAgent[][]) -> one room per sub-array, generated ids", () => {
    seed("agents.json", [
      [
        {
          id: "a1",
          name: "A1",
          desk: 0,
          cwd: "/",
          outfit: {},
          permissionMode: "default",
          modelFamily: "opus",
          lastSessionId: null,
          topic: null,
          customInstructions: null,
        },
      ],
      [
        {
          id: "b1",
          name: "B1",
          desk: 0,
          cwd: "/",
          outfit: {},
          permissionMode: "default",
          modelFamily: "opus",
          lastSessionId: null,
          topic: null,
          customInstructions: null,
        },
      ],
    ]);
    const rooms = loadAgents();
    expect(rooms.length).toBe(2);
    expect(rooms.map((r) => r.name)).toEqual(["Room 1", "Room 2"]);
    expect(rooms.every((r) => HEX8.test(r.id))).toBe(true);
    expect(rooms[0].agents.map((a) => a.id)).toEqual(["a1"]);
    expect(rooms[1].agents.map((a) => a.id)).toEqual(["b1"]);
  });

  it("legacy flat PersistedAgent[] -> single 'Room 1' wrapping every agent", () => {
    seed("agents.json", [
      {
        id: "a1",
        name: "A1",
        desk: 0,
        cwd: "/",
        outfit: {},
        permissionMode: "default",
        modelFamily: "opus",
        lastSessionId: null,
        topic: null,
        customInstructions: null,
      },
      {
        id: "a2",
        name: "A2",
        desk: 1,
        cwd: "/",
        outfit: {},
        permissionMode: "default",
        modelFamily: "opus",
        lastSessionId: null,
        topic: null,
        customInstructions: null,
      },
    ]);
    const rooms = loadAgents();
    expect(rooms.length).toBe(1);
    expect(rooms[0].name).toBe("Room 1");
    expect(HEX8.test(rooms[0].id)).toBe(true);
    expect(rooms[0].agents.map((a) => a.id)).toEqual(["a1", "a2"]);
  });
});

// ---------------------------------------------------------------------------
// agents.json field migrations
// ---------------------------------------------------------------------------

describe("agents.json field migrations (Phase 1.3)", () => {
  function seedRoomWithAgent(
    agent: Record<string, unknown>,
    room: Record<string, unknown> = {},
  ): void {
    seed("agents.json", [
      {
        id: "aaaa0001",
        name: "Room 1",
        prompt: null,
        agents: [agent],
        ...room,
      },
    ]);
  }

  it("backfills modelFamily from a legacy exact `model` id and drops `model`", () => {
    seedRoomWithAgent({
      id: "a1",
      name: "Legacy",
      desk: 0,
      cwd: "/",
      outfit: {},
      permissionMode: "default",
      model: "claude-opus-4-6", // legacy exact id, no modelFamily
      lastSessionId: null,
      topic: null,
      customInstructions: null,
      username: "Morgan",
    });
    const agent = loadAgents()[0].agents[0];
    expect(agent.modelFamily).toBe("opus");
    expect(Object.hasOwn(agent, "model")).toBe(false);
  });

  // The manager snapshot was stored as `username` before task f41c93e9, and
  // written under both keys for one release (removed in task 744fa64a). The
  // loader still reads it from older files: a present `manager` key wins even
  // when null; only a record with neither key is stamped null.
  const MANAGER_CASES: [string, Record<string, unknown>, string | null][] = [
    ["neither key (pre user/device split)", {}, null],
    ["username only (older release)", { username: "Nil" }, "Nil"],
    ["manager only", { manager: "Nil" }, "Nil"],
    ["both keys", { manager: "Nil", username: "Nil" }, "Nil"],
    [
      "manager null beside a username",
      { manager: null, username: "Nil" },
      null,
    ],
  ];

  it("loadAgents resolves the manager snapshot from manager, else username", () => {
    seed("agents.json", [
      {
        id: "aaaa0001",
        name: "Room 1",
        prompt: null,
        agents: MANAGER_CASES.map(([, keys], desk) => ({
          id: `a${desk}`,
          name: `Agent ${desk}`,
          desk,
          cwd: "/",
          outfit: {},
          permissionMode: "default",
          modelFamily: "opus",
          lastSessionId: null,
          topic: null,
          customInstructions: null,
          ...keys,
        })),
      },
    ]);
    const loaded = loadAgents()[0].agents;
    expect(loaded.map((a) => a.id)).toEqual(
      MANAGER_CASES.map((_, i) => `a${i}`),
    );
    expect(loaded.map((a) => a.manager)).toEqual(
      MANAGER_CASES.map(([, , manager]) => manager),
    );
  });

  it("loadAgentHistory resolves the manager snapshot the same way", () => {
    seed(
      "agent-history.json",
      Object.fromEntries(
        MANAGER_CASES.map(([, keys], i) => [
          `h${i}`,
          { name: `Killed ${i}`, cwd: "/", userId: null, ...keys },
        ]),
      ),
    );
    const history = loadAgentHistory();
    expect(MANAGER_CASES.map((_, i) => history[`h${i}`]?.manager)).toEqual(
      MANAGER_CASES.map(([, , manager]) => manager),
    );
  });

  it("a loaded record is saved with `manager` only, whatever `username` it was loaded with", () => {
    const agents = MANAGER_CASES.map(([, keys], desk) => ({
      id: `a${desk}`,
      name: `Agent ${desk}`,
      desk,
      cwd: "/",
      outfit: {},
      permissionMode: "default",
      modelFamily: "opus",
      lastSessionId: null,
      topic: null,
      customInstructions: null,
      ...keys,
    }));
    seed("agents.json", [
      { id: "aaaa0001", name: "Room 1", prompt: null, agents },
    ]);
    seed(
      "agent-history.json",
      Object.fromEntries(
        MANAGER_CASES.map(([, keys], i) => [
          `h${i}`,
          { name: `Killed ${i}`, cwd: "/", userId: null, ...keys },
        ]),
      ),
    );
    saveAgents(loadAgents());
    saveAgentHistory(loadAgentHistory());
    const savedAgents = (
      JSON.parse(readFileSync(stateFile("agents.json"), "utf8")) as {
        agents: Record<string, unknown>[];
      }[]
    )[0].agents;
    const savedHistory = Object.values(
      JSON.parse(
        readFileSync(stateFile("agent-history.json"), "utf8"),
      ) as Record<string, Record<string, unknown>>,
    );
    const expected = MANAGER_CASES.map(([, , manager]) => ({
      manager,
      username: false,
    }));
    for (const saved of [savedAgents, savedHistory])
      expect(
        saved.map((record) => ({
          manager: record.manager,
          username: Object.hasOwn(record, "username"),
        })),
      ).toEqual(expected);
  });

  it("backfills a missing room id (generated hex) and coerces a non-string prompt to null", () => {
    seed("agents.json", [
      // id missing, prompt is a number -> coerced to null.
      { name: "Room 1", prompt: 123, agents: [] },
    ]);
    const room = loadAgents()[0];
    expect(HEX8.test(room.id)).toBe(true);
    expect(room.prompt).toBeNull();
  });

  it("strips a legacy per-room envFile (env is per-user now)", () => {
    seed("agents.json", [
      {
        id: "aaaa0001",
        name: "Room 1",
        prompt: null,
        envFile: "/legacy/room.env",
        agents: [],
      },
    ]);
    const room = loadAgents()[0];
    expect(Object.hasOwn(room, "envFile")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// tasks.json migration
// ---------------------------------------------------------------------------

describe("tasks.json migration (Phase 1.3)", () => {
  it("migrates legacy `device` -> `username` and drops `device`", () => {
    seed("tasks.json", [
      {
        id: "t1",
        title: "Old",
        status: "open",
        createdBy: "Morgan",
        createdAt: 1,
        device: "Nil",
      },
      {
        id: "t2",
        title: "New",
        status: "open",
        createdBy: "Morgan",
        createdAt: 2,
        username: "Marc",
      },
    ]);
    const [t1, t2] = createTaskStore().load();
    expect(t1.username).toBe("Nil");
    expect(Object.hasOwn(t1, "device")).toBe(false);
    expect(t2.username).toBe("Marc"); // already-migrated rows untouched
  });
});

// ---------------------------------------------------------------------------
// cronjobs.json + runs.json migrations
// ---------------------------------------------------------------------------

describe("cronjobs.json / runs.json migrations (Phase 1.3)", () => {
  it("cronjobs: device->username, agentType default 'claude', permissionMode 'auto'->'bypassPermissions'", () => {
    seed("cronjobs/cronjobs.json", [
      {
        id: "job00001",
        name: "Legacy job",
        schedule: { type: "interval", minutes: 60 },
        prompt: "go",
        cwd: "/",
        modelFamily: "opus",
        effort: "high",
        permissionMode: "auto", // legacy -> bypassPermissions
        enabled: true,
        createdBy: "Morgan",
        userId: null,
        device: "Nil", // legacy -> username
        createdAt: 1,
        lastFireAt: null,
        nextFireAt: 2,
        // agentType absent -> defaults to "claude"
      },
    ]);
    const [job] = loadCronjobs();
    expect(job.username).toBe("Nil");
    expect(Object.hasOwn(job, "device")).toBe(false);
    expect(job.agentType).toBe("claude");
    expect(job.permissionMode).toBe("bypassPermissions");
  });

  it("runs: agentTypeSnapshot default 'claude', permissionModeSnapshot 'auto'->'bypassPermissions'", () => {
    seed("cronjobs/job00001/runs.json", [
      {
        id: "run00001",
        cronjobId: "job00001",
        cronjobName: "Legacy job",
        trigger: "scheduled",
        status: "completed",
        startedAt: 1,
        endedAt: 2,
        errorReason: null,
        promptSnapshot: "go",
        modelFamilySnapshot: "opus",
        effortSnapshot: "high",
        cwdSnapshot: "/",
        permissionModeSnapshot: "auto", // legacy -> bypassPermissions
        rootSessionId: "rs1",
        previewText: "",
        // agentTypeSnapshot absent -> defaults to "claude"
      },
    ]);
    const [run] = loadRuns("job00001");
    expect(run.agentTypeSnapshot).toBe("claude");
    expect(run.permissionModeSnapshot).toBe("bypassPermissions");
  });
});

// ---------------------------------------------------------------------------
// users.json migrations
// ---------------------------------------------------------------------------

describe("users.json legacy name-keyed -> id-keyed migration (Phase 1.3)", () => {
  it("mints ids for legacy records AND rewrites users.json id-keyed on disk", () => {
    // Pre-userid shape: keyed by lowercase(name), records have NO id field.
    seed("users.json", {
      alice: { name: "Alice", role: "owner", allowedRooms: [], notifRooms: [] },
      bob: { name: "Bob", role: "member", allowedRooms: [], notifRooms: [] },
    });
    _testResetUsers();

    const users = listUsers();
    expect(users.length).toBe(2);
    for (const u of users) expect(HEX8.test(u.id)).toBe(true);

    // The migration rewrites the file IMMEDIATELY (id-keyed), unlike loadAgents.
    const onDisk = JSON.parse(
      readFileSync(stateFile("users.json"), "utf-8"),
    ) as Record<string, { id?: string; name?: string }>;
    for (const [key, rec] of Object.entries(onDisk)) {
      expect(HEX8.test(key)).toBe(true); // key is now the minted id, not "alice"
      expect(rec.id).toBe(key); // record carries the same id
    }
    // Name lookup still resolves through the freshly-minted id.
    expect(getUserByName("Alice")?.role).toBe("owner");
  });
});

describe("users.json field normalization (Phase 1.3)", () => {
  it("normalizes a legacy 'all' allowedRooms/notifRooms sentinel to [] at the loader", () => {
    // NOTE: this is the LOADER fallback. The boot-time expansion of "all" to a
    // concrete room-id snapshot runs in a separate boot migration BEFORE
    // users.ts loads; it is not exercised here. Record carries an id so no
    // id-minting/disk-rewrite is triggered - this isolates the normalization.
    seed("users.json", {
      u1: {
        id: "u1",
        name: "Al",
        role: "owner",
        allowedRooms: "all",
        notifRooms: "all",
        memberPrompt: "   ",
        avatarColor: "not-a-color",
        avatarVariant: "bogus-variant",
      },
    });
    _testResetUsers();
    const u = getUserById("u1");
    expect(u?.allowedRooms).toEqual([]);
    expect(u?.notifRooms).toEqual([]);
    expect(u?.memberPrompt).toBeNull(); // whitespace -> null
    expect(u?.role).toBe("owner");
    expect(u?.avatarColor).toMatch(/^#[0-9a-f]{6}$/); // invalid -> deterministic default
    expect(u?.avatarVariant).toBe("classic"); // invalid -> classic
  });

  it("preserves valid fields and defaults a missing role to 'member'", () => {
    seed("users.json", {
      u1: {
        id: "u1",
        name: "Val",
        // role missing -> member
        allowedRooms: ["r1"],
        notifRooms: ["r1"],
        memberPrompt: "I am Val.",
        avatarColor: "#AABBCC",
        avatarVariant: "big-eyes",
      },
    });
    _testResetUsers();
    const u = getUserById("u1");
    expect(u?.role).toBe("member");
    expect(u?.memberPrompt).toBe("I am Val.");
    expect(u?.avatarColor).toBe("#aabbcc"); // normalized to lowercase
    expect(u?.avatarVariant).toBe("big-eyes");
  });

  it("backfills missing view-preference fields (hidden/order) to [] and preserves/normalizes present ones (Phase 3b)", () => {
    seed("users.json", {
      // Legacy record predating Phase 3b: no hidden/order keys at all.
      legacy: {
        id: "legacy",
        name: "Legacy",
        role: "member",
        allowedRooms: ["r1", "r2"],
        notifRooms: ["r1"],
      },
      // Valid view prefs -> preserved verbatim.
      withprefs: {
        id: "withprefs",
        name: "Pref",
        role: "member",
        allowedRooms: ["r1", "r2"],
        hidden: ["r2"],
        order: ["r2", "r1"],
        tucked: ["r1"],
      },
      // Malformed (non-array) view prefs -> normalized to [].
      bad: {
        id: "bad",
        name: "Bad",
        role: "member",
        allowedRooms: ["r1"],
        hidden: "r1",
        order: 42,
        tucked: { r1: true },
      },
    });
    _testResetUsers();
    const legacy = getUserById("legacy");
    expect(legacy?.hidden).toEqual([]);
    expect(legacy?.order).toEqual([]);
    expect(legacy?.tucked).toEqual([]);
    const withprefs = getUserById("withprefs");
    expect(withprefs?.hidden).toEqual(["r2"]);
    expect(withprefs?.order).toEqual(["r2", "r1"]);
    expect(withprefs?.tucked).toEqual(["r1"]);
    const bad = getUserById("bad");
    expect(bad?.hidden).toEqual([]);
    expect(bad?.order).toEqual([]);
    expect(bad?.tucked).toEqual([]);
  });

  // Task 0c3fa26f: the one-box turnEndPush (main only) became the per-room
  // pushRooms. A member who had it on gets the rooms with notifications on;
  // the rewrite leaves no turnEndPush on disk, and a second load changes
  // nothing.
  it("turns turnEndPush into pushRooms once and drops it from disk", () => {
    seed("users.json", {
      on: {
        id: "on",
        name: "On",
        role: "member",
        allowedRooms: ["r1", "r2"],
        notifRooms: ["r1", "r2"],
        turnEndPush: true,
      },
      off: {
        id: "off",
        name: "Off",
        role: "member",
        allowedRooms: ["r1"],
        notifRooms: ["r1"],
        turnEndPush: false,
      },
      never: {
        id: "never",
        name: "Never",
        role: "member",
        allowedRooms: ["r1"],
        notifRooms: ["r1"],
        pushRooms: ["r1"],
      },
    });
    _testResetUsers();
    expect(getUserById("on")?.pushRooms).toEqual(["r1", "r2"]);
    expect(getUserById("off")?.pushRooms).toEqual([]);
    expect(getUserById("never")?.pushRooms).toEqual(["r1"]);
    const onDisk = JSON.parse(
      readFileSync(stateFile("users.json"), "utf-8"),
    ) as Record<string, Record<string, unknown>>;
    for (const id of ["on", "off", "never"]) {
      expect("turnEndPush" in onDisk[id]).toBe(false);
    }
    expect(onDisk.on.pushRooms).toEqual(["r1", "r2"]);

    // The member then clears a room; a reload keeps that choice.
    _testResetUsers();
    updateUserById("on", { pushRooms: ["r2"] });
    _testResetUsers();
    expect(getUserById("on")?.pushRooms).toEqual(["r2"]);
  });

  // Task 7c3856ae: the chat always folds, so the two show choices went. A
  // users.json that holds them loads, and the next write drops them.
  it("loads a member who had showToolCalls and showAgentMessages on, without them, and the next write drops them", () => {
    const retired = ["showToolCalls", "showAgentMessages"];
    const held = (rec: object) => retired.filter((key) => key in rec);
    seed("users.json", {
      shows: {
        id: "shows",
        name: "Shows",
        role: "member",
        allowedRooms: ["r1"],
        language: "es",
        showToolCalls: true,
        showAgentMessages: true,
      },
    });
    _testResetUsers();
    const loaded = getUserById("shows")!;
    expect(loaded).toMatchObject({ name: "Shows", language: "es" });
    expect(held(loaded)).toEqual([]);
    updateUserById("shows", { language: "ca" });
    const onDisk = JSON.parse(
      readFileSync(stateFile("users.json"), "utf-8"),
    ) as Record<string, Record<string, unknown>>;
    expect(onDisk.shows.language).toBe("ca");
    expect(held(onDisk.shows)).toEqual([]);
  });

  // Task 611c968e: the four view boxes became one ordered level. A stored
  // combination off the levels moves to the nearest level that keeps what
  // the member gets: a hidden or tucked room loses its notifications and
  // push, and a push room gains notifications. Room x of each record is one
  // row of the mapping table; r9 is a valid room that must not move.
  it("moves each record's view lists onto a level once, and leaves a record already on one as it is", () => {
    const rec = (
      id: string,
      x: { hidden?: true; tucked?: true; notif?: true; push?: true },
    ) => ({
      id,
      name: id,
      role: "member",
      allowedRooms: ["x", "r9"],
      createdAt: 1,
      hidden: x.hidden ? ["x"] : [],
      tucked: x.tucked ? ["x"] : [],
      notifRooms: x.notif ? ["r9", "x"] : ["r9"],
      pushRooms: x.push ? ["x", "r9"] : ["r9"],
    });
    const rows = {
      hiddenall: rec("hiddenall", {
        hidden: true,
        tucked: true,
        notif: true,
        push: true,
      }),
      tuckednp: rec("tuckednp", { tucked: true, notif: true, push: true }),
      tuckedp: rec("tuckedp", { tucked: true, push: true }),
      pushonly: rec("pushonly", { push: true }),
    };
    // On a level already: tucked, shown, notifications, push. Compact JSON,
    // so a rewrite (pretty-printed) would show in the bytes.
    const valid = {
      tucked: rec("tucked", { tucked: true }),
      shown: rec("shown", {}),
      notify: rec("notify", { notif: true }),
      both: rec("both", { notif: true, push: true }),
    };
    seed("users.json", JSON.stringify(valid));
    _testResetUsers();
    listUsers();
    expect(readFileSync(stateFile("users.json"), "utf-8")).toBe(
      JSON.stringify(valid),
    );
    expect(getUserById("both")?.notifRooms).toEqual(["r9", "x"]);
    expect(getUserById("both")?.pushRooms).toEqual(["x", "r9"]);

    seed("users.json", JSON.stringify({ ...valid, ...rows }));
    _testResetUsers();
    const has = (id: string) => {
      const u = getUserById(id)!;
      return {
        hidden: u.hidden.includes("x"),
        tucked: u.tucked.includes("x"),
        notif: u.notifRooms.includes("x"),
        push: u.pushRooms.includes("x"),
      };
    };
    expect(has("hiddenall")).toEqual({
      hidden: true,
      tucked: true,
      notif: false,
      push: false,
    });
    expect(has("tuckednp")).toEqual({
      hidden: false,
      tucked: true,
      notif: false,
      push: false,
    });
    expect(has("tuckedp")).toEqual({
      hidden: false,
      tucked: true,
      notif: false,
      push: false,
    });
    expect(has("pushonly")).toEqual({
      hidden: false,
      tucked: false,
      notif: true,
      push: true,
    });
    for (const id of Object.keys({ ...valid, ...rows })) {
      expect(getUserById(id)?.notifRooms).toContain("r9");
      expect(getUserById(id)?.pushRooms).toContain("r9");
    }
    // Persisted: a reload from disk reads the moved lists.
    const onDisk = JSON.parse(
      readFileSync(stateFile("users.json"), "utf-8"),
    ) as Record<string, Record<string, unknown>>;
    expect(onDisk.tuckednp.notifRooms).toEqual(["r9"]);
    expect(onDisk.tuckednp.pushRooms).toEqual(["r9"]);
    expect([...(onDisk.pushonly.notifRooms as string[])].sort()).toEqual([
      "r9",
      "x",
    ]);
    expect(onDisk.hiddenall.pushRooms).toEqual(["r9"]);
  });
});

// ---------------------------------------------------------------------------
// office-config / cronjobs-prompt fold-ins
// ---------------------------------------------------------------------------

describe("office-config legacy office-prompt.md fold-in (Phase 1.3)", () => {
  it("folds a non-empty office-prompt.md into office-config.json (writes the config file)", () => {
    seed("office-prompt.md", "Legacy office prompt.\n");
    const cfg = loadOfficeConfig();
    expect(cfg.prompt).toBe("Legacy office prompt.\n");
    expect(cfg.envFile).toBeNull();
    expect(cfg.name).toBeNull();
    // Non-empty legacy prompt -> config file is materialized on disk.
    expect(existsSync(stateFile("office-config.json"))).toBe(true);
  });

  it("an empty office-prompt.md yields a null prompt and does NOT create office-config.json", () => {
    seed("office-prompt.md", "   \n");
    const cfg = loadOfficeConfig();
    expect(cfg.prompt).toBeNull();
    // Nothing worth persisting -> no fresh file touched.
    expect(existsSync(stateFile("office-config.json"))).toBe(false);
  });
});

describe("cronjobs-prompt fold-in from office-config (Phase 1.3)", () => {
  it("migrates a legacy cronjobsPrompt from office-config.json into cronjobs-prompt.md", () => {
    seed("office-config.json", {
      prompt: null,
      cronjobsPrompt: "Legacy cron prompt",
    });
    migrateCronjobsPromptFromOfficeConfig();
    expect(existsSync(stateFile("cronjobs/cronjobs-prompt.md"))).toBe(true);
    expect(loadCronjobsPrompt()).toBe("Legacy cron prompt");
  });

  it("is a no-op when cronjobs-prompt.md already exists (does not overwrite)", () => {
    seed("cronjobs/cronjobs-prompt.md", "Current cron prompt");
    seed("office-config.json", { cronjobsPrompt: "Legacy cron prompt" });
    migrateCronjobsPromptFromOfficeConfig();
    expect(loadCronjobsPrompt()).toBe("Current cron prompt");
  });
});

// ---------------------------------------------------------------------------
// migrations.ts - runPreUseridBackupIfNeeded (boot-order safety surface)
// ---------------------------------------------------------------------------

describe("runPreUseridBackupIfNeeded (Phase 1.3)", () => {
  const SENTINEL = ".pre-userid-migration-applied";
  const backupsDir = () => stateFile("backups");

  it("is a no-op when the sentinel already exists (even with relevant state present)", () => {
    seed("users.json", { u1: { id: "u1", name: "Al", role: "owner" } });
    seed(SENTINEL, "already applied\n"); // sentinel short-circuits before backup
    runPreUseridBackupIfNeeded();
    expect(existsSync(backupsDir())).toBe(false);
  });

  it("fresh install (no relevant state) writes the sentinel and creates no backup bundle", () => {
    runPreUseridBackupIfNeeded();
    expect(existsSync(stateFile(SENTINEL))).toBe(true);
    expect(existsSync(backupsDir())).toBe(false);
  });

  it("seeded relevant state creates exactly one backup bundle and copies the file", () => {
    seed("users.json", { u1: { id: "u1", name: "Al", role: "owner" } });
    runPreUseridBackupIfNeeded();

    expect(existsSync(stateFile(SENTINEL))).toBe(true);
    const bundles = readdirSync(backupsDir());
    expect(bundles.length).toBe(1);
    expect(bundles[0].startsWith("pre-userid-migration-")).toBe(true);
    // The seeded file was copied into the bundle.
    expect(existsSync(join(backupsDir(), bundles[0], "users.json"))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// loadLog legacy `images` -> `attachments` read-time migration
// (deferred from the initial 1.3 net by review agreement; reconciled here)
// ---------------------------------------------------------------------------

describe("loadLog images -> attachments read-time migration (Phase 1.3, deferred)", () => {
  const agentId = "agent-mig";
  const sessionId = "sess-mig";

  function seedLog(entries: unknown[]): void {
    seed(
      `logs/${agentId}/${sessionId}.jsonl`,
      entries.map((e) => JSON.stringify(e)).join("\n") + "\n",
    );
  }

  it("migrates a legacy images[] entry to attachments and drops the images field", () => {
    seedLog([
      {
        id: "e1",
        agentId,
        timestamp: 1,
        kind: "file-view",
        content: "legacy",
        images: [
          "pic.png",
          "report.pdf",
          "weird.xyz",
          "notes.yaml",
          "clip.mp4",
        ],
      },
      { id: "e2", agentId, timestamp: 2, kind: "text", content: "plain" },
    ]);
    const entries = loadLog(agentId, sessionId);
    expect(entries.length).toBe(2);
    // images -> attachments: ext-mapped mediaType (unknown ext -> octet-stream),
    // originalName == filename, size 0.
    expect(entries[0].attachments).toEqual([
      {
        filename: "pic.png",
        originalName: "pic.png",
        mediaType: "image/png",
        size: 0,
      },
      {
        filename: "report.pdf",
        originalName: "report.pdf",
        mediaType: "application/pdf",
        size: 0,
      },
      {
        filename: "weird.xyz",
        originalName: "weird.xyz",
        mediaType: "application/octet-stream",
        size: 0,
      },
      // The one shared mapping (server/mime-types.ts) also names text and
      // video types (task 3f5b8f33).
      {
        filename: "notes.yaml",
        originalName: "notes.yaml",
        mediaType: "text/yaml",
        size: 0,
      },
      {
        filename: "clip.mp4",
        originalName: "clip.mp4",
        mediaType: "video/mp4",
        size: 0,
      },
    ]);
    // The legacy field is removed after migration.
    expect((entries[0] as { images?: unknown }).images).toBeUndefined();
    // An entry without images is untouched (no attachments synthesized).
    expect(entries[1].attachments).toBeUndefined();
  });

  it("leaves an entry that already has attachments untouched (guard is images && !attachments)", () => {
    const existing = [
      {
        filename: "kept.png",
        originalName: "kept.png",
        mediaType: "image/png",
        size: 123,
      },
    ];
    seedLog([
      {
        id: "e1",
        agentId,
        timestamp: 1,
        kind: "file-view",
        content: "both",
        attachments: existing,
        images: ["ignored.png"],
      },
    ]);
    const entries = loadLog(agentId, sessionId);
    // Existing attachments are preserved unchanged.
    expect(entries[0].attachments).toEqual(existing);
  });
});
