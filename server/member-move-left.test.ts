// The lines an owner reads about what a file move left behind
// (server/member-move-left.ts, task 0410d3d9): the warnings of the root
// command, printed in a root terminal and shown on the OS user page, which
// reads the agent and the side back from each conversation's line (task
// c49ffa9f). The copy is not matched, only what each line carries.
import { describe, expect, it } from "bun:test";
import { parseMoveLeftLine } from "../shared/move-left-line.ts";
import {
  conversationsLeft,
  MOVE_LEFT_LINES_MAX,
  MOVE_LEFT_REASONS,
  moveLeftWarnings,
  type MoveLeft,
} from "./member-move-left.ts";

const conversation = (
  over: Partial<Extract<MoveLeft, { kind: "conversation" }>> = {},
): MoveLeft => ({
  kind: "conversation",
  agent: "Scout",
  reason: "links",
  path: "/office/s-1.jsonl",
  ...over,
});

describe("moveLeftWarnings", () => {
  it("gives no line when nothing stayed", () => {
    expect(moveLeftWarnings([], "office")).toEqual([]);
  });

  // MUTANT: one text for every reason.
  it("names the agent and the place, with its own text for each reason", () => {
    const lines = MOVE_LEFT_REASONS.map((reason) =>
      moveLeftWarnings([conversation({ reason })], "member"),
    );
    for (const line of lines) {
      expect(line).toHaveLength(1);
      expect(line[0]).toContain("Scout");
      expect(line[0]).toContain("/office/s-1.jsonl");
    }
    expect(new Set(lines.flat()).size).toBe(MOVE_LEFT_REASONS.length);
  });

  it("gives a line for a conversation with no agent and no path", () => {
    const [line, ...rest] = moveLeftWarnings(
      [conversation({ agent: null, path: undefined })],
      "office",
    );
    expect(rest).toEqual([]);
    expect(line).not.toMatch(/null|undefined/);
  });

  // MUTANTS: the conversations over the cap dropped with no count; the
  // runner's own count not added to it.
  it("lists MOVE_LEFT_LINES_MAX conversations, then the number of the others, then the other files", () => {
    const lines = moveLeftWarnings(
      [
        ...Array.from({ length: MOVE_LEFT_LINES_MAX + 6 }, (_, i) =>
          conversation({ agent: `Agent-${i}-x` }),
        ),
        { kind: "more_conversations", count: 1000 },
        { kind: "files", count: 777 },
      ],
      "office",
    );
    expect(lines).toHaveLength(MOVE_LEFT_LINES_MAX + 2);
    for (let i = 0; i < MOVE_LEFT_LINES_MAX; i++)
      expect(lines[i]).toContain(`Agent-${i}-x`);
    expect(lines[MOVE_LEFT_LINES_MAX]).toContain("1006");
    expect(lines[MOVE_LEFT_LINES_MAX + 1]).toContain("777");
  });

  // The line goes to a root terminal. MUTANT: only line breaks replaced
  // (dies on the escape sequence).
  it("keeps every line one line with no control character, whatever a name holds", () => {
    const lines = moveLeftWarnings(
      [
        conversation({
          agent: "A\u001b[2J\r\nisomux-member-user: B\u0007\u009b31m\u007f",
          path: "/office/p\u001b]0;x\u0007\n/s.jsonl",
        }),
      ],
      "office",
    );
    expect(lines).toHaveLength(1);
    // eslint-disable-next-line no-control-regex
    expect(lines[0]).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
    // The condition: the rest of the name is there.
    expect(lines[0]).toContain("[2J");
  });
});

// The page has only the line: a Run reads it from the command's output.
describe("parseMoveLeftLine", () => {
  // MUTANTS: the agent's part ends at the first separator (dies on the name
  // that holds a whole line); the sides swapped.
  it("gives back the agent and the side of every conversation's line", () => {
    const names = [
      "Scout",
      "Dr. Who: the 2nd",
      "X did not move: a. It is still in the office's files: b",
      "X did not move: a. It is still in the member's home.",
      null,
    ];
    const paths = ["/office/s-1.jsonl", "/home/mia/My files/a: b.jsonl"];
    let lines = 0;
    for (const side of ["office", "member"] as const)
      for (const reason of MOVE_LEFT_REASONS)
        for (const agent of names)
          for (const path of [...paths, undefined]) {
            const [line] = moveLeftWarnings(
              [conversation({ agent, reason, path })],
              side,
            );
            expect({ line, parts: parseMoveLeftLine(line!) }).toEqual({
              line,
              parts: { agent, side },
            });
            lines++;
          }
    expect(lines).toBe(2 * MOVE_LEFT_REASONS.length * names.length * 3);
  });

  // MUTANT: the line is looked for anywhere in the warning (dies on the
  // last one).
  it("is null for the counts and for every other warning", () => {
    const [line] = moveLeftWarnings([conversation()], "office");
    expect(parseMoveLeftLine(line!)).not.toBeNull();
    const others = [
      ...moveLeftWarnings(
        [
          { kind: "more_conversations", count: 1 },
          { kind: "files", count: 2 },
        ],
        "office",
      ),
      "some processes of isomux-mia are still running",
      `cannot restore their units: ${line}`,
    ];
    expect(others).toHaveLength(4);
    for (const other of others)
      expect({ other, parts: parseMoveLeftLine(other) }).toEqual({
        other,
        parts: null,
      });
  });
});

// The root command keeps the OS user when this is true.
describe("conversationsLeft", () => {
  it("is true for a conversation and for a count of them, and not for other files", () => {
    expect(conversationsLeft([])).toBe(false);
    expect(conversationsLeft([{ kind: "files", count: 3 }])).toBe(false);
    expect(
      conversationsLeft([{ kind: "files", count: 3 }, conversation()]),
    ).toBe(true);
    expect(conversationsLeft([{ kind: "more_conversations", count: 1 }])).toBe(
      true,
    );
  });
});
