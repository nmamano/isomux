// An agent's sessions in the store: the list (the resume menu, the link to
// the previous conversation) and the reads of past sessions (task cf2a3311):
// agentId -> the past session its chat pane shows, read only. A frame or a
// done of open_log with a sessionId is matched by its request id, and never
// reaches the chat.

import type { LogEntry, SessionInfo } from "../shared/types.ts";

export type SessionsList = ReadonlyMap<
  string,
  { sessions: SessionInfo[]; currentSessionId: string | null }
>;

export interface SessionRead {
  sessionId: string;
  requestId: string;
  state: "loading" | "complete" | "refused";
  entries: LogEntry[];
}

export type SessionReads = ReadonlyMap<string, SessionRead>;

// CLIENT-LOCAL: this tab opened a read of a past session (open_log with
// sessionId), or closed the agent's read. sessions_list (no longer a
// ServerMessage): the REST agents.listSessions fetch (GET
// /api/agents/:id/sessions) seeds the agent's list; the WS sessions_list push
// it replaced was retired.
export type SessionReadAction =
  | {
      type: "sessions_list";
      agentId: string;
      sessions: SessionInfo[];
      currentSessionId: string | null;
    }
  | {
      type: "session_read_sent";
      agentId: string;
      sessionId: string;
      requestId: string;
    }
  | { type: "session_read_closed"; agentId: string };

/** A new read of the agent replaces its old one; a close drops it. */
export function reduce(
  state: { sessionsList: SessionsList; sessionReads: SessionReads },
  action: SessionReadAction,
): { sessionsList: SessionsList; sessionReads: SessionReads } {
  const { sessionsList, sessionReads } = state;
  switch (action.type) {
    case "sessions_list":
      return {
        sessionsList: new Map(sessionsList).set(action.agentId, {
          sessions: action.sessions,
          currentSessionId: action.currentSessionId,
        }),
        sessionReads,
      };
    case "session_read_sent":
      return {
        sessionsList,
        sessionReads: new Map(sessionReads).set(action.agentId, {
          sessionId: action.sessionId,
          requestId: action.requestId,
          state: "loading",
          entries: [],
        }),
      };
    case "session_read_closed": {
      if (!sessionReads.has(action.agentId)) return state;
      const next = new Map(sessionReads);
      next.delete(action.agentId);
      return { sessionsList, sessionReads: next };
    }
  }
}

/** A frame of the agent's read, added once; null when the frame is not the
 *  read's. */
export function frame(
  reads: SessionReads,
  action: { entry: LogEntry; requestId?: string },
): SessionReads | null {
  const { entry, requestId } = action;
  const read = reads.get(entry.agentId);
  if (requestId === undefined || read?.requestId !== requestId) return null;
  if (read.entries.some((e) => e.id === entry.id)) return reads;
  return new Map(reads).set(entry.agentId, {
    ...read,
    entries: [...read.entries, entry],
  });
}

/** The end of the agent's read; null when the done is not the read's. */
export function done(
  reads: SessionReads,
  action: { agentId: string; requestId: string; refused?: true },
): SessionReads | null {
  const read = reads.get(action.agentId);
  if (read?.requestId !== action.requestId) return null;
  if (read.state !== "loading") return reads;
  return new Map(reads).set(action.agentId, {
    ...read,
    state: action.refused ? "refused" : "complete",
  });
}
