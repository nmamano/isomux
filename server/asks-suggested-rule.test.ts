// The agent's suggested rule on an ask (task 4898c572): automateText is the
// instructions line as it would be saved, automateScope where (agent when
// absent). askAutomateRule resolves the target now, the same builder for the
// wire and for the answer routes, and is null wherever the card must not
// offer the one-tap save. The member wire names who may save it (savers).
// The agent reads a second bracket when the member saved it. The routes are
// in server/routes/handlers/asks-suggested-rule.test.ts (the handler rig)
// and server/test-support/ask-suggested-rule.test.ts (the real server).

import { describe, expect, it } from "bun:test";
import { createAskStore, ASK_RULE_LINE_MAX, type AskChange } from "./asks.ts";
import { askAutomateRule, type AskAudienceDeps } from "./ask-audience.ts";
import { askMemberWire, askReplyNote } from "./ask-wire.ts";
import type { AskEntry, AskRef } from "../shared/types.ts";

const LINE = "Tab order and copy changes: go with your pick, tell me after.";

// Agent a1 sits in room r1 and its manager is u-mgr, unless a case says
// otherwise.
function audience(over: Partial<AskAudienceDeps> = {}): AskAudienceDeps {
  return {
    isOfficeOwner: () => false,
    agentRoomId: (agentId) => (agentId === "a1" ? "r1" : null),
    canSeeRoom: () => true,
    roomHidden: () => false,
    roomMemberIds: () => [],
    agentManagerId: (agentId) => (agentId === "a1" ? "u-mgr" : undefined),
    canWriteInstructions: () => true,
    ...over,
  };
}

const ask = (fields: Partial<AskEntry> = {}): AskEntry => ({
  id: "abcd0001",
  agentId: "a1",
  memberUserId: "u1",
  prompt: "Who takes the import bug?",
  createdAt: 1,
  updatedAt: 1,
  automateText: LINE,
  ...fields,
});

describe("askAutomateRule", () => {
  it("resolves the target now for each scope: the agent (also when absent), its room, its manager", () => {
    const deps = audience();
    expect([
      askAutomateRule(ask(), deps),
      askAutomateRule(ask({ automateScope: "agent" }), deps),
      askAutomateRule(ask({ automateScope: "room" }), deps),
      askAutomateRule(ask({ automateScope: "member" }), deps),
    ]).toEqual([
      { scope: "agent", targetId: "a1", line: LINE },
      { scope: "agent", targetId: "a1", line: LINE },
      { scope: "room", targetId: "r1", line: LINE },
      { scope: "member", targetId: "u-mgr", line: LINE },
    ]);
    // Read live, never stored: the agent moved and its manager changed.
    const moved = audience({
      agentRoomId: () => "r2",
      agentManagerId: () => "u-other",
    });
    expect([
      askAutomateRule(ask({ automateScope: "room" }), moved)?.targetId,
      askAutomateRule(ask({ automateScope: "member" }), moved)?.targetId,
    ]).toEqual(["r2", "u-other"]);
  });

  it("takes a line of exactly ASK_RULE_LINE_MAX characters", () => {
    const line = "x".repeat(ASK_RULE_LINE_MAX);
    expect(askAutomateRule(ask({ automateText: line }), audience())).toEqual({
      scope: "agent",
      targetId: "a1",
      line,
    });
  });

  it("is null where the one-tap save must not be offered", () => {
    const deps = audience();
    const cases: [string, AskEntry, AskAudienceDeps][] = [
      ["no automateText", ask({ automateText: undefined }), deps],
      // An ask stored before task 4898c572 holds free text for the box:
      // it must never reach the instructions as a line.
      [
        "two lines",
        ask({ automateText: "Go with your pick.\nTell me." }),
        deps,
      ],
      ["a carriage return", ask({ automateText: "Go.\rTell me." }), deps],
      [
        "over ASK_RULE_LINE_MAX",
        ask({ automateText: "x".repeat(ASK_RULE_LINE_MAX + 1) }),
        deps,
      ],
      ["a zero-width space", ask({ automateText: "Go with\u200B it" }), deps],
      ["a right-to-left override", ask({ automateText: "Go\u202E.ti" }), deps],
      ["blank", ask({ automateText: "   " }), deps],
      // "Rewrite and automate" words that wait for the answer: an answer
      // would send them too.
      [
        "pending automate words",
        ask({ automateRequest: { at: 2, words: "Always pick Jim" } }),
        deps,
      ],
      [
        "the rule stage",
        ask({
          automateRequest: {
            at: 2,
            words: "",
            answer: { outcome: "replied", text: "Jim", at: 2 },
          },
        }),
        deps,
      ],
      // Not automateOffered.
      ["a step ask", ask({ step: { kind: "browser-pairing" } }), deps],
      [
        "an app's ask",
        ask({ app: { name: "triage", createdAt: 1 } } as Partial<AskEntry>),
        deps,
      ],
      ["no agent", ask({ agentId: "" }), deps],
      // The target does not resolve now.
      [
        "room scope, the agent is gone",
        ask({ automateScope: "room" }),
        audience({ agentRoomId: () => null }),
      ],
      [
        "member scope, no manager",
        ask({ automateScope: "member" }),
        audience({ agentManagerId: () => null }),
      ],
      [
        "member scope, no manager lookup",
        ask({ automateScope: "member" }),
        audience({ agentManagerId: undefined }),
      ],
      // A scope a later release may add, read back by this one.
      [
        "an unknown scope",
        ask({ automateScope: "office" } as unknown as Partial<AskEntry>),
        deps,
      ],
    ];
    for (const [label, entry, d] of cases)
      expect([label, askAutomateRule(entry, d)]).toEqual([label, null]);
  });
});

