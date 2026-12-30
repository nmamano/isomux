// A line past one of the check's caps (the find and xargs run budget, the
// walk budget of a line's commands, the nesting cap, the payload budget) is
// refused: no check sees every command it may run. The reason names the cap
// and how to pass, not a write target the line does not have (task
// fcb5c6a7). These commands are classified only; none of them execute.

import { describe, expect, it } from "bun:test";
import { join } from "node:path";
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
  // The payload budget's text: harmless, and few reads, so only the length of
  // the text read again can refuse it (task 31c13b00).
  [
    "a long harmless value that several evals read",
    `v='${"echo a; ".repeat(512)}'; ${Array(8).fill('eval "$v"').join("; ")}`,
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

const steps = (count: number, step: (i: number) => string) =>
  Array.from({ length: count }, (_, i) => step(i)).join("; ");

// The kill limit is no speed check: a check that grows with 2^n needs a
// minute to days for these lines. Where such a check gives another answer
// than the cap's reason, the line is short enough that it finishes: a longer
// one would fill the memory of the test machine.
const KILL_MS = 30_000;
const DECIDE = `
  const { evaluateProposedAction } = await import(process.argv[1]);
  const [command, cwd] = JSON.parse(await Bun.stdin.text());
  const result = evaluateProposedAction({ kind: "shell", command }, { cwd });
  console.log(JSON.stringify(result));
`;

// The decision of a line that can hang the check. The check never yields, so
// bun's test timeout cannot stop it: it runs in a child.
function decisionInChild(command: string): {
  decision: string;
  reason?: string;
} {
  const child = Bun.spawnSync(
    [process.execPath, "-e", DECIDE, join(import.meta.dir, "safety-policy.ts")],
    {
      env: process.env,
      stdin: Buffer.from(JSON.stringify([command, cwd])),
      stdout: "pipe",
      stderr: "pipe",
      timeout: KILL_MS,
    },
  );
  if (child.exitedDueToTimeout) throw new Error("the check did not finish");
  if (child.exitCode !== 0) throw new Error(child.stderr.toString());
  return JSON.parse(child.stdout.toString());
}

describe("a line whose readings can multiply (task 96c5274e)", () => {
  // After a cd in the same list, S may be unset: each word is unknown.
  const noted = (value: string, count: number) =>
    `cd /tmp/x && S=${value}; bun probe.ts ${Array.from(
      { length: count },
      (_, i) => `"note ${i} $S/b"`,
    ).join(" ")}`;

  it(
    "allows many quoted arguments with an unread value, as it allows a few",
    () => {
      const value = "$(date +%F)";
      expect(decisionInChild(noted(value, 4)).decision).toBe("allow");
      expect(decisionInChild(noted(value, 40)).decision).toBe("allow");
    },
    3 * KILL_MS,
  );

  it(
    "gives many quoted arguments with a set value the refusal of fewer",
    () => {
      const few = decisionInChild(noted("/tmp/q", 8));
      const many = decisionInChild(noted("/tmp/q", 40));
      expect(few.decision).toBe("deny");
      expect(many.decision).toBe("deny");
      expect(reasonLine(many.reason!)).toBe(reasonLine(few.reason!));
    },
    3 * KILL_MS,
  );

  it(
    "allows an empty value doubled many times",
    () => {
      const line = `V0=; ${steps(24, (i) => `V${i + 1}="$V${i}$V${i}"`)}; echo "$V24"`;
      expect(decisionInChild(line).decision).toBe("allow");
    },
    2 * KILL_MS,
  );

  it.each([
    ["unknown words past the reading cap", noted("$(date +%F)", 500)],
    [
      "a value doubled many times",
      `V0=ab; ${steps(16, (i) => `V${i + 1}="$V${i}$V${i}"`)}; echo "$V16"`,
    ],
    [
      "a folder doubled many times by $PWD",
      `cd /tmp/x; ${steps(14, () => 'cd "$PWD$PWD"')}; ls`,
    ],
    [
      "a folder doubled many times by $(pwd)",
      `cd /tmp/x; ${steps(14, () => 'cd "$(pwd)$(pwd)"')}; ls`,
    ],
    [
      "aliases that each run the one before twice",
      `${steps(28, (i) => `alias a${i + 1}='a${i}; a${i}'`)}; a28`,
    ],
    [
      "aliases that each have two values",
      `${steps(18, (i) => `alias a${i + 1}=a${i}; alias a${i + 1}='a${i} '`)}; a18`,
    ],
  ])(
    "denies %s with the cap's reason",
    (_name, command) => {
      const result = decisionInChild(command);
      expect(result.decision).toBe("deny");
      expect(result.reason).toBe(denial(PAST_CAP[0][1]));
    },
    2 * KILL_MS,
  );

  // Ordinary lines near the same shapes. The long value, used twice, is
  // longer than the fixed part of the text limit.
  it.each([
    ["a long literal value used twice", `V=${"a".repeat(20_000)}; echo "$V$V"`],
    [
      "a few aliases that run each other",
      "alias ll='ls -l'; alias la='ll -a'; alias both='ll src; la src'; both",
    ],
    [
      "a few steps down from $PWD",
      `cd /tmp/x; ${steps(6, () => 'cd "$PWD/a"')}; ls`,
    ],
  ])("allows %s", (_name, command) => {
    expect(
      evaluateProposedAction({ kind: "shell", command }, { cwd }).decision,
    ).toBe("allow");
  });
});
