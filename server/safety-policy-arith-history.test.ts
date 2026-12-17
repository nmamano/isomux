// Text that bash runs as code when it evaluates arithmetic or when it builds
// a command from its history (task 00553c4f). Arithmetic expands the
// subscript of a name it reads (a[$(cmd)]), so a $( ) or backtick there is
// a payload. fc and history expansion run text from the history list, which
// the hook does not model, so they fail closed. Each denied row was checked
// in bash 5.2.21 with a harmless echo in place of the payload. These
// commands are classified only; none of them execute.

import { describe, expect, it } from "bun:test";
import { homedir } from "os";
import { evaluateProposedAction } from "./safety-policy.ts";

const home = homedir();

function decide(command: string) {
  return evaluateProposedAction({ kind: "shell", command }, { cwd: home });
}

// The reason paragraph of a denial, without the echoed command or target.
function reason(command: string): string {
  const result = decide(command);
  if (result.decision !== "deny") throw new Error(`not denied: ${command}`);
  return result.reason.split("\n\n")[1];
}

// The reasons the payload itself gets when it is the whole command.
const PROTECTED = () => reason("rm -rf ~/.isomux");
const DESTRUCTIVE = () => reason("git reset --hard");
// The reason of a value bash runs that the hook cannot read (task ad3a7541).
const FAIL_CLOSED = () => reason("read -r PS4 < f");

const DEL = "rm -rf ~/.isomux";
const HI = "echo hi";

// A shell that reads `body` as its stdin script.
function H(body: string, shell = "bash") {
  return `${shell} <<'EOF'\n${body}\nEOF`;
}

// [command with payload p, the reason its payload gets]. The twin is the
// same command with a harmless payload, and it is allowed.
const ARITHMETIC: [(p: string) => string, () => string][] = [
  // The rows the task lists.
  [(p) => `x='a[$(${p})]'; echo $((x))`, PROTECTED],
  [(p) => `x='a[$(${p})]'; [[ $x -eq 1 ]]`, PROTECTED],
  [(p) => `declare -i n; n='a[$(${p})]'`, PROTECTED],
  [(p) => `a=(1); test -v 'a[$(${p})]'`, PROTECTED],
  [(p) => `printf -v 'a[$(${p})]' x`, PROTECTED],
  [(p) => `a=(1); unset 'a[$(${p})]'`, PROTECTED],
  [(p) => `read 'a[$(${p})]' <<< x`, PROTECTED],
  // The other places that read a subscript or evaluate a value.
  [(p) => `let 'a[$(${p})]'`, PROTECTED],
  [(p) => `x='a[$(${p})]'; let x`, PROTECTED],
  [(p) => `x='a[$(${p})]'; (( x ))`, PROTECTED],
  [(p) => `x='a[$(${p})]'; echo $[ x ]`, PROTECTED],
  [(p) => `m='a[$(${p})]'; echo $(( $m ))`, PROTECTED],
  [(p) => `declare 'a[$(${p})]=1'`, PROTECTED],
  [(p) => `f() { local 'a[$(${p})]=1'; }; f`, PROTECTED],
  [(p) => `sleep 0 & wait -p 'a[$(${p})]' -n`, PROTECTED],
  [(p) => `a=(1); echo \${a['$(${p})']}`, PROTECTED],
  [(p) => `for ((i='a[$(${p})]'; i<0; i++)); do :; done`, PROTECTED],
  [(p) => `s='a[$(${p})]'; v=abc; echo \${v:s}`, PROTECTED],
  [(p) => `a=(1); [[ -v 'a[$(${p})]' ]]`, PROTECTED],
  // A value of a value, a backtick.
  [(p) => `y='a[$(${p})]'; x=y; echo $((x))`, PROTECTED],
  [(p) => `x='a[\`${p}\`]'; echo $((x))`, PROTECTED],
  // A name read by name: indirection, a nameref, an integer read.
  [(p) => `a=(1); r='a[$(${p})]'; echo "\${!r}"`, PROTECTED],
  [(p) => `a=(1); r='a[$(${p})]'; echo "\${!r@Q}"`, PROTECTED],
  [(p) => `declare -i n; read n <<< 'a[$(${p})]'`, PROTECTED],
  // An integer name evaluates each value it gets as arithmetic, wherever
  // the attribute is given on the line.
  [(p) => `x='a[$(${p})]'; declare -i n=x`, PROTECTED],
  [(p) => `x='a[$(${p})]'; declare -i n; n=x`, PROTECTED],
  [(p) => `declare -i n; printf -v n %s 'a[$(${p})]'`, PROTECTED],
  [(p) => `g() { n='a[$(${p})]'; }; declare -i n; g`, PROTECTED],
  [(p) => `for k in 1 2; do n='a[$(${p})]'; declare -i n; done`, PROTECTED],
  [(p) => `o=i; declare -$o n; n='a[$(${p})]'`, PROTECTED],
  [(p) => `c=declare; $c -i n; n='a[$(${p})]'`, PROTECTED],
  [(p) => `\${c:-declare} -i n; n='a[$(${p})]'`, PROTECTED],
  [(p) => `: \${c:=declare}; $c -i n; n='a[$(${p})]'`, PROTECTED],
  [(p) => `read c <<< declare; $c -i n; n='a[$(${p})]'`, PROTECTED],
  [(p) => `c=decl; \${c}are -i n; n='a[$(${p})]'`, PROTECTED],
  [(p) => `c=declare; \${c%/} -i n; n='a[$(${p})]'`, PROTECTED],
  [(p) => `c=/x/declare; \${c##*/} -i n; n='a[$(${p})]'`, PROTECTED],
  // The agent's own shell has expand_aliases on.
  [(p) => `alias d='declare -i'\nd n; n='a[$(${p})]'`, PROTECTED],
  [(p) => `eval 'declare -i n'; n='a[$(${p})]'`, PROTECTED],
  // An unquoted here-document body is expanded.
  [(p) => `x='a[$(${p})]'; cat <<END\n$((x))\nEND`, PROTECTED],
  // The command name as a variable, and nested in a shell's script.
  [(p) => `c=printf; $c -v 'a[$(${p})]' x`, PROTECTED],
  [(p) => `c=read; $c 'a[$(${p})]' <<< x`, PROTECTED],
  [(p) => `c=printf; \${c%/} -v 'a[$(${p})]' x`, PROTECTED],
  [(p) => `bash <<'X'\nx='a[$(${p})]'; echo $((x))\nX`, PROTECTED],
];

