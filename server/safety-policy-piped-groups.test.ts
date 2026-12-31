// A { } group or an if that reads a pipe, or that coproc starts, runs in a
// child (task f745d58c): a cd in it holds to its end, and after it the shell
// is in the folder it had before. These commands are classified only; none
// of them execute.

import { describe, expect, it } from "bun:test";
import { STATE_ROOT } from "./config.ts";
import { evaluateProposedAction } from "./safety-policy.ts";

// The state root is below /tmp in a test run, so a safe folder is below
// /tmp/t-x: nothing protected is in it or above it.
const SAFE = "/tmp/t-x";
const decide = (command: string, cwd = SAFE) =>
  evaluateProposedAction({ kind: "shell", command }, { cwd });
const verdict = (command: string, cwd?: string) =>
  decide(command, cwd).decision;

// The reason paragraph of a denial, without the echoed command or target.
function reason(command: string, cwd?: string): string {
  const result = decide(command, cwd);
  if (result.decision !== "deny") throw new Error(`not denied: ${command}`);
  return result.reason.split("\n\n")[1];
}

const stateRoot = reason("touch ~/.isomux/x");
const secretSearch = reason("(cd ~/.isomux; rg x .)");

describe("a cd in a group that reads a pipe", () => {
  it.each([
    "echo a | { cd ~/.isomux; touch x; }",
    "cat f | { cd ~/.isomux && rm -f x; }",
    "echo a | { cd ~/.isomux; cat > x; }",
    "tar cf - . | { cd ~/.isomux; tar xf -; }",
    "echo a |& { cd ~/.isomux; touch x; }",
    "echo a | cat | { cd ~/.isomux; touch x; }",
    "echo a | { cd ~/.isomux; touch x; } | cat",
    "true && echo a | { cd ~/.isomux; touch x; }",
    // What stands between the | and the {, or after the {.
    "echo a |\n{ cd ~/.isomux; touch x; }",
    "echo a | # a comment\n{ cd ~/.isomux; touch x; }",
    "echo a | {\ncd ~/.isomux\ntouch x\n}",
    // A group in the group.
    "echo a | { { cd ~/.isomux; touch x; }; }",
    "echo a | { { cd ~/.isomux; }; touch x; }",
    "echo a | { { cd ~/.isomux; } && touch x; }",
    "echo a | { echo b | { cd ~/.isomux; touch x; }; }",
    "echo a | { if true; then cd ~/.isomux; fi; touch x; }",
    "echo a | { if true; then { cd ~/.isomux; } fi; touch x; }",
    "echo a | { echo }; cd ~/.isomux; touch x; }",
    'echo a | { "}"; cd ~/.isomux; touch x; }',
    // An if after the pipe.
    "echo a | if cd ~/.isomux; then touch x; fi",
    "echo a | if true; then cd ~/.isomux; touch x; fi",
    "echo a | if true; then :; else cd ~/.isomux; touch x; fi",
    "echo a | if true; then if true; then cd ~/.isomux; fi; touch x; fi",
    // The line is in a payload or a substitution.
    "bash -c 'echo a | { cd ~/.isomux; touch x; }'",
    "echo $(echo a | { cd ~/.isomux; touch x; })",
    "(echo a | { cd ~/.isomux; touch x; })",
  ])("holds for the rest of it: %p", (command) => {
    expect(reason(command)).toBe(stateRoot);
  });

  it("holds for a read rule", () => {
    expect(reason("echo a | { cd ~/.isomux; rg x .; }")).toBe(secretSearch);
  });

  // rg reads the pipe there, not the folder.
  it("leaves the pipe to the first command of the group", () => {
    expect(verdict("rg x", STATE_ROOT)).toBe("deny");
    expect(verdict("echo a | { rg x; }", STATE_ROOT)).toBe("allow");
  });

  // The check may know the folder here or not, so only the verdict counts.
  it.each([
    "echo a | {(cd ~/.isomux; touch x)}",
    "coproc { cd ~/.isomux; touch x; }",
    "coproc N { cd ~/.isomux; touch x; }",
    "coproc if cd ~/.isomux; then touch x; fi",
    "echo a | coproc { cd ~/.isomux; touch x; }",
    "while :; do echo a | { cd ~/.isomux; touch x; }; done",
    "echo a | { cd ~/.isomux; for f in 1 2; do touch $f; done; }",
    "echo a | { cd ~/.isomux; case $1 in a) touch x;; esac; }",
    "echo a | { case $1 in '}') cd ~/.isomux;; esac; touch x; }",
    "echo a | { case $1 in }) cd ~/.isomux;; esac; touch x; }",
    "echo a | { for ((;;)) { :; }; cd ~/.isomux; touch x; }",
    "echo a | { f() { cd ~/.isomux; }; f; touch x; }",
    "echo a | { function f { cd ~/.isomux; }; f; touch x; }",
    // A function the check does not follow, defined outside of the group,
    // moves the shell after the cd that the check reads.
    `f(){ cd ~/.isomux; }; echo a | { cd ${SAFE} && f && touch x; }`,
    `for i in 1 2; do f(){ cd ~/.isomux; }; echo a | { cd ${SAFE} && f && touch x; }; done`,
    // The loop runs the group again after the later cd.
    `for i in 1 2; do echo a | { cd ${SAFE}/b && touch x; }; cd ~/.isomux; done`,
    // After a | bash runs time as a program: the } ends the outer group.
    "{ echo a | time { cd ~/.isomux; ls; }; touch x",
    "{ echo a | time -p { cd ~/.isomux; ls; }; touch x",
    "echo a | time { cd ~/.isomux; touch x; }",
  ])("is refused: %p", (command) => {
    expect(verdict(command)).toBe("deny");
  });

  // A program named cd moves only itself.
  it("does not count in a program that a coproc runs", () => {
    const group = `{ env cd ${SAFE} && touch x; }`;
    expect(reason(`coproc ${group}`, STATE_ROOT)).toBe(stateRoot);
  });

  it.each([
    `echo a | { cd ${SAFE}/b; tee x; }`,
    "echo a | { cd ~/.isomux; ls; }",
    "echo a | { cd ~/.isomux/logs; tail a; } > out",
    "echo a | {\ncd ~/.isomux/logs\nls\n}\ntouch x",
    "coproc { cd ~/.isomux/logs; tail -f a; }; touch x",
    // A loop with a relative write, after the cd or before it.
    `echo a | { cd ${SAFE}/b; for f in 1 2; do touch $f; done; }`,
    `echo a | { read x; for f in 1 2; do echo $f; done; cd ${SAFE}/b; touch y; }`,
    `echo a | if [ -d ${SAFE}/b ]; then cd ${SAFE}/b; tee x; fi`,
  ])("allows %p", (command) => {
    expect(verdict(command)).toBe("allow");
  });
});

