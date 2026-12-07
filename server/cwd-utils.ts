import { msg, type LogMessage } from "../shared/i18n/log-message.ts";
import { hostForEnv, isMemberEnv, refuseMemberEnv } from "./member-hosts.ts";
import { resolve, join } from "path";
import { homedir } from "os";
import { AGENT_ROOT } from "./split/roots.ts";
import {
  closeSync,
  existsSync,
  openSync,
  readdirSync,
  readSync,
  statSync,
} from "fs";
import { errMessage, errCode } from "../shared/errors.ts";
import {
  claudeProjectDirIn,
  moveSessionFilesBetween,
} from "./claude-session-files.ts";

// Resolve ~ in paths
export function resolveCwd(cwd: string): string {
  if (cwd.startsWith("~/")) return resolve(homedir(), cwd.slice(2));
  if (cwd === "~") return homedir();
  return resolve(cwd);
}

// Inverse of resolveCwd's home expansion: abbreviate the user's home dir prefix
// back to `~` for display (e.g. the resume picker, to save horizontal space).
// Only the exact home dir or a home-rooted path is abbreviated; unrelated paths
// pass through untouched. Display-only - never feed the result back into a path
// API without resolveCwd-ing it first.
export function tildifyCwd(cwd: string): string {
  const home = homedir();
  if (cwd === home) return "~";
  if (cwd.startsWith(home + "/")) return "~" + cwd.slice(home.length);
  return cwd;
}

// Directory where Claude CLI stores per-project session JSONLs.
// Sanitization observed: any non-alphanumeric, non-hyphen char becomes "-".
// Ex: /home/nil/nilmamano.com -> -home-nil-nilmamano-com
//
// Honors CLAUDE_CONFIG_DIR (the same env var the Claude SDK reads) so that
// managed personal variables pointing at a non-default config dir resolve to the
// same projects/ tree the spawned subprocess uses. Falls back to ~/.claude
// when env is unset or omitted - preserves today's behavior for default users.
export function claudeProjectDir(
  cwd: string,
  env?: { [key: string]: string | undefined },
): string {
  const configDir =
    env?.CLAUDE_CONFIG_DIR || join(hostForEnv(env).home(), ".claude");
  return claudeProjectDirIn(configDir, cwd);
}

export function claudeSessionFileExists(
  cwd: string,
  sessionId: string,
  env?: { [key: string]: string | undefined },
): boolean {
  refuseMemberEnv(env, "claudeSessionFileExists");
  return existsSync(join(claudeProjectDir(cwd, env), `${sessionId}.jsonl`));
}

// Either env: an isolated member's transcript is looked up by their host.
export async function claudeSessionFileExistsOnHost(
  cwd: string,
  sessionId: string,
  env?: { [key: string]: string | undefined },
): Promise<boolean> {
  if (!isMemberEnv(env)) return claudeSessionFileExists(cwd, sessionId, env);
  return hostForEnv(env).fs.exists(
    join(claudeProjectDir(cwd, env), `${sessionId}.jsonl`),
  );
}

// Bytes read from the END of a Claude session .jsonl. Entries are one JSON
// object per line and we only need the last one; 256 KB is far past any
// realistic final entry, and the window deliberately cuts earlier lines in
// half because we never look at them.
const CLAUDE_SESSION_TAIL_BYTES = 256 * 1024;

