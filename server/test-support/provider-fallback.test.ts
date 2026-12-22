// Fallback to the office sign-in when a member's own sign-in reaches its usage
// limit (server/provider-fallback.ts, task 2008c993). Seam: the DI manager
// (createAgentManager + FakeBackend) with an injected clock, fallback store and
// office account, as in server/test-support/limit-resume.test.ts. The member
// "Alice" has her own Claude and Codex sign-in (the personal provider homes);
// the office's are folders under the state root. A conversation's account is
// the CLAUDE_CONFIG_DIR / CODEX_HOME / OPENCODE_API_KEY its session started
// with, and its files are real files that the move copies. The store's own
// rules are in server/provider-fallback.test.ts and the file move in
// server/session-account-move.test.ts.

import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  spyOn,
} from "bun:test";
import { recordGoneSender } from "./gone-sender.ts";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "fs";
import { dirname, join } from "path";
import { STATE_ROOT } from "../config.ts";
import { claudeProjectDir } from "../cwd-utils.ts";
import { setPersonalProviderActiveProvider } from "../env-loader.ts";
import { createAgentManager, type LimitResumeClock } from "../agent-manager.ts";
import { OfficeState } from "../../shared/office-state.ts";
import { english } from "../i18n.ts";
import {
  getSessionClaudeConfigDir,
  loadAgents,
  loadMessageQueuesRaw,
  saveLimitResume,
} from "../persistence.ts";
import { personalProviderHome } from "../provider-homes.ts";
import {
  removeProviderApiKey,
  saveProviderApiKey,
} from "../provider-api-keys.ts";
import { createMember, getUserByName } from "../users.ts";
import { removeManagedUserEnv, writeManagedUserEnv } from "../user-env.ts";
import {
  createMemberUsageCap,
  setMemberUsageCapForTests,
} from "../member-usage-cap.ts";
import { WEEK_MS } from "../office-usage.ts";
import {
  createProviderFallback,
  FALLBACK_CONTINUE_TEXT,
  OPENCODE_FALLBACK_RETRY_MS,
  SIGN_IN_NOTICE_TEXT,
  type FallbackAccount,
  type FallbackFamily,
  type FallbackProvider,
  type ProviderFallback,
} from "../provider-fallback.ts";
import { LIMIT_RESUME_DELAY_MS, LIMIT_RESUME_TEXT } from "../limit-resume.ts";
import { buildSummaryPrompt } from "../session-summary.ts";
import { isClaudeCodeAuthenticated } from "../backends/claude-install-check.ts";
import { isCodexAuthenticated } from "../backends/codex/native-bin.ts";
import { OpenCodeFreeLimitError } from "../backends/opencode/errors.ts";
import { getBackend } from "../backends/index.ts";
import {
  clearTestManagedOfficeEnv,
  setTestManagedOfficeEnv,
} from "./managed-office-env.ts";
import { resetStateRoot } from "./temp-state.ts";
import { isolateMember, type IsolatedMember } from "./member-host-fixture.ts";
import { type OfficeAuth, type OfficeLoginSync } from "../office-login-sync.ts";
import { effectiveProviderDirectory } from "../provider-folders.ts";
import {
  FakeBackend,
  type FakeBackendConfig,
  type FakeSession,
} from "./fake-backend.ts";
import type { SubscriptionUsageResult } from "../backends/types.ts";
import type { EventHandler } from "../internal-types.ts";
import type { SignIn } from "../../shared/contract-shapes.ts";
import {
  DEFAULT_AGENT_CAPABILITIES,
  type AgentCapabilities,
  type AgentInfo,
  type ReportedBackgroundTask,
  type LogEntry,
  type RoomWire,
} from "../../shared/types.ts";

type Engine = "claude" | "codex";
const HOUR = 60 * 60 * 1000;
const rooms: RoomWire[] = [
  { id: "room-a", name: "room-a", prompt: null, canCloseWhenEmpty: false },
];
const OTHER = {
  kind: "agent" as const,
  agentId: "agent-other",
  agentName: "Other",
  roomName: "room-a",
};

// A test reads Alice in beforeEach and again in afterEach.
function aliceId(): string {
  const known = getUserByName("Alice");
  if (known) return known.id;
  const created = createMember("Alice", { role: "member" });
  if (!created.ok) throw new Error(created.error);
  return created.user.id;
}

// Which own sign-ins Alice has (provider-account-state.json, injected).
const personal = { claude: true, codex: true };
let restorePersonal: ReturnType<typeof setPersonalProviderActiveProvider>;

beforeEach(() => {
  resetStateRoot(STATE_ROOT);
  recordGoneSender("agent-other");
  personal.claude = true;
  personal.codex = true;
  const alice = aliceId();
  restorePersonal = setPersonalProviderActiveProvider(
    (userId, provider) => userId === alice && personal[provider] === true,
  );
});

const activeFakes: FakeBackend[] = [];
afterEach(() => {
  for (const f of activeFakes) f.sessions.forEach((s) => s.close());
  activeFakes.length = 0;
  setPersonalProviderActiveProvider(restorePersonal);
  setMemberUsageCapForTests(null);
  removeManagedUserEnv(aliceId());
  clearTestManagedOfficeEnv();
});

// Later files in the same bun process: no Alice of ours and none of her
// files (a member with office files makes go-on plan a move).
afterAll(() => resetStateRoot(STATE_ROOT));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitUntil(pred: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 3000;
  for (;;) {
    if (pred()) return;
    if (Date.now() > deadline) throw new Error(`waitUntil timed out: ${label}`);
    await sleep(10);
  }
}
// Long enough for a flush that is not supposed to happen to have happened.
const settle = () => sleep(100);

