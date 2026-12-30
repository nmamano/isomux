// sessions.json of each agent: what Isomux keeps about its sessions beside
// their logs.
import {
  applySplitWrite,
  type PersistedSplit,
  type SplitWrite,
} from "../usage-split-ledger.ts";
import { msg } from "../../shared/i18n/log-message.ts";
import { LocalizedError } from "../localized-error.ts";
import { join } from "path";
import {
  readTranscriptHeadSync,
  resolveTranscript,
  sessionIdOfTranscript,
  type TranscriptFile,
} from "../transcript-files.ts";
import {
  mkdirSync,
  readFileSync,
  existsSync,
  readdirSync,
  renameSync,
} from "fs";
import type { AgentInfo, LogEntry } from "../../shared/types.ts";
import { errMessage } from "../../shared/errors.ts";
import { isSafeId, requireSafeId, type SafeId } from "../safe-id.ts";
import { sessionMessagePreview } from "../../shared/session-label.ts";
import {
  isProviderNotice,
  storedSummary,
  storedTopic,
} from "../stored-session-text.ts";
import type { PersistedUsage } from "./agents.ts";
import {
  agentLogDir,
  atomicWriteFileSync,
  LOGS_DIR,
  quarantineCorruptFile,
} from "./base.ts";

// Per-session metadata storage: ~/.isomux/logs/<agentId>/sessions.json.
// What each usage field adds to the totals: session-usage.ts.
// - `usage` holds current-run accumulated usage. Token fields are summed as
//   each SDK `result` arrives (SDK reports tokens per-turn). `costUSD` is
//   overwritten (SDK reports cost cumulative). On resume this struct is rolled
//   into `priorRunsUsage` and reset to zero.
// - `resumeCostBaseUSD` is the cumulative cost a resumed Claude process counts
//   on from (its last `cost-state`, see RestoredCostUSD): it reports
//   `total_cost_usd` counting on from it, so cumulative-cost turns subtract it.
//   Absent: the backend's counter restarts at zero.
// - `priorRunsUsage` accumulates completed process-runs' final values.
//   Session lifetime = priorRunsUsage + usage.
// Files from older servers can also hold `forkBaseUsage` and `usageSnapshots`;
// nothing reads them.
type SessionsMap = Record<
  string,
  {
    // Read through storedTopic: entries from older servers can hold "...",
    // a blank string or a provider notice.
    topic: string | null;
    firstUserMessage?: string | null;
    lastModified: number;
    // The cwd this session runs in. Source of truth for per-session cwd; the
    // agent's `cwd` field is a denormalized mirror of the *active* session's
    // value (and the seed for the next new session). Absent on sessions
    // persisted before this field existed - callers backfill from the agent
    // cwd then (see getSessionCwd / ensureSessionCwd).
    cwd?: string;
    // Native Claude storage/auth root, fixed at session creation. Internal only.
    claudeConfigDir?: string;
    // The engine config this session runs under. Source of truth for
    // per-session engine + model; the agent's own agentType/modelFamily/effort/
    // permissionMode/codexSandbox fields are denormalized mirrors of the ACTIVE
    // session's values. An agent's engine is therefore a projection of whichever
    // session is live: resuming a session restores its stored engine, and a new
    // conversation can target a different one. Absent on sessions persisted
    // before per-session engine existed - callers fall back to the agent's
    // current engine then (a pre-feature agent only ever ran one engine).
    agentType?: AgentInfo["agentType"];
    modelFamily?: AgentInfo["modelFamily"];
    effort?: AgentInfo["effort"];
    permissionMode?: AgentInfo["permissionMode"];
    codexSandbox?: AgentInfo["codexSandbox"];
    forkedFrom?: string;
    forkMessageId?: string;
    usage?: PersistedUsage;
    priorRunsUsage?: PersistedUsage;
    // The usage split (server/usage-split.ts): never rolled.
    split?: PersistedSplit;
    resumeCostBaseUSD?: number;
    lastAccountedUsageId?: string;
    // The manager this session was born under, written only at a manager
    // transfer (task 6a9deaba). Absent = born under the agent's current
    // manager. `name` is a snapshot for a member who was deleted later.
    manager?: { userId: string | null; name: string | null };
    // The conversation summary (task ac41c60e): the paragraph, the id of the
    // last log entry it covers, and the epoch ms of its last write. Read the
    // paragraph through storedSummary.
    summary?: string;
    summaryThroughEntryId?: string;
    summaryAt?: number;
  }