// Best-effort: is this session's last transcript entry marked as interrupted by
// a shutdown? The Claude CLI stamps `interruptedByShutdown` when a SIGTERM cuts
// a turn short, on the same entry whose tool result claims the USER rejected the
// running tool. That hardcoded wording is indistinguishable from a real denial
// to the resumed agent, so a true answer here lets the wake-up
// message say categorically that no human rejected anything.
//
// Deliberately NON-LOAD-BEARING: any doubt at all - missing file, unreadable
// tail, unparseable line, marker absent - returns false, and the caller falls
// back to hedged wording that is true either way. This never guesses true.
export function claudeSessionInterruptedByShutdown(
  cwd: string,
  sessionId: string,
  env?: { [key: string]: string | undefined },
): boolean {
  const path = join(claudeProjectDir(cwd, env), `${sessionId}.jsonl`);
  let tail: string;
  try {
    const { size } = statSync(path);
    const window = Math.min(size, CLAUDE_SESSION_TAIL_BYTES);
    const fd = openSync(path, "r");
    try {
      const buf = Buffer.alloc(window);
      const n = readSync(fd, buf, 0, window, size - window);
      tail = buf.subarray(0, n).toString("utf8");
    } finally {
      closeSync(fd);
    }
  } catch {
    return false;
  }
  const lines = tail.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (!line) continue;
    try {
      const parsed = JSON.parse(line) as { interruptedByShutdown?: unknown };
      return parsed?.interruptedByShutdown === true;
    } catch {
      // The last non-empty line isn't valid JSON: either a mid-write capture
      // or a line longer than the window. Indeterminate, so stay hedged.
      return false;
    }
  }
  return false;
}

// How far back from the end of a Claude session .jsonl the restored-cost
// read below looks, and the size of each backward read.
const CLAUDE_COST_STATE_SCAN_BYTES = 64 * 1024 * 1024;
const CLAUDE_COST_STATE_CHUNK_BYTES = 1024 * 1024;
// A cost-state row is under 1 KB. A longer line (an image, a tool output) is
// skipped unread, so a multi-MB line costs one pass, not one per chunk.
const CLAUDE_COST_STATE_MAX_LINE_BYTES = 64 * 1024;
const NEWLINE = 0x0a;
const COST_STATE_MARKER = '"cost-state"';

