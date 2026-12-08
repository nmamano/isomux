// A payload bash runs (eval, trap, a shell's script, source of stdin) is
// checked with the values the line set before it (task 316b1027): bash puts
// those values in when it runs the payload. A value the hook does not know
// passes, as everywhere else. Each refused row was checked in bash 5.2.21
// with `echo RAN` in place of the payload. These commands are classified
// only; none of them execute.

import { describe, expect, it } from "bun:test";
import { homedir } from "os";
import { evaluateProposedAction } from "./safety-policy.ts";

function decide(command: string) {
  return evaluateProposedAction({ kind: "shell", command }, { cwd: homedir() });
}

// The reason paragraph of a denial, without the echoed command or target.
function reason(command: string): string {
  const result = decide(command);
  if (result.decision !== "deny") throw new Error(`not denied: ${command}`);
  return result.reason.split("\n\n")[1];
}

const RESET = "git reset --hard";
const SECRET = "cat .env";

// [command, the payload alone (its reason is expected), a twin that runs a
// harmless payload in the same shape]
type Row = [string, string, string];

function check(rows: Row[]) {
  it.each(rows)("denies %p as its payload %p", (command, payload, twin) => {
    expect(reason(command)).toBe(reason(payload));
    expect(decide(twin).decision).toBe("allow");
  });
}

describe("eval and trap read the values the line set", () => {
  check([
    // The task's lines.
    [
      String.raw`C=git; eval "\$C reset --hard"`,
      RESET,
      String.raw`C=git; eval "\$C status"`,
    ],
    [
      String.raw`S=--hard; eval "git reset \$S"`,
      RESET,
      String.raw`S=--short; eval "git status \$S"`,
    ],
    [
      String.raw`F=.env; eval "cat \$F"`,
      SECRET,
      String.raw`F=x.txt; eval "cat \$F"`,
    ],
    [`C=git; eval '$C reset --hard'`, RESET, `C=git; eval '$C status'`],
    [
      String.raw`S=--hard; trap "git reset \$S" EXIT`,
      RESET,
      String.raw`S=--short; trap "git status \$S" EXIT`,
    ],
    // eval with unquoted words joins them.
    [
      String.raw`C=git; eval \$C reset --hard`,
      RESET,
      String.raw`C=git; eval \$C status`,
    ],
    // A value set after the trap is there when the trap runs.
    [
      `trap '$C reset --hard' EXIT; C=git`,
      RESET,
      `trap '$C status' EXIT; C=git`,
    ],
    // A payload of a payload sees the values too.
    [
      String.raw`C=git; eval 'eval "\$C reset --hard"'`,
      RESET,
      String.raw`C=git; eval 'eval "\$C status"'`,
    ],
    // A value built from another value.
    [
      `A=git; C="$A"; eval '$C reset --hard'`,
      RESET,
      `A=git; C="$A"; eval '$C status'`,
    ],
    // A mapfile -C callback runs in this shell.
    [
      `C=git; mapfile -C '$C reset --hard' -c 1 a <<< x`,
      RESET,
      `C=git; mapfile -C '$C status' -c 1 a <<< x`,
    ],
    // A prompt value and PROMPT_COMMAND run in this shell.
    [
      `F=.env; PS4='$(cat $F)'; set -x; true`,
      SECRET,
      `F=x.txt; PS4='$(cat $F)'; set -x; true`,
    ],
    [
      `F=.env; PROMPT_COMMAND='cat $F'`,
      SECRET,
      `F=x.txt; PROMPT_COMMAND='cat $F'`,
    ],
    // Each value a name gets on the line counts.
    [
      `C=echo; C=git; eval '$C reset --hard'`,
      RESET,
      `C=echo; C=git; eval '$C status'`,
    ],
  ]);
});

describe("a child shell reads the names it is given", () => {
  check([
    [
      `export C=git; bash -c '$C reset --hard'`,
      RESET,
      `export C=git; bash -c '$C status'`,
    ],
    [`C=git bash -c '$C reset --hard'`, RESET, `C=git bash -c '$C status'`],
    [`export F=.env; sh -c 'cat $F'`, SECRET, `export F=x.txt; sh -c 'cat $F'`],
    // F is not exported, so the child shell reads cat .env. In this shell
    // eval reads cat .envx.
    [`F=x; bash -c 'cat .env$F'`, SECRET, `F=x; eval 'cat .env$F'`],
  ]);
});

