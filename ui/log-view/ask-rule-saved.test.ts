// The chat line of an answer that saved the agent's suggested rule (task
// 4898c572): the answer as it shows today, then a line with the rule saved.
// The translator returns its key and values, so the test reads that a line is
// added and carries the rule, not the catalog's words.
import { describe, expect, it } from "bun:test";
import { askAnswerText, askRefOf } from "./ask-link.tsx";
import {
  ASK_DISMISSED_TEXT,
  type AskRef,
  type LogEntry,
} from "../../shared/types.ts";

const t = ((key: string, vars?: Record<string, unknown>) =>
  `${key}${vars ? ` ${JSON.stringify(vars)}` : ""}`) as Parameters<
  typeof askAnswerText
>[0];
const LINE = "Tab order and copy changes: go with your pick, tell me after.";
const ref = (fields: Partial<AskRef>): AskRef => ({
  id: "abcd1234",
  prompt: "Who takes the import bug?",
  ...fields,
});
const message = (ask: Record<string, unknown>): LogEntry => ({
  id: "m1",
  agentId: "a1",
  timestamp: 1,
  kind: "user_message",
  content: "Jim",
  metadata: { ask: { id: "abcd1234", prompt: "Who?", ...ask } },
});

describe("an answer with the rule saved", () => {
  it("keeps the answer's own text and adds a line with the rule, for a reply and a bare dismiss", () => {
    for (const [fields, content] of [
      [{}, "Jim"],
      [{ dismissed: true }, ASK_DISMISSED_TEXT],
    ] as const) {
      const plain = askAnswerText(t, ref(fields), content);
      const saved = askAnswerText(
        t,
        ref({ ...fields, ruleSaved: { scope: "agent", line: LINE } }),
        content,
      );
      expect(saved.startsWith(plain)).toBe(true);
      expect(saved.slice(plain.length)).toContain(LINE);
    }
  });

  it("askRefOf keeps ruleSaved from the message metadata and drops one of the wrong shape", () => {
    expect(
      askRefOf(message({ ruleSaved: { scope: "room", line: LINE } }))
        ?.ruleSaved,
    ).toEqual({ scope: "room", line: LINE });
    for (const bad of [
      LINE,
      { scope: "room" },
      { scope: "room", line: 5 },
      { scope: "office", line: LINE },
    ])
      expect(askRefOf(message({ ruleSaved: bad }))?.ruleSaved).toBeUndefined();
  });
});
