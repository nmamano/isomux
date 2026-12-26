// Subscription-allowance usage (the pill next to the context battery, task
// df489513): the per-agent reading in agent-manager and the rules that keep it
// honest. Seam: createAgentManager + FakeBackend, no HTTP, no LLM.
//
// What this freezes:
//   - A turn boundary samples the backend and mirrors the reading onto
//     AgentInfo (which is what reaches the browser over agent_updated),
//     clamped to 0..100.
//   - The pill's number comes from the window closest to its limit, not from
//     whichever window the backend listed first. A window for another model
//     is skipped, also after a model change (task 965cc1e8).
//   - An "unknown" answer (call failed, nothing reported yet) leaves the
//     previous value standing instead of blanking the pill, while an
//     "unavailable" answer (authoritatively no plan allowance) clears it.
//   - Both turn boundaries and mid-turn cumulative-usage events sample; the
//     orchestrator does NOT throttle, because each backend owns its own cost
//     (Codex reads pushed data, Claude throttles its RPC internally).
//   - /clear does NOT reset it: the number describes the ACCOUNT, not the
//     conversation.
//   - An ENGINE switch (and a cross-engine resume) clears it and orphans any
//     read already in flight: those are the paths where the agent starts
//     talking to a different provider account. A same-engine model change does
//     NOT clear it - swapping Opus for Sonnet leaves the account alone.

import { describe, it, expect, afterEach, setDefaultTimeout } from "bun:test";
import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";
import { OfficeState } from "../../shared/office-state.ts";
import { createAgentManager } from "../agent-manager.ts";
import { FakeBackend, type FakeSession } from "./fake-backend.ts";
import { STATE_ROOT } from "../config.ts";
import { claudeProjectDir } from "../cwd-utils.ts";
import {
  clearTestManagedOfficeEnv,
  setTestManagedOfficeEnv,
} from "./managed-office-env.ts";
import { stampSessionEngineConfig } from "../persistence.ts";
import type { AgentInfo, RoomWire } from "../../shared/types.ts";
import type { SubscriptionUsageResult } from "../backends/types.ts";
import { USAGE_REBROADCAST_MS } from "../usage-readings.ts";
import { requireSafeId } from "../safe-id.ts";

afterEach(() => clearTestManagedOfficeEnv());

const WAIT_MS = 20_000;
setDefaultTimeout(60_000);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// Lets every continuation already queued run. The sample path has no timers
// (FakeBackend answers from a plain async), so a released read has committed
// or been dropped once this resolves.
const drain = () => new Promise((r) => setImmediate(r));

async function waitUntil(
  pred: () => boolean,
  label = "cond",
  timeoutMs = WAIT_MS,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (pred()) return;
    if (Date.now() > deadline) throw new Error(`waitUntil timed out: ${label}`);
    await sleep(2);
  }
}

function diRooms(...ids: string[]): RoomWire[] {
  return ids.map((id, i) => ({
    id,
    name: id,
    prompt: null,
    canCloseWhenEmpty: i > 0,
  }));
}

function reading(
  usedPercent: number,
  plan = "max",
  extraWindows: {
    label: string;
    shortLabel?: string | null;
    durationMins?: number | null;
    usedPercent: number;
  }[] = [],
  shortLabel: string | null = "WK",
): SubscriptionUsageResult {
  return {
    kind: "usage",
    usage: {
      plan,
      windows: [
        {
          label: "Weekly",
          shortLabel,
          durationMins: 10080,
          usedPercent,
          resetsAtMs: 1785000000000,
        },
        ...extraWindows.map((w) => ({
          shortLabel: null,
          durationMins: null,
          ...w,
          resetsAtMs: null,
        })),
      ],
    },
  };
}

function observedReading(
  usedPercent: number,
  observedAtMs: number,
): SubscriptionUsageResult {
  const result = reading(usedPercent);
  if (result.kind !== "usage") throw new Error("expected usage reading");
  return { ...result, observedAtMs };
}

function makeManager(
  fake: FakeBackend,
  eventSink?: Parameters<typeof createAgentManager>[0]["eventSink"],
): ReturnType<typeof createAgentManager> {
  const mgr = createAgentManager({
    resolveBackend: () => fake,
    officeState: new OfficeState({ rooms: diRooms("room-a") }),
    initialRooms: [],
    eventSink,
  });
  mgr.configureAgentTurnDeps();
  return mgr;
}

let spawned = 0;
async function spawn(
  mgr: ReturnType<typeof createAgentManager>,
  agentType: AgentInfo["agentType"] = "claude",
  modelFamily?: string,
): Promise<AgentInfo> {
  const info = await mgr.spawn(
    `Worker ${++spawned}`,
    STATE_ROOT,
    "default",
    undefined,
    undefined,
    "room-a",
    undefined,
    modelFamily,
    undefined,
    undefined,
    agentType,
  );
  if (!info) throw new Error("spawn returned null");
  return info;
}

async function runTurn(
  mgr: ReturnType<typeof createAgentManager>,
  id: string,
  text: string,
): Promise<void> {
  const r = mgr.enqueueMessage(id, {
    sender: { kind: "user", username: "Morgan" },
    text,
  });
  if (!r.ok) throw new Error(`enqueue failed: ${r.error}`);
  await waitUntil(() => {
    const s = mgr.getAgent(id)?.state;
    return s !== undefined && s !== "thinking" && s !== "tool_executing";
  }, `turn processed: ${text}`);
}

// The model-change path re-creates the session, which runs the Claude resume
// preflight - so that test needs a CLAUDE_CONFIG_DIR we control plus an
// existence-only session file. Same setup as context-usage.test.ts.
let homeSuffix = 0;
function wireClaudeHome(): string {
  const suffix = `sub-usage-${++homeSuffix}`;
  const claudeHome = join(STATE_ROOT, `claude-home-${suffix}`);
  setTestManagedOfficeEnv({
    CLAUDE_CONFIG_DIR: claudeHome,
    CODEX_HOME: join(STATE_ROOT, "codex-home"),
  });
  return claudeHome;
}

