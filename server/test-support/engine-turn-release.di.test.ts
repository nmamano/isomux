// A turn the engine runs on its own (task a930bbf4). Claude starts one when
// background work ends; Isomux owns no turn then, so the agent stays idle on
// its desk. The idle release and an environment change must not cut that
// turn while it runs a tool call, and when the cap does cut one, the wake
// tells the agent the release stopped it, not a member. FakeBackend only.

import { afterEach, describe, expect, it, setSystemTime } from "bun:test";
import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";
import { FakeBackend } from "./fake-backend.ts";
import { OfficeState } from "../../shared/office-state.ts";
import type { AgentInfo, RoomWire } from "../../shared/types.ts";
import type { NormalizedEvent } from "../backends/types.ts";
import { english } from "../i18n.ts";
import { STATE_ROOT } from "../config.ts";
import { createAgentManager } from "../agent-manager.ts";
import { claudeProjectDir } from "../cwd-utils.ts";
import { BACKGROUND_HOLD_MS, IDLE_EVICT_MS } from "../idle-release.ts";
import {
  clearTestManagedOfficeEnv,
  setTestManagedOfficeEnv,
} from "./managed-office-env.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitUntil(pred: () => boolean, label: string, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`waitUntil timed out: ${label}`);
    await sleep(5);
  }
}

const ROOMS: RoomWire[] = [
  { id: "room-a", name: "room-a", prompt: null, canCloseWhenEmpty: false },
];
const claudeHome = () => join(STATE_ROOT, "claude-home-engine-turn");
// The envelope runAgentTurn wraps the wake note in (agent-turn.ts): a
// protocol marker, not copy.
const WAKE_BLOCK_OPEN = "--- begin isomux: wake-notice ---";
const IN_FLIGHT = () => english.t("systemEntries.wake.inFlightWarning");
const REJECTION = () => english.t("systemEntries.wake.shutdownRejection");

function makeManager(fake: FakeBackend) {
  const mgr = createAgentManager({
    resolveBackend: () => fake,
    officeState: new OfficeState({ rooms: ROOMS }),
    initialRooms: [],
  });
  mgr.configureAgentTurnDeps();
  return mgr;
}
type Manager = ReturnType<typeof makeManager>;

// Every owned turn completes at once. Without engineTurns, an engine turn
// keeps the desk idle (task bffe3153 covers the flag).
function makeFake(engineTurns = false): FakeBackend {
  return new FakeBackend({
    engineTurns,
    session: { onSend: (_t, _a, s) => s.completeTurn({ text: "ok" }) },
  });
}

function live(mgr: Manager, id: string): boolean {
  const agent = mgr.getAgent(id);
  return (
    mgr.getCurrentSessionId(id) !== null &&
    agent?.dormant !== true &&
    (agent?.state === "idle" || agent?.state === "waiting_for_response")
  );
}
const dormant = (mgr: Manager, id: string) =>
  mgr.getAgent(id)?.dormant === true;

function logText(mgr: Manager, id: string): string {
  return mgr
    .getAgentLogs(id)
    .map((e) => String(e.content ?? ""))
    .join("\n");
}

function send(mgr: Manager, id: string, text: string) {
  const r = mgr.enqueueMessage(id, {
    sender: { kind: "user", username: "tester" },
    text,
  });
  if (!r.ok) throw new Error("enqueue failed");
}

// A live agent, quiet after one owned turn, whose conversation resumes.
async function spawnLive(
  mgr: Manager,
  agentType: AgentInfo["agentType"] = "claude",
  name = `A-${agentType}`,
): Promise<string> {
  const info = await mgr.spawn(
    name,
    STATE_ROOT,
    "default",
    undefined,
    undefined,
    "room-a",
    undefined,
    agentType === "opencode" ? "opencode/fake" : undefined,
    undefined,
    undefined,
    agentType,
    undefined,
    "u-alice",
  );
  if (!info) throw new Error("spawn failed");
  send(mgr, info.id, "wake");
  await waitUntil(() => live(mgr, info.id), "live");
  saveTranscript(mgr, info.id);
  return info.id;
}

