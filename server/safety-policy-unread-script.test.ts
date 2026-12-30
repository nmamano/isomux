// A shell whose -c line is one variable the line gives no value (`bash -c "$D"
// _ split`): the words after it are arguments, and the script may run them as
// commands or not at all. A relative target of one is judged in the folder
// the shell starts in, as for a script file (task 03af12ae). It was refused
// because the script may change the folder first. These commands are
// classified only; none of them execute.

import { describe, expect, it } from "bun:test";
import { homedir } from "os";
import { evaluateProposedAction } from "./safety-policy.ts";

const home = homedir();
const PROJECT = "/tmp/project";
const stateFolder = `${home}/.isomux/apps`;

const decide = (command: string, cwd: string | undefined = PROJECT) =>
  evaluateProposedAction({ kind: "shell", command }, { cwd });

function allows(command: string, cwd?: string) {
  const result = decide(command, cwd);
  expect(result.decision === "deny" ? result.reason : "allow").toBe("allow");
}

// The paragraphs of a denial, without the echoed command.
function paragraphs(command: string, cwd?: string): string[] {
  const result = decide(command, cwd);
  if (result.decision !== "deny") throw new Error(`not denied: ${command}`);
  return result.reason.split("\n\n");
}
const reason = (command: string, cwd?: string) => paragraphs(command, cwd)[1];

