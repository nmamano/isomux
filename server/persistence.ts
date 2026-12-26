import { redactLogEntry, redactSecretText } from "./log-redaction.ts";
import {
  applySplitWrite,
  type PersistedSplit,
  type SplitWrite,
} from "./usage-split-ledger.ts";
import {
  msg,
  renderLogText,
  type LogPart,
} from "../shared/i18n/log-message.ts";
import { LocalizedError } from "./localized-error.ts";
import { translatorFor } from "../shared/i18n/translate.ts";
import { SUPPORTED_LANGUAGES } from "../shared/languages.ts";
import type { RoomPet } from "../shared/pets.ts";
import type { RoomSkin } from "../shared/room-skins.ts";
import type { RoomDecor } from "../shared/room-decor.ts";
import type { AgentAccess } from "../shared/agent-access.ts";
import { basename, join, dirname } from "path";
import { STATE_ROOT } from "./config.ts";
import { mimeTypeForFilename } from "./mime-types.ts";
import { jsonlValues, transcriptEntries } from "./jsonl-line.ts";
import {
  TRANSCRIPT_SUFFIX,
  inflateTranscript,
  readTranscriptHeadSync,
  readTranscriptSync,
  resolveTranscript,
  preSessionLogPath,
  sessionIdOfTranscript,
  type TranscriptFile,
} from "./transcript-files.ts";
import {
  mkdirSync,
  appendFileSync,
  chmodSync,
  readFileSync,
  writeFileSync,
  existsSync,
  readdirSync,
  renameSync,
  rmSync,
  createReadStream,
} from "fs";
import { createHash, randomBytes } from "crypto";
import {
  mkdir,
  open,
  rename,
  stat,
  unlink,
  type FileHandle,
} from "fs/promises";
import type {
  AgentFailure,
  AgentInfo,
  Attachment,
  BackgroundTask,
  EffortLevel,
  KilledAgentSummary,
  LogEntry,
  OfficeSettings,
  ScheduledMessageEntry,
} from "../shared/types.ts";
import {
  familyFromLegacyModel,
  generateRoomId,
  MAX_UPLOAD_BYTES,
} from "../shared/types.ts";
import { voiceChoiceOf, type VoiceChoice } from "../shared/voice.ts";
import { errMessage } from "../shared/errors.ts";
import { isSafeId, requireSafeId, type SafeId } from "./safe-id.ts";
import { normalizePublicOrigin } from "../shared/public-origin.ts";
import { sessionMessagePreview } from "../shared/session-label.ts";
import {
  isProviderNotice,
  storedSummary,
  storedTopic,
} from "./stored-session-text.ts";
import { TRUSTED_PROXY_VALUES, type TrustedProxy } from "./proxy-trust.ts";
import type { TurnInFlightRecord } from "./restart-wake.ts";
import {
  DEFAULT_MEMBER_SHARE,
  validMemberShare,
} from "../shared/member-usage-share.ts";

const ISOMUX_DIR = STATE_ROOT;
const LOGS_DIR = join(ISOMUX_DIR, "logs");

function agentLogDir(agentId: SafeId): string {
  return join(LOGS_DIR, agentId);
}
const AGENTS_FILE = join(ISOMUX_DIR, "agents.json");
const OFFICE_PROMPT_FILE = join(ISOMUX_DIR, "office-prompt.md");
const OFFICE_CONFIG_FILE = join(ISOMUX_DIR, "office-config.json");
const AGENT_HISTORY_FILE = join(ISOMUX_DIR, "agent-history.json");

// Importing this module is side-effect-free: state directories are created
// lazily by atomicWriteFileSync (and by the per-agent log/file writers below)
// rather than at module load, so tests and other runtimes can import the
// persistence API without touching the filesystem.

// Atomic file write: write to a sibling .tmp file then rename. Renames are
// atomic on the same filesystem, so a concurrent reader (notably the backup
// tarball) sees either the previous contents or the new contents, never a
// half-written file. JSONL appends are line-tolerant and skip this.
// `mode`, when given, is applied to the TEMP file before the rename, so the
// file is never readable at the ambient umask even for the instant between
// creation and publication. It is chmod'd explicitly rather than passed to
// writeFileSync because that option only takes effect when the file is
// CREATED - a stale .tmp left by an interrupted write would otherwise keep its
// old, laxer permissions.
export function atomicWriteFileSync(
  path: string,
  data: string | Buffer,
  mode?: number,
) {
  // Ensure the target directory exists. This is the single choke point for
  // every top-level state-file write (agents/tasks/office config, users,
  // invites/sessions, cronjob config), so creating dirname here is what lets
  // this module import side-effect-free while still guaranteeing the directory
  // exists on the first write. Recursive mkdir is a no-op once it exists.
  mkdirSync(dirname(path), { recursive: true });
  const tmp = path + ".tmp";
  writeFileSync(tmp, data, mode !== undefined ? { mode } : undefined);
  if (mode !== undefined) chmodSync(tmp, mode);
  renameSync(tmp, path);
}

// Returned entries are owned by persistence and must remain immutable,
// including their nested payloads. Managers reuse them for cache, events and
// disk backfill. A memo miss only costs another scan.
const preparedLogEntries = new WeakSet<LogEntry>();

// Failure must not drop the entry or print the failed payload/exception.
// A redacted message is kept only when no language's render of it shows a
// secret shape (task c37a7365): a translated template can put a label
// ("secret:") next to a value where English has none, and the UI would show
// that render. The English content was redacted as a whole, so it stays.
function messageCleanInEveryLanguage(message: unknown): boolean {
  if (!Array.isArray(message)) return false;
  return SUPPORTED_LANGUAGES.every(({ code }) => {
    const text = renderLogText(translatorFor(code), message as LogPart[]);
    return redactSecretText(text) === text;
  });
}

// Every part list an entry stores goes through this one check: the entry's
// `message` and the /help body's metadata.helpContentMessage. A list that
// fails is dropped alone; the English text beside it stays.
function dropUncleanMessages(entry: LogEntry): void {
  if (entry.message && !messageCleanInEveryLanguage(entry.message))
    delete entry.message;
  const metadata = entry.metadata;
  if (
    metadata &&
    Object.hasOwn(metadata, "helpContentMessage") &&
    !messageCleanInEveryLanguage(metadata.helpContentMessage)
  ) {
    const { helpContentMessage: _dropped, ...rest } = metadata;
    entry.metadata = rest;
  }
}

export function prepareLogEntry(entry: LogEntry): LogEntry {
  if (preparedLogEntries.has(entry)) return entry;
  try {
    // A fresh copy: the producer's entry stays unprepared.
    const out = redactLogEntry(entry);
    dropUncleanMessages(out);
    preparedLogEntries.add(out);
    return out;
  } catch {
    console.error(
      "Log secret redaction failed; keeping original entry.",
      entry.id,
      entry.kind,
    );
    return entry;
  }
}

export function appendLog(agentId: string, sessionId: string, entry: LogEntry) {
  try {
    appendLogOrThrow(agentId, sessionId, entry);
  } catch (err) {
    console.error("Failed to write log:", err);
  }
}

