// A line past one of the check's caps (the find and xargs run budget, the
// walk budget of a line's commands, the nesting cap, the payload budget) is
// refused: no check sees every command it may run. The reason names the cap
// and how to pass, not a write target the line does not have (task
// fcb5c6a7). These commands are classified only; none of them execute.

import { describe, expect, it } from "bun:test";
import { evaluateProposedAction } from "./safety-policy.ts";

const cwd = "/tmp/safety-caps";

function denial(command: string): string {
  const result = evaluateProposedAction({ kind: "shell", command }, { cwd });
  if (result.decision !== "deny") throw new Error(`not denied: ${command}`);
  return result.reason;
}

// The reason paragraph of a denial, without the target or the fix.
const reasonLine = (text: string) => text.split("\n\n")[1];

const operands = (count: number) =>
  Array.from({ length: count }, (_, i) => `src/a${i}.ts`).join(" ");
const startPaths = (count: number) =>
  Array.from({ length: count }, (_, i) => `/tmp/p/s${i}`).join(" ");

// One line per cap, each checked to reach that cap on the tree before this
// task. The last operand of each long line is in its text, so an echo of
// the command shows in the reason.
const PAST_CAP: [string, string][] = [
  // The walk budget: each operand may start a command.
  ["set's operands run as $@", `set -- ${operands(600)}; ls "$@"`],
  ["a line function's arguments", `f(){ "$@"; }; f ${operands(600)}`],
  ["a shell line's parameters", `bash -c 'ls "$@"' _ ${operands(600)}`],
  // The find and xargs run budget.
  [
    "find lists on many lines",
    Array.from(
      { length: 300 },
      (_, i) => `find /tmp/p/d${i} -exec echo {} \\;`,
    ).join("\n"),
  ],
  ["find with many start paths", `find ${startPaths(129)} -exec grep x {} +`],
  [
    "xargs with a long here-string",
    `xargs echo <<< '${"/tmp/a ".repeat(6000)}'`,
  ],
  // The nesting cap.
  ["nested $( )", `echo ${"$(".repeat(200)}x${")".repeat(200)}`],
  ["nested subshells", `${"(".repeat(200)}echo${")".repeat(200)}`],
  // The payload budget: each eval reads every value of v again.
  [
    "eval of a value that evals itself",
    `${Array.from({ length: 12 }, (_, i) => `v='eval "$v" #${i}'`).join("; ")}; eval "$v"`,
  ],
];

// A write target that is not a literal path: the reason that the cap
// denials used to give.
const NON_LITERAL = 'cp a "$(cat f)"';

describe("a line past a cap of the check", () => {
  const capReason = denial(PAST_CAP[0][1]);

  it.each(PAST_CAP)("denies %s with the cap's reason", (_name, command) => {
    const reason = denial(command);
    // One reason for every cap: the agent does not need to know which.
    expect(reason).toBe(capReason);
    // Not the reason of a write target, and no target line ("Bash target:
    // {}" told the member nothing).
    expect(reasonLine(reason)).not.toBe(reasonLine(denial(NON_LITERAL)));
    expect(reason).not.toContain("{}");
    // The line is long by definition, and the agent has it.
    expect(reason).not.toContain(command.slice(-20));
  });

  it("tells the agent to split the line over several tool calls", () => {
    // Each cap is per tool call: parts on separate lines, or joined with ;
    // in one call, are refused again.
    expect(capReason).toMatch(/\bcalls?\b/i);
  });

  it("keeps the write-target reason for a target that is not a literal path", () => {
    const reason = denial(NON_LITERAL);
    expect(reason).not.toBe(capReason);
    // It names the target it could not resolve.
    expect(reason).toContain("$(cat f)");
  });
});
