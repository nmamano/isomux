// Fallback to the office sign-in (task 2008c993).
//
// When the owner turns it on, an agent that runs on its member's own sign-in
// and stops on a usage limit continues on the office sign-in until the
// member's limit resets. So does an agent whose member's OpenCode key has no
// plan or no balance (keyCannotPay, task b353f52a): that key is tried again
// after a day. The state is per member and provider: all of the
// member's agents and schedules on that provider fall back, and a Claude stop
// that only one model family's weekly limit caused covers only sessions on
// that family. Each family's stop and the stop of every model count apart: a
// new one replaces only its own kind.
//
// Schedules (task a65eea34): each run's sign-in is chosen when it fires
// (ScheduleFallback; CronjobRun.officeFallback) and a run a limit stopped
// stays failed; the next slot runs on the office sign-in. OpenCode is the
// exception: one OpenCode server serves all of a member's OpenCode work, so
// her OpenCode schedule runs use the key her agents use.
//
// An entry also ends when the member's own account changes (a personal
// sign-in, sign-out or personal-provider switch): a counter per member and
// provider goes up at each change, and an entry counts only while it holds
// the counter of its start. provider-account-state.json stores no account
// identity, so the counter stands in for one. An OpenCode key has no such
// event, since its file can also change by hand: its entry keeps a
// fingerprint of the key, and counts only while the member has that key
// (session-accounts.ts officeWanted).
//
// This module keeps the switch and the state. server/session-accounts.ts
// does the rest: it starts an entry at a stop, and at each turn start it
// moves the agent's conversation to the account the state wants
// (alignAccount; design in task 2008c993). The topic and summary one-shots
// follow it too (oneShotEnv): they run where the agent's turns run, or on
// the office sign-in when the entry covers the one-shot's model.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { SignIn } from "../shared/contract-shapes.ts";
import type { AgentBackendType } from "../shared/types.ts";
import { STATE_ROOT } from "./config.ts";
import {
  atomicWriteFileSync,
  loadProviderFallback,
  saveProviderFallback,
} from "./persistence.ts";

export type FallbackProvider = AgentBackendType;

// The Claude model families that have their own weekly limit
// (SDKRateLimitInfo.rateLimitType seven_day_opus, seven_day_sonnet).
export type FallbackFamily = "opus" | "sonnet";

// How an OPENCODE_API_KEY showed that it cannot pay
// (NormalizedEvent usage_limit_stop).
export type KeyCannotPay = "refused" | "hidden";

// What stopped a session, for the fallback.
export type FallbackStop = {
  resetsAtMs?: number;
  family?: FallbackFamily;
  keyCannotPay?: KeyCannotPay;
};

export type FallbackEntry = {
  // The member's reset time (epoch ms). For an OpenCode stop that named no
  // reset, the time of the next try on the member's key, and `guessed`.
  until: number;
  guessed?: true;
  // The member's OpenCode key has no plan or no balance. Always `guessed`
  // too: no resume may wait for `until`.
  cannotPay?: true;
  // The OpenCode key that the stop refused (keyFingerprint): the entry
  // counts only while the member has that key.
  key?: string;
  // Set for a model-scoped Claude stop: only sessions on this family fall
  // back.
  family?: FallbackFamily;
  // The member's account counter when the entry started.
  account: number;
};

// An account an agent session runs on: the account folder for Claude and
// Codex, the OPENCODE_API_KEY for OpenCode.
export type FallbackAccount = { dir: string } | { apiKey: string };

// OpenCode reports no reset time with most refusals: the member's key is
// tried again this long after the stop.
export const OPENCODE_FALLBACK_RETRY_MS = 60 * 60 * 1000;

/** What an entry keeps of an OpenCode key, to see that it changed. */
export function keyFingerprint(apiKey: string): string {
  return createHash("sha256").update(apiKey).digest("hex").slice(0, 16);
}

// A key with no plan or no balance is tried again this long after the stop.
export const OPENCODE_KEY_RETRY_MS = 24 * 60 * 60 * 1000;

/** The agent-facing message of the turn that continues a stopped turn on
 *  the office sign-in. The flush sends it as it is, with no prefix. The
 *  move's sign-in notice in the same send says where it runs. */
export const FALLBACK_CONTINUE_TEXT = "[Isomux: Continue where you stopped.]";

// A move to a sign-in, with the reason when the text differs by it.
export type SignInNotice = SignIn | "office_key_cannot_pay";

/** The agent-facing notice of the turn after a move between the member's
 *  own sign-in and the office's (managed.signInNotice). */
export const SIGN_IN_NOTICE_TEXT: Record<SignInNotice, string> = {
  office:
    "This conversation now runs on the office sign-in: your member's own sign-in reached its usage limit.",
  office_key_cannot_pay:
    "This conversation now runs on the office sign-in: your member's own key may have no plan or balance left.",
  individual: "This conversation now runs on your member's own sign-in.",
};

