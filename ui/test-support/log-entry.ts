// A text log entry for the store tests.
import type { LogEntry } from "../../shared/types.ts";

export function entry(
  id: string,
  agentId: string,
  timestamp: number,
): LogEntry {
  return { id, agentId, timestamp, kind: "text", content: `content-${id}` };
}