// appendLog for a caller that must know the entry reached the transcript (a
// member message the server acknowledges, task 51de8814). Throws when the
// JSONL write fails; the first-user-message index is metadata, so its failure
// is only logged.
export function appendLogOrThrow(
  agentId: string,
  sessionId: string,
  entry: LogEntry,
) {
  // Ephemeral entries (UI-only lines such as a permission prompt's fallback)
  // must never reach disk - guarded here as defense-in-depth so future callers
  // can't accidentally persist one by going through appendLog directly.
  if (entry.ephemeral) return;
  const fileId = requireSafeId(sessionId);
  const agentDir = agentLogDir(requireSafeId(agentId));
  entry = prepareLogEntry(entry);
  mkdirSync(agentDir, { recursive: true });
  // A compressed session goes back to plain before its next entry. When that
  // fails this throws: a fresh .jsonl beside the .gz would hide the history.
  inflateTranscript(agentDir, fileId);
  const logFile = join(agentDir, `${fileId}${TRANSCRIPT_SUFFIX}`);
  appendFileSync(logFile, JSON.stringify(entry) + "\n");
  if (entry.kind === "user_message") {
    try {
      persistSessionFirstUserMessage(agentId, sessionId, entry.content);
    } catch (err) {
      console.error("Failed to write log:", err);
    }
  }
}

// The pre-session file (transcript-files.ts preSessionLogPath): the
// non-ephemeral chat lines of an agent that has no session id yet.
export function appendPreSessionLog(agentId: string, entry: LogEntry): void {
  if (entry.ephemeral) return;
  const agentDir = agentLogDir(requireSafeId(agentId));
  mkdirSync(agentDir, { recursive: true });
  appendFileSync(
    preSessionLogPath(agentDir),
    JSON.stringify(prepareLogEntry(entry)) + "\n",
  );
}

// Its entries, oldest first; [] when there is no file.
export function loadPreSessionLog(agentId: string): LogEntry[] {
  let content: string;
  try {
    content = readFileSync(
      preSessionLogPath(agentLogDir(requireSafeId(agentId))),
      "utf8",
    );
  } catch {
    return [];
  }
  // A torn line (a crash mid-append) costs only its cut part.
  return jsonlValues(content).filter(
    (e): e is LogEntry => typeof (e as LogEntry | null)?.id === "string",
  );
}

// Replaces the file with `entries` (ephemeral ones left out); an empty list
// deletes it.
export function writePreSessionLog(agentId: string, entries: LogEntry[]): void {
  const path = preSessionLogPath(agentLogDir(requireSafeId(agentId)));
  const kept = entries.filter((e) => !e.ephemeral);
  if (kept.length === 0) {
    rmSync(path, { force: true });
    return;
  }
  atomicWriteFileSync(
    path,
    kept.map((e) => JSON.stringify(prepareLogEntry(e)) + "\n").join(""),
  );
}

// An entry written before attachments: it names its image files.
type OldLogEntry = LogEntry & { images?: string[] };

export function loadLog(agentId: string, sessionId: string): LogEntry[] {
  if (!isSafeId(agentId) || !isSafeId(sessionId)) return [];
  try {
    const logFile = resolveTranscript(agentLogDir(agentId), sessionId);
    if (!logFile) return [];
    // A torn line costs only its cut part; the file is never rewritten here.
    const text = readTranscriptSync(logFile);
    return transcriptEntries<OldLogEntry>(text, logFile.path).map((entry) => {
      if (entry.images && !entry.attachments) {
        entry.attachments = entry.images.map((filename) => {
          const mediaType = mimeTypeForFilename(filename);
          return { filename, originalName: filename, mediaType, size: 0 };
        });
        delete entry.images;
      }
      return entry;
    });
  } catch (err) {
    console.error("Failed to load log:", err);
    return [];
  }
}

/**
 * Load log entries for a session, including ancestor entries from forked-from sessions.
 * Walks the forkedFrom chain in sessions.json: for each ancestor, loads entries before
 * forkMessageId (the edited message). Concatenates oldest-ancestor-first, then the
 * fork's own entries. This avoids duplicating log entries across JSONL files.
 */
export function loadLogWithAncestors(
  agentId: string,
  sessionId: string,
): LogEntry[] {
  const sessionsMap = loadSessionsMap(agentId);

  // Build the ancestor chain: [oldest ancestor, ..., immediate parent, self]
  const chain: { sessionId: string; forkMessageId?: string }[] = [];
  let current: string | undefined = sessionId;
  const visited = new Set<string>(); // guard against cycles
  while (current) {
    if (visited.has(current)) break;
    visited.add(current);
    const meta: { forkedFrom?: string; forkMessageId?: string } | undefined =
      sessionsMap[current];
    chain.unshift({ sessionId: current, forkMessageId: meta?.forkMessageId });
    current = meta?.forkedFrom;
  }

  const result: LogEntry[] = [];
  for (let i = 0; i < chain.length; i++) {
    const entries = loadLog(agentId, chain[i].sessionId);
    if (i < chain.length - 1) {
      // Ancestor: take entries before the fork point (the edited message)
      const cutoffId = chain[i + 1].forkMessageId;
      for (const entry of entries) {
        if (entry.id === cutoffId) break;
        result.push(entry);
      }
    } else {
      // Self (leaf): take all entries
      result.push(...entries);
    }
  }
  return result;
}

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

