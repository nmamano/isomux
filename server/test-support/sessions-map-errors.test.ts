// sessions.json read and save errors (task d3401bdb).
//
// A writer loads the whole map, changes its own session and saves the whole
// map. When the load fails for a reason other than a missing file, the writer
// must write nothing: a save after a failed load keeps only its own session,
// and the other sessions lose their usage, topic, folder and fork links.
// A resume rolls the run's usage into priorRunsUsage and records the cost
// base; when that read or save fails, the resume must stop: a resume that goes
// on lets the next run's cumulative cost overwrite the previous run's cost.
//
// Fixtures:
// - read fails, write would succeed: invalid JSON, or a file with mode 000
//   (not for root, who reads it anyway). A sessions.json that is a directory
//   fails the write too, so it proves nothing for a writer; it is used only
//   where the read alone matters (the roll).
// - read works, save fails: a directory at sessions.json.tmp, the temp path
//   of atomicWriteFileSync. It fails for root too.

import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "fs";
import { join } from "path";
import { STATE_ROOT } from "../config.ts";
import { removeStateDir } from "./temp-state.ts";
import {
  accumulateSessionUsage,
  listAgentSessions,
  loadSessionsMap,
  persistSessionFork,
  persistSessionTopic,
  rollSessionUsageOnResume,
  setRestoredResumeCost,
} from "../persistence.ts";
import {
  accumulateRunSessionUsage,
  loadRunSessionsMap,
  persistRunSessionFork,
  rollRunSessionUsageOnResume,
  setRunRestoredResumeCost,
} from "../cronjob-persistence.ts";
import { createAgentManager } from "../agent-manager.ts";
import { OfficeState } from "../../shared/office-state.ts";
import { claudeProjectDir } from "../cwd-utils.ts";
import {
  clearTestManagedOfficeEnv,
  setTestManagedOfficeEnv,
} from "./managed-office-env.ts";
import { FakeBackend } from "./fake-backend.ts";
import type { EventHandler } from "../internal-types.ts";
import { requireSafeId } from "../safe-id.ts";

const isRoot = process.getuid?.() === 0;

const activeFakes: FakeBackend[] = [];

beforeEach(() => {
  removeStateDir(STATE_ROOT);
  mkdirSync(STATE_ROOT, { recursive: true });
});

afterEach(() => {
  for (const f of activeFakes) f.sessions.forEach((s) => s.close());
  activeFakes.length = 0;
  clearTestManagedOfficeEnv();
  // A mode-000 file must be readable again for the next wipe.
  for (const file of locked.splice(0)) {
    if (existsSync(file)) chmodSync(file, 0o644);
  }
});

const locked: string[] = [];

const tokens = (input: number, output: number) => ({
  inputTokens: input,
  outputTokens: output,
  cacheReadInputTokens: 0,
  cacheCreationInputTokens: 0,
});
const usage = (input: number, output: number, costUSD: number) => ({
  ...tokens(input, output),
  costUSD,
});

// Two sessions with what a member would lose: usage, topic, folder, fork link.
const SEEDED = {
  s1: {
    topic: "first topic",
    lastModified: 1,
    cwd: "/work/one",
    usage: usage(10, 5, 1.5),
    priorRunsUsage: usage(4, 2, 0.5),
  },
  s2: {
    topic: "second topic",
    lastModified: 2,
    cwd: "/work/two",
    forkedFrom: "s1",
    forkMessageId: "m1",
    usage: usage(3, 1, 0.25),
  },
};

const agentFile = (agentId: string) =>
  join(STATE_ROOT, "logs", agentId, "sessions.json");
const runFile = (jobId: string, runId: string) =>
  join(STATE_ROOT, "cronjobs", jobId, runId, "sessions.json");

function seed(file: string, content: string): void {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, content);
}

// The read fails and a write would succeed. Returns the bytes on disk.
type ReadFault = { name: string; arm: (file: string) => void };
const READ_FAULTS: ReadFault[] = [
  {
    name: "invalid JSON",
    arm: (file) => seed(file, JSON.stringify(SEEDED).slice(0, -7)),
  },
  ...(isRoot
    ? []
    : [
        {
          name: "a file the server cannot read (mode 000)",
          arm: (file: string) => {
            seed(file, JSON.stringify(SEEDED));
            chmodSync(file, 0o000);
            locked.push(file);
          },
        },
      ]),
];