// The resume timers' clock, which the fallback store reads too. advance()
// runs every timer due by the new time, in order.
function fakeClock() {
  let now = Date.now();
  const timers: { at: number; fn: () => void; done: boolean }[] = [];
  const clock: LimitResumeClock & {
    advance(ms: number): Promise<void>;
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

// The office's sign-ins, as fallbackOfficeAccount reports them.
const officeDir = (engine: Engine) => join(STATE_ROOT, `office-${engine}`);
const OFFICE_KEY = "office-opencode-key";
const MEMBER_KEY = "member-opencode-key";

interface Office {
  clock: ReturnType<typeof fakeClock>;
  store: ProviderFallback;
  accounts: Partial<Record<FallbackProvider, FallbackAccount | null>>;
}

function makeOffice(): Office {
  const clock = fakeClock();
  let enabled = true;
  let state: unknown;
  const store = createProviderFallback({
    load: () => enabled,
    save: (next) => {
      enabled = next;
    },
    loadState: () => state,
    saveState: (next) => {
      state = JSON.parse(JSON.stringify(next));
    },
    now: () => clock.now(),
  });
  return {
    clock,
    store,
    accounts: {
      claude: { dir: officeDir("claude") },
      codex: { dir: officeDir("codex") },
      opencode: { apiKey: OFFICE_KEY },
    },
  };
}

interface Harness {
  mgr: ReturnType<typeof createAgentManager>;
  fake: FakeBackend;
  office: Office;
  logs: LogEntry[];
  // Each agent_updated that carries signIn, in order.
  signIns: { agentId: string; signIn: SignIn | undefined }[];
}

function makeHarness(
  office: Office = makeOffice(),
  initialRooms: Parameters<typeof createAgentManager>[0]["initialRooms"] = [],
  opts: {
    // The office sign-in as the office has it, not injected.
    realOffice?: boolean;
    capabilities?: Partial<AgentCapabilities>;
    oneShot?: FakeBackendConfig["oneShot"];
    // Every session's allowance reading, as the backend reports it.
    subscriptionUsage?: () => Promise<SubscriptionUsageResult>;
    // The office sign-in in isolated members' own space.
    officeLoginSync?: OfficeLoginSync;
  } = {},
): Harness {
  const fake = new FakeBackend({
    newSessionId: () => crypto.randomUUID(),
    capabilities: { ...DEFAULT_AGENT_CAPABILITIES, ...opts.capabilities },
    ...(opts.oneShot !== undefined ? { oneShot: opts.oneShot } : {}),
    ...(opts.subscriptionUsage
      ? { session: { subscriptionUsage: opts.subscriptionUsage } }
      : {}),
  });
  const logs: LogEntry[] = [];
  const signIns: Harness["signIns"] = [];
  const sink: EventHandler = (e) => {
    const ev = e as {
      type?: string;
      entry?: LogEntry;
      agentId?: string;
      changes?: Partial<AgentInfo>;
    };
    if (ev.type === "log_entry" && ev.entry) logs.push(ev.entry);
    if (ev.type === "agent_updated" && ev.changes && "signIn" in ev.changes)
      signIns.push({ agentId: ev.agentId!, signIn: ev.changes.signIn });
  };
  const mgr = createAgentManager({
    resolveBackend: () => fake,
    officeState: new OfficeState({ rooms }),
    initialRooms,
    eventSink: sink,
    limitResumeClock: office.clock,
    // An older manager's restart-wake timers must not touch this one's
    // record (turns-in-flight.json).
    restartWakeClock: office.clock,
    providerFallback: office.store,
    ...(opts.officeLoginSync ? { officeLoginSync: opts.officeLoginSync } : {}),
    ...(opts.realOffice
      ? {}
      : {
          fallbackOfficeAccount: (provider: FallbackProvider) =>
            office.accounts[provider] ?? null,
        }),
  });
  mgr.configureAgentTurnDeps();
  activeFakes.push(fake);
  return { mgr, fake, office, logs, signIns };
}

async function spawn(
  h: Harness,
  agentType: AgentInfo["agentType"] = "claude",
  opts: { name?: string; modelFamily?: string; owner?: "alice" | null } = {},
): Promise<AgentInfo> {
  const owner = opts.owner === undefined ? "alice" : opts.owner;
  const info = await h.mgr.spawn(
    opts.name ?? "Receiver",
    STATE_ROOT,
    "default",
    undefined,
    undefined,
    "room-a",
    undefined,
    opts.modelFamily,
    undefined,
    owner ? "Alice" : undefined,
    agentType,
    undefined,
    owner ? aliceId() : null,
  );
  if (!info) throw new Error("spawn returned null");
  return info;
}

const stateOf = (h: Harness, id: string) => h.mgr.getAgent(id)?.state;
const texts = (s: FakeSession | undefined) =>
  (s?.sent ?? []).map((m) => m.text);
const sessionsOf = (h: Harness, id: string) =>
  h.fake.sessions.filter((s) => s.opts.agentId === id);
const sentTo = (h: Harness, id: string) => sessionsOf(h, id).flatMap(texts);
// The flush sends the continue as its own message, with no prefix.
const isContinue = (t: string) =>
  t.split("\n").includes(FALLBACK_CONTINUE_TEXT);
const continuesTo = (h: Harness, id: string) =>
  sentTo(h, id).filter(isContinue).length;

// The account a session started on.
function accountOf(
  s: FakeSession | undefined,
  engine: FallbackProvider = "claude",
): string | undefined {
  const env = s?.opts.env;
  if (engine === "codex") return env?.CODEX_HOME;
  if (engine === "opencode") return env?.OPENCODE_API_KEY;
  return env?.CLAUDE_CONFIG_DIR;
}
const memberDir = (engine: Engine) => personalProviderHome(aliceId(), engine);

// The session that got `text`.
function sessionWith(
  h: Harness,
  id: string,
  pred: (t: string) => boolean,
): FakeSession | undefined {
  return sessionsOf(h, id).find((s) => texts(s).some(pred));
}

const persisted = (id: string) =>
  loadAgents()
    .flatMap((r) => r.agents)
    .find((a) => a.id === id);

// The agent's log lines with a message of `key`.
function lines(h: Harness, id: string, key: string): LogEntry[] {
  return h.logs.filter(
    (e) =>
      e.agentId === id &&
      Array.isArray(e.message) &&
      e.message.some((p) => typeof p === "object" && p.key === key),
  );
}
const TO_OFFICE = "systemEntries.providerFallback.toOffice";
const BACK = "systemEntries.providerFallback.backToOwn";
const TO_OWN = "systemEntries.providerFallback.toOwn";
const STOPPED = "systemEntries.usageLimit.stopped";
// The bodies of the sign-in blocks in a sent text.
const BLOCK =
  /--- begin isomux: sign-in ---\n([\s\S]*?)\n--- end isomux: sign-in ---/g;
const blocksIn = (t: string) => [...t.matchAll(BLOCK)].map((m) => m[1]);
// The `at` of a toOffice line: the time the agent goes back.
function atOf(entry: LogEntry): number | undefined {
  for (const part of entry.message ?? []) {
    if (typeof part !== "object" || part.key !== TO_OFFICE) continue;
    const at = (part.params as { at?: { time?: number } } | undefined)?.at;
    return at?.time;
  }
  return undefined;
}

// The conversation's file in an account folder: the Claude transcript or the
// Codex rollout, as each engine names it.
function conversationFile(engine: Engine, root: string, sid: string): string {
  if (engine === "claude")
    return join(
      claudeProjectDir(STATE_ROOT, { CLAUDE_CONFIG_DIR: root }),
      `${sid}.jsonl`,
    );
  return join(
    root,
    "sessions",
    "2026",
    "10",
    "26",
    `rollout-2026-10-26T10-00-00-${sid}.jsonl`,
  );
}
function writeConversation(engine: Engine, s: FakeSession): void {
  const path = conversationFile(engine, accountOf(s, engine)!, s.sessionId);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `conversation ${s.sessionId}\n`);
}
const conversationAt = (engine: Engine, root: string, sid: string) => {
  const path = conversationFile(engine, root, sid);
  return existsSync(path) ? readFileSync(path, "utf8") : null;
};

// A member turn, running. Its conversation is on disk (`write`), as the
// engine writes it at the first turn.
async function memberTurn(
  h: Harness,
  id: string,
  text: string,
  engine: Engine = "claude",
  write = true,
): Promise<FakeSession> {
  void h.mgr.sendMessage(id, text, "Alice");
  await waitUntil(
    () =>
      stateOf(h, id) === "thinking" &&
      sentTo(h, id).some((t) => t.endsWith(text)),
    `turn "${text}" running`,
  );
  const s = sessionWith(h, id, (t) => t.endsWith(text))!;
  if (write && engine !== undefined) writeConversation(engine, s);
  return s;
}

// The running turn ends on a usage limit. Codex ends such a turn failed.
function stopTurn(
  s: FakeSession,
  engine: Engine,
  stop: { resetsAtMs?: number; family?: FallbackFamily },
): void {
  s.push({ kind: "usage_limit_stop", ...stop });
  if (engine === "codex")
    s.push({
      kind: "turn_completed",
      status: "failed",
      error: "You've hit your usage limit.",
    });
  else s.completeTurn();
}

async function endTurn(h: Harness, id: string, s: FakeSession): Promise<void> {
  s.completeTurn({ text: "done" });
  await waitUntil(
    () => stateOf(h, id) === "waiting_for_response",
    "turn ended",
  );
}

// A member turn on Alice's own sign-in that a usage limit stops, and the
// continue on the office sign-in, running.
async function toOffice(
  h: Harness,
  id: string,
  engine: Engine,
  resetsAtMs: number,
): Promise<{ before: FakeSession; after: FakeSession }> {
  const before = await memberTurn(h, id, "work", engine);
  stopTurn(before, engine, { resetsAtMs });
  await waitUntil(() => continuesTo(h, id) === 1, "continue sent");
  const after = sessionWith(h, id, isContinue)!;
  await waitUntil(() => stateOf(h, id) === "thinking", "continue running");
  return { before, after };
}

describe("a stop on the member's own sign-in, with the switch on", () => {
  for (const engine of ["claude", "codex"] as const) {
    it(`${engine}: the conversation moves to the office sign-in and continues there, with one line`, async () => {
      const h = makeHarness();
      const info = await spawn(h, engine);
      const reset = h.office.clock.now() + 5 * HOUR;
      const { before, after } = await toOffice(h, info.id, engine, reset);
      const sid = before.sessionId;
      expect(accountOf(before, engine)).toBe(memberDir(engine));

      // The same conversation, resumed on the office sign-in after the old
      // session was closed.
      expect(before.closed).toBe(true);
      expect(after.isResume).toBe(true);
      expect(after.sessionId).toBe(sid);
      expect(accountOf(after, engine)).toBe(officeDir(engine));
      expect(conversationAt(engine, officeDir(engine), sid)).toBe(
        `conversation ${sid}\n`,
      );
      expect(conversationAt(engine, memberDir(engine), sid)).toBeNull();
      if (engine === "claude")
        expect(getSessionClaudeConfigDir(info.id, sid)).toBe(
          officeDir("claude"),
        );

      // The entry, and no wait for the reset.
      expect(h.office.store.entry(aliceId(), engine)?.until).toBe(reset);
      expect(persisted(info.id)?.limitResumeAt).toBeUndefined();
      expect(persisted(info.id)?.officeFallback).toBe(true);

      // The member reads the stop and the switch, not the continue text.
      expect(lines(h, info.id, STOPPED)).toHaveLength(1);
      const switched = lines(h, info.id, TO_OFFICE);
      expect(switched.map((e) => [e.kind, atOf(e)])).toEqual([
        ["system", reset],
      ]);
      expect(lines(h, info.id, BACK)).toEqual([]);
      expect(
        h.logs.some(
          (e) =>
            e.kind === "user_message" &&
            e.content.includes(FALLBACK_CONTINUE_TEXT),
        ),
      ).toBe(false);

      // Only agent sessions change: the member's env for everything else
      // (schedules, terminal, sign-in card) stays on her own sign-in.
      const env = h.mgr.buildEnvForUserId(aliceId());
      expect(
        engine === "claude" ? env?.CLAUDE_CONFIG_DIR : env?.CODEX_HOME,
      ).toBe(memberDir(engine));

      // The continue turn runs to its end on the office sign-in.
      await endTurn(h, info.id, after);
      expect(continuesTo(h, info.id)).toBe(1);
    });
  }

  it("the continue goes through the member usage cap, which counts the office sign-in", async () => {
    const reads = { count: 0 };
    setMemberUsageCapForTests(
      createMemberUsageCap({
        reader: {
          async read() {
            reads.count++;
            // Well ahead of any day's line.
            return {
              kind: "weekly",
              usedPercent: 99,
              resetsAtMs: Date.now() + WEEK_MS / 2,
              observedAtMs: Date.now(),
            };
          },
          invalidate() {},
          close() {},
        },
        officeDir: (provider) => officeDir(provider),
        load: () => true,
        save: () => {},
        loadShare: () => 80,
        saveShare: () => {},
      }),
    );
    const h = makeHarness();
    const info = await spawn(h);
    // Her own sign-in is not the office's: the cap lets her turn run.
    const s = await memberTurn(h, info.id, "work");
    stopTurn(s, "claude", { resetsAtMs: h.office.clock.now() + HOUR });
    await waitUntil(
      () => lines(h, info.id, TO_OFFICE).length === 1,
      "moved to the office",
    );
    await waitUntil(
      () =>
        h.logs.some(
          (e) =>
            e.kind === "error" &&
            (e.message ?? []).some(
              (p) =>
                typeof p === "object" &&
                p.key === "systemEntries.usageCap.pace",
            ),
        ),
      "the cap refused the continue",
    );
    await settle();
    expect(reads.count).toBeGreaterThan(0);
    expect(continuesTo(h, info.id)).toBe(0);
    expect(
      sessionsOf(h, info.id)
        .map((x) => accountOf(x))
        .at(-1),
    ).toBe(officeDir("claude"));
  });

  it("with the office's resume after a limit off: no continue, and the next turn runs on the office sign-in", async () => {
    const h = makeHarness();
    const info = await spawn(h);
    saveLimitResume(false);
    const reset = h.office.clock.now() + HOUR;
    const s = await memberTurn(h, info.id, "work");
    stopTurn(s, "claude", { resetsAtMs: reset });
    await waitUntil(
      () => stateOf(h, info.id) === "waiting_for_response",
      "at rest",
    );
    await settle();
    expect(continuesTo(h, info.id)).toBe(0);
    expect(h.office.store.entry(aliceId(), "claude")?.until).toBe(reset);
    expect(persisted(info.id)?.limitResumeAt).toBeUndefined();

    void h.mgr.sendMessage(info.id, "next", "Alice");
    await waitUntil(
      () => !!sessionWith(h, info.id, (t) => t.endsWith("next")),
      "next turn sent",
    );
    expect(accountOf(sessionWith(h, info.id, (t) => t.endsWith("next")))).toBe(
      officeDir("claude"),
    );
    expect(lines(h, info.id, TO_OFFICE)).toHaveLength(1);
  });

  // The stop belongs to its turn (task 5433c5e1): a turn whose stream fails
  // after the stop ends with no turn_completed, and the next turn's end
  // queues no continue.
  it("a turn that fails after the stop: the next turn's end queues no continue", async () => {
    const h = makeHarness();
    const info = await spawn(h);
    const reset = h.office.clock.now() + HOUR;
    const s = await memberTurn(h, info.id, "work");
    s.push({ kind: "usage_limit_stop", resetsAtMs: reset });
    // The stop took the fallback: the member's entry started.
    await waitUntil(
      () => h.office.store.entry(aliceId(), "claude")?.until === reset,
      "fallback entry",
    );
    s.failStream(new Error("stream died"));
    await waitUntil(() => stateOf(h, info.id) !== "thinking", "turn ended");
    await settle();
    expect(continuesTo(h, info.id)).toBe(0);

    const next = await memberTurn(h, info.id, "next");
    expect(accountOf(next)).toBe(officeDir("claude"));
    next.completeTurn({ text: "done" });
    await waitUntil(
      () =>
        stateOf(h, info.id) === "waiting_for_response" ||
        continuesTo(h, info.id) > 0,
      "next turn ended",
    );
    await settle();
    expect(continuesTo(h, info.id)).toBe(0);
    expect(stateOf(h, info.id)).toBe("waiting_for_response");
  });
});

// What happens today, with nothing to fall back to: the turn waits for the
// reset.
describe("a stop with no fallback", () => {
  const cases: [string, (h: Harness) => void][] = [
    ["the switch is off", (h) => h.office.store.setEnabled(false)],
    [
      "the office has no sign-in",
      (h) => {
        h.office.accounts.claude = null;
      },
    ],
    [
      "the member has no own sign-in",
      () => {
        personal.claude = false;
        setTestManagedOfficeEnv({ CLAUDE_CONFIG_DIR: officeDir("claude") });
      },
    ],
    [
      "a member variable points the agents at another folder",
      () => {
        writeManagedUserEnv(aliceId(), {
          CLAUDE_CONFIG_DIR: join(STATE_ROOT, "alice-own-folder"),
        });
      },
    ],
  ];
  for (const [why, given] of cases) {
    it(`${why}: the agent waits for the reset on the same sign-in`, async () => {
      const h = makeHarness();
      given(h);
      const info = await spawn(h);
      const reset = h.office.clock.now() + HOUR;
      const s = await memberTurn(h, info.id, "work");
      const account = accountOf(s);
      stopTurn(s, "claude", { resetsAtMs: reset });
      await waitUntil(
        () =>
          persisted(info.id)?.limitResumeAt === reset + LIMIT_RESUME_DELAY_MS,
        "resume armed",
      );
      await settle();
      expect(continuesTo(h, info.id)).toBe(0);
      expect(lines(h, info.id, TO_OFFICE)).toEqual([]);
      expect(lines(h, info.id, STOPPED)).toHaveLength(1);
      // The next turn stays in the same session.
      void h.mgr.sendMessage(info.id, "again", "Alice");
      await waitUntil(
        () => texts(s).some((t) => t.endsWith("again")),
        "next turn in the same session",
      );
      expect(sessionsOf(h, info.id).map((x) => accountOf(x))).toEqual([
        account,
      ]);
    });
  }
});

// An isolated member (own OS user, internal-docs/member-os-user-design.md
// 1.6, task 56b68f0f): the office sign-in reaches her as it reaches any
// member, through her member office folder (server/office-login-sync.ts),
// which Isomux keeps signed in with the office's current credential. The
// office's own folder never reaches her agents' env. The properties:
// - the fallback and the default (no sign-in of her own) run there, and her
//   agent reads the office sign-in, as a member without her own OS user;
// - each Claude launch there (session, one-shot) comes after a sync of her
//   file; each Codex launch there carries the office login (officeAuth),
//   after her own auth.json, if any, moved away; her own sign-in gets
//   neither;
// - the member usage cap counts a turn there as the office's;
// - a Claude key the office set wins there as for anyone.
describe("an isolated member: the office sign-in in her own space", () => {
  const AUTH: OfficeAuth = {
    tokens: async () => ({
      accessToken: "office-codex-access",
      chatgptAccountId: "acct-office",
      chatgptPlanType: "plus",
    }),
    refresh: async () => {
      throw new Error("not used");
    },
  };
  // The sync, recording each call with the number of sessions made before
  // it.
  function recordingSync() {
    const calls: { op: string; userId: string; sessions: number }[] = [];
    let harness: Harness | undefined;
    const sessions = () => harness?.fake.sessions.length ?? 0;
    const sync: OfficeLoginSync = {
      syncClaude: async (userId) => {
        calls.push({ op: "claude", userId, sessions: sessions() });
      },
      prepareCodex: async (userId) => {
        calls.push({ op: "codex", userId, sessions: sessions() });
      },
      codexOfficeAuth: () => AUTH,
      start: () => {},
      close: () => {},
    };
    return {
      sync,
      calls,
      attach(h: Harness) {
        harness = h;
      },
      // Whether `engine`'s sync for Alice ran before session `s` was made.
      before(h: Harness, s: FakeSession, engine: Engine): boolean {
        const index = h.fake.sessions.indexOf(s);
        return calls.some(
          (c) =>
            c.op === engine && c.userId === aliceId() && c.sessions <= index,
        );
      },
    };
  }
  function isolatedHarness(opts: Parameters<typeof makeHarness>[2] = {}): {
    h: Harness;
    rec: ReturnType<typeof recordingSync>;
  } {
    const rec = recordingSync();
    const h = makeHarness(undefined, [], {
      ...opts,
      officeLoginSync: rec.sync,
    });
    rec.attach(h);
    return { h, rec };
  }
  // Her default Claude root and Codex home (memberOfficeFolder, whose own
  // test is in server/office-login-sync.test.ts).
  const folder = (iso: IsolatedMember, engine: Engine) =>
    engine === "claude"
      ? join(iso.home, ".claude")
      : join(iso.member.host.agentRoot(), "codex-home");
  // The folder the engine reads in a session's env.
  const effective = (
    env: { [key: string]: string | undefined } | undefined,
    engine: Engine,
  ) => effectiveProviderDirectory(engine, env ?? {});
  const everyEnv = (h: Harness) =>
    h.fake.sessions.flatMap((x) => Object.values(x.opts.env ?? {}));

  for (const engine of ["claude", "codex"] as const) {
    it(`${engine}: a stop on her own sign-in continues on her member office folder, with the conversation moved there`, async () => {
      const iso = await isolateMember(aliceId());
      try {
        const { h, rec } = isolatedHarness();
        const info = await spawn(h, engine);
        const reset = h.office.clock.now() + 5 * HOUR;
        const { before, after } = await toOffice(h, info.id, engine, reset);
        expect({
          // The enabling condition: her turn ran on her own sign-in.
          before: effective(before.opts.env, engine),
          beforeLogin: before.opts.officeAuth,
          after: effective(after.opts.env, engine),
          afterLogin: after.opts.officeAuth === AUTH,
          prepared: rec.before(h, after, engine),
          sameConversation:
            after.sessionId === before.sessionId && after.isResume,
          conversation: conversationAt(
            engine,
            folder(iso, engine),
            before.sessionId,
          ),
          officeFolder: everyEnv(h).includes(officeDir(engine)),
        }).toEqual({
          before: memberDir(engine),
          beforeLogin: undefined,
          after: folder(iso, engine),
          // Claude reads its file; only Codex logs in.
          afterLogin: engine === "codex",
          prepared: true,
          sameConversation: true,
          conversation: `conversation ${before.sessionId}\n`,
          officeFolder: false,
        });
        expect(lines(h, info.id, TO_OFFICE)).toHaveLength(1);
        expect((await h.mgr.getAgentSubscriptionUsage(info.id)).signIn).toBe(
          "office",
        );
      } finally {
        iso.dispose();
      }
    });

    it(`${engine}: with no sign-in of her own, her agents run on her member office folder and read the office sign-in, as a member without her own OS user`, async () => {
      personal[engine] = false;
      // The same member without her own OS user: the office sign-in.
      const plain = makeHarness();
      const p = await spawn(plain, engine, { name: "Plain" });
      const plainSession = await memberTurn(
        plain,
        p.id,
        "plain",
        engine,
        false,
      );
      const plainSignIn = (await plain.mgr.getAgentSubscriptionUsage(p.id))
        .signIn;
      expect(plainSession.opts.officeAuth).toBeUndefined();

      const iso = await isolateMember(aliceId());
      try {
        const { h, rec } = isolatedHarness();
        const info = await spawn(h, engine);
        const s = await memberTurn(h, info.id, "work", engine, false);
        expect({
          plainSignIn,
          dir: effective(s.opts.env, engine),
          login: s.opts.officeAuth === AUTH,
          prepared: rec.before(h, s, engine),
          signIn: (await h.mgr.getAgentSubscriptionUsage(info.id)).signIn,
          officeFolder: everyEnv(h).includes(officeDir(engine)),
        }).toEqual({
          plainSignIn: "office",
          dir: folder(iso, engine),
          login: engine === "codex",
          prepared: true,
          signIn: "office",
          officeFolder: false,
        });
      } finally {
        iso.dispose();
      }
    });

    it(`${engine}: her topic runs on her member office folder while her agents do, and on her own sign-in otherwise`, async () => {
      // Claude: a token the office set signs every topic in, so the topic's
      // sign-in check passes on both folders; the folder and the login are
      // the route's. (A Claude key in Variables signs nothing in: task
      // 36683fb5.) Codex: her own sign-in is an auth.json in her personal
      // home; the member office folder holds none, as in the office (the
      // office tokens log in, officeAuth), and a model key in Variables signs
      // nothing in (task b34bf45c), so the topic's sign-in check must count
      // the office login.
      setTestManagedOfficeEnv({
        CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-office",
      });
      const iso = await isolateMember(aliceId());
      if (engine === "codex") {
        mkdirSync(memberDir("codex"), { recursive: true });
        writeFileSync(join(memberDir("codex"), "auth.json"), "{}");
      }
      try {
        const topics: {
          dir: string;
          login: boolean;
          synced: boolean;
        }[] = [];
        const ref: { rec?: ReturnType<typeof recordingSync> } = {};
        const made = isolatedHarness({
          oneShot: async (_prompt, opts) => {
            topics.push({
              dir: effective(opts.env, engine),
              login: opts.officeAuth === AUTH,
              synced: ref.rec!.calls.some(
                (c) => c.op === engine && c.userId === aliceId(),
              ),
            });
            return "A label";
          },
        });
        ref.rec = made.rec;
        const h = made.h;
        // Her own sign-in first.
        const info = await spawn(h, engine);
        await memberTurn(h, info.id, "work", engine, false);
        await waitUntil(() => topics.length === 1, "first topic");
        // Then none of her own.
        personal[engine] = false;
        const other = await spawn(h, engine, { name: "Other agent" });
        await memberTurn(h, other.id, "more", engine, false);
        await waitUntil(() => topics.length === 2, "second topic");
        expect(topics).toEqual([
          { dir: memberDir(engine), login: false, synced: false },
          { dir: folder(iso, engine), login: engine === "codex", synced: true },
        ]);
      } finally {
        iso.dispose();
      }
    });
  }

  it("the member usage cap counts a continue on her member office folder as the office's", async () => {
    const reads = { count: 0 };
    setMemberUsageCapForTests(
      createMemberUsageCap({
        reader: {
          async read() {
            reads.count++;
            return {
              kind: "weekly",
              usedPercent: 99,
              resetsAtMs: Date.now() + WEEK_MS / 2,
              observedAtMs: Date.now(),
            };
          },
          invalidate() {},
          close() {},
        },
        officeDir: (provider) => officeDir(provider),
        load: () => true,
        save: () => {},
        loadShare: () => 80,
        saveShare: () => {},
      }),
    );
    const iso = await isolateMember(aliceId());
    try {
      const { h } = isolatedHarness();
      const info = await spawn(h);
      const s = await memberTurn(h, info.id, "work");
      stopTurn(s, "claude", { resetsAtMs: h.office.clock.now() + HOUR });
      await waitUntil(
        () => lines(h, info.id, TO_OFFICE).length === 1,
        "moved to the office",
      );
      await waitUntil(
        () =>
          h.logs.some(
            (e) =>
              e.kind === "error" &&
              (e.message ?? []).some(
                (p) =>
                  typeof p === "object" &&
                  p.key === "systemEntries.usageCap.pace",
              ),
          ),
        "the cap refused the continue",
      );
      await settle();
      expect([reads.count > 0, continuesTo(h, info.id)]).toEqual([true, 0]);
    } finally {
      iso.dispose();
    }
  });

  it("a Claude key the office set reaches her member office folder session, as it reaches any member", async () => {
    personal.claude = false;
    setTestManagedOfficeEnv({ ANTHROPIC_API_KEY: "sk-ant-office" });
    const iso = await isolateMember(aliceId());
    try {
      const { h } = isolatedHarness();
      const info = await spawn(h);
      const s = await memberTurn(h, info.id, "work", "claude", false);
      expect([
        effective(s.opts.env, "claude"),
        s.opts.env?.ANTHROPIC_API_KEY,
      ]).toEqual([folder(iso, "claude"), "sk-ant-office"]);
    } finally {
      iso.dispose();
    }
  });

  // An agent that went to the office sign-in before its member was
  // isolated keeps officeFallback = true (and, for Claude, a pin on the
  // office folder) in its record. Neither may bring the office's own folder
  // into her env.
  for (const engine of ["claude", "codex"] as const) {
    it(`${engine}: an agent left on the office's folder from before the isolation never runs there again`, async () => {
      const h = makeHarness();
      const info = await spawn(h, engine);
      const reset = h.office.clock.now() + 5 * HOUR;
      const { after } = await toOffice(h, info.id, engine, reset);
      await endTurn(h, info.id, after);
      expect(await h.mgr.demoteToLazy(info.id)).toBe(true);
      // The enabling condition: the record says the office sign-in.
      expect(persisted(info.id)?.officeFallback).toBe(true);
      expect(accountOf(after, engine)).toBe(officeDir(engine));

      const iso = await isolateMember(aliceId());
      try {
        const before = h.fake.sessions.length;
        void h.mgr.sendMessage(info.id, "isolated", "Alice");
        await waitUntil(
          () => !!sessionWith(h, info.id, (t) => t.endsWith("isolated")),
          "the turn after the isolation sent",
        );
        const next = sessionWith(h, info.id, (t) => t.endsWith("isolated"))!;
        expect(h.fake.sessions.indexOf(next)).toBeGreaterThanOrEqual(before);
        expect(Object.values(next.opts.env ?? {})).not.toContain(
          officeDir(engine),
        );
      } finally {
        iso.dispose();
      }
    });
  }
});

// Each turn start checks the account: every agent of the member on that
// provider moves at its next turn, whichever way the turn starts.
describe("the member's other agents", () => {
  async function onOwnSignIn(h: Harness) {
    const b = await spawn(h, "claude", { name: "B" });
    const s = await memberTurn(h, b.id, "first");
    await endTurn(h, b.id, s);
    return { b, s };
  }

  async function stopA(h: Harness, family?: FallbackFamily) {
    const a = await spawn(h, "claude", { name: "A" });
    const s = await memberTurn(h, a.id, "work");
    stopTurn(s, "claude", { resetsAtMs: h.office.clock.now() + HOUR, family });
    await waitUntil(() => continuesTo(h, a.id) === 1, "A continues");
    return a;
  }

  const starts: [string, (h: Harness, id: string) => string][] = [
    [
      "a member's message",
      (h, id) => {
        void h.mgr.sendMessage(id, "from Alice", "Alice");
        return "from Alice";
      },
    ],
    [
      "a queued message from another agent",
      (h, id) => {
        expect(
          h.mgr.enqueueMessage(id, { sender: OTHER, text: "from Other" }).ok,
        ).toBe(true);
        return "from Other";
      },
    ],
    [
      "a skill",
      (h, id) => {
        const dir = join(STATE_ROOT, "skills", "fallbackskill");
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "SKILL.md"), "Skill body for the fallback.");
        void h.mgr.sendMessage(id, "/fallbackskill", "Alice");
        return "Skill body for the fallback.";
      },
    ],
  ];
  for (const [how, start] of starts) {
    it(`moves at its next turn: ${how}`, async () => {
      const h = makeHarness();
      const { b, s } = await onOwnSignIn(h);
      await stopA(h);
      expect(accountOf(s)).toBe(memberDir("claude"));

      const text = start(h, b.id);
      await waitUntil(
        () => !!sessionWith(h, b.id, (t) => t.includes(text)),
        "B's turn sent",
      );
      const moved = sessionWith(h, b.id, (t) => t.includes(text))!;
      // The turn went to the moved conversation, never to the old session.
      expect(texts(s).some((t) => t.includes(text))).toBe(false);
      expect(s.closed).toBe(true);
      expect(moved.sessionId).toBe(s.sessionId);
      expect(accountOf(moved)).toBe(officeDir("claude"));
      expect(
        conversationAt("claude", officeDir("claude"), s.sessionId),
      ).not.toBe(null);
      expect(lines(h, b.id, TO_OFFICE)).toHaveLength(1);
      // And it ends there.
      await endTurn(h, b.id, moved);
    });
  }

  // Background work (task 28093a03): the move closes the process, so the
  // agent is told which work it ended.
  const TASKS: ReportedBackgroundTask[] = [
    { id: "b1", kind: "command", label: "npm run build" },
    { id: "a1", kind: "agent", label: "Review the diff" },
  ];
  async function setBackground(h: Harness, id: string, s: FakeSession) {
    s.push({ kind: "background_tasks", tasks: TASKS });
    await waitUntil(
      () => (h.mgr.getAgent(id)?.backgroundTasks?.length ?? 0) === TASKS.length,
      "background list set",
    );
  }
  const namesEnded = (text: string) =>
    TASKS.every((task) => text.includes(task.label));
  const ENV_LINE = english.t("systemEntries.wake.env");

  it("a move that ends background work names it to the agent", async () => {
    const h = makeHarness();
    const { b, s } = await onOwnSignIn(h);
    await setBackground(h, b.id, s);
    await stopA(h);

    void h.mgr.sendMessage(b.id, "from Alice", "Alice");
    await waitUntil(
      () => !!sessionWith(h, b.id, (t) => t.includes("from Alice")),
      "B's turn sent",
    );
    const moved = sessionWith(h, b.id, (t) => t.includes("from Alice"))!;
    expect(s.closed).toBe(true);
    expect(accountOf(moved)).toBe(officeDir("claude"));
    expect(
      namesEnded(texts(moved).find((t) => t.includes("from Alice"))!),
    ).toBe(true);
    await endTurn(h, b.id, moved);
  });

  it("a move of an agent an environment change marked: the agent is told both, and the next turn stays on the moved process", async () => {
    const h = makeHarness();
    const { b, s } = await onOwnSignIn(h);
    await setBackground(h, b.id, s);
    // Background work holds the mark: no release yet.
    h.mgr.envChanged([{ kind: "user", userId: aliceId() }]);
    await settle();
    expect(s.closed).toBe(false);
    await stopA(h);

    // A queued message: the flush moves the account before it looks at the
    // mark.
    expect(
      h.mgr.enqueueMessage(b.id, { sender: OTHER, text: "from Other" }).ok,
    ).toBe(true);
    await waitUntil(
      () => !!sessionWith(h, b.id, (t) => t.includes("from Other")),
      "B's turn sent",
    );
    const moved = sessionWith(h, b.id, (t) => t.includes("from Other"))!;
    expect(s.closed).toBe(true);
    expect(accountOf(moved)).toBe(officeDir("claude"));
    const first = texts(moved).find((t) => t.includes("from Other"))!;
    expect(first).toContain(ENV_LINE);
    expect(namesEnded(first)).toBe(true);
    await endTurn(h, b.id, moved);

    // The moved process started with the current environment.
    const count = sessionsOf(h, b.id).length;
    expect(
      h.mgr.enqueueMessage(b.id, { sender: OTHER, text: "second from Other" })
        .ok,
    ).toBe(true);
    await waitUntil(
      () => !!sessionWith(h, b.id, (t) => t.includes("second from Other")),
      "second turn sent",
    );
    expect(
      sessionWith(h, b.id, (t) => t.includes("second from Other")) === moved,
    ).toBe(true);
    expect(sessionsOf(h, b.id)).toHaveLength(count);
    expect(moved.closed).toBe(false);
    await endTurn(h, b.id, moved);
  });

  it("a stop of one model family's weekly limit moves only that family's agents", async () => {
    const h = makeHarness();
    const sonnet = await spawn(h, "claude", {
      name: "Sonnet",
      modelFamily: "sonnet",
    });
    const s = await memberTurn(h, sonnet.id, "first");
    await endTurn(h, sonnet.id, s);
    const opus = await stopA(h, "opus");
    // The agent that stopped is on Opus, and moved.
    expect(h.office.store.entry(aliceId(), "claude")?.family).toBe("opus");
    expect(accountOf(sessionWith(h, opus.id, isContinue))).toBe(
      officeDir("claude"),
    );

    void h.mgr.sendMessage(sonnet.id, "still mine", "Alice");
    await waitUntil(
      () => texts(s).some((t) => t.endsWith("still mine")),
      "Sonnet's turn in its own session",
    );
    expect(sessionsOf(h, sonnet.id)).toHaveLength(1);
    expect(lines(h, sonnet.id, TO_OFFICE)).toEqual([]);
  });

  it("a new conversation and a new agent start on the office sign-in", async () => {
    const h = makeHarness();
    const { b } = await onOwnSignIn(h);
    await stopA(h);

    await h.mgr.newConversation(b.id);
    void h.mgr.sendMessage(b.id, "fresh", "Alice");
    await waitUntil(
      () => !!sessionWith(h, b.id, (t) => t.endsWith("fresh")),
      "fresh turn sent",
    );
    const fresh = sessionWith(h, b.id, (t) => t.endsWith("fresh"))!;
    expect(fresh.isResume).toBe(false);
    expect(accountOf(fresh)).toBe(officeDir("claude"));
    expect(lines(h, b.id, TO_OFFICE)).toHaveLength(1);

    const c = await spawn(h, "claude", { name: "C" });
    void h.mgr.sendMessage(c.id, "hello", "Alice");
    await waitUntil(
      () => !!sessionWith(h, c.id, (t) => t.endsWith("hello")),
      "C's first turn sent",
    );
    expect(sessionsOf(h, c.id).map((x) => accountOf(x))).toEqual([
      officeDir("claude"),
    ]);
    expect(lines(h, c.id, TO_OFFICE)).toHaveLength(1);
  });
});

