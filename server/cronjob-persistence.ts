// Persistence layer for cronjobs and their runs. Mirrors the agent persistence
// shape (sessions.json + per-session JSONL) under one extra layer of nesting:
//
//   ~/.isomux/cronjobs/
//     cronjobs.json                    Cronjob[] config
//     cronjob-history.json             CronjobHistory: names, and who owned the deleted cronjobs
//     <jobId>/
//       runs.json                      CronjobRun[] index
//       <runId>/
//         sessions.json                fork lineage + per-session usage (same shape as agent)
//         <sessionId>.jsonl            append-only log
import { requireSafeId, type SafeId } from "./safe-id.ts";
import {
  applySplitWrite,
  type PersistedSplit,
  type SplitWrite,
} from "./usage-split-ledger.ts";
import { join } from "path";
import { STATE_ROOT } from "./config.ts";
import {
  mkdirSync,
  readFileSync,
  existsSync,
  appendFileSync,
  readdirSync,
} from "fs";
import type { Cronjob, CronjobRun, LogEntry } from "../shared/types.ts";
import { errMessage } from "../shared/errors.ts";
import { transcriptEntries } from "./jsonl-line.ts";
import {
  prepareLogEntry,
  atomicWriteFileSync,
  refineResumeCostBase,
  setResumeCostBase,
  usageNotSavedError,
  type PersistedUsage,
  type RestoredCostUSD,
} from "./persistence.ts";

const ISOMUX_DIR = STATE_ROOT;
const CRONJOBS_DIR = join(ISOMUX_DIR, "cronjobs");
const CRONJOBS_FILE = join(CRONJOBS_DIR, "cronjobs.json");
const CRONJOB_HISTORY_FILE = join(CRONJOBS_DIR, "cronjob-history.json");
const CRONJOBS_PROMPT_FILE = join(CRONJOBS_DIR, "cronjobs-prompt.md");

// Importing this module is side-effect-free: CRONJOBS_DIR is created lazily by
// atomicWriteFileSync (top-level cronjob files) and by the per-job / per-run
// mkdir calls below, rather than at module load.

// Cronjobs system prompt - owned by cronjob-manager and stored in its own
// file, not folded into office-config.json. Two managers writing the same
// JSON with stale in-memory copies would silently clobber each other (one
// of the v1 review blockers).
export function loadCronjobsPrompt(): string | null {
  try {
    if (!existsSync(CRONJOBS_PROMPT_FILE)) return null;
    const content = readFileSync(CRONJOBS_PROMPT_FILE, "utf-8");
    return content.trim() ? content : null;
  } catch {
    return null;
  }
}

export function saveCronjobsPrompt(value: string | null) {
  try {
    atomicWriteFileSync(CRONJOBS_PROMPT_FILE, value ?? "");
  } catch (err) {
    console.error("Failed to save cronjobs prompt:", err);
  }
}

// One-shot migration on startup: if cronjobs-prompt.md doesn't exist yet,
// look for a legacy `cronjobsPrompt` field in office-config.json (added
// during v1 development) and copy it over. Idempotent across restarts.
export function migrateCronjobsPromptFromOfficeConfig() {
  if (existsSync(CRONJOBS_PROMPT_FILE)) return;
  try {
    const officePath = join(ISOMUX_DIR, "office-config.json");
    if (!existsSync(officePath)) return;
    const parsed = JSON.parse(readFileSync(officePath, "utf-8")) as {
      cronjobsPrompt?: unknown;
    };
    if (
      typeof parsed.cronjobsPrompt === "string" &&
      parsed.cronjobsPrompt.trim()
    ) {
      atomicWriteFileSync(CRONJOBS_PROMPT_FILE, parsed.cronjobsPrompt);
    }
  } catch {}
}

