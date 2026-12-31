// A list NAME=( ... ) written over several lines (task f745d58c): each line
// of it gives the name its values, and a list the line runs is one command.
// These commands are classified only; none of them execute.

import { describe, expect, it } from "bun:test";
import { evaluateProposedAction } from "./safety-policy.ts";

// The state root is below /tmp in a test run, so a safe folder is below
// /tmp/t-x: nothing protected is in it or above it.
const decide = (command: string) =>
  evaluateProposedAction({ kind: "shell", command }, { cwd: "/tmp/t-x" });

// The reason paragraph of a denial, without the echoed command or target.
function reason(command: string): string {
  const result = decide(command);
  if (result.decision !== "deny") throw new Error(`not denied: ${command}`);
  return result.reason.split("\n\n")[1];
}
const allows = (command: string) =>
  expect(decide(command).decision).toBe("allow");

const stateRoot = reason("touch ~/.isomux/x");
const homeDelete = reason("rm -rf ~");
const listDelete = reason('a=(-rf ~); rm "${a[@]}"');
const forcePush = reason("git push --force");
const unknownTarget = reason('read X; touch "/$X/x"');

describe("the values of a list over several lines", () => {
  it.each([
    "a=(\n~/.isomux\n); touch ${a[0]}/nm",
    "a=(x\n~/.isomux); touch ${a[1]}/nm",
    "a+=(\n~/.isomux\n); touch ${a[0]}/nm",
    "declare -a a=(\n~/.isomux\n); touch ${a[0]}/nm",
    "declare -A a=(\n[k]=~/.isomux\n); touch ${a[k]}/nm",
    'a=(\n~/.isomux/a\n~/.isomux/b\n)\nrm -f "${a[@]}"',
    'a=(\n/tmp/t-x/a\n/tmp/t-x/b\n~/.isomux/b\n)\nrm -f "${a[@]}"',
    'a=(\n~/.isomux\n)\nfor f in "${a[@]}"; do touch $f/x; done',
    // Lines that give no value, before the one that counts.
    "a=(\n\n# a comment with a )\nx # and it's one\n\n~/.isomux\n); touch ${a[1]}/nm",
    "a=(\nx \\\n~/.isomux\n); touch ${a[1]}/nm",
    // An element runs a command, or gives another name its value.
    "a=(\nx\n$(b=~/.isomux; touch $b/x)\n)",
    "a=(\nx\n${d:=~/.isomux}\n); touch $d/x",
    // The line is in a payload, a substitution or a function.
    "bash -c 'a=(\n~/.isomux\n); touch ${a[0]}/nm'",
    "echo $(a=(\n~/.isomux\n); touch ${a[0]}/nm)",
    "f() { a=(\n~/.isomux\n); touch ${a[0]}/nm; }; f",
  ])("reach a write: %p", (command) => {
    expect(reason(command)).toBe(stateRoot);
  });

  it("reach the options and operands of rm", () => {
    expect(reason('a=(\n-rf\n~\n); rm "${a[@]}"')).toBe(listDelete);
  });

  it.each([
    'a=(\n/tmp/t-x/a\n/tmp/t-x/b\n)\ntouch "${a[@]}"',
    'a=(\n--bail\n# a comment\n--timeout\n5000\n)\nbun test "${a[@]}"',
    'a=(\nserver/a.ts\nserver/b.ts\n)\ngit add "${a[@]}"; rm "${a[@]}"',
    // The first element is no command, and the others are not its operands.
    'a=(\n~/.isomux/logs/a\n)\ncat "${a[@]}"',
    'a=(\n~/.isomux/logs/a\n~/.isomux/logs/b\n)\ncat "${a[@]}"',
    'T=$(mktemp -d); a=(\n"$T/a"\n"$T/b"\n)\nls "${a[@]}"',
    'a=(\n"$1"\n"$2"\n)\necho "${a[@]}"',
    // What follows the ) is no element.
    "a=(\n/tmp/t-x/a\n)\ncat ~/.isomux/logs/a\ntouch ${a[0]}",
  ])("allows %p", (command) => allows(command));
});

// The elements are the words of one command only where the list is run.
describe("a list over several lines that is run", () => {
  const COPY = "rsync -a\nsrc\n~/.isomux/x";
  it.each([
    `a=(\n${COPY}\n); "\${a[@]}"`,
    `a=(\n${COPY}\n); \${a[@]}`,
    `a=(\n${COPY}\n); \${a[*]}`,
    `a=(\n${COPY}\n); timeout 5 "\${a[@]}"`,
    `a=(\n${COPY}\n); sudo "\${a[@]}"`,
    `a=(\n${COPY}\n); exec "\${a[@]}"`,
    `a=(\n${COPY}\n); find . -maxdepth 0 -exec "\${a[@]}" \\;`,
    `a=(\n${COPY}\n); if true; then "\${a[@]}"; fi`,
    `a=(\n${COPY}\n); eval "\${a[@]}"`,
    `a=(\n${COPY}\n); bash -c "\${a[*]}"`,
    `f() { local a=(\n${COPY}\n); "\${a[@]}"; }; f`,
  ])("is checked as one command: %p", (command) => {
    expect(reason(command)).toBe(stateRoot);
  });

  it("is checked by the command rules too", () => {
    expect(reason('a=(\ngit\npush\n--force\n); "${a[@]}"')).toBe(forcePush);
    expect(reason('a=(\nrm\n-rf\n~\n); "${a[@]}"')).toBe(homeDelete);
  });

  it.each([
    'a=(\nrsync -a\n~/.isomux/logs\n/tmp/t-x/b\n); "${a[@]}"',
    'a=(\nbun\ntest\n--bail\n); "${a[@]}" server/a.test.ts',
    // A value the check does not know, as in the command written directly.
    'a=(\nbun test\n"$X"\n); "${a[@]}"',
    'a=(\nssh host\n"$X"\n); "${a[@]}"',
    'a=(\ncurl -s\n-H "Authorization: Bearer $T"\n"$URL"\n); "${a[@]}"',
    'f() { local a=(\nbun test\n"$1"\n); "${a[@]}"; }; f b',
    // Another list is run, and this one is an argument of it.
    'c=(\ncat\n-n\n); a=(\n~/.isomux/logs/a\n~/.isomux/logs/b\n); "${c[@]}" "${a[@]}"',
  ])("allows %p", (command) => allows(command));
});