describe("back to the member's own sign-in", () => {
  const ways: [string, (h: Harness, reset: number) => Promise<void> | void][] =
    [
      [
        "her limit resets",
        (h, reset) => h.office.clock.advance(reset - h.office.clock.now()),
      ],
      ["the switch goes off", (h) => h.office.store.setEnabled(false)],
      [
        "the office sign-in is gone",
        (h) => {
          h.office.accounts.claude = null;
        },
      ],
      [
        "her own account changes",
        (h) => h.office.store.accountChanged(aliceId(), "claude"),
      ],
    ];
  for (const [why, given] of ways) {
    it(`at the next turn after ${why}, with one line`, async () => {
      const h = makeHarness();
      const info = await spawn(h);
      const reset = h.office.clock.now() + HOUR;
      const { before, after } = await toOffice(h, info.id, "claude", reset);
      await endTurn(h, info.id, after);
      const sid = before.sessionId;

      await given(h, reset);
      void h.mgr.sendMessage(info.id, "later", "Alice");
      await waitUntil(
        () => !!sessionWith(h, info.id, (t) => t.endsWith("later")),
        "later turn sent",
      );
      const back = sessionWith(h, info.id, (t) => t.endsWith("later"))!;
      expect(after.closed).toBe(true);
      expect(back.sessionId).toBe(sid);
      expect(accountOf(back)).toBe(memberDir("claude"));
      expect(conversationAt("claude", memberDir("claude"), sid)).toBe(
        `conversation ${sid}\n`,
      );
      expect(conversationAt("claude", officeDir("claude"), sid)).toBeNull();
      expect(getSessionClaudeConfigDir(info.id, sid)).toBe(memberDir("claude"));
      expect(lines(h, info.id, BACK).map((e) => e.kind)).toEqual(["system"]);
      expect(lines(h, info.id, TO_OFFICE)).toHaveLength(1);
      expect(persisted(info.id)?.officeFallback).toBeUndefined();
    });
  }
});

describe("back to the member's own sign-in, from a released Codex agent", () => {
  it("finds the thread in the office home and moves it back at the next turn", async () => {
    const h = makeHarness();
    const info = await spawn(h, "codex");
    const reset = h.office.clock.now() + HOUR;
    const { before, after } = await toOffice(h, info.id, "codex", reset);
    await endTurn(h, info.id, after);
    const sid = before.sessionId;
    expect(accountOf(after, "codex")).toBe(officeDir("codex"));
    expect(conversationAt("codex", officeDir("codex"), sid)).not.toBeNull();
    // No live session tells where the thread is.
    expect(await h.mgr.demoteToLazy(info.id)).toBe(true);
    await h.office.clock.advance(reset - h.office.clock.now());

    void h.mgr.sendMessage(info.id, "later", "Alice");
    await waitUntil(
      () => !!sessionWith(h, info.id, (t) => t.endsWith("later")),
      "later turn sent",
    );
    const back = sessionWith(h, info.id, (t) => t.endsWith("later"))!;
    expect(back.sessionId).toBe(sid);
    expect(accountOf(back, "codex")).toBe(memberDir("codex"));
    expect(conversationAt("codex", memberDir("codex"), sid)).toBe(
      `conversation ${sid}\n`,
    );
    expect(conversationAt("codex", officeDir("codex"), sid)).toBeNull();
    expect(lines(h, info.id, BACK)).toHaveLength(1);
  });
});