// The cumulative cost the Claude CLI restores when it resumes this session:
// `totalCostUSD` of the transcript's last `cost-state` row for this session
// id. The CLI writes that row when a process ends, and a resumed process
// reports `total_cost_usd` counting on from it, not from zero.
//
// 0 when the whole transcript holds no such row (the CLI starts at zero).
// null when unknown: an isolated member's env, a missing or unreadable file,
// or no such row in the last CLAUDE_COST_STATE_SCAN_BYTES.
export function claudeSessionRestoredCostUSD(
  cwd: string,
  sessionId: string,
  env?: { [key: string]: string | undefined },
): number | null {
  if (isMemberEnv(env)) return null;
  const path = join(claudeProjectDir(cwd, env), `${sessionId}.jsonl`);
  let fd: number;
  let size: number;
  try {
    size = statSync(path).size;
    fd = openSync(path, "r");
  } catch {
    return null;
  }
  try {
    const floor = Math.max(0, size - CLAUDE_COST_STATE_SCAN_BYTES);
    let end = size;
    // The bytes from `end` to the end of the line that crosses it; null when
    // that line is longer than CLAUDE_COST_STATE_MAX_LINE_BYTES.
    let carry: Buffer | null = Buffer.alloc(0);
    while (end > floor) {
      const start = Math.max(floor, end - CLAUDE_COST_STATE_CHUNK_BYTES);
      const chunk = Buffer.alloc(end - start);
      if (readSync(fd, chunk, 0, chunk.length, start) !== chunk.length)
        return null;
      // `data` ends at a line end. A line too long to keep ends the data
      // where it starts.
      let data: Buffer;
      if (carry !== null) data = Buffer.concat([chunk, carry]);
      else {
        const lastNewline = chunk.lastIndexOf(NEWLINE);
        if (lastNewline < 0) {
          end = start;
          continue;
        }
        data = chunk.subarray(0, lastNewline);
      }
      const firstNewline = data.indexOf(NEWLINE);
      // Whole lines that hold the marker, last first. A hit before the first
      // newline sits in a line that starts in an earlier chunk.
      let hit = data.lastIndexOf(COST_STATE_MARKER);
      while (hit > firstNewline && firstNewline >= 0) {
        const lineStart = data.lastIndexOf(NEWLINE, hit) + 1;
        const newline = data.indexOf(NEWLINE, hit);
        const total = claudeCostStateTotal(
          data.subarray(lineStart, newline < 0 ? data.length : newline),
          sessionId,
        );
        if (total !== null) return total;
        hit =
          lineStart > 1
            ? data.lastIndexOf(COST_STATE_MARKER, lineStart - 2)
            : -1;
      }
      const head = firstNewline < 0 ? data : data.subarray(0, firstNewline);
      carry = head.length <= CLAUDE_COST_STATE_MAX_LINE_BYTES ? head : null;
      end = start;
    }
    if (floor > 0) return null;
    // The file's first line.
    return (carry && claudeCostStateTotal(carry, sessionId)) ?? 0;
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

// `totalCostUSD` of `line` when it is a cost-state row of this session; null
// otherwise.
function claudeCostStateTotal(line: Buffer, sessionId: string): number | null {
  if (
    line.length > CLAUDE_COST_STATE_MAX_LINE_BYTES ||
    !line.includes(COST_STATE_MARKER)
  )
    return null;
  try {
    const parsed = JSON.parse(line.toString("utf8")) as {
      type?: unknown;
      sessionId?: unknown;
      totalCostUSD?: unknown;
    };
    const total = parsed?.totalCostUSD;
    if (
      parsed?.type === "cost-state" &&
      parsed.sessionId === sessionId &&
      typeof total === "number" &&
      Number.isFinite(total) &&
      total >= 0
    )
      return total;
  } catch {
    // A line that only mentions cost-state.
  }
  return null;
}

// The largest Claude session .jsonl the classification below reads. A file
// that size holds more than the bookkeeping lines of a session start.
const CLAUDE_SESSION_EMPTY_MAX_BYTES = 64 * 1024;

// Whether a stored Claude session holds a conversation the CLI can resume.
// The CLI writes bookkeeping lines (session-owner, queue-operation) before
// the first conversation entry; every conversation entry carries a `uuid`.
// A file with bookkeeping lines only is what a process killed during its
// first turn leaves, and the CLI answers its resume with "No conversation
// found".
//
// "empty" only on proof: the file was read to its end, every line parses,
// and no line has a string uuid. Everything else is "durable", an absent
// file included: the path here is a computed one, and a miss there must not
// drop a real conversation. A file over the size limit is "durable" without
// a read, so a long transcript costs one stat.
//
// Known gap: a process killed after the send was accepted but before the CLI
// created the file leaves no file, which reads as "durable"; its resume
// still fails.
export function claudeStoredSessionState(
  cwd: string,
  sessionId: string,
  env?: { [key: string]: string | undefined },
): "empty" | "durable" {
  refuseMemberEnv(env, "claudeStoredSessionState");
  const path = join(claudeProjectDir(cwd, env), `${sessionId}.jsonl`);
  let text: string;
  try {
    const size = statSync(path).size;
    if (size > CLAUDE_SESSION_EMPTY_MAX_BYTES) return "durable";
    const fd = openSync(path, "r");
    try {
      const buf = Buffer.alloc(size);
      let read = 0;
      while (read < size) {
        const n = readSync(fd, buf, read, size - read, read);
        if (n === 0) break;
        read += n;
      }
      if (read < size) return "durable";
      text = buf.toString("utf8");
    } finally {
      closeSync(fd);
    }
  } catch {
    return "durable";
  }
  // A last line with no line end may be a write in progress.
  if (text.length > 0 && !text.endsWith("\n")) return "durable";
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return "durable";
    }
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      typeof (parsed as { uuid?: unknown }).uuid === "string"
    )
      return "durable";
  }
  return "empty";
}

// Directory where Codex stores live (resumable) thread rollouts. Codex's
// app-server reads from here when servicing thread/resume. The archived
// counterpart at `${CODEX_HOME}/archived_sessions/` is NOT searched - once
// a thread is archived, the user has to go through an explicit picker.
//
// CODEX_HOME resolution: honor env.CODEX_HOME if the caller supplied it (per-
// user managed variables for billing isolation, per internal-docs/isolation-design.md),
// otherwise fall back to isomux's isolated home `~/.isomux/codex-home/`.
// Callers pass the same env they pass to the spawn (typically from
// `buildEnvFor(...)`, which already merges process.env), so this resolves to
// the same dir the subprocess writes to. Unlike `withIsomuxCodexHome`, this
// does NOT independently consult `process.env` - it only needs CODEX_HOME,
// not the rest of the env, so there's nothing to inherit wholesale.
export function codexSessionsDir(env?: {
  [key: string]: string | undefined;
}): string {
  // The office Codex home is in agent space (ISOMUX_CODEX_HOME), which is not
  // STATE_ROOT in split mode.
  const codexHome = env?.CODEX_HOME || join(AGENT_ROOT, "codex-home");
  return join(codexHome, "sessions");
}

