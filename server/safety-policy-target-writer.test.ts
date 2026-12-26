import { describe, expect, it } from "bun:test";
import { evaluateProposedAction } from "./safety-policy.ts";

// A refused write target names the command that writes there (task
// 6b22584f), so a target that is a command's argument does not read as the
// line's redirect. A redirect's target names no command: the shell writes
// there. These commands are classified only; none of them execute.

function refusal(command: string, cwd: string | null = "/tmp") {
  const result = evaluateProposedAction(
    { kind: "shell", command },
    cwd === null ? {} : { cwd },
  );
  if (result.decision !== "deny")
    return { reason: "not denied", target: "not denied" };
  return {
    reason: result.reason.match(/^Reason: .*$/m)?.[0] ?? "no reason line",
    target: result.reason.match(/^Bash target: .*$/m)?.[0] ?? "no target line",
  };
}

// The Reason of each refusal kind, read from a redirect-only line: the
// writer must not change which refusal a line gets.
const reasons = {
  nonLiteral: refusal("x=$(cat f); echo hi > $x").reason,
  changedCwd: refusal('cd "$(cat d)"; echo hi > rel').reason,
  namedCwd: refusal("$CMD; echo hi > rel").reason,
  missingCwd: refusal("echo hi > rel/.isomux/x", null).reason,
  environment: refusal("echo hi > ~/.config/environment.d/x").reason,
};

/** `name` as a word, to find in the target line without the target text. */
const word = (name: string) => new RegExp(`(?<![\\w./-])${name}(?![\\w.-])`);

type Row = {
  name: string;
  command: string;
  cwd?: string | null;
  reason: keyof typeof reasons;
  target: string;
  writer: string;
};

const writes: Row[] = [
  {
    name: "the task's line: script's typescript is a variable",
    command:
      'full=$(git rev-parse HEAD); systemd-run --user --unit=X bash -c "script $full > /tmp/log.out 2>&1"',
    reason: "nonLiteral",
    target: "$full",
    writer: "script",
  },
  {
    name: "a write command's operand",
    command: "x=$(cat f); tee $x < /dev/null",
    reason: "nonLiteral",
    target: "$x",
    writer: "tee",
  },
  {
    name: "a copy into a directory, with the command named by its path",
    command: "x=$(cat f); /usr/bin/cp a $x",
    reason: "nonLiteral",
    target: "$x/a",
    writer: "cp",
  },
  {
    name: "dd of=",
    command: "x=$(cat f); dd if=/dev/zero of=$x count=1",
    reason: "nonLiteral",
    target: "$x",
    writer: "dd",
  },
  {
    name: "a wrapper's output option",
    command: "x=$(cat f); strace -o $x ls",
    reason: "nonLiteral",
    target: "$x",
    writer: "strace",
  },
  {
    name: "a find file action",
    command: "x=$(cat f); find /tmp -fprint $x",
    reason: "nonLiteral",
    target: "$x",
    writer: "find",
  },
  // One row per other refusal in checkTarget and checkExpansion.
  {
    name: "a command substitution in the target",
    command: 'tee "$(cat f)" < /dev/null',
    reason: "nonLiteral",
    // The substitution is named as written (task 071e809f).
    target: '"$(cat f)"',
    writer: "tee",
  },
  {
    name: "braces past the expansion cap",
    command:
      "a=x; tee /tmp/{a,{b,c}}{d,e}{f,g}{h,i}{j,k}{l,m}{n,o}{p,q}{r,s}{t,u}{v,w}{x,y}{z,1}{2,3}{4,5}$a < /dev/null",
    reason: "nonLiteral",
    target: "{4,5}$a",
    writer: "tee",
  },
  {
    name: "an expansion that may name .isomux",
    command: 'tee "/tmp/${a:-w}/.isomux/y" < /dev/null',
    reason: "nonLiteral",
    target: "/tmp/${a:-w}/.isomux/y",
    writer: "tee",
  },
  {
    name: "a glob that may match a dot segment",
    command: "tee /tmp/.*/y < /dev/null",
    reason: "nonLiteral",
    target: "/tmp/.*/y",
    writer: "tee",
  },
  // A pattern that may name a file systemd reads: the target is the only
  // word that says what to change (task 7db17d4a).
  {
    name: "a copy by a pattern into a directory systemd reads",
    command: "cp /tmp/s/$f.* ~/.config/",
    reason: "environment",
    target: "~/.config/</tmp/s/$f.*>",
    writer: "cp",
  },
  {
    name: "a pattern as the target itself",
    command: "tee ~/.config/systemd/user.con? < /dev/null",
    reason: "environment",
    target: "~/.config/systemd/user.con?",
    writer: "tee",
  },
  {
    name: "script's default typescript after an unknown cd",
    command: 'cd "$(cat d)"; script',
    reason: "changedCwd",
    target: "typescript",
    writer: "script",
  },
  {
    name: "a sed w file after an unknown cd",
    command: 'cd "$(cat d)"; sed "w out" /tmp/in',
    reason: "changedCwd",
    target: "out",
    writer: "sed",
  },
  {
    name: "an rsync backup directory below an unknown destination",
    command: 'x=$(cat f); rsync -a --backup-dir=bak a "$x/"',
    reason: "changedCwd",
    target: "bak",
    writer: "rsync",
  },
  {
    name: "a relative operand after a command named by a variable",
    command: "$CMD; touch rel",
    reason: "namedCwd",
    target: "rel",
    writer: "touch",
  },
  {
    name: "a relative operand with no agent cwd",
    command: "touch rel/.isomux/x",
    cwd: null,
    reason: "missingCwd",
    target: "rel/.isomux/x",
    writer: "touch",
  },
];

// The same commands write elsewhere on these lines; the refused target is
// the redirect's.
const redirects: Row[] = [
  {
    name: "a redirect to a variable",
    command: "x=$(cat f); tee /tmp/y > $x",
    reason: "nonLiteral",
    target: "$x",
    writer: "tee",
  },
  {
    name: "a relative redirect after an unknown cd",
    command: 'cd "$(cat d)"; tee /tmp/y > rel',
    reason: "changedCwd",
    target: "rel",
    writer: "tee",
  },
];

describe("refused write target names its writer", () => {
  it("the reference reasons are all different refusals", () => {
    const all = Object.values(reasons);
    expect(new Set(all).size).toBe(all.length);
    for (const reason of Object.values(reasons))
      expect(reason).toStartWith("Reason: ");
  });

  for (const row of writes)
    it(`names the command: ${row.name}`, () => {
      const { reason, target } = refusal(row.command, row.cwd);
      expect(reason).toBe(reasons[row.reason]);
      expect(target).toContain(row.target);
      expect(target.replace(row.target, "")).toMatch(word(row.writer));
    });

  for (const row of redirects)
    it(`names no command: ${row.name}`, () => {
      const { reason, target } = refusal(row.command, row.cwd);
      expect(reason).toBe(reasons[row.reason]);
      expect(target).toContain(row.target);
      expect(target.replace(row.target, "")).not.toMatch(word(row.writer));
    });
});