// A conversation born in the office account folder before Alice had her own
// sign-in (task e4de1be4). The office env points at the office folders, so a
// turn of hers with no own sign-in runs there and its conversation stays
// there. Once she signs in, its next turn moves it to her own sign-in, as the
// fallback's way back does, with one line.
describe("a conversation kept in the office folder from before her own sign-in", () => {
  // Credentials in the run's env would decide the sign-in for every case.
  const NO_CREDENTIAL = {
    ANTHROPIC_API_KEY: "",
    ANTHROPIC_AUTH_TOKEN: "",
    CLAUDE_CODE_OAUTH_TOKEN: "",
    CODEX_API_KEY: "",
    OPENAI_API_KEY: "",
  };
  beforeEach(() =>
    setTestManagedOfficeEnv({
      ...NO_CREDENTIAL,
      CLAUDE_CONFIG_DIR: officeDir("claude"),
      CODEX_HOME: officeDir("codex"),
    }),
  );

  // Her agent's first turn, on the office folder while she has no own
  // sign-in; then she signs in. `live`: the agent keeps its idle session.
  async function strandedOnOffice(
    h: Harness,
    engine: Engine,
    live: boolean,
  ): Promise<{ id: string; sid: string; first: FakeSession }> {
    personal[engine] = false;
    const info = await spawn(h, engine, { name: "Old" });
    const first = await memberTurn(h, info.id, "before", engine);
    expect(accountOf(first, engine)).toBe(officeDir(engine));
    await endTurn(h, info.id, first);
    if (!live) expect(await h.mgr.demoteToLazy(info.id)).toBe(true);
    personal[engine] = true;
    h.mgr.providerAccountChanged(engine, memberDir(engine));
    const sid = first.sessionId;
    expect(conversationAt(engine, officeDir(engine), sid)).not.toBeNull();
    if (engine === "claude")
      expect(getSessionClaudeConfigDir(info.id, sid)).toBe(officeDir("claude"));
    return { id: info.id, sid, first };
  }

  // A member turn, sent; the session that got it.
  async function turn(
    h: Harness,
    id: string,
    text: string,
  ): Promise<{ session: FakeSession; sent: string }> {
    void h.mgr.sendMessage(id, text, "Alice");
    await waitUntil(
      () => !!sessionWith(h, id, (t) => t.endsWith(text)),
      `"${text}" sent`,
    );
    const session = sessionWith(h, id, (t) => t.endsWith(text))!;
    return { session, sent: texts(session).find((t) => t.endsWith(text))! };
  }
  const signIn = async (h: Harness, id: string) =>
    (await h.mgr.getAgentSubscriptionUsage(id)).signIn;

  const cases: { engine: Engine; live: boolean; switchOn: boolean }[] = [
    { engine: "claude", live: false, switchOn: true },
    { engine: "claude", live: false, switchOn: false },
    { engine: "claude", live: true, switchOn: true },
    { engine: "codex", live: false, switchOn: true },
    { engine: "codex", live: false, switchOn: false },
    { engine: "codex", live: true, switchOn: true },
  ];
  for (const { engine, live, switchOn } of cases) {
    it(`${engine}, ${live ? "with its idle session" : "with no session"}, fallback switch ${switchOn ? "on" : "off"}: the next turn resumes it on her own sign-in, with one line and one notice`, async () => {
      const h = makeHarness();
      if (!switchOn) h.office.store.setEnabled(false);
      const { id, sid, first } = await strandedOnOffice(h, engine, live);
      // With no session, the sign-in names the account the next turn
      // starts on.
      if (!live) expect(await signIn(h, id)).toBe("individual");

      const next = await turn(h, id, "after");
      expect(first.closed).toBe(true);
      expect(next.session.sessionId).toBe(sid);
      expect(next.session.isResume).toBe(true);
      expect(accountOf(next.session, engine)).toBe(memberDir(engine));
      expect(conversationAt(engine, memberDir(engine), sid)).toBe(
        `conversation ${sid}\n`,
      );
      expect(conversationAt(engine, officeDir(engine), sid)).toBeNull();
      if (engine === "claude")
        expect(getSessionClaudeConfigDir(id, sid)).toBe(memberDir("claude"));
      expect(lines(h, id, TO_OWN).map((e) => e.kind)).toEqual(["system"]);
      expect(lines(h, id, BACK)).toEqual([]);
      expect(lines(h, id, TO_OFFICE)).toEqual([]);
      expect(blocksIn(next.sent)).toEqual([SIGN_IN_NOTICE_TEXT.individual]);
      expect(persisted(id)?.officeFallback).toBeFalsy();
      await endTurn(h, id, next.session);

      // Moved once: the turn after has no line and no notice.
      const again = await turn(h, id, "again");
      expect(accountOf(again.session, engine)).toBe(memberDir(engine));
      expect(blocksIn(again.sent)).toEqual([]);
      expect(lines(h, id, TO_OWN)).toHaveLength(1);
    });
  }

  it("while her fallback lasts, the conversation stays on the office folder", async () => {
    const h = makeHarness();
    const { id, sid } = await strandedOnOffice(h, "claude", false);
    h.office.store.start(aliceId(), "claude", {
      until: h.office.clock.now() + HOUR,
    });
    expect(h.office.store.entry(aliceId(), "claude")).not.toBeNull();

    const next = await turn(h, id, "after");
    expect(accountOf(next.session)).toBe(officeDir("claude"));
    expect(getSessionClaudeConfigDir(id, sid)).toBe(officeDir("claude"));
    expect(conversationAt("claude", officeDir("claude"), sid)).not.toBeNull();
    expect(lines(h, id, TO_OWN)).toEqual([]);
  });

  it("a conversation in a folder that is neither hers nor the office's stays there", async () => {
    const third = join(STATE_ROOT, "third-claude");
    setTestManagedOfficeEnv({ ...NO_CREDENTIAL, CLAUDE_CONFIG_DIR: third });
    const h = makeHarness();
    personal.claude = false;
    const info = await spawn(h, "claude");
    const first = await memberTurn(h, info.id, "before");
    expect(accountOf(first)).toBe(third);
    await endTurn(h, info.id, first);
    expect(await h.mgr.demoteToLazy(info.id)).toBe(true);
    personal.claude = true;
    h.mgr.providerAccountChanged("claude", memberDir("claude"));

    const next = await turn(h, info.id, "after");
    expect(next.session.sessionId).toBe(first.sessionId);
    expect(accountOf(next.session)).toBe(third);
    expect(getSessionClaudeConfigDir(info.id, first.sessionId)).toBe(third);
    expect(conversationAt("claude", third, first.sessionId)).not.toBeNull();
    expect(lines(h, info.id, TO_OWN)).toEqual([]);
  });

  it("a move that fails leaves it on the office folder and is not tried again until the server restarts", async () => {
    const h = makeHarness();
    const { id, sid, first } = await strandedOnOffice(h, "claude", true);
    // A file where her projects folder goes: the copy cannot write there.
    const projects = dirname(
      claudeProjectDir(STATE_ROOT, { CLAUDE_CONFIG_DIR: memberDir("claude") }),
    );
    mkdirSync(dirname(projects), { recursive: true });
    writeFileSync(projects, "");

    const next = await turn(h, id, "after");
    // The check closed the idle session for the move.
    expect(first.closed).toBe(true);
    expect(next.session.sessionId).toBe(sid);
    expect(accountOf(next.session)).toBe(officeDir("claude"));
    expect(getSessionClaudeConfigDir(id, sid)).toBe(officeDir("claude"));
    expect(conversationAt("claude", officeDir("claude"), sid)).not.toBeNull();
    expect(lines(h, id, TO_OWN)).toEqual([]);
    expect(blocksIn(next.sent)).toEqual([]);
    await endTurn(h, id, next.session);

    // Not tried again: the idle session is not closed for another try.
    const sessions = sessionsOf(h, id).length;
    const again = await turn(h, id, "again");
    expect(sessionsOf(h, id).length).toBe(sessions);
    expect(next.session.closed).toBe(false);
    expect(accountOf(again.session)).toBe(officeDir("claude"));
    await endTurn(h, id, again.session);
    // With no session, the sign-in still names the office's.
    expect(await h.mgr.demoteToLazy(id)).toBe(true);
    expect(await signIn(h, id)).toBe("office");
    expect(lines(h, id, TO_OWN)).toEqual([]);

    // The next server tries again, and the move goes through.
    rmSync(projects);
    const h2 = makeHarness(h.office, loadAgents());
    await h2.mgr.restoreAgents();
    const later = await turn(h2, id, "later");
    expect(later.session.sessionId).toBe(sid);
    expect(accountOf(later.session)).toBe(memberDir("claude"));
    expect(getSessionClaudeConfigDir(id, sid)).toBe(memberDir("claude"));
    expect(lines(h2, id, TO_OWN)).toHaveLength(1);
  });
});

// The office sign-in as the office has it: its variables name the folder,
// and the folder holds the sign-in. An office variable sets the office key.
describe("the office's own sign-in", () => {
  // The process env of the run can carry a Claude credential, which would
  // count as a sign-in of every folder.
  const noClaudeCredential = {
    ANTHROPIC_API_KEY: "",
    CLAUDE_CODE_OAUTH_TOKEN: "",
    ANTHROPIC_AUTH_TOKEN: "",
  };

  for (const signedIn of [true, false]) {
    it(`claude, ${signedIn ? "signed in: the stop moves the agent there" : "signed out: the agent waits for the reset"}`, async () => {
      setTestManagedOfficeEnv({
        ...noClaudeCredential,
        CLAUDE_CONFIG_DIR: officeDir("claude"),
      });
      mkdirSync(officeDir("claude"), { recursive: true });
      if (signedIn)
        writeFileSync(join(officeDir("claude"), ".credentials.json"), "{}");
      const h = makeHarness(makeOffice(), [], { realOffice: true });
      const info = await spawn(h);
      const reset = h.office.clock.now() + HOUR;
      const s = await memberTurn(h, info.id, "work");
      expect(accountOf(s)).toBe(memberDir("claude"));
      stopTurn(s, "claude", { resetsAtMs: reset });
      if (signedIn) {
        await waitUntil(() => continuesTo(h, info.id) === 1, "continue sent");
        expect(accountOf(sessionWith(h, info.id, isContinue))).toBe(
          officeDir("claude"),
        );
      } else {
        await waitUntil(
          () =>
            persisted(info.id)?.limitResumeAt === reset + LIMIT_RESUME_DELAY_MS,
          "resume armed",
        );
        await settle();
        expect(continuesTo(h, info.id)).toBe(0);
        expect(lines(h, info.id, TO_OFFICE)).toEqual([]);
      }
    });
  }

  // Task 2abdc171 part 2: an office Claude API key (Model providers) has no
  // plan windows, so the member usage cap has nothing to meter. A member's
  // stop never moves to it: it waits for her reset, as with no office
  // sign-in. The case above (signed in, no key) is the enabling control.
  // MUTANT: officeOwnFallbackAccount ignores the office key.
  it("claude, signed in with an office API key: the stop does not move to the office, it waits for the reset", async () => {
    setTestManagedOfficeEnv({
      ...noClaudeCredential,
      CLAUDE_CONFIG_DIR: officeDir("claude"),
    });
    mkdirSync(officeDir("claude"), { recursive: true });
    writeFileSync(join(officeDir("claude"), ".credentials.json"), "{}");
    saveProviderApiKey(
      "claude",
      { office: true },
      "sk-ant-api03-office-provider",
    );
    try {
      const h = makeHarness(makeOffice(), [], { realOffice: true });
      const info = await spawn(h);
      const reset = h.office.clock.now() + HOUR;
      const s = await memberTurn(h, info.id, "work");
      expect(accountOf(s)).toBe(memberDir("claude"));
      stopTurn(s, "claude", { resetsAtMs: reset });
      await waitUntil(
        () =>
          persisted(info.id)?.limitResumeAt === reset + LIMIT_RESUME_DELAY_MS,
        "resume armed",
      );
      await settle();
      expect(continuesTo(h, info.id)).toBe(0);
      expect(lines(h, info.id, TO_OFFICE)).toEqual([]);
    } finally {
      removeProviderApiKey("claude", { office: true });
    }
  });

  it("opencode: an office variable is the office key", async () => {
    setTestManagedOfficeEnv({ OPENCODE_API_KEY: OFFICE_KEY });
    writeManagedUserEnv(aliceId(), { OPENCODE_API_KEY: MEMBER_KEY });
    const h = makeHarness(makeOffice(), [], {
      realOffice: true,
      capabilities: getBackend("opencode").capabilities,
    });
    const info = await spawn(h, "opencode");
    void h.mgr.sendMessage(info.id, "work", "Alice");
    await waitUntil(
      () => !!sessionWith(h, info.id, (t) => t.endsWith("work")),
      "turn sent",
    );
    const s = sessionWith(h, info.id, (t) => t.endsWith("work"))!;
    expect(accountOf(s, "opencode")).toBe(MEMBER_KEY);
    s.push({ kind: "usage_limit_stop" });
    s.push({
      kind: "turn_completed",
      status: "failed",
      error: "Quota exceeded for this plan.",
    });
    await waitUntil(() => continuesTo(h, info.id) === 1, "continue sent");
    expect(accountOf(sessionWith(h, info.id, isContinue), "opencode")).toBe(
      OFFICE_KEY,
    );
  });
});

describe("a move that fails", () => {
  it("leaves the conversation on the member's sign-in, and the agent waits for the reset", async () => {
    const h = makeHarness();
    const info = await spawn(h);
    const reset = h.office.clock.now() + HOUR;
    // The conversation is not on disk, so it cannot be copied.
    const s = await memberTurn(h, info.id, "work", "claude", false);
    stopTurn(s, "claude", { resetsAtMs: reset });
    await waitUntil(
      () => persisted(info.id)?.limitResumeAt === reset + LIMIT_RESUME_DELAY_MS,
      "today's resume armed",
    );
    await settle();
    // The stop was the member's, with the switch on: the entry stays, so a
    // later turn tries the move again.
    expect(h.office.store.entry(aliceId(), "claude")?.until).toBe(reset);
    expect(continuesTo(h, info.id)).toBe(0);
    expect(lines(h, info.id, TO_OFFICE)).toEqual([]);
    expect(lines(h, info.id, STOPPED)).toHaveLength(1);
    // No error line: the console has the reason.
    expect(h.logs.filter((e) => e.kind === "error")).toEqual([]);
    expect(
      sessionsOf(h, info.id).every((x) => accountOf(x) === memberDir("claude")),
    ).toBe(true);
    expect(persisted(info.id)?.officeFallback).toBeUndefined();
  });
});

describe("a stop on the office sign-in", () => {
  for (const [label, officeOffset] of [
    ["the office resets first", HOUR],
    ["the member resets first", 9 * HOUR],
  ] as const) {
    it(`waits for the earlier reset: ${label}`, async () => {
      const h = makeHarness();
      const info = await spawn(h);
      const reset = h.office.clock.now() + 5 * HOUR;
      const { after } = await toOffice(h, info.id, "claude", reset);
      const officeReset = h.office.clock.now() + officeOffset;
      stopTurn(after, "claude", { resetsAtMs: officeReset });
      const due = Math.min(reset, officeReset) + LIMIT_RESUME_DELAY_MS;
      await waitUntil(
        () => persisted(info.id)?.limitResumeAt === due,
        "resume armed",
      );
      await settle();
      // The member's entry is unchanged, and no second continue.
      expect(h.office.store.entry(aliceId(), "claude")?.until).toBe(reset);
      expect(continuesTo(h, info.id)).toBe(1);
    });
  }

  it("the resume after the member's reset runs on her own sign-in again", async () => {
    const h = makeHarness();
    const info = await spawn(h);
    const reset = h.office.clock.now() + HOUR;
    const { before, after } = await toOffice(h, info.id, "claude", reset);
    stopTurn(after, "claude", { resetsAtMs: h.office.clock.now() + 9 * HOUR });
    await waitUntil(
      () => persisted(info.id)?.limitResumeAt === reset + LIMIT_RESUME_DELAY_MS,
      "resume armed",
    );
    await h.office.clock.advance(
      reset + LIMIT_RESUME_DELAY_MS - h.office.clock.now(),
    );
    await waitUntil(
      () => sentTo(h, info.id).some((t) => t.includes(LIMIT_RESUME_TEXT)),
      "resume sent",
    );
    const resumed = sessionWith(h, info.id, (t) =>
      t.includes(LIMIT_RESUME_TEXT),
    )!;
    expect(resumed.sessionId).toBe(before.sessionId);
    expect(accountOf(resumed)).toBe(memberDir("claude"));
    expect(lines(h, info.id, BACK)).toHaveLength(1);
  });
});