export interface ProviderFallback {
  isEnabled(): boolean;
  setEnabled(enabled: boolean): void;
  // The member's entry that covers a session on `modelFamily` and counts:
  // its time is in the future and the member's account counter has not moved.
  // Of two, the one that lasts longer. Else null. With no family, only a
  // stop of every model covers.
  entry(
    userId: string,
    provider: FallbackProvider,
    modelFamily?: string,
  ): FallbackEntry | null;
  // A stop on the member's own sign-in. Replaces the entry of its own scope
  // (every model, or one family) and leaves the others.
  start(
    userId: string,
    provider: FallbackProvider,
    stop: Omit<FallbackEntry, "account">,
  ): void;
  // A personal sign-in, sign-out or personal-provider switch: the counter
  // goes up, so an entry that is there no longer counts.
  accountChanged(userId: string, provider: FallbackProvider): void;
}

// The sign-in a schedule's session on this engine and model starts on now.
export type ScheduleSignIn =
  // No fallback can apply: the switch is off, the member has no sign-in of
  // their own, or the office has no other one.
  | { kind: "none" }
  // The member's own sign-in, with the office's to go to at a limit.
  | { kind: "own" }
  // The office's, until entry.until.
  | { kind: "office"; entry: FallbackEntry };

// What the schedules use of the fallback (server/session-accounts.ts).
export interface ScheduleFallback {
  signIn(
    userId: string | null | undefined,
    provider: FallbackProvider,
    modelFamily: string | undefined,
  ): ScheduleSignIn;
  // The folder of the office sign-in for this member's sessions.
  officeDir(
    userId: string | null | undefined,
    provider: "claude" | "codex",
  ): string | null;
  // A usage limit stopped a session that started on `account`. Says whose
  // limit it is, whether the switch is on or not: the member's own sign-in
  // (their entry starts), the office's while the member has their own, or
  // neither.
  stopped(
    userId: string | null | undefined,
    provider: FallbackProvider,
    account: FallbackAccount | null,
    stop: FallbackStop,
  ): "member" | "office" | "other";
}

export interface ProviderFallbackDeps {
  // The office switch (office-config.json providerFallback).
  load?: () => boolean;
  save?: (enabled: boolean) => void;
  // The entries and counters (provider-fallback.json in the state root).
  loadState?: () => unknown;
  saveState?: (state: unknown) => void;
  now?: () => number;
}

// What a stop covers: every model, or one family.
type FallbackScope = FallbackFamily | "general";

type FallbackState = {
  scopes: Record<
    string,
    Partial<
      Record<FallbackProvider, Partial<Record<FallbackScope, FallbackEntry>>>
    >
  >;
  // The last stop per member and provider: all that a release before
  // `scopes` reads and writes.
  entries: Record<string, Partial<Record<FallbackProvider, FallbackEntry>>>;
  accounts: Record<string, Partial<Record<FallbackProvider, number>>>;
};