// Cap on directories visited while looking for a Codex rollout file. If we
// hit this without finding the thread, we deliberately return TRUE so the
// caller proceeds with thread/resume - letting Codex itself surface whatever
// the real story is - rather than silently fresh-starting what might be a
// real old session. False negatives are worse than a slow startup.
const CODEX_ROLLOUT_SCAN_DIR_CAP = 50000;

// Cap on lines read while checking whether a rollout file has any
// non-session_meta history. Real rollouts grow large; the header is line 1.
// We only need to find the first non-meta line.
const CODEX_ROLLOUT_HEADER_SCAN_LINES = 16;

// Canonical 8-4-4-4-12 hex UUID. Codex thread ids are UUIDv7; tightening
// to canonical shape matches what we actually issue and keeps malformed
// input from getting our friendly preflight error instead of Codex's own
// (more accurate) invalid-id surfacing.
export const CODEX_THREAD_ID_PATTERN =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

// Returns true if a Codex rollout file exists for `threadId` under
// `${CODEX_HOME}/sessions/` (not archived_sessions). Existence-only - a
// header-only rollout still counts as "exists". Used by strict resume paths
// where we want Codex itself to surface the precise failure (header-only,
// corrupt, etc.) rather than have Isomux pre-empt with a generic message.
export function codexRolloutFileExists(
  threadId: string,
  env?: { [key: string]: string | undefined },
): boolean {
  refuseMemberEnv(env, "codexRolloutFileExists");
  return findCodexRolloutPath(threadId, env) !== null;
}

// "Durable" means the rollout file is present under `${CODEX_HOME}/sessions/`
// AND contains at least one non-session_meta line. A file that contains only
// the session_meta header is not resumable by Codex's app-server
// (stored_thread_to_initial_history requires actual history items), so it maps
// to `empty` rather than `missing`.
//
// Errors during the filesystem walk or line scan are treated as
// "indeterminate, assume durable" - same rationale as the dir cap above.
//
// Backend-facing storage fact used by both silent auto-resume and strict
// resume preflights. The empty-string sentinel means the directory scan hit
// its cap, so preserve the existing "assume durable" rule here instead of
// making callers invent a fourth policy state.
export function inspectCodexStoredSession(
  threadId: string,
  env?: { [key: string]: string | undefined },
): "missing" | "empty" | "durable" {
  refuseMemberEnv(env, "inspectCodexStoredSession");
  const path = findCodexRolloutPath(threadId, env);
  if (path === null) return "missing";
  if (path === "") return "durable";
  return rolloutFileHasNonMetaLine(path) ? "durable" : "empty";
}

// Returns the path to the rollout file for `threadId`, or null if not found.
// Returns the empty string sentinel if the dir cap was hit (caller treats
// this as "indeterminate, assume durable").
export function findCodexRolloutPath(
  threadId: string,
  env?: { [key: string]: string | undefined },
): string | null {
  refuseMemberEnv(env, "findCodexRolloutPath");
  if (!CODEX_THREAD_ID_PATTERN.test(threadId)) return null;
  const sessionsDir = codexSessionsDir(env);
  if (!existsSync(sessionsDir)) return null;
  const filenameSuffix = `-${threadId}.jsonl`;
  let dirsVisited = 0;
  const stack: string[] = [sessionsDir];
  while (stack.length > 0) {
    if (dirsVisited >= CODEX_ROLLOUT_SCAN_DIR_CAP) {
      return ""; // indeterminate sentinel
    }
    const dir = stack.pop()!;
    dirsVisited++;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const full = join(dir, e.name);
      if (e.isDirectory()) {
        stack.push(full);
      } else if (
        e.isFile() &&
        e.name.startsWith("rollout-") &&
        e.name.endsWith(filenameSuffix)
      ) {
        return full;
      }
    }
  }
  return null;
}