describe("across a server restart", () => {
  // The next boot on the same state root, from agents.json and the persisted
  // queues as the office boots. The fallback state and the clock carry over
  // (the store's own persistence is in server/provider-fallback.test.ts).
  async function restart(office: Office): Promise<Harness> {
    const h = makeHarness(office, loadAgents());
    await h.mgr.restoreAgents();
    return h;
  }

  it("a continue queued before the restart moves the conversation after it, and the way back still has its line", async () => {
    const h1 = makeHarness();
    const info = await spawn(h1);
    const reset = h1.office.clock.now() + HOUR;
    const s = await memberTurn(h1, info.id, "work");
    // The restart comes before the continue's flush.
    h1.mgr._testHoldQueue(info.id);
    stopTurn(s, "claude", { resetsAtMs: reset });
    await waitUntil(
      () => stateOf(h1, info.id) === "waiting_for_response",
      "at rest",
    );
    const queued = loadMessageQueuesRaw()[info.id] as
      { queue: { text: string; fallbackContinue?: boolean }[] } | undefined;
    expect(
      (queued?.queue ?? []).map((m) => [m.text, m.fallbackContinue]),
    ).toEqual([[FALLBACK_CONTINUE_TEXT, true]]);

    const h2 = await restart(h1.office);
    await waitUntil(() => continuesTo(h2, info.id) === 1, "continue sent");
    const after = sessionWith(h2, info.id, isContinue)!;
    expect(accountOf(after)).toBe(officeDir("claude"));
    expect(lines(h2, info.id, TO_OFFICE)).toHaveLength(1);
    expect(
      h2.logs.some(
        (e) =>
          e.kind === "user_message" &&
          e.content.includes(FALLBACK_CONTINUE_TEXT),
      ),
    ).toBe(false);
    await endTurn(h2, info.id, after);

    // Still on the office sign-in after the next restart: the way back
    // writes its line.
    const h3 = await restart(h1.office);
    await h1.office.clock.advance(reset - h1.office.clock.now());
    void h3.mgr.sendMessage(info.id, "later", "Alice");
    await waitUntil(
      () => !!sessionWith(h3, info.id, (t) => t.endsWith("later")),
      "later turn sent",
    );
    expect(
      accountOf(sessionWith(h3, info.id, (t) => t.endsWith("later"))),
    ).toBe(memberDir("claude"));
    expect(lines(h3, info.id, BACK)).toHaveLength(1);
  });
});

// OpenCode signs in with OPENCODE_API_KEY; all of a member's OpenCode agents
// share one server, which starts with one key.
describe("OpenCode", () => {
  async function refusedTurn(h: Harness, id: string): Promise<FakeSession> {
    void h.mgr.sendMessage(id, "work", "Alice");
    await waitUntil(
      () =>
        stateOf(h, id) === "thinking" &&
        sentTo(h, id).some((t) => t.endsWith("work")),
      "turn running",
    );
    const s = sessionWith(h, id, (t) => t.endsWith("work"))!;
    // OpenCode Zen or Go refused the request: no reset time.
    s.push({ kind: "usage_limit_stop" });
    s.push({
      kind: "turn_completed",
      status: "failed",
      error: "Quota exceeded for this plan.",
    });
    return s;
  }
  const refusalLines = (h: Harness) =>
    h.logs.filter(
      (e) => e.kind === "error" && e.content.includes("Quota exceeded"),
    );

  // The real OpenCode capabilities: since task 7357b4b9 OpenCode resumes
  // after a usage limit that names its reset. A refusal here names none, so
  // the office key's hour is a guess, and no resume waits for it.
  const openCodeHarness = () =>
    makeHarness(makeOffice(), [], {
      capabilities: getBackend("opencode").capabilities,
    });

  it("a refusal of the member's key moves her OpenCode agents to the office key, and tries her key again after an hour", async () => {
    writeManagedUserEnv(aliceId(), { OPENCODE_API_KEY: MEMBER_KEY });
    const h = openCodeHarness();
    const other = await spawn(h, "opencode", { name: "Other" });
    const first = await memberTurn(h, other.id, "first", "claude", false);
    await endTurn(h, other.id, first);
    const info = await spawn(h, "opencode");
    const stoppedAt = h.office.clock.now();
    const s = await refusedTurn(h, info.id);
    expect(accountOf(s, "opencode")).toBe(MEMBER_KEY);

    await waitUntil(() => continuesTo(h, info.id) === 1, "continue sent");
    const after = sessionWith(h, info.id, isContinue)!;
    expect(accountOf(after, "opencode")).toBe(OFFICE_KEY);
    // A new environment revision: the member's server starts again with the
    // office key.
    expect(after.opts.environmentRevision).not.toBe(s.opts.environmentRevision);
    expect(h.office.store.entry(aliceId(), "opencode")?.until).toBe(
      stoppedAt + OPENCODE_FALLBACK_RETRY_MS,
    );
    const switched = lines(h, info.id, TO_OFFICE);
    expect(switched.map(atOf)).toEqual([
      stoppedAt + OPENCODE_FALLBACK_RETRY_MS,
    ]);
    expect(lines(h, info.id, STOPPED)).toEqual([]);
    expect(persisted(info.id)?.limitResumeAt).toBeUndefined();

    // Her other OpenCode agent uses the office key from its next turn.
    void h.mgr.sendMessage(other.id, "next", "Alice");
    await waitUntil(
      () => !!sessionWith(h, other.id, (t) => t.endsWith("next")),
      "other agent's turn sent",
    );
    expect(
      accountOf(
        sessionWith(h, other.id, (t) => t.endsWith("next")),
        "opencode",
      ),
    ).toBe(OFFICE_KEY);

    // A refusal of the office key is no new stop of hers: it stays the
    // turn's error, and the agent moves back at its first turn after the
    // hour.
    await waitUntil(() => stateOf(h, info.id) === "thinking", "continue runs");
    const refusalsBefore = refusalLines(h).length;
    after.push({ kind: "usage_limit_stop" });
    after.push({
      kind: "turn_completed",
      status: "failed",
      error: "Quota exceeded for this plan.",
    });
    await waitUntil(
      () => refusalLines(h).length === refusalsBefore + 1,
      "refusal shown",
    );
    await settle();
    expect(h.office.store.entry(aliceId(), "opencode")?.until).toBe(
      stoppedAt + OPENCODE_FALLBACK_RETRY_MS,
    );
    expect(continuesTo(h, info.id)).toBe(1);
    expect(persisted(info.id)?.limitResumeAt).toBeUndefined();

    await h.office.clock.advance(OPENCODE_FALLBACK_RETRY_MS);
    void h.mgr.sendMessage(info.id, "after the hour", "Alice");
    await waitUntil(
      () => !!sessionWith(h, info.id, (t) => t.endsWith("after the hour")),
      "turn after the hour sent",
    );
    expect(
      accountOf(
        sessionWith(h, info.id, (t) => t.endsWith("after the hour")),
        "opencode",
      ),
    ).toBe(MEMBER_KEY);
    expect(lines(h, info.id, BACK)).toHaveLength(1);
  });

  const unchanged: [string, (h: Harness) => void][] = [
    ["the switch is off", (h) => h.office.store.setEnabled(false)],
    [
      "her key is the office key",
      () => writeManagedUserEnv(aliceId(), { OPENCODE_API_KEY: OFFICE_KEY }),
    ],
    [
      "she has no key of her own",
      () => setTestManagedOfficeEnv({ OPENCODE_API_KEY: OFFICE_KEY }),
    ],
  ];
  for (const [why, given] of unchanged) {
    it(`${why}: a refusal stays the turn's error, as today`, async () => {
      if (why !== "she has no key of her own")
        writeManagedUserEnv(aliceId(), { OPENCODE_API_KEY: MEMBER_KEY });
      const h = openCodeHarness();
      given(h);
      const info = await spawn(h, "opencode");
      await refusedTurn(h, info.id);
      await waitUntil(() => refusalLines(h).length === 1, "refusal shown");
      await settle();
      expect(continuesTo(h, info.id)).toBe(0);
      expect(lines(h, info.id, TO_OFFICE)).toEqual([]);
      expect(lines(h, info.id, STOPPED)).toEqual([]);
      expect(persisted(info.id)?.limitResumeAt).toBeUndefined();
      expect(stateOf(h, info.id)).toBe("error");
    });
  }
});

// Task a5c551e4: OpenCode's free usage limit (provider.free-limit) on a
// server without OPENCODE_API_KEY. The office's notice stands in for
// OpenCode's error, and the agent is not left in error. The transport says
// whether the server has a key (usage_limit_stop freeLimit.keyless); the
// Free Welcome Agent's case, with its sign-in cards, is in receptionist.test.ts.
describe("OpenCode free usage limit", () => {
  const FREE = "opencode/free-model";
  const REFUSAL =
    'The provider `opencode` refused the request: "Free usage limit reached."';
  const openCodeHarness = (oneShot?: FakeBackendConfig["oneShot"]) =>
    makeHarness(makeOffice(), [], {
      capabilities: getBackend("opencode").capabilities,
      ...(oneShot !== undefined ? { oneShot } : {}),
    });
  // The notice's message keys: protocol values, not copy.
  const NOTICE_WITH_FIX = "systemEntries.openCodeFreeLimit";
  const NOTICE_ABOVE_CARD = "systemEntries.openCodeFreeLimitCard";
  const notices = (h: Harness, id: string) =>
    h.logs.filter(
      (e) => e.agentId === id && e.metadata?.openCodeFreeLimit === true,
    );
  const errors = (h: Harness, id: string) =>
    h.logs.filter((e) => e.agentId === id && e.kind === "error");
  // The running turn ends as the transport ends a free usage limit refusal.
  function refuse(s: FakeSession, keyless: boolean): void {
    s.push({ kind: "usage_limit_stop", freeLimit: { keyless } });
    s.push({
      kind: "turn_completed",
      status: "failed",
      error: REFUSAL,
      providerRefusal: true,
    });
  }
  async function refusedTurn(
    h: Harness,
    id: string,
    keyless: boolean,
    text = "work",
  ): Promise<void> {
    const s = await memberTurn(h, id, text, "claude", false);
    refuse(s, keyless);
    await waitUntil(() => stateOf(h, id) !== "thinking", "turn ended");
  }

  it("writes the notice in place of the error, without sign-in cards, for an agent the office did not seed", async () => {
    const h = openCodeHarness();
    const info = await spawn(h, "opencode", { modelFamily: FREE });
    await refusedTurn(h, info.id, true);
    await settle();
    expect(notices(h, info.id)).toHaveLength(1);
    expect(notices(h, info.id)[0].kind).toBe("system");
    expect(notices(h, info.id)[0].metadata?.providerLogins).toBeUndefined();
    // With no card under it, the notice keeps the text that gives the fix.
    expect(notices(h, info.id)[0].message).toEqual([{ key: NOTICE_WITH_FIX }]);
    expect(errors(h, info.id)).toEqual([]);
    expect(stateOf(h, info.id)).toBe("waiting_for_response");
  });

  // Task 1b57a9a2 (Nil at sign-off): on an office free model the sign-in
  // card gives the fix, so the notice says only that the limit is used up.
  it("writes the notice without the fix above the sign-in cards on an office free model", async () => {
    const h = openCodeHarness();
    const info = await spawn(h, "opencode", { modelFamily: FREE });
    h.mgr.setOfficeFreeModel(info.id, FREE);
    await refusedTurn(h, info.id, true);
    await settle();
    expect(notices(h, info.id)).toHaveLength(1);
    const [notice] = notices(h, info.id);
    expect([...(notice.metadata?.providerLogins ?? [])].sort()).toEqual([
      "claude",
      "codex",
    ]);
    expect(notice.message).toEqual([{ key: NOTICE_ABOVE_CARD }]);
    // The English text is the short entry's, not the one with the fix.
    expect(notice.content).toBe(english.t(NOTICE_ABOVE_CARD));
    expect(notice.content).not.toBe(english.t(NOTICE_WITH_FIX));
  });

  it("keeps OpenCode's error, and no notice, on a server with a key", async () => {
    const h = openCodeHarness();
    const info = await spawn(h, "opencode", { modelFamily: FREE });
    h.mgr.setOfficeFreeModel(info.id, FREE);
    await refusedTurn(h, info.id, false);
    await settle();
    expect(notices(h, info.id)).toEqual([]);
    expect(errors(h, info.id)).toHaveLength(1);
    expect(stateOf(h, info.id)).toBe("error");
  });

  // Note 1 of the task: the member's own key falls back to the office key
  // as today (task 2008c993), with no notice next to it.
  it("adds no notice when the member's key falls back to the office key", async () => {
    writeManagedUserEnv(aliceId(), { OPENCODE_API_KEY: MEMBER_KEY });
    const h = openCodeHarness();
    const info = await spawn(h, "opencode", { modelFamily: FREE });
    const s = await memberTurn(h, info.id, "work", "claude", false);
    expect(accountOf(s, "opencode")).toBe(MEMBER_KEY);
    refuse(s, false);
    await waitUntil(() => continuesTo(h, info.id) === 1, "continue sent");
    await settle();
    expect(notices(h, info.id)).toEqual([]);
  });

  // A turn the member stops after the refusal ends with no turn_completed:
  // the next turn's own failure still gets its error line.
  it("shows the error of the next turn after a refused turn was stopped", async () => {
    const h = openCodeHarness();
    const info = await spawn(h, "opencode", { modelFamily: FREE });
    const s = await memberTurn(h, info.id, "work", "claude", false);
    s.push({ kind: "usage_limit_stop", freeLimit: { keyless: true } });
    await settle();
    await h.mgr.abort(info.id);
    await waitUntil(
      () => stateOf(h, info.id) === "waiting_for_response",
      "stopped",
    );
    const next = await memberTurn(h, info.id, "next", "claude", false);
    next.push({ kind: "turn_completed", status: "failed", error: "Boom." });
    await waitUntil(() => stateOf(h, info.id) !== "thinking", "turn ended");
    await settle();
    expect(errors(h, info.id).map((e) => e.content)).toEqual(["Boom."]);
  });

  // Note 5 of the task: the topic's one-shot on the same free model only
  // spends the quota again, so an office-seeded agent skips it for
  // OPENCODE_FALLBACK_RETRY_MS after a refusal.
  describe("the topic", () => {
    // An empty label keeps the topic empty, so each message asks again.
    function topicHarness() {
      const asked = { count: 0 };
      const h = openCodeHarness((prompt) => {
        if (prompt.includes("topic label")) asked.count++;
        return "";
      });
      return { h, asked };
    }
    async function answeredTurn(h: Harness, id: string, text: string) {
      const s = await memberTurn(h, id, text, "claude", false);
      await endTurn(h, id, s);
    }

    it("waits OPENCODE_FALLBACK_RETRY_MS after a refusal on an office-seeded agent", async () => {
      const { h, asked } = topicHarness();
      const info = await spawn(h, "opencode", { modelFamily: FREE });
      h.mgr.setOfficeFreeModel(info.id, FREE);
      await refusedTurn(h, info.id, true);
      await settle();
      const before = asked.count;
      expect(before).toBeGreaterThan(0);
      await answeredTurn(h, info.id, "again");
      await settle();
      expect(asked.count).toBe(before);
      await h.office.clock.advance(OPENCODE_FALLBACK_RETRY_MS + 1);
      await answeredTurn(h, info.id, "later");
      await waitUntil(() => asked.count === before + 1, "topic asked again");
    });

    it("does not wait on an agent the office did not seed", async () => {
      const { h, asked } = topicHarness();
      const info = await spawn(h, "opencode", { modelFamily: FREE });
      await refusedTurn(h, info.id, true);
      await settle();
      const before = asked.count;
      await answeredTurn(h, info.id, "again");
      await waitUntil(() => asked.count === before + 1, "topic asked again");
    });
  });

  // Task a1e5ea01: the limit is per network, so one refusal on any agent is
  // the office's (server/opencode-free-limit.ts), read by the Model providers
  // tab. The record's own window rules are in server/opencode-free-limit.test.ts.
  describe("the office-wide record", () => {
    it("records a turn's refusal, with or without a key, at the manager's clock", async () => {
      for (const keyless of [true, false]) {
        const h = openCodeHarness();
        const info = await spawn(h, "opencode", { modelFamily: FREE });
        expect(h.mgr.openCodeFreeLimit.since()).toBeNull();
        await h.office.clock.advance(5 * 60 * 1000);
        const at = h.office.clock.now();
        await refusedTurn(h, info.id, keyless);
        expect({ keyless, since: h.mgr.openCodeFreeLimit.since() }).toEqual({
          keyless,
          since: at,
        });
      }
    });

    it("records a refusal of the topic's one-shot", async () => {
      const h = openCodeHarness((prompt) => {
        if (prompt.includes("topic label")) throw new OpenCodeFreeLimitError();
        return "";
      });
      const info = await spawn(h, "opencode", { modelFamily: FREE });
      expect(h.mgr.openCodeFreeLimit.since()).toBeNull();
      const s = await memberTurn(h, info.id, "work", "claude", false);
      await endTurn(h, info.id, s);
      await waitUntil(
        () => h.mgr.openCodeFreeLimit.since() !== null,
        "topic refusal recorded",
      );
      expect(h.mgr.openCodeFreeLimit.since()).toBe(h.office.clock.now());
    });
  });
});