export function loadCronjobs(): Cronjob[] {
  try {
    if (!existsSync(CRONJOBS_FILE)) return [];
    const records = JSON.parse(readFileSync(CRONJOBS_FILE, "utf-8")) as Array<
      Cronjob & { device?: string | null; agentType?: Cronjob["agentType"] }
    >;
    // Migrate legacy `device` field → `username` (the field's actual semantics
    // has always been "the member's name").
    let migrated = 0;
    for (const r of records) {
      if (r.device !== undefined && r.username === undefined) {
        r.username = r.device ?? null;
        migrated++;
      }
      delete (r as { device?: unknown }).device;
      // Default agentType for records written before Codex cron support.
      // Read-time only - saveCronjobs will fold it in on the next write.
      if (r.agentType === undefined) r.agentType = "claude";
      // Migrate "auto" permissionMode to "bypassPermissions". Pre-port cron
      // passed permissionMode straight to the SDK without a canUseTool
      // callback, so the SDK's internal "auto" classifier resolved the
      // approvals. Post-port, ClaudeSession always installs canUseTool and
      // cron has no resolver - an "auto" classifier mismatch would hang the
      // run until the 30-min hard timeout. bypassPermissions is the safest
      // unattended fallback.
      if ((r as { permissionMode?: string }).permissionMode === "auto") {
        (r as { permissionMode?: string }).permissionMode = "bypassPermissions";
      }
    }
    if (migrated > 0) {
      console.log(
        `[migration] migrated ${migrated} cronjob(s) from device → username`,
      );
    }
    return records;
  } catch (err) {
    console.error("Failed to load cronjobs:", err);
    return [];
  }
}

export function saveCronjobs(cronjobs: Cronjob[]) {
  try {
    saveCronjobsOrThrow(cronjobs);
  } catch (err) {
    console.error("Failed to save cronjobs:", err);
  }
}

// THROWS on a failed write: the tick's save of the next slot, whose failure
// it retries (cronjob-manager.ts tick).
export function saveCronjobsOrThrow(cronjobs: Cronjob[]) {
  atomicWriteFileSync(CRONJOBS_FILE, JSON.stringify(cronjobs, null, 2));
}

export type CronjobHistory = Record<
  string,
  {
    lastName: string;
    // Written at the delete, for a follow-up to an old run: the schedule's
    // hostChanges, and whether its owner had an OS user of their own.
    hostChanges?: number;
    ownerIsolated?: true;
    // Written at the delete, for a later change of the host its runs used
    // (cronjob-host-hold.ts). Absent on a row from before the field: whose
    // the schedule was is then not known.
    owner?: Pick<Cronjob, "userId" | "createdByAgentId" | "createdAt">;
  }
>;

// A missing file is {}; any other read or parse error throws.
function readCronjobHistory(): CronjobHistory {
  if (!existsSync(CRONJOB_HISTORY_FILE)) return {};
  return JSON.parse(
    readFileSync(CRONJOB_HISTORY_FILE, "utf-8"),
  ) as CronjobHistory;
}

export function loadCronjobHistory(): CronjobHistory {
  try {
    return readCronjobHistory();
  } catch (err) {
    console.error("Failed to load cronjob history:", err);
    return {};
  }
}

// A failed read saves nothing: the file is the only record of who owned a
// deleted schedule.
export function updateCronjobHistory(
  change: (history: CronjobHistory) => void,
): void {
  let history: CronjobHistory;
  try {
    history = readCronjobHistory();
  } catch (err) {
    console.error("Failed to update cronjob history:", err);
    return;
  }
  change(history);
  saveCronjobHistory(history);
}

export function saveCronjobHistory(history: CronjobHistory) {
  try {
    atomicWriteFileSync(CRONJOB_HISTORY_FILE, JSON.stringify(history, null, 2));
  } catch (err) {
    console.error("Failed to save cronjob history:", err);
  }
}

function jobDir(jobId: SafeId): string {
  return join(CRONJOBS_DIR, jobId);
}

function runsFile(jobId: SafeId): string {
  return join(jobDir(jobId), "runs.json");
}

function runDir(jobId: SafeId, runId: SafeId): string {
  return join(jobDir(jobId), runId);
}

function sessionsMapFile(jobId: SafeId, runId: SafeId): string {
  return join(runDir(jobId, runId), "sessions.json");
}

function sessionLogFile(
  jobId: SafeId,
  runId: SafeId,
  sessionId: SafeId,
): string {
  return join(runDir(jobId, runId), `${sessionId}.jsonl`);
}

export function loadRuns(jobId: string): CronjobRun[] {
  try {
    return loadRunsStrict(jobId);
  } catch (err) {
    console.error(`Failed to load runs for ${jobId}:`, err);
    return [];
  }
}