const PROVIDERS: readonly FallbackProvider[] = ["claude", "codex", "opencode"];
const FAMILIES: readonly FallbackFamily[] = ["opus", "sonnet"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseEntry(e: unknown): FallbackEntry | null {
  if (
    !isRecord(e) ||
    typeof e.until !== "number" ||
    !Number.isFinite(e.until) ||
    typeof e.account !== "number"
  )
    return null;
  const family = FAMILIES.find((f) => f === e.family);
  return {
    until: e.until,
    account: e.account,
    ...(family ? { family } : {}),
    ...(e.guessed === true ? { guessed: true as const } : {}),
    ...(e.cannotPay === true ? { cannotPay: true as const } : {}),
    ...(typeof e.key === "string" ? { key: e.key } : {}),
  };
}

function scopeOf(entry: { family?: FallbackFamily }): FallbackScope {
  return entry.family ?? "general";
}

// The stored state, keeping only well-formed entries and counters. Anything
// else reads as no state.
function parseState(raw: unknown): FallbackState {
  const state: FallbackState = { scopes: {}, entries: {}, accounts: {} };
  if (!isRecord(raw)) return state;
  const addScope = (
    userId: string,
    provider: FallbackProvider,
    entry: FallbackEntry,
  ) => {
    const scopes = ((state.scopes[userId] ??= {})[provider] ??= {});
    scopes[scopeOf(entry)] ??= entry;
  };
  if (isRecord(raw.scopes)) {
    for (const [userId, byProvider] of Object.entries(raw.scopes)) {
      if (!isRecord(byProvider)) continue;
      for (const provider of PROVIDERS) {
        const scopes = byProvider[provider];
        if (!isRecord(scopes)) continue;
        for (const value of Object.values(scopes)) {
          const entry = parseEntry(value);
          if (entry) addScope(userId, provider, entry);
        }
      }
    }
  }
  if (isRecord(raw.entries)) {
    for (const [userId, byProvider] of Object.entries(raw.entries)) {
      if (!isRecord(byProvider)) continue;
      for (const provider of PROVIDERS) {
        const entry = parseEntry(byProvider[provider]);
        if (!entry) continue;
        (state.entries[userId] ??= {})[provider] = entry;
        // A file that an earlier release wrote has no scopes.
        addScope(userId, provider, entry);
      }
    }
  }
  if (isRecord(raw.accounts)) {
    for (const [userId, byProvider] of Object.entries(raw.accounts)) {
      if (!isRecord(byProvider)) continue;
      for (const provider of PROVIDERS) {
        const n = byProvider[provider];
        if (typeof n === "number" && Number.isSafeInteger(n))
          (state.accounts[userId] ??= {})[provider] = n;
      }
    }
  }
  return state;
}

export function createProviderFallback(
  deps: ProviderFallbackDeps = {},
): ProviderFallback {
  const now = deps.now ?? Date.now;
  let enabled = deps.load?.() ?? false;
  let state: FallbackState;
  try {
    state = parseState(deps.loadState?.());
  } catch {
    state = parseState(undefined);
  }
  const account = (userId: string, provider: FallbackProvider) =>
    state.accounts[userId]?.[provider] ?? 0;
  const save = () => {
    try {
      deps.saveState?.(state);
    } catch (err) {
      console.error(
        "[provider-fallback] Failed to save the fallback state:",
        err instanceof Error ? err.message : String(err),
      );
    }
  };
  return {
    isEnabled: () => enabled,
    setEnabled(next) {
      enabled = next;
      deps.save?.(next);
    },
    entry(userId, provider, modelFamily) {
      const scopes = state.scopes[userId]?.[provider];
      if (!scopes) return null;
      const family = FAMILIES.find((f) => f === modelFamily);
      let covering: FallbackEntry | null = null;
      for (const e of [scopes.general, family && scopes[family]]) {
        if (!e || e.until <= now() || e.account !== account(userId, provider))
          continue;
        if (!covering || e.until > covering.until) covering = e;
      }
      return covering && { ...covering };
    },
    start(userId, provider, stop) {
      const entry: FallbackEntry = {
        until: stop.until,
        account: account(userId, provider),
        ...(stop.family ? { family: stop.family } : {}),
        ...(stop.guessed ? { guessed: true as const } : {}),
        ...(stop.cannotPay ? { cannotPay: true as const } : {}),
        ...(stop.key !== undefined ? { key: stop.key } : {}),
      };
      ((state.scopes[userId] ??= {})[provider] ??= {})[scopeOf(entry)] = entry;
      (state.entries[userId] ??= {})[provider] = entry;
      save();
    },
    accountChanged(userId, provider) {
      (state.accounts[userId] ??= {})[provider] = account(userId, provider) + 1;
      for (const byUser of [state.scopes, state.entries]) {
        const own = byUser[userId];
        if (!own) continue;
        delete own[provider];
        if (Object.keys(own).length === 0) delete byUser[userId];
      }
      save();
    },
  };
}

/** The family of a model-scoped Claude stop, from the rate limit type the
 *  engine reported. Undefined for a stop that covers every model. */
export function claudeStopFamily(
  rateLimitType: string | undefined,
): FallbackFamily | undefined {
  if (rateLimitType === "seven_day_opus") return "opus";
  if (rateLimitType === "seven_day_sonnet") return "sonnet";
  return undefined;
}

const STATE_FILE = join(STATE_ROOT, "provider-fallback.json");

function loadStateFile(): unknown {
  try {
    return JSON.parse(readFileSync(STATE_FILE, "utf8")) as unknown;
  } catch {
    return undefined;
  }
}

function saveStateFile(state: unknown): void {
  atomicWriteFileSync(STATE_FILE, JSON.stringify(state, null, 2), 0o600);
}

let shared: ProviderFallback | null = null;

/** The office's fallback state. Built on first use. */
export function providerFallback(): ProviderFallback {
  shared ??= createProviderFallback({
    load: loadProviderFallback,
    save: saveProviderFallback,
    loadState: loadStateFile,
    saveState: saveStateFile,
  });
  return shared;
}

/** A server boot reads the switch and the state from its own state root. */
export function resetProviderFallback(): void {
  shared = null;
}

/** Tests swap the office's state and must put back exactly what they found. */
export function setProviderFallbackForTests(
  next: ProviderFallback | null,
): ProviderFallback | null {
  const previous = shared;
  shared = next;
  return previous;
}
