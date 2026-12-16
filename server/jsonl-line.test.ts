// jsonlLineValues: the values in one line of an append-only JSONL log. A short
// write (a full disk) can cut an entry, or leave out the newline so the next
// entry follows on the same line. Such a line is torn: every whole object in it
// is kept, in order, and only the cut part is lost.

import { describe, expect, it } from "bun:test";
import { jsonlLineValues } from "./jsonl-line.ts";

const entry = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  agentId: "agent-jsonl",
  timestamp: 1_800_000_000_000,
  kind: "text",
  content: `entry ${id}`,
  ...extra,
});
const line = (id: string, extra?: Record<string, unknown>) =>
  JSON.stringify(entry(id, extra));
// The first `n` characters of an entry: a write that the disk cut short.
const cut = (id: string, n = 25) => line(id).slice(0, n);

describe("a line that is not torn", () => {
  it("a blank line has no values", () => {
    expect(jsonlLineValues("")).toStrictEqual({ values: [], torn: false });
  });

  it("a whole line is its one parsed value, with no shape check", () => {
    expect(jsonlLineValues(line("a"))).toStrictEqual({
      values: [entry("a")],
      torn: false,
    });
    expect(jsonlLineValues("null")).toStrictEqual({
      values: [null],
      torn: false,
    });
  });
});

describe("a torn line keeps every whole entry, in order", () => {
  for (const [what, text, ids] of [
    ["two glued entries", line("a") + line("b"), ["a", "b"]],
    ["three glued entries", line("a") + line("b") + line("c"), ["a", "b", "c"]],
    ["a cut entry, then a whole one", cut("a") + line("b"), ["b"]],
    // The PR's tail search needed the whole tail to parse as one object and
    // lost both entries here.
    [
      "a cut entry, then two glued",
      cut("a") + line("b") + line("c"),
      ["b", "c"],
    ],
    ["a whole entry, then a cut one", line("a") + cut("b"), ["a"]],
    ["a cut entry in the middle", line("a") + cut("b") + line("c"), ["a", "c"]],
    ["only a cut entry", cut("a"), []],
  ] as const) {
    it(what, () => {
      expect(jsonlLineValues(text)).toStrictEqual({
        values: ids.map((id) => entry(id)),
        torn: true,
      });
    });
  }

  it("a whole object nested in the cut part is not a value when `,` follows it", () => {
    const outer = JSON.stringify({
      id: "a",
      input: { id: "inner", kind: "text" },
      kind: "tool_call",
      content: "entry a",
    });
    const nestedEnd = outer.indexOf('"inner","kind":"text"}') + 22;
    // The cut falls after the comma that follows the nested object.
    expect(outer[nestedEnd]).toBe(",");
    const head = outer.slice(0, nestedEnd + 5);
    expect(jsonlLineValues(head + line("b"))).toStrictEqual({
      values: [entry("b")],
      torn: true,
    });
  });

  it("an escaped quote or backslash in a string does not end it", () => {
    const quoted = entry("a", { content: 'he said "}" and left \\' });
    const text = JSON.stringify(quoted) + line("b");
    expect(text).toContain('\\"}\\"');
    expect(jsonlLineValues(text)).toStrictEqual({
      values: [quoted, entry("b")],
      torn: true,
    });
  });

  it('a string that holds `}{"` does not split its entry', () => {
    // The `{` and `}{` end the string, so the raw line holds `{"` and `}{"`
    // inside the first entry.
    const tricky = entry("a", { content: "ends with }{" });
    const text = JSON.stringify(tricky) + line("b");
    expect(text).toContain('}{"}');
    expect(jsonlLineValues(text)).toStrictEqual({
      values: [tricky, entry("b")],
      torn: true,
    });
  });
});