// Which sign-in the agent runs on (task 0ae91893): its member's own
// ("individual") or the office's ("office"). The subscription reading says
// it, and the agent's next turn says when it changes.
describe("the sign-in an agent runs on", () => {
  // Credentials in the run's env would decide the sign-in for every case.
  const NO_CREDENTIAL = {
    ANTHROPIC_API_KEY: "",
    ANTHROPIC_AUTH_TOKEN: "",
    CLAUDE_CODE_OAUTH_TOKEN: "",
    CODEX_API_KEY: "",
    OPENAI_API_KEY: "",
  };
  beforeEach(() => setTestManagedOfficeEnv(NO_CREDENTIAL));

  const signIn = async (h: Harness, id: string) =>
    (await h.mgr.getAgentSubscriptionUsage(id)).signIn;

  const blocksTo = (h: Harness, id: string) => sentTo(h, id).flatMap(blocksIn);
  const sentWith = (h: Harness, id: string, text: string) =>
    sentTo(h, id).find((t) => t.endsWith(text));

  async function turn(h: Harness, id: string, text: string): Promise<string> {
    void h.mgr.sendMessage(id, text, "Alice");
    await waitUntil(() => !!sentWith(h, id, text), `"${text}" sent`);
    return sentWith(h, id, text)!;
  }

  // The continue on the office sign-in is refused by the member usage cap,
  // so the notice armed by the move waits for the next send.
  function refuseOffice(): void {
    setMemberUsageCapForTests(
      createMemberUsageCap({
        reader: {
          async read() {
            return {
              kind: "weekly",
              usedPercent: 99,
              resetsAtMs: Date.now() + WEEK_MS / 2,
              observedAtMs: Date.now(),
            };
          },
          invalidate() {},
          close() {},
        },
        officeDir: (provider) => officeDir(provider),
        load: () => true,
        save: () => {},
        loadShare: () => 80,
        saveShare: () => {},
      }),
    );
  }
  async function movedButNotSent(h: Harness): Promise<string> {
    refuseOffice();
    const info = await spawn(h);
    const s = await memberTurn(h, info.id, "work");
    stopTurn(s, "claude", { resetsAtMs: h.office.clock.now() + HOUR });
    await waitUntil(
      () => lines(h, info.id, TO_OFFICE).length === 1,
      "moved to the office",
    );
    await waitUntil(
      () => h.logs.some((e) => e.agentId === info.id && e.kind === "error"),
      "the cap refused the continue",
    );
    await waitUntil(
      () => stateOf(h, info.id) === "waiting_for_response",
      "at rest",
    );
    expect(continuesTo(h, info.id)).toBe(0);
    setMemberUsageCapForTests(null);
    return info.id;
  }

  describe("the reading", () => {
    for (const engine of ["claude", "codex"] as const) {
      it(`${engine}: her own sign-in, the office's after the stop, and her own again after the reset`, async () => {
        const h = makeHarness();
        const info = await spawn(h, engine);
        expect(await signIn(h, info.id)).toBe("individual");
        const reset = h.office.clock.now() + HOUR;
        const { after } = await toOffice(h, info.id, engine, reset);
        expect(await signIn(h, info.id)).toBe("office");
        await endTurn(h, info.id, after);

        // No live session: the sign-in its next turn starts on.
        expect(await h.mgr.demoteToLazy(info.id)).toBe(true);
        expect(await signIn(h, info.id)).toBe("office");
        await h.office.clock.advance(reset - h.office.clock.now());
        expect(await signIn(h, info.id)).toBe("individual");
        await turn(h, info.id, "later");
        expect(await signIn(h, info.id)).toBe("individual");
      });

      it(`${engine}: another agent of hers reads the session it runs, then the sign-in its next turn starts on`, async () => {
        const h = makeHarness();
        const b = await spawn(h, engine, { name: "B" });
        const s = await memberTurn(h, b.id, "first", engine);
        await endTurn(h, b.id, s);
        const a = await spawn(h, engine, { name: "A" });
        await toOffice(h, a.id, engine, h.office.clock.now() + HOUR);

        // B's live session is still on her own sign-in.
        expect(accountOf(s, engine)).toBe(memberDir(engine));
        expect(await signIn(h, b.id)).toBe("individual");
        expect(await h.mgr.demoteToLazy(b.id)).toBe(true);
        expect(await signIn(h, b.id)).toBe("office");
      });
    }

    it("an agent whose member has no own sign-in, or that has no member, reads office", async () => {
      personal.claude = false;
      setTestManagedOfficeEnv({
        ...NO_CREDENTIAL,
        CLAUDE_CONFIG_DIR: officeDir("claude"),
      });
      const h = makeHarness();
      for (const owner of ["alice", null] as const) {
        const info = await spawn(h, "claude", {
          name: `Owner ${owner}`,
          owner,
        });
        expect({ owner, before: await signIn(h, info.id) }).toEqual({
          owner,
          before: "office",
        });
        await turn(h, info.id, `hello ${owner}`);
        expect({ owner, live: await signIn(h, info.id) }).toEqual({
          owner,
          live: "office",
        });
      }
    });

    // A token in the env that the engine signs in with picks the account
    // whatever the folder: the one who set it pays. (A Claude key in
    // Variables reaches only commands: task 36683fb5.)
    const CLAUDE_TOKEN = "CLAUDE_CODE_OAUTH_TOKEN";
    it("claude: a token she set reads individual without her own sign-in", async () => {
      personal.claude = false;
      writeManagedUserEnv(aliceId(), { [CLAUDE_TOKEN]: "alice-key" });
      const h = makeHarness();
      const info = await spawn(h, "claude");
      expect(await signIn(h, info.id)).toBe("individual");
      await turn(h, info.id, "hello");
      expect(await signIn(h, info.id)).toBe("individual");
    });

    it("claude: a token the office set reads office beside her own sign-in", async () => {
      setTestManagedOfficeEnv({
        ...NO_CREDENTIAL,
        [CLAUDE_TOKEN]: "office-key",
      });
      const h = makeHarness();
      const info = await spawn(h, "claude");
      expect(await signIn(h, info.id)).toBe("office");
      await turn(h, info.id, "hello");
      // The session runs in her own folder, but on the office's token.
      expect(
        accountOf(
          sessionWith(h, info.id, (t) => t.endsWith("hello")),
          "claude",
        ),
      ).toBe(memberDir("claude"));
      expect(await signIn(h, info.id)).toBe("office");
    });

    // Codex signs in with no key from the env (task b34bf45c): a model key
    // in Variables picks no account, and the folder decides.
    it("codex: a model key in Variables picks no account: hers reads office without her own sign-in, the office's reads individual beside it", async () => {
      personal.codex = false;
      writeManagedUserEnv(aliceId(), {
        OPENAI_API_KEY: "alice-key",
        CODEX_API_KEY: "alice-key-2",
      });
      const h = makeHarness();
      const mine = await spawn(h, "codex");
      expect(await signIn(h, mine.id)).toBe("office");
      await turn(h, mine.id, "hello");
      expect(await signIn(h, mine.id)).toBe("office");

      removeManagedUserEnv(aliceId());
      personal.codex = true;
      setTestManagedOfficeEnv({
        ...NO_CREDENTIAL,
        OPENAI_API_KEY: "office-key",
        CODEX_API_KEY: "office-key-2",
      });
      const h2 = makeHarness();
      const theirs = await spawn(h2, "codex", { name: "Second agent" });
      expect(await signIn(h2, theirs.id)).toBe("individual");
      await turn(h2, theirs.id, "hello again");
      expect(await signIn(h2, theirs.id)).toBe("individual");
    });

    it("opencode: her key reads individual, and the office key office", async () => {
      writeManagedUserEnv(aliceId(), { OPENCODE_API_KEY: MEMBER_KEY });
      const h = makeHarness(makeOffice(), [], {
        capabilities: getBackend("opencode").capabilities,
      });
      const info = await spawn(h, "opencode");
      expect(await signIn(h, info.id)).toBe("individual");
      const s = await memberTurn(h, info.id, "work", "claude", false);
      expect(accountOf(s, "opencode")).toBe(MEMBER_KEY);
      expect(await signIn(h, info.id)).toBe("individual");
      s.push({ kind: "usage_limit_stop" });
      s.push({
        kind: "turn_completed",
        status: "failed",
        error: "Quota exceeded for this plan.",
      });
      await waitUntil(() => continuesTo(h, info.id) === 1, "continue sent");
      expect(accountOf(sessionWith(h, info.id, isContinue), "opencode")).toBe(
        OFFICE_KEY,
      );
      expect(await signIn(h, info.id)).toBe("office");

      // Without a key of hers, the office key.
      removeManagedUserEnv(aliceId());
      setTestManagedOfficeEnv({
        ...NO_CREDENTIAL,
        OPENCODE_API_KEY: OFFICE_KEY,
      });
      const other = await spawn(h, "opencode", { name: "Other" });
      expect(await signIn(h, other.id)).toBe("office");
    });
  });

  // An agent with no live session shows the reading of the account its next
  // turn runs on, and names that sign-in (task 98d8e31a). Each account's
  // reading is taken by an agent running there.
  describe("the reading of an agent with no session", () => {
    const OFFICE_PERCENT = 39;
    const HER_PERCENT = 12;
    // The office's own agents run in the office account folders.
    beforeEach(() =>
      setTestManagedOfficeEnv({
        ...NO_CREDENTIAL,
        CLAUDE_CONFIG_DIR: officeDir("claude"),
        CODEX_HOME: officeDir("codex"),
      }),
    );

    // Every session reads `percent` (null: nothing learned).
    function readings() {
      let percent: number | null = null;
      // Readings order by when they are taken, not by the wall clock at
      // commit, which can step back (task d9d4b821).
      let last = 0;
      const subscriptionUsage = async (): Promise<SubscriptionUsageResult> =>
        percent === null
          ? { kind: "unknown" }
          : {
              kind: "usage",
              observedAtMs: (last = Math.max(Date.now(), last + 1)),
              usage: {
                plan: "max",
                windows: [
                  {
                    label: "Weekly",
                    shortLabel: "WK",
                    durationMins: 10080,
                    usedPercent: percent,
                    resetsAtMs: null,
                  },
                ],
              },
            };
      return {
        opts: { subscriptionUsage },
        set: (next: number | null) => {
          percent = next;
        },
      };
    }
    type Readings = ReturnType<typeof readings>;

    // The reply, and the agent's info after it. `idle`: the reply was served
    // with no live session.
    async function view(h: Harness, id: string) {
      const reply = await h.mgr.getAgentSubscriptionUsage(id);
      const info = h.mgr.getAgent(id);
      return {
        signIn: reply.signIn,
        percent: reply.available ? reply.windows[0]?.usedPercent : null,
        notMeasured: !reply.available && reply.reason === "not_yet_measured",
        idle:
          reply.available &&
          reply.freshness === "cached" &&
          reply.staleReason === "no_session",
        infoSignIn: info?.signIn,
        infoPercent: info?.subscriptionUsage?.windows[0]?.usedPercent ?? null,
      };
    }
    const office = {
      signIn: "office",
      percent: OFFICE_PERCENT,
      notMeasured: false,
      idle: true,
      infoSignIn: "office",
      infoPercent: OFFICE_PERCENT,
    } as const;
    const hers = {
      signIn: "individual",
      percent: HER_PERCENT,
      notMeasured: false,
      idle: true,
      infoSignIn: "individual",
      infoPercent: HER_PERCENT,
    } as const;

    // A turn on `owner`'s account that reads `percent`.
    async function takeReading(
      h: Harness,
      r: Readings,
      engine: Engine,
      owner: "alice" | null,
      name = owner ? "Her taker" : "Office taker",
    ): Promise<void> {
      const taker = await spawn(h, engine, { name, owner });
      r.set(owner ? HER_PERCENT : OFFICE_PERCENT);
      const s = await memberTurn(h, taker.id, `reading ${owner}`, engine);
      expect(accountOf(s, engine)).toBe(
        owner ? memberDir(engine) : officeDir(engine),
      );
      await endTurn(h, taker.id, s);
      r.set(null);
    }

    // An agent of hers stops on her own sign-in, continues on the office's,
    // and rests with no session.
    async function restsOnOffice(
      h: Harness,
      engine: Engine,
    ): Promise<{ id: string; sessionId: string; reset: number }> {
      const info = await spawn(h, engine);
      const reset = h.office.clock.now() + HOUR;
      const { after } = await toOffice(h, info.id, engine, reset);
      expect(accountOf(after, engine)).toBe(officeDir(engine));
      await endTurn(h, info.id, after);
      expect(await h.mgr.demoteToLazy(info.id)).toBe(true);
      expect(persisted(info.id)?.officeFallback).toBe(true);
      // Its conversation is in the office account folder.
      if (engine === "claude")
        expect(getSessionClaudeConfigDir(info.id, after.sessionId)).toBe(
          officeDir("claude"),
        );
      expect(
        conversationAt(engine, officeDir(engine), after.sessionId),
      ).not.toBeNull();
      return { id: info.id, sessionId: after.sessionId, reset };
    }

    for (const engine of ["claude", "codex"] as const) {
      it(`${engine}: the office's reading while her fallback lasts, and hers when it ends with no event`, async () => {
        const r = readings();
        const h = makeHarness(makeOffice(), [], r.opts);
        await takeReading(h, r, engine, "alice");
        await takeReading(h, r, engine, null);
        const { id, sessionId, reset } = await restsOnOffice(h, engine);
        expect(await view(h, id)).toEqual(office);

        // The entry ends by time alone. The conversation is still in the
        // office folder; the next turn moves it home.
        const sent = sentTo(h, id).length;
        await h.office.clock.advance(reset - h.office.clock.now());
        expect(h.office.store.entry(aliceId(), engine)).toBeNull();
        expect(await view(h, id)).toEqual(hers);
        expect(sentTo(h, id).length).toBe(sent);
        expect(h.mgr.getCurrentSessionId(id)).toBe(sessionId);
        expect(persisted(id)?.officeFallback).toBe(true);

        // Her fallback starts and ends again by time. Nobody reads the
        // agent: a new reading of her account reaches its info, and the
        // sign-in moves with it.
        const reset2 = h.office.clock.now() + HOUR;
        h.office.store.start(aliceId(), engine, { until: reset2 });
        expect(await view(h, id)).toEqual(office);
        await h.office.clock.advance(reset2 - h.office.clock.now());
        await takeReading(h, r, engine, "alice", "Her second taker");
        expect({
          signIn: h.mgr.getAgent(id)?.signIn,
          percent:
            h.mgr.getAgent(id)?.subscriptionUsage?.windows[0]?.usedPercent,
        }).toEqual({ signIn: "individual", percent: HER_PERCENT });

        // That next turn runs on her own sign-in.
        await turn(h, id, "later");
        expect(
          accountOf(
            sessionWith(h, id, (t) => t.endsWith("later")),
            engine,
          ),
        ).toBe(memberDir(engine));
      });

      it(`${engine}: the office fallback switched off and on with no event moves the reading with it`, async () => {
        const r = readings();
        const h = makeHarness(makeOffice(), [], r.opts);
        await takeReading(h, r, engine, "alice");
        await takeReading(h, r, engine, null);
        const { id, sessionId } = await restsOnOffice(h, engine);
        expect(await view(h, id)).toEqual(office);
        h.office.store.setEnabled(false);
        expect(await view(h, id)).toEqual(hers);
        h.office.store.setEnabled(true);
        expect(await view(h, id)).toEqual(office);
        expect(h.mgr.getCurrentSessionId(id)).toBe(sessionId);
      });
    }

    it("claude: her own account has no reading yet: not measured, never the office's", async () => {
      const r = readings();
      const h = makeHarness(makeOffice(), [], r.opts);
      await takeReading(h, r, "claude", null);
      const { id, sessionId, reset } = await restsOnOffice(h, "claude");
      expect(await view(h, id)).toEqual(office);
      const sent = sentTo(h, id).length;
      await h.office.clock.advance(reset - h.office.clock.now());
      expect(await view(h, id)).toEqual({
        signIn: "individual",
        percent: null,
        notMeasured: true,
        idle: false,
        infoSignIn: "individual",
        infoPercent: null,
      });
      expect(sentTo(h, id).length).toBe(sent);
      expect(h.mgr.getCurrentSessionId(id)).toBe(sessionId);
    });

    // A conversation born in the office folder before she had her own
    // sign-in (task e4de1be4): once she signs in, its reading is hers, and
    // its next turn moves it there.
    for (const engine of ["claude", "codex"] as const) {
      it(`${engine}: a conversation kept in the office folder from before her own sign-in reads hers, and its next turn moves there`, async () => {
        const r = readings();
        const h = makeHarness(makeOffice(), [], r.opts);
        personal[engine] = false;
        const info = await spawn(h, engine, { name: "Old" });
        r.set(OFFICE_PERCENT);
        const s = await memberTurn(h, info.id, "before", engine);
        expect(accountOf(s, engine)).toBe(officeDir(engine));
        await endTurn(h, info.id, s);
        r.set(null);
        expect(await h.mgr.demoteToLazy(info.id)).toBe(true);

        personal[engine] = true;
        h.mgr.providerAccountChanged(engine, memberDir(engine));
        await takeReading(h, r, engine, "alice");
        if (engine === "claude")
          expect(getSessionClaudeConfigDir(info.id, s.sessionId)).toBe(
            officeDir("claude"),
          );
        expect(
          conversationAt(engine, officeDir(engine), s.sessionId),
        ).not.toBeNull();
        expect(persisted(info.id)?.officeFallback).toBeFalsy();
        expect(h.office.store.entry(aliceId(), engine)).toBeNull();
        expect(await view(h, info.id)).toEqual(hers);

        await turn(h, info.id, "after");
        expect(
          accountOf(
            sessionWith(h, info.id, (t) => t.endsWith("after")),
            engine,
          ),
        ).toBe(memberDir(engine));
      });
    }

    // Her fallback starts while this agent rests in her own folder: its
    // next turn moves to the office's sign-in, and its pill shows that at
    // once.
    it("claude: an agent resting on her own sign-in shows the office's reading when her fallback starts", async () => {
      const r = readings();
      const h = makeHarness(makeOffice(), [], r.opts);
      await takeReading(h, r, "claude", null);
      const b = await spawn(h, "claude", { name: "B" });
      r.set(HER_PERCENT);
      const s = await memberTurn(h, b.id, "first");
      await endTurn(h, b.id, s);
      r.set(null);
      expect(await h.mgr.demoteToLazy(b.id)).toBe(true);
      expect(await view(h, b.id)).toEqual(hers);

      const a = await spawn(h, "claude", { name: "A" });
      await toOffice(h, a.id, "claude", h.office.clock.now() + HOUR);
      expect(getSessionClaudeConfigDir(b.id, s.sessionId)).toBe(
        memberDir("claude"),
      );
      // Before anyone reads B.
      expect(h.mgr.getAgent(b.id)?.signIn).toBe("office");
      expect(
        h.mgr.getAgent(b.id)?.subscriptionUsage?.windows[0]?.usedPercent,
      ).toBe(OFFICE_PERCENT);
      expect(await view(h, b.id)).toEqual(office);
    });
  });

  describe("the notice", () => {
    for (const engine of ["claude", "codex"] as const) {
      it(`${engine}: the agent that stopped is told once on the continue, and once when it moves back`, async () => {
        const h = makeHarness();
        const info = await spawn(h, engine);
        const reset = h.office.clock.now() + HOUR;
        const { after } = await toOffice(h, info.id, engine, reset);
        const continued = texts(after).find(isContinue)!;
        // One account note on the continue: the block, not a second one in
        // the continue text.
        expect(blocksIn(continued)).toHaveLength(1);
        const out = blocksIn(continued)[0];
        expect(out).toContain("office");
        await endTurn(h, info.id, after);

        // Still on the office sign-in: no new block.
        expect(blocksIn(await turn(h, info.id, "again"))).toEqual([]);
        await endTurn(
          h,
          info.id,
          sessionWith(h, info.id, (t) => t.endsWith("again"))!,
        );

        await h.office.clock.advance(reset - h.office.clock.now());
        const later = await turn(h, info.id, "later");
        expect(lines(h, info.id, BACK)).toHaveLength(1);
        expect(blocksIn(later)).toHaveLength(1);
        const back = blocksIn(later)[0];
        expect(back).not.toContain("office");
        await endTurn(
          h,
          info.id,
          sessionWith(h, info.id, (t) => t.endsWith("later"))!,
        );

        expect(blocksIn(await turn(h, info.id, "after"))).toEqual([]);
        expect(blocksTo(h, info.id)).toEqual([out, back]);
      });

      it(`${engine}: another agent of hers is told at the turn that moves it`, async () => {
        const h = makeHarness();
        const b = await spawn(h, engine, { name: "B" });
        const s = await memberTurn(h, b.id, "first", engine);
        await endTurn(h, b.id, s);
        const a = await spawn(h, engine, { name: "A" });
        const { after } = await toOffice(
          h,
          a.id,
          engine,
          h.office.clock.now() + HOUR,
        );
        const out = blocksIn(texts(after).find(isContinue)!);
        expect(out).toHaveLength(1);

        expect(blocksTo(h, b.id)).toEqual([]);
        const moved = await turn(h, b.id, "from Alice");
        expect(lines(h, b.id, TO_OFFICE)).toHaveLength(1);
        expect(blocksIn(moved)).toEqual(out);
        await endTurn(
          h,
          b.id,
          sessionWith(h, b.id, (t) => t.endsWith("from Alice"))!,
        );
        expect(blocksIn(await turn(h, b.id, "again"))).toEqual([]);
      });
    }

    it("a notice not yet sent is withdrawn when the agent moves back first", async () => {
      const h = makeHarness();
      const id = await movedButNotSent(h);
      await h.office.clock.advance(HOUR);
      const later = await turn(h, id, "later");
      expect(lines(h, id, BACK)).toHaveLength(1);
      expect(blocksIn(later)).toEqual([]);
      expect(blocksTo(h, id)).toEqual([]);
    });

    it("a notice not yet sent survives a new conversation", async () => {
      const h = makeHarness();
      const id = await movedButNotSent(h);
      await h.mgr.newConversation(id);
      const fresh = await turn(h, id, "fresh");
      expect(sessionWith(h, id, (t) => t.endsWith("fresh"))?.isResume).toBe(
        false,
      );
      expect(blocksIn(fresh)).toHaveLength(1);
      expect(blocksIn(fresh)[0]).toContain("office");
      expect(blocksTo(h, id)).toHaveLength(1);
    });
  });

  // The usage pill reads the sign-in from the agent's info (task a715382d).
  // The info follows each change without a reading asked for, and an
  // unchanged sign-in sends no update.
  describe("on the agent's info", () => {
    const infoOf = (h: Harness, id: string) => h.mgr.getAgent(id)?.signIn;
    const updatesOf = (h: Harness, id: string) =>
      h.signIns.filter((u) => u.agentId === id).map((u) => u.signIn);

    for (const engine of ["claude", "codex"] as const) {
      it(`${engine}: follows the move to the office sign-in and back, with one update per change`, async () => {
        const h = makeHarness();
        const info = await spawn(h, engine);
        expect(infoOf(h, info.id)).toBe("individual");
        const reset = h.office.clock.now() + HOUR;
        const { after } = await toOffice(h, info.id, engine, reset);
        expect(infoOf(h, info.id)).toBe("office");
        await endTurn(h, info.id, after);

        // Still on the office sign-in: a turn and a reading change nothing.
        await turn(h, info.id, "again");
        await endTurn(
          h,
          info.id,
          sessionWith(h, info.id, (t) => t.endsWith("again"))!,
        );
        expect(await signIn(h, info.id)).toBe("office");

        await h.office.clock.advance(reset - h.office.clock.now());
        await turn(h, info.id, "later");
        expect(infoOf(h, info.id)).toBe("individual");
        expect(await signIn(h, info.id)).toBe("individual");
        expect(updatesOf(h, info.id)).toEqual([
          "individual",
          "office",
          "individual",
        ]);
      });

      it(`${engine}: another agent of hers moves at its release, before anyone reads it`, async () => {
        const h = makeHarness();
        const b = await spawn(h, engine, { name: "B" });
        const s = await memberTurn(h, b.id, "first", engine);
        await endTurn(h, b.id, s);
        const a = await spawn(h, engine, { name: "A" });
        await toOffice(h, a.id, engine, h.office.clock.now() + HOUR);

        // B's live session is still on her own sign-in.
        expect(infoOf(h, b.id)).toBe("individual");
        expect(await h.mgr.demoteToLazy(b.id)).toBe(true);
        expect(infoOf(h, b.id)).toBe("office");
        expect(await signIn(h, b.id)).toBe("office");
        expect(updatesOf(h, b.id)).toEqual(["individual", "office"]);
      });
    }

    // The stop of one agent moves the next turn of every agent of hers on
    // that engine. One with no session shows it at once.
    it("an agent of hers with no session moves when another one stops", async () => {
      const h = makeHarness();
      const b = await spawn(h, "claude", { name: "B" });
      const s = await memberTurn(h, b.id, "first");
      await endTurn(h, b.id, s);
      expect(await h.mgr.demoteToLazy(b.id)).toBe(true);
      expect(infoOf(h, b.id)).toBe("individual");
      const a = await spawn(h, "claude", { name: "A" });
      await toOffice(h, a.id, "claude", h.office.clock.now() + HOUR);
      expect(infoOf(h, b.id)).toBe("office");
      expect(await signIn(h, b.id)).toBe("office");
    });

    it("another agent of hers moves when its process ends by itself", async () => {
      const h = makeHarness();
      const b = await spawn(h, "claude", { name: "B" });
      const s = await memberTurn(h, b.id, "first");
      await endTurn(h, b.id, s);
      const a = await spawn(h, "claude", { name: "A" });
      await toOffice(h, a.id, "claude", h.office.clock.now() + HOUR);
      expect(infoOf(h, b.id)).toBe("individual");
      s.endStream();
      await waitUntil(() => infoOf(h, b.id) === "office", "B on office");
      expect(await signIn(h, b.id)).toBe("office");
    });

    it("a sign-out of her own account moves the agent to office", async () => {
      const h = makeHarness();
      const info = await spawn(h);
      expect(infoOf(h, info.id)).toBe("individual");
      personal.claude = false;
      h.mgr.providerAccountChanged("claude", memberDir("claude"));
      expect(infoOf(h, info.id)).toBe("office");
      expect(await signIn(h, info.id)).toBe("office");
    });

    it("an office key set while the agent has no session moves it to office", async () => {
      const h = makeHarness();
      const info = await spawn(h);
      await turn(h, info.id, "hello");
      await endTurn(
        h,
        info.id,
        sessionWith(h, info.id, (t) => t.endsWith("hello"))!,
      );
      expect(await h.mgr.demoteToLazy(info.id)).toBe(true);
      expect(infoOf(h, info.id)).toBe("individual");
      setTestManagedOfficeEnv({
        ...NO_CREDENTIAL,
        CLAUDE_CODE_OAUTH_TOKEN: "office-token",
      });
      h.mgr.envChanged("all");
      expect(infoOf(h, info.id)).toBe("office");
      expect(await signIn(h, info.id)).toBe("office");
    });

    it("a move the cap stopped before the continue shows at once", async () => {
      const h = makeHarness();
      const id = await movedButNotSent(h);
      expect(infoOf(h, id)).toBe("office");
      expect(updatesOf(h, id)).toEqual(["individual", "office"]);
      expect(await signIn(h, id)).toBe("office");
    });

    it("a restored agent has the sign-in it boots on, before anyone reads it", async () => {
      const h1 = makeHarness();
      const info = await spawn(h1);
      expect(infoOf(h1, info.id)).toBe("individual");
      // Signed out while the server was down: a value carried over from
      // before the restart would still say individual.
      personal.claude = false;
      const h2 = makeHarness(h1.office, loadAgents());
      await h2.mgr.restoreAgents();
      expect(infoOf(h2, info.id)).toBe("office");
      expect(await signIn(h2, info.id)).toBe("office");
    });
  });
});