// The boot's read of a job's rows for the slot check: [] when runs.json is
// missing, THROWS when it cannot be read or parsed.
export function loadRunsStrict(jobId: string): CronjobRun[] {
  const file = runsFile(requireSafeId(jobId));
  if (!existsSync(file)) return [];
  const runs = JSON.parse(readFileSync(file, "utf-8")) as Array<
    CronjobRun & { agentTypeSnapshot?: CronjobRun["agentTypeSnapshot"] }
  >;
  for (const r of runs) {
    // Default agentTypeSnapshot for rows written before Codex cron support.
    if (r.agentTypeSnapshot === undefined) r.agentTypeSnapshot = "claude";
    // Same "auto" → "bypassPermissions" migration as cronjobs.json. Snapshot
    // values only describe what *was* run, so coercing them doesn't change
    // historical truth - but it prevents resume/edit from re-using "auto"
    // for a new turn on the same run row.
    if (
      (r as { permissionModeSnapshot?: string }).permissionModeSnapshot ===
      "auto"
    ) {
      (r as { permissionModeSnapshot?: string }).permissionModeSnapshot =
        "bypassPermissions";
    }
  }
  return runs;
}

export function saveRuns(jobId: string, runs: CronjobRun[]) {
  try {
    const job = requireSafeId(jobId);
    mkdirSync(jobDir(job), { recursive: true });
    atomicWriteFileSync(runsFile(job), JSON.stringify(runs, null, 2));
  } catch (err) {
    console.error(`Failed to save runs for ${jobId}:`, err);
  }
}

// Append a single run (writes the whole JSON file). THROWS on a failed
// write: a run whose row is not on disk does not start (every fire path
// writes the row first).
export function appendRun(jobId: string, run: CronjobRun) {
  const job = requireSafeId(jobId);
  const runs = loadRuns(job);
  runs.push(run);
  mkdirSync(jobDir(job), { recursive: true });
  atomicWriteFileSync(runsFile(job), JSON.stringify(runs, null, 2));
}

export function updateRun(
  jobId: string,
  runId: string,
  patch: Partial<CronjobRun>,
): CronjobRun | null {
  const runs = loadRuns(jobId);
  const idx = runs.findIndex((r) => r.id === runId);
  if (idx < 0) return null;
  runs[idx] = { ...runs[idx], ...patch };
  saveRuns(jobId, runs);
  return runs[idx];
}

// One read-modify-write of a run row: `change` gets the row as the file has
// it and answers the patch, or null to leave the row as it is. Returns the
// saved row, or null when the row is gone or `change` answered null. THROWS
// when runs.json cannot be read or written.
export function updateRunOrThrow(
  jobId: string,
  runId: string,
  change: (row: CronjobRun) => Partial<CronjobRun> | null,
): CronjobRun | null {
  const job = requireSafeId(jobId);
  const runs = loadRunsStrict(job);
  const idx = runs.findIndex((r) => r.id === runId);
  const patch = idx < 0 ? null : change(runs[idx]);
  if (!patch) return null;
  runs[idx] = { ...runs[idx], ...patch };
  atomicWriteFileSync(runsFile(job), JSON.stringify(runs, null, 2));
  return runs[idx];
}

export function findRun(jobId: string, runId: string): CronjobRun | null {
  return loadRuns(jobId).find((r) => r.id === runId) ?? null;
}

// List every cronjobId that has a directory on disk, even if its config is
// gone. Used by /isomux-usage and reconciliation. Filtered to 8-char hex (the
// generateHexId format) so stray dirs (editor swap files, future siblings
// like `tmp/`) aren't mistaken for cronjob ids.
const HEX8 = /^[a-f0-9]{8}$/;
export function listAllCronjobIdsOnDisk(): string[] {
  try {
    if (!existsSync(CRONJOBS_DIR)) return [];
    return readdirSync(CRONJOBS_DIR, { withFileTypes: true })
      .filter((d) => d.isDirectory() && HEX8.test(d.name))
      .map((d) => d.name);
  } catch {
    return [];
  }
}

// Usage fields: the agent-side SessionsMap comment (persistence.ts).
type RunSessionsMap = Record<
  string,
  {
    claudeConfigDir?: string;
    topic: string | null;
    lastModified: number;
    forkedFrom?: string;
    forkMessageId?: string;
    usage?: PersistedUsage;
    priorRunsUsage?: PersistedUsage;
    // The usage split (server/usage-split.ts): never rolled.
    split?: PersistedSplit;
    resumeCostBaseUSD?: number;
    lastAccountedUsageId?: string;
  }