// The engine saved the current conversation: a release may close it, and the
// wake resumes it.
function saveTranscript(mgr: Manager, id: string): void {
  const sid = mgr.getCurrentSessionId(id)!;
  const dir = claudeProjectDir(STATE_ROOT, { CLAUDE_CONFIG_DIR: claudeHome() });
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${sid}.jsonl`), "");
}

// Pushes engine events with no owned turn, then waits until the manager
// processed them: a system_text marker (not turn activity) comes after them.
let markers = 0;
async function engine(
  mgr: Manager,
  fake: FakeBackend,
  id: string,
  events: NormalizedEvent[],
): Promise<void> {
  const marker = `engine-marker-${++markers}`;
  const session = fake.sessionForAgent(id)!;
  session.pushAll([...events, { kind: "system_text", text: marker }]);
  await waitUntil(() => logText(mgr, id).includes(marker), "events processed");
}

const toolCall = (toolUseId: string): NormalizedEvent => ({
  kind: "tool_call",
  toolUseId,
  name: "Bash",
  input: { command: "ffmpeg -i in.mp4 out.mp4" },
});
const toolResult = (toolUseId: string): NormalizedEvent => ({
  kind: "tool_result",
  toolUseId,
  content: "done",
});
const turnEnd: NormalizedEvent = {
  kind: "turn_completed",
  status: "completed",
};

// Runs the idle sweep with its production times, `aheadMs` from now.
async function sweepAt(mgr: Manager, aheadMs: number): Promise<number> {
  setSystemTime(new Date(Date.now() + aheadMs));
  try {
    return await mgr.sweepIdleAgents();
  } finally {
    setSystemTime();
  }
}

// Wakes a dormant agent with one message; returns the first text the new
// session was sent (what the agent reads).
async function wakeFirstSend(
  mgr: Manager,
  fake: FakeBackend,
  id: string,
): Promise<string> {
  const dead = fake.sessionForAgent(id);
  send(mgr, id, "back");
  await waitUntil(() => fake.sessionForAgent(id) !== dead, "new session");
  const woken = fake.sessionForAgent(id)!;
  await waitUntil(() => woken.sent.length >= 1, "wake sent");
  await waitUntil(() => live(mgr, id), "idle again");
  return woken.sent[0].text;
}

afterEach(() => {
  setSystemTime();
  clearTestManagedOfficeEnv();
});

describe("the idle release and a turn the engine runs on its own", () => {
  it("does not release while the engine turn's tool call runs, and releases once the turn ended and went quiet", async () => {
    setTestManagedOfficeEnv({ CLAUDE_CONFIG_DIR: claudeHome() });
    const fake = makeFake();
    const mgr = makeManager(fake);
    const id = await spawnLive(mgr);

    // The incident: a background task ends, the engine runs a foreground
    // command in a turn of its own, and an hour passes with the call open.
    await engine(mgr, fake, id, [
      { kind: "assistant_text", text: "Muxing the render." },
      toolCall("eng-1"),
    ]);
    expect(live(mgr, id)).toBe(true);
    expect(await sweepAt(mgr, IDLE_EVICT_MS + 60_000)).toBe(0);
    expect(fake.sessionForAgent(id)!.closed).toBe(false);
    // Its result came, the model still writes: the turn is not over.
    await engine(mgr, fake, id, [toolResult("eng-1")]);
    expect(await sweepAt(mgr, 0)).toBe(0);

    // The turn ends two hours later: an hour of quiet after its end
    // releases the process, and not sooner (the turn counts as activity).
    const base = Date.now();
    const HOURS_2 = 2 * 60 * 60_000;
    try {
      setSystemTime(new Date(base + HOURS_2));
      await engine(mgr, fake, id, [turnEnd]);
      setSystemTime(new Date(base + HOURS_2 + IDLE_EVICT_MS - 60_000));
      expect(await mgr.sweepIdleAgents()).toBe(0);
      setSystemTime(new Date(base + HOURS_2 + IDLE_EVICT_MS + 60_000));
      expect(await mgr.sweepIdleAgents()).toBe(1);
    } finally {
      setSystemTime();
    }
    expect(dormant(mgr, id)).toBe(true);

    // Nothing was cut: the wake is the calm one, with no note to the agent.
    const first = await wakeFirstSend(mgr, fake, id);
    expect(first).not.toContain(WAKE_BLOCK_OPEN);
    expect(logText(mgr, id)).not.toContain(IN_FLIGHT());
  });

  it("past the hold cap the release cuts the call, and the wake tells the member and the agent, once", async () => {
    setTestManagedOfficeEnv({ CLAUDE_CONFIG_DIR: claudeHome() });
    const fake = makeFake();
    const mgr = makeManager(fake);
    const id = await spawnLive(mgr);
    await engine(mgr, fake, id, [toolCall("eng-1")]);
    expect(await sweepAt(mgr, BACKGROUND_HOLD_MS - 60_000)).toBe(0);
    expect(await sweepAt(mgr, BACKGROUND_HOLD_MS + 60_000)).toBe(1);
    expect(dormant(mgr, id)).toBe(true);

    const first = await wakeFirstSend(mgr, fake, id);
    const idleLine = english.t("systemEntries.wake.idle");
    for (const line of [idleLine, IN_FLIGHT(), REJECTION()]) {
      expect(first).toContain(line);
      expect(logText(mgr, id)).toContain(line);
    }

    // The new session starts with no engine turn, and the next release cut
    // nothing: its wake is calm.
    const logBefore = mgr.getAgentLogs(id).length;
    expect(await sweepAt(mgr, IDLE_EVICT_MS + 60_000)).toBe(1);
    const second = await wakeFirstSend(mgr, fake, id);
    expect(second).not.toContain(WAKE_BLOCK_OPEN);
    const newLog = mgr
      .getAgentLogs(id)
      .slice(logBefore)
      .map((e) => String(e.content ?? ""))
      .join("\n");
    expect(newLog).toContain(idleLine);
    expect(newLog).not.toContain(IN_FLIGHT());
  });

  it("a new conversation drops the notice of a call the release cut in the old one", async () => {
    // The model's ConvChange (formal/turns): a conversation change clears the
    // notice a cut call armed, before or after the wake renders it.
    setTestManagedOfficeEnv({ CLAUDE_CONFIG_DIR: claudeHome() });
    const fake = makeFake();
    const mgr = makeManager(fake);
    const id = await spawnLive(mgr, "claude", "A-cleared");
    // A twin with the same history and no new conversation: its wake shows
    // that this run's release armed the notice.
    const twin = await spawnLive(mgr, "claude", "A-twin");
    await engine(mgr, fake, id, [toolCall("eng-1")]);
    await engine(mgr, fake, twin, [toolCall("eng-2")]);
    expect(await sweepAt(mgr, BACKGROUND_HOLD_MS + 60_000)).toBe(2);
    expect(dormant(mgr, id)).toBe(true);
    expect(dormant(mgr, twin)).toBe(true);
    expect(await wakeFirstSend(mgr, fake, twin)).toContain(IN_FLIGHT());

    // The member starts a new conversation while the agent sleeps. Its first
    // wake opens a blank conversation.
    await mgr.newConversation(id);
    await wakeFirstSend(mgr, fake, id);
    saveTranscript(mgr, id);

    // A later release cuts nothing; its wake resumes the new conversation
    // and names no cut call.
    const logBefore = mgr.getAgentLogs(id).length;
    expect(await sweepAt(mgr, IDLE_EVICT_MS + 60_000)).toBeGreaterThanOrEqual(
      1,
    );
    expect(dormant(mgr, id)).toBe(true);
    const resumed = await wakeFirstSend(mgr, fake, id);
    const newLog = mgr
      .getAgentLogs(id)
      .slice(logBefore)
      .map((e) => String(e.content ?? ""))
      .join("\n");
    // A resume wake of a released agent: the path that reads the flag.
    expect(newLog).toContain(english.t("systemEntries.wake.idle"));
    expect(resumed).not.toContain(IN_FLIGHT());
    expect(newLog).not.toContain(IN_FLIGHT());
  });

  it("on an engine with no forged rejection, the wake after a cut call says only that the call may have run", async () => {
    const fake = makeFake();
    const mgr = makeManager(fake);
    const id = await spawnLive(mgr, "opencode");
    expect(mgr.getAgent(id)?.agentType).toBe("opencode");
    await engine(mgr, fake, id, [toolCall("eng-1")]);
    expect(await sweepAt(mgr, BACKGROUND_HOLD_MS + 60_000)).toBe(1);
    const first = await wakeFirstSend(mgr, fake, id);
    expect(first).toContain(IN_FLIGHT());
    expect(first).not.toContain(REJECTION());
    expect(logText(mgr, id)).not.toContain(REJECTION());
  });

  it("an engine turn with no open call and no end holds the release no longer than ordinary idleness", async () => {
    // A late event after its turn ended (seen from Codex) opens no hold
    // that outlives the hour.
    setTestManagedOfficeEnv({ CLAUDE_CONFIG_DIR: claudeHome() });
    const fake = makeFake();
    const mgr = makeManager(fake);
    const id = await spawnLive(mgr);
    await engine(mgr, fake, id, [toolCall("eng-1"), toolResult("eng-1")]);
    expect(await sweepAt(mgr, IDLE_EVICT_MS - 60_000)).toBe(0);
    expect(await sweepAt(mgr, IDLE_EVICT_MS + 60_000)).toBe(1);
  });

  it("a background subagent's tool calls neither hold the release nor count as activity", async () => {
    setTestManagedOfficeEnv({ CLAUDE_CONFIG_DIR: claudeHome() });
    const fake = makeFake();
    const mgr = makeManager(fake);
    const id = await spawnLive(mgr);
    // The last turn ended at least 250 ms ago; the subagent works just now.
    await sleep(250);
    const subagent = { parentToolUseId: "agent-bg-1", type: "general" };
    await engine(mgr, fake, id, [
      { ...toolCall("sub-1"), subagent } as NormalizedEvent,
      { ...toolCall("sub-2"), subagent } as NormalizedEvent,
      { ...toolResult("sub-1"), subagent } as NormalizedEvent,
    ]);
    expect(await mgr.sweepIdleAgents(200, 200)).toBe(1);
    expect(dormant(mgr, id)).toBe(true);
  });

  it("a late tool result after an owned turn is not an engine turn", async () => {
    // Codex sends a command's completion after its turn_completed: the
    // agent is quiet, and an environment change releases it at once.
    setTestManagedOfficeEnv({ CLAUDE_CONFIG_DIR: claudeHome() });
    const fake = makeFake();
    const mgr = makeManager(fake);
    const id = await spawnLive(mgr);
    await engine(mgr, fake, id, [toolResult("owned-late-1")]);
    mgr.envChanged([{ kind: "office" }]);
    await waitUntil(() => dormant(mgr, id), "released at once");
  });

  it("the end of background work on Claude counts as activity: the engine reports it in a turn of its own", async () => {
    // The settle comes seconds before that turn's first event; a sweep in
    // between must not release the process. Keyed on Backend.engineTurns.
    setTestManagedOfficeEnv({ CLAUDE_CONFIG_DIR: claudeHome() });
    const fake = makeFake(true);
    const mgr = makeManager(fake);
    const id = await spawnLive(mgr);
    const session = fake.sessionForAgent(id)!;
    session.push({
      kind: "background_tasks",
      tasks: [{ id: "b1", kind: "command", label: "render" }],
    });
    await waitUntil(
      () => (mgr.getAgent(id)?.backgroundTasks?.length ?? 0) === 1,
      "list set",
    );
    const base = Date.now();
    const HOURS_2 = 2 * 60 * 60_000;
    try {
      setSystemTime(new Date(base + HOURS_2));
      session.push({ kind: "background_tasks", tasks: [] });
      await waitUntil(
        () => (mgr.getAgent(id)?.backgroundTasks ?? null) === null,
        "list cleared",
      );
      setSystemTime(new Date(base + HOURS_2 + IDLE_EVICT_MS - 60_000));
      expect(await mgr.sweepIdleAgents()).toBe(0);
      setSystemTime(new Date(base + HOURS_2 + IDLE_EVICT_MS + 60_000));
      expect(await mgr.sweepIdleAgents()).toBe(1);
    } finally {
      setSystemTime();
    }
  });

  it("an owned turn ends an engine turn left open", async () => {
    setTestManagedOfficeEnv({ CLAUDE_CONFIG_DIR: claudeHome() });
    const fake = makeFake();
    const mgr = makeManager(fake);
    const id = await spawnLive(mgr);
    await engine(mgr, fake, id, [toolCall("eng-1")]);
    send(mgr, id, "status?");
    await waitUntil(
      () =>
        fake.sessionForAgent(id)!.sent.some((m) => m.text.includes("status?")),
      "owned turn sent",
    );
    await waitUntil(() => live(mgr, id), "owned turn done");
    expect(await sweepAt(mgr, IDLE_EVICT_MS + 60_000)).toBe(1);
  });
});

describe("an environment change and a turn the engine runs on its own", () => {
  it("waits for the engine turn to end, then releases", async () => {
    setTestManagedOfficeEnv({ CLAUDE_CONFIG_DIR: claudeHome() });
    const fake = makeFake();
    const mgr = makeManager(fake);
    const id = await spawnLive(mgr);
    const session = fake.sessionForAgent(id)!;
    await engine(mgr, fake, id, [toolCall("eng-1")]);

    mgr.envChanged([{ kind: "office" }]);
    await sleep(100);
    expect(dormant(mgr, id)).toBe(false);
    expect(session.closed).toBe(false);
    // The call returns; the turn still runs.
    await engine(mgr, fake, id, [toolResult("eng-1")]);
    await sleep(100);
    expect(dormant(mgr, id)).toBe(false);

    // No marker after it: the release closes the stream at this event.
    session.push(turnEnd);
    await waitUntil(() => dormant(mgr, id), "released at the engine turn end");
    expect(session.closed).toBe(true);
    const first = await wakeFirstSend(mgr, fake, id);
    expect(first).toContain(english.t("systemEntries.wake.env"));
    expect(first).not.toContain(IN_FLIGHT());
  });

  it("past the hold cap the idle sweep releases it for the change, and the wake names the cut call", async () => {
    setTestManagedOfficeEnv({ CLAUDE_CONFIG_DIR: claudeHome() });
    const fake = makeFake();
    const mgr = makeManager(fake);
    const id = await spawnLive(mgr);
    await engine(mgr, fake, id, [toolCall("eng-1")]);
    mgr.envChanged([{ kind: "office" }]);
    await sleep(100);
    expect(dormant(mgr, id)).toBe(false);
    expect(await sweepAt(mgr, BACKGROUND_HOLD_MS + 60_000)).toBe(1);
    const first = await wakeFirstSend(mgr, fake, id);
    for (const line of [
      english.t("systemEntries.wake.env"),
      IN_FLIGHT(),
      REJECTION(),
    ]) {
      expect(first).toContain(line);
      expect(logText(mgr, id)).toContain(line);
    }
  });
});
