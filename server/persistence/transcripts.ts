// The conversation logs: one JSONL file per session.
import { redactLogEntry, redactSecretText } from "../log-redaction.ts";
import { renderLogText, type LogPart } from "../../shared/i18n/log-message.ts";
import { translatorFor } from "../../shared/i18n/translate.ts";
import { SUPPORTED_LANGUAGES } from "../../shared/languages.ts";
import { join } from "path";
import { mimeTypeForFilename } from "../mime-types.ts";
import { jsonlValues, transcriptEntries } from "../jsonl-line.ts";
import {
  TRANSCRIPT_SUFFIX,
  inflateTranscript,
  readTranscriptSync,
  resolveTranscript,
  preSessionLogPath,
} from "../transcript-files.ts";
import { mkdirSync, appendFileSync, readFileSync, rmSync } from "fs";
import type { LogEntry } from "../../shared/types.ts";
import { isSafeId, requireSafeId } from "../safe-id.ts";
import { agentLogDir, atomicWriteFileSync } from "./base.ts";
import { loadSessionsMap, persistSessionFirstUserMessage } from "./sessions.ts";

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