// Read the rollout file's head and return true if any line within the budget
// parses to a JSON object whose `type` is not "session_meta". Real rollouts
// on Codex 0.130 can have a meta line of tens of KB (it embeds the full
// base_instructions), so we read a generous 128 KB head; if a single line
// exceeds that, return true (indeterminate, let Codex resolve).
//
// Trailing-newline handling: a file written as `<meta>\n<resp>` (no final
// newline - common during mid-write or when the head window cuts off) must
// not be misclassified as non-durable just because we conservatively dropped
// the last segment. We try to parse the final segment; if it's valid JSON we
// use it like any other line, and if parsing fails for that segment alone we
// treat it as indeterminate (assume durable).
function rolloutFileHasNonMetaLine(path: string): boolean {
  const HEAD_BYTES = 128 * 1024;
  let buf;
  try {
    const fd = openSync(path, "r");
    try {
      const tmp = Buffer.alloc(HEAD_BYTES);
      const n = readSync(fd, tmp, 0, HEAD_BYTES, 0);
      buf = tmp.subarray(0, n).toString("utf8");
    } finally {
      closeSync(fd);
    }
  } catch {
    return true;
  }
  const segments = buf.split("\n");
  const trailingNewline = buf.endsWith("\n");
  let scanned = 0;
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i];
    const isLast = i === segments.length - 1;
    // A trailing newline produces a final empty split artifact, not a real
    // line - skip without spending budget.
    if (isLast && trailingNewline && !segment.length) continue;
    if (scanned >= CODEX_ROLLOUT_HEADER_SCAN_LINES) return true;
    if (!segment.length) continue;
    scanned++;
    let parsed: { type?: unknown } | null = null;
    try {
      parsed = JSON.parse(segment) as { type?: unknown };
    } catch {
      // For the final segment of a file that doesn't end with a newline,
      // parse failure means a mid-write capture or a line past our window -
      // both indeterminate, so assume durable. Mid-file parse errors are
      // unexpected but recoverable: skip and keep scanning.
      if (isLast && !trailingNewline) return true;
      continue;
    }
    if (
      parsed &&
      typeof parsed === "object" &&
      parsed.type &&
      parsed.type !== "session_meta"
    ) {
      return true;
    }
  }
  return false;
}

// Move a single Claude CLI session's files from one cwd's project dir to
// another. The Claude CLI derives its session storage path from cwd, so
// changing the cwd a session runs in without moving its files orphans it on the
// next respawn (e.g. server restart) - resume can't find it.
//
// Scoped to ONE session by design: under per-session cwd, an agent's other
// sessions keep their own recorded cwd and must stay where they are. (The
// previous move-all behavior matched the old agent-level cwd model, where every
// session implicitly shared the agent's single cwd.)
//
// `env` selects which CLAUDE_CONFIG_DIR projects/ tree to read from and write
// to. Callers must pass the env that corresponds to the agent's *current*
// identity - if `username` and `cwd` ever change in the same edit, the move must
// run with the OLD username's env, before the username mutation commits.
//
// Returns a structured result so the caller can keep session metadata honest:
//   - { ok: true, moved: false }  → nothing to move (no source, or same dir)
//   - { ok: true, moved: true }   → moved successfully
//   - { ok: false, moved, error } → source existed but a rename failed; `moved`
//     says whether a partial move happened (so the caller can reverse it). A
//     failed move must NOT be followed by stamping the session's new cwd -
//     Claude wouldn't find the .jsonl there.
export function moveClaudeSessionFile(
  sessionId: string,
  oldCwd: string,
  newCwd: string,
  env?: { [key: string]: string | undefined },
): { ok: boolean; moved: boolean; error?: string } {
  // An isolated member's transcripts move through their runner
  // (moveClaudeSessionFileOnHost).
  refuseMemberEnv(env, "moveClaudeSessionFile");
  return moveSessionFilesBetween(
    sessionId,
    claudeProjectDir(oldCwd, env),
    claudeProjectDir(newCwd, env),
  );
}

