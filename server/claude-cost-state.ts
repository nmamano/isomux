// The cost a resumed Claude CLI counts on from (task a68f2849). Read on the
// agent's host after the resume step and before the CLI starts: in the
// office for an office agent (server/backends/claude.ts resumeSession), in
// the agent runner as the member for an isolated member (the spawn's
// costState, server/agent-runner/runner.ts).
//
// No imports beyond node: the agent runner and the member runtime bundle
// run this file.
import { closeSync, openSync, readSync, statSync } from "fs";

// The size of each backward read of the restored-cost read below.
const CLAUDE_COST_STATE_CHUNK_BYTES = 1024 * 1024;
// A cost-state row is under 1 KB. A longer line (an image, a tool output) is
// skipped unread, so a multi-MB line costs one pass, not one per chunk.
const CLAUDE_COST_STATE_MAX_LINE_BYTES = 64 * 1024;
const NEWLINE = 0x0a;
const COST_STATE_MARKER = '"cost-state"';

// The cumulative cost the Claude CLI restores when it resumes `sessionId`
// from the transcript at `path`: `totalCostUSD` of the last `cost-state` row
// for this session id. The CLI writes that row when a process ends cleanly
// (a SIGKILL writes none), and a resumed process reports `total_cost_usd`
// counting on from it, not from zero.
//
// 0 when the transcript holds no such row (the CLI starts at zero). null when
// the file is missing or cannot be read: the CLI cannot resume from it
// either. The scan goes back to the start of the file, as the CLI reads the
// whole transcript at a resume; it costs the bytes after the last row.
export function claudeTranscriptRestoredCostUSD(
  path: string,
  sessionId: string,
): number | null {
  let fd: number;
  let size: number;
  try {
    size = statSync(path).size;
    fd = openSync(path, "r");
  } catch {
    return null;
  }
  try {
    let end = size;
    // The bytes from `end` to the end of the line that crosses it; null when
    // that line is longer than CLAUDE_COST_STATE_MAX_LINE_BYTES.
    let carry: Buffer | null = Buffer.alloc(0);
    while (end > 0) {
      const start = Math.max(0, end - CLAUDE_COST_STATE_CHUNK_BYTES);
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
