// Phase 1.3 - Persistence round-trip + pre-flatten (stable-room-IDs) characterization.
//
// Freezes TODAY's on-disk persistence at the persistence-FUNCTION seam:
// loadAgents/saveAgents, the legacy tasks.json import, the cronjob config + run files,
// agent-history, office/server config, recent-cwds, and users (via the real
// write API - there is no saveUsers). Two jobs:
//   - Round-trip: write then load, asserting field preservation, so the Phase 3
//     refactor cannot silently drop or mangle a persisted field.
//   - Stable-room-IDs (3c) shape: agents.json stays a nested Room[] (NO
//     structural flatten - additive only). Phase 3c slice 1 stamps an explicit
//     roomId on each PersistedAgent, backfilled from its container room.
//
// Why NOT the WS harness (startTestServer): the harness WIPES + recreates
// STATE_ROOT on boot (clean slate per server), so it cannot host pre-seeded
// files. These tests drive the persistence functions directly against the
// preload's temp STATE_ROOT instead: write a seed JSON, call the loader, assert
// the loaded shape; for round-trips, save -> load -> assert.
//
// Isolation: beforeEach wipes + recreates STATE_ROOT (mirroring the harness) and
// resets the one cached module on this seam (users.ts). Most persistence
// functions are stateless reads/writes of STATE_ROOT, so no other cache to drop.

import { describe, it, expect, beforeEach } from "bun:test";
import {
  existsSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  statSync,
  utimesSync,
} from "fs";
import { join } from "path";
import { gzipSync } from "zlib";
import { STATE_ROOT } from "../config.ts";
import { removeStateDir } from "./temp-state.ts";
import { createTaskStore } from "../task-store.ts";
import { commitCompressed } from "../transcript-files.ts";
import {
  loadAgents,
  saveAgents,
  loadAgentHistory,
  saveAgentHistory,
  loadRecentCwds,
  saveRecentCwd,
  loadOfficeConfig,
  saveOfficeConfig,
  loadServerConfig,
  saveServerConfig,
  ensureSessionCwd,
  stampSessionEngineConfig,
  getSessionEngineConfig,
  backfillSessionEngineConfigs,
  listAgentSessions,
  appendLog,
  appendLogOrThrow,
  loadLog,
  loadLogWithAncestors,
  loadSessionsMap,
  loadSessionSummaryState,
  persistSessionSummary,
  type Room,
  type PersistedAgent,
  type AgentHistory,
} from "../persistence.ts";
import {
  loadCronjobs,
  saveCronjobs,
  loadRuns,
  saveRuns,
  appendRun,
  updateRun,
  findRun,
  loadCronjobHistory,
  saveCronjobHistory,
  loadCronjobsPrompt,
  saveCronjobsPrompt,
} from "../cronjob-persistence.ts";
import * as cronPersistence from "../cronjob-persistence.ts";
import { createCronjobManager } from "../cronjob-manager.ts";
import { baseDeps, intervalInput } from "./cronjob-manager-fixture.ts";
import {
  claimUser,
  updateUserById,
  getUserById,
  _testResetUsers,
} from "../users.ts";
import { _testResetSentinel } from "../migrations.ts";
import {
  createSessionSummarizer,
  type SummaryPrompt,
} from "../session-summary.ts";
import type {
  AgentOutfit,
  Cronjob,
  CronjobRun,
  LogEntry,
  UserRecord,
} from "../../shared/types.ts";
import { requireSafeId } from "../safe-id.ts";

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
  writeFileSync(path, JSON.stringify(value, null, 2));
}

beforeEach(() => {
  resetStateRoot();
});

// Shared, fully-populated outfit so fixtures carry every nested field.
const OUTFIT: AgentOutfit = {
  costume: "astronaut",
  hat: "cap",
  color: "#ff0000",
  hair: "#221100",
  hairStyle: "short",
  skin: "#ffccaa",
  beard: "none",
  accessory: "glasses",
};

// ---------------------------------------------------------------------------
// Round-trip: agents
// ---------------------------------------------------------------------------