// The bytes, read even through mode 000.
function bytesOf(file: string): string {
  const mode = locked.includes(file);
  if (mode) chmodSync(file, 0o644);
  try {
    return readFileSync(file, "utf-8");
  } finally {
    if (mode) chmodSync(file, 0o000);
  }
}

// The read works and every save fails.
function armSaveFault(file: string): void {
  mkdirSync(file + ".tmp", { recursive: true });
}

describe("agent writers after a failed read of sessions.json", () => {
  const writers: { name: string; write: (agentId: string) => void }[] = [
    {
      name: "accumulateSessionUsage",
      write: (a) => accumulateSessionUsage(a, "s3", tokens(7, 7), 0.75),
    },
    {
      name: "persistSessionTopic",
      write: (a) => persistSessionTopic(a, "s3", "new topic"),
    },
    {
      name: "persistSessionFork",
      write: (a) => persistSessionFork(a, "s3", "s1", "m9", null, "/work/x"),
    },
  ];
  for (const fault of READ_FAULTS) {
    for (const w of writers) {
      it(`${w.name} leaves the file as it was (${fault.name})`, () => {
        const agentId = "agent-read-fault";
        const file = agentFile(agentId);
        fault.arm(file);
        const before = bytesOf(file);
        // Enabling condition: the read really fails.
        expect(() => JSON.parse(readFileSync(file, "utf-8"))).toThrow();
        w.write(agentId);
        expect(bytesOf(file)).toBe(before);
      });
    }
  }

  it("the session list does not backfill previews into a damaged file", () => {
    // listAgentSessions reads leniently and saves the previews it fills in;
    // after a failed read it must not save a map of only those.
    const agentId = "agent-list";
    const file = agentFile(agentId);
    READ_FAULTS[0].arm(file);
    writeFileSync(
      join(file, "..", "s1.jsonl"),
      JSON.stringify({
        id: "e1",
        agentId,
        timestamp: 1,
        kind: "user",
        content: "hello",
      }) + "\n",
    );
    const before = bytesOf(file);
    const listed = listAgentSessions(agentId);
    expect(listed.map((s) => s.sessionId)).toEqual(["s1"]);
    expect(bytesOf(file)).toBe(before);
  });

  it("the display reader still returns an empty map on a damaged file", () => {
    const agentId = "agent-lenient";
    READ_FAULTS[0].arm(agentFile(agentId));
    expect(loadSessionsMap(agentId)).toEqual({});
  });

  it("a writer on a missing file still creates it", () => {
    const agentId = "agent-missing";
    persistSessionTopic(agentId, "s1", "fresh");
    expect(loadSessionsMap(agentId).s1?.topic).toBe("fresh");
  });
});