// Either user: an isolated member's session files move in their runner, as
// the member (the claude-cwd-move entry).
export async function moveClaudeSessionFileOnHost(
  sessionId: string,
  oldCwd: string,
  newCwd: string,
  env?: { [key: string]: string | undefined },
): Promise<{ ok: boolean; moved: boolean; error?: string }> {
  if (!isMemberEnv(env))
    return moveClaudeSessionFile(sessionId, oldCwd, newCwd, env);
  const configDir = resolve(
    env?.CLAUDE_CONFIG_DIR || join(hostForEnv(env).home(), ".claude"),
  );
  try {
    const result = (await hostForEnv(env).runEntry("claude-cwd-move", {
      sessionId,
      oldCwd,
      newCwd,
      configDir,
    })) as { ok?: unknown; moved?: unknown; error?: unknown } | null;
    if (typeof result?.ok !== "boolean" || typeof result.moved !== "boolean")
      return { ok: false, moved: false, error: "the runner gave no answer" };
    return {
      ok: result.ok,
      moved: result.moved,
      ...(typeof result.error === "string" ? { error: result.error } : {}),
    };
  } catch (err) {
    return { ok: false, moved: false, error: errMessage(err) };
  }
}

// Why a cwd cannot be used, or null when it can: the resolved path, and for
// "inaccessible" the OS error message as the OS wrote it.
export type CwdProblem = {
  kind: "missing" | "not_directory" | "inaccessible";
  path: string;
  message?: string;
};

export function cwdProblem(cwd: string): CwdProblem | null {
  const path = resolveCwd(cwd);
  let stat;
  try {
    stat = statSync(path);
  } catch (err) {
    if (errCode(err) === "ENOENT") return { kind: "missing", path };
    return { kind: "inaccessible", path, message: errMessage(err) };
  }
  return stat.isDirectory() ? null : { kind: "not_directory", path };
}

// Resolve and verify a cwd. Throws if the directory does not exist or is not a
// directory. The English is for API callers (spawn, edit, validate), which
// read English; a log entry words the cwdProblem cause in the reader's language.
export function validateCwd(cwd: string): string {
  const problem = cwdProblem(cwd);
  if (!problem) return resolveCwd(cwd);
  switch (problem.kind) {
    case "missing":
      throw new Error(`Directory does not exist: ${problem.path}`);
    case "inaccessible":
      throw new Error(`Cannot access ${problem.path}: ${problem.message}`);
    case "not_directory":
      throw new Error(`Not a directory: ${problem.path}`);
  }
}

// Produce a human-readable hint for why the Claude CLI subprocess may have died,
// to go alongside the SDK's generic "process exited with code 1". Returns null if
// no specific cause is identifiable.
//
// `env` lets the hint resolve session paths against the same CLAUDE_CONFIG_DIR
// the spawn used. Error-path callers must wrap their env build in try/catch and
// pass `undefined` on failure - an environment load error must not mask the original
// backend error this function is annotating.
export function diagnoseProcessExit(
  cwd: string,
  sessionId: string | null,
  env?: { [key: string]: string | undefined },
): LogMessage | null {
  // An isolated member's folder is not statted here, as the office: their
  // failed turn gets the folder check of member-folder-hint.ts
  // (agent-manager checkMemberFolder).
  if (!isMemberEnv(env) && cwdProblem(cwd))
    return msg("systemEntries.claudeExit.cwdMissing", { cwd });
  // An isolated member's transcript is not read here (a sync hint).
  if (
    sessionId &&
    !isMemberEnv(env) &&
    !claudeSessionFileExists(cwd, sessionId, env)
  ) {
    return msg("systemEntries.claudeSession.missingAfterExit", {
      session: sessionId.slice(0, 8),
      paths: join(claudeProjectDir(cwd, env), `${sessionId}.jsonl`),
    });
  }
  return null;
}