>;

// Mirror of readSessionsMap (agent side): a missing file is {}; any other
// read or parse error throws.
function readRunSessionsMap(jobId: string, runId: string): RunSessionsMap {
  const file = sessionsMapFile(requireSafeId(jobId), requireSafeId(runId));
  if (!existsSync(file)) return {};
  return JSON.parse(readFileSync(file, "utf-8")) as RunSessionsMap;
}

// For readers that show the map: a read error logs and gives {}.
export function loadRunSessionsMap(
  jobId: string,
  runId: string,
): RunSessionsMap {
  try {
    return readRunSessionsMap(jobId, runId);
  } catch (err) {
    console.error(
      `Failed to read run sessions map ${jobId}/${runId}: ${errMessage(err)}`,
    );
    return {};
  }
}

// Mirror of updateSessionsMap (agent side): a failed read saves nothing.
function updateRunSessionsMap(
  jobId: string,
  runId: string,
  change: (map: RunSessionsMap) => boolean | void,
): boolean {
  try {
    const map = readRunSessionsMap(jobId, runId);
    if (change(map) === false) return false;
    saveRunSessionsMap(jobId, runId, map);
    return true;
  } catch (err) {
    console.error(`Failed to update run sessions map ${jobId}/${runId}:`, err);
    return false;
  }
}

export function getRunSessionClaudeConfigDir(
  jobId: string,
  runId: string,
  sessionId: string,
): string | undefined {
  return loadRunSessionsMap(jobId, runId)[sessionId]?.claudeConfigDir;
}

