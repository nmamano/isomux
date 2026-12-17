// The previous conversation (task cf2a3311, GitHub #112): which past session
// the link at the top of a chat opens. The order is the session menu's
// (lastModified, newest first) with the agent's conversation left out; the
// list is given out of order so the order comes from lastModified, not from
// the array.

import { describe, expect, it } from "bun:test";
import type { SessionInfo } from "../../shared/types.ts";
import { previousSession } from "./previous-conversation.tsx";

const session = (sessionId: string, lastModified: number): SessionInfo => ({
  sessionId,
  lastModified,
  topic: `topic ${sessionId}`,
});

// Newest first: d (40), c (30), b (20), a (10).
const SESSIONS = [
  session("b", 20),
  session("d", 40),
  session("a", 10),
  session("c", 30),
];
const id = (s: SessionInfo | null) => s?.sessionId ?? null;

describe("previousSession", () => {
  it("from the agent's conversation, opens the most recently active other session", () => {
    // The agent's conversation is the newest: the next one.
    expect(id(previousSession(SESSIONS, "d", null))).toBe("c");
    // After a resume of an old one, the agent's conversation is not the
    // newest: the newest other session is the one it was in just before.
    expect(id(previousSession(SESSIONS, "b", null))).toBe("d");
    // No session yet (a new conversation with no message): the newest.
    expect(id(previousSession(SESSIONS, null, null))).toBe("d");
  });

  it("from a past session, opens the one after it in the same order, never the agent's conversation", () => {
    expect(id(previousSession(SESSIONS, "d", "c"))).toBe("b");
    // The agent's conversation (b) sits between c and a: it is skipped.
    expect(id(previousSession(SESSIONS, "b", "c"))).toBe("a");
    expect(id(previousSession(SESSIONS, "b", "d"))).toBe("c");
  });

  it("gives null at the end of the list, for a session not in it, and with no other session", () => {
    expect(previousSession(SESSIONS, "d", "a")).toBeNull();
    // The agent's conversation is the oldest: nothing after the last past one.
    expect(previousSession(SESSIONS, "a", "b")).toBeNull();
    expect(previousSession(SESSIONS, "d", "gone")).toBeNull();
    expect(previousSession([session("d", 40)], "d", null)).toBeNull();
    expect(previousSession([], null, null)).toBeNull();
  });
});