// Task a034e4cc: the topic and the conversation summary are one-shot prompts
// (sonnet for Claude, the agent's model for Codex). They run on the account
// the agent's turns run on, or on the office's when the member's fallback
// covers the one-shot's model, so they label wherever the agent can run.
describe("the topic and summary one-shots", () => {
  const SUMMARY_SYSTEM = buildSummaryPrompt(null, []).systemPrompt;
  type OneShotCall = {
    kind: "topic" | "summary";
    account: string | undefined;
    family: string;
  };

  // Records each one-shot and answers it: the next reply of its kind, or a
  // label / a paragraph when the list is used up.
  function recorder(
    engine: Engine,
    replies: { topic?: (string | Error)[]; summary?: (string | Error)[] } = {},
  ) {
    const calls: OneShotCall[] = [];
    const oneShot: FakeBackendConfig["oneShot"] = async (_prompt, opts) => {
      const kind = opts.systemPrompt === SUMMARY_SYSTEM ? "summary" : "topic";
      calls.push({
        kind,
        account:
          engine === "codex"
            ? opts.env?.CODEX_HOME
            : opts.env?.CLAUDE_CONFIG_DIR,
        family: opts.modelFamily ?? "",
      });
      const reply = replies[kind]?.shift();
      if (reply instanceof Error) throw reply;
      return reply ?? (kind === "summary" ? "A paragraph" : "A label");
    };
    const of = (kind: OneShotCall["kind"]) =>
      calls.filter((c) => c.kind === kind);
    return {
      oneShot,
      topics: () => of("topic"),
      summaries: () => of("summary"),
    };
  }

  // A signed-in account folder, as each engine's sign-in check reads it.
  const credentials = (engine: Engine, dir: string) =>
    join(dir, engine === "claude" ? ".credentials.json" : "auth.json");
  function signedIn(engine: Engine, dir: string) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(credentials(engine, dir), "{}");
  }

  // Both of Alice's accounts signed in, with no API key from the box's own
  // environment to stand in for a sign-in.
  function office(engines: Engine[] = ["claude", "codex"]) {
    setTestManagedOfficeEnv({
      ANTHROPIC_API_KEY: "",
      ANTHROPIC_AUTH_TOKEN: "",
      CLAUDE_CODE_OAUTH_TOKEN: "",
      OPENAI_API_KEY: "",
    });
    for (const engine of engines) {
      signedIn(engine, memberDir(engine));
      signedIn(engine, officeDir(engine));
    }
  }

  // A one-shot that should NOT start gets this long to show up.
  const quiet = () => sleep(150);

  // One member turn that runs to its end.
  async function turn(h: Harness, id: string, text: string, engine: Engine) {
    const s = await memberTurn(h, id, text, engine);
    await endTurn(h, id, s);
    return s;
  }

  for (const engine of ["claude", "codex"] as const) {
    it(`${engine}: after a stop moves the agent, its topic and summary run on the office sign-in`, async () => {
      office();
      const rec = recorder(engine);
      const h = makeHarness(undefined, [], { oneShot: rec.oneShot });
      const info = await spawn(h, engine);

      // Before the stop, the first message's topic runs on her own sign-in.
      const before = await memberTurn(h, info.id, "work", engine);
      await waitUntil(() => rec.topics().length === 1, "first topic");
      expect(rec.topics()[0].account).toBe(memberDir(engine));
      stopTurn(before, engine, { resetsAtMs: h.office.clock.now() + 5 * HOUR });
      await waitUntil(() => continuesTo(h, info.id) === 1, "continue sent");
      const after = sessionWith(h, info.id, isContinue)!;
      expect(accountOf(after, engine)).toBe(officeDir(engine));
      await endTurn(h, info.id, after);

      h.mgr.resetTopic(info.id);
      await waitUntil(() => rec.topics().length === 2, "refreshed topic");
      expect(rec.topics()[1].account).toBe(officeDir(engine));

      // The summary of the session a new conversation ends.
      await turn(h, info.id, "more", engine);
      expect(rec.summaries()).toHaveLength(0);
      await h.mgr.newConversation(info.id);
      await waitUntil(() => rec.summaries().length === 1, "summary");
      expect(rec.summaries()[0].account).toBe(officeDir(engine));
    });
  }

  // The one-shot's model is sonnet, whatever the agent runs. An entry of one
  // family covers the one-shot by the one-shot's model, not the agent's.
  for (const [family, where] of [
    ["sonnet", "office"],
    ["opus", "own"],
  ] as const) {
    it(`claude: a ${family}-only entry, with a haiku agent on her own sign-in: the topic runs on the ${where} sign-in`, async () => {
      office(["claude"]);
      const rec = recorder("claude");
      const h = makeHarness(undefined, [], { oneShot: rec.oneShot });
      h.office.store.start(aliceId(), "claude", {
        until: h.office.clock.now() + 5 * HOUR,
        family,
      });
      const info = await spawn(h, "claude", { modelFamily: "haiku" });
      const s = await memberTurn(h, info.id, "work");
      // The entry covers no haiku session: the turn runs on her own.
      expect(accountOf(s)).toBe(memberDir("claude"));
      await waitUntil(() => rec.topics().length === 1, "topic");
      expect(rec.topics()[0]).toEqual({
        kind: "topic",
        account: where === "office" ? officeDir("claude") : memberDir("claude"),
        family: "sonnet",
      });
      await endTurn(h, info.id, s);
    });
  }

  it("claude: an opus agent moved by an opus-only stop labels on the office sign-in, where it runs", async () => {
    office(["claude"]);
    const rec = recorder("claude");
    const h = makeHarness(undefined, [], { oneShot: rec.oneShot });
    const info = await spawn(h, "claude", { modelFamily: "opus" });
    const before = await memberTurn(h, info.id, "work");
    await waitUntil(() => rec.topics().length === 1, "first topic");
    stopTurn(before, "claude", {
      resetsAtMs: h.office.clock.now() + 5 * HOUR,
      family: "opus",
    });
    await waitUntil(() => continuesTo(h, info.id) === 1, "continue sent");
    await endTurn(h, info.id, sessionWith(h, info.id, isContinue)!);
    // The entry does not cover the sonnet one-shot; the agent's turns are
    // on the office sign-in.
    expect(h.office.store.entry(aliceId(), "claude")?.family).toBe("opus");
    expect(persisted(info.id)?.officeFallback).toBe(true);

    h.mgr.resetTopic(info.id);
    await waitUntil(() => rec.topics().length === 2, "refreshed topic");
    expect(rec.topics()[1]).toEqual({
      kind: "topic",
      account: officeDir("claude"),
      family: "sonnet",
    });
  });

  it("claude: with the switch off, an entry moves no one-shot", async () => {
    office(["claude"]);
    const rec = recorder("claude");
    const h = makeHarness(undefined, [], { oneShot: rec.oneShot });
    h.office.store.start(aliceId(), "claude", {
      until: h.office.clock.now() + 5 * HOUR,
    });
    h.office.store.setEnabled(false);
    const info = await spawn(h, "claude");
    const s = await memberTurn(h, info.id, "work");
    expect(accountOf(s)).toBe(memberDir("claude"));
    await waitUntil(() => rec.topics().length === 1, "topic");
    expect(rec.topics()[0].account).toBe(memberDir("claude"));
    await endTurn(h, info.id, s);

    // Switched on, the same entry moves the next one-shot.
    h.office.store.setEnabled(true);
    h.mgr.resetTopic(info.id);
    await waitUntil(() => rec.topics().length === 2, "refreshed topic");
    expect(rec.topics()[1].account).toBe(officeDir("claude"));
  });

  // The wait after a failed one-shot belongs to the account it failed on:
  // once the fallback starts, the next message labels at once.
  it("claude: a topic that failed on her own sign-in is tried on the office's at once", async () => {
    office(["claude"]);
    const rec = recorder("claude", {
      topic: [new Error("one-shot timed out"), "Office label"],
    });
    const h = makeHarness(undefined, [], { oneShot: rec.oneShot });
    const info = await spawn(h, "claude");
    const errors = spyOn(console, "error").mockImplementation(() => {});
    try {
      await turn(h, info.id, "first", "claude");
      await waitUntil(() => rec.topics().length === 1, "first topic");
      expect(rec.topics()[0].account).toBe(memberDir("claude"));
      await waitUntil(
        () => h.mgr.getAgent(info.id)?.topicState !== "generating",
        "first topic settled",
      );
      expect(h.mgr.getAgent(info.id)?.topic).toBeNull();

      // Still on her own sign-in, the wait holds.
      await turn(h, info.id, "second", "claude");
      await quiet();
      expect(rec.topics()).toHaveLength(1);

      h.office.store.start(aliceId(), "claude", {
        until: h.office.clock.now() + 5 * HOUR,
      });
      await turn(h, info.id, "third", "claude");
      await waitUntil(() => rec.topics().length === 2, "topic on the office");
      expect(rec.topics()[1].account).toBe(officeDir("claude"));
      await waitUntil(
        () => h.mgr.getAgent(info.id)?.topic === "Office label",
        "office label",
      );
    } finally {
      errors.mockRestore();
    }
  });

  it("claude: a summary that failed on her own sign-in is tried on the office's at once", async () => {
    office(["claude"]);
    const rec = recorder("claude", {
      summary: [new Error("one-shot timed out")],
    });
    const h = makeHarness(undefined, [], { oneShot: rec.oneShot });
    const info = await spawn(h, "claude");
    const errors = spyOn(console, "error").mockImplementation(() => {});
    try {
      const session = async (tag: string) => {
        await turn(h, info.id, `${tag} one`, "claude");
        await turn(h, info.id, `${tag} two`, "claude");
        await h.mgr.newConversation(info.id);
      };
      await session("first");
      await waitUntil(() => rec.summaries().length === 1, "first summary");
      expect(rec.summaries()[0].account).toBe(memberDir("claude"));

      // Still on her own sign-in, the wait holds.
      await session("second");
      await quiet();
      expect(rec.summaries()).toHaveLength(1);

      h.office.store.start(aliceId(), "claude", {
        until: h.office.clock.now() + 5 * HOUR,
      });
      await session("third");
      await waitUntil(() => rec.summaries().length === 2, "office summary");
      expect(rec.summaries()[1].account).toBe(officeDir("claude"));
    } finally {
      errors.mockRestore();
    }
  });

  // The sign-in check before a one-shot reads the account the one-shot
  // runs on.
  for (const engine of ["claude", "codex"] as const) {
    it(`${engine}: on the office sign-in, a signed-out own account does not stop the topic`, async () => {
      office([engine]);
      const rec = recorder(engine);
      const h = makeHarness(undefined, [], { oneShot: rec.oneShot });
      const info = await spawn(h, engine);
      const before = await memberTurn(h, info.id, "work", engine);
      await waitUntil(() => rec.topics().length === 1, "first topic");
      stopTurn(before, engine, { resetsAtMs: h.office.clock.now() + 5 * HOUR });
      await waitUntil(() => continuesTo(h, info.id) === 1, "continue sent");
      await endTurn(h, info.id, sessionWith(h, info.id, isContinue)!);

      // Her own sign-in lapses; the office's holds.
      rmSync(credentials(engine, memberDir(engine)));
      const authed = (
        env: { [key: string]: string | undefined } | undefined,
      ) =>
        engine === "claude"
          ? isClaudeCodeAuthenticated(env)
          : isCodexAuthenticated(env);
      expect(authed(h.mgr.buildEnvForUserId(aliceId()))).toBe(false);
      expect(
        authed({
          ...h.mgr.buildEnvForUserId(aliceId()),
          [engine === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME"]:
            officeDir(engine),
        }),
      ).toBe(true);

      h.mgr.resetTopic(info.id);
      await waitUntil(() => rec.topics().length === 2, "refreshed topic");
      expect(rec.topics()[1].account).toBe(officeDir(engine));
    });
  }
});