export function ensureRunSessionClaudeConfigDir(
  jobId: string,
  runId: string,
  sessionId: string,
  root: string,
): string {
  let pinned = root;
  updateRunSessionsMap(jobId, runId, (map) => {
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

// Throws when the save fails.
function saveRunSessionsMap(jobId: string, runId: string, map: RunSessionsMap) {
  const job = requireSafeId(jobId);
  const run = requireSafeId(runId);
  mkdirSync(runDir(job, run), { recursive: true });
  atomicWriteFileSync(sessionsMapFile(job, run), JSON.stringify(map, null, 2));
}

// Mirror of persistSessionFork (agent side) for cronjob runs. Records that
// `sessionId` was forked from `forkedFrom` at log entry `forkMessageId`, so
// loadRunLogWithAncestors can walk back through the chain when rendering.
export function persistRunSessionFork(
  jobId: string,
  runId: string,
  sessionId: string,
  forkedFrom: string,
  forkMessageId: string,
) {
  updateRunSessionsMap(jobId, runId, (map) => {
    const existing = map[sessionId] ?? { topic: null, lastModified: 0 };
    map[sessionId] = {
      ...existing,
      topic: existing.topic ?? null,
      lastModified: Date.now(),
      forkedFrom,
      forkMessageId,
    };
  });
}

// Mirror of rollSessionUsageOnResume (agent side): roll the current-run usage
// into the prior-runs accumulator before the resume call, and record the cost
// a resumed Claude process counts on from (`restoredCostUSD`). A failed read
// or save throws, and the resume stops, as on the agent side.
export function rollRunSessionUsageOnResume(
  jobId: string,
  runId: string,
  sessionId: string,
  restoredCostUSD: RestoredCostUSD = null,
) {
  try {
    rollRunSessionUsage(jobId, runId, sessionId, restoredCostUSD);
  } catch (err) {
    throw usageNotSavedError(err);
  }
}

function rollRunSessionUsage(
  jobId: string,
  runId: string,
  sessionId: string,
  restoredCostUSD: RestoredCostUSD,
) {
  const map = readRunSessionsMap(jobId, runId);
  const existing = map[sessionId];
  if (!existing) return;
  const baseChanged = setResumeCostBase(existing, restoredCostUSD);
  if (!existing.usage) {
    if (baseChanged) saveRunSessionsMap(jobId, runId, map);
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
    if (baseChanged) saveRunSessionsMap(jobId, runId, map);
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
  saveRunSessionsMap(jobId, runId, map);
}

// Mirror of setRestoredResumeCost (agent side): a failed read or save throws.
export function setRunRestoredResumeCost(
  jobId: string,
  runId: string,
  sessionId: string,
  restoredCostUSD: number,
): void {
  try {
    const map = readRunSessionsMap(jobId, runId);
    const existing = map[sessionId];
    if (existing && refineResumeCostBase(existing, restoredCostUSD))
      saveRunSessionsMap(jobId, runId, map);
  } catch (err) {
    throw usageNotSavedError(err);
  }
}

export function accumulateRunSessionUsage(
  jobId: string,
  runId: string,
  sessionId: string,
  turnTokens: Omit<PersistedUsage, "costUSD">,
  runCostUSD: number,
  accounting?: { costMode?: "turn"; usageId?: string },
  split?: SplitWrite,
): boolean {
  return updateRunSessionsMap(jobId, runId, (map) => {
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
      // As accumulateSessionUsage: with a resume base, re-anchor instead of
      // going down; without one, cumulative cost overwrites.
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

// False when the write failed; the error is logged here. Only the run-message
// acceptance path acts on it (task 44872c41).
export function appendRunLog(
  jobId: string,
  runId: string,
  sessionId: string,
  entry: LogEntry,
): boolean {
  entry = prepareLogEntry(entry);
  try {
    const job = requireSafeId(jobId);
    const run = requireSafeId(runId);
    const session = requireSafeId(sessionId);
    mkdirSync(runDir(job, run), { recursive: true });
    appendFileSync(
      sessionLogFile(job, run, session),
      JSON.stringify(entry) + "\n",
    );
    return true;
  } catch (err) {
    console.error(
      `Failed to write run log ${jobId}/${runId}/${sessionId}:`,
      err,
    );
    return false;
  }
}

export function loadRunLog(
  jobId: string,
  runId: string,
  sessionId: string,
): LogEntry[] {
  try {
    const file = sessionLogFile(
      requireSafeId(jobId),
      requireSafeId(runId),
      requireSafeId(sessionId),
    );
    if (!existsSync(file)) return [];
    // A torn line costs only its cut part; the file is never rewritten here.
    return transcriptEntries<LogEntry>(readFileSync(file, "utf-8"), file);
  } catch (err) {
    console.error(
      `Failed to load run log ${jobId}/${runId}/${sessionId}:`,
      err,
    );
    return [];
  }
}

// Whether the run's folder shows that its engine gave it a session: an entry in
// its sessions map, or a log that is not the placeholder's.
// A folder that cannot be read counts as one with a session.
export function runHadSession(jobId: string, runId: string): boolean {
  try {
    if (Object.keys(readRunSessionsMap(jobId, runId)).length > 0) return true;
    const dir = runDir(requireSafeId(jobId), requireSafeId(runId));
    return (
      existsSync(dir) &&
      readdirSync(dir).some(
        (name) => name.endsWith(".jsonl") && !name.startsWith("pending-"),
      )
    );
  } catch (err) {
    console.error(
      `Failed to read the folder of run ${jobId}/${runId}: ${errMessage(err)}`,
    );
    return true;
  }
}

// Walk the fork chain and concatenate ancestor log entries the same way
// loadLogWithAncestors does for agents. For v1 cronjobs, runs typically have a
// single root session, but the structure supports forks via the same mechanism.
export function loadRunLogWithAncestors(
  jobId: string,
  runId: string,
  sessionId: string,
): LogEntry[] {
  const sessionsMap = loadRunSessionsMap(jobId, runId);
  const chain: { sessionId: string; forkMessageId?: string }[] = [];
  let current: string | undefined = sessionId;
  const visited = new Set<string>();
  while (current) {
    if (visited.has(current)) break;
    visited.add(current);
    const meta: RunSessionsMap[string] | undefined = sessionsMap[current];
    chain.unshift({ sessionId: current, forkMessageId: meta?.forkMessageId });
    current = meta?.forkedFrom;
  }
  const result: LogEntry[] = [];
  for (let i = 0; i < chain.length; i++) {
    const entries = loadRunLog(jobId, runId, chain[i].sessionId);
    if (i < chain.length - 1) {
      const cutoffId = chain[i + 1].forkMessageId;
      for (const entry of entries) {
        if (entry.id === cutoffId) break;
        result.push(entry);
      }
    } else {
      result.push(...entries);
    }
  }
  return result;
}