// What a compress commits (server/storage-compress.ts): the gzip of the
// .jsonl, with its mtime, in place of the .jsonl.
function compressTranscript(dir: string, sessionId: string): void {
  const plain = join(dir, `${sessionId}.jsonl`);
  const { size, mtimeMs } = statSync(plain);
  commitCompressed(
    dir,
    requireSafeId(sessionId),
    { size, mtimeMs },
    gzipSync(readFileSync(plain)),
  );
}
describe("agents persistence round-trip (Phase 1.3)", () => {
  it("preserves a multi-room, multi-agent Room[] losslessly through saveAgents -> loadAgents", () => {
    const claude: PersistedAgent = {
      id: "agent-aaa",
      name: "Alice",
      desk: 0,
      cwd: "/home/x/proj",
      outfit: OUTFIT,
      permissionMode: "auto",
      modelFamily: "opus",
      effort: "high",
      agentType: "claude",
      lastSessionId: "sess-a",
      topic: "Working on the thing",
      customInstructions: "be terse",
      userId: "user-1",
      manager: "Morgan",
      roomId: "aaaa0001",
    };
    const codex: PersistedAgent = {
      id: "agent-bbb",
      name: "Bob",
      desk: 3,
      cwd: "/home/y",
      outfit: OUTFIT,
      permissionMode: "on-request",
      modelFamily: "gpt-5.5",
      effort: "xhigh",
      agentType: "codex",
      codexSandbox: "workspace-write",
      lastSessionId: null,
      topic: null,
      customInstructions: null,
      userId: "user-2",
      manager: "Nil",
      roomId: "bbbb0002",
    };
    const rooms: Room[] = [
      {
        id: "aaaa0001",
        name: "Room 1",
        prompt: "room one prompt",
        agents: [claude],
      },
      { id: "bbbb0002", name: "Room 2", prompt: null, agents: [codex] },
      { id: "cccc0003", name: "Empty", prompt: null, agents: [] },
    ];

    saveAgents(rooms);
    expect(loadAgents()).toEqual(rooms);
  });
});

// ---------------------------------------------------------------------------
// Round-trip: users (no saveUsers; write goes through the real mutation API)
// ---------------------------------------------------------------------------

describe("users persistence round-trip (Phase 1.3)", () => {
  it("preserves a fully-populated UserRecord through write -> reload from disk", () => {
    const claimed = claimUser("Alice", {
      role: "owner",
      allowedRooms: ["aaaa0001", "bbbb0002"],
      notifRooms: ["aaaa0001"],
    });
    const upd = updateUserById(claimed.id, {
      memberPrompt: "I am Alice the owner.",
      avatarColor: "#abcdef",
      avatarVariant: "big-eyes",
    });
    expect(upd.ok).toBe(true);
    const inMemory = (upd as { ok: true; user: UserRecord }).user;

    // Drop the in-memory cache so getUserById re-reads users.json from disk.
    _testResetUsers();
    const reloaded = getUserById(claimed.id);
    expect(reloaded).toEqual(inMemory);
  });
});

describe("backlog -> P4 boot migration (task 77460aea)", () => {
  const tasksFile = () => join(STATE_ROOT, "tasks.json");
  // The on-disk shape an older isomux wrote: "backlog" was a status, and
  // there was no version field.
  const seed = () =>
    writeFileSync(
      tasksFile(),
      JSON.stringify([
        {
          id: "b0000001",
          title: "shelved",
          priority: "P1",
          status: "backlog",
          createdBy: "Nil",
          createdAt: 1,
        },
        {
          id: "b0000002",
          title: "shelved, no priority",
          status: "backlog",
          createdBy: "Nil",
          createdAt: 2,
        },
        {
          id: "o0000001",
          title: "live",
          priority: "P2",
          status: "open",
          createdBy: "Nil",
          createdAt: 3,
          version: "stale",
        },
      ]),
    );

  it("turns every backlog task into an open P4 task and leaves the rest", () => {
    seed();
    const loaded = createTaskStore().load();
    // The import runs once: a second load reads the same board.
    expect(createTaskStore().load()).toEqual(loaded);
    const byId = new Map(loaded.map((t) => [t.id, t]));
    for (const id of ["b0000001", "b0000002"]) {
      expect(byId.get(id)?.status).toBe("open");
      expect(byId.get(id)?.priority).toBe("P4");
    }
    expect(byId.get("o0000001")).toMatchObject({
      status: "open",
      priority: "P2",
    });
    // OfficeState recomputes the version; a stored one is dropped.
    expect(byId.get("o0000001")).not.toHaveProperty("version");
  });
});

// ---------------------------------------------------------------------------
// Round-trip: cronjobs + runs + history + prompt
// ---------------------------------------------------------------------------

