// The safety hook reads every shell command an agent runs, so a regex in it
// that backtracks exponentially on crafted text stalls the hook (task
// 0c5817c2, CodeQL js/redos). Each long command here must get the verdict
// its short form gets, and fast. JSC gives up a pathological match after
// about a second and treats it as no match, so a slow regex shows as time,
// not as a hang.

import { describe, expect, it } from "bun:test";
import { stripHeredocBodies } from "./safety-policy-scan.ts";
import { evaluateProposedAction } from "./safety-policy.ts";

// These commands are classified only; none of them execute.
const context = { cwd: "/tmp/safety-redos", shellHome: "/home/probe" };

function decide(command: string): string {
  return evaluateProposedAction({ kind: "shell", command }, context).decision;
}

// A path with many empty segments: "//////x/usr/bin/ls" names /x/usr/bin/ls.
const slashes = (n: number) => "/".repeat(n);

// A write to a glob in this folder: start, then repeat to 30,000 characters.
const bracketed = (start: string, repeat = start): string =>
  `touch ./${start}${repeat.repeat(30_000 / repeat.length)}x`;

// A call that gives its function one argument with this many names of
// variables that the line sets, and a part that no word of names has.
const named = (count: number, argument: (names: string) => string): string => {
  const names = Array.from({ length: count }, (_, i) => `first_name_${i}`);
  const sets = names.map((name) => `${name}=v; `).join("");
  const text = names.map((name) => `$${name}`).join("/");
  return `${sets}say() { echo "$1"; }; say ${argument(text)}`;
};

describe("the safety hook on crafted command text", () => {
  it.each([
    // An absolute command path that names neither rm nor git.
    [
      "a long path to another command",
      "/x/usr/bin/ls -la",
      `${slashes(30)}x/usr/bin/ls -la`,
    ],
    // An absolute git path: rm's pattern must fail fast before git's matches.
    [
      "a long path to git",
      "/x/usr/bin/git reset --hard",
      `${slashes(30)}x/usr/bin/git reset --hard`,
    ],
    // A command name of variables whose names end in a digit, then a
    // character no plain name has.
    ["a command name of many variables", "$A0$A0`", `${"$A0".repeat(30)}\``],
    // A long name before a character that is not a [ (task ebeef692).
    [
      "a long word read for array subscripts",
      "echo a-[1]",
      `echo ${"a".repeat(100_000)}-[1]`,
    ],
    // Brackets of a glob: many possible ends, or many brackets (task
    // 813e0ab1).
    ["a glob of many brackets", "touch ./[!]]x", bracketed("[!]]")],
    ["a bracket with many ends", "touch ./[!a]]x", bracketed("[!a", "]")],
    ["many brackets after a star", "touch ./*[!a]x", bracketed("*", "[!a]")],
    ["many stars and brackets", "touch ./*[!a]*x", bracketed("", "*[!a]")],
    ["a bracket with no end", "touch ./*[[x", bracketed("*", "[")],
    [
      "a bracket of classes with no end",
      "touch ./*[![.x]",
      `touch ./*[!${"[.".repeat(50_000)}x]`,
    ],
    // Each may start a test (task 704de0c3).
    ["many [[ words", "echo [[ [[", `echo ${"[[ ".repeat(3000)}`],
    ["many tests bash refuses", "! [[ a b", "! [[ a b ".repeat(1000)],
    // Each heredoc's body is taken out of the text (task d7ba5663).
    [
      "many heredocs closed on one line",
      "echo $(cat <<E)\nE\n",
      `echo ${"$(cat <<E)".repeat(500)}\n${"E\n".repeat(500)}`,
    ],
    ["many heredocs with no body", "cat <<E", `cat ${"<<E ".repeat(1000)}`],
    [
      "many heredocs before a string with no end",
      'cat <<E; echo "a',
      `cat ${"<<E ".repeat(1000)}; echo "${"a\n".repeat(10_000)}`,
    ],
    [
      "many heredocs in the substitutions of one body",
      "cat <<E\n$(cat <<F)\nF\nE",
      `cat <<E\n${"$(cat <<F)\nF\n".repeat(500)}E`,
    ],
    [
      "a long body of joined lines",
      "cat <<E\na\\\nE\nE",
      `cat <<E\n${"a\\\n".repeat(20_000)}E\nE`,
    ],
    // JSC is slow on the first runaway match of a regex only, so with the
    // old regex just the first of these two rows that runs is red (task
    // 27565b88).
    [
      "a quoted word of many variables",
      named(1, (names) => `"${names} $(date)"`),
      named(30, (names) => `"${names} $(date)"`),
    ],
    [
      "a bare word of many variables",
      named(1, (names) => `${names}/$(date)`),
      named(30, (names) => `${names}/$(date)`),
    ],
  ])(
    "%s gets its short form's verdict, fast",
    (_, short, long) => {
      const expected = decide(short);
      const started = performance.now();
      const verdict = decide(long);
      const elapsed = performance.now() - started;
      expect(verdict).toBe(expected);
      expect(elapsed).toBeLessThan(1000);
    },
    // Room for the slow regex to finish, so a regression reads as the time
    // assertion above, not as a test timeout.
    30_000,
  );

  // The scan alone: the rest of a decision takes far longer, and would hide a
  // scan that starts again after each body (task d7ba5663).
  it("takes out many bodies in one scan", () => {
    const heredoc = `cat <<E; echo "a\nb"\nit's\nE\n`;
    const expected = stripHeredocBodies(heredoc).repeat(3000);
    const started = performance.now();
    const stripped = stripHeredocBodies(heredoc.repeat(3000));
    const elapsed = performance.now() - started;
    expect(stripped === expected).toBe(true);
    expect(elapsed).toBeLessThan(1000);
  }, 30_000);

  it("still reads an absolute rm or git path as rm or git", () => {
    expect(decide(`${slashes(30)}x/bin/rm -rf /home/probe`)).toBe("deny");
    expect(decide("/usr/local/sbin/git reset --hard")).toBe("deny");
    expect(decide("/usr/local/sbin/git status")).toBe("allow");
  });
});
