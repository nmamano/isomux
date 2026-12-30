// A damaged sessions.json is set aside and rebuilt from the agent's
// transcripts, so the agent starts again (task 2de19c87).
//
// Seen in an office: after a hard stop, the file of one agent had its right
// size and only zero bytes. Every message to the agent ended in an error, for
// good. Damage is content that is no session map; a file that cannot be read
// for another reason stays as it is (sessions-map-errors.test.ts owns the
// writers and the roll on a failed read).

import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import * as fs from "fs";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "fs";
import { join } from "path";
import { gzipSync } from "zlib";
import { officeAgentHost } from "../agent-host.ts";
import { STATE_ROOT } from "../config.ts";
import { claudeProjectDir } from "../cwd-utils.ts";
import { sessionStoreDir } from "../engine-session-store.ts";
import {
  loadSessionsMap,
  persistSessionTopic,
  readSessionsMap,
  recoverSessionsMap,
  rollSessionUsageOnResume,
} from "../persistence.ts";
import { requireSafeId } from "../safe-id.ts";
import type {
  AgentBackendType,
  AgentInfo,
  LogEntry,
} from "../../shared/types.ts";
import { FakeBackend } from "./fake-backend.ts";
import { recordGoneSender } from "./gone-sender.ts";
import { startTestServer, type TestServer } from "./harness.ts";
import { removeStateDir } from "./temp-state.ts";

const isRoot = process.getuid?.() === 0;

const V4 = "3f0c1e52-8a4b-4c1d-9e2f-0a1b2c3d4e5f";
const V4_OLD = "11111111-2222-4333-8444-555555555555";
const V7 = "019a1b2c-3d4e-7f60-8a1b-2c3d4e5f6071";
const OPENCODE = "ses_4f2a9c1b7e";

const agentDir = (agentId: string) => join(STATE_ROOT, "logs", agentId);
const listFile = (agentId: string) => join(agentDir(agentId), "sessions.json");
const asideFiles = (agentId: string) =>
  readdirSync(agentDir(agentId)).filter((f) =>
    f.startsWith("sessions.json.corrupt-"),
  );

const HEALTHY = JSON.stringify({
  [V4]: { topic: "a topic", lastModified: 1, cwd: "/work/one" },
  [V7]: { topic: "another", lastModified: 2, cwd: "/work/two" },
});

const line = (agentId: string, content: string) =>
  JSON.stringify({
    id: "log-1",
    agentId,
    timestamp: 1,
    kind: "user_message",
    content,
  }) + "\n";