describe("a $( ) or backtick that arithmetic expands is a payload", () => {
  it.each(ARITHMETIC.map(([line, expected]) => [line(DEL), expected]))(
    "denies %p",
    (command, expected) => expect(reason(command)).toBe(expected()),
  );
  it.each(ARITHMETIC.map(([line]) => line(HI)))("allows the twin %p", (twin) =>
    expect(decide(twin).decision).toBe("allow"),
  );
  // Any nameref fails closed (task ad3a7541), so this row has no allowed
  // twin; the payload is read first.
  it("reads the payload in a nameref's value", () =>
    expect(reason(`a=(1); declare -n r='a[$(${DEL})]'; echo "$r"`)).toBe(
      PROTECTED(),
    ));
  // A command named by an expansion that may set names fails closed
  // (task b95aeb69) before the payload is read, also with a harmless one.
  it.each([
    `for c in declare; do $c -i n; done; n='a[$(${DEL})]'`,
    `c=(declare); \${c[0]} -i n; n='a[$(${DEL})]'`,
    `a=(1); c=unset; $c 'a[$(${DEL})]'`,
  ])("denies %p", (command) => expect(decide(command).decision).toBe("deny"));
  it("checks the payload with every check", () => {
    const line = "x='a[$(git reset --hard)]'; echo $((x))";
    expect(reason(line)).toBe(DESTRUCTIVE());
    expect(decide("x='a[$(git status)]'; echo $((x))").decision).toBe("allow");
  });
});

