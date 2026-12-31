// The agent manager of the office fallback tests (provider-fallback*.test.ts
// here): "Alice" with her own sign-ins, the office's account, and an injected
// clock and store. Each test file registers the setup and cleanup itself.

import { recordGoneSender } from "./gone-sender.ts";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { dirname, join } from "path";
import { STATE_ROOT } from "../config.ts";
import { claudeProjectDir } from "../cwd-utils.ts";
import { setPersonalProviderActiveProvider } from "../env-loader.ts";
import { createAgentManager, type LimitResumeClock } from "../agent-manager.ts";
import { OfficeState } from "../../shared/office-state.ts";
import { loadAgents } from "../persistence.ts";
import { personalProviderHome } from "../provider-homes.ts";
import { createMember, getUserByName } from "../users.ts";
import { removeManagedUserEnv } from "../user-env.ts";
import { setMemberUsageCapForTests } from "../member-usage-cap.ts";
import {
  createProviderFallback,
  FALLBACK_CONTINUE_TEXT,
  type FallbackAccount,
  type FallbackFamily,
  type FallbackProvider,
  type ProviderFallback,
} from "../provider-fallback.ts";
import { clearTestManagedOfficeEnv } from "./managed-office-env.ts";
import { resetStateRoot } from "./temp-state.ts";
import { type OfficeLoginSync } from "../office-login-sync.ts";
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
  type LogEntry,
  type RoomWire,
} from "../../shared/types.ts";

export type Engine = "claude" | "codex";
export const HOUR = 60 * 60 * 1000;
const rooms: RoomWire[] = [
  { id: "room-a", name: "room-a", prompt: null, canCloseWhenEmpty: false },
];

// A test reads Alice in beforeEach and again in afterEach.
export function aliceId(): string {
  const known = getUserByName("Alice");
  if (known) return known.id;
  const created = createMember("Alice", { role: "member" });
  if (!created.ok) throw new Error(created.error);
  return created.user.id;
}

// Which own sign-ins Alice has (provider-account-state.json, injected).
export const personal = { claude: true, codex: true };
let restorePersonal: ReturnType<typeof setPersonalProviderActiveProvider>;

// Each test file passes these two to its own beforeEach and afterEach.
export function setUpMember(): void {
  resetStateRoot(STATE_ROOT);
  recordGoneSender("agent-other");
  personal.claude = true;
  personal.codex = true;
  const alice = aliceId();
  restorePersonal = setPersonalProviderActiveProvider(
    (userId, provider) => userId === alice && personal[provider] === true,
  );
}