describe("rollSessionUsageOnResume stops on a failed read or save", () => {
  it("throws when sessions.json cannot be read, and keeps the file", () => {
    const agentId = "agent-roll-read";
    const file = agentFile(agentId);
    READ_FAULTS[0].arm(file);
    const before = bytesOf(file);
    expect(() => rollSessionUsageOnResume(agentId, "s1", 1)).toThrow();
    expect(bytesOf(file)).toBe(before);
  });

  it("throws when the read itself fails (sessions.json is a directory)", () => {
    const agentId = "agent-roll-eisdir";
    mkdirSync(agentFile(agentId), { recursive: true });
    expect(() => rollSessionUsageOnResume(agentId, "s1", 1)).toThrow();
  });

  it("throws when the usage roll cannot be saved, and keeps the entry", () => {
    const agentId = "agent-roll-save";
    const file = agentFile(agentId);
    seed(file, JSON.stringify(SEEDED));
    armSaveFault(file);
    const before = bytesOf(file);
    expect(() => rollSessionUsageOnResume(agentId, "s1", 1.5)).toThrow();
    expect(bytesOf(file)).toBe(before);
  });

  it("throws when only the cost base changes and cannot be saved", () => {
    // No current-run usage: the roll saves only resumeCostBaseUSD (3 -> 2).
    // Lost, the next run's cumulative cost counts the restored total again.
    const agentId = "agent-roll-base";
    const file = agentFile(agentId);
    seed(
      file,
      JSON.stringify({
        s1: { topic: null, lastModified: 1, resumeCostBaseUSD: 3 },
        s2: SEEDED.s2,
      }),
    );
    armSaveFault(file);
    const before = bytesOf(file);
    expect(() => rollSessionUsageOnResume(agentId, "s1", 2)).toThrow();
    expect(bytesOf(file)).toBe(before);
    // Enabling condition: without the fault, this roll saves the new base.
    rmSync(file + ".tmp", { recursive: true });
    rollSessionUsageOnResume(agentId, "s1", 2);
    expect(loadSessionsMap(agentId).s1?.resumeCostBaseUSD).toBe(2);
  });

  it("returns quietly for a missing file or a missing entry", () => {
    rollSessionUsageOnResume("agent-none", "s1", 1);
    const agentId = "agent-other";
    seed(agentFile(agentId), JSON.stringify(SEEDED));
    rollSessionUsageOnResume(agentId, "s9", 1);
    // Enabling condition for the save-fault cases above: a healthy roll saves.
    rollSessionUsageOnResume(agentId, "s1", 1.5);
    expect(loadSessionsMap(agentId).s1?.priorRunsUsage).toEqual(
      usage(14, 7, 2),
    );
  });
});

describe("schedule run sessions.json", () => {
  const JOB = "job-1";
  const RUN = "run-1";
  const writers: { name: string; write: () => void }[] = [
    {
      name: "accumulateRunSessionUsage",
      write: () => accumulateRunSessionUsage(JOB, RUN, "s3", tokens(7, 7), 1),
    },
    {
      name: "persistRunSessionFork",
      write: () => persistRunSessionFork(JOB, RUN, "s3", "s1", "m9"),
    },
  ];
  for (const fault of READ_FAULTS) {
    for (const w of writers) {
      it(`${w.name} leaves the file as it was (${fault.name})`, () => {
        const file = runFile(JOB, RUN);
        fault.arm(file);
        const before = bytesOf(file);
        expect(() => JSON.parse(readFileSync(file, "utf-8"))).toThrow();
        w.write();
        expect(bytesOf(file)).toBe(before);
      });
    }
  }

  it("the display reader still returns an empty map on a damaged file", () => {
    READ_FAULTS[0].arm(runFile(JOB, RUN));
    expect(loadRunSessionsMap(JOB, RUN)).toEqual({});
  });

  it("rollRunSessionUsageOnResume throws on a failed read and keeps the file", () => {
    const file = runFile(JOB, RUN);
    READ_FAULTS[0].arm(file);
    const before = bytesOf(file);
    expect(() => rollRunSessionUsageOnResume(JOB, RUN, "s1", 1)).toThrow();
    expect(bytesOf(file)).toBe(before);
  });

  it("rollRunSessionUsageOnResume throws on a failed save, usage roll and base only", () => {
    const file = runFile(JOB, RUN);
    seed(
      file,
      JSON.stringify({
        ...SEEDED,
        s0: { topic: null, lastModified: 0, resumeCostBaseUSD: 3 },
      }),
    );
    armSaveFault(file);
    const before = bytesOf(file);
    expect(() => rollRunSessionUsageOnResume(JOB, RUN, "s1", 1.5)).toThrow();
    expect(() => rollRunSessionUsageOnResume(JOB, RUN, "s0", 2)).toThrow();
    expect(bytesOf(file)).toBe(before);
    // Enabling condition: without the fault, the base-only roll saves (3 -> 2).
    rmSync(file + ".tmp", { recursive: true });
    rollRunSessionUsageOnResume(JOB, RUN, "s0", 2);
    expect(loadRunSessionsMap(JOB, RUN).s0?.resumeCostBaseUSD).toBe(2);
  });
});