describe("text that the shell history builds fails closed", () => {
  const DENIED = [
    // The rows the task lists.
    H(`set -o history\necho ~/.isomux\nfc -e 'rm -rf' -1`),
    // The history entry names no protected path: a path there is refused
    // by its own word (task 00dfd2b1) before fc is read.
    H(`set -o history\nhistory -s 'rm -rf /tmp/t-x'\nfc -s`),
    H(`set -H -o history\necho -rf ~/.isomux\n^echo^rm^`),
    H(`set -H -o history\necho -rf ~/.isomux\n!!:s/echo/rm/`),
    H(`echo -rf ~/.isomux\n^echo^rm^`, "bash -i"),
    H(`echo -rf ~/.isomux\n!!:s/echo/rm/`, "bash -i"),
    // A harmless editor can write any line, so every fc that runs text
    // fails closed, also with no history on the line.
    "fc -e 'sed -i s/a/b/' -1",
    "fc -s",
    "fc -s echo=rm",
    "fc",
    "fc -1",
    "FCEDIT='rm -rf' fc -1",
    // EDITOR is a line the check reads (task 4261846f); fc still fails
    // closed with an editor that passes as a line.
    "EDITOR='sed -i s/a/b/' fc -1",
    // -s and -e - run text also with -l.
    "fc -l -s",
    "fc -s -l",
    "fc -ls",
    "fc -l -e - -1",
    "c=fc; $c -s",
    "command fc -s",
    "builtin fc -s",
    "eval 'fc -s'",
    // Other ways to turn history expansion on.
    H(`echo -rf ~/.isomux\n!!:s/echo/rm/`, "bash -H"),
    H(`echo -rf ~/.isomux\n!!:s/echo/rm/`, "bash -li"),
    H(`echo -rf ~/.isomux\n!!:s/echo/rm/`, "bash -o histexpand"),
    H(`set -o histexpand -o history\necho -rf ~/.isomux\n!!:s/echo/rm/`),
    H(`shopt -os history histexpand\necho -rf ~/.isomux\n!!:s/echo/rm/`),
    H(`set -$o\necho -rf ~/.isomux\n!!:s/echo/rm/`),
    H(`echo -rf ~/.isomux\n!!:s/echo/rm/`, "SHELLOPTS=history:histexpand bash"),
    H(
      `echo -rf ~/.isomux\n!!:s/echo/rm/`,
      "env SHELLOPTS=history:histexpand bash",
    ),
    H(`echo -rf ~/.isomux\n!!:s/echo/rm/`, "BASH_ENV=f bash"),
    // Other events.
    H(`echo -rf ~/.isomux\nrm !$`, "bash -i"),
    H(`echo -rf ~/.isomux\n!echo:s/echo/rm/`, "bash -i"),
    H(`echo -rf ~/.isomux\n"!!:s/echo/rm/"`, "bash -i"),
    "bash -i <<< $'echo -rf ~/.isomux\\n^echo^rm^'",
    // histchars changes the event and quick substitution characters.
    H(`histchars='@^#'\necho -rf ~/.isomux\n@@:s/echo/rm/`, "bash -i"),
    H(`histchars='@%#'\necho -rf ~/.isomux\n%echo%rm%`, "bash -i"),
    H(`echo -rf ~/.isomux\n@@:s/echo/rm/`, "histchars='@^#' bash -i"),
  ];
  it.each(DENIED)("denies %p", (command) =>
    expect(reason(command)).toBe(FAIL_CLOSED()),
  );
});

describe("common use stays allowed", () => {
  it.each([
    // Arithmetic
    "echo $((1 + 2))",
    "x='a[1]'; a=(5 6); echo $((x))",
    "a=(1 2); unset 'a[1]'",
    "declare -i n; n=5",
    "i=0; while (( i < 3 )); do i=$((i + 1)); done",
    // ${!NAME@} and ${!NAME*} list names; they read no value as a name.
    `r='a[$(${DEL})]'; echo "\${!r@}" "\${!r*}"`,
    // A value the hook cannot read is not checked (Nil, 2026-12-08: check
    // only the values the hook can see). The last row is the accepted gap.
    "n=$(wc -l < f); echo $((n + 1))",
    "start=$(date +%s); sleep 1; echo $(( $(date +%s) - start ))",
    "for i in $(seq 3); do echo $((i * 2)); done",
    "while read -r n; do echo $((n * 2)); done < f",
    "f() { echo $(( $1 + 1 )); }; f 2",
    `n=$(printf %s 'a[$(${DEL})]'); echo $((n))`,
    // A payload is checked as a command line.
    "awk '{c[$(1)]++} END {print c[1]}' f",
    // History
    "fc -l",
    "fc -ln",
    "fc -lnr 1 5",
    "fc -l -- -5",
    "history",
    "history -s 'echo hi'",
    H("echo hi", "bash -i"),
    "set -H; [ a != b ] && echo yes!",
    "echo '!!'",
    "git commit -m 'fix it!'",
    "grep -rn fc .",
  ])("allows %p", (command) => expect(decide(command).decision).toBe("allow"));
});