describe("cronjob persistence round-trip (Phase 1.3)", () => {
  const job: Cronjob = {
    id: "job00001",
    name: "Nightly digest",
    schedule: { type: "daily", hour: 3, minute: 30 },
    prompt: "Summarize the day.",
    cwd: "/home/proj",
    agentType: "claude",
    modelFamily: "opus",
    effort: "high",
    permissionMode: "bypassPermissions",
    enabled: true,
    createdBy: "Morgan",
    userId: "user-1",
    username: "Morgan",
    createdAt: 1700000000000,
    lastFireAt: null,
    nextFireAt: 1700003600000,
  };

  const run1: CronjobRun = {
    id: "run00001",
    cronjobId: "job00001",
    cronjobName: "Nightly digest",
    trigger: "scheduled",
    status: "completed",
    startedAt: 1700000000000,
    endedAt: 1700000060000,
    errorReason: null,
    promptSnapshot: "Summarize the day.",
    agentTypeSnapshot: "claude",
    modelFamilySnapshot: "opus",
    effortSnapshot: "high",
    cwdSnapshot: "/home/proj",
    permissionModeSnapshot: "bypassPermissions",
    rootSessionId: "rsess-1",
    currentSessionId: "rsess-1",
    previewText: "All done.",
  };
  const run2: CronjobRun = {
    ...run1,
    id: "run00002",
    trigger: "manual",
    status: "running",
    endedAt: null,
    previewText: "",
    triggeredBy: "Nil",
  };

  it("preserves Cronjob[] through saveCronjobs -> loadCronjobs", () => {
    saveCronjobs([job]);
    expect(loadCronjobs()).toEqual([job]);
  });

  it("preserves CronjobRun[] through saveRuns -> loadRuns and supports append/update/find", () => {
    saveRuns(job.id, [run1, run2]);
    expect(loadRuns(job.id)).toEqual([run1, run2]);

    const run3: CronjobRun = { ...run1, id: "run00003" };
    appendRun(job.id, run3);
    expect(loadRuns(job.id).map((r) => r.id)).toEqual([
      "run00001",
      "run00002",
      "run00003",
    ]);

    const patched = updateRun(job.id, run1.id, {
      status: "failed",
      errorReason: "boom",
    });
    expect(patched).toEqual({ ...run1, status: "failed", errorReason: "boom" });
    expect(findRun(job.id, run1.id)?.status).toBe("failed");

    expect(findRun(job.id, run2.id)).toEqual(run2);
    expect(findRun(job.id, "missing0")).toBeNull();
  });

  it("round-trips cronjob history and the cronjobs prompt (null prompt clears to null)", () => {
    saveCronjobHistory({ job00001: { lastName: "Nightly digest" } });
    expect(loadCronjobHistory()).toEqual({
      job00001: { lastName: "Nightly digest" },
    });

    saveCronjobsPrompt("Cron system prompt");
    expect(loadCronjobsPrompt()).toBe("Cron system prompt");
    // null is persisted as "" on disk, which loads back as null (empty -> null).
    saveCronjobsPrompt(null);
    expect(loadCronjobsPrompt()).toBeNull();
  });

  // It is the only record of who owned a deleted schedule.
  it("a cronjob history that cannot be read is not replaced by an add, an edit or a delete, which still work", () => {
    const manager = createCronjobManager(
      baseDeps({ persistence: cronPersistence }),
    );
    const deleted = manager.addCronjob(intervalInput("Deleted"));
    const edited = manager.addCronjob(intervalInput("Before"));
    const file = stateFile("cronjobs/cronjob-history.json");
    const damaged = readFileSync(file, "utf8").slice(0, -4);
    writeFileSync(file, damaged);
    const added = manager.addCronjob(intervalInput("Added"));
    manager.updateCronjob(edited.id, { name: "After" });
    expect(manager.deleteCronjob(deleted.id)).toBe(true);
    expect(readFileSync(file, "utf8")).toBe(damaged);
    expect(loadCronjobs().map(({ id, name }) => [id, name])).toEqual([
      [edited.id, "After"],
      [added.id, "Added"],
    ]);
  });
});

// ---------------------------------------------------------------------------
// Round-trip: agent-history
// ---------------------------------------------------------------------------

describe("agent-history persistence round-trip (Phase 1.3)", () => {
  it("preserves AgentHistory (incl. lastRoomId) through saveAgentHistory -> loadAgentHistory", () => {
    const history: AgentHistory = {
      "agent-aaa": {
        name: "Alice",
        lastRoomId: "aaaa0001",
        lastRoomName: "Room 1",
        killedAt: 1700000000000,
        cwd: "/home/x",
        outfit: OUTFIT,
        permissionMode: "auto",
        modelFamily: "opus",
        effort: "high",
        agentType: "claude",
        lastSessionId: "sess-a",
        topic: "topic a",
        customInstructions: "ci",
        userId: "user-1",
        manager: "Morgan",
      },
    };
    saveAgentHistory(history);
    expect(loadAgentHistory()).toEqual(history);
  });
});

// ---------------------------------------------------------------------------
// Round-trip: recent-cwds (kept minimal per review - dedup/cap/order only)
// ---------------------------------------------------------------------------

describe("recent-cwds persistence round-trip (Phase 1.3)", () => {
  it("dedups, orders most-recent-first, and caps at 20", () => {
    saveRecentCwd("/a");
    saveRecentCwd("/b");
    saveRecentCwd("/a"); // re-saving moves /a back to the front, no duplicate
    expect(loadRecentCwds()).toEqual(["/a", "/b"]);

    for (let i = 0; i < 25; i++) saveRecentCwd(`/dir-${i}`);
    const recent = loadRecentCwds();
    expect(recent.length).toBe(20);
    expect(recent[0]).toBe("/dir-24"); // newest first
  });
});