>;

export function sessionsMapPath(agentId: string): string {
  return join(agentLogDir(requireSafeId(agentId)), "sessions.json");
}

// Throws on content that is no sessions map: the file is damaged.
function parseSessionsMap(text: string): SessionsMap {
  const map: unknown = JSON.parse(text);
  if (!map || typeof map !== "object" || Array.isArray(map))
    throw new Error("not a map of sessions");
  return map as SessionsMap;
}

// The agent's sessions map. A missing file is {}; any other read or parse
// error throws. Every write reads through this one: a write after a failed
// read would save a map without the agent's other sessions. A damaged file
// stays as it is until recoverSessionsMap.
export function readSessionsMap(agentId: string): SessionsMap {
  const filePath = sessionsMapPath(agentId);
  if (!existsSync(filePath)) return {};
  return parseSessionsMap(readFileSync(filePath, "utf-8"));
}

// True when the agent has a sessions map that cannot be read now (permissions,
// too many open files). What loadSessionsMap leaves out is then unknown, not
// absent. A missing or damaged file is not unreadable.
export function sessionsMapUnreadable(agentId: string): boolean {
  if (!isSafeId(agentId)) return false;
  try {
    readFileSync(sessionsMapPath(agentId));
    return false;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== "ENOENT";
  }
}

