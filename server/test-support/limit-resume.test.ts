// Resume after a usage limit (server/limit-resume.ts). Seam: the DI manager
// (createAgentManager + FakeBackend) with an injected clock for the resume
// timers. A member's message starts each turn; the test plays the engine's
// usage_limit_stop and the turn's end, then moves the clock. The engine
// payloads behind usage_limit_stop are pinned in
// server/backends/claude.usage-limit.test.ts and the usage-limit blocks of
// server/backends/codex/rate-limits.test.ts.

import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import { recordGoneSender } from "./gone-sender.ts";
import { mkdirSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { STATE_ROOT } from "../config.ts";
import { claudeProjectDir } from "../cwd-utils.ts";
import {
  clearTestManagedOfficeEnv,
  setTestManagedOfficeEnv,
} from "./managed-office-env.ts";
import { resetStateRoot } from "./temp-state.ts";
import { createAgentManager, type LimitResumeClock } from "../agent-manager.ts";
import { OfficeState } from "../../shared/office-state.ts";
import { translatorForLanguage } from "../i18n.ts";
import {
  loadAgents,
  loadLimitResume,
  saveLimitResume,
} from "../persistence.ts";
import { createMember } from "../users.ts";
import { FakeBackend, type FakeSession } from "./fake-backend.ts";
import { getBackend } from "../backends/index.ts";
import {
  LIMIT_RESUME_BOOT_DELAY_MS,
  LIMIT_RESUME_DELAY_MS,
  LIMIT_RESUME_MAX_WAIT_MS,
  LIMIT_RESUME_TEXT,
} from "../limit-resume.ts";
import { FALLBACK_CONTINUE_TEXT } from "../provider-fallback.ts";
import { CONTINUE_RETRY_MS, RESTART_WAKE_TEXT } from "../restart-wake.ts";
import type { EventHandler } from "../internal-types.ts";
import {
  DEFAULT_AGENT_CAPABILITIES,
  type AgentInfo,
  type LogEntry,
  type RoomWire,
} from "../../shared/types.ts";
import { settle } from "./settle.ts";

beforeEach(() => {
  resetStateRoot(STATE_ROOT);
  recordGoneSender("agent-other");
});

const activeFakes: FakeBackend[] = [];
afterEach(() => {
  for (const f of activeFakes) f.sessions.forEach((s) => s.close());
  activeFakes.length = 0;
  clearTestManagedOfficeEnv();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitUntil(pred: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 3000;
  for (;;) {
    if (pred()) return;
    if (Date.now() > deadline) throw new Error(`waitUntil timed out: ${label}`);
    await sleep(2);
  }
}

const HOUR = 60 * 60 * 1000;
const OTHER = {
  kind: "agent" as const,
  agentId: "agent-other",
  agentName: "Other",
  roomName: "room-a",
};
const en = translatorForLanguage("en");
const RESUMED = en.t("systemEntries.limitResume.resumed");
const rooms: RoomWire[] = [
  { id: "room-a", name: "room-a", prompt: null, canCloseWhenEmpty: false },
];

// The resume timers' clock. advance() runs every timer due by the new time,
// in order, as a real clock would.
function fakeClock() {
  let now = Date.now();
  const timers: { at: number; fn: () => void; done: boolean }[] = [];
  const clock: LimitResumeClock & {
    advance(ms: number): Promise<void>;
    pending(): number[];
  } = {
    now: () => now,
    setTimeout(fn, ms) {
      const t = { at: now + ms, fn, done: false };
      timers.push(t);
      return t;
    },
    clearTimeout(handle) {
      if (handle) (handle as { done: boolean }).done = true;
    },
    pending: () => timers.filter((t) => !t.done).map((t) => t.at - now),
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        const next = timers
          .filter((t) => !t.done && t.at <= end)
          .sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        now = next.at;
        next.done = true;
        next.fn();
        await sleep(0);
      }
      now = end;
    },
  };
  return clock;
}

interface Harness {
  mgr: ReturnType<typeof createAgentManager>;
  fake: FakeBackend;
  clock: ReturnType<typeof fakeClock>;
  logs: LogEntry[];
}

function makeHarness(
  initialRooms: Parameters<typeof createAgentManager>[0]["initialRooms"] = [],
  opts: {
    session?: ConstructorParameters<typeof FakeBackend>[0] extends infer C
      ? C extends { session?: infer S }
        ? S
        : never
      : never;
    sampleWaitMs?: number;
    capabilities?: Partial<AgentInfo["capabilities"]>;
    engineTurns?: boolean;
  } = {},
): Harness {
  const fake = new FakeBackend({
    ...(opts.engineTurns ? { engineTurns: true } : {}),
    ...(opts.session ? { session: opts.session } : {}),
    ...(opts.capabilities
      ? {
          capabilities: {
            ...DEFAULT_AGENT_CAPABILITIES,
            ...opts.capabilities,
          },
        }
      : {}),
  });
  const clock = fakeClock();
  const logs: LogEntry[] = [];
  const sink: EventHandler = (e) => {
    const ev = e as { type?: string; entry?: LogEntry };
    if (ev.type === "log_entry" && ev.entry) logs.push(ev.entry);
  };
  const mgr = createAgentManager({
    resolveBackend: () => fake,
    officeState: new OfficeState({ rooms }),
    initialRooms,
    eventSink: sink,
    limitResumeClock: clock,
  });
  mgr.configureAgentTurnDeps(opts.sampleWaitMs);
  activeFakes.push(fake);
  return { mgr, fake, clock, logs };
}

async function spawn(
  h: Harness,
  agentType: AgentInfo["agentType"] = "claude",
  name = "Receiver",
): Promise<AgentInfo> {
  const info = await h.mgr.spawn(
    name,
    STATE_ROOT,
    "default",
    undefined,
    undefined,
    "room-a",
    undefined,
    undefined,
    undefined,
    undefined,
    agentType,
  );
  if (!info) throw new Error("spawn returned null");
  return info;
}

const stateOf = (h: Harness, id: string) => h.mgr.getAgent(id)?.state;
// The live queue (AgentInfo.queue is the wire copy getAllAgents fills).
const queueOf = (h: Harness, id: string) =>
  h.mgr.getAllAgents().find((a) => a.id === id)?.queue ?? [];
const texts = (s: FakeSession | undefined) =>
  (s?.sent ?? []).map((m) => m.text);
const resumesSent = (h: Harness) =>
  h.fake.sessions.flatMap(texts).filter((t) => t.includes(LIMIT_RESUME_TEXT))
    .length;
const persistedAt = (id: string) =>
  loadAgents()
    .flatMap((r) => r.agents)
    .find((a) => a.id === id)?.limitResumeAt;

// A member turn that a usage limit stops. `resetsAtMs` is what the engine
// reports; Codex ends such a turn failed. Neither adapter sends the engine's
// own sentence when it reports a stop (task 9845e1da).
async function limitedTurn(
  h: Harness,
  id: string,
  resetsAtMs: number,
  engine: "claude" | "codex" = "claude",
  username?: string,
): Promise<FakeSession> {
  void h.mgr.sendMessage(id, "work", username);
  await waitUntil(
    () =>
      stateOf(h, id) === "thinking" &&
      texts(h.fake.sessionForAgent(id)).some((t) => t.endsWith("work")),
    "member turn running",
  );
  const s = h.fake.sessionForAgent(id)!;
  if (engine === "codex") {
    s.push({ kind: "usage_limit_stop", resetsAtMs });
    s.push({
      kind: "turn_completed",
      status: "failed",
      error: "You've hit your usage limit.",
    });
    await waitUntil(() => stateOf(h, id) === "error", "codex stop: error");
  } else {
    s.push({ kind: "usage_limit_stop", resetsAtMs });
    s.completeTurn();
    await waitUntil(
      () => stateOf(h, id) === "waiting_for_response",
      "claude stop: at rest",
    );
  }
  return s;
}

// Move the clock to the resume and let its flush run.
async function toResume(h: Harness, resetsAtMs: number) {
  await h.clock.advance(resetsAtMs + LIMIT_RESUME_DELAY_MS - h.clock.now());
  await settle();
}

describe("resume after a usage limit", () => {
  for (const engine of ["claude", "codex"] as const) {
    it(`${engine}: a stopped turn resumes a minute after the reset, once, with a member line`, async () => {
      const h = makeHarness();
      const info = await spawn(h, engine);
      const reset = h.clock.now() + 5 * HOUR;
      const s = await limitedTurn(h, info.id, reset, engine);
      expect(persistedAt(info.id)).toBe(reset + LIMIT_RESUME_DELAY_MS);

      // Not before the minute after the reset.
      await h.clock.advance(reset + LIMIT_RESUME_DELAY_MS - 1 - h.clock.now());
      await settle();
      expect(resumesSent(h)).toBe(0);

      await toResume(h, reset);
      await waitUntil(() => resumesSent(h) === 1, "resume sent");
      // The conversation stays: the resume goes to the same session.
      if (engine === "claude")
        expect(texts(s).some((t) => t.includes(LIMIT_RESUME_TEXT))).toBe(true);
      // The member reads a system line, not a message from the agent itself.
      expect(
        h.logs.some((e) => e.kind === "system" && e.content === RESUMED),
      ).toBe(true);
      expect(
        h.logs.some(
          (e) =>
            e.kind === "user_message" && e.content.includes(LIMIT_RESUME_TEXT),
        ),
      ).toBe(false);
      expect(persistedAt(info.id)).toBeUndefined();
      await h.clock.advance(10 * HOUR);
      await settle();
      expect(resumesSent(h)).toBe(1);
    });
  }
});

// Task 9845e1da: Isomux writes the stop as its own line, a message each reader
// words in their own language and time zone, in place of the engine's
// sentence (worded in the server's zone).
describe("the usage-limit notice", () => {
  const notices = (h: Harness) =>
    h.logs.filter(
      (e) =>
        Array.isArray(e.message) &&
        e.message.some(
          (p) =>
            typeof p === "object" &&
            p.key === "systemEntries.usageLimit.stopped",
        ),
    );

  for (const engine of ["claude", "codex"] as const) {
    it(`${engine}: one system line carries the reset as data, and no error line`, async () => {
      const h = makeHarness();
      const info = await spawn(h, engine);
      const reset = h.clock.now() + 5 * HOUR;
      await limitedTurn(h, info.id, reset, engine);
      await settle();
      const lines = notices(h);
      expect(lines.map((e) => ({ kind: e.kind, message: e.message }))).toEqual([
        {
          kind: "system",
          message: [
            {
              key: "systemEntries.usageLimit.stopped",
              params: {
                at: { time: reset, shape: "weekdayDateTime" },
                relative: { relative: reset },
              },
            },
          ],
        },
      ]);
      // The failed Codex turn and its caller add nothing: the notice is the
      // one line.
      expect(h.logs.filter((e) => e.kind === "error")).toEqual([]);
      // A Codex stop still leaves the agent in error, as before.
      expect(stateOf(h, info.id)).toBe(
        engine === "codex" ? "error" : "waiting_for_response",
      );
    });
  }

  it("is written with the office's resume switched off", async () => {
    const h = makeHarness();
    const info = await spawn(h);
    saveLimitResume(false);
    await limitedTurn(h, info.id, h.clock.now() + HOUR);
    await settle();
    expect(notices(h)).toHaveLength(1);
  });

  it("a failed Codex turn with no stop keeps its error line", async () => {
    const h = makeHarness();
    const info = await spawn(h, "codex");
    void h.mgr.sendMessage(info.id, "work");
    await waitUntil(
      () =>
        stateOf(h, info.id) === "thinking" &&
        texts(h.fake.sessionForAgent(info.id)).some((t) => t.endsWith("work")),
      "member turn running",
    );
    h.fake.sessionForAgent(info.id)!.push({
      kind: "turn_completed",
      status: "failed",
      error: "You've hit your usage limit.",
    });
    await waitUntil(() => stateOf(h, info.id) === "error", "turn failed");
    await settle();
    expect(notices(h)).toEqual([]);
    expect(
      h.logs.filter(
        (e) =>
          e.kind === "error" &&
          e.content.includes("You've hit your usage limit."),
      ),
    ).toHaveLength(1);
  });

  it("a stop in an earlier turn does not silence a later failure", async () => {
    const h = makeHarness();
    const info = await spawn(h, "codex");
    await limitedTurn(h, info.id, h.clock.now() + HOUR, "codex");
    void h.mgr.sendMessage(info.id, "again");
    await waitUntil(
      () =>
        stateOf(h, info.id) === "thinking" &&
        texts(h.fake.sessionForAgent(info.id)).some((t) => t.endsWith("again")),
      "second turn running",
    );
    h.fake.sessionForAgent(info.id)!.push({
      kind: "turn_completed",
      status: "failed",
      error: "stream disconnected",
    });
    await waitUntil(() => stateOf(h, info.id) === "error", "turn failed");
    await settle();
    expect(
      h.logs.filter(
        (e) => e.kind === "error" && e.content.includes("stream disconnected"),
      ),
    ).toHaveLength(1);
  });
});

// Task 7357b4b9: an OpenCode plan limit that names its reset (the OpenCode
// Go weekly limit). The harness carries the real OpenCode capabilities. The
// member reads the office notice with the reset and, under it, OpenCode's own
// refusal (what hit and what to do); the agent resumes after the reset. The
// transport's side: server/backends/opencode/transport-usage-limit.test.ts.
describe("resume after a usage limit: OpenCode", () => {
  const REFUSAL =
    'The provider `opencode-go` refused the request: "OpenCode Go weekly usage limit reached."';

  it("writes the notice beside OpenCode's refusal, and resumes a minute after the reset", async () => {
    const h = makeHarness([], {
      capabilities: getBackend("opencode").capabilities,
    });
    const info = await spawn(h, "opencode");
    const reset = h.clock.now() + 3 * 24 * HOUR;
    void h.mgr.sendMessage(info.id, "work");
    await waitUntil(
      () =>
        stateOf(h, info.id) === "thinking" &&
        texts(h.fake.sessionForAgent(info.id)).some((t) => t.endsWith("work")),
      "member turn running",
    );
    const s = h.fake.sessionForAgent(info.id)!;
    // As the transport ends the turn: the stop, then the failed end with the
    // refusal line.
    s.push({ kind: "usage_limit_stop", resetsAtMs: reset });
    s.push({ kind: "turn_completed", status: "failed", error: REFUSAL });
    await waitUntil(() => stateOf(h, info.id) === "error", "turn failed");
    await settle();
    const notices = h.logs.filter(
      (e) =>
        e.kind === "system" &&
        Array.isArray(e.message) &&
        e.message.some(
          (p) =>
            typeof p === "object" &&
            p.key === "systemEntries.usageLimit.stopped" &&
            p.params?.at !== undefined &&
            (p.params.at as { time?: number }).time === reset,
        ),
    );
    expect(notices).toHaveLength(1);
    expect(
      h.logs.filter((e) => e.kind === "error" && e.content.includes(REFUSAL)),
    ).toHaveLength(1);
    expect(persistedAt(info.id)).toBe(reset + LIMIT_RESUME_DELAY_MS);

    await toResume(h, reset);
    await waitUntil(() => resumesSent(h) === 1, "resume sent");
    expect(persistedAt(info.id)).toBeUndefined();
  });

  it("a plan limit that names no reset arms nothing", async () => {
    const h = makeHarness([], {
      capabilities: getBackend("opencode").capabilities,
    });
    const info = await spawn(h, "opencode");
    void h.mgr.sendMessage(info.id, "work");
    await waitUntil(
      () =>
        stateOf(h, info.id) === "thinking" &&
        texts(h.fake.sessionForAgent(info.id)).some((t) => t.endsWith("work")),
      "member turn running",
    );
    const s = h.fake.sessionForAgent(info.id)!;
    s.push({ kind: "usage_limit_stop" });
    s.push({ kind: "turn_completed", status: "failed", error: REFUSAL });
    await waitUntil(() => stateOf(h, info.id) === "error", "turn failed");
    await settle();
    // The refusal is the turn's one line, and nothing waits.
    expect(
      h.logs.filter((e) => e.kind === "error" && e.content.includes(REFUSAL)),
    ).toHaveLength(1);
    expect(persistedAt(info.id)).toBeUndefined();
    expect(h.clock.pending()).toEqual([]);
  });
});

// Task 10d7ead6: the resume finishes the member's request, so its turn end is
// still theirs (Unread badge, sound, push). The ids live only in memory: after
// a restart the resume has none.
describe("resume after a usage limit: whose turn it is", () => {
  it("the resumed turn keeps the members of the turn the limit stopped", async () => {
    const morganId = (() => {
      const created = createMember("Morgan", { role: "owner" });
      if (!created.ok) throw new Error(created.error);
      return created.user.id;
    })();
    const h = makeHarness();
    const info = await spawn(h);
    const reset = h.clock.now() + HOUR;
    await limitedTurn(h, info.id, reset, "claude", "Morgan");
    // The stopped turn is Morgan's.
    expect(h.mgr.getAgent(info.id)?.turnMemberIds).toEqual([morganId]);
    await toResume(h, reset);
    await waitUntil(() => resumesSent(h) === 1, "resume sent");
    await waitUntil(() => stateOf(h, info.id) === "thinking", "resume runs");
    expect(h.mgr.getAgent(info.id)?.turnMemberIds).toEqual([morganId]);
  });
});

describe("resume after a usage limit: loop guard", () => {
  it("the resumed turn stopped again with the same reset time arms nothing", async () => {
    const h = makeHarness();
    const info = await spawn(h);
    const reset = h.clock.now() + HOUR;
    await limitedTurn(h, info.id, reset);
    await toResume(h, reset);
    await waitUntil(
      () => resumesSent(h) === 1 && stateOf(h, info.id) === "thinking",
      "resumed turn running",
    );
    const s = h.fake.sessionForAgent(info.id)!;
    s.push({ kind: "usage_limit_stop", resetsAtMs: reset });
    s.completeTurn();
    await waitUntil(
      () => stateOf(h, info.id) === "waiting_for_response",
      "at rest",
    );
    expect(persistedAt(info.id)).toBeUndefined();
    expect(h.clock.pending()).toEqual([]);
  });

  it("the resumed turn stopped again by a later reset arms from that reset", async () => {
    const h = makeHarness();
    const info = await spawn(h);
    const reset = h.clock.now() + HOUR;
    await limitedTurn(h, info.id, reset);
    await toResume(h, reset);
    await waitUntil(
      () => resumesSent(h) === 1 && stateOf(h, info.id) === "thinking",
      "resumed turn running",
    );
    const weekly = h.clock.now() + 3 * 24 * HOUR;
    const s = h.fake.sessionForAgent(info.id)!;
    s.push({ kind: "usage_limit_stop", resetsAtMs: weekly });
    s.completeTurn();
    await waitUntil(
      () => persistedAt(info.id) === weekly + LIMIT_RESUME_DELAY_MS,
      "re-armed",
    );
  });

  it("a weekly reset waits through chained timers and fires once", async () => {
    const h = makeHarness();
    const info = await spawn(h);
    const reset = h.clock.now() + 7 * 24 * HOUR;
    await limitedTurn(h, info.id, reset);
    expect(h.clock.pending()).toEqual([LIMIT_RESUME_MAX_WAIT_MS]);
    await h.clock.advance(LIMIT_RESUME_MAX_WAIT_MS);
    await settle();
    expect(resumesSent(h)).toBe(0);
    expect(h.clock.pending()).toEqual([LIMIT_RESUME_MAX_WAIT_MS]);
    await toResume(h, reset);
    await waitUntil(() => resumesSent(h) === 1, "resume sent");
    await settle();
    expect(resumesSent(h)).toBe(1);
  });
});

describe("resume after a usage limit: when it is dropped", () => {
  it("the agent works again before the reset", async () => {
    const h = makeHarness();
    const info = await spawn(h);
    const reset = h.clock.now() + HOUR;
    const s = await limitedTurn(h, info.id, reset);
    void h.mgr.sendMessage(info.id, "a member asks again");
    await waitUntil(() => stateOf(h, info.id) === "thinking", "member turn");
    expect(persistedAt(info.id)).toBeUndefined();
    s.completeTurn({ text: "done" });
    await waitUntil(
      () => stateOf(h, info.id) === "waiting_for_response",
      "at rest",
    );
    await toResume(h, reset);
    expect(resumesSent(h)).toBe(0);
  });

  // Task bffe3153: a turn the engine starts on its own (Claude, when
  // background work ends) shows busy, but it does not continue the stopped
  // work, so it keeps the resume.
  it("a turn the engine runs on its own does not drop it", async () => {
    const h = makeHarness([], { engineTurns: true });
    const info = await spawn(h);
    const reset = h.clock.now() + HOUR;
    const s = await limitedTurn(h, info.id, reset);
    expect(persistedAt(info.id)).toBe(reset + LIMIT_RESUME_DELAY_MS);
    s.push({ kind: "assistant_text", text: "The render finished." });
    await waitUntil(() => stateOf(h, info.id) === "thinking", "engine turn");
    expect(persistedAt(info.id)).toBe(reset + LIMIT_RESUME_DELAY_MS);
    s.push({ kind: "turn_completed", status: "completed" });
    await waitUntil(
      () => stateOf(h, info.id) === "waiting_for_response",
      "at rest",
    );
    await toResume(h, reset);
    await waitUntil(() => resumesSent(h) === 1, "resume sent");
  });

  // Task 2b42971b: the switch is the office's. Turning it off drops every
  // pending resume, of every agent, and they stay dropped when it goes on
  // again.
  it("the office switch goes off: every agent's pending resume is dropped", async () => {
    const h = makeHarness();
    const a = await spawn(h);
    const b = await spawn(h, "codex", "Second");
    const reset = h.clock.now() + HOUR;
    await limitedTurn(h, a.id, reset);
    await limitedTurn(h, b.id, reset, "codex");
    // The enabling condition: both are armed.
    expect([persistedAt(a.id), persistedAt(b.id)]).toEqual([
      reset + LIMIT_RESUME_DELAY_MS,
      reset + LIMIT_RESUME_DELAY_MS,
    ]);
    expect(h.clock.pending()).toHaveLength(2);
    saveLimitResume(false);
    h.mgr.dropAllLimitResumes();
    expect([persistedAt(a.id), persistedAt(b.id)]).toEqual([
      undefined,
      undefined,
    ]);
    expect(h.clock.pending()).toEqual([]);
    // Dropped, not skipped: the switch back on before the reset brings
    // nothing back.
    saveLimitResume(true);
    await toResume(h, reset);
    expect(resumesSent(h)).toBe(0);
  });

  it("the office switch is off when the resume is due: no resume, and it is dropped", async () => {
    const h = makeHarness();
    const info = await spawn(h);
    const reset = h.clock.now() + HOUR;
    await limitedTurn(h, info.id, reset);
    expect(persistedAt(info.id)).toBe(reset + LIMIT_RESUME_DELAY_MS);
    // Off with no drop (the file changed under the office): the fire checks.
    saveLimitResume(false);
    await toResume(h, reset);
    expect(resumesSent(h)).toBe(0);
    expect(persistedAt(info.id)).toBeUndefined();
    expect(queueOf(h, info.id)).toEqual([]);
  });

  it("the agent is killed", async () => {
    const h = makeHarness();
    const info = await spawn(h);
    const reset = h.clock.now() + HOUR;
    await limitedTurn(h, info.id, reset);
    await h.mgr.kill(info.id);
    expect(h.clock.pending()).toEqual([]);
    await toResume(h, reset);
    expect(resumesSent(h)).toBe(0);
  });

  it("the conversation is cleared", async () => {
    const h = makeHarness();
    const info = await spawn(h);
    const reset = h.clock.now() + HOUR;
    await limitedTurn(h, info.id, reset);
    await h.mgr.newConversation(info.id);
    expect(persistedAt(info.id)).toBeUndefined();
    await toResume(h, reset);
    expect(resumesSent(h)).toBe(0);
  });

  it("a conversation change runs when it is due: no resume reaches the new conversation", async () => {
    const h = makeHarness();
    const info = await spawn(h);
    const reset = h.clock.now() + HOUR;
    await limitedTurn(h, info.id, reset);
    const release = h.mgr._testHoldQueue(info.id);
    await toResume(h, reset);
    await h.mgr.newConversation(info.id);
    expect(persistedAt(info.id)).toBeUndefined();
    release();
    await h.clock.advance(10 * HOUR);
    await settle();
    expect(resumesSent(h)).toBe(0);
    expect(queueOf(h, info.id)).toEqual([]);
  });

  it("a flush already under way at fire time: no second turn", async () => {
    // The automatic handoff makes a flush wait for the turn's context
    // sample; this sample answers only when the test lets it.
    const sample: { release: (() => void) | null } = { release: null };
    const h = makeHarness([], {
      session: {
        contextUsage: () =>
          new Promise((res) => {
            sample.release = () => res(null);
          }),
      },
      sampleWaitMs: 10_000,
    });
    const info = await spawn(h);
    await h.mgr.editAgent(info.id, { autoHandoff: true });
    const reset = h.clock.now() + HOUR;
    const s = await limitedTurn(h, info.id, reset);
    // Another agent's message starts a flush, which waits for the sample.
    expect(
      h.mgr.enqueueMessage(info.id, { sender: OTHER, text: "a note" }).ok,
    ).toBe(true);
    await settle();
    expect(stateOf(h, info.id)).toBe("waiting_for_response");
    // Still armed while the flush is parked.
    expect(persistedAt(info.id)).toBe(reset + LIMIT_RESUME_DELAY_MS);
    await toResume(h, reset);
    // The fire ran and skipped.
    expect(persistedAt(info.id)).toBeUndefined();
    expect(queueOf(h, info.id).map((m) => m.text)).toEqual(["a note"]);
    sample.release?.();
    await waitUntil(
      () =>
        stateOf(h, info.id) === "thinking" &&
        texts(s).some((t) => t.includes("a note")),
      "the note's turn running",
    );
    s.completeTurn({ text: "done" });
    await waitUntil(
      () => stateOf(h, info.id) === "waiting_for_response",
      "at rest",
    );
    await settle();
    expect(resumesSent(h)).toBe(0);
    expect(queueOf(h, info.id)).toEqual([]);
  });

  it("the agent works again, on a message typed over a picker that was open when it was due", async () => {
    const h = makeHarness();
    const info = await spawn(h);
    const reset = h.clock.now() + HOUR;
    const s = await limitedTurn(h, info.id, reset);
    await openEffortPicker(h, info.id);
    await toResume(h, reset);
    void h.mgr.sendMessage(info.id, "do this instead");
    await waitUntil(
      () =>
        stateOf(h, info.id) === "thinking" &&
        texts(s).some((t) => t.includes("do this instead")),
      "the message's turn running",
    );
    s.completeTurn({ text: "done" });
    await waitUntil(
      () => stateOf(h, info.id) === "waiting_for_response",
      "at rest",
    );
    await h.clock.advance(10 * HOUR);
    await settle();
    expect(resumesSent(h)).toBe(0);
  });

  it("the office switch off at the stop arms nothing", async () => {
    const h = makeHarness();
    const info = await spawn(h);
    saveLimitResume(false);
    const reset = h.clock.now() + HOUR;
    await limitedTurn(h, info.id, reset);
    expect(persistedAt(info.id)).toBeUndefined();
    expect(h.clock.pending()).toEqual([]);
    await toResume(h, reset);
    expect(resumesSent(h)).toBe(0);
  });

  it("an engine with no resume arms nothing", async () => {
    const h = makeHarness([], { capabilities: { limitResume: false } });
    const info = await spawn(h, "opencode");
    // The enabling condition: the office switch is on.
    expect(loadLimitResume()).toBe(true);
    const reset = h.clock.now() + HOUR;
    await limitedTurn(h, info.id, reset);
    expect(persistedAt(info.id)).toBeUndefined();
    expect(h.clock.pending()).toEqual([]);
  });

  it("an errored agent whose conversation cannot resume: no resume goes to a fresh session, and nothing re-arms", async () => {
    // Task 5d8e6cd4: the send no longer answers 409; the session is dropped.
    // The resume continues a conversation that does not exist, so it is not
    // sent to the fresh one (as a resume is not sent again after a drop).
    const h = makeHarness();
    const info = await spawn(h, "codex");
    const reset = h.clock.now() + HOUR;
    const s = await limitedTurn(h, info.id, reset, "codex");
    h.fake.setStoredSessionState(s.sessionId, "missing");
    expect(persistedAt(info.id)).toBe(reset + LIMIT_RESUME_DELAY_MS);
    await toResume(h, reset);
    // The fire ran (it clears the stored time).
    expect(persistedAt(info.id)).toBeUndefined();
    await settle();
    expect(queueOf(h, info.id)).toEqual([]);
    expect(resumesSent(h)).toBe(0);
    expect(h.clock.pending()).toEqual([]);
  });
});

async function openEffortPicker(h: Harness, id: string) {
  void h.mgr.sendMessage(id, "/effort");
  await waitUntil(
    () => h.mgr.getAgent(id)?.pendingPrompt === "effort",
    "picker open",
  );
}

// Task ced5bfd3: what waits in front of a due resume delays it, and does not
// end it.
describe("resume after a usage limit: due while the agent cannot take it", () => {
  it("a handoff that an edit armed during the wait: the brief turn runs, and the fresh session gets the resume after the brief", async () => {
    const BRIEF = "BRIEF-TEXT: finish step 4.";
    const isBriefPrompt = (t: string) =>
      t.includes("[automatic handoff: your context is at");
    const h = makeHarness([], {
      session: {
        contextUsage: async () => ({
          model: "fake-model",
          totalTokens: 200_000,
          maxTokens: 1_000_000,
          percentage: 20,
        }),
        onSend: (text, _a, s) => {
          if (isBriefPrompt(text))
            setTimeout(() => s.completeTurn({ text: BRIEF }), 0);
        },
      },
    });
    const info = await spawn(h);
    const reset = h.clock.now() + HOUR;
    const s = await limitedTurn(h, info.id, reset);
    await waitUntil(
      () => h.mgr.getAgent(info.id)?.contextUsage?.totalTokens === 200_000,
      "the turn's sample is in",
    );
    await h.mgr.editAgent(info.id, { autoHandoffTokens: 150_000 });
    await settle();
    // The enabling state: nothing ran, and the resume is pending.
    expect(texts(s).some(isBriefPrompt)).toBe(false);
    expect(persistedAt(info.id)).toBe(reset + LIMIT_RESUME_DELAY_MS);

    await toResume(h, reset);
    await waitUntil(() => resumesSent(h) === 1, "resume sent");
    expect(texts(s).filter(isBriefPrompt)).toHaveLength(1);
    const fresh = h.fake.sessionForAgent(info.id)!;
    expect(fresh).not.toBe(s);
    const first = texts(fresh)[0];
    expect(first).toContain(BRIEF);
    expect(first.indexOf(LIMIT_RESUME_TEXT)).toBeGreaterThan(
      first.indexOf(BRIEF),
    );
  });

  // Each holds the agent at the due time; the return ends it, and leaves the
  // agent idle in the same conversation.
  type Hold = (
    h: Harness,
    id: string,
    s: FakeSession,
  ) => Promise<() => unknown>;
  const holds: [string, Hold][] = [
    [
      "a member's picker",
      async (h, id) => {
        await openEffortPicker(h, id);
        return () => h.mgr.sendMessage(id, "1");
      },
    ],
    [
      "a conversation change that does not happen",
      async (h, id) => h.mgr._testHoldQueue(id),
    ],
    [
      "a turn the engine runs on its own",
      async (h, id, s) => {
        s.push({ kind: "assistant_text", text: "The render finished." });
        await waitUntil(() => stateOf(h, id) === "thinking", "engine turn");
        return () => s.push({ kind: "turn_completed", status: "completed" });
      },
    ],
  ];
  for (const [name, hold] of holds) {
    it(`${name}: the resume goes out after it, once`, async () => {
      const h = makeHarness([], { engineTurns: true });
      const info = await spawn(h);
      const reset = h.clock.now() + HOUR;
      const s = await limitedTurn(h, info.id, reset);
      const conversation = h.mgr.getCurrentSessionId(info.id);
      const end = await hold(h, info.id, s);
      await toResume(h, reset);
      expect(resumesSent(h)).toBe(0);
      // Still pending, also for a restart.
      expect(persistedAt(info.id)).toBe(reset + LIMIT_RESUME_DELAY_MS);
      await end();
      await waitUntil(
        () => stateOf(h, info.id) === "waiting_for_response",
        "at rest",
      );
      await h.clock.advance(CONTINUE_RETRY_MS);
      await waitUntil(() => resumesSent(h) === 1, "resume sent");
      expect(h.mgr.getCurrentSessionId(info.id)).toBe(conversation);
      expect(persistedAt(info.id)).toBeUndefined();
      h.fake.sessionForAgent(info.id)!.completeTurn({ text: "done" });
      await waitUntil(
        () => stateOf(h, info.id) === "waiting_for_response",
        "at rest after the resume",
      );
      await h.clock.advance(10 * HOUR);
      await settle();
      expect(resumesSent(h)).toBe(1);
    });
  }
});

// A message that continues a conversation: the resume after a usage limit,
// the wake after a restart, the continue on the office sign-in. It is in the
// queue at a conversation change when the change comes before its flush. A
// handoff moves the conversation's work, so the message goes with it.
describe("a queued continue at a conversation change", () => {
  const continues = [
    ["limitResume", LIMIT_RESUME_TEXT],
    ["restartWake", RESTART_WAKE_TEXT],
    ["fallbackContinue", FALLBACK_CONTINUE_TEXT],
  ] as const;
  // A member turn runs, with the continue and a note queued behind it.
  async function queued(mark: (typeof continues)[number][0], text: string) {
    const h = makeHarness();
    const info = await spawn(h);
    void h.mgr.sendMessage(info.id, "work");
    await waitUntil(() => stateOf(h, info.id) === "thinking", "member turn");
    const old = h.fake.sessionForAgent(info.id)!;
    const self = { ...OTHER, agentId: info.id, agentName: info.name };
    expect(
      h.mgr.enqueueMessage(info.id, { sender: self, text, [mark]: true }).ok,
    ).toBe(true);
    expect(
      h.mgr.enqueueMessage(info.id, { sender: OTHER, text: "carried note" }).ok,
    ).toBe(true);
    expect(queueOf(h, info.id)).toHaveLength(2);
    const inFresh = async (needle: string) => {
      await waitUntil(() => {
        const cur = h.fake.sessionForAgent(info.id);
        return (
          !!cur && cur !== old && texts(cur).some((t) => t.includes(needle))
        );
      }, `"${needle}" in the new conversation`);
      await settle();
      return texts(h.fake.sessionForAgent(info.id)).join("\n");
    };
    return { h, id: info.id, inFresh };
  }

  for (const [mark, text] of continues) {
    it(`${mark}: a new conversation does not get it`, async () => {
      const { h, id, inFresh } = await queued(mark, text);
      await h.mgr.newConversation(id);
      expect(await inFresh("carried note")).not.toContain(text);
      expect(queueOf(h, id)).toEqual([]);
    });

    // Typed over a picker, a message goes past the queue. It takes the place
    // of the continue, and of nothing else that waits. A skill has its own
    // path past the queue.
    for (const [what, typed] of [
      ["a message", "do this instead"],
      ["a skill", "/loose-ends"],
    ] as const) {
      it(`${mark}: ${what} typed over a picker starts the agent, and the continue does not come after it`, async () => {
        const h = makeHarness();
        const info = await spawn(h);
        const self = { ...OTHER, agentId: info.id, agentName: info.name };
        await openEffortPicker(h, info.id);
        expect(
          h.mgr.enqueueMessage(info.id, { sender: self, text, [mark]: true })
            .ok,
        ).toBe(true);
        expect(
          h.mgr.enqueueMessage(info.id, { sender: OTHER, text: "waiting note" })
            .ok,
        ).toBe(true);
        expect(queueOf(h, info.id)).toHaveLength(2);
        void h.mgr.sendMessage(info.id, typed);
        const sent = () => texts(h.fake.sessionForAgent(info.id));
        const got = (needle: string) => sent().some((t) => t.includes(needle));
        await waitUntil(
          () => stateOf(h, info.id) === "thinking" && sent().length === 1,
          "the typed turn running",
        );
        // The enabling state: it went past the queue.
        expect(got("waiting note")).toBe(false);
        h.fake.sessionForAgent(info.id)!.completeTurn({ text: "done" });
        await waitUntil(() => got("waiting note"), "the note goes out");
        await settle();
        expect(got(text)).toBe(false);
        expect(queueOf(h, info.id)).toEqual([]);
      });
    }

    it(`${mark}: the fresh session of a handoff gets it, after the brief`, async () => {
      const { h, id, inFresh } = await queued(mark, text);
      expect(await h.mgr.handoff(id, "the brief")).toMatchObject({ ok: true });
      const got = await inFresh("carried note");
      expect(got).toContain("the brief");
      expect(got.indexOf(text)).toBeGreaterThan(got.indexOf("the brief"));
    });
  }
});

// Task bffcd461: the clear of a resume that went out is saved again when its
// save failed, also when nothing else saves agents.json; a restart before
// that is covered by the resume's queue key (the restart test below).
describe("resume after a usage limit: a failed save of its clear", () => {
  it("is saved again soon after the disk works", async () => {
    const h = makeHarness();
    const info = await spawn(h);
    const reset = h.clock.now() + HOUR;
    await limitedTurn(h, info.id, reset);
    const dueAt = reset + LIMIT_RESUME_DELAY_MS;
    const tmp = join(STATE_ROOT, "agents.json.tmp");
    mkdirSync(tmp, { recursive: true });
    try {
      await toResume(h, reset);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
    // The enabling condition: the resume went out, and nothing has saved
    // the file since.
    expect([resumesSent(h), persistedAt(info.id)]).toEqual([1, dueAt]);
    await h.clock.advance(60_000);
    await settle();
    expect(persistedAt(info.id)).toBeUndefined();
  });
});

describe("resume after a usage limit: restart", () => {
  // A restored Claude agent wakes by resuming its session, which the resume
  // preflight looks for on disk: point CLAUDE_CONFIG_DIR at a temp home and
  // put the session file there.
  const claudeHome = () => join(STATE_ROOT, "claude-home-limit-resume");
  function seedClaudeSession(sessionId: string): void {
    setTestManagedOfficeEnv({ CLAUDE_CONFIG_DIR: claudeHome() });
    const dir = claudeProjectDir(STATE_ROOT, {
      CLAUDE_CONFIG_DIR: claudeHome(),
    });
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${sessionId}.jsonl`), "");
  }

  const persisted = (
    id: string,
    over: {
      lastSessionId: string | null;
      limitResumeAt?: number;
      // An older server's per-agent switch (task 2b42971b drops it).
      limitResume?: boolean;
    },
  ) => ({
    id,
    name: id,
    desk: 0,
    cwd: STATE_ROOT,
    outfit: {
      hat: "none" as const,
      color: "#ffffff",
      hair: "#000000",
      hairStyle: "short" as const,
      skin: "#ffffff",
      beard: "none" as const,
      accessory: null,
    },
    permissionMode: "default" as const,
    modelFamily: "opus",
    agentType: "claude" as const,
    topic: null,
    customInstructions: null,
    userId: null,
    username: null,
    ...over,
  });

  it("a resume due during downtime fires shortly after boot, in the restored conversation", async () => {
    seedClaudeSession("s-old");
    const dueAt = Date.now() - HOUR;
    const h = makeHarness([
      {
        id: "room-a",
        name: "room-a",
        prompt: null,
        agents: [
          persisted("stopped", {
            lastSessionId: "s-old",
            limitResumeAt: dueAt,
          }),
        ],
      },
    ]);
    await h.mgr.restoreAgents();
    expect(h.clock.pending()).toEqual([LIMIT_RESUME_BOOT_DELAY_MS]);
    expect(persistedAt("stopped")).toBe(dueAt);
    await h.clock.advance(LIMIT_RESUME_BOOT_DELAY_MS);
    await waitUntil(() => resumesSent(h) === 1, "resume sent after boot");
    const s = h.fake.sessionForAgent("stopped")!;
    expect(s.isResume).toBe(true);
    expect(s.sessionId).toBe("s-old");
    expect(persistedAt("stopped")).toBeUndefined();
  });

  // Task 2b42971b: the switch is the office's; a stored per-agent off is
  // dropped at load and not written again.
  it("an agent stored with the old per-agent switch off resumes, and the switch is not written again", async () => {
    seedClaudeSession("s-old");
    const dueAt = Date.now() - HOUR;
    const h = makeHarness([
      {
        id: "room-a",
        name: "room-a",
        prompt: null,
        agents: [
          persisted("was-off", {
            lastSessionId: "s-old",
            limitResumeAt: dueAt,
            limitResume: false,
          }),
        ],
      },
    ]);
    await h.mgr.restoreAgents();
    expect(h.clock.pending()).toEqual([LIMIT_RESUME_BOOT_DELAY_MS]);
    const stored = () =>
      loadAgents()
        .flatMap((r) => r.agents)
        .find((a) => a.id === "was-off");
    expect(stored()?.limitResumeAt).toBe(dueAt);
    expect(stored()).not.toHaveProperty("limitResume");
    await h.clock.advance(LIMIT_RESUME_BOOT_DELAY_MS);
    await waitUntil(() => resumesSent(h) === 1, "resume sent after boot");
  });

  it("with the office switch off, a boot restores no pending resume and keeps none, also when the switch goes on again", async () => {
    seedClaudeSession("s-old");
    saveLimitResume(false);
    const dueAt = Date.now() - HOUR;
    const h = makeHarness([
      {
        id: "room-a",
        name: "room-a",
        prompt: null,
        agents: [
          persisted("stopped", {
            lastSessionId: "s-old",
            limitResumeAt: dueAt,
          }),
        ],
      },
    ]);
    await h.mgr.restoreAgents();
    expect(h.clock.pending()).toEqual([]);
    expect(persistedAt("stopped")).toBeUndefined();
    // A later boot with the switch on again finds nothing to restore.
    saveLimitResume(true);
    const next = makeHarness(loadAgents());
    await next.mgr.restoreAgents();
    expect(next.clock.pending()).toEqual([]);
    expect(persistedAt("stopped")).toBeUndefined();
  });

  // Task bffcd461: the resume goes to the queue under the key
  // limit-resume:<agent id>:<due time>, which message-queues.json keeps for
  // 24 h. A failed save of its clear (a crash before the save leaves the same
  // file) keeps limitResumeAt in agents.json; the boot fires it again, and
  // the queue drops that copy.
  it("a resume whose clear was not saved is not sent again after a restart", async () => {
    const h = makeHarness();
    const info = await spawn(h);
    const reset = h.clock.now() + HOUR;
    await limitedTurn(h, info.id, reset);
    const dueAt = reset + LIMIT_RESUME_DELAY_MS;
    const tmp = join(STATE_ROOT, "agents.json.tmp");
    mkdirSync(tmp, { recursive: true });
    let h2: Harness;
    try {
      await toResume(h, reset);
      // The enabling condition: the resume went out, and the file kept it.
      expect([resumesSent(h), persistedAt(info.id)]).toEqual([1, dueAt]);
      h.mgr.stop();
      const sessionId = loadAgents()
        .flatMap((r) => r.agents)
        .find((a) => a.id === info.id)?.lastSessionId;
      if (!sessionId) throw new Error("no stored conversation");
      seedClaudeSession(sessionId);
      h2 = makeHarness(loadAgents());
      await h2.mgr.restoreAgents();
      // Armed again from the file (h2's clock starts at the real time, so
      // the due time is still ahead of it).
      const armed = h2.clock.pending();
      expect(armed).toHaveLength(1);
      await h2.clock.advance(armed[0]);
      await settle();
      expect({
        resumes: resumesSent(h2),
        queued: queueOf(h2, info.id).length,
      }).toEqual({ resumes: 0, queued: 0 });
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
    // The dropped copy is cleared on disk once the disk works.
    await h2.clock.advance(60_000);
    await settle();
    expect(persistedAt(info.id)).toBeUndefined();
  });

  it("a pending resume with no conversation to continue is not restored", async () => {
    const h = makeHarness([
      {
        id: "room-a",
        name: "room-a",
        prompt: null,
        agents: [
          persisted("blank", {
            lastSessionId: null,
            limitResumeAt: Date.now() + HOUR,
          }),
        ],
      },
    ]);
    await h.mgr.restoreAgents();
    expect(h.clock.pending()).toEqual([]);
    expect(persistedAt("blank")).toBeUndefined();
  });
});

// Later files in the same bun process: none of this file's members or their
// files on disk (task 3a93528c).
afterAll(() => resetStateRoot(STATE_ROOT));