// ---------------------------------------------------------------------------
// Round-trip: office-config / server-config + the shared-file sibling-key
// preservation invariant (the two surfaces share office-config.json but flow
// through different APIs - easy to regress).
// ---------------------------------------------------------------------------

describe("office-config / server-config persistence (Phase 1.3)", () => {
  it("round-trips OfficeSettings through saveOfficeConfig -> loadOfficeConfig", () => {
    saveOfficeConfig({
      prompt: "Office prompt",
      envFile: "/home/office/.env",
      name: "HQ",
    });
    expect(loadOfficeConfig()).toEqual({
      prompt: "Office prompt",
      envFile: "/home/office/.env",
      name: "HQ",
    });

    saveOfficeConfig({
      prompt: null,
      envFile: null,
      name: null,
    });
    expect(loadOfficeConfig()).toEqual({
      prompt: null,
      envFile: null,
      name: null,
    });
  });

  it("saveOfficeConfig preserves the server/deployment sibling keys (publicOrigin/externalAccess)", () => {
    saveServerConfig({
      publicOrigin: "https://office.example.com",
      externalAccess: true,
    });
    // A UI office-settings save must not clobber the deployment keys.
    saveOfficeConfig({
      prompt: "P",
      envFile: "/e",
      name: "N",
    });

    expect(loadServerConfig()).toEqual({
      publicOrigin: "https://office.example.com",
      externalAccess: true,
      networkBind: "auto",
      trustedProxy: "none",
    });
    expect(loadOfficeConfig()).toEqual({
      prompt: "P",
      envFile: "/e",
      name: "N",
    });
  });

  it("saveServerConfig preserves the OfficeSettings sibling keys (prompt/env/name)", () => {
    saveOfficeConfig({
      prompt: "P",
      envFile: "/e",
      name: "N",
    });
    saveServerConfig({
      publicOrigin: "https://office.example.com",
      externalAccess: false,
    });

    expect(loadOfficeConfig()).toEqual({
      prompt: "P",
      envFile: "/e",
      name: "N",
    });
    expect(loadServerConfig()).toEqual({
      publicOrigin: "https://office.example.com",
      externalAccess: false,
      networkBind: "auto",
      trustedProxy: "none",
    });
  });

  it("server-config validates/normalizes publicOrigin and handles externalAccess null", () => {
    // Trailing slash is normalized away on write.
    saveServerConfig({
      publicOrigin: "https://host.example.com/",
      externalAccess: true,
    });
    expect(loadServerConfig().publicOrigin).toBe("https://host.example.com");

    // Invalid origin is rejected loudly at the write boundary, not silently dropped.
    expect(() =>
      saveServerConfig({ publicOrigin: "ftp://nope", externalAccess: null }),
    ).toThrow();

    // externalAccess:null removes the field -> loadServerConfig returns null.
    saveServerConfig({ publicOrigin: null, externalAccess: null });
    expect(loadServerConfig()).toEqual({
      publicOrigin: null,
      externalAccess: null,
      networkBind: "auto",
      trustedProxy: "none",
    });
  });

  it("reads networkBind without letting server config saves overwrite it", () => {
    for (const networkBind of ["auto", "loopback", "all"] as const) {
      seed("office-config.json", {
        publicOrigin: "https://office.example.com",
        externalAccess: true,
        networkBind,
      });
      expect(loadServerConfig().networkBind).toBe(networkBind);

      saveServerConfig({
        publicOrigin: "https://changed.example.com",
        externalAccess: false,
      });
      expect(
        JSON.parse(readFileSync(stateFile("office-config.json"), "utf-8"))
          .networkBind,
      ).toBe(networkBind);
    }
  });

  it("logs and ignores invalid networkBind values", () => {
    const original = console.error;
    const errors: string[] = [];
    console.error = (...args: unknown[]) => errors.push(args.join(" "));
    try {
      for (const networkBind of ["loopbak", true, 7, ""]) {
        seed("office-config.json", { networkBind });
        expect(loadServerConfig().networkBind).toBe("auto");
      }
      // null is a silent unset: auto, and no log line.
      seed("office-config.json", { networkBind: null });
      expect(loadServerConfig().networkBind).toBe("auto");
    } finally {
      console.error = original;
    }
    expect(errors).toHaveLength(4);
    expect(errors.every((line) => line.includes("networkBind"))).toBe(true);
  });

  it("reads trustedProxy without letting server config saves overwrite it", () => {
    for (const trustedProxy of [
      "none",
      "same-host",
      "load-balancer",
    ] as const) {
      seed("office-config.json", {
        publicOrigin: "https://office.example.com",
        externalAccess: true,
        trustedProxy,
      });
      expect(loadServerConfig().trustedProxy).toBe(trustedProxy);

      saveServerConfig({
        publicOrigin: "https://changed.example.com",
        externalAccess: false,
      });
      expect(
        JSON.parse(readFileSync(stateFile("office-config.json"), "utf-8"))
          .trustedProxy,
      ).toBe(trustedProxy);
    }
  });

  it("logs unknown trustedProxy values and treats them, and null, as none", () => {
    const original = console.error;
    const errors: string[] = [];
    console.error = (...args: unknown[]) => errors.push(args.join(" "));
    try {
      for (const trustedProxy of ["samehost", true, 7, ""]) {
        seed("office-config.json", { trustedProxy });
        expect(loadServerConfig().trustedProxy).toBe("none");
      }
      seed("office-config.json", { trustedProxy: null });
      expect(loadServerConfig().trustedProxy).toBe("none");
    } finally {
      console.error = original;
    }
    expect(errors).toHaveLength(4);
    expect(errors.every((line) => line.includes("trustedProxy"))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Nested persisted shape + stable-room-IDs (Phase 3c) migration.
// HIGHEST-VALUE net. agents.json stays a nested Room[] (no structural flatten);
// 3c slice 1 backfills an explicit roomId on each agent from its container room.
// ---------------------------------------------------------------------------

describe("nested persisted shape + stable-room-IDs migration (Phase 1.3 / 3c.1)", () => {
  // A pre-3c agents.json: Room[] with agents nested under each room, NO explicit
  // roomId on any PersistedAgent. Room membership is POSITIONAL (which room's
  // .agents array the record lives in). Alice carries userId+username
  // (new-style); Bob is a legacy record with username only (no userId).
  //
  // loadAgents STILL returns Room[] with nested .agents (3c is additive, not a
  // structural flatten); slice 1 stamps each agent's roomId from its container
  // room.
  function seedNestedAgents(): void {
    seed("agents.json", [
      {
        id: "aaaa0001",
        name: "Room 1",
        prompt: "room one",
        agents: [
          {
            id: "agent-aaa",
            name: "Alice",
            desk: 0,
            cwd: "/x",
            outfit: OUTFIT,
            permissionMode: "auto",
            modelFamily: "opus",
            agentType: "claude",
            lastSessionId: "sess-a",
            topic: null,
            customInstructions: null,
            userId: "user-1",
            username: "Morgan",
          },
        ],
      },
      {
        id: "bbbb0002",
        name: "Room 2",
        prompt: null,
        agents: [
          {
            id: "agent-bbb",
            name: "Bob",
            desk: 1,
            cwd: "/y",
            outfit: OUTFIT,
            permissionMode: "on-request",
            modelFamily: "gpt-5.5",
            agentType: "codex",
            lastSessionId: null,
            topic: null,
            customInstructions: null,
            username: "Nil",
          },
        ],
      },
    ]);
  }

  it("backfills an explicit roomId on each PersistedAgent from its container room (3c slice 1)", () => {
    // Phase 3c slice 1: a pre-3c file (no roomId on agents) is migrated on load
    // by stamping each agent's roomId from its container room - the physical
    // nesting position. No structural flatten: the agents stay nested under
    // Room[]. Idempotent (a file already carrying roomId is unchanged - covered
    // by the round-trip test above).
    seedNestedAgents();
    const rooms = loadAgents();
    expect(rooms.map((r) => r.agents.map((a) => a.id))).toEqual([
      ["agent-aaa"],
      ["agent-bbb"],
    ]);
    for (const room of rooms) {
      for (const agent of room.agents) {
        expect(agent.roomId).toBe(room.id);
      }
    }
    // Spot-check the specific containers (positional membership preserved).
    expect(rooms[0].agents[0].roomId).toBe("aaaa0001");
    expect(rooms[1].agents[0].roomId).toBe("bbbb0002");
  });

  it("prefers the container room id over a MISMATCHED persisted roomId (defensive contract, 3c slice 1)", () => {
    // Design contract (Q1): physical nesting is the source of truth. If a
    // persisted agent carries a roomId that disagrees with its container room
    // (corrupt or hand-edited file), loadAgents corrects it to the container id
    // rather than trusting the stale stamped value.
    seed("agents.json", [
      {
        id: "aaaa0001",
        name: "Room 1",
        prompt: null,
        agents: [
          {
            id: "agent-mismatch",
            name: "Mallory",
            desk: 0,
            cwd: "/x",
            outfit: OUTFIT,
            permissionMode: "auto",
            modelFamily: "opus",
            agentType: "claude",
            lastSessionId: null,
            topic: null,
            customInstructions: null,
            userId: "user-1",
            username: "Morgan",
            roomId: "deadbeef", // WRONG - does not match container aaaa0001
          },
        ],
      },
    ]);
    const rooms = loadAgents();
    expect(rooms[0].agents[0].roomId).toBe("aaaa0001"); // container wins
  });
});

describe("per-session engine config (Claude <-> Codex switching)", () => {
  const AGENT = "agent-engine-test";

  it("backfill tags legacy (engine-less) sessions but leaves stamped ones untouched", () => {
    // A legacy session: created with cwd only, no engine (pre-feature shape).
    ensureSessionCwd(AGENT, "legacy", "/home/u/proj");
    // listAgentSessions enumerates by on-disk .jsonl transcript.
    writeFileSync(stateFile(`logs/${AGENT}/legacy.jsonl`), "");
    const before = listAgentSessions(AGENT).find(
      (s) => s.sessionId === "legacy",
    );
    expect(getSessionEngineConfig(AGENT, "legacy")?.agentType).toBeUndefined();
    // An already-stamped session must not be rewritten by the backfill.
    stampSessionEngineConfig(AGENT, "stamped", {
      agentType: "codex",
      modelFamily: "gpt-5.5",
      effort: "high",
      permissionMode: "on-request",
      codexSandbox: "workspace-write",
    });

    backfillSessionEngineConfigs(AGENT, {
      agentType: "claude",
      modelFamily: "opus",
      effort: "medium",
      permissionMode: "auto",
      codexSandbox: undefined,
    });

    // Legacy session adopts the agent's current engine, keeps its cwd and
    // does not move in the resume picker...
    const legacy = getSessionEngineConfig(AGENT, "legacy");
    expect(legacy?.agentType).toBe("claude");
    expect(legacy?.modelFamily).toBe("opus");
    const after = listAgentSessions(AGENT).find(
      (s) => s.sessionId === "legacy",
    );
    expect(after?.cwd).toBe("/home/u/proj");
    expect(after?.lastModified).toBe(before?.lastModified);
    // ...while the already-tagged Codex session is preserved verbatim.
    const stamped = getSessionEngineConfig(AGENT, "stamped");
    expect(stamped?.agentType).toBe("codex");
    expect(stamped?.modelFamily).toBe("gpt-5.5");
  });

  it("stores the first user message preview beside session metadata", () => {
    appendLog(AGENT, "preview", {
      id: "message-1",
      agentId: AGENT,
      timestamp: Date.now(),
      kind: "user_message",
      content: "  First\nmessage  preview ",
    });
    appendLog(AGENT, "preview", {
      id: "message-2",
      agentId: AGENT,
      timestamp: Date.now(),
      kind: "user_message",
      content: "Second message",
    });
    expect(loadSessionsMap(AGENT).preview?.firstUserMessage).toBe(
      "First message preview",
    );
  });

  it("backfills a legacy preview once from a bounded log head", () => {
    const path = stateFile(`logs/${AGENT}/legacy-preview.jsonl`);
    mkdirSync(join(STATE_ROOT, "logs", AGENT), { recursive: true });
    writeFileSync(
      path,
      `${JSON.stringify({ kind: "system", content: "init" })}\n${JSON.stringify({ kind: "user_message", content: "Legacy first request" })}\n`,
    );
    const session = listAgentSessions(AGENT).find(
      (s) => s.sessionId === "legacy-preview",
    );
    expect(session?.firstUserMessage).toBe("Legacy first request");
    expect(session?.lastModified).toBeGreaterThan(0);
    expect(loadSessionsMap(AGENT)["legacy-preview"]).toBeUndefined();
    writeFileSync(
      path,
      `${JSON.stringify({ kind: "user_message", content: "Changed on disk" })}\n`,
    );
    expect(
      listAgentSessions(AGENT).find((s) => s.sessionId === "legacy-preview")
        ?.firstUserMessage,
    ).toBe("Changed on disk");
  });

  it("keeps other sessions visible when one legacy log is unreadable", () => {
    appendLog(AGENT, "readable", {
      id: "message-readable",
      agentId: AGENT,
      timestamp: Date.now(),
      kind: "user_message",
      content: "Readable session",
    });
    // A directory fails the read for any uid (chmod 0 does not stop root).
    mkdirSync(stateFile(`logs/${AGENT}/unreadable.jsonl`));
    expect(
      listAgentSessions(AGENT).some(
        (session) => session.sessionId === "readable",
      ),
    ).toBe(true);
  });
});

// Conversation summaries (task ac41c60e). A write must not move the session in
// the resume picker or the logs index (both sort on lastModified), and a write
// that lands after the agent or the session is gone must not recreate it.
describe("session summary persistence", () => {
  const AGENT = "agent-summary-persist";
  const sessionsFile = () => stateFile(`logs/${AGENT}/sessions.json`);

  it("stores the paragraph and its marker beside the session and keeps lastModified", () => {
    seed(`logs/${AGENT}/sessions.json`, {
      s1: { topic: "Quince import", lastModified: 4_000, cwd: "/home/u/q" },
      s2: { topic: "Other", lastModified: 9_000 },
    });
    writeFileSync(stateFile(`logs/${AGENT}/s1.jsonl`), "");
    writeFileSync(stateFile(`logs/${AGENT}/s2.jsonl`), "");
    expect(loadSessionSummaryState(AGENT, "s1")).toBeNull();

    expect(
      persistSessionSummary(AGENT, "s1", {
        summary: "The quince import was fixed.",
        throughEntryId: "log-7",
        at: 12_345,
      }),
    ).toBe(true);

    expect(loadSessionsMap(AGENT).s1).toEqual({
      topic: "Quince import",
      lastModified: 4_000,
      cwd: "/home/u/q",
      summary: "The quince import was fixed.",
      summaryThroughEntryId: "log-7",
      summaryAt: 12_345,
    });
    expect(loadSessionSummaryState(AGENT, "s1")).toEqual({
      summary: "The quince import was fixed.",
      throughEntryId: "log-7",
    });
    // The resume picker carries the paragraph and still lists s2 first.
    const listed = listAgentSessions(AGENT);
    expect(listed.map((s) => s.sessionId)).toEqual(["s2", "s1"]);
    expect(listed[1].summary).toBe("The quince import was fixed.");
    expect(listed[0].summary ?? null).toBeNull();
  });

  it("writes nothing for a session without an entry", () => {
    seed(`logs/${AGENT}/sessions.json`, {
      s1: { topic: "Quince import", lastModified: 4_000 },
    });
    const before = readFileSync(sessionsFile(), "utf-8");
    expect(
      persistSessionSummary(AGENT, "unknown", {
        summary: "Late paragraph.",
        throughEntryId: "log-1",
        at: 1,
      }),
    ).toBe(false);
    expect(readFileSync(sessionsFile(), "utf-8")).toBe(before);
    expect(loadSessionSummaryState(AGENT, "unknown")).toBeNull();
  });

  it("writes nothing and creates no directory for an agent whose logs are gone", () => {
    expect(existsSync(stateFile(`logs/${AGENT}`))).toBe(false);
    expect(
      persistSessionSummary(AGENT, "s1", {
        summary: "Late paragraph.",
        throughEntryId: "log-1",
        at: 1,
      }),
    ).toBe(false);
    expect(existsSync(stateFile(`logs/${AGENT}`))).toBe(false);
  });
});

// A topic or summary that holds a provider notice (task c2841546): stored by
// a one-shot before task b9de1554. It reads as absent, so the list falls back
// to the first message and the next summary write starts from the first entry.
describe("session text that holds a provider notice", () => {
  const AGENT = "agent-notice-text";
  const NOTICE =
    "You've hit your weekly limit · resets Nov 9, 4pm (Europe/Berlin)";
  const REAL_TOPIC = "Usage limit reset time shows server timezone";
  const REAL_SUMMARY = "We moved the reset time to the member's timezone.";

  // n: a notice as topic and summary, with the marker the notice write set.
  // r: the control, a real topic and paragraph with a marker.
  function seedSessions(): void {
    seed(`logs/${AGENT}/sessions.json`, {
      n: {
        topic: NOTICE,
        firstUserMessage: "Fix the quince importer",
        lastModified: 5_000,
        summary: NOTICE,
        summaryThroughEntryId: "c3",
        summaryAt: 1,
      },
      r: {
        topic: REAL_TOPIC,
        firstUserMessage: "The reset time is wrong",
        lastModified: 4_000,
        summary: REAL_SUMMARY,
        summaryThroughEntryId: "c3",
        summaryAt: 1,
      },
    });
    writeFileSync(stateFile(`logs/${AGENT}/n.jsonl`), "");
    writeFileSync(stateFile(`logs/${AGENT}/r.jsonl`), "");
  }

  it("the session list shows no topic and no paragraph, and keeps the first message", () => {
    seedSessions();
    const byId = new Map(listAgentSessions(AGENT).map((s) => [s.sessionId, s]));
    expect(byId.get("n")).toMatchObject({
      topic: null,
      summary: null,
      firstUserMessage: "Fix the quince importer",
    });
    expect(byId.get("r")).toMatchObject({
      topic: REAL_TOPIC,
      summary: REAL_SUMMARY,
    });
  });

  it("the summary state has no paragraph and no marker", () => {
    seedSessions();
    expect(loadSessionSummaryState(AGENT, "n")).toBeNull();
    expect(loadSessionSummaryState(AGENT, "r")).toEqual({
      summary: REAL_SUMMARY,
      throughEntryId: "c3",
    });
  });

  it("the next summary write reads every entry and replaces the notice", async () => {
    seedSessions();
    const entries: LogEntry[] = Array.from({ length: 6 }, (_, i) => ({
      id: `c${i}`,
      agentId: AGENT,
      kind: i % 2 === 0 ? "user_message" : "text",
      content: `ENTRY-${i}`,
      timestamp: i,
    }));
    const prompts: SummaryPrompt[] = [];
    const summarizer = createSessionSummarizer({
      loadEntries: async () => entries,
      loadState: loadSessionSummaryState,
      persist: persistSessionSummary,
      backoffKey: () => "claude:sonnet",
      summarize: async (_agentId, prompt) => {
        prompts.push(prompt);
        return `New paragraph ${prompts.length}.`;
      },
      isAuthError: () => false,
      now: () => 7_000,
      logError: () => {},
    });
    await summarizer.trigger(AGENT, "n");
    await summarizer.trigger(AGENT, "r");
    expect(prompts).toHaveLength(2);

    const notice = prompts[0].prompt;
    expect(notice).not.toContain(NOTICE);
    for (let i = 0; i < 6; i++) expect(notice).toContain(`ENTRY-${i}`);
    // The control: a real paragraph is carried and only the entries after
    // its marker are read.
    const real = prompts[1].prompt;
    expect(real).toContain(REAL_SUMMARY);
    expect(real).toContain("ENTRY-4");
    expect(real).not.toContain("ENTRY-3");

    expect(loadSessionSummaryState(AGENT, "n")).toEqual({
      summary: "New paragraph 1.",
      throughEntryId: "c5",
    });
  });
});

// Compressed transcripts (task e9776386). A session gzipped by the storage
// panel must read exactly as it did before: the chat view, fork chains, the
// resume picker. The next append turns it back into a plain .jsonl; when that
// fails, the append fails, because a fresh .jsonl beside the .gz would hide the
// whole history (the .jsonl wins when both exist).
describe("compressed transcripts", () => {
  const AGENT = "agent-compressed-logs";
  const agentDir = () => join(STATE_ROOT, "logs", AGENT);

  const msg = (id: string, content: string): LogEntry => ({
    id,
    agentId: AGENT,
    timestamp: 1_000,
    kind: "user_message",
    content,
  });

  it("loads a compressed session and a fork chain through it unchanged", () => {
    appendLog(AGENT, "parent", msg("p1", "first"));
    appendLog(AGENT, "parent", msg("p2", "edited later"));
    appendLog(AGENT, "child", msg("c1", "the edit"));
    seed(`logs/${AGENT}/sessions.json`, {
      ...loadSessionsMap(AGENT),
      child: {
        ...loadSessionsMap(AGENT).child,
        forkedFrom: "parent",
        forkMessageId: "p2",
      },
    });
    const parentBefore = loadLog(AGENT, "parent");
    const chainBefore = loadLogWithAncestors(AGENT, "child");
    expect(chainBefore.map((e) => e.id)).toEqual(["p1", "c1"]);

    compressTranscript(agentDir(), "parent");
    compressTranscript(agentDir(), "child");

    expect(loadLog(AGENT, "parent")).toEqual(parentBefore);
    expect(loadLogWithAncestors(AGENT, "child")).toEqual(chainBefore);
  });

  it("lists a compressed legacy session once, with its preview and file time", () => {
    mkdirSync(agentDir(), { recursive: true });
    const path = join(agentDir(), "legacy.jsonl");
    writeFileSync(
      path,
      `${JSON.stringify({ kind: "system", content: "init" })}\n${JSON.stringify({ kind: "user_message", content: "Legacy first request" })}\n`,
    );
    utimesSync(path, 1_700_000_000, 1_700_000_000);
    compressTranscript(agentDir(), "legacy");
    // A crash leftover of another session: both forms on disk.
    writeFileSync(join(agentDir(), "both.jsonl"), "{}\n");
    writeFileSync(join(agentDir(), "both.jsonl.gz"), Bun.gzipSync("{}\n"));

    const sessions = listAgentSessions(AGENT);
    expect(sessions.map((s) => s.sessionId).sort()).toEqual(["both", "legacy"]);
    const legacy = sessions.find((s) => s.sessionId === "legacy")!;
    expect(legacy.firstUserMessage).toBe("Legacy first request");
    expect(legacy.lastModified).toBe(1_700_000_000_000);
  });

  it("an append to a compressed session restores it as plain and keeps the history", () => {
    appendLog(AGENT, "resumed", msg("r1", "before"));
    compressTranscript(agentDir(), "resumed");

    appendLogOrThrow(AGENT, "resumed", msg("r2", "after"));

    expect(existsSync(join(agentDir(), "resumed.jsonl.gz"))).toBe(false);
    expect(existsSync(join(agentDir(), "resumed.jsonl"))).toBe(true);
    expect(loadLog(AGENT, "resumed").map((e) => e.id)).toEqual(["r1", "r2"]);
  });

  it("an append that cannot restore the session throws and writes nothing", () => {
    mkdirSync(agentDir(), { recursive: true });
    const gz = join(agentDir(), "broken.jsonl.gz");
    writeFileSync(gz, "not gzip at all");

    expect(() =>
      appendLogOrThrow(AGENT, "broken", msg("b1", "lost?")),
    ).toThrow();

    expect(readFileSync(gz, "utf-8")).toBe("not gzip at all");
    expect(existsSync(join(agentDir(), "broken.jsonl"))).toBe(false);
  });
});