// The first element of a list the line runs is the command name, so it says
// whether the command may set a name. Bash writes each refused line's file
// into the state root.
describe("the command name in a list that is run", () => {
  const FROM_ROOT = "<<< ~/.isomux";
  it.each([
    'a=(curl -s "$URL"); "${a[@]}"',
    `trap 'rm -f "$t"' EXIT; a=(curl -s "$URL"); "\${a[@]}"`,
    'a=(bun "$Y"); a+=(-v "$Z"); "${a[@]}"; touch "/$X/x"',
  ])("sets no name when it is plain: %p", (command) => allows(command));

  it.each([
    // Bash splits a list without quotes at IFS.
    `IFS=-; a=(read-X "$Y"); \${a[@]} ${FROM_ROOT}; touch "/$X/x"`,
    `f() { local IFS=-; \${a[*]} ${FROM_ROOT}; }; a=(read-X "$Y"); f; touch "/$X/x"`,
    // The name of the list has a case attribute.
    `declare -l a; a=(READ x "$(echo q)"); "\${a[@]}" ${FROM_ROOT}; touch "/$x/x"`,
    `typeset -al a=(\nREAD x\n"$(echo q)"\n); "\${a[@]}" ${FROM_ROOT}; touch "/$x/x"`,
    `declare -{l,a} a; a=(READ x "$(echo q)"); "\${a[@]}" ${FROM_ROOT}; touch "/$x/x"`,
    // A payload changes the list, and quotes split its words.
    `a=(bun read X "$(echo q)"); trap 'uns""et a[0]' USR1; kill -USR1 $$; "\${a[@]}" ${FROM_ROOT}; touch "/$X/x"`,
    `ab=(bun read X "$(echo q)"); eval 'unset a""b[0]'; "\${ab[@]}" ${FROM_ROOT}; touch "/$X/x"`,
    // The payload may run the list of the line around it.
    `a=(read X); eval 'false && a=(bun "$Y"); "\${a[@]}"' ${FROM_ROOT}; touch "/$X/x"`,
    `a=(read X); eval 'false && a=(bun); "\${a[@]}" ${FROM_ROOT}; touch "/$X/x"'`,
    // Another word changes the list.
    `a=(bun read X "$(echo q)"); unset "a[0]"; "\${a[@]}" ${FROM_ROOT}; touch "/$X/x"`,
    `a=(bun read X "$(echo q)"); eval "unset a[0]"; "\${a[@]}" ${FROM_ROOT}; touch "/$X/x"`,
    // Braces hide the command that changes it, or its option.
    `a=(bun read X "$(echo q)"); uns{e..e}t a{,b}"[0]"; "\${a[@]}" ${FROM_ROOT}; touch "/$X/x"`,
    `a=(bun "$(echo X)"); printf {-v,a} read; "\${a[@]}" ${FROM_ROOT}; touch "/$X/x"`,
    `a=(bun read X "$(echo q)"); trap {'uns""et a[0]',USR1}; kill -USR1 $$; "\${a[@]}" ${FROM_ROOT}; touch "/$X/x"`,
    // The first element is no plain name, or not the first one bash runs.
    `a=(bun); a=(read X); "\${a[@]}" ${FROM_ROOT}; touch "/$X/x"`,
    `a=(bun); echo "$(a=(read X); "\${a[@]}" ${FROM_ROOT}; touch "/$X/x")"`,
    `a=(bun); a+=([0]=read X); "\${a[@]}" ${FROM_ROOT}; touch "/$X/x"`,
    `declare -A a=(y read x X); "\${a[@]}" ${FROM_ROOT}; touch "/$X/x"`,
    `a=(-p read X "$(echo q)"); command "\${a[@]}" ${FROM_ROOT}; touch "/$X/x"`,
    // Bash sets the list by itself, or a default does.
    `BASH_REMATCH=(bun "$Y"); [[ read =~ re(a)d ]]; "\${BASH_REMATCH[@]}" ${FROM_ROOT}; touch "/$a/x"`,
    `false && a=(bun); : "\${a[0]:=read}\${a[1]:=X}"; "\${a[@]}" ${FROM_ROOT}; touch "/$X/x"`,
  ])("may set any name: %p", (command) => {
    expect(reason(command)).toBe(unknownTarget);
  });
});