// The agent's sessions map. A missing file is {}; any other read or parse
// error throws. Every write reads through this one: a write after a failed
// read would save a map without the agent's other sessions.
export function readSessionsMap(agentId: string): SessionsMap {
  const filePath = sessionsMapPath(agentId);
  if (!existsSync(filePath)) return {};
  return JSON.parse(readFileSync(filePath, "utf-8")) as SessionsMap;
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

function persistSessionFirstUserMessage(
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

// Persisted agent config (subset of AgentInfo + session tracking)
export interface PersistedAgent {
  id: string;
  name: string;
  desk: number;
  cwd: string;
  outfit: AgentInfo["outfit"];
  permissionMode: AgentInfo["permissionMode"];
  // Backend-specific string. Claude: ModelFamily; Codex: GPT-5 family id.
  modelFamily?: string;
  effort?: EffortLevel;
  // Engine. Missing field defaults to "claude" on load (legacy agents spawned
  // before this field was added). Fixed at spawn.
  agentType?: AgentInfo["agentType"];
  // The agent's last failure (AgentInfo.failure). Absent = none.
  failure?: AgentFailure;
  // Codex-only sandbox setting.
  codexSandbox?: AgentInfo["codexSandbox"];
  // OpenCode only: AgentInfo.officeFreeModel. Absent on every agent the
  // office did not seed on a free model.
  officeFreeModel?: string;
  lastSessionId: string | null;
  topic: string | null;
  customInstructions: string | null;
  // Identity reference for per-user env at spawn/resume time. `userId` is
  // authoritative for env lookup (via buildEnvForUserId) and identifies
  // the agent's manager, shown in the system prompt user section. Set at
  // spawn; agents.setManager and a member deletion change it. `manager` is
  // the matching display snapshot of the manager's name; it can go stale
  // across renames. Old files store it as `username` (see MANAGER_ALIAS). Both
  // null on legacy unowned agents.
  userId?: string | null;
  manager?: string | null;
  // Stable room id (matches the container Room.id). Persisted agents
  // are explicitly room-id keyed. Physical nesting under rooms stays the source
  // of truth, so this is optional and backfilled from the container on load -
  // there is no structural flatten to {rooms, agents} (deferred/not
  // required).
  roomId?: string;
  // Privileged-token flag (default false). Stamped into the agent's bearer
  // token at mint time so it carries its spawning user's room-scoped operator
  // capabilities. Absent on agents persisted before this field landed; read
  // sites coerce a missing value with `?? false`, so there is NO migration
  // backfill (which keeps the saveAgents→loadAgents round-trip lossless - see
  // migratePersistedAgent).
  // Who spawned the agent and the root of its spawn tree (AgentInfo).
  spawnedByAgentId?: string;
  spawnRootAgentId?: string;
  privileged?: boolean;
  // The access slider stop (AgentInfo). Absent on agents saved before the
  // slider: privileged decides (agentAccessOf). A pack an older version saved
  // beside it is not read: the stop decides the token limits.
  access?: AgentAccess;
  // Automatic handoff switch. Written only when off; absent reads as true.
  autoHandoff?: boolean;
  // Its token trigger. Written only off the default; absent reads as
  // AUTO_HANDOFF_DEFAULT_TOKENS.
  autoHandoffTokens?: number;
  // The pending resume after a usage limit, epoch ms (server/limit-resume.ts).
  // Absent when none is pending.
  limitResumeAt?: number;
  // ManagedAgent.heardFrom. Absent when empty.
  heardFrom?: string[];
  // ManagedAgent.heardFromMembers (user ids). Absent when empty.
  heardFromMembers?: string[];
  // Background work the next wake must name as ended: the live list at the
  // last save, or the list a release ended. Omitted when none.
  backgroundTasks?: BackgroundTask[];
  // The agent runs on the office sign-in because its member's own sign-in
  // reached its usage limit (server/provider-fallback.ts). Absent when not.
  officeFallback?: true;
}

export interface PersistedUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadInputTokens: number;
  cacheCreationInputTokens: number;
  costUSD: number;
}

// MANAGER_ALIAS: before task f41c93e9 the manager snapshot was stored as
// `username`, and the releases up to task 744fa64a wrote both keys. On load a
// present `manager` key wins, even when null; otherwise `username` is used.
// The loaded record carries `manager` only. Returns false when neither key was
// present (the record is stamped manager:null).
function resolveManagerAlias(record: {
  manager?: string | null;
  username?: string | null;
}): boolean {
  const known = "manager" in record || "username" in record;
  if (!("manager" in record)) record.manager = record.username ?? null;
  delete record.username;
  return known;
}

// Migrate a persisted agent that may have the legacy `model: "claude-opus-4-6"`
// field to the current `modelFamily: "opus"` shape. Mutates in place.
function migratePersistedAgent(
  agent: PersistedAgent & { model?: string },
): void {
  // NOTE: `privileged` needs no backfill here. It's an optional field and every
  // read site coerces a missing value with `?? false`, so a legacy agent (no
  // field) already behaves as not-privileged - and NOT rewriting it keeps the
  // saveAgents->loadAgents round-trip lossless.
  if (agent.modelFamily) return;
  if (typeof agent.model === "string") {
    agent.modelFamily = familyFromLegacyModel(agent.model);
    delete agent.model;
  }
}

export interface Room {
  type?: "office" | "lobby";
  // Bootstrap retry marker, removed after the default lobby agent is present.
  defaultAgentPending?: true;
  id: string; // stable 8-char hex
  name: string; // display name
  prompt: string | null; // room-level prompt
  // The room's chosen pet, or absent/null for the default. Optional because
  // every agents.json written before the picker existed has no such key, and
  // this repo has self-hosters whose files must load unchanged.
  pet?: RoomPet | null;
  // The look the room is drawn in, or absent/null for the office look. Optional
  // for the same reason as `pet`: every agents.json written before skins
  // existed has no such key, and this repo has self-hosters whose files must
  // load unchanged.
  skin?: RoomSkin | null;
  // The decor choices on top of the skin, or absent/null for none. Optional
  // for the same reason as `skin`.
  decor?: RoomDecor | null;
  // Older releases also wrote `backRoom`, the back room setting. Load ignores
  // it: every room but the lobby has a back room (task e2fb9fa0).
  // The folder new agents in the room start in, or absent/null for "~".
  // Optional for the same reason as `pet`.
  cwd?: string | null;
  agents: PersistedAgent[];
}

// Rename a state file that cannot be read or parsed aside with a timestamp
// suffix, so a later save can never clobber data a human might still want to
// inspect; the caller then starts empty. If the rename fails (e.g.
// permissions), the file is left alone: saves may still overwrite it in this
// degraded state, but nothing is written over it at load time. Never throws.
function quarantineCorruptFile(path: string, err: unknown): void {
  const name = basename(path);
  console.error(`Corrupt ${name}; quarantining:`, errMessage(err));
  try {
    renameSync(path, `${path}.corrupt-${Date.now()}`);
  } catch (renameErr) {
    console.error(`Failed to quarantine ${name}:`, errMessage(renameErr));
  }
}

export function loadAgents(): Room[] {
  const defaultRoom = (): Room => ({
    id: generateRoomId(),
    name: "Room 1",
    prompt: null,
    agents: [],
  });
  let rooms: (Room & { envFile?: string })[];
  try {
    if (!existsSync(AGENTS_FILE)) return [defaultRoom()];
    const content = readFileSync(AGENTS_FILE, "utf-8");
    const parsed = JSON.parse(content) as unknown;
    if (!Array.isArray(parsed)) throw new Error("not an array");
    if (parsed.length === 0) return [defaultRoom()];

    const first: unknown = parsed[0];

    if (
      first &&
      typeof first === "object" &&
      "name" in first &&
      "agents" in first
    ) {
      rooms = parsed as (Room & { envFile?: string })[];
    } else if (Array.isArray(first)) {
      rooms = (parsed as PersistedAgent[][]).map((agents, i) => ({
        id: generateRoomId(),
        name: `Room ${i + 1}`,
        prompt: null,
        agents,
      }));
    } else {
      rooms = [
        {
          id: generateRoomId(),
          name: "Room 1",
          prompt: null,
          agents: parsed as PersistedAgent[],
        },
      ];
    }
  } catch (err) {
    // The boot runs on the default room and its first save replaces the
    // file, so move the unreadable bytes aside first.
    quarantineCorruptFile(AGENTS_FILE, err);
    return [defaultRoom()];
  }

  // Migrate each room: fill in missing id / prompt; drop legacy envFile.
  const existingIds: string[] = rooms
    .map((r) => r.id)
    .filter((id): id is string => typeof id === "string" && id.length > 0);
  let strippedRoomEnv = 0;
  let migratedAgents = 0;
  let backfilledRoomIds = 0;
  for (const room of rooms) {
    if (typeof room.id !== "string" || room.id.length === 0) {
      room.id = generateRoomId(existingIds);
      existingIds.push(room.id);
    }
    if (typeof room.prompt !== "string") room.prompt = null;
    if (typeof room.envFile === "string" && room.envFile) {
      console.log(
        `[migration] room "${room.name}" had envFile=${room.envFile} (now removed; add its variables on the Integrations page if you still want them applied)`,
      );
      strippedRoomEnv++;
    }
    delete room.envFile;
    for (const agent of room.agents) {
      migratePersistedAgent(agent);
      // Stamp the stable roomId from the container room so each
      // persisted agent is explicitly room-id keyed. Physical nesting stays the
      // source of truth: backfill when missing, and on the (defensive) mismatch
      // case prefer the container and log.
      if (typeof agent.roomId !== "string" || agent.roomId.length === 0) {
        agent.roomId = room.id;
        backfilledRoomIds++;
      } else if (agent.roomId !== room.id) {
        console.log(
          `[migration] agent ${agent.id} roomId ${agent.roomId} != container room ${room.id}; using container`,
        );
        agent.roomId = room.id;
        backfilledRoomIds++;
      }
      // Stamp manager: null on legacy agents that pre-date the user/device split.
      if (!resolveManagerAlias(agent)) migratedAgents++;
      // userId resolution from the legacy manager snapshot lives in
      // agent-manager.ts (which can statically import users.ts without
      // creating a cycle with persistence.ts). loadAgents() leaves the
      // field unset; restoreAgents() (server/agent-restore.ts) fills it.
    }
  }
  if (migratedAgents > 0) {
    console.log(
      `[migration] migrated ${migratedAgents} agents to unowned (manager:null); spawn new agents to apply per-user env`,
    );
  }
  if (strippedRoomEnv > 0) {
    console.log(
      `[migration] stripped envFile from ${strippedRoomEnv} room(s); env is now per-user`,
    );
  }
  if (backfilledRoomIds > 0) {
    console.log(
      `[migration] stamped roomId on ${backfilledRoomIds} persisted agent(s) from their container room`,
    );
  }
  return rooms;
}

// False when the write failed (logged).
export function saveAgents(rooms: Room[]): boolean {
  try {
    atomicWriteFileSync(AGENTS_FILE, JSON.stringify(rooms, null, 2));
    return true;
  } catch (err) {
    console.error("Failed to save agents:", err);
    return false;
  }
}

// Agent manifest for discovery by other agents. The same manifest is served
// over HTTP as GET /agents (see server/isomux-office.ts); buildManifest is the single
// source of the entry shape so the file and the endpoint can't drift.
const MANIFEST_FILE = join(ISOMUX_DIR, "agents-summary.json");

export interface ManifestAgentInput {
  id: string;
  name: string;
  desk: number;
  // 0-based ordinary room index, or null for a lobby agent (roomName is
  // "Lobby").
  room: number | null;
  roomName: string;
  // Stable room id - the value memory scopeIds and room-targeting routes
  // expect (the 1-based `room` number is display-only).
  roomId: string;
  topic: string | null;
  cwd: string;
  modelFamily: string;
  model: string;
  effort: EffortLevel;
  permissionMode: AgentInfo["permissionMode"];
  sandbox: AgentInfo["codexSandbox"] | null;
  manager: string | null;
}

export function buildManifest(agents: ManifestAgentInput[]) {
  return agents.map((a) => ({
    id: a.id,
    name: a.name,
    desk: a.desk,
    room: a.room === null ? null : a.room + 1, // 1-based for human readability
    roomName: a.roomName,
    roomId: a.roomId,
    topic: a.topic,
    cwd: a.cwd,
    modelFamily: a.modelFamily,
    model: a.model,
    effort: a.effort,
    permissionMode: a.permissionMode,
    sandbox: a.sandbox,
    manager: a.manager,
    logDir: join(LOGS_DIR, a.id),
  }));
}

// The killed-roster analogue, served as GET /agents?killed=1.
// Never written to a file - a killed agent is not something a file-based reader
// polls - but it lives here so `logDir` is derived in exactly one place. The
// KilledAgentSummary fields pass through untouched; logDir is the addition that
// makes the id actionable (it is where the transcripts the log route serves are).
export function buildKilledManifest(killed: readonly KilledAgentSummary[]) {
  return killed.map((k) => ({ ...k, logDir: join(LOGS_DIR, k.id) }));
}

export function writeManifest(agents: ManifestAgentInput[]) {
  try {
    atomicWriteFileSync(
      MANIFEST_FILE,
      JSON.stringify(buildManifest(agents), null, 2),
    );
  } catch (err) {
    console.error("Failed to write manifest:", err);
  }
}

const RECENT_CWDS_FILE = join(ISOMUX_DIR, "recent-cwds.json");
const MAX_RECENT_CWDS = 20;

export function loadRecentCwds(): string[] {
  try {
    if (!existsSync(RECENT_CWDS_FILE)) return [];
    return JSON.parse(readFileSync(RECENT_CWDS_FILE, "utf-8")) as string[];
  } catch {
    return [];
  }
}

export function saveRecentCwd(cwd: string) {
  try {
    const recent = loadRecentCwds().filter((c) => c !== cwd);
    recent.unshift(cwd);
    atomicWriteFileSync(
      RECENT_CWDS_FILE,
      JSON.stringify(recent.slice(0, MAX_RECENT_CWDS), null, 2),
    );
  } catch (err) {
    console.error("Failed to save recent cwd:", err);
  }
}

// Office-level settings stored in office-config.json. envFile remains only as a
// boot-migration marker for old installs.
// On first load, if the legacy office-prompt.md exists and no config file does,
// fold the .md content into the JSON and leave the .md in place as a one-time backup.
//
// The same file also carries deployment-level keys not edited via the UI
// (currently `publicOrigin` - see docs/security-audit.md section 4.2). Those keys
// are NOT part of OfficeSettings; `loadOfficeConfig`/`saveOfficeConfig`
// only surface prompt + envFile + name + experimental settings to the
// UI-mutated office state. Save uses
// a read-modify-write so sibling keys outside OfficeSettings survive UI
// saves.
export function loadOfficeConfig(): OfficeSettings {
  try {
    if (existsSync(OFFICE_CONFIG_FILE)) {
      const parsed = JSON.parse(
        readFileSync(OFFICE_CONFIG_FILE, "utf-8"),
      ) as Partial<OfficeSettings>;
      return {
        prompt:
          typeof parsed.prompt === "string" && parsed.prompt
            ? parsed.prompt
            : null,
        envFile:
          typeof parsed.envFile === "string" && parsed.envFile
            ? parsed.envFile
            : null,
        name:
          typeof parsed.name === "string" && parsed.name.trim()
            ? parsed.name.trim()
            : null,
      };
    }
  } catch (err) {
    console.error("Failed to load office config:", err);
  }
  // Migration: fold legacy office-prompt.md into the config on first load.
  let legacyPrompt: string | null = null;
  try {
    if (existsSync(OFFICE_PROMPT_FILE)) {
      const raw = readFileSync(OFFICE_PROMPT_FILE, "utf-8");
      if (raw.trim()) legacyPrompt = raw;
    }
  } catch {}
  const config: OfficeSettings = {
    prompt: legacyPrompt,
    envFile: null,
    name: null,
  };
  // Only persist if the legacy prompt actually had content - otherwise a fresh
  // install touches a new file for no reason, and the next save/set will write
  // it anyway once there's real data.
  if (legacyPrompt) {
    try {
      atomicWriteFileSync(OFFICE_CONFIG_FILE, JSON.stringify(config, null, 2));
    } catch (err) {
      console.error("Failed to write initial office config:", err);
    }
  }
  return config;
}

export function saveOfficeConfig(config: OfficeSettings) {
  try {
    const merged: Record<string, unknown> = {
      ...readOfficeConfigRaw(),
      prompt: config.prompt,
      envFile: config.envFile,
      name: config.name,
    };
    // Retired panel preferences must not return on a later load.
    delete merged.experimental;
    atomicWriteFileSync(OFFICE_CONFIG_FILE, JSON.stringify(merged, null, 2));
  } catch (err) {
    console.error("Failed to save office config:", err);
  }
}

// The member usage cap switch and member share (server/member-usage-cap.ts).
// Kept in office-config.json beside OfficeSettings; an absent switch reads as
// off, an absent or invalid share as the default.
export function loadMemberUsageCap(): boolean {
  return readOfficeConfigRaw().memberUsageCap === true;
}

export function saveMemberUsageCap(enabled: boolean): void {
  saveOfficeConfigField("memberUsageCap", enabled);
}

// The office's voice default (server/office-voice.ts), beside the settings in
// office-config.json. An absent or unknown value reads as no default.
export function loadOfficeVoice(): VoiceChoice {
  const { voice } = readOfficeConfigRaw();
  return typeof voice === "object" && voice !== null
    ? voiceChoiceOf(voice)
    : {};
}

export function saveOfficeVoice(voice: VoiceChoice): void {
  saveOfficeConfigField("voice", voice);
}

// The fallback to the office sign-in (server/provider-fallback.ts), beside
// the settings in office-config.json. An absent switch reads as off.
export function loadProviderFallback(): boolean {
  return readOfficeConfigRaw().providerFallback === true;
}

export function saveProviderFallback(enabled: boolean): void {
  saveOfficeConfigField("providerFallback", enabled);
}

// The "Record terminals" switch (server/terminal-recorder.ts), beside the
// settings in office-config.json. An absent switch reads as off.
export function loadRecordTerminals(): boolean {
  return readOfficeConfigRaw().recordTerminals === true;
}

export function saveRecordTerminals(enabled: boolean): void {
  saveOfficeConfigField("recordTerminals", enabled);
}

// The owner's switch for one PID namespace per agent
// (server/process-isolation.ts), beside the settings in office-config.json.
// An absent switch reads as on.
export function loadProcessIsolation(): boolean {
  return readOfficeConfigRaw().processIsolation !== false;
}

export function saveProcessIsolation(enabled: boolean): void {
  saveOfficeConfigField("processIsolation", enabled);
}

// The owner's switch that labels Claude agents as Isomux traffic
// (CLAUDE_CODE_ENTRYPOINT, server/backends/claude.ts), beside the settings in
// office-config.json. An absent switch reads as off.
export function loadClaudeIsomuxLabel(): boolean {
  return readOfficeConfigRaw().claudeIsomuxLabel === true;
}

export function saveClaudeIsomuxLabel(enabled: boolean): void {
  saveOfficeConfigField("claudeIsomuxLabel", enabled);
}

// The owner's switch for the resume after a usage limit
// (server/limit-resume.ts), beside the settings in office-config.json. An
// absent switch reads as on.
export function loadLimitResume(): boolean {
  return readOfficeConfigRaw().limitResume !== false;
}

export function saveLimitResume(enabled: boolean): void {
  saveOfficeConfigField("limitResume", enabled);
}

// Set once the boot backfill of AgentInfo.officeFreeModel ran (task
// c00b3973), so it never runs again.
export function loadFreeModelMarkBackfillDone(): boolean {
  return readOfficeConfigRaw().freeModelMarkBackfillDone === true;
}

export function saveFreeModelMarkBackfillDone(): void {
  saveOfficeConfigField("freeModelMarkBackfillDone", true);
}

export function loadMemberUsageShare(): number {
  const share = readOfficeConfigRaw().memberUsageShare;
  return validMemberShare(share) ? share : DEFAULT_MEMBER_SHARE;
}

export function saveMemberUsageShare(share: number): void {
  saveOfficeConfigField("memberUsageShare", share);
}

function saveOfficeConfigField(key: string, value: unknown): void {
  try {
    atomicWriteFileSync(
      OFFICE_CONFIG_FILE,
      JSON.stringify({ ...readOfficeConfigRaw(), [key]: value }, null, 2),
    );
  } catch (err) {
    console.error(`Failed to save ${key}:`, err);
  }
}

// The backup settings (server/backup.ts), beside the settings in
// office-config.json. Raw values: backup.ts validates them and fills defaults.
export function loadBackupSettingsRaw(): {
  intervalHours: unknown;
  retention: unknown;
  dir: unknown;
} {
  const raw = readOfficeConfigRaw();
  return {
    intervalHours: raw.backupIntervalHours,
    retention: raw.backupRetention,
    dir: raw.backupDir,
  };
}

// All three in one write. Throws when the write fails, so a save is never
// reported as done when it is not.
export function saveBackupSettingsRaw(settings: {
  intervalHours: number;
  retention: number;
  dir: string | null;
}): void {
  atomicWriteFileSync(
    OFFICE_CONFIG_FILE,
    JSON.stringify(
      {
        ...readOfficeConfigRaw(),
        backupIntervalHours: settings.intervalHours,
        backupRetention: settings.retention,
        backupDir: settings.dir,
      },
      null,
      2,
    ),
  );
}

// The automatic log cleanup settings (server/storage-retention.ts), beside
// the backup settings in office-config.json. Raw values: storage-retention.ts
// validates them and fills defaults.
export function loadLogRetentionRaw(): {
  compressAfterDays: unknown;
  deleteAfterDays: unknown;
} {
  const raw = readOfficeConfigRaw();
  return {
    compressAfterDays: raw.logsCompressAfterDays,
    deleteAfterDays: raw.logsDeleteAfterDays,
  };
}

// Both in one write. Throws when the write fails.
export function saveLogRetentionRaw(settings: {
  compressAfterDays: number;
  deleteAfterDays: number | null;
}): void {
  atomicWriteFileSync(
    OFFICE_CONFIG_FILE,
    JSON.stringify(
      {
        ...readOfficeConfigRaw(),
        logsCompressAfterDays: settings.compressAfterDays,
        logsDeleteAfterDays: settings.deleteAfterDays,
      },
      null,
      2,
    ),
  );
}

// Server/deployment config that shares office-config.json but isn't part of
// the UI-mutated OfficeSettings. Server reads at boot only; writes are
// operator-authored (direct file edit, or future tooling that runs outside
// the agent safety-hook sandbox).

export interface ServerConfig {
  publicOrigin: string | null;
  // `null` means the JSON didn't carry the field at all (legacy / unset).
  // Callers decide the migration default: a present `publicOrigin` implies
  // the operator was on a networked install pre-redesign, so externalAccess
  // should effectively be true.
  externalAccess: boolean | null;
  // Operator/deployment-authored. The server reads this field but never writes
  // it, so Access-pane saves preserve the deployment's bind choice.
  networkBind: "auto" | "loopback" | "all";
  // Operator/deployment-authored, like networkBind: the proxy in front of the
  // office (server/proxy-trust.ts).
  trustedProxy: TrustedProxy;
}

// The keys of office-config.json that belong to the machine, not to the
// office: an office move (server/office-move-swap.ts) keeps the new
// machine's value of each and takes every other key from the old office. A
// new key goes in one of the two lists.
export const OFFICE_CONFIG_BOX_KEYS: readonly string[] = [
  "publicOrigin",
  "externalAccess",
  "networkBind",
  "trustedProxy",
  // A path on this machine.
  "backupDir",
  // A path on this machine (a boot-migration marker of old installs).
  "envFile",
  // Depends on what this machine's kernel allows.
  "processIsolation",
];

/** The keys that move with the office. */
export const OFFICE_CONFIG_OFFICE_KEYS: readonly string[] = [
  "prompt",
  "name",
  "experimental",
  "memberUsageCap",
  "memberUsageShare",
  "providerFallback",
  "recordTerminals",
  "claudeIsomuxLabel",
  "limitResume",
  "voice",
  "freeModelMarkBackfillDone",
  "backupIntervalHours",
  "backupRetention",
  "logsCompressAfterDays",
  "logsDeleteAfterDays",
  "cronjobsPrompt",
];

// Re-read the raw JSON object so save paths can do a read-modify-write that
// preserves unrelated sibling keys (e.g. `publicOrigin` when the UI saves
// prompt/envFile, or vice versa). Always returns a plain object - missing
// file or parse failure both map to `{}`.
function readOfficeConfigRaw(): Record<string, unknown> {
  try {
    if (!existsSync(OFFICE_CONFIG_FILE)) return {};
    const parsed: unknown = JSON.parse(
      readFileSync(OFFICE_CONFIG_FILE, "utf-8"),
    );
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

// Read `publicOrigin` + `externalAccess` from office-config.json. Invalid
// values are logged and ignored. publicOrigin must validate as a public
// origin (https://<host> or http://localhost); externalAccess must be a
// boolean. Both fields surface as null when absent so the caller can apply
// migration defaults.
export function loadServerConfig(): ServerConfig {
  const raw = readOfficeConfigRaw();
  let publicOrigin: string | null = null;
  if ("publicOrigin" in raw) {
    const candidate = raw.publicOrigin;
    if (candidate === null) {
      publicOrigin = null;
    } else if (typeof candidate !== "string") {
      console.error(
        "[server-config] publicOrigin in office-config.json is not a string; ignoring",
      );
    } else {
      const normalized = normalizePublicOrigin(candidate);
      if (!normalized) {
        console.error(
          `[server-config] publicOrigin "${candidate}" in office-config.json is not a valid public origin (need https://<host> or http://localhost); ignoring`,
        );
      } else {
        publicOrigin = normalized;
      }
    }
  }
  let externalAccess: boolean | null = null;
  if ("externalAccess" in raw) {
    const candidate = raw.externalAccess;
    if (typeof candidate === "boolean") {
      externalAccess = candidate;
    } else if (candidate !== null) {
      console.error(
        "[server-config] externalAccess in office-config.json is not a boolean; ignoring",
      );
    }
  }
  let networkBind: "auto" | "loopback" | "all" = "auto";
  if ("networkBind" in raw) {
    const candidate = raw.networkBind;
    if (
      candidate === "auto" ||
      candidate === "loopback" ||
      candidate === "all"
    ) {
      networkBind = candidate;
    } else if (candidate !== null) {
      console.error(
        '[server-config] networkBind in office-config.json must be "auto", "loopback", or "all"; using auto',
      );
    }
  }
  let trustedProxy: TrustedProxy = "none";
  if ("trustedProxy" in raw) {
    const candidate = raw.trustedProxy;
    if (TRUSTED_PROXY_VALUES.includes(candidate as TrustedProxy)) {
      trustedProxy = candidate as TrustedProxy;
    } else if (candidate !== null) {
      console.error(
        '[server-config] trustedProxy in office-config.json must be "none", "same-host", or "load-balancer"; using none',
      );
    }
  }
  return { publicOrigin, externalAccess, networkBind, trustedProxy };
}

// Persist `publicOrigin` and `externalAccess` to office-config.json,
// preserving all other keys. Validates publicOrigin so callers fail loudly
// rather than write a value the server would silently drop. externalAccess
// is plain boolean storage; null means "remove the field" so loadServerConfig
// returns to the unset state.
export function saveServerConfig(
  config: Pick<ServerConfig, "publicOrigin" | "externalAccess">,
) {
  let nextOrigin: string | null;
  if (config.publicOrigin === null) {
    nextOrigin = null;
  } else {
    const normalized = normalizePublicOrigin(config.publicOrigin);
    if (!normalized) {
      throw new Error(
        `invalid publicOrigin: ${config.publicOrigin} (need https://<host> or http://localhost)`,
      );
    }
    nextOrigin = normalized;
  }
  const merged: Record<string, unknown> = {
    ...readOfficeConfigRaw(),
    publicOrigin: nextOrigin,
  };
  if (config.externalAccess === null) {
    delete merged.externalAccess;
  } else {
    merged.externalAccess = config.externalAccess;
  }
  atomicWriteFileSync(OFFICE_CONFIG_FILE, JSON.stringify(merged, null, 2));
}

// Minimal dotenv parser. Supports KEY=VALUE, comments (#), export prefix,
// single/double-quoted values (\n escape inside double quotes). Blank lines ignored.
// Throws with "line N" context if a non-blank line can't be parsed.
export function parseDotenv(content: string): Record<string, string> {
  const result: Record<string, string> = {};
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    const raw = line;
    // Strip the BOM from the first line (0xfeff).
    if (i === 0 && line.charCodeAt(0) === 0xfeff) line = line.slice(1);
    const stripped = line.trim();
    if (!stripped || stripped.startsWith("#")) continue;
    const working = stripped.startsWith("export ")
      ? stripped.slice(7).trimStart()
      : stripped;
    const eqIdx = working.indexOf("=");
    if (eqIdx <= 0) {
      throw new Error(`parse error at line ${i + 1}: ${JSON.stringify(raw)}`);
    }
    const key = working.slice(0, eqIdx).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      throw new Error(
        `parse error at line ${i + 1}: invalid key ${JSON.stringify(key)}`,
      );
    }
    let value = working.slice(eqIdx + 1).trim();
    if (value.length >= 2 && value[0] === '"' && value.endsWith('"')) {
      value = value
        .slice(1, -1)
        .replace(/\\n/g, "\n")
        .replace(/\\r/g, "\r")
        .replace(/\\t/g, "\t")
        .replace(/\\"/g, '"')
        .replace(/\\\\/g, "\\");
    } else if (value.length >= 2 && value[0] === "'" && value.endsWith("'")) {
      value = value.slice(1, -1);
    } else if (value[0] === '"' || value[0] === "'") {
      throw new Error(
        `parse error at line ${i + 1}: unterminated quoted value`,
      );
    } else {
      // Strip an inline comment only when whitespace precedes the hash.
      const hashMatch = value.match(/\s+#/);
      if (hashMatch && hashMatch.index !== undefined)
        value = value.slice(0, hashMatch.index);
      value = value.trim();
    }
    result[key] = value;
  }
  return result;
}

// Read and parse an env file. Returns the key/value map on success,
// throws a descriptive error on failure (missing, unreadable, parse error).
export function readEnvFile(path: string): Record<string, string> {
  if (!path.startsWith("/")) {
    throw new Error("env file path must be absolute");
  }
  if (!existsSync(path)) {
    throw new Error(`file not found: ${path}`);
  }
  let content: string;
  try {
    content = readFileSync(path, "utf-8");
  } catch (err) {
    throw new Error(`unreadable: ${errMessage(err)}`, {
      cause: err,
    });
  }
  return parseDotenv(content);
}

// Per-agent last-known snapshot. Entries are never removed.
// Consumers: /isomux-usage (attribution) and the spawn menu's revive chips
// (config rehydration). `killedAt: null` means currently-alive (or legacy
// pre-revive entry); revive-payload fields are optional for backward
// compat with the existing on-disk file.
export interface AgentHistoryEntry {
  name: string;
  lastRoomId: string;
  lastRoomName: string;
  killedAt?: number | null;
  cwd?: string;
  outfit?: AgentInfo["outfit"];
  permissionMode?: AgentInfo["permissionMode"];
  modelFamily?: string;
  effort?: EffortLevel;
  agentType?: AgentInfo["agentType"];
  codexSandbox?: AgentInfo["codexSandbox"];
  // AgentInfo.officeFreeModel, so a revived agent keeps it.
  officeFreeModel?: string;
  lastSessionId?: string | null;
  topic?: string | null;
  customInstructions?: string | null;
  userId?: string | null;
  // Old files store it as `username` (MANAGER_ALIAS).
  manager?: string | null;
  // Privileged-token flag, snapshotted so a killed agent revives with the
  // same privilege it had. Absent ⇒ false (legacy/normal agents).
  privileged?: boolean;
  // The access slider stop, snapshotted like privileged.
  access?: AgentAccess;
  // AgentInfo's spawn-tree fields, snapshotted so a revived agent keeps them.
  spawnedByAgentId?: string;
  spawnRootAgentId?: string;
  // Automatic handoff switch, snapshotted like privileged. Absent ⇒ on.
  autoHandoff?: boolean;
  // Its token trigger, snapshotted the same way. Absent ⇒ the default.
  autoHandoffTokens?: number;
  // Resume-after-usage-limit switch, snapshotted like autoHandoff. Absent ⇒ on.
  limitResume?: boolean;
}
export type AgentHistory = Record<string, AgentHistoryEntry>;

export function loadAgentHistory(): AgentHistory {
  try {
    if (!existsSync(AGENT_HISTORY_FILE)) return {};
    const history = JSON.parse(
      readFileSync(AGENT_HISTORY_FILE, "utf-8"),
    ) as AgentHistory;
    for (const entry of Object.values(history)) resolveManagerAlias(entry);
    return history;
  } catch {
    return {};
  }
}

export function saveAgentHistory(history: AgentHistory) {
  try {
    atomicWriteFileSync(AGENT_HISTORY_FILE, JSON.stringify(history, null, 2));
  } catch (err) {
    console.error("Failed to save agent history:", err);
  }
}

const SCHEDULED_MESSAGES_FILE = join(ISOMUX_DIR, "scheduled-messages.json");

// Load the raw scheduled-messages array. Returns unknown[] - per-entry shape
// validation belongs to the scheduled-message manager (so it also applies to
// injected test persistence), not here. A corrupt file is QUARANTINED (renamed
// aside with a timestamp suffix) rather than left in place, so a later save
// can never clobber data a human might still want to inspect; the load then
// starts empty. Never throws.
export function loadScheduledMessagesRaw(): unknown[] {
  try {
    if (!existsSync(SCHEDULED_MESSAGES_FILE)) return [];
    const parsed: unknown = JSON.parse(
      readFileSync(SCHEDULED_MESSAGES_FILE, "utf-8"),
    );
    if (!Array.isArray(parsed)) throw new Error("not an array");
    return parsed;
  } catch (err) {
    quarantineCorruptFile(SCHEDULED_MESSAGES_FILE, err);
    return [];
  }
}

// Unlike the other save* helpers, this THROWS on failure: a schedule/cancel
// request whose durable write failed must fail the HTTP request (a memory-only
// scheduled message would silently die on restart - review-pinned behavior).
export function saveScheduledMessages(entries: ScheduledMessageEntry[]) {
  atomicWriteFileSync(
    SCHEDULED_MESSAGES_FILE,
    JSON.stringify(entries, null, 2),
  );
}

const MESSAGE_QUEUES_FILE = join(ISOMUX_DIR, "message-queues.json");

// On-disk shape: { [agentId]: { queue: QueuedMessage[], dedupe: { [cid]: expiresAtMs } } }.
// Per-record shape validation belongs to agent-manager (which also drops
// records for agents no longer on disk); this layer owns only the file
// contract. A corrupt file is QUARANTINED (renamed aside with a timestamp
// suffix) rather than left in place - same policy as scheduled-messages.
// Never throws.
export function loadMessageQueuesRaw(): Record<string, unknown> {
  try {
    if (!existsSync(MESSAGE_QUEUES_FILE)) return {};
    const parsed: unknown = JSON.parse(
      readFileSync(MESSAGE_QUEUES_FILE, "utf-8"),
    );
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
      throw new Error("not an object");
    return parsed as Record<string, unknown>;
  } catch (err) {
    quarantineCorruptFile(MESSAGE_QUEUES_FILE, err);
    return {};
  }
}

// Side-effect-free read of the same file, for callers that must NOT quarantine.
// loadMessageQueuesRaw renames a corrupt file aside; that is right for the boot
// path and wrong for anything read-only (the storage pruner reads the durable
// queue to learn which attachments are still owed to an undelivered message -
// see server/storage-prune.ts - and a dry run must never move a user's file).
//
// EMPTY and UNKNOWN are separate results, deliberately. A caller that is about
// to DELETE files based on "nothing is queued" must not be handed the same
// answer for "the queue is genuinely empty" and "the queue file could not be
// read or parsed". An absent file is a real, valid empty (a fresh box); an
// unreadable or malformed one is `ok: false` and the caller has to decide -
// the pruner treats it as fail-closed.
export type MessageQueuesPeek =
  { ok: true; records: Record<string, unknown> } | { ok: false };

export function peekMessageQueuesRaw(): MessageQueuesPeek {
  if (!existsSync(MESSAGE_QUEUES_FILE)) return { ok: true, records: {} };
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(MESSAGE_QUEUES_FILE, "utf-8"));
  } catch {
    return { ok: false };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { ok: false };
  }
  return { ok: true, records: parsed as Record<string, unknown> };
}

// THROWS on failure. The ACCEPTANCE path (enqueueMessage) needs the throw to
// roll back and fail the request - an acked-but-unpersisted message would be
// silent loss on restart (review-pinned, mirrors saveScheduledMessages).
// Post-accept callers (drain/cancel/clear) catch and log instead: the backend
// already accepted, and stale disk merely widens at-least-once replay.
export function saveMessageQueues(store: Record<string, unknown>) {
  atomicWriteFileSync(MESSAGE_QUEUES_FILE, JSON.stringify(store, null, 2));
}

const TURNS_IN_FLIGHT_FILE = join(ISOMUX_DIR, "turns-in-flight.json");

// On-disk shape: { [agentId]: TurnInFlightRecord } (server/restart-wake.ts).
// Record validation belongs to restart-wake's boot plan. A corrupt file is
// quarantined, like message-queues.json. Never throws.
export function loadTurnsInFlightRaw(
  file = TURNS_IN_FLIGHT_FILE,
): Record<string, unknown> {
  try {
    if (!existsSync(file)) return {};
    const parsed: unknown = JSON.parse(readFileSync(file, "utf-8"));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
      throw new Error("not an object");
    return parsed as Record<string, unknown>;
  } catch (err) {
    quarantineCorruptFile(file, err);
    return {};
  }
}

// THROWS on failure; agent-manager catches and logs (best-effort).
export function saveTurnsInFlight(
  store: Record<string, TurnInFlightRecord>,
  file = TURNS_IN_FLIGHT_FILE,
): void {
  atomicWriteFileSync(file, JSON.stringify(store, null, 2));
}

/** Sanitize a filename: strip path components, replace unsafe chars, fallback to hash. */
export function sanitizeFilename(name: string): string {
  const base = name.replace(/.*[/\\]/, "");
  const clean = base.replace(/[^a-zA-Z0-9.\-_ ]/g, "_");
  return clean || "file";
}

/** Save a file buffer to disk. Returns an Attachment object or null on failure. */
export function saveFile(
  agentId: string,
  data: Buffer,
  mediaType: string,
  originalName: string,
): Attachment | null {
  try {
    if (data.length > MAX_UPLOAD_BYTES) return null;

    const dir = join(agentLogDir(requireSafeId(agentId)), "files");
    mkdirSync(dir, { recursive: true });

    let filename = sanitizeFilename(originalName);
    let filepath = join(dir, filename);

    // If file with same name and content exists, reuse it (same upload repeated).
    // If same name but different content, add a numeric suffix.
    if (existsSync(filepath)) {
      const existingHash = createHash("sha256")
        .update(readFileSync(filepath))
        .digest("hex");
      const newHash = createHash("sha256").update(data).digest("hex");
      if (existingHash === newHash) {
        return { filename, originalName, mediaType, size: data.length };
      }
      const dot = filename.lastIndexOf(".");
      const stem = dot > 0 ? filename.slice(0, dot) : filename;
      const ext = dot > 0 ? filename.slice(dot) : "";
      let i = 2;
      while (existsSync(filepath)) {
        filename = `${stem}_${i}${ext}`;
        filepath = join(dir, filename);
        i++;
      }
    }

    writeFileSync(filepath, data);
    return { filename, originalName, mediaType, size: data.length };
  } catch (err) {
    console.error("Failed to save file:", err);
    return null;
  }
}

export type SaveFileStreamResult =
  | { ok: true; attachment: Attachment }
  // More than maxBytes came: `size` is maxBytes + 1.
  | { ok: false; kind: "too_large"; size: number }
  // The chunks failed (the source's read).
  | { ok: false; kind: "read_failed"; message: string }
  // The files dir could not take the copy.
  | { ok: false; kind: "save_failed" };

// saveFile for bytes that arrive in chunks, so a large file is never whole
// in memory (task 9074113e): the same names, and a copy with the same name
// and content reuses the file. The chunks go to a temp file in the files
// dir, whose name sanitizeFilename never makes, which is removed on every
// path. The copy reserves its name with an exclusive create before the
// temp moves over it, so two copies at once never take the same name.
export async function saveFileStream(
  agentId: string,
  chunks: AsyncIterable<Uint8Array>,
  mediaType: string,
  originalName: string,
  maxBytes: number,
): Promise<SaveFileStreamResult> {
  const saveFailed = (err: unknown): SaveFileStreamResult => {
    console.error("Failed to save file:", err);
    return { ok: false, kind: "save_failed" };
  };
  if (!isSafeId(agentId)) return saveFailed(new Error("bad agent id"));
  const dir = join(agentLogDir(agentId), "files");
  const temp = join(dir, `#copy-${randomBytes(8).toString("hex")}`);
  let out: FileHandle | null = null;
  try {
    try {
      await mkdir(dir, { recursive: true });
      out = await open(temp, "wx");
    } catch (err) {
      return saveFailed(err);
    }
    const hash = createHash("sha256");
    let size = 0;
    const source = chunks[Symbol.asyncIterator]();
    try {
      for (;;) {
        let next: IteratorResult<Uint8Array>;
        try {
          next = await source.next();
        } catch (err) {
          return { ok: false, kind: "read_failed", message: errMessage(err) };
        }
        if (next.done) break;
        size += next.value.length;
        if (size > maxBytes)
          return { ok: false, kind: "too_large", size: maxBytes + 1 };
        hash.update(next.value);
        try {
          for (let at = 0; at < next.value.length;) {
            const { bytesWritten } = await out.write(
              next.value,
              at,
              next.value.length - at,
            );
            at += bytesWritten;
          }
        } catch (err) {
          return saveFailed(err);
        }
      }
    } finally {
      await source.return?.().catch(() => {});
    }
    const digest = hash.digest("hex");
    try {
      await out.close();
      out = null;
      const base = sanitizeFilename(originalName);
      const dot = base.lastIndexOf(".");
      const stem = dot > 0 ? base.slice(0, dot) : base;
      const ext = dot > 0 ? base.slice(dot) : "";
      for (let i = 1; ; i++) {
        const filename = i === 1 ? base : `${stem}_${i}${ext}`;
        // The name is taken with an exclusive create, then the temp moves
        // over it: no hard link, which some file systems lack.
        const dest = join(dir, filename);
        try {
          await (await open(dest, "wx")).close();
        } catch (err) {
          if ((err as NodeJS.ErrnoException)?.code !== "EEXIST") throw err;
          // As saveFile: only the name as sent is reused, when its bytes
          // match.
          if (i === 1 && (await sameFile(dest, size, digest)))
            return {
              ok: true,
              attachment: { filename, originalName, mediaType, size },
            };
          continue;
        }
        try {
          await rename(temp, dest);
        } catch (err) {
          // The reserved name must not stay as an empty file.
          await unlink(dest).catch(() => {});
          throw err;
        }
        return {
          ok: true,
          attachment: { filename, originalName, mediaType, size },
        };
      }
    } catch (err) {
      return saveFailed(err);
    }
  } finally {
    await out?.close().catch(() => {});
    await unlink(temp).catch(() => {});
  }
}

// Whether the file at `path` has this size and sha256, read in chunks.
async function sameFile(
  path: string,
  size: number,
  digest: string,
): Promise<boolean> {
  try {
    if ((await stat(path)).size !== size) return false;
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(path))
      hash.update(chunk as Buffer);
    return hash.digest("hex") === digest;
  } catch {
    return false;
  }
}

/** Resolve a filename to its disk path, or null if invalid/missing. */
export function getFilePath(agentId: string, filename: string): string | null {
  // Block path traversal.
  if (/[/\\]/.test(filename) || !isSafeId(agentId)) return null;
  if (["", ".", ".."].includes(filename)) return null;
  const filePath = join(agentLogDir(agentId), "files", filename);
  if (existsSync(filePath)) return filePath;
  const legacyPath = join(agentLogDir(agentId), "images", filename);
  return existsSync(legacyPath) ? legacyPath : null;
}