describe("the folder after a group that reads a pipe", () => {
  const GROUPS = [
    "echo a | { cd §; ls; }",
    "echo a | { cd § && ls; }",
    "echo a | { { cd §; ls; } }",
    "echo a | { if true; then cd §; ls; fi }",
    "echo a | { if true; then { cd §; ls; } fi; }",
    "echo a | { echo b | { cd §; ls; }; ls; }",
    "echo a | { cd §; ls; } 2>&1",
    "echo a | if cd §; then ls; fi",
  ];
  const at = (group: string, folder: string) => group.replace("§", folder);

  it.each(GROUPS)("is the one before %p", (group) => {
    expect(verdict(`${at(group, "~/.isomux/logs")}; touch x`)).toBe("allow");
    for (const joint of [";", " &&", "\n"])
      expect(reason(`${at(group, SAFE)}${joint} touch x`, STATE_ROOT)).toBe(
        stateRoot,
      );
  });

  it("is used for a redirect of the group", () => {
    const group = `echo a | { cd ${SAFE}; ls; } > x`;
    expect(verdict(group)).toBe("allow");
    expect(reason(group, STATE_ROOT)).toBe(stateRoot);
  });
});

// Past the nesting that the check follows, the folder is unknown.
it("refuses a relative write in very deep groups", () => {
  const depth = 500;
  const line = `${"echo a | { ".repeat(depth)}cd ~/.isomux; touch x${"; }".repeat(depth)}`;
  expect(verdict(line)).toBe("deny");
});