// The refine runs in the backend's onRestoredCost callback, after the roll.
// Task 99f1d1ec (formal/usage F4): a failed read or save throws, as the roll
// does, and the start stops. A start that went on would count the new run
// from the last report while the CLI counts on from the lower restored cost.
// MUTANT: the refine logs and saves nothing (the code before the task).
describe("the resume's refine after a failed read or save", () => {
  // After the roll: no current-run usage, base 3. The refine to 2 saves.
  const ROLLED = JSON.stringify({
    s1: { topic: null, lastModified: 1, resumeCostBaseUSD: 3 },
    s2: SEEDED.s2,
  });
  const sides: {
    name: string;
    file: string;
    refine: () => void;
    base: () => number | undefined;
  }[] = [
    {
      name: "setRestoredResumeCost",
      file: agentFile("agent-refine"),
      refine: () => setRestoredResumeCost("agent-refine", "s1", 2),
      base: () => loadSessionsMap("agent-refine").s1?.resumeCostBaseUSD,
    },
    {
      name: "setRunRestoredResumeCost",
      file: runFile("job-1", "run-1"),
      refine: () => setRunRestoredResumeCost("job-1", "run-1", "s1", 2),
      base: () => loadRunSessionsMap("job-1", "run-1").s1?.resumeCostBaseUSD,
    },
  ];
  for (const side of sides) {
    it(`${side.name} throws and keeps the file on a failed save`, () => {
      seed(side.file, ROLLED);
      armSaveFault(side.file);
      const before = bytesOf(side.file);
      expect(() => side.refine()).toThrow();
      expect(bytesOf(side.file)).toBe(before);
      // Enabling condition: without the fault, the refine saves (3 -> 2).
      rmSync(side.file + ".tmp", { recursive: true });
      side.refine();
      expect(side.base()).toBe(2);
    });

    it(`${side.name} throws and keeps the file on a failed read`, () => {
      READ_FAULTS[0].arm(side.file);
      const before = bytesOf(side.file);
      expect(() => JSON.parse(readFileSync(side.file, "utf-8"))).toThrow();
      expect(() => side.refine()).toThrow();
      expect(bytesOf(side.file)).toBe(before);
    });
  }
});