describe("piped text keeps the values of its references", () => {
  check([
    // The task's line: bash reads ": ${a:-$(git reset --hard)}".
    [
      String.raw`d='$'; echo ": \${a:-$d(git reset --hard)}" | bash`,
      RESET,
      String.raw`d='$'; echo ": \${a:-$d(git status)}" | bash`,
    ],
    [
      `C='git reset --hard'; echo "$C" | bash`,
      RESET,
      `C='git status'; echo "$C" | bash`,
    ],
    [
      `C='git reset --hard'; echo $C | bash`,
      RESET,
      `C='git status'; echo $C | bash`,
    ],
    [
      `C=git; echo "$C reset --hard" | sh`,
      RESET,
      `C=git; echo "$C status" | sh`,
    ],
    [
      `C='git reset --hard'; cat <<< "$C" | bash`,
      RESET,
      `C='git status'; cat <<< "$C" | bash`,
    ],
    [`F=.env; echo "cat $F" | bash`, SECRET, `F=x.txt; echo "cat $F" | bash`],
    // echo joins its words: a reference in a later word, quoted or not.
    [
      String.raw`d='$'; echo : "\${a:-$d(git reset --hard)}" | bash`,
      RESET,
      String.raw`d='$'; echo : "\${a:-$d(git status)}" | bash`,
    ],
    [
      String.raw`d='$'; echo : \${a:-$d(git reset --hard)} | bash`,
      RESET,
      String.raw`d='$'; echo : \${a:-$d(git status)} | bash`,
    ],
    [
      String.raw`d='$'; cat <<< ": \${a:-$d(git reset --hard)}" | bash`,
      RESET,
      String.raw`d='$'; cat <<< ": \${a:-$d(git status)}" | bash`,
    ],
  ]);
});

describe("source and a shell read a script from stdin", () => {
  check([
    // The task's lines.
    [
      `source /dev/stdin <<< "${RESET}"`,
      RESET,
      `source /dev/stdin <<< "echo hi"`,
    ],
    [`. /dev/stdin <<< "${RESET}"`, RESET, `. /dev/stdin <<< "echo hi"`],
    [
      `source /dev/fd/0 <<< "${RESET}"`,
      RESET,
      `source /dev/fd/0 <<< "echo hi"`,
    ],
    [
      `source /proc/self/fd/0 <<< "${RESET}"`,
      RESET,
      `source /proc/self/fd/0 <<< "echo hi"`,
    ],
    [`source <(echo "${RESET}")`, RESET, `source <(echo "echo hi")`],
    // The same path in other shapes.
    [
      `source /proc/$$/fd/0 <<< "${RESET}"`,
      RESET,
      `source /proc/$$/fd/0 <<< "echo hi"`,
    ],
    [`. -- /dev/stdin <<< "${RESET}"`, RESET, `. -- /dev/stdin <<< "echo hi"`],
    [
      `source /dev/fd/3 3<<< "${RESET}"`,
      RESET,
      `source /dev/fd/3 3<<< "echo hi"`,
    ],
    [
      `source /dev/stdin <<X\n${RESET}\nX`,
      RESET,
      `source /dev/stdin <<X\necho hi\nX`,
    ],
    [
      `echo "${RESET}" | source /dev/stdin`,
      RESET,
      `echo "echo hi" | source /dev/stdin`,
    ],
    [`echo "${RESET}" | . /dev/stdin`, RESET, `echo "echo hi" | . /dev/stdin`],
    [`. <(cat <<< "${RESET}")`, RESET, `. <(cat <<< "echo hi")`],
    [`bash /dev/stdin <<< "${RESET}"`, RESET, `bash /dev/stdin <<< "echo hi"`],
    [`sh /dev/fd/0 <<< "${RESET}"`, RESET, `sh /dev/fd/0 <<< "echo hi"`],
    [
      `bash -- /dev/stdin <<< "${RESET}"`,
      RESET,
      `bash -- /dev/stdin <<< "echo hi"`,
    ],
    [
      `echo "${RESET}" | bash /dev/stdin`,
      RESET,
      `echo "echo hi" | bash /dev/stdin`,
    ],
    [`bash <(echo "${RESET}")`, RESET, `bash <(echo "echo hi")`],
    // With the values the line set.
    [
      String.raw`F=.env; source /dev/stdin <<< "cat \$F"`,
      SECRET,
      String.raw`F=x.txt; source /dev/stdin <<< "cat \$F"`,
    ],
    [
      `F=.env; source /dev/stdin <<< "cat $F"`,
      SECRET,
      `F=x.txt; source /dev/stdin <<< "cat $F"`,
    ],
    [
      `C='${RESET}'; source <(echo "$C")`,
      RESET,
      `C='echo hi'; source <(echo "$C")`,
    ],
    [
      `C='${RESET}'; bash <(echo "$C")`,
      RESET,
      `C='echo hi'; bash <(echo "$C")`,
    ],
    // The text the substitution writes, with the values put in.
    [
      String.raw`d='$'; source <(echo ": \${a:-$d(git reset --hard)}")`,
      RESET,
      String.raw`d='$'; source <(echo ": \${a:-$d(git status)}")`,
    ],
    [
      String.raw`d='$'; bash <(echo ": \${a:-$d(git reset --hard)}")`,
      RESET,
      String.raw`d='$'; bash <(echo ": \${a:-$d(git status)}")`,
    ],
  ]);
});