/** The target a denial names. */
const target = (command: string, cwd?: string) =>
  paragraphs(command, cwd)
    .join("\n")
    .match(/^Bash target: (.*?)(?: \(written by `[^`]*`\))?$/m)?.[1];

describe("an argument of a script the check cannot read", () => {
  // The name of a program, or a write below the folder the shell starts in.
  it.each([
    "split",
    "split a",
    "csplit",
    "unzip",
    "install x",
    "ln x",
    "tee a",
    "cp a b",
    "rm x",
    "tar xf a",
    "sort -o x",
    "env -C sub tee a",
    // Lines: each is one argument.
    "'split a'",
    "'ls; tee a'",
    "'echo a > b'",
    "'[data-a] -> Marco'",
    "'POST .*'",
  ])(`bash -c "$D" _ %s is allowed`, (words) =>
    allows(`bash -c "$D" _ ${words}`),
  );

  it.each([
    'bash -c "${D}" _ tee a',
    "bash -c $D _ tee a",
    'bash -lc "$D" _ tee a',
    'zsh -c "$D" _ tee a',
    'fish -c "$D" tee a',
    'sudo bash -c "$D" _ tee a',
    'bash -c "$D" _ bash -c "$E" _ tee a',
    'cd sub; bash -c "$D" _ tee a',
    // A value the line shows, with no folder change in it.
    `D='"$@"'; bash -c "$D" _ tee a`,
    // The reported line.
    'run-it NAME 4 5G -- bash -c "$D" _ split >split.log 2>&1 &',
  ])("%s is allowed", (command) => allows(command));

  it.each(["tee a", "split", "'tee a'", "env -C x tee a", "'POST .*'"])(
    "%s is refused where the shell starts in the state folder",
    (words) =>
      expect(reason(`bash -c "$D" _ ${words}`, stateFolder)).toBe(
        reason("touch ~/.isomux/x"),
      ),
  );

  // In the home folder a glob can reach the state folder.
  it.each(["'POST .*'", "'GET .*/x'", "'prog *'", "unzip"])(
    "%s is refused where the shell starts in the home folder",
    (words) =>
      expect(decide(`bash -c "$D" _ ${words}`, home).decision).toBe("deny"),
  );

  // An unlisted program may write nothing: a plain word of it in a folder
  // the script may leave is no refusal.
  it.each(["prog ..", "'prog ..'", "tee /etc/systemd/system/x"])(
    "%s is allowed in the home folder",
    (words) => allows(`bash -c "$D" _ ${words}`, home),
  );
});

describe("an argument whose target is known stays refused", () => {
  it.each([
    "tee ~/.isomux/a",
    "rm -rf x",
    "git reset --hard",
    "kill -9 -1",
    "cat .env",
    "patch",
  ])("%s", (words) =>
    expect(reason(`bash -c "$D" _ ${words}`)).toBe(reason(words)),
  );

  it("rm -rf ~", () =>
    expect(decide('bash -c "$D" _ rm -rf ~').decision).toBe("deny"));
});

describe("an argument in a folder the line makes unknown stays refused", () => {
  // [command, the target its refusal names]
  it.each([
    ['cd "$X"; bash -c "$D" _ tee a', "a"],
    ['cd "$X"; bash -c "$D" _ split', "x*"],
    [`bash -c 'cd "$X"; bash -c "$D" _ tee a'`, "a"],
    ['env -C "$X" bash -c "$D" _ tee a', "a"],
    ['bash -c "$D" _ env -C "$X" tee a', "a"],
    // The line shows a part of the script.
    [`bash -c 'cd "$X"; "$@"' _ tee a`, "a"],
    ['bash -c "cd $D; ls" _ tee a', "a"],
    ['bash -c "$D x" _ tee a', "a"],
    ['bash -c "$D$E" _ tee a', "a"],
    ['bash -c "$D; \\"\\$@\\"" _ tee a', "a"],
    ["bash -c '$D && ls' _ tee a", "a"],
    [`bash -c '"$D"' _ tee a`, "a"],
    ["bash -c '$D' _ tee a", "a"],
    ['bash -s tee a <<< "$D"', "a"],
    // A value of the script is known, in full or in part.
    [`D='cd "$X"; "$@"'; bash -c "$D" _ tee a`, "a"],
    [`D='cd "$X"; "$@"'; bash -c "$D" _ split`, "x*"],
    [`D='cd "$X"; "$@"' bash -c 'bash -c "$D" _ tee a'`, "a"],
    ['D="cd $Y; \\"\\$@\\""; bash -c "$D" _ tee a', "a"],
    // The line shows text the script may hold, but not the script. After --
    // no other rule refuses the word.
    ['D="cd /$(cat f); \\"\\$@\\""; bash -c -- "$D" _ tee a', "a"],
    [`for D in ls 'cd /x; "$@"'; do bash -c -- "$D" _ tee a; done`, "a"],
    [`read D <<< 'cd /x; "$@"'; bash -c -- "$D" _ tee a`, "a"],
    ['bash -c -- "${D:-cd /x; \\"\\$@\\"}" _ tee a', "a"],
    [`D='xcd /x; "$@"'; bash -c -- "\${D#x}" _ tee a`, "a"],
    [`bash -c -- "$(echo 'cd /x; "$@"')" _ tee a`, "a"],
    [`fish -c "$(echo 'cd /x; $argv')" tee a`, "a"],
    // An argument is a folder command, or its line may move.
    ['bash -c "$D" _ cd tee a', "a"],
    ['bash -c "$D" _ pushd x tee a', "a"],
    [`bash -c "$D" _ 'cd "$X"; tee a'`, "a"],
    [`bash -c "$D" _ '$C; tee a'`, "a"],
    [`bash -c "$D" _ '$C x' tee a`, "a"],
    [`bash -c "$D" _ bash -c 'cd "$X"; "$@"' _ tee a`, "a"],
    // The target itself is not known.
    ['X=$(cat f); bash -c "$D" _ tee "$X"', "$X"],
    // The line names a protected folder: the script may move there.
    ['bash -c "$D" _ tee .isomux/a', ".isomux/a"],
    ['cat ~/.isomux/x; bash -c "$D" _ tee a', "a"],
    ['bash -c "$D" ~/.isomux tee a', "a"],
    ['cat ~/.config/environment.d/x; bash -c "$D" _ tee a', "a"],
  ])("%s", (command, named) => expect(target(command)).toBe(named));

  it("where the agent's own folder is not known", () => {
    const result = evaluateProposedAction(
      { kind: "shell", command: 'bash -c "$D" _ tee a' },
      {},
    );
    expect(result.decision).toBe("deny");
  });
});