// The agent's resume, through the manager: a roll that cannot be saved stops
// the resume before a process starts.
describe("agent resume after a failed roll save", () => {
  const claudeHome = () => join(STATE_ROOT, "claude-home");

  it("starts no process, ends in the error state with an error entry, and keeps the usage", async () => {
    setTestManagedOfficeEnv({ CLAUDE_CONFIG_DIR: claudeHome() });
    const fake = new FakeBackend({
      session: {
        onSend: (_t, _a, s) =>
          s.completeTurn({ text: "reply", usage: tokens(20, 8), cost: 1.1 }),
      },
    });
    activeFakes.push(fake);
    const events: Parameters<EventHandler>[0][] = [];
    const mgr = createAgentManager({
      resolveBackend: () => fake,
      officeState: new OfficeState({
        rooms: [{ id: "room-a", name: "room-a", prompt: null }],
      }),
      initialRooms: [],
      eventSink: (e) => events.push(e),
    });
    mgr.configureAgentTurnDeps();
    const info = (await mgr.spawn(
      "Roll",
      STATE_ROOT,
      "default",
      undefined,
      undefined,
      "room-a",
    ))!;
    await mgr.sendMessage(info.id, "hi");
    const sid = fake.sessionForAgent(info.id)!.sessionId;
    const deadline = Date.now() + 2000;
    while (!loadSessionsMap(info.id)[sid]?.usage) {
      if (Date.now() > deadline) throw new Error("usage not persisted");
      await new Promise((r) => setTimeout(r, 10));
    }
    // The resume preflight finds the provider transcript.
    const dir = claudeProjectDir(info.cwd, { CLAUDE_CONFIG_DIR: claudeHome() });
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${sid}.jsonl`), "");

    const file = agentFile(info.id);
    armSaveFault(file);
    const before = bytesOf(file);
    const started = fake.createSessionCount + fake.resumeSessionCount;
    events.length = 0;

    await mgr.resume(info.id, requireSafeId(sid));

    expect(fake.createSessionCount + fake.resumeSessionCount).toBe(started);
    expect(mgr.getAgent(info.id)?.state).toBe("error");
    const errors = events.filter(
      (e) =>
        (e as { type?: string }).type === "log_entry" &&
        (e as { entry?: { kind?: string } }).entry?.kind === "error",
    );
    expect(errors.length).toBe(1);
    expect(bytesOf(file)).toBe(before);
    expect(loadSessionsMap(info.id)[sid]?.usage).toEqual(usage(20, 8, 1.1));
  });
});

// Task 99f1d1ec, through the manager: on an office host the backend calls
// onRestoredCost inside resumeSession, before the CLI starts, so a refine
// that cannot be saved stops the start as a failed roll does.
// MUTANT: the refine logs and goes on (a process starts; after the next
// resume the run counts 0 of its 1).
describe("agent resume after a failed refine save", () => {
  const claudeHome = () => join(STATE_ROOT, "claude-home");

  it("starts no process and shows the error; the next resume counts the full cost", async () => {
    setTestManagedOfficeEnv({ CLAUDE_CONFIG_DIR: claudeHome() });
    const fake = new FakeBackend({
      session: {
        onSend: (_t, _a, s) =>
          s.completeTurn({ text: "reply", usage: tokens(1, 1), cost: 1 }),
      },
    });
    activeFakes.push(fake);
    const events: Parameters<EventHandler>[0][] = [];
    const mgr = createAgentManager({
      resolveBackend: () => fake,
      officeState: new OfficeState({
        rooms: [{ id: "room-a", name: "room-a", prompt: null }],
      }),
      initialRooms: [],
      eventSink: (e) => events.push(e),
    });
    mgr.configureAgentTurnDeps();
    const info = (await mgr.spawn(
      "Refine",
      STATE_ROOT,
      "default",
      undefined,
      undefined,
      "room-a",
    ))!;
    await mgr.sendMessage(info.id, "hi"); // run 1 reports 1, then is killed
    const sid = fake.sessionForAgent(info.id)!.sessionId;
    const file = agentFile(info.id);
    const stored = () => loadSessionsMap(info.id)[sid];
    const deadline = Date.now() + 2000;
    while (!stored()?.usage) {
      if (Date.now() > deadline) throw new Error("usage not persisted");
      await new Promise((r) => setTimeout(r, 10));
    }
    const dir = claudeProjectDir(info.cwd, { CLAUDE_CONFIG_DIR: claudeHome() });
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${sid}.jsonl`), "");

    // As the office-host backend: the CLI restores 0 (no cost-state), and
    // the answer comes inside resumeSession, before the process starts.
    let failSave = true;
    let refines = 0;
    let rolled = "";
    const resumeSession = fake.resumeSession.bind(fake);
    fake.resumeSession = (sessionId, opts) => {
      if (opts.onRestoredCost) {
        refines++;
        rolled = bytesOf(file);
        if (failSave) armSaveFault(file);
        try {
          opts.onRestoredCost(0);
        } finally {
          if (failSave) rmSync(file + ".tmp", { recursive: true });
        }
      }
      return resumeSession(sessionId, opts);
    };
    const started = fake.createSessionCount + fake.resumeSessionCount;
    events.length = 0;

    await mgr.resume(info.id, requireSafeId(sid));

    expect(refines).toBe(1);
    expect(fake.createSessionCount + fake.resumeSessionCount).toBe(started);
    expect(mgr.getAgent(info.id)?.state).toBe("error");
    const errors = events.filter(
      (e) =>
        (e as { type?: string }).type === "log_entry" &&
        (e as { entry?: { kind?: string } }).entry?.kind === "error",
    );
    expect(errors.length).toBe(1);
    // The roll before the refine saved (base 1); the refine saved nothing.
    expect(bytesOf(file)).toBe(rolled);
    expect(stored()?.resumeCostBaseUSD).toBe(1);

    // A working disk: the refine saves, and run 2 reports 0 + 1.
    failSave = false;
    await mgr.resume(info.id, requireSafeId(sid));
    expect(refines).toBe(2);
    await mgr.sendMessage(info.id, "again");
    const deadline2 = Date.now() + 2000;
    while (stored()?.usage === undefined) {
      if (Date.now() > deadline2) throw new Error("run 2 usage not persisted");
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(stored()?.usage?.costUSD).toBe(1);
    expect(stored()?.priorRunsUsage?.costUSD).toBe(1);
  });
});