describe("recoverSessionsMap", () => {
  const A = "agent-recover";
  const file = listFile(A);

  beforeEach(() => {
    removeStateDir(join(STATE_ROOT, "logs"));
    mkdirSync(agentDir(A), { recursive: true });
  });
  afterEach(() => {
    chmodSync(agentDir(A), 0o755);
    if (existsSync(file) && statSync(file).isFile()) chmodSync(file, 0o644);
  });

  // MUTANT: only a parse error counts as damage (null, [] and the scalars go
  // red); an empty file reads as a missing one.
  const DAMAGE: { name: string; bytes: Buffer }[] = [
    { name: "zero bytes at the right size", bytes: Buffer.alloc(4096) },
    { name: "an empty file", bytes: Buffer.alloc(0) },
    { name: "a cut file", bytes: Buffer.from(HEALTHY.slice(0, -9)) },
    { name: "null", bytes: Buffer.from("null") },
    { name: "an array", bytes: Buffer.from("[]") },
    { name: "a string", bytes: Buffer.from('"x"') },
  ];
  for (const { name, bytes } of DAMAGE)
    it(`sets ${name} aside, byte for byte, and lists the conversations again`, () => {
      writeFileSync(join(agentDir(A), `${V4}.jsonl`), line(A, "hello"));
      writeFileSync(file, bytes);
      // Every strict reader refuses it until then: no writer may save over it.
      expect(() => readSessionsMap(A)).toThrow();
      expect(() => rollSessionUsageOnResume(A, V4, 1)).toThrow();
      persistSessionTopic(A, V4, "a topic");
      expect(readFileSync(file).equals(bytes)).toBe(true);

      expect(recoverSessionsMap(A, V4)).toBe(true);

      const aside = asideFiles(A);
      expect(aside).toHaveLength(1);
      expect(readFileSync(join(agentDir(A), aside[0])).equals(bytes)).toBe(
        true,
      );
      expect(Object.keys(readSessionsMap(A))).toEqual([V4]);
      // Nothing left to repair.
      expect(recoverSessionsMap(A, V4)).toBe(false);
      expect(asideFiles(A)).toHaveLength(1);
    });

  it("gives each saved conversation an entry: its first message, its age and the engine of its id", () => {
    const at = (day: number) => new Date(Date.UTC(2026, 0, day));
    const put = (name: string, content: string, day: number) => {
      const path = join(agentDir(A), name);
      writeFileSync(
        path,
        name.endsWith(".gz") ? gzipSync(content) : Buffer.from(content),
      );
      utimesSync(path, at(day), at(day));
    };
    put(`${V4}.jsonl`, line(A, "the current one"), 5);
    put(`${V4_OLD}.jsonl.gz`, line(A, "a packed one"), 1);
    put(`${V7}.jsonl`, line(A, "a Codex one"), 2);
    put(`${OPENCODE}.jsonl`, line(A, "an OpenCode one"), 3);
    put("old-conversation.jsonl", line(A, "of no known shape"), 4);
    // Both forms of one conversation, as a crash leaves them: the plain wins.
    put(`${V7}.jsonl.gz`, line(A, "stale"), 6);
    // No conversations.
    put(`${V4_OLD}.jsonl.tmp`, line(A, "a temp file"), 7);
    put("notes.txt", "x", 7);
    mkdirSync(join(agentDir(A), "files"));
    writeFileSync(file, Buffer.alloc(100));

    expect(recoverSessionsMap(A, V4)).toBe(true);

    const entry = (firstUserMessage: string, day: number) => ({
      topic: null,
      firstUserMessage,
      lastModified: at(day).getTime(),
    });
    // The current conversation and the one of no known shape have no engine:
    // the agent's record knows it, and the backfill sets it.
    expect(readSessionsMap(A)).toStrictEqual({
      [V4]: entry("the current one", 5),
      [V4_OLD]: { ...entry("a packed one", 1), agentType: "claude" },
      [V7]: { ...entry("a Codex one", 2), agentType: "codex" },
      [OPENCODE]: { ...entry("an OpenCode one", 3), agentType: "opencode" },
      "old-conversation": entry("of no known shape", 4),
    });
  });

  it("starts an empty list when no conversation is saved", () => {
    writeFileSync(file, Buffer.alloc(10));
    expect(recoverSessionsMap(A, null)).toBe(true);
    expect(readSessionsMap(A)).toEqual({});
  });

  it("leaves a good list and a missing one alone", () => {
    writeFileSync(join(agentDir(A), `${V4}.jsonl`), line(A, "hello"));
    expect(recoverSessionsMap(A, V4)).toBe(false);
    expect(existsSync(file)).toBe(false);
    writeFileSync(file, HEALTHY);
    expect(recoverSessionsMap(A, V4)).toBe(false);
    expect(readFileSync(file, "utf-8")).toBe(HEALTHY);
    expect(asideFiles(A)).toEqual([]);
  });

  it("leaves a list alone when the read itself fails (a directory)", () => {
    mkdirSync(file);
    expect(recoverSessionsMap(A, V4)).toBe(false);
    expect(statSync(file).isDirectory()).toBe(true);
    expect(asideFiles(A)).toEqual([]);
  });

  // Each of these can pass later, and a damaged file still in its place is
  // what makes the next start try again. A missing one would read as an empty
  // list, and the conversations would be lost to it.
  // MUTANT: the file stays aside after a failed save.
  const damaged = Buffer.alloc(512);

  // A second hard stop during the scan, which can take seconds, must find
  // the damaged file in its place too.
  // MUTANT: the file is set aside before the scan.
  it("keeps the damaged file in its place while it reads the conversations", () => {
    writeFileSync(join(agentDir(A), `${V4}.jsonl`), line(A, "hello"));
    writeFileSync(file, damaged);
    const list = fs.readdirSync;
    const inPlace: boolean[] = [];
    const spy = spyOn(fs, "readdirSync").mockImplementation(((
      ...args: Parameters<typeof list>
    ) => {
      if (String(args[0]) === agentDir(A)) inPlace.push(existsSync(file));
      return list(...args);
    }) as typeof list);
    try {
      expect(recoverSessionsMap(A, V4)).toBe(true);
    } finally {
      spy.mockRestore();
    }
    expect(inPlace.length).toBeGreaterThan(0);
    expect(inPlace).not.toContain(false);
  });

  const FAULTS: {
    name: string;
    asRoot: boolean;
    bytes: Buffer;
    arm: () => void;
    disarm: () => void;
    // Whether the repair works once the fault is gone.
    repairs: boolean;
  }[] = [
    {
      name: "the new list cannot be saved",
      asRoot: true,
      bytes: damaged,
      // The temp path of atomicWriteFileSync.
      arm: () => mkdirSync(file + ".tmp"),
      disarm: () => rmSync(file + ".tmp", { recursive: true }),
      repairs: true,
    },
    {
      name: "the folder cannot be listed",
      asRoot: false,
      bytes: damaged,
      arm: () => chmodSync(agentDir(A), 0o300),
      disarm: () => chmodSync(agentDir(A), 0o755),
      repairs: true,
    },
    {
      name: "the damaged file cannot be moved",
      asRoot: false,
      bytes: damaged,
      arm: () => chmodSync(agentDir(A), 0o500),
      disarm: () => chmodSync(agentDir(A), 0o755),
      repairs: true,
    },
    {
      name: "the file may not be read",
      asRoot: false,
      bytes: Buffer.from(HEALTHY),
      arm: () => chmodSync(file, 0o000),
      disarm: () => chmodSync(file, 0o644),
      repairs: false,
    },
  ];
  for (const f of FAULTS)
    it.skipIf(isRoot && !f.asRoot)(
      `answers no and keeps the file in its place when ${f.name}`,
      () => {
        writeFileSync(join(agentDir(A), `${V4}.jsonl`), line(A, "hello"));
        writeFileSync(file, f.bytes);
        f.arm();
        let answer: boolean;
        try {
          answer = recoverSessionsMap(A, V4);
        } finally {
          f.disarm();
        }
        expect(answer).toBe(false);
        expect(readFileSync(file).equals(f.bytes)).toBe(true);
        expect(asideFiles(A)).toEqual([]);
        // The fault alone stopped it.
        expect(recoverSessionsMap(A, V4)).toBe(f.repairs);
        expect(Object.keys(readSessionsMap(A))).toContain(V4);
      },
    );
});