describe("stays allowed", () => {
  it.each([
    // A value the hook does not know passes (Nil's ruling on task 00553c4f).
    String.raw`C=$(x); eval "\$C reset --hard"`,
    `read -r C < f; eval '$C reset --hard'`,
    // A name the line does not set.
    `bash -c '$C reset --hard'`,
    `C=git; bash -c '$C status'`,
    // A value is data to the payload when the payload only prints it.
    `M='${RESET}'; eval 'echo "$M"'`,
    String.raw`M='${RESET}'; eval "echo \"\$M\""`,
    `A='git reset'; M="$A --hard"; eval 'echo "$M"'`,
    `F=.env; eval 'echo "$F"'`,
    `F=.env; trap 'rm -f "$T"' EXIT; T=/tmp/x`,
    // A script file reads stdin as data.
    `bash script.sh <<< "${RESET}"`,
    `echo "${RESET}" | bash ./script.sh`,
    `source ./env.sh <<< "${RESET}"`,
    "source ~/.nvm/nvm.sh",
    // A process substitution read as data, and one bash writes to.
    `cat <(echo "${RESET}")`,
    `diff <(echo "${RESET}") <(echo b)`,
    `echo hi | tee >(cat)`,
  ])("allows %p", (command) => expect(decide(command).decision).toBe("allow"));
});

// The payload eval runs decides as that payload does when it is the line:
// the values reach it, so eval adds no way around a check and no denial of
// its own.
describe("an eval form decides as the line it runs", () => {
  it.each([
    [
      String.raw`S='$(git reset --hard)'; eval ": \$S"`,
      `S='$(git reset --hard)'; : $S`,
    ],
    [String.raw`C=git; eval "\$C reset --hard"`, `C=git; $C reset --hard`],
    [String.raw`C=git; eval "\$C status"`, `C=git; $C status`],
    [String.raw`F=.env; eval "cat \$F"`, `F=.env; cat $F`],
    // A name with a value the hook does not know.
    [
      String.raw`C=$(x); C=git; eval "\$C reset --hard"`,
      `C=$(x); C=git; $C reset --hard`,
    ],
    [`C=git; read C; eval '$C reset --hard'`, `C=git; read C; $C reset --hard`],
  ])("%p decides as %p", (evalForm, plain) => {
    const a = decide(evalForm);
    const b = decide(plain);
    expect(a.decision).toBe(b.decision);
    if (a.decision === "deny" && b.decision === "deny")
      expect(a.reason.split("\n\n")[1]).toBe(b.reason.split("\n\n")[1]);
  });
});

// Each value of v is a source of v again: with the values in each payload,
// the lines to read grow as (values)^depth. The hook reads a bounded number
// of them for one line and refuses the line past that bound. With no bound
// this row reads about 6000 lines and allows it, in a few seconds.
describe("payloads that run payloads with values", () => {
  it("are refused past the bound", () => {
    const values = Array.from(
      { length: 8 },
      (_, i) => `v='source /dev/stdin <<< "$v" #${i}'`,
    );
    const command = `${values.join("; ")}; source /dev/stdin <<< "$v"`;
    expect(decide(command).decision).toBe("deny");
  }, 20_000);
});
