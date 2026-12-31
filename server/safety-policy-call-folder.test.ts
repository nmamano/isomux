// The arguments of a line's own function are read as lines, because the
// function may run them (eval "$1"). After a cd to a literal folder, a
// relative target in such a line is judged in each folder the line may be in,
// not refused as unknown (task 106e083e). These commands are classified only;
// none of them execute.

import { describe, expect, it } from "bun:test";
import { basename, dirname } from "path";
import { STATE_ROOT } from "./config.ts";
import { evaluateProposedAction } from "./safety-policy.ts";

const decide = (command: string, cwd: string | undefined = "/tmp/project") =>
  evaluateProposedAction({ kind: "shell", command }, { cwd });

function allows(command: string, cwd?: string) {
  const result = decide(command, cwd);
  expect(result.decision === "deny" ? result.reason : "allow").toBe("allow");
}

/** The paragraphs of a denial, without the echoed command. */
function paragraphs(command: string, cwd?: string): string[] {
  const result = decide(command, cwd);
  if (result.decision !== "deny") throw new Error(`not denied: ${command}`);
  return result.reason.split("\n\n");
}
const reason = (command: string, cwd?: string) => paragraphs(command, cwd)[1];
const target = (command: string) =>
  paragraphs(command)
    .join("\n")
    .match(/^Bash target: (.*)$/m)?.[1];

// A program the check does not list, so it may run the text it gets.
const UP = 'up(){ curl -s "$1"; }';
// The folder above the state root, and a file in the root as named from it.
const ABOVE = dirname(STATE_ROOT);
const BELOW = `${basename(STATE_ROOT)}/b`;

describe("a relative target after a cd to a literal folder", () => {
  const CALL =
    'up(){ curl -s --data-binary "@$1" "http://127.0.0.1:1/x?c=$2$3"; }; up a.png "Settings > Move office" "&pair=move"';
  it.each([
    `cd /tmp/t-x; ${CALL}`,
    `cd /tmp/t-x && sed -i s/a/b/ f; python3 -c "print(1)"; ${CALL}`,
    `cd ~/x; ${CALL}`,
    `cd /tmp/t-x; ls; cd -- "/tmp/t-y" && ${CALL}`,
    `${UP}; (cd /tmp/t-x && up "a > b")`,
  ])("%s is allowed", (command) => allows(command));

  // A plain word an unlisted program may write is no refusal, also where it
  // is the folder above the state root.
  it("allows a sentence with a folder in it", () =>
    allows(`cd ~/x; ${UP}; up "see .."`));
});

describe("a target the folder makes protected is refused", () => {
  const STATE = reason("touch ~/.isomux/x");
  const IN_STATE = `${UP}; up "x > ${BELOW}"`;
  it.each([
    ["the folder of a cd", `cd ${ABOVE}; ${IN_STATE}`, "/tmp/project"],
    [
      "the folder of the second cd",
      `cd /tmp/t-x; cd ${ABOVE}; ${IN_STATE}`,
      "/tmp/project",
    ],
    ["the folder of a cd that failed", `cd /tmp/t-x; ${IN_STATE}`, ABOVE],
    [
      "the state folder as the start",
      `cd /tmp/t-x; ${UP}; up "x > b"`,
      `${STATE_ROOT}/apps`,
    ],
  ])("%s", (_why, command, cwd) => expect(reason(command, cwd)).toBe(STATE));

  it.each([
    "cd ~/.isomux",
    "cd ~/.config/systemd/user",
    "cd /tmp/t-x; ls ~/.isomux",
  ])("%s, by the name of a protected folder", (move) =>
    expect(decide(`${move}; ${UP}; up "x > b"`).decision).toBe("deny"),
  );

  it("a protected target and a destructive argument, in any folder", () => {
    const line = (argument: string) => `cd /tmp/t-x; ${UP}; up "${argument}"`;
    expect(reason(line("x > ~/.isomux/b"))).toBe(STATE);
    expect(reason(line("a; git reset --hard"))).toBe(
      reason("git reset --hard"),
    );
  });
});

describe("a target in a folder the line makes unknown stays refused", () => {
  const CALL = `${UP}; up "x > b"`;
  it.each([
    // A move that is not a cd to one literal folder.
    `cd "$X"; ${CALL}`,
    `cd "/tmp/$X"; ${CALL}`,
    `cd /tmp/t-x; cd "$X"; ${CALL}`,
    `cd sub; ${CALL}`,
    `cd; ${CALL}`,
    `cd -; ${CALL}`,
    `cd ~-; ${CALL}`,
    `cd /tmp/*/x; ${CALL}`,
    `cd /tmp/{a,b}; ${CALL}`,
    // zsh puts the second word in the place of the first in $PWD.
    `cd /tmp "$X"; ${CALL}`,
    `pushd /tmp; ${CALL}`,
    `cd /tmp/t-x; popd; ${CALL}`,
    `cd /tmp/t-x; . ./env.sh; ${CALL}`,
    `cd /tmp/t-x; $C /x; ${CALL}`,
    `cd /tmp/t-x; go(){ cd "$1"; }; go /x; ${CALL}`,
    `cd /tmp/t-x; up(){ env -C "$X" curl -s "$1"; }; up "x > b"`,
    `cd /tmp/t-x; PROMPT_COMMAND='cd "$X"'; ${CALL}`,
    // The argument itself moves.
    `cd /tmp/t-x; ${UP}; up 'cd "$X"; a > b'`,
    // The function runs its argument, or joins two to a cd.
    `cd /tmp/t-x; up(){ eval "$1"; }; up "x > b"`,
    `cd /tmp/t-x; up(){ "$@"; }; up "x > b"`,
    `cd /tmp/t-x; up(){ sh -c "$1"; }; up "x > b"`,
    `cd /tmp/t-x; up(){ su x -c "$1$2"; }; up c 'd "$X"; x > b'`,
    `cd /tmp/t-x; k(){ echo "$1$2" | tee s | sh; }; up(){ k "$1" "$2"; }; up c 'd "$X"; x > b'`,
    // The line of another shell.
    `bash -c 'cd /tmp/t-x; up(){ curl -s "$1"; }; up "x > b"'`,
  ])("%s", (command) => expect(target(command)).toBe("b"));

  it("where the agent's own folder is not known", () => {
    const result = evaluateProposedAction(
      { kind: "shell", command: `cd /tmp/t-x; ${CALL}` },
      {},
    );
    expect(result.decision).toBe("deny");
  });
});