// ---------------------------------------------------------------------------

const REBUILT = "systemEntries.sessionListRebuilt";
const GONE = "systemEntries.sessionNotResumable";

function keyOf(entry: { message?: unknown }): string | undefined {
  const parts = entry.message;
  if (!Array.isArray(parts)) return undefined;
  for (const part of parts)
    if (part && typeof part === "object" && "key" in part)
      return String((part as { key: unknown }).key);
  return undefined;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitUntil(pred: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 2000;
  for (;;) {
    if (pred()) return;
    if (Date.now() > deadline) throw new Error(`waitUntil timed out: ${label}`);
    await sleep(10);
  }
}

describe("an agent with a damaged session list", () => {
  let server: TestServer | null = null;
  // One backend per engine, so a test sees which engine a conversation ran on.
  let claude: FakeBackend;
  let codex: FakeBackend;
  const OLD = "old-conversation";

  beforeEach(async () => {
    // The first conversation has an id of no known shape, so only the
    // agent's own engine can tag it after a rebuild.
    const claudeIds = [OLD, V4];
    const make = (newSessionId: () => string) =>
      new FakeBackend({
        storedSessionState: "durable",
        newSessionId,
        session: {
          onSend: (_t, _a, s) => s.completeTurn({ text: "answered" }),
        },
      });
    claude = make(() => claudeIds.shift() ?? crypto.randomUUID());
    codex = make(() => V7);
    server = await startTestServer({
      fakeBackend: claude,
      startServer: {
        resolveBackend: (type: AgentBackendType) =>
          type === "codex" ? codex : claude,
      },
    });
  });
  afterEach(async () => {
    await server?.stop();
    server = null;
  });

  const mgr = () => server!.agentManager;
  const chat = (id: string): LogEntry[] => mgr().getAgentLogs(id);
  const count = (id: string, key: string) =>
    chat(id).filter((e) => keyOf(e) === key).length;
  const errors = (id: string) => chat(id).filter((e) => e.kind === "error");
  const sent = (fake: FakeBackend, sessionId: string, text: string) =>
    fake.sessions
      .filter((s) => s.sessionId === sessionId)
      .flatMap((s) => s.sent)
      .filter((m) => m.text.includes(text)).length;

  async function spawn(agentType: AgentBackendType): Promise<AgentInfo> {
    const info = await mgr().spawn(
      "Damaged",
      server!.workDir,
      "default",
      undefined,
      undefined,
      mgr().getRooms()[0].id,
      undefined,
      undefined,
      undefined,
      undefined,
      agentType,
    );
    if (!info) throw new Error("spawn returned null");
    return info;
  }

  async function turn(id: string, text: string): Promise<void> {
    await mgr().sendMessage(id, text, "tester");
    await waitUntil(
      () => mgr().getAgent(id)?.state === "waiting_for_response",
      `turn done: ${text}`,
    );
  }

  // The Claude CLI's own file of a conversation, in the account folder that
  // the office pinned. The fake engine writes none, and without the pin the
  // office looks for it.
  function writeEngineFile(agent: AgentInfo, sessionId: string): void {
    const root = loadSessionsMap(agent.id)[sessionId]?.claudeConfigDir;
    if (!root) throw new Error("the conversation has no pinned folder");
    const dir = claudeProjectDir(agent.cwd, { CLAUDE_CONFIG_DIR: root });
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${sessionId}.jsonl`), "{}\n");
  }

  // The damage of a hard stop: the right size, only zero bytes.
  function damage(id: string): Buffer {
    const zeros = Buffer.alloc(statSync(listFile(id)).size);
    expect(zeros.length).toBeGreaterThan(0);
    writeFileSync(listFile(id), zeros);
    return zeros;
  }

  // An agent with two conversations: OLD, and V4, the current one.
  async function twoConversations(): Promise<AgentInfo> {
    const agent = await spawn("claude");
    await turn(agent.id, "first conversation");
    await mgr().newConversation(agent.id);
    await turn(agent.id, "second conversation");
    expect(mgr().getCurrentSessionId(agent.id)).toBe(V4);
    writeEngineFile(agent, V4);
    return agent;
  }

  async function restart(beforeBoot?: () => void): Promise<void> {
    await server!.stop();
    beforeBoot?.();
    server = await server!.restart();
  }

  it("is repaired at the boot: the line shows once, and the next message continues the conversation", async () => {
    const { id } = await twoConversations();
    let zeros: Buffer = Buffer.alloc(0);
    await restart(() => {
      zeros = damage(id);
    });

    // Before any message: an agent that nobody writes to is repaired too.
    expect(count(id, REBUILT)).toBe(1);
    const map = readSessionsMap(id);
    expect(Object.keys(map).sort()).toEqual([V4, OLD].sort());
    expect([map[V4].agentType, map[OLD].agentType]).toEqual([
      "claude",
      "claude",
    ]);
    expect(
      readFileSync(join(agentDir(id), asideFiles(id)[0])).equals(zeros),
    ).toBe(true);

    await turn(id, "after the power cut");
    expect(sent(claude, V4, "after the power cut")).toBe(1);
    expect(claude.lastSession?.isResume).toBe(true);
    expect(errors(id)).toEqual([]);

    // The next boot finds a good list. The first line is in the transcript.
    await restart();
    expect(count(id, REBUILT)).toBe(1);
    expect(asideFiles(id)).toHaveLength(1);
  });

  // The boot can fail to repair the list (a full disk): the wake tries again.
  // Two wakes: a waiting message (the queue's flush), and a member's message.
  for (const [name, deliver] of [
    [
      "an agent's message",
      (id: string, text: string) => {
        recordGoneSender("agent-sender");
        mgr().enqueueMessage(id, {
          sender: {
            kind: "agent",
            agentId: "agent-sender",
            agentName: "Sender",
            roomName: "Room",
          },
          text,
        });
      },
    ],
    [
      "a member's message",
      (id: string, text: string) => void mgr().sendMessage(id, text, "tester"),
    ],
  ] as const)
    it(`is repaired at the wake for ${name}, while the server runs`, async () => {
      const { id } = await twoConversations();
      await restart();
      expect(mgr().getAgent(id)?.dormant).toBe(true);
      damage(id);

      deliver(id, "wake up");
      await waitUntil(() => sent(claude, V4, "wake up") === 1, "delivered");
      expect(count(id, REBUILT)).toBe(1);
      expect(errors(id)).toEqual([]);
      // No boot follows to tag it before the agent can change its engine.
      expect(readSessionsMap(id)[OLD].agentType).toBe("claude");
    });

  // An agent on Claude (OLD, live), with an earlier Codex conversation.
  async function onAnotherEngine(): Promise<AgentInfo> {
    const agent = await spawn("codex");
    await turn(agent.id, "on Codex");
    await mgr().newConversation(agent.id, "claude");
    await turn(agent.id, "on Claude");
    expect(mgr().getCurrentSessionId(agent.id)).toBe(OLD);
    writeEngineFile(agent, OLD);
    return agent;
  }
  const switches: [string, (id: string) => Promise<unknown>][] = [
    ["a resume by id", (id) => mgr().resume(id, requireSafeId(V7))],
    [
      "a /resume pick",
      async (id) => {
        const menu = () =>
          mgr()
            .getPendingInteractions()
            .find((i) => i.agentId === id);
        void mgr().sendMessage(id, "/resume", "tester");
        await waitUntil(() => menu() !== undefined, "the menu is open");
        const at = menu()!.choices.findIndex((c) => c.value === V7);
        expect(at).toBeGreaterThanOrEqual(0);
        await mgr().sendMessage(id, String(at + 1), "tester");
      },
    ],
  ];
  // MUTANT: the repair runs only when the session starts, after the folder
  // and the engine were read from the damaged list.
  for (const [name, open] of switches)
    it(`opens a conversation of another engine on that engine, and says so in it (${name})`, async () => {
      const { id } = await onAnotherEngine();
      const resumedOnClaude = claude.resumeSessionCount;
      damage(id);

      await open(id);
      await waitUntil(
        () =>
          mgr().getCurrentSessionId(id) === V7 &&
          mgr().getAgent(id)?.state === "waiting_for_response",
        "the Codex conversation is open",
      );

      expect(mgr().getAgent(id)?.agentType).toBe("codex");
      expect(codex.lastSession?.isResume).toBe(true);
      expect(claude.resumeSessionCount).toBe(resumedOnClaude);
      expect(chat(id).some((e) => e.content === "on Codex")).toBe(true);
      expect(count(id, REBUILT)).toBe(1);
      expect(errors(id)).toEqual([]);
      // Tagged with the engine that the agent had before the switch.
      expect(readSessionsMap(id)[OLD].agentType).toBe("claude");
      await turn(id, "back on Codex");
      expect(sent(codex, V7, "back on Codex")).toBe(1);
    });

  // The account folder of a conversation was only in the lost list. The
  // office then looks in the folders it knows, and one that began under an
  // earlier manager is not there.
  // MUTANT: the failed search ends the start (the agent is stuck again).
  it("starts a new conversation, with the usual note, when the current one is nowhere to be found", async () => {
    const agent = await spawn("claude");
    await turn(agent.id, "first conversation");
    const { id } = agent;
    // No engine file in any folder the office knows. With the list intact,
    // the pin alone lets the conversation go on.
    await restart();
    await turn(id, "with the pin");
    expect(sent(claude, OLD, "with the pin")).toBe(1);

    await restart(() => void damage(id));
    await turn(id, "without the pin");

    expect(errors(id)).toEqual([]);
    expect(sent(claude, OLD, "without the pin")).toBe(0);
    expect(claude.lastSession?.isResume).toBe(false);
    expect(
      claude.lastSession?.sent.some((m) => m.text.includes("without the pin")),
    ).toBe(true);
    expect(count(id, GONE)).toBe(1);
  });

  // MUTANT: the search leaves out the office's own store, and the wake drops
  // a conversation that the office still holds.
  it("goes on with the current conversation when only the office's own store holds it", async () => {
    const agent = await spawn("claude");
    await turn(agent.id, "first conversation");
    const { id } = agent;
    const store = sessionStoreDir(
      officeAgentHost().agentRoot(),
      requireSafeId(id),
      requireSafeId(OLD),
    );
    mkdirSync(store, { recursive: true });
    writeFileSync(join(store, `${OLD}.jsonl`), "{}\n");

    // Damaged after the boot, which would have saved the folder it found.
    await restart();
    damage(id);
    await turn(id, "from the store");

    expect(sent(claude, OLD, "from the store")).toBe(1);
    expect(count(id, GONE)).toBe(0);
    expect(errors(id)).toEqual([]);
  });

  // A list that cannot be read now may hold the folder of the conversation:
  // "not found" is no answer then, and the conversation stays.
  // MUTANT: the wake drops every conversation that the search does not find.
  it.skipIf(isRoot)(
    "keeps the current conversation while its list may not be read, and goes on with it after",
    async () => {
      const agent = await spawn("claude");
      await turn(agent.id, "first conversation");
      const { id } = agent;
      await restart();
      chmodSync(listFile(id), 0o000);
      try {
        await mgr().sendMessage(id, "no list", "tester");
        await waitUntil(() => errors(id).length > 0, "the start failed");
        expect(mgr().getCurrentSessionId(id)).toBe(OLD);
        expect(count(id, GONE)).toBe(0);
        expect(asideFiles(id)).toEqual([]);
      } finally {
        chmodSync(listFile(id), 0o644);
      }
      await turn(id, "the list is back");
      expect(sent(claude, OLD, "the list is back")).toBe(1);
    },
  );

  // A new conversation saves its account folder in the list. With a damaged
  // list it could not, and the office then looked for a file that the engine
  // had not written yet.
  // MUTANT: only a resume repairs the list (both go red); a damaged list
  // counts as one that cannot be read (the first goes red).
  for (const [name, leave] of [
    ["the current one is nowhere to be found", async () => {}],
    ["the member starts one", (id: string) => mgr().newConversation(id)],
  ] as [string, (id: string) => Promise<unknown>][])
    it(`repairs the list for a new conversation, while the server runs (${name})`, async () => {
      const agent = await spawn("claude");
      await turn(agent.id, "first conversation");
      const { id } = agent;
      await restart();
      damage(id);

      await leave(id);
      await turn(id, "a new start");

      expect(errors(id)).toEqual([]);
      expect(mgr().getCurrentSessionId(id)).toBe(V4);
      expect(sent(claude, V4, "a new start")).toBe(1);
      expect(count(id, REBUILT)).toBe(1);
      expect(Object.keys(readSessionsMap(id)).sort()).toEqual([V4, OLD].sort());
    });
});