describe("the member wire's automateRule", () => {
  const names: Record<string, string> = { u1: "Pam", u2: "Jim" };
  const memberName = (userId: string) => names[userId] ?? null;
  const shared = (fields: Partial<AskEntry> = {}) =>
    ask({ otherMemberUserIds: ["u2"], ...fields });

  it("carries the scope, the target and the names of the ask's members who may write those instructions, asked with that scope and target", () => {
    const calls: string[] = [];
    const deps = audience({
      canWriteInstructions: (userId, scope, targetId) => {
        calls.push(`${userId} ${scope} ${targetId}`);
        return userId === "u2" && scope === "room" && targetId === "r1";
      },
    });
    const wire = askMemberWire(
      shared({ automateScope: "room" }),
      memberName,
      deps,
    );
    expect(wire.automateRule).toEqual({
      scope: "room",
      targetId: "r1",
      savers: ["Jim"],
    });
    expect(calls.sort()).toEqual(["u1 room r1", "u2 room r1"]);
  });

  it("has no automateRule where askAutomateRule is null", () => {
    const deps = audience();
    for (const entry of [
      shared({ automateText: undefined }),
      shared({ automateText: "a\nb" }),
      shared({
        automateRequest: {
          at: 2,
          words: "",
          answer: { outcome: "replied", text: "Jim", at: 2 },
        },
      }),
    ])
      expect("automateRule" in askMemberWire(entry, memberName, deps)).toBe(
        false,
      );
  });

  it("names no saver when the office cannot tell who may write instructions (fail-closed)", () => {
    const wire = askMemberWire(
      shared(),
      memberName,
      audience({ canWriteInstructions: undefined }),
    );
    expect(wire.automateRule?.savers ?? []).toEqual([]);
  });
});

describe("askReplyNote with a saved rule", () => {
  const base: AskRef = { id: "abcd0001", prompt: "Who takes the import bug?" };

  it("adds a second bracket after the answer's own with the line; each scope reads differently; no ruleSaved, no bracket", () => {
    const plain = askReplyNote(base);
    const notes = (["agent", "room", "member"] as const).map((scope) =>
      askReplyNote({ ...base, ruleSaved: { scope, line: LINE } }),
    );
    for (const note of notes) {
      expect(note.startsWith(plain)).toBe(true);
      expect(note.length).toBeGreaterThan(plain.length);
      expect(note.slice(plain.length)).toContain(LINE);
    }
    expect(new Set(notes).size).toBe(3);
    // A dismiss and a postpone keep their own note first.
    for (const extra of [{ dismissed: true }, { postponed: true }]) {
      const own = askReplyNote({ ...base, ...extra });
      const saved = askReplyNote({
        ...base,
        ...extra,
        ruleSaved: { scope: "agent", line: LINE },
      });
      expect(saved.startsWith(own)).toBe(true);
      expect(saved.slice(own.length)).toContain(LINE);
    }
  });
});

describe("the store", () => {
  function store(value?: unknown) {
    const changes: AskChange[] = [];
    const saves: unknown[] = [];
    let quarantined = 0;
    const s = createAskStore({
      persistence: {
        load: () =>
          value === undefined ? { kind: "missing" } : { kind: "data", value },
        save: (entries) => void saves.push(entries),
        quarantine: () => {
          quarantined++;
          return true;
        },
      },
      onChange: (c) => changes.push(c),
    });
    return { s, changes, saves, quarantined: () => quarantined };
  }

  it("republish sends the open entry again as an upsert, with no write; false and nothing sent for an ask that is gone", () => {
    const t = store();
    const made = t.s.create({
      agentId: "a1",
      memberUserId: "u1",
      prompt: "Go?",
      automateText: LINE,
    });
    if (!made.ok) throw new Error(made.code);
    const closed = t.s.create({
      agentId: "a1",
      memberUserId: "u1",
      prompt: "Stop?",
    });
    if (!closed.ok) throw new Error(closed.code);
    t.s.remove(closed.entry.id, { outcome: "dismissed" });
    const changesBefore = t.changes.length;
    const savesBefore = t.saves.length;
    expect(t.s.republish(made.entry.id)).toBe(true);
    expect(t.changes.slice(changesBefore)).toEqual([
      { kind: "upserted", entry: t.s.get(made.entry.id)! },
    ]);
    expect(t.saves.length).toBe(savesBefore);
    expect([t.s.republish(closed.entry.id), t.s.republish("nope")]).toEqual([
      false,
      false,
    ]);
    expect(t.changes.length).toBe(changesBefore + 1);
  });

  it("loads automateScope; a scope a later release may add keeps the file (the builder refuses it); a non-string quarantines it", () => {
    const stored = (automateScope: unknown) => [{ ...ask(), automateScope }];
    for (const scope of ["agent", "room", "member", "office"]) {
      const t = store(stored(scope));
      expect([
        scope,
        t.quarantined(),
        t.s.get("abcd0001")?.automateScope,
      ]).toEqual([scope, 0, scope]);
    }
    for (const scope of [5, "", null]) {
      const t = store(stored(scope));
      expect([scope, t.quarantined()]).toEqual([scope, 1]);
    }
  });
});
