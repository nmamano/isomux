// Filesystem-backed LogSource for the conversation-log search core
// (server/log-search.ts). Reads the same tree persistence.ts writes:
//
//   <logsDir>/<agentId>/sessions.json      per-session metadata
//   <logsDir>/<agentId>/<sessionId>.jsonl  one log entry per line, or
//   <logsDir>/<agentId>/<sessionId>.jsonl.gz  the same, compressed
//                                             (server/transcript-files.ts)
//   <logsDir>/<agentId>/pre-session.ndjson     the lines written while the
//                                             agent had no session, read as
//                                             the session PRE_SESSION_LOG_ID
//
// The logs directory is a CONSTRUCTOR ARGUMENT rather than a module-level
// STATE_ROOT read, because the search scan runs inside a child process -
// handing it an explicit path removes any dependence on environment
// inheritance across the process boundary, and lets tests point at a temp tree.
//
// Every read is failure-tolerant by design: a missing directory, an unreadable
// sessions.json, or a torn final line is an EMPTY result, never a throw. A
// caller searching their history should get "nothing there" rather than a 500
// because one file was mid-write.

import { join } from "path";
import { existsSync } from "fs";
import { readdir, stat } from "fs/promises";
import type { LogEntry } from "../shared/types.ts";
import { jsonlLineValues } from "./jsonl-line.ts";
import type { LogSource, SessionMeta } from "./log-search.ts";
import { isSafeId, type SafeId } from "./safe-id.ts";
import { PRE_SESSION_LOG_ID } from "../shared/contract-shapes.ts";
import {
  preSessionLogPath,
  resolveTranscript,
  sessionIdOfTranscript,
  transcriptByteStream,
  type TranscriptFile,
} from "./transcript-files.ts";

// Split a byte stream into lines without ever holding the whole file. A 35 MB
// session is walked in chunks, so the scan's memory stays flat regardless of
// session size.
async function* streamFileLines(
  dir: string,
  sessionId: SafeId,
): AsyncGenerator<string> {
  const file =
    sessionId === PRE_SESSION_LOG_ID
      ? preSessionFile(dir)
      : resolveTranscript(dir, sessionId);
  if (!file) return;
  const decoder = new TextDecoder();
  let buf = "";
  for await (const chunk of transcriptByteStream(file)) {
    buf += decoder.decode(chunk, { stream: true });
    let nl = buf.indexOf("\n");
    while (nl >= 0) {
      yield buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      nl = buf.indexOf("\n");
    }
  }
  buf += decoder.decode();
  if (buf.length > 0) yield buf;
}

// The pre-session file as a plain transcript, or null when it is missing.
function preSessionFile(dir: string): TranscriptFile | null {
  const path = preSessionLogPath(dir);
  return existsSync(path) ? { path, compressed: false } : null;
}

export function fileLogSource(logsDir: string): LogSource {
  // Every path is built from ids that passed isSafeId, so no caller-supplied
  // string can traverse out of logsDir. The guard is repeated at each entry
  // point rather than assumed from the route layer - this module is reachable
  // from the search child too.
  const agentDir = (agentId: string): string | null =>
    isSafeId(agentId) ? join(logsDir, agentId) : null;

  return {
    async listSessions(
      agentId: string,
    ): Promise<{ sessionId: string; mtime: number }[]> {
      const dir = agentDir(agentId);
      if (!dir) return [];
      try {
        const names = await readdir(dir);
        // A crash can leave both forms of one session; list it once.
        const ids: Set<SafeId> = new Set();
        for (const name of names) {
          const named = sessionIdOfTranscript(name);
          if (named) ids.add(named.sessionId);
        }
        const sessions: { sessionId: string; mtime: number }[] = [...ids].map(
          (sessionId) => {
            const file = resolveTranscript(dir, sessionId);
            return {
              sessionId,
              // Mirrors persistence.listAgentSessions' fallback for a session
              // with no recorded lastModified. 0 for a file that vanished
              // between the readdir and here, which is the same "unknown, sort
              // last" value the caller would use anyway.
              mtime: file ? Bun.file(file.path).lastModified : 0,
            };
          },
        );
        // The pre-session lines, while there are any.
        const pre = await stat(preSessionLogPath(dir)).catch(() => null);
        if (pre && pre.size > 0)
          sessions.push({ sessionId: PRE_SESSION_LOG_ID, mtime: pre.mtimeMs });
        return sessions;
      } catch {
        return [];
      }
    },

    async readSessionsMeta(
      agentId: string,
    ): Promise<Record<string, SessionMeta>> {
      const dir = agentDir(agentId);
      if (!dir) return {};
      try {
        const raw = await Bun.file(join(dir, "sessions.json")).text();
        const parsed = JSON.parse(raw) as Record<string, SessionMeta>;
        return parsed && typeof parsed === "object" ? parsed : {};
      } catch {
        return {};
      }
    },

    async readEntries(agentId: string, sessionId: string): Promise<LogEntry[]> {
      const dir = agentDir(agentId);
      if (!dir || !isSafeId(sessionId)) return [];
      const out: LogEntry[] = [];
      for await (const line of streamFileLines(dir, sessionId)) {
        // A torn line gives its whole entries rather than failing the read.
        for (const value of jsonlLineValues(line).values) {
          const entry = value as LogEntry | null;
          if (typeof entry?.id === "string") out.push(entry);
        }
      }
      return out;
    },

    streamLines(agentId: string, sessionId: string): AsyncIterable<string> {
      const dir = agentDir(agentId);
      if (!dir || !isSafeId(sessionId)) {
        return (async function* () {})();
      }
      return streamFileLines(dir, sessionId);
    },
  };
}