const activeFakes: FakeBackend[] = [];
export function cleanUpMember(): void {
  for (const f of activeFakes) f.sessions.forEach((s) => s.close());
  activeFakes.length = 0;
  setPersonalProviderActiveProvider(restorePersonal);
  setMemberUsageCapForTests(null);
  removeManagedUserEnv(aliceId());
  clearTestManagedOfficeEnv();
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export async function waitUntil(
  pred: () => boolean,
  label: string,
): Promise<void> {
  const deadline = Date.now() + 3000;
  for (;;) {
    if (pred()) return;
    if (Date.now() > deadline) throw new Error(`waitUntil timed out: ${label}`);
    await sleep(2);
  }
}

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
export const officeDir = (engine: Engine) =>
  join(STATE_ROOT, `office-${engine}`);
export const OFFICE_KEY = "office-opencode-key";
export const MEMBER_KEY = "member-opencode-key";

export interface Office {
  clock: ReturnType<typeof fakeClock>;
  store: ProviderFallback;
  accounts: Partial<Record<FallbackProvider, FallbackAccount | null>>;
}

export function makeOffice(): Office {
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

export interface Harness {
  mgr: ReturnType<typeof createAgentManager>;
  fake: FakeBackend;
  office: Office;
  logs: LogEntry[];
  // Each agent_updated that carries signIn, in order.
  signIns: { agentId: string; signIn: SignIn | undefined }[];
}

export function makeHarness(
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
    backend?: FakeBackendConfig;
    // More seams of the manager.
    deps?: Partial<Parameters<typeof createAgentManager>[0]>;
  } = {},
): Harness {
  const fake = new FakeBackend({
    newSessionId: () => crypto.randomUUID(),
    capabilities: { ...DEFAULT_AGENT_CAPABILITIES, ...opts.capabilities },
    ...(opts.oneShot !== undefined ? { oneShot: opts.oneShot } : {}),
    ...(opts.subscriptionUsage
      ? { session: { subscriptionUsage: opts.subscriptionUsage } }
      : {}),
    ...opts.backend,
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
    ...opts.deps,
  });
  mgr.configureAgentTurnDeps();
  activeFakes.push(fake);
  return { mgr, fake, office, logs, signIns };
}

export async function spawn(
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

export const stateOf = (h: Harness, id: string) => h.mgr.getAgent(id)?.state;
export const texts = (s: FakeSession | undefined) =>
  (s?.sent ?? []).map((m) => m.text);
export const sessionsOf = (h: Harness, id: string) =>
  h.fake.sessions.filter((s) => s.opts.agentId === id);
export const sentTo = (h: Harness, id: string) =>
  sessionsOf(h, id).flatMap(texts);
// The flush sends the continue as its own message, with no prefix.
export const isContinue = (t: string) =>
  t.split("\n").includes(FALLBACK_CONTINUE_TEXT);
export const continuesTo = (h: Harness, id: string) =>
  sentTo(h, id).filter(isContinue).length;

// The account a session started on.
export function accountOf(
  s: FakeSession | undefined,
  engine: FallbackProvider = "claude",
): string | undefined {
  const env = s?.opts.env;
  if (engine === "codex") return env?.CODEX_HOME;
  if (engine === "opencode") return env?.OPENCODE_API_KEY;
  return env?.CLAUDE_CONFIG_DIR;
}
export const memberDir = (engine: Engine) =>
  personalProviderHome(aliceId(), engine);

// The session that got `text`.
export function sessionWith(
  h: Harness,
  id: string,
  pred: (t: string) => boolean,
): FakeSession | undefined {
  return sessionsOf(h, id).find((s) => texts(s).some(pred));
}

export const persisted = (id: string) =>
  loadAgents()
    .flatMap((r) => r.agents)
    .find((a) => a.id === id);

// The agent's log lines with a message of `key`.
export function lines(h: Harness, id: string, key: string): LogEntry[] {
  return h.logs.filter(
    (e) =>
      e.agentId === id &&
      Array.isArray(e.message) &&
      e.message.some((p) => typeof p === "object" && p.key === key),
  );
}
export const TO_OFFICE = "systemEntries.providerFallback.toOffice";
export const TO_OFFICE_CANNOT_PAY =
  "systemEntries.providerFallback.toOfficeCannotPay";
export const OFFICE_CANNOT_PAY =
  "systemEntries.providerFallback.officeCannotPay";
export const BACK = "systemEntries.providerFallback.backToOwn";

export const STOPPED = "systemEntries.usageLimit.stopped";
// The bodies of the sign-in blocks in a sent text.
const BLOCK =
  /--- begin isomux: sign-in ---\n([\s\S]*?)\n--- end isomux: sign-in ---/g;
export const blocksIn = (t: string) => [...t.matchAll(BLOCK)].map((m) => m[1]);
// The `at` of a move's line: the time the agent goes back.
export function atOf(entry: LogEntry, key = TO_OFFICE): number | undefined {
  for (const part of entry.message ?? []) {
    if (typeof part !== "object" || part.key !== key) continue;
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
export const conversationAt = (engine: Engine, root: string, sid: string) => {
  const path = conversationFile(engine, root, sid);
  return existsSync(path) ? readFileSync(path, "utf8") : null;
};

// A member turn, running. Its conversation is on disk (`write`), as the
// engine writes it at the first turn.
export async function memberTurn(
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
export function stopTurn(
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

export async function endTurn(
  h: Harness,
  id: string,
  s: FakeSession,
): Promise<void> {
  s.completeTurn({ text: "done" });
  await waitUntil(
    () => stateOf(h, id) === "waiting_for_response",
    "turn ended",
  );
}

// A member turn on Alice's own sign-in that a usage limit stops, and the
// continue on the office sign-in, running.
export async function toOffice(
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