// The engine that made a session id, by its shape; undefined for another one.
function engineOfSessionId(
  sessionId: string,
): AgentInfo["agentType"] | undefined {
  if (sessionId.startsWith("ses_")) return "opencode";
  const version =
    /^[0-9a-f]{8}-[0-9a-f]{4}-([0-9a-f])[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/i.exec(
      sessionId,
    )?.[1];
  return version === "4" ? "claude" : version === "7" ? "codex" : undefined;
}

// An entry for each transcript in the agent's folder, with what the files can
// tell. The current session gets no engine: the agent's record knows it, and
// the caller's backfillSessionEngineConfigs sets it.
function sessionsMapFromTranscripts(
  agentDir: string,
  currentSessionId: string | null,
): SessionsMap {
  const map: SessionsMap = {};
  for (const name of readdirSync(agentDir)) {
    const sessionId = sessionIdOfTranscript(name)?.sessionId;
    if (!sessionId || Object.hasOwn(map, sessionId)) continue;
    const file = resolveTranscript(agentDir, sessionId);
    if (!file) continue;
    const agentType =
      sessionId === currentSessionId ? undefined : engineOfSessionId(sessionId);
    map[sessionId] = {
      topic: null,
      firstUserMessage: readLegacySessionPreview(file),
      lastModified: Bun.file(file.path).lastModified,
      ...(agentType ? { agentType } : {}),
    };
  }
  return map;
}

// Sets a damaged sessions.json aside and starts a new one from the agent's
// transcripts. True only when it did; the caller then runs
// backfillSessionEngineConfigs and says so in the chat. False when the file is
// missing or fine, cannot be read for another reason, or the new list could
// not be made or saved. The damaged file is then still in its place, so the
// next start tries again: a missing one would read as an empty list. For the
// same reason the transcripts are read first, which can take seconds.
export function recoverSessionsMap(
  agentId: string,
  currentSessionId: string | null,
): boolean {
  // No agent with such an id has a log folder.
  if (!isSafeId(agentId)) return false;
  const filePath = sessionsMapPath(agentId);
  let text: string;
  try {
    text = readFileSync(filePath, "utf-8");
  } catch {
    return false;
  }
  let damage: unknown;
  try {
    parseSessionsMap(text);
    return false;
  } catch (err) {
    damage = err;
  }
  let aside: string | null = null;
  try {
    const map = sessionsMapFromTranscripts(
      agentLogDir(agentId),
      currentSessionId,
    );
    aside = quarantineCorruptFile(filePath, damage);
    if (!aside) return false;
    saveSessionsMap(agentId, map);
    console.error(
      `Rebuilt the sessions map of ${agentId} from ${Object.keys(map).length} transcripts; the damaged file is ${aside}`,
    );
    return true;
  } catch (err) {
    console.error(`Failed to rebuild the sessions map of ${agentId}:`, err);
    if (aside) {
      try {
        renameSync(aside, filePath);
      } catch (backErr) {
        console.error(`Failed to put back ${filePath}:`, errMessage(backErr));
      }
    }
    return false;
  }
}

// For a plan that must see every session (a member or agent move): the
// strict read, with an error that names the agent. The plan makes file paths
// of the keys: one that is no safe file name goes to `dropped`, and the plan
// says that this conversation stays (unnamedSessions).
export function readSessionsMapOf(agent: { id: string; name: string }): {
  sessions: [SafeId, SessionsMap[string]][];
  dropped: string[];
} {
  const sessions: [SafeId, SessionsMap[string]][] = [];
  const dropped: string[] = [];
  // No agent with such an id has a log folder.
  if (!isSafeId(agent.id)) return { sessions, dropped };
  try {
    for (const [id, session] of Object.entries(readSessionsMap(agent.id)))
      if (isSafeId(id)) sessions.push([id, session]);
      else dropped.push(id);
    return { sessions, dropped };
  } catch (err) {
    throw new Error(
      `cannot read the conversations of ${agent.name}: ${errMessage(err)}`,
      { cause: err },
    );
  }
}

// The cwd of each session of `agents`, by the strict read: the folders an
// office move must take.
export function readSessionCwds(
  agents: { id: string; name: string }[],
): string[] {
  const cwds: string[] = [];
  for (const agent of agents)
    for (const [, session] of readSessionsMapOf(agent).sessions)
      if (session?.cwd) cwds.push(session.cwd);
  return cwds;
}

// For readers that show the map: a read error logs and gives {}.
export function loadSessionsMap(agentId: string): SessionsMap {
  try {
    return readSessionsMap(agentId);
  } catch (err) {
    console.error(
      `Failed to read sessions map of ${agentId}: ${errMessage(err)}`,
    );
    return {};
  }
}

// Throws when the save fails.
function saveSessionsMap(agentId: string, map: SessionsMap) {
  const agentDir = agentLogDir(requireSafeId(agentId));
  mkdirSync(agentDir, { recursive: true });
  atomicWriteFileSync(
    join(agentDir, "sessions.json"),
    JSON.stringify(map, null, 2),
  );
}

// Read, change and save the map. `change` returns false when it changed
// nothing, and nothing is saved. A failed read or save logs and returns
// false; a failed read saves nothing.
function updateSessionsMap(
  agentId: string,
  change: (map: SessionsMap) => boolean | void,
): boolean {
  try {
    const map = readSessionsMap(agentId);
    if (change(map) === false) return false;
    saveSessionsMap(agentId, map);
    return true;
  } catch (err) {
    console.error(`Failed to update sessions map of ${agentId}:`, err);
    return false;
  }
}

export function persistSessionFirstUserMessage(
  agentId: string,
  sessionId: string,
  content: string,
) {
  const preview = sessionMessagePreview(content);
  if (!preview) return;
  updateSessionsMap(agentId, (map) => {
    const existing = map[sessionId];
    if (existing?.firstUserMessage) return false;
    map[sessionId] = {
      ...(existing ?? { topic: null, lastModified: 0 }),
      firstUserMessage: preview,
      lastModified: existing?.lastModified ?? Date.now(),
    };
  });
}

const LEGACY_SESSION_PREVIEW_BYTES = 64 * 1024;

function readLegacySessionPreview(file: TranscriptFile): string | null {
  try {
    const head = readTranscriptHeadSync(file, LEGACY_SESSION_PREVIEW_BYTES);
    for (const line of head.split("\n")) {
      if (!line) continue;
      try {
        const entry = JSON.parse(line) as Partial<LogEntry>;
        if (entry.kind === "user_message" && typeof entry.content === "string")
          return sessionMessagePreview(entry.content);
      } catch {}
    }
    return null;
  } catch {
    return null;
  }
}

export function persistSessionTopic(
  agentId: string,
  sessionId: string,
  topic: string | null,
) {
  updateSessionsMap(agentId, (map) => {
    map[sessionId] = {
      ...map[sessionId],
      topic,
      lastModified: Date.now(),
    };
  });
}

// The stored summary and its marker, or null when the session has none. A
// provider notice stored as the summary reads as none, with its marker, so the
// next write covers the whole session again.
export function loadSessionSummaryState(
  agentId: string,
  sessionId: string,
): { summary?: string; throughEntryId?: string } | null {
  const existing = loadSessionsMap(agentId)[sessionId];
  if (
    typeof existing?.summary === "string" &&
    isProviderNotice(existing.summary)
  )
    return null;
  const summary =
    typeof existing?.summary === "string" ? existing.summary : undefined;
  const throughEntryId =
    typeof existing?.summaryThroughEntryId === "string"
      ? existing.summaryThroughEntryId
      : undefined;
  if (summary === undefined && throughEntryId === undefined) return null;
  return {
    ...(summary !== undefined ? { summary } : {}),
    ...(throughEntryId !== undefined ? { throughEntryId } : {}),
  };
}

// Store a summary write. Keeps lastModified as it is, so a write never moves
// a session in the resume picker or the logs index. Writes nothing and returns
// false when the agent's log directory or the session's entry is gone, or the
// map cannot be read or saved.
export function persistSessionSummary(
  agentId: string,
  sessionId: string,
  write: { summary: string; throughEntryId: string; at: number },
): boolean {
  // saveSessionsMap creates the directory: a write that lands after the
  // agent's logs are gone must not recreate them.
  if (!isSafeId(agentId) || !existsSync(agentLogDir(agentId))) return false;
  return updateSessionsMap(agentId, (map) => {
    const existing = map[sessionId];
    if (!existing) return false;
    map[sessionId] = {
      ...existing,
      summary: write.summary,
      summaryThroughEntryId: write.throughEntryId,
      summaryAt: write.at,
    };
  });
}

// Persist the cwd a session runs in. Source of truth for per-session cwd; the
// agent's mirror is updated separately by the caller. Merges into the existing
// entry so topic/usage/fork fields aren't clobbered.
export function persistSessionCwd(
  agentId: string,
  sessionId: string,
  cwd: string,
) {
  updateSessionsMap(agentId, (map) => {
    const existing = map[sessionId] ?? { topic: null, lastModified: 0 };
    map[sessionId] = { ...existing, cwd, lastModified: Date.now() };
  });
}

// Read a session's stored cwd. Returns null when the session has no recorded
// cwd (legacy sessions persisted before per-session cwd, or sessions with no
// metadata entry at all). Callers fall back to the agent's mirror cwd.
export function getSessionCwd(
  agentId: string,
  sessionId: string,
): string | null {
  const map = loadSessionsMap(agentId);
  return map[sessionId]?.cwd ?? null;
}

// Stamp a session's cwd only if it doesn't already have one, returning the
// effective cwd. Backfills legacy sessions and records a fresh session's cwd at
// birth without overwriting an existing value. `fallbackCwd` is the agent's
// current mirror cwd. A pure backfill preserves the existing lastModified so it
// doesn't reorder the resume picker; a brand-new entry stamps lastModified now.
export function ensureSessionCwd(
  agentId: string,
  sessionId: string,
  fallbackCwd: string,
): string {
  let cwd = fallbackCwd;
  updateSessionsMap(agentId, (map) => {
    const existing = map[sessionId];
    if (existing?.cwd) {
      cwd = existing.cwd;
      return false;
    }
    map[sessionId] = {
      ...(existing ?? { topic: null, lastModified: 0 }),
      cwd: fallbackCwd,
      lastModified: existing?.lastModified ?? Date.now(),
    };
  });
  return cwd;
}

// Stamp each listed session that has no manager yet with `manager`, creating
// the entry when it is missing. Called at a manager transfer, before the
// agent's fields change: every unstamped session was born under the manager
// being replaced.
export function stampSessionManagers(
  agentId: string,
  sessionIds: readonly string[],
  manager: { userId: string | null; name: string | null },
): void {
  updateSessionsMap(agentId, (map) => {
    let changed = false;
    for (const sessionId of sessionIds) {
      const existing = map[sessionId];
      if (existing?.manager) continue;
      map[sessionId] = {
        ...(existing ?? { topic: null, lastModified: Date.now() }),
        manager,
      };
      changed = true;
    }
    return changed;
  });
}

// The manager a session was born under, or undefined when it was born under
// the agent's current manager.
export function getSessionManager(
  agentId: string,
  sessionId: string,
): { userId: string | null; name: string | null } | undefined {
  return loadSessionsMap(agentId)[sessionId]?.manager;
}

export function getSessionClaudeConfigDir(
  agentId: string,
  sessionId: string,
): string | undefined {
  return loadSessionsMap(agentId)[sessionId]?.claudeConfigDir;
}

export function ensureSessionClaudeConfigDir(
  agentId: string,
  sessionId: string,
  root: string,
): string {
  let pinned = root;
  updateSessionsMap(agentId, (map) => {
    const existing = map[sessionId];
    if (existing?.claudeConfigDir) {
      pinned = existing.claudeConfigDir;
      return false;
    }
    map[sessionId] = {
      ...(existing ?? { topic: null, lastModified: Date.now() }),
      claudeConfigDir: root,
    };
  });
  return pinned;
}

// A conversation moved to another account folder
// (server/session-account-move.ts) or to a member's agent space
// (server/member-move.ts): its pin follows it. Null removes the pin (the
// undo of a move that found no pin).
export function setSessionClaudeConfigDir(
  agentId: string,
  sessionId: string,
  root: string | null,
): void {
  updateSessionsMap(agentId, (map) => {
    const entry = {
      ...(map[sessionId] ?? { topic: null, lastModified: Date.now() }),
    };
    if (root === null) delete entry.claudeConfigDir;
    else entry.claudeConfigDir = root;
    map[sessionId] = entry;
  });
}

// The engine config a session runs under. Mirrors the per-session cwd model:
// stored in sessions.json, with the agent's own fields as a denormalized mirror
// of the active session's values.
export type SessionEngineConfig = {
  agentType: AgentInfo["agentType"];
  modelFamily: AgentInfo["modelFamily"];
  effort: AgentInfo["effort"];
  permissionMode: AgentInfo["permissionMode"];
  codexSandbox: AgentInfo["codexSandbox"];
};

// Read a session's stored engine config. Returns null for an unknown session and
// leaves individual fields undefined for a legacy session that predates
// per-session engine - `agentType` undefined is the sentinel callers check.
export function getSessionEngineConfig(
  agentId: string,
  sessionId: string,
): Partial<SessionEngineConfig> | null {
  const map = loadSessionsMap(agentId);
  const e = map[sessionId];
  if (!e) return null;
  return {
    agentType: e.agentType,
    modelFamily: e.modelFamily,
    effort: e.effort,
    permissionMode: e.permissionMode,
    codexSandbox: e.codexSandbox,
  };
}

// Overwrite a session's stored engine config to match the agent's current
// values. Unlike ensureSessionCwd this is a deliberate overwrite, not a
// backfill: it's called at every session bootstrap (system_init) and after
// every settings swap that keeps the session (a backend can report system_init
// only at its first send). This keeps the active session's stored config in
// lockstep with the live agent - so a later resume restores the session's
// current settings. Does not touch lastModified, so it never reorders the
// resume picker.
export function stampSessionEngineConfig(
  agentId: string,
  sessionId: string,
  cfg: SessionEngineConfig,
) {
  updateSessionsMap(agentId, (map) => {
    const existing = map[sessionId] ?? { topic: null, lastModified: 0 };
    map[sessionId] = {
      ...existing,
      agentType: cfg.agentType,
      modelFamily: cfg.modelFamily,
      effort: cfg.effort,
      permissionMode: cfg.permissionMode,
      codexSandbox: cfg.codexSandbox,
    };
  });
}

// One-time backfill: stamp the agent's CURRENT engine config onto every session
// that predates per-session engine (no stored agentType). Called at agent
// load/revive, BEFORE the agent can switch engines - at that moment the agent's
// engine is exactly the engine every existing session ran under, so this tags
// legacy sessions correctly by construction. Without it a legacy session would
// stay engine-less, and after the agent later switched engines, resuming it
// wouldn't flip back: createSession would dispatch the wrong backend (e.g. open
// a Claude .jsonl as a Codex rollout) and the user could never re-enter that
// conversation. Idempotent - only touches entries missing agentType, never bumps
// lastModified.
export function backfillSessionEngineConfigs(
  agentId: string,
  cfg: SessionEngineConfig,
) {
  updateSessionsMap(agentId, (map) => {
    let changed = false;
    for (const sid of Object.keys(map)) {
      const e = map[sid];
      if (e.agentType) continue;
      map[sid] = {
        ...e,
        agentType: cfg.agentType,
        modelFamily: cfg.modelFamily,
        effort: cfg.effort,
        permissionMode: cfg.permissionMode,
        codexSandbox: cfg.codexSandbox,
      };
      changed = true;
    }
    return changed;
  });
}

export function persistSessionFork(
  agentId: string,
  sessionId: string,
  forkedFrom: string,
  forkMessageId: string,
  topic: string | null,
  // The cwd the new (forked) session runs in - inherited from the active
  // session's cwd at fork time, so a fork keeps working in the same directory.
  cwd: string,
) {
  updateSessionsMap(agentId, (map) => {
    const existing = map[sessionId] ?? { topic: null, lastModified: 0 };
    map[sessionId] = {
      ...existing,
      topic,
      cwd,
      lastModified: Date.now(),
      forkedFrom,
      forkMessageId,
    };
  });
}

// Accumulate a turn's usage into the session's current-run bucket. Token
// fields are summed; cumulative cost overwrites, while costMode:"turn" adds.
// The latest usageId deduplicates both tokens and cost for turn-mode events.
export function accumulateSessionUsage(
  agentId: string,
  sessionId: string,
  turnTokens: Omit<PersistedUsage, "costUSD">,
  runCostUSD: number,
  accounting?: { costMode?: "turn"; usageId?: string },
  split?: SplitWrite,
): boolean {
  return updateSessionsMap(agentId, (map) => {
    const existing = map[sessionId] ?? { topic: null, lastModified: 0 };
    const prev = existing.usage;
    const isTurnCost = accounting?.costMode === "turn";
    // Keep only the latest key, atomically with its totals. Resume preserves it.
    if (
      isTurnCost &&
      accounting.usageId &&
      existing.lastAccountedUsageId === accounting.usageId
    )
      return false;
    const next: PersistedUsage = {
      inputTokens: (prev?.inputTokens ?? 0) + turnTokens.inputTokens,
      outputTokens: (prev?.outputTokens ?? 0) + turnTokens.outputTokens,
      cacheReadInputTokens:
        (prev?.cacheReadInputTokens ?? 0) + turnTokens.cacheReadInputTokens,
      cacheCreationInputTokens:
        (prev?.cacheCreationInputTokens ?? 0) +
        turnTokens.cacheCreationInputTokens,
      costUSD: 0,
    };
    let resumeCostBaseUSD = existing.resumeCostBaseUSD;
    if (isTurnCost) next.costUSD = (prev?.costUSD ?? 0) + runCostUSD;
    else {
      // After a resume with a known base, a cumulative cost never goes down
      // within the run. A report below what the run already counted means the
      // backend counted on from a lower base than recorded: re-anchor so only
      // later growth counts. Without a base, cumulative cost overwrites.
      const counted = prev?.costUSD ?? 0;
      if (
        resumeCostBaseUSD !== undefined &&
        runCostUSD - resumeCostBaseUSD < counted
      )
        resumeCostBaseUSD = runCostUSD - counted;
      next.costUSD = runCostUSD - (resumeCostBaseUSD ?? 0);
    }
    // What the entry gained: its starter's share (server/usage-split.ts).
    const delta = next.costUSD - (prev?.costUSD ?? 0);
    map[sessionId] = {
      ...existing,
      ...(resumeCostBaseUSD !== undefined ? { resumeCostBaseUSD } : {}),
      usage: next,
      ...(split && {
        split: applySplitWrite(existing.split, split, turnTokens, delta),
      }),
      lastModified: Date.now(),
      ...(isTurnCost && accounting.usageId
        ? { lastAccountedUsageId: accounting.usageId }
        : {}),
    };
  });
}

// Called at resume time to roll the current-run usage into the prior-runs
// accumulator, so the next run's usage starts from zero without losing the
// cost already spent. `restoredCostUSD` is what the resumed backend's
// cumulative cost counts on from (setRestoredResumeCost): it becomes
// `resumeCostBaseUSD`, which the next run's cumulative costs subtract (see
// RestoredCostUSD).
//
// A failed read or save throws (usageNotSaved), and the resume must stop: a
// new process whose roll was not saved would overwrite the previous run's
// cost, or count the restored cost again.
export function rollSessionUsageOnResume(
  agentId: string,
  sessionId: string,
  restoredCostUSD: RestoredCostUSD = null,
) {
  try {
    rollSessionUsage(agentId, sessionId, restoredCostUSD);
  } catch (err) {
    throw usageNotSavedError(err);
  }
}

// The error that stops a resume whose usage roll could not be read or saved.
// Shared with the cron-run mirror (server/cronjob-persistence.ts).
export function usageNotSavedError(err: unknown): LocalizedError {
  return new LocalizedError(
    msg("systemEntries.usageNotSaved", { error: errMessage(err) }),
    { cause: err },
  );
}

function rollSessionUsage(
  agentId: string,
  sessionId: string,
  restoredCostUSD: RestoredCostUSD,
) {
  const map = readSessionsMap(agentId);
  const existing = map[sessionId];
  if (!existing) return;
  const baseChanged = setResumeCostBase(existing, restoredCostUSD);
  if (!existing.usage) {
    if (baseChanged) saveSessionsMap(agentId, map);
    return;
  }
  const u = existing.usage;
  if (
    u.costUSD === 0 &&
    u.inputTokens === 0 &&
    u.outputTokens === 0 &&
    u.cacheReadInputTokens === 0 &&
    u.cacheCreationInputTokens === 0
  ) {
    if (baseChanged) saveSessionsMap(agentId, map);
    return;
  }
  const prior = existing.priorRunsUsage;
  const rolled: PersistedUsage = {
    inputTokens: (prior?.inputTokens ?? 0) + u.inputTokens,
    outputTokens: (prior?.outputTokens ?? 0) + u.outputTokens,
    cacheReadInputTokens:
      (prior?.cacheReadInputTokens ?? 0) + u.cacheReadInputTokens,
    cacheCreationInputTokens:
      (prior?.cacheCreationInputTokens ?? 0) + u.cacheCreationInputTokens,
    costUSD: (prior?.costUSD ?? 0) + u.costUSD,
  };
  map[sessionId] = {
    ...existing,
    priorRunsUsage: rolled,
    usage: undefined,
    lastModified: Date.now(),
  };
  saveSessionsMap(agentId, map);
}

// The cost a resumed Claude CLI restores, read after the roll on the agent's
// host and before the run's first report: the base becomes the lower of it
// and the last reported total. No-op once the run has usage.
//
// A failed read or save throws (usageNotSaved), and the start must stop, as
// for the roll: the base would stay the last reported total while the CLI
// counts on from the lower restored cost, and the run would count too little.
export function setRestoredResumeCost(
  agentId: string,
  sessionId: string,
  restoredCostUSD: number,
): void {
  try {
    const map = readSessionsMap(agentId);
    const existing = map[sessionId];
    if (existing && refineResumeCostBase(existing, restoredCostUSD))
      saveSessionsMap(agentId, map);
  } catch (err) {
    throw usageNotSavedError(err);
  }
}

// The refine of setRestoredResumeCost and its cron-run mirror
// (server/cronjob-persistence.ts). Only while the run has counted nothing:
// the roll keeps an all-zero usage in place, which counts as none. After
// the roll the last reported total is the base alone, so the base becomes
// the lower of it and the restored cost. Returns whether the entry changed.
export function refineResumeCostBase(
  entry: { resumeCostBaseUSD?: number; usage?: PersistedUsage },
  restoredCostUSD: number,
): boolean {
  const u = entry.usage;
  if (
    u &&
    (u.costUSD !== 0 ||
      u.inputTokens !== 0 ||
      u.outputTokens !== 0 ||
      u.cacheReadInputTokens !== 0 ||
      u.cacheCreationInputTokens !== 0)
  )
    return false;
  return setResumeCostBase(entry, restoredCostUSD);
}

// What a resumed backend's cumulative cost counts on from. A number: the
// total the backend restored from its own record; the base is the lower of it
// and the last total the previous run reported, so cost spent after the last
// report still counts once. "last-reported": the backend counts on from a
// total we could not read; the base is that last reported total. null: the
// backend restarts at zero.
export type RestoredCostUSD = number | "last-reported" | null;

// Record (or clear) the cost a resumed backend counts on from. Shared with
// the cron-run mirror (server/cronjob-persistence.ts).
// Returns whether the entry changed.
export function setResumeCostBase(
  entry: { resumeCostBaseUSD?: number; usage?: PersistedUsage },
  restoredCostUSD: RestoredCostUSD,
): boolean {
  let next: number | null = null;
  if (restoredCostUSD !== null) {
    // The raw total the previous run last reported. Call before the roll.
    const lastReported =
      (entry.resumeCostBaseUSD ?? 0) + (entry.usage?.costUSD ?? 0);
    next =
      restoredCostUSD === "last-reported"
        ? lastReported
        : Math.min(restoredCostUSD, lastReported);
  }
  // A base of 0 counts on from zero: the same as no base, and without a base
  // a cumulative cost overwrites as before.
  const base = next !== null && next > 0 ? next : undefined;
  if (entry.resumeCostBaseUSD === base) return false;
  if (base === undefined) delete entry.resumeCostBaseUSD;
  else entry.resumeCostBaseUSD = base;
  return true;
}

// List all sessions for an agent (sorted by most recent first), with topics from sessions.json
export function listAgentSessions(agentId: string): {
  sessionId: string;
  lastModified: number;
  topic: string | null;
  firstUserMessage: string | null;
  cwd: string | null;
  agentType: AgentInfo["agentType"] | null;
  modelFamily: AgentInfo["modelFamily"] | null;
  summary: string | null;
  branched?: boolean;
  forked?: boolean;
}[] {
  if (!isSafeId(agentId)) return [];
  try {
    const agentDir = agentLogDir(agentId);
    if (!existsSync(agentDir)) return [];
    const sessionsMap = loadSessionsMap(agentId);
    let backfilledPreview = false;

    // Collect all forkedFrom values to detect which sessions have been branched FROM
    const branchedFromIds = new Set<string>();
    for (const entry of Object.values(sessionsMap)) {
      if (entry.forkedFrom) branchedFromIds.add(entry.forkedFrom);
    }

    // A crash can leave both forms of one session; list it once.
    const sessionIds: Set<SafeId> = new Set();
    for (const f of readdirSync(agentDir)) {
      const named = sessionIdOfTranscript(f);
      if (named) sessionIds.add(named.sessionId);
    }
    const sessions = [...sessionIds]
      .flatMap((sid) => {
        const file = resolveTranscript(agentDir, sid);
        return file ? [{ sid, file }] : [];
      })
      .map(({ sid, file }) => {
        const entry = sessionsMap[sid];
        let legacyPreview: string | null = null;
        if (entry?.firstUserMessage === undefined) {
          legacyPreview = readLegacySessionPreview(file);
          if (entry) {
            sessionsMap[sid] = {
              ...entry,
              firstUserMessage: legacyPreview,
            };
            backfilledPreview = true;
          }
        }
        const effectiveEntry = sessionsMap[sid];
        return {
          sessionId: sid,
          lastModified:
            effectiveEntry?.lastModified ?? Bun.file(file.path).lastModified,
          topic: storedTopic(effectiveEntry?.topic),
          firstUserMessage:
            effectiveEntry?.firstUserMessage ?? legacyPreview ?? null,
          cwd: effectiveEntry?.cwd ?? null,
          agentType: effectiveEntry?.agentType ?? null,
          modelFamily: effectiveEntry?.modelFamily ?? null,
          summary: storedSummary(effectiveEntry?.summary),
          ...(branchedFromIds.has(sid) ? { branched: true as const } : {}),
          ...(effectiveEntry?.forkedFrom ? { forked: true as const } : {}),
        };
      })
      .sort((a, b) => b.lastModified - a.lastModified);
    // A failed read gave {}: no entry, so no backfill and no save.
    if (backfilledPreview) {
      try {
        saveSessionsMap(agentId, sessionsMap);
      } catch (err) {
        console.error(`Failed to save sessions map of ${agentId}:`, err);
      }
    }
    return sessions;
  } catch {
    return [];
  }
}

// Whether listAgentSessions lists the session: the agent's log folder holds
// its transcript, in either form.
export function agentHasSession(agentId: string, sessionId: SafeId): boolean {
  return (
    isSafeId(agentId) &&
    resolveTranscript(agentLogDir(agentId), sessionId) !== null
  );
}

// Whether the agent has a folder under logs/, live or gone.
export function agentHasLogs(agentId: SafeId): boolean {
  return existsSync(agentLogDir(agentId));
}

// List every agent id that has a log directory on disk. Killed agents stay
// here even though they're gone from agents.json, so /isomux-usage can still account
// for their historical token spend.
export function listAllAgentIdsOnDisk(): string[] {
  try {
    if (!existsSync(LOGS_DIR)) return [];
    return readdirSync(LOGS_DIR, { withFileTypes: true })
      .filter((d) => d.isDirectory() && d.name.startsWith("agent-"))
      .map((d) => d.name);
  } catch {
    return [];
  }
}