function seedClaudeFile(
  claudeHome: string,
  cwd: string,
  sessionId: string,
): void {
  const dir = claudeProjectDir(cwd, { CLAUDE_CONFIG_DIR: claudeHome });
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${sessionId}.jsonl`), "");
}

// A session the agent previously ran under Codex, stamped with a posture the
// Codex engine does not use (wireClaudeHome points CODEX_HOME here).
const CODEX_SESSION_ID = "11111111-1111-4111-8111-111111111111";
function stampCodexPosture(agentId: string, sessionId: string): void {
  stampSessionEngineConfig(agentId, sessionId, {
    agentType: "codex",
    modelFamily: "gpt-5.5",
    effort: "medium",
    permissionMode: "on-request",
    codexSandbox: "workspace-write",
  });
}
function seedCodexSession(agentId: string): string {
  stampCodexPosture(agentId, CODEX_SESSION_ID);
  const rolloutDir = join(
    STATE_ROOT,
    "codex-home",
    "sessions",
    "2026",
    "08",
    "27",
  );
  mkdirSync(rolloutDir, { recursive: true });
  writeFileSync(
    join(rolloutDir, `rollout-test-${CODEX_SESSION_ID}.jsonl`),
    '{"type":"session_meta"}\n{"type":"response_item"}\n',
  );
  return CODEX_SESSION_ID;
}

describe("subscription usage", () => {
  it("publishes the reading on AgentInfo at a turn boundary, clamped", async () => {
    const fake = new FakeBackend({
      session: {
        subscriptionUsage: async () => reading(120.5),
        onSend: (_t, _a, s) => s.completeTurn({ text: "ok" }),
      },
    });
    const mgr = makeManager(fake);
    const info = await spawn(mgr);
    expect(mgr.getAgent(info.id)?.subscriptionUsage).toBeFalsy();

    await runTurn(mgr, info.id, "hi");
    await waitUntil(
      () => !!mgr.getAgent(info.id)?.subscriptionUsage,
      "reading published",
    );
    const usage = mgr.getAgent(info.id)!.subscriptionUsage!;
    expect(usage.plan).toBe("max");
    expect(usage.windows).toEqual([
      {
        label: "Weekly",
        shortLabel: "WK",
        durationMins: 10080,
        usedPercent: 100,
        resetsAtMs: 1785000000000,
      },
    ]);
    expect(usage.primaryIndex).toBe(0);
    expect(usage.sampledAtMs).toBeGreaterThan(0);
  });

  it("points the pill at the window closest to its limit, not the first one", async () => {
    // The whole point of the indicator: a weekly window at 30% must not read
    // green while the 5-hour window is nearly spent.
    const fake = new FakeBackend({
      session: {
        subscriptionUsage: async () =>
          reading(30, "max", [
            { label: "5-hour", durationMins: 300, usedPercent: 95 },
            { label: "Weekly (Opus)", durationMins: 10080, usedPercent: 60 },
          ]),
        onSend: (_t, _a, s) => s.completeTurn({ text: "ok" }),
      },
    });
    const mgr = makeManager(fake);
    const info = await spawn(mgr);
    await runTurn(mgr, info.id, "hi");
    await waitUntil(
      () => !!mgr.getAgent(info.id)?.subscriptionUsage,
      "reading published",
    );
    const usage = mgr.getAgent(info.id)!.subscriptionUsage!;
    // Display order is preserved; only the pointer moves.
    expect(usage.windows.map((w) => w.label)).toEqual([
      "Weekly",
      "5-hour",
      "Weekly (Opus)",
    ]);
    expect(usage.primaryIndex).toBe(1);
    // The pill's rows: the short window, then the more used weekly one.
    expect(usage.shownIndexes).toEqual([1, 2]);
  });

  it("keeps the previous reading when a later sample says 'unknown'", async () => {
    let calls = 0;
    const fake = new FakeBackend({
      session: {
        subscriptionUsage: async () =>
          ++calls === 1 ? reading(42) : { kind: "unknown" as const },
        onSend: (_t, _a, s) => s.completeTurn({ text: "ok" }),
      },
    });
    const mgr = makeManager(fake);
    const info = await spawn(mgr);

    await runTurn(mgr, info.id, "one");
    await waitUntil(
      () => !!mgr.getAgent(info.id)?.subscriptionUsage,
      "first reading",
    );
    await runTurn(mgr, info.id, "two");
    await waitUntil(() => calls >= 2, "second sample taken");
    expect(
      mgr.getAgent(info.id)?.subscriptionUsage?.windows[0].usedPercent,
    ).toBe(42);
  });

  it("samples on mid-turn usage events as well as at the turn boundary", async () => {
    // No orchestrator-side throttle: the backends own that decision, so a
    // runaway retry loop can move the pill while it is still running.
    let calls = 0;
    const fake = new FakeBackend({
      session: {
        subscriptionUsage: async () => {
          calls++;
          return reading(7);
        },
        onSend: (_t, _a, s) => {
          // Three cumulative-usage notifications inside one turn, the shape a
          // runaway retry loop produces.
          for (let i = 0; i < 3; i++) {
            s.push({
              kind: "usage_update",
              tokenUsage: {
                inputTokens: 10,
                outputTokens: 1,
                cacheReadInputTokens: 0,
                cacheCreationInputTokens: 0,
              },
            });
          }
          s.completeTurn({ text: "ok" });
        },
      },
    });
    const mgr = makeManager(fake);
    const info = await spawn(mgr);

    await runTurn(mgr, info.id, "loop");
    await waitUntil(
      () => calls >= 4,
      "sampled on each usage event plus the turn end",
    );
    expect(calls).toBe(4);
  });

  it("ignores a stale sample that resolves after a newer one committed", async () => {
    // Out-of-order resolution: the slow first call must not overwrite the
    // fast second one.
    const gates: ((v: SubscriptionUsageResult) => void)[] = [];
    const fake = new FakeBackend({
      session: {
        subscriptionUsage: () =>
          new Promise<SubscriptionUsageResult>((resolve) =>
            gates.push(resolve),
          ),
        onSend: (_t, _a, s) => s.completeTurn({ text: "ok" }),
      },
    });
    const mgr = makeManager(fake);
    const info = await spawn(mgr);
    await runTurn(mgr, info.id, "one");
    await runTurn(mgr, info.id, "two");
    await waitUntil(() => gates.length >= 2, "two samples in flight");
    // Newer sample lands first, then the older one.
    gates[1](reading(80));
    await waitUntil(
      () => !!mgr.getAgent(info.id)?.subscriptionUsage,
      "newer reading committed",
    );
    gates[0](reading(5));
    await drain();
    expect(
      mgr.getAgent(info.id)?.subscriptionUsage?.windows[0].usedPercent,
    ).toBe(80);
  });

  it("survives /clear - the quota belongs to the account, not the conversation", async () => {
    const fake = new FakeBackend({
      session: {
        subscriptionUsage: async () => reading(63),
        onSend: (_t, _a, s) => s.completeTurn({ text: "ok" }),
      },
    });
    const mgr = makeManager(fake);
    const info = await spawn(mgr);
    await runTurn(mgr, info.id, "hi");
    await waitUntil(
      () => !!mgr.getAgent(info.id)?.subscriptionUsage,
      "reading published",
    );

    await mgr.newConversation(info.id);
    expect(mgr.getAgent(info.id)?.contextUsage).toBeFalsy();
    expect(
      mgr.getAgent(info.id)?.subscriptionUsage?.windows[0].usedPercent,
    ).toBe(63);
  });

  it("refreshes the reading's timestamp at every turn boundary, even when the number is unchanged", async () => {
    // The popover says how old the reading is, so a deduped broadcast would
    // freeze that timestamp on screen while the number was quietly being
    // re-confirmed. Only the high-frequency mid-turn path may dedupe.
    const fake = new FakeBackend({
      session: {
        subscriptionUsage: async () => reading(42),
        onSend: (_t, _a, s) => s.completeTurn({ text: "ok" }),
      },
    });
    const mgr = makeManager(fake);
    const info = await spawn(mgr);
    await runTurn(mgr, info.id, "one");
    await waitUntil(
      () => !!mgr.getAgent(info.id)?.subscriptionUsage,
      "first reading",
    );
    const first = mgr.getAgent(info.id)!.subscriptionUsage!.sampledAtMs;

    await sleep(5);
    await runTurn(mgr, info.id, "two");
    await waitUntil(
      () => mgr.getAgent(info.id)!.subscriptionUsage!.sampledAtMs > first,
      "timestamp advanced on an identical reading",
    );
    // Same displayed number, fresher reading.
    expect(
      mgr.getAgent(info.id)?.subscriptionUsage?.windows[0].usedPercent,
    ).toBe(42);
  });

  // The mid-turn path dedupes on what the pill shows, and the tag beside the
  // ring is shown: a reading that changes only the tag must still reach the
  // browser, and an identical one must not.
  it("broadcasts a mid-turn reading that changes only the window tag", async () => {
    const events: { type: string; changes?: unknown }[] = [];
    let calls = 0;
    const open: { session: FakeSession | null } = { session: null };
    const usageUpdate = {
      kind: "usage_update",
      tokenUsage: {
        inputTokens: 10,
        outputTokens: 1,
        cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0,
      },
    } as const;
    let turns = 0;
    const fake = new FakeBackend({
      session: {
        subscriptionUsage: async () => {
          calls++;
          return reading(42, "max", [], calls === 1 ? "WK" : "5h");
        },
        onSend: (_t, _a, s) => {
          // The first turn ends at once; the second one stays open, so only
          // the usage_update path samples while it runs.
          if (++turns === 1) s.completeTurn({ text: "ok" });
          else {
            open.session = s;
            s.push(usageUpdate);
          }
        },
      },
    });
    const mgr = makeManager(fake, (e) => events.push(e));
    const info = await spawn(mgr);
    await runTurn(mgr, info.id, "one");
    await waitUntil(() => calls >= 1, "first reading");
    await drain();
    const tags = () =>
      events
        .map(
          (e) =>
            (
              e.changes as {
                subscriptionUsage?: { windows: { shortLabel?: unknown }[] };
              }
            )?.subscriptionUsage?.windows[0]?.shortLabel,
        )
        .filter((t) => t !== undefined);
    expect(tags()).toEqual(["WK"]);

    const r = mgr.enqueueMessage(info.id, {
      sender: { kind: "user", username: "Morgan" },
      text: "two",
    });
    if (!r.ok) throw new Error(`enqueue failed: ${r.error}`);
    await waitUntil(() => calls >= 2, "mid-turn sample taken");
    await drain();
    // Enabling condition: the turn is still open, so no turn-end sample ran.
    expect({ calls, state: mgr.getAgent(info.id)?.state }).toEqual({
      calls: 2,
      state: "thinking",
    });
    expect(tags()).toEqual(["WK", "5h"]);

    // Same tag and number again: the mid-turn path stays quiet.
    open.session!.push(usageUpdate);
    await waitUntil(() => calls >= 3, "second mid-turn sample taken");
    await drain();
    expect(tags()).toEqual(["WK", "5h"]);

    open.session!.completeTurn({ text: "ok" });
    await waitUntil(
      () => mgr.getAgent(info.id)?.state !== "thinking",
      "second turn ended",
    );
  });

  it("survives a same-engine model change - the account is unchanged", async () => {
    // Opus -> Sonnet is still the same claude.ai account, so blanking the pill
    // here would be a regression, not caution.
    const claudeHome = wireClaudeHome();
    const fake = new FakeBackend({
      session: {
        subscriptionUsage: async () => reading(63),
        onSend: (_t, _a, s) => s.completeTurn({ text: "ok" }),
      },
    });
    const mgr = makeManager(fake);
    const info = await spawn(mgr);
    await runTurn(mgr, info.id, "hi");
    await waitUntil(
      () => !!mgr.getAgent(info.id)?.subscriptionUsage,
      "reading published",
    );

    const cwd = mgr.getAgent(info.id)!.cwd;
    seedClaudeFile(claudeHome, cwd, mgr.getCurrentSessionId(info.id)!);
    await mgr.editAgent(info.id, { modelFamily: "sonnet" });
    expect(
      mgr.getAgent(info.id)?.subscriptionUsage?.windows[0].usedPercent,
    ).toBe(63);
  });

  it("clears when resuming a session recorded under the other engine", async () => {
    wireClaudeHome();
    const fake = new FakeBackend({
      session: {
        subscriptionUsage: async () => reading(63),
        onSend: (_t, _a, s) => s.completeTurn({ text: "ok" }),
      },
    });
    const mgr = makeManager(fake);
    const info = await spawn(mgr);
    await runTurn(mgr, info.id, "hi");
    await waitUntil(
      () => !!mgr.getAgent(info.id)?.subscriptionUsage,
      "reading published",
    );

    const codexSessionId = seedCodexSession(info.id);
    await mgr.resume(info.id, requireSafeId(codexSessionId));
    expect(mgr.getAgent(info.id)?.subscriptionUsage).toBeNull();
  });

  it("does not take a session stamp's posture as a resume input", async () => {
    wireClaudeHome();
    const mgr = makeManager(
      new FakeBackend({
        session: { onSend: (_t, _a, s) => s.completeTurn({ text: "ok" }) },
      }),
    );
    const info = await spawn(mgr);
    // The stamp records the posture a session ran with; a resume uses the
    // engine's posture, so neither a cross-engine nor a later same-engine
    // resume drags the agent back to the stamped values.
    const codexSessionId = seedCodexSession(info.id);
    await mgr.resume(info.id, requireSafeId(codexSessionId));
    expect(mgr.getAgent(info.id)?.permissionMode).toBe("never");
    expect(mgr.getAgent(info.id)?.codexSandbox).toBe("danger-full-access");

    stampCodexPosture(info.id, codexSessionId);
    await mgr.resume(info.id, requireSafeId(codexSessionId));
    expect(mgr.getAgent(info.id)?.permissionMode).toBe("never");
    expect(mgr.getAgent(info.id)?.codexSandbox).toBe("danger-full-access");
  });

  // Task f49289bd: a Codex agent that resumes a Claude session gets the mode
  // a new Claude agent gets, not the stamp's Auto.
  it("a Codex agent resuming a Claude session starts in bypass", async () => {
    const claudeHome = wireClaudeHome();
    const mgr = makeManager(
      new FakeBackend({
        session: { onSend: (_t, _a, s) => s.completeTurn({ text: "ok" }) },
      }),
    );
    const info = await spawn(mgr, "codex");
    expect(mgr.getAgent(info.id)?.permissionMode).toBe("never");
    const claudeSessionId = "22222222-2222-4222-8222-222222222222";
    stampSessionEngineConfig(info.id, claudeSessionId, {
      agentType: "claude",
      modelFamily: "opus",
      effort: "medium",
      permissionMode: "auto",
      codexSandbox: undefined,
    });
    seedClaudeFile(claudeHome, mgr.getAgent(info.id)!.cwd, claudeSessionId);
    await mgr.resume(info.id, requireSafeId(claudeSessionId));
    expect(mgr.getAgent(info.id)?.agentType).toBe("claude");
    expect(mgr.getAgent(info.id)?.permissionMode).toBe("bypassPermissions");
  });

  it("drops a read that was already in flight when the engine switched", async () => {
    // The seq guard alone can't catch this: the stale sample is the NEWEST
    // one. Only an account-identity generation rejects it.
    let calls = 0;
    let release: ((v: SubscriptionUsageResult) => void) | null = null;
    const fake = new FakeBackend({
      session: {
        subscriptionUsage: () => {
          if (++calls === 1) return Promise.resolve(reading(20));
          return new Promise<SubscriptionUsageResult>((resolve) => {
            release = resolve;
          });
        },
        onSend: (_t, _a, s) => s.completeTurn({ text: "ok" }),
      },
    });
    const mgr = makeManager(fake);
    const info = await spawn(mgr);
    await runTurn(mgr, info.id, "one");
    await waitUntil(
      () => !!mgr.getAgent(info.id)?.subscriptionUsage,
      "first reading published",
    );
    await runTurn(mgr, info.id, "two");
    await waitUntil(() => release !== null, "second read in flight");

    // The member's new conversation on another engine: a settings edit would
    // also run a brief turn on the new engine, whose own reading is new.
    await mgr.newConversation(info.id, "codex");
    expect(mgr.getAgent(info.id)?.subscriptionUsage).toBeNull();
    // The old account's answer finally arrives, after the switch. It must not
    // repopulate a Claude figure onto an agent that now runs Codex.
    release!(reading(63));
    await drain();
    expect(mgr.getAgent(info.id)?.subscriptionUsage).toBeNull();
  });

  it("self-check cannot return a reading from an account changed mid-refresh", async () => {
    let calls = 0;
    let release: ((value: SubscriptionUsageResult) => void) | null = null;
    const fake = new FakeBackend({
      session: {
        subscriptionUsage: () => {
          if (++calls === 1) return Promise.resolve(reading(20));
          return new Promise<SubscriptionUsageResult>((resolve) => {
            release = resolve;
          });
        },
        onSend: (_t, _a, s) => s.completeTurn({ text: "ok" }),
      },
    });
    const mgr = makeManager(fake);
    const info = await spawn(mgr);
    await runTurn(mgr, info.id, "sample old account");
    await waitUntil(
      () => !!mgr.getAgent(info.id)?.subscriptionUsage,
      "old account reading",
    );

    const pending = mgr.getAgentSubscriptionUsage(info.id);
    await waitUntil(() => release !== null, "self-check refresh in flight");
    // As above: no brief turn, so no reading from the new engine.
    await mgr.newConversation(info.id, "codex");
    release!(reading(91));

    const result = await pending;
    expect(result.available).toBe(false);
    expect(mgr.getAgent(info.id)?.subscriptionUsage).toBeNull();
  });

  it("self-check reads every window during an active turn", async () => {
    const fake = new FakeBackend({
      session: {
        subscriptionUsage: async () => ({
          ...reading(20, "max", [
            { label: "5-hour", usedPercent: 40 },
            { label: "Weekly (Fable)", usedPercent: 30 },
          ]),
          observedAtMs: Date.now(),
        }),
        onSend: () => {},
      },
    });
    const mgr = makeManager(fake);
    const info = await spawn(mgr);
    const queued = mgr.enqueueMessage(info.id, {
      sender: { kind: "user", username: "Morgan" },
      text: "stay active",
    });
    expect(queued.ok).toBe(true);
    await waitUntil(
      () => mgr.getAgent(info.id)?.state === "thinking",
      "turn active",
    );

    expect(await mgr.getAgentSubscriptionUsage(info.id)).toMatchObject({
      available: true,
      plan: "max",
      freshness: "fresh",
    });
  });

  it("self-check forces a provider refresh on every call", async () => {
    const forceRefreshValues: Array<boolean | undefined> = [];
    const fake = new FakeBackend({
      session: {
        subscriptionUsage: async (options) => {
          forceRefreshValues.push(options?.forceRefresh);
          return reading(42);
        },
        onSend: (_t, _a, s) => s.completeTurn({ text: "ok" }),
      },
    });
    const mgr = makeManager(fake);
    const info = await spawn(mgr);
    await runTurn(mgr, info.id, "sample");
    await waitUntil(
      () => !!mgr.getAgent(info.id)?.subscriptionUsage,
      "reading published",
    );

    forceRefreshValues.length = 0;
    expect(await mgr.getAgentSubscriptionUsage(info.id)).toMatchObject({
      available: true,
      freshness: "fresh",
    });
    expect(await mgr.getAgentSubscriptionUsage(info.id)).toMatchObject({
      available: true,
      freshness: "fresh",
    });
    expect(forceRefreshValues).toEqual([true, true]);
  });

  it("self-check treats a completed refresh as fresh with an older pushed observation", async () => {
    const observedAtMs = Date.now() - 5_000;
    const answer = observedReading(42, observedAtMs);
    if (answer.kind !== "usage") throw new Error("expected usage reading");
    const fake = new FakeBackend({
      session: {
        subscriptionUsage: async () => ({ ...answer, refreshed: true }),
        onSend: (_t, _a, s) => s.completeTurn({ text: "ok" }),
      },
    });
    const mgr = makeManager(fake);
    const info = await spawn(mgr);
    await runTurn(mgr, info.id, "sample");
    await waitUntil(
      () => !!mgr.getAgent(info.id)?.subscriptionUsage,
      "reading published",
    );

    const result = await mgr.getAgentSubscriptionUsage(info.id);
    expect(result).toMatchObject({
      available: true,
      observedAtMs,
      freshness: "fresh",
      signIn: "office",
    });
    if (result.available) expect(result.ageMs).toBeGreaterThanOrEqual(5_000);
  });

  it("self-check broadcasts an unchanged on-demand reading", async () => {
    const events: Array<{ type: string }> = [];
    const fake = new FakeBackend({
      session: {
        subscriptionUsage: observedReading(42, Date.now() - 1_000),
        onSend: (_t, _a, s) => s.completeTurn({ text: "ok" }),
      },
    });
    const mgr = makeManager(fake, (event) => events.push(event));
    const info = await spawn(mgr);
    await runTurn(mgr, info.id, "sample");
    await waitUntil(
      () => !!mgr.getAgent(info.id)?.subscriptionUsage,
      "reading published",
    );
    const before = events.filter(
      (event) => event.type === "agent_updated",
    ).length;

    await mgr.getAgentSubscriptionUsage(info.id);

    expect(
      events.filter((event) => event.type === "agent_updated").length,
    ).toBeGreaterThan(before);
  });

  it("self-check serves the last sample after a transient refresh failure", async () => {
    const observedAtMs = Date.now() - 2_000;
    let calls = 0;
    const fake = new FakeBackend({
      session: {
        subscriptionUsage: async () =>
          ++calls === 1
            ? observedReading(51, observedAtMs)
            : { kind: "unknown" },
        onSend: (_t, _a, s) => s.completeTurn({ text: "ok" }),
      },
    });
    const mgr = makeManager(fake);
    const info = await spawn(mgr);
    await runTurn(mgr, info.id, "sample");
    await waitUntil(
      () => !!mgr.getAgent(info.id)?.subscriptionUsage,
      "reading published",
    );

    expect(await mgr.getAgentSubscriptionUsage(info.id)).toMatchObject({
      available: true,
      observedAtMs,
      freshness: "cached",
      staleReason: "refresh_failed",
      signIn: "office",
    });
  });

  it("self-check serves a released session's cached sample", async () => {
    const observedAtMs = Date.now() - 1_000;
    const fake = new FakeBackend({
      session: {
        subscriptionUsage: observedReading(63, observedAtMs),
        onSend: (_t, _a, s) => s.completeTurn({ text: "ok" }),
      },
    });
    const mgr = makeManager(fake);
    const info = await spawn(mgr);
    await runTurn(mgr, info.id, "sample");
    await waitUntil(
      () => !!mgr.getAgent(info.id)?.subscriptionUsage,
      "reading published",
    );
    expect(await mgr.demoteToLazy(info.id)).toBe(true);

    expect(await mgr.getAgentSubscriptionUsage(info.id)).toMatchObject({
      available: true,
      observedAtMs,
      freshness: "cached",
      staleReason: "no_session",
      signIn: "office",
    });
  });

  it("self-check distinguishes no sample from provider unavailability", async () => {
    const blankMgr = makeManager(new FakeBackend());
    const blank = await spawn(blankMgr);
    // An agent with no member runs on the office sign-in, and every reply
    // says so (task 0ae91893); a Claude agent's also says how its engine
    // signs in (task 2abdc171).
    expect(await blankMgr.getAgentSubscriptionUsage(blank.id)).toEqual({
      available: false,
      reason: "no_session",
      signIn: "office",
      auth: "subscription",
    });
    // An agent with no record has no sign-in.
    expect(await blankMgr.getAgentSubscriptionUsage("agent-gone")).toEqual({
      available: false,
      reason: "no_session",
    });

    const unknownMgr = makeManager(
      new FakeBackend({
        session: {
          subscriptionUsage: { kind: "unknown" },
          onSend: () => {},
        },
      }),
    );
    const unknown = await spawn(unknownMgr);
    expect(
      unknownMgr.enqueueMessage(unknown.id, {
        sender: { kind: "user", username: "Morgan" },
        text: "stay active",
      }).ok,
    ).toBe(true);
    await waitUntil(
      () => unknownMgr.getAgent(unknown.id)?.state === "thinking",
      "unknown turn active",
    );
    expect(await unknownMgr.getAgentSubscriptionUsage(unknown.id)).toEqual({
      available: false,
      reason: "not_yet_measured",
      signIn: "office",
      auth: "subscription",
    });

    const unavailableMgr = makeManager(
      new FakeBackend({
        session: {
          subscriptionUsage: { kind: "unavailable" },
          onSend: () => {},
        },
      }),
    );
    const unavailable = await spawn(unavailableMgr);
    expect(
      unavailableMgr.enqueueMessage(unavailable.id, {
        sender: { kind: "user", username: "Morgan" },
        text: "stay active",
      }).ok,
    ).toBe(true);
    await waitUntil(
      () => unavailableMgr.getAgent(unavailable.id)?.state === "thinking",
      "unavailable turn active",
    );
    expect(
      await unavailableMgr.getAgentSubscriptionUsage(unavailable.id),
    ).toEqual({
      available: false,
      reason: "provider_unavailable",
      signIn: "office",
      auth: "subscription",
    });
  });
});

// Task 967a09d1: the reading belongs to the provider ACCOUNT, so every agent
// on that account shows the latest one any of them took - also an agent that
// has not run a turn since the server started. The account is the engine, the
// config directory the session runs under and the account-selecting
// variables; another directory or another API key is another account.
describe("subscription usage shared by the agents of one account", () => {
  let accountSuffix = 0;
  function accountDir(): string {
    return join(STATE_ROOT, `usage-account-${++accountSuffix}`);
  }
  function useAccount(dir: string, extra: Record<string, string> = {}): void {
    setTestManagedOfficeEnv({
      CLAUDE_CONFIG_DIR: dir,
      CODEX_HOME: join(STATE_ROOT, "codex-home"),
      ...extra,
    });
  }

  // One backend for every agent; each turn's sample is whatever `next` holds
  // when that agent reads, and `reads` counts the reads.
  function scriptedBackend(): {
    fake: FakeBackend;
    set: (next: () => Promise<SubscriptionUsageResult>) => void;
    reads: () => number;
  } {
    let next: () => Promise<SubscriptionUsageResult> = async () => ({
      kind: "unknown",
    });
    let reads = 0;
    const fake = new FakeBackend({
      session: {
        subscriptionUsage: () => {
          reads++;
          return next();
        },
        onSend: (_t, _a, s) => s.completeTurn({ text: "ok" }),
      },
    });
    return { fake, set: (n) => (next = n), reads: () => reads };
  }

  const percent = (
    mgr: ReturnType<typeof createAgentManager>,
    id: string,
  ): number | undefined =>
    mgr.getAgent(id)?.subscriptionUsage?.windows[0]?.usedPercent;

  it("an agent shows the reading another agent of the account took, with its observation time", async () => {
    useAccount(accountDir());
    const events: { type: string; agentId?: string; changes?: unknown }[] = [];
    const b = scriptedBackend();
    const mgr = makeManager(b.fake, (e) => events.push(e));
    const taker = await spawn(mgr);
    const live = await spawn(mgr);
    const idle = await spawn(mgr);
    // `live` has its own session, which has learned nothing yet.
    await runTurn(mgr, live.id, "no reading here");
    expect(mgr.getCurrentSessionId(live.id)).toBeTruthy();
    expect(percent(mgr, live.id)).toBeUndefined();

    const observedAtMs = Date.now() - 1_000;
    b.set(async () => observedReading(40, observedAtMs));
    await runTurn(mgr, taker.id, "take a reading");
    await waitUntil(() => percent(mgr, taker.id) === 40, "taker reading");
    await waitUntil(
      () => percent(mgr, live.id) === 40 && percent(mgr, idle.id) === 40,
      "reading reached the other agents of the account",
    );
    expect(mgr.getAgent(live.id)?.subscriptionUsage?.observedAtMs).toBe(
      observedAtMs,
    );
    expect(mgr.getAgent(idle.id)?.subscriptionUsage?.observedAtMs).toBe(
      observedAtMs,
    );
    // The browser learns it through agent_updated for each agent.
    for (const id of [live.id, idle.id])
      expect(
        events.some(
          (e) =>
            e.type === "agent_updated" &&
            e.agentId === id &&
            (e.changes as { subscriptionUsage?: unknown })?.subscriptionUsage !=
              null,
        ),
      ).toBe(true);
    // The self-check of an agent with no session serves it as cached, with
    // its true age.
    expect(mgr.getCurrentSessionId(idle.id)).toBeFalsy();
    expect(await mgr.getAgentSubscriptionUsage(idle.id)).toMatchObject({
      available: true,
      observedAtMs,
      freshness: "cached",
      staleReason: "no_session",
    });
  });

  // A variable API key is no account of its own: it reaches only the
  // commands (task 36683fb5). An OAuth token in the env is one.
  it("another config directory or another sign-in token is another account", async () => {
    const b = scriptedBackend();
    const mgr = makeManager(b.fake);
    const shared = accountDir();
    // Both sessions start while the office env points elsewhere; they keep
    // the account they started with.
    useAccount(accountDir());
    const otherDir = await spawn(mgr);
    await runTurn(mgr, otherDir.id, "other directory");
    useAccount(shared, { CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-other" });
    const otherKey = await spawn(mgr);
    await runTurn(mgr, otherKey.id, "same directory, OAuth token");

    useAccount(shared);
    const taker = await spawn(mgr);
    const sibling = await spawn(mgr);
    b.set(async () => reading(40));
    await runTurn(mgr, taker.id, "take a reading");
    await waitUntil(
      () => percent(mgr, sibling.id) === 40,
      "reading reached the agent of the same account",
    );
    expect(mgr.getCurrentSessionId(otherDir.id)).toBeTruthy();
    expect(mgr.getCurrentSessionId(otherKey.id)).toBeTruthy();
    expect(mgr.getAgent(otherDir.id)?.subscriptionUsage).toBeFalsy();
    expect(mgr.getAgent(otherKey.id)?.subscriptionUsage).toBeFalsy();
  });

  it("an older reading does not replace a newer one on the account", async () => {
    useAccount(accountDir());
    const b = scriptedBackend();
    const mgr = makeManager(b.fake);
    const first = await spawn(mgr);
    const second = await spawn(mgr);
    const newer = Date.now() - 1_000;
    b.set(async () => observedReading(40, newer));
    await runTurn(mgr, first.id, "newer reading");
    await waitUntil(() => percent(mgr, second.id) === 40, "shared");

    // The second agent's backend answers from an older observation (a
    // throttle cache, a push that arrived late).
    const readsBefore = b.reads();
    b.set(async () => observedReading(70, newer - 60_000));
    await runTurn(mgr, second.id, "older reading");
    await waitUntil(() => b.reads() > readsBefore, "older reading taken");
    await drain();
    for (const id of [first.id, second.id]) {
      expect(percent(mgr, id)).toBe(40);
      expect(mgr.getAgent(id)?.subscriptionUsage?.observedAtMs).toBe(newer);
    }
  });

  // Task c7917a93: a reading went to every agent of the account at every turn
  // end, one agent_updated each, and each update re-checked the extension
  // connections. The agent that took the reading still gets it every time.
  // Another agent gets it when what it shows changes, or when the reading it
  // was last SENT is USAGE_REBROADCAST_MS older, so its pill never ages into
  // the stale line while the account is read often.
  it("sends an unchanged reading to the other agents of the account only past the rebroadcast age of the one they were sent, and always to the taker", async () => {
    useAccount(accountDir());
    const events: { type: string; agentId?: string; changes?: unknown }[] = [];
    const b = scriptedBackend();
    const mgr = makeManager(b.fake, (e) => events.push(e));
    const taker = await spawn(mgr);
    const other = await spawn(mgr);
    const sent = (id: string): number[] =>
      events.flatMap((e) => {
        if (e.type !== "agent_updated" || e.agentId !== id) return [];
        const usage = (
          e.changes as { subscriptionUsage?: { observedAtMs: number } | null }
        )?.subscriptionUsage;
        return usage ? [usage.observedAtMs] : [];
      });
    const shown = (id: string) =>
      mgr.getAgent(id)?.subscriptionUsage?.observedAtMs;
    // One reading by the taker; resolves once the taker was sent it, which is
    // the same synchronous fan-out that sends it to the other agents.
    const take = async (usedPercent: number, observedAtMs: number) => {
      b.set(async () => observedReading(usedPercent, observedAtMs));
      await runTurn(mgr, taker.id, `reading at ${observedAtMs}`);
      await waitUntil(
        () => sent(taker.id).includes(observedAtMs),
        `taker sent ${observedAtMs}`,
      );
    };

    const t0 = Date.now() - 4 * USAGE_REBROADCAST_MS;
    await take(40, t0);
    // The first reading changes what the other agent shows.
    expect(sent(other.id)).toEqual([t0]);

    // Unchanged, and younger than the rebroadcast age of what the other agent
    // was sent (t0), twice: not sent, and the other agent still shows t0.
    const mid = t0 + USAGE_REBROADCAST_MS / 2;
    const justUnder = t0 + USAGE_REBROADCAST_MS - 1;
    await take(40, mid);
    await take(40, justUnder);
    expect(sent(other.id)).toEqual([t0]);
    expect(shown(other.id)).toBe(t0);

    // USAGE_REBROADCAST_MS after t0, though only half of it after the last
    // reading the account took: sent.
    const due = t0 + USAGE_REBROADCAST_MS;
    await take(40, due);
    expect(sent(other.id)).toEqual([t0, due]);
    expect(shown(other.id)).toBe(due);

    // A changed number is sent at once.
    await take(41, due + 1);
    expect(sent(other.id)).toEqual([t0, due, due + 1]);
    expect(percent(mgr, other.id)).toBe(41);

    // The taker was sent every reading.
    expect(sent(taker.id)).toEqual([t0, mid, justUnder, due, due + 1]);
  });

  it("an authoritative 'no allowance' clears every agent of the account", async () => {
    useAccount(accountDir());
    const b = scriptedBackend();
    const mgr = makeManager(b.fake);
    const first = await spawn(mgr);
    const second = await spawn(mgr);
    const idle = await spawn(mgr);
    b.set(async () => observedReading(40, Date.now() - 1_000));
    await runTurn(mgr, first.id, "reading");
    await waitUntil(
      () => percent(mgr, second.id) === 40 && percent(mgr, idle.id) === 40,
      "shared",
    );

    b.set(async () => ({ kind: "unavailable" }));
    await runTurn(mgr, second.id, "no allowance");
    await waitUntil(
      () =>
        [first.id, second.id, idle.id].every(
          (id) => mgr.getAgent(id)?.subscriptionUsage === null,
        ),
      "every agent of the account cleared",
    );
  });

  it("a session started under another directory shows that account, and a read from the old one does not land", async () => {
    const b = scriptedBackend();
    const mgr = makeManager(b.fake);
    const dirOne = accountDir();
    const dirTwo = accountDir();
    useAccount(dirTwo);
    const onTwo = await spawn(mgr);
    b.set(async () => reading(25));
    await runTurn(mgr, onTwo.id, "reading on two");
    await waitUntil(() => percent(mgr, onTwo.id) === 25, "account two");

    useAccount(dirOne);
    const mover = await spawn(mgr);
    b.set(async () => reading(40));
    await runTurn(mgr, mover.id, "reading on one");
    await waitUntil(() => percent(mgr, mover.id) === 40, "account one");
    // A read against account one is still in flight when the agent moves.
    let release: ((v: SubscriptionUsageResult) => void) | null = null;
    b.set(
      () =>
        new Promise<SubscriptionUsageResult>((resolve) => {
          release = resolve;
        }),
    );
    await runTurn(mgr, mover.id, "read in flight");
    await waitUntil(() => release !== null, "read in flight");

    useAccount(dirTwo);
    await mgr.newConversation(mover.id);
    b.set(async () => ({ kind: "unknown" }));
    await runTurn(mgr, mover.id, "first turn on two");
    await waitUntil(
      () => percent(mgr, mover.id) === 25,
      "mover shows account two's reading",
    );

    release!(reading(63));
    await drain();
    expect(percent(mgr, mover.id)).toBe(25);
    expect(percent(mgr, onTwo.id)).toBe(25);
  });

  it("a sign-in or sign-out at a directory drops its reading for every agent on it", async () => {
    const b = scriptedBackend();
    const mgr = makeManager(b.fake);
    const signedDir = accountDir();
    useAccount(accountDir());
    const elsewhere = await spawn(mgr);
    b.set(async () => reading(25));
    await runTurn(mgr, elsewhere.id, "other account");
    await waitUntil(() => percent(mgr, elsewhere.id) === 25, "other account");

    // The office env names the directory unnormalized; the account manager
    // reports it resolved.
    useAccount(`${signedDir}/`);
    const live = await spawn(mgr);
    const idle = await spawn(mgr);
    b.set(async () => reading(40));
    await runTurn(mgr, live.id, "reading");
    await waitUntil(() => percent(mgr, idle.id) === 40, "shared");

    mgr.providerAccountChanged("claude", signedDir);
    await waitUntil(
      () =>
        mgr.getAgent(live.id)?.subscriptionUsage == null &&
        mgr.getAgent(idle.id)?.subscriptionUsage == null,
      "both agents of the directory cleared",
    );
    expect(percent(mgr, elsewhere.id)).toBe(25);
    // The old account's reading is gone, not only hidden: a new agent on the
    // directory does not pick it up.
    const late = await spawn(mgr);
    expect(await mgr.getAgentSubscriptionUsage(late.id)).toMatchObject({
      available: false,
    });
    expect(mgr.getAgent(late.id)?.subscriptionUsage).toBeFalsy();

    // The new account's first reading is shared again.
    b.set(async () => reading(55));
    await runTurn(mgr, live.id, "new account reading");
    await waitUntil(
      () => percent(mgr, idle.id) === 55 && percent(mgr, late.id) === 55,
      "new account shared",
    );
  });

  it("OpenCode agents do not share readings", async () => {
    const b = scriptedBackend();
    const mgr = makeManager(b.fake);
    const taker = await spawn(mgr, "opencode");
    const sibling = await spawn(mgr, "opencode");
    b.set(async () => reading(40));
    await runTurn(mgr, taker.id, "reading");
    // Sharing runs in the same commit that set the taker's reading.
    await waitUntil(() => percent(mgr, taker.id) === 40, "own reading");
    expect(mgr.getAgent(sibling.id)?.subscriptionUsage).toBeFalsy();
  });
});

// Task 965cc1e8: the pill's headline window is picked per agent. A per-model
// window (modelFamily set by the backend) is a candidate only for an agent of
// that model, so one account reading gives an Opus agent and a Fable agent
// different headlines, and a model change picks again with no new reading.
describe("subscription usage headline window follows the agent's model", () => {
  // Weekly 20, 5-hour 10, Weekly (Fable) 88, Weekly (Opus) 30.
  // Opus agent -> 3 (Opus 30 beats Weekly 20; Fable 88 is not its window).
  // Fable agent -> 2. The old account-wide argmax gives 2 to every agent.
  const OPUS = 3;
  const FABLE = 2;
  const FIVE_HOUR = 1;
  function perModelReading(fiveHourUsed = 10): SubscriptionUsageResult {
    return {
      kind: "usage",
      usage: {
        plan: "max",
        windows: [
          {
            label: "Weekly",
            shortLabel: "WK",
            durationMins: 10080,
            usedPercent: 20,
            resetsAtMs: null,
          },
          {
            label: "5-hour",
            shortLabel: "5h",
            durationMins: 300,
            usedPercent: fiveHourUsed,
            resetsAtMs: null,
          },
          {
            label: "Weekly (Fable)",
            shortLabel: "WK",
            durationMins: 10080,
            usedPercent: 88,
            resetsAtMs: null,
            modelFamily: "fable",
          },
          {
            label: "Weekly (Opus)",
            shortLabel: "WK",
            durationMins: 10080,
            usedPercent: 30,
            resetsAtMs: null,
            modelFamily: "opus",
          },
        ],
      },
    };
  }

  // The first read answers the reading; every later read learns nothing, so
  // a headline change after it can only come from a re-pick.
  function oneReadingBackend(fiveHourUsed?: number): {
    fake: FakeBackend;
    reads: () => number;
  } {
    let reads = 0;
    const fake = new FakeBackend({
      session: {
        subscriptionUsage: async () =>
          ++reads === 1
            ? perModelReading(fiveHourUsed)
            : { kind: "unknown" as const },
        onSend: (_t, _a, s) => s.completeTurn({ text: "ok" }),
      },
    });
    return { fake, reads: () => reads };
  }

  type Event = { type: string; agentId?: string; changes?: unknown };
  // The primaryIndex of the last subscriptionUsage broadcast for one agent:
  // what the browser's pill shows.
  function lastBroadcastIndex(events: Event[], id: string): number | undefined {
    let index: number | undefined;
    for (const e of events) {
      if (e.type !== "agent_updated" || e.agentId !== id) continue;
      const usage = (
        e.changes as { subscriptionUsage?: { primaryIndex: number } }
      )?.subscriptionUsage;
      if (usage) index = usage.primaryIndex;
    }
    return index;
  }

  // The pill's rows in the last subscriptionUsage broadcast for one agent.
  function lastBroadcastRows(
    events: Event[],
    id: string,
  ): number[] | undefined {
    let rows: number[] | undefined;
    for (const e of events) {
      if (e.type !== "agent_updated" || e.agentId !== id) continue;
      const usage = (
        e.changes as { subscriptionUsage?: { shownIndexes?: number[] } }
      )?.subscriptionUsage;
      if (usage) rows = usage.shownIndexes;
    }
    return rows;
  }

  const primary = (
    mgr: ReturnType<typeof createAgentManager>,
    id: string,
  ): number | undefined => mgr.getAgent(id)?.subscriptionUsage?.primaryIndex;

  it("gives two agents of one account their own headline from one reading", async () => {
    wireClaudeHome();
    const events: Event[] = [];
    const b = oneReadingBackend();
    const mgr = makeManager(b.fake, (e) => events.push(e));
    const opus = await spawn(mgr, "claude", "opus");
    const fable = await spawn(mgr, "claude", "fable");
    expect(mgr.getAgent(opus.id)?.modelFamily).toBe("opus");
    expect(mgr.getAgent(fable.id)?.modelFamily).toBe("fable");

    await runTurn(mgr, opus.id, "take a reading");
    await waitUntil(
      () =>
        primary(mgr, opus.id) !== undefined &&
        primary(mgr, fable.id) !== undefined,
      "reading reached both agents",
    );
    // One sample, from the Opus agent; the Fable agent has no session.
    expect(b.reads()).toBe(1);
    expect(mgr.getCurrentSessionId(fable.id)).toBeFalsy();
    // The wire carries each window's model family.
    expect(
      mgr
        .getAgent(fable.id)!
        .subscriptionUsage!.windows.map((w) => w.modelFamily),
    ).toEqual([undefined, undefined, "fable", "opus"]);

    expect(primary(mgr, opus.id)).toBe(OPUS);
    expect(primary(mgr, fable.id)).toBe(FABLE);
    expect(lastBroadcastIndex(events, opus.id)).toBe(OPUS);
    expect(lastBroadcastIndex(events, fable.id)).toBe(FABLE);
    // So do the pill's rows: 5-hour, then the agent's own weekly limit.
    expect(lastBroadcastRows(events, opus.id)).toEqual([FIVE_HOUR, OPUS]);
    expect(lastBroadcastRows(events, fable.id)).toEqual([FIVE_HOUR, FABLE]);
    // The self-check gives each agent its own pick too: cached for the agent
    // with no session, after a (learns-nothing) refresh for the other.
    expect(await mgr.getAgentSubscriptionUsage(fable.id)).toMatchObject({
      available: true,
      primaryIndex: FABLE,
      shownIndexes: [FIVE_HOUR, FABLE],
    });
    expect(await mgr.getAgentSubscriptionUsage(opus.id)).toMatchObject({
      available: true,
      primaryIndex: OPUS,
      shownIndexes: [FIVE_HOUR, OPUS],
    });
  });

  it("picks again when an edit changes the model, with no new reading", async () => {
    const claudeHome = wireClaudeHome();
    const events: Event[] = [];
    const b = oneReadingBackend();
    const mgr = makeManager(b.fake, (e) => events.push(e));
    const info = await spawn(mgr, "claude", "opus");
    await runTurn(mgr, info.id, "take a reading");
    await waitUntil(() => primary(mgr, info.id) !== undefined, "reading");
    expect(primary(mgr, info.id)).toBe(OPUS);

    seedClaudeFile(
      claudeHome,
      mgr.getAgent(info.id)!.cwd,
      mgr.getCurrentSessionId(info.id)!,
    );
    await mgr.editAgent(info.id, { modelFamily: "fable" });
    expect(mgr.getAgent(info.id)?.modelFamily).toBe("fable");
    expect(primary(mgr, info.id)).toBe(FABLE);
    expect(lastBroadcastIndex(events, info.id)).toBe(FABLE);
    // The windows did not change; only the pick did.
    expect(
      mgr
        .getAgent(info.id)!
        .subscriptionUsage!.windows.map((w) => w.usedPercent),
    ).toEqual([20, 10, 88, 30]);
  });

  // The 5-hour window leads for both models, so only the weekly row moves.
  it("moves the pill's weekly row when the model changes and the headline does not", async () => {
    const claudeHome = wireClaudeHome();
    const events: Event[] = [];
    const b = oneReadingBackend(95);
    const mgr = makeManager(b.fake, (e) => events.push(e));
    const info = await spawn(mgr, "claude", "opus");
    await runTurn(mgr, info.id, "take a reading");
    await waitUntil(() => primary(mgr, info.id) !== undefined, "reading");
    expect(primary(mgr, info.id)).toBe(FIVE_HOUR);
    expect(lastBroadcastRows(events, info.id)).toEqual([FIVE_HOUR, OPUS]);

    seedClaudeFile(
      claudeHome,
      mgr.getAgent(info.id)!.cwd,
      mgr.getCurrentSessionId(info.id)!,
    );
    await mgr.editAgent(info.id, { modelFamily: "fable" });
    expect(primary(mgr, info.id)).toBe(FIVE_HOUR);
    expect(lastBroadcastRows(events, info.id)).toEqual([FIVE_HOUR, FABLE]);
  });

  it("picks again when a same-engine resume takes the session's model", async () => {
    const claudeHome = wireClaudeHome();
    const events: Event[] = [];
    const b = oneReadingBackend();
    const mgr = makeManager(b.fake, (e) => events.push(e));
    const info = await spawn(mgr, "claude", "opus");
    await runTurn(mgr, info.id, "take a reading");
    await waitUntil(() => primary(mgr, info.id) !== undefined, "reading");
    expect(primary(mgr, info.id)).toBe(OPUS);

    // A Claude session that ran on Fable.
    const fableSessionId = "33333333-3333-4333-8333-333333333333";
    stampSessionEngineConfig(info.id, fableSessionId, {
      agentType: "claude",
      modelFamily: "fable",
      effort: mgr.getAgent(info.id)!.effort,
      permissionMode: mgr.getAgent(info.id)!.permissionMode,
      codexSandbox: undefined,
    });
    seedClaudeFile(claudeHome, mgr.getAgent(info.id)!.cwd, fableSessionId);
    await mgr.resume(info.id, requireSafeId(fableSessionId));
    expect(mgr.getAgent(info.id)?.agentType).toBe("claude");
    expect(mgr.getAgent(info.id)?.modelFamily).toBe("fable");
    // Same engine: the reading stays, and its headline follows the model.
    expect(mgr.getAgent(info.id)?.subscriptionUsage).toBeTruthy();
    expect(primary(mgr, info.id)).toBe(FABLE);
    expect(lastBroadcastIndex(events, info.id)).toBe(FABLE);
  });

  it("picks again when a failed same-engine resume rolls the model back", async () => {
    wireClaudeHome();
    const events: Event[] = [];
    const b = oneReadingBackend();
    const mgr = makeManager(b.fake, (e) => events.push(e));
    const info = await spawn(mgr, "claude", "opus");
    await runTurn(mgr, info.id, "take a reading");
    await waitUntil(() => primary(mgr, info.id) !== undefined, "reading");
    expect(primary(mgr, info.id)).toBe(OPUS);

    // A Fable session with no transcript file: the resume switches the model,
    // then fails, and the rollback restores Opus.
    const fableSessionId = "44444444-4444-4444-8444-444444444444";
    stampSessionEngineConfig(info.id, fableSessionId, {
      agentType: "claude",
      modelFamily: "fable",
      effort: mgr.getAgent(info.id)!.effort,
      permissionMode: mgr.getAgent(info.id)!.permissionMode,
      codexSandbox: undefined,
    });
    const before = events.length;
    await mgr.resume(info.id, requireSafeId(fableSessionId));
    expect(mgr.getCurrentSessionId(info.id)).not.toBe(fableSessionId);
    expect(mgr.getAgent(info.id)?.modelFamily).toBe("opus");
    // The switch picked the Fable window, so the rollback has to pick again.
    expect(
      events
        .slice(before)
        .some(
          (e) =>
            e.type === "agent_updated" &&
            e.agentId === info.id &&
            (e.changes as { modelFamily?: string })?.modelFamily === "fable",
        ),
    ).toBe(true);
    expect(primary(mgr, info.id)).toBe(OPUS);
    expect(lastBroadcastIndex(events, info.id)).toBe(OPUS);
  });

  it("picks again when the /model picker changes the model", async () => {
    const claudeHome = wireClaudeHome();
    const events: Event[] = [];
    const b = oneReadingBackend();
    const mgr = makeManager(b.fake, (e) => events.push(e));
    const info = await spawn(mgr, "claude", "opus");
    await runTurn(mgr, info.id, "take a reading");
    await waitUntil(() => primary(mgr, info.id) !== undefined, "reading");
    expect(primary(mgr, info.id)).toBe(OPUS);
    seedClaudeFile(
      claudeHome,
      mgr.getAgent(info.id)!.cwd,
      mgr.getCurrentSessionId(info.id)!,
    );

    void mgr.sendMessage(info.id, "/model", "Morgan");
    await waitUntil(
      () => mgr.getPendingInteractions().some((i) => i.agentId === info.id),
      "model picker open",
    );
    const picker = mgr
      .getPendingInteractions()
      .find((i) => i.agentId === info.id)!;
    expect(picker.kind).toBe("model");
    expect(
      mgr.respondToChoiceInteraction(info.id, picker.id, "fable", "Morgan"),
    ).toMatchObject({ ok: true });
    await waitUntil(
      () => mgr.getAgent(info.id)?.modelFamily === "fable",
      "model switched",
    );
    // modelFamily changes before the session swap ends; the re-pick follows
    // the swap with no new reading. 2 s is ample for the fake swap.
    await waitUntil(
      () => primary(mgr, info.id) === FABLE,
      "headline re-picked after the /model switch",
      2_000,
    );
    expect(lastBroadcastIndex(events, info.id)).toBe(FABLE);
  });
});