// Task 2abdc171 (GitHub #120), task 36683fb5: a Claude key a member or the
// office saved as a variable never reaches the engine, with or without a
// Claude sign-in in the agent's config folder
// (server/backends/claude/engine-env.ts). The reading says who pays (signIn)
// and how the engine signs in (auth). A sign-in or sign-out at the folder
// changes nothing in the engine env, so it releases no agent. The fake
// backend gets the env before the spawn step, so a key in a session's env
// here is the variable, not proof of the engine's sign-in.
describe("a Claude key variable and the agent's sign-in", () => {
  const NO_CREDENTIAL = {
    ANTHROPIC_API_KEY: "",
    ANTHROPIC_AUTH_TOKEN: "",
    CLAUDE_CODE_OAUTH_TOKEN: "",
    CODEX_API_KEY: "",
    OPENAI_API_KEY: "",
  };
  // An office folder with no sign-in, so the box's own ~/.claude never
  // stands in.
  beforeEach(() => {
    mkdirSync(officeDir("claude"), { recursive: true });
    setTestManagedOfficeEnv({
      ...NO_CREDENTIAL,
      CLAUDE_CONFIG_DIR: officeDir("claude"),
    });
  });

  const credentialsIn = (dir: string) => join(dir, ".credentials.json");
  function signInAt(dir: string): void {
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      credentialsIn(dir),
      JSON.stringify({
        claudeAiOauth: { accessToken: "a", refreshToken: "r" },
      }),
    );
  }
  const reading = async (h: Harness, id: string) => {
    const { signIn, auth } = await h.mgr.getAgentSubscriptionUsage(id);
    return { signIn, auth };
  };
  async function turn(h: Harness, id: string, text: string) {
    void h.mgr.sendMessage(id, text, "Alice");
    await waitUntil(
      () => !!sessionWith(h, id, (t) => t.endsWith(text)),
      `"${text}" sent`,
    );
    return sessionWith(h, id, (t) => t.endsWith(text))!;
  }

  it("her key beside her own sign-in: her subscription", async () => {
    signInAt(memberDir("claude"));
    writeManagedUserEnv(aliceId(), { ANTHROPIC_API_KEY: "alice-key" });
    const h = makeHarness();
    const info = await spawn(h);
    expect(await reading(h, info.id)).toEqual({
      signIn: "individual",
      auth: "subscription",
    });
    const s = await memberTurn(h, info.id, "hello", "claude", false);
    // The enabling conditions: her folder, and her key in the env.
    expect([accountOf(s), s.opts.env?.ANTHROPIC_API_KEY]).toEqual([
      memberDir("claude"),
      "alice-key",
    ]);
    expect(await reading(h, info.id)).toEqual({
      signIn: "individual",
      auth: "subscription",
    });
  });

  it("the office key beside her own sign-in: her subscription, not the office's key", async () => {
    signInAt(memberDir("claude"));
    setTestManagedOfficeEnv({
      ...NO_CREDENTIAL,
      CLAUDE_CONFIG_DIR: officeDir("claude"),
      ANTHROPIC_API_KEY: "office-key",
    });
    const h = makeHarness();
    const info = await spawn(h);
    const s = await memberTurn(h, info.id, "hello", "claude", false);
    expect([accountOf(s), s.opts.env?.ANTHROPIC_API_KEY]).toEqual([
      memberDir("claude"),
      "office-key",
    ]);
    expect(await reading(h, info.id)).toEqual({
      signIn: "individual",
      auth: "subscription",
    });
  });

  it("her key with no Claude sign-in does not sign in: no API billing", async () => {
    personal.claude = false;
    writeManagedUserEnv(aliceId(), { ANTHROPIC_API_KEY: "alice-key" });
    const h = makeHarness();
    const info = await spawn(h);
    const s = await memberTurn(h, info.id, "hello", "claude", false);
    // The enabling conditions: no sign-in in the folder, her key in the env.
    expect([
      accountOf(s),
      existsSync(credentialsIn(officeDir("claude"))),
      s.opts.env?.ANTHROPIC_API_KEY,
    ]).toEqual([officeDir("claude"), false, "alice-key"]);
    expect((await reading(h, info.id)).auth).toBe("subscription");
  });

  it("a sign-in or a sign-out at her folder releases no agent that has her key", async () => {
    mkdirSync(memberDir("claude"), { recursive: true });
    writeManagedUserEnv(aliceId(), { ANTHROPIC_API_KEY: "alice-key" });
    const h = makeHarness();
    const info = await spawn(h);
    const first = await memberTurn(h, info.id, "before");
    await endTurn(h, info.id, first);
    expect(first.opts.env?.ANTHROPIC_API_KEY).toBe("alice-key");
    signInAt(memberDir("claude"));
    h.mgr.providerAccountChanged("claude", memberDir("claude"));
    rmSync(credentialsIn(memberDir("claude")));
    h.mgr.providerAccountChanged("claude", memberDir("claude"));
    const next = await turn(h, info.id, "after");
    expect([next === first, first.closed]).toEqual([true, false]);
    expect((await reading(h, info.id)).auth).toBe("subscription");
  });

  it("a sign-out does not release an agent with no key variable", async () => {
    signInAt(memberDir("claude"));
    const h = makeHarness();
    const info = await spawn(h);
    const first = await memberTurn(h, info.id, "before");
    await endTurn(h, info.id, first);
    rmSync(credentialsIn(memberDir("claude")));
    h.mgr.providerAccountChanged("claude", memberDir("claude"));
    const next = await turn(h, info.id, "after");
    expect([next === first, first.closed]).toEqual([true, false]);
  });
});
