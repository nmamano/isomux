// [[ ... ]] is one command in bash (task 704de0c3): its && || ( ) < and >
// are operators of the test, and only the expansions in it run. dash has no
// [[, so in a line another shell may run each || and && in it ends a command.
// The shell readings were compared with bash 5.2, zsh, ksh, mksh and dash.
// These commands are classified only; none of them execute.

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

function allows(commands: string[]) {
  it.each(commands)("allows %j", (command) => {
    expect(decide(command).decision).toBe("allow");
  });
}

const WRITE = "touch ~/.isomux/f";
// A write that is also a comparison, so bash accepts it as a term of a test:
// only the rule under test can find it there.
const TERM = "x > ~/.isomux/f";
// The same for the read check, which has a parse of its own.
const READ = "x < .env";

// § is the command, which the line runs.
function runs(forms: string[], command = WRITE) {
  it.each(forms)(`%j with ${command}`, (form) => {
    expect(reason(form.replaceAll("§", command))).toBe(reason(command));
  });
}

describe("a test with && or || in it", () => {
  allows([
    "for i in 1 2; do [[ $a == a || $b == b ]] && break; done",
    "while [[ $a == 1 || $b == 2 ]]; do sleep 1; done",
    "while [[ $a == 1 && $b == 2 ]]; do sleep 1; done",
    "until [[ $a == 1 || $b == 2 ]]; do sleep 1; done",
    "for i in 1; do if [[ $a || $b ]]; then break; fi; done",
    "for i in 1; do if x; then :; elif [[ $a || $b ]]; then break; fi; done",
    "for i in 1; do ! [[ $a || $b ]] && break; done",
    "for i in 1; do { [[ $a || $b ]] && break; }; done",
    "for i in 1; do time [[ $a || $b ]]; done",
    "for i in 1; do [[ ( $a == a || $b == b ) && ! $c ]] && break; done",
    "for i in 1; do [[ $a =~ ^(x|y)$ || $b == @(x|y) ]] && break; done",
    "for i in 1; do [[ $a -eq 1 || -n $b || -f $c ]] && break; done",
    "for i in 1; do [[ $a ]] || [[ $b || $c ]] && break; done",
    // A quoted ]] is a word of the test.
    'for i in 1; do [[ $a == "]]" || $b == b ]] && break; done',
    'for i in 1; do [[ $a == ""]] || $b == b ]] && break; done',
    // Over several lines, and with a comment.
    "while [[ $a == 1 ||\n  $b == 2 ]]; do sleep 1; done",
    "while [[ $a == 1\n  || $b == 2\n]]; do sleep 1; done",
    "while [[\n  $a == 1 || # or ]]\n  $b == 2 ]]; do sleep 1; done",
    "while [[ $a == 1 \\\n  || $b == 2 ]]; do sleep 1; done",
    // [[ needs no blank before a (, and a | is part of a regex.
    "for i in 1; do [[($a || $b)]] && break; done",
    "for i in 1; do [[ $a =~ x|y || $b ]] && break; done",
    "function f { for i in 1; do [[ $a || $b ]] && break; done; }; f",
    "for i in 1; do [[ !\n$a || $b ]] && break; done",
    // A heredoc's body between its lines.
    'cat <<E; [[ $a ||\n$(ls)\nE\n$b ]]; echo "x\ny"',
    // Before a command that writes a harmless file.
    '[[ "$s" == a || "$s" == b ]] && rm x',
    "[[ ( $a == a ) ]] && rm x",
    's=$(ssh h \'systemctl --user show -p ActiveState --value u\'); for i in 1; do [[ "$s" == inactive || "$s" == failed ]] && break; done',
    "f() { [[ $1 == a || $1 == b ]] && rm x; }; f a",
    // In a line bash runs.
    "bash -c 'while [[ $a == 1 || $b == 2 ]]; do sleep 1; done'",
    "eval 'while [[ $a == 1 || $b == 2 ]]; do sleep 1; done'",
    "ssh h bash -s <<'E'\nwhile [[ $a == 1 || $b == 2 ]]; do sleep 1; done\nE",
  ]);

  // Another shell on the line does not run the line's own test.
  allows([
    "s=$(for i in 1; do [[ $a || $b ]] && break; done); sh -c 'echo hi'",
    "f() { [[ $1 == a || $1 == b ]] && rm x; }; f a; sh -c 'echo hi'",
    "for i in 1; do s=$(sh -c 'echo hi'); [[ $s == a || $s == b ]] && break; done",
    "for i in 1; do s=$(git -c alias.x='!echo hi' x); [[ $s == a || $s == b ]] && break; done",
  ]);
});

describe("< and > in a test", () => {
  allows([
    '[[ "$a" > "$HOME/.isomux/x" || $b < c ]]',
    "[[ a > ~/.isomux/x ]]",
    "[[ a>~/.isomux/x ]]",
  ]);
});

describe("a write beside a test", () => {
  runs([
    "[[ $a || $b ]] && §",
    "[[ $a && $b ]] || §",
    "[[ $a || $b ]]; §",
    "[[ $a || $b ]]\n§",
    "[[ $a || $b ]] & §",
    "[[ $a || $b ]] | §",
    "if [[ $a || $b ]]; then §; fi",
    "while [[ $a || $b ]]; do §; done",
    "[[ ( $a || $b ) ]] && §",
    "[[ $a || $b ]]&& §",
    "[[ $a == b]] || $b ]] && §",
    "[[ $a =~ (x|y) || $b ]] && §",
    "[[ $a || $b # ]]\n]] && §",
    "f() [[ $a || $b ]]; §",
    "function f { [[ a || b ]] && §; }; f",
    "[[ $a =\\\n~ (#b) ]]; §",
    // At the start of a term !( is a ! and a group, so a # after a blank in
    // it starts a comment.
    "[[ !( a || # '\nb ) ]]\n§\n[[ ' ) ]]",
    "[[ -n a && !( a || # '\nb ) ]]\n§\n[[ ' ) ]]",
    "[[ ! !( a || # '\nb ) ]]\n§\n[[ ' ) ]]",
    // bash takes a newline after a !.
    "[[ !\n$a ]] || §",
    // An operator right after =~ leaves an empty regex.
    "[[ a =~ && b =~ (#b) ]] || §",
    "[[ -n =~ && b =~ (#b) ]] || §",
    "[[ a =~ && ( b || # '\nc ) ]]\n§\n: ' ) ]]",
    // =~ is the operator only as the second word of a term, so the ( after
    // && opens a group here, and a # in it starts a comment.
    "[[ -n =~ && ( b || # '\nc ) ]]\n§\n: ' ) ]]",
    "[[ a == =~ && ( b || # '\nc ) ]]\n§\n: ' ) ]]",
    "[[ a =~ =~ && ( b || # '\nc ) ]]\n§\n: ' ) ]]",
    "[[ -n =~\n&& ( b || # '\nc ) ]]\n§\n: ' ) ]]",
    // A binary operator alone is a term.
    "if [[ == && a =~ (#b) ]]; then :; fi; § # '",
    "if [[ ( a && ! =~ ) && 2 =~ (#b) ]]; then :; fi; § # '",
    // The ) that closes a $( ) with a test in it.
    "x=\"$([[ ( a =~ (#b) ) ]])\"; §\n: ')'",
    "x=\"$([[ ( a && b =~ (#b)) ]])\"; §\n: ')'",
    "x=\"$([[ !( a || # '\nb ) ]])\"; §\n: ')'",
    "x=\"$([[ a =~ =~ && ( b || # '\nc ) ]])\"; §\n: ')'",
    // A << in a test starts no heredoc, and one after a test does.
    "[[ a =~ (x<<y) ]]\n§\ny",
    "[[ ( a =~ (x<<y) ) ]]\n§\ny",
    "[[ a == @(x<<y) ]]\n§\ny",
    "x=$([[ a =~ (x<<y) ]]\n§\n)\ny",
    "`[[ a =~ (x<<y) ]]`\n§\ny",
    "time -p [[ a =~ (x<<y) ]]\n§\ny",
    "coproc [[ a =~ (x<<y) ]]\n§\ny",
    "function f [[ a =~ (x<<y) ]]\n§\ny",
    "case a in a) [[ a =~ (x<<y) ]];; esac\n§\ny",
    "[[ a || # '\nb ]]; echo ' <<y '\n§\ny",
    // Also when a heredoc's body stands between the lines of the test.
    "[[ a =~ (x<<y) || $(cat <<E) ||\nb c d e\nE\nb ]]\n§\ny",
    "cat <<E; [[ a ||\nbody\nE\nb =~ (x<<y) ]]\n§\ny",
    "[[ $(cat <<E) ||\nE\na =~ (x<<y) ]]\n§\ny",
    "cat <<E; [[ a ||\n$(§)\nE\nb ]]",
    "cat <<E; [[ a ||\n' `§`\nE\nb ]]; ls",
    "cat <<E; [[ a ||\nx\n$(§)\nE\nb ||\nc ]]\nls",
    'cat <<E; [[ a ||\n$(§)\nE\nb ]]; echo "x\ny"',
    "cat <<E; [[ a ||\n$(§)\nE\nb ]] \\\n; echo x",
    "x=\"$(cat <<E; [[ a ||\n$(§)\nE\nb ]]; echo 'x\ny')\"",
    "cat <<E; [[ a ||\n$(ls)\nE\nb =~ (#b) ]]; §",
    "[[ ( a =~ (#b) ) ]]; cat <<'E'\n'\nE\n§",
    // The first ]] that stands alone ends the test.
    "[[ $a ]] || § ]]",
  ]);
  runs(["[[ $a || $b ]] §"], "> ~/.isomux/f");
  runs(["[[ $a || $b ]] § && [[ $c || $d ]]"], "> ~/.isomux/f");

  it("reads the folder set before the test", () => {
    expect(reason("cd ~/.isomux; [[ $a || $b ]] && touch f")).toBe(
      reason(WRITE),
    );
  });
});

describe("an expansion in a test", () => {
  runs([
    "[[ $a || $(§) ]]",
    "[[ $a || `§` ]]",
    '[[ $a || "$(§)" == b ]]',
    "[[ $a || -e <(§) ]]",
    "[[ $a || x<(§) ]]",
    "[[ $a || -e >(§) ]]",
    "[[ $a || -e x>(§) ]]",
    "[[ $a || ${x:-$(§)} ]]",
    '[[ $a || "a[$(§)]" -eq 1 ]]',
    "[[ $a || -v 'a[$(§)]' ]]",
    "[[ $a || ( $b && $(§) ) ]]",
    "[[ $a =~ (x|$(§)) || $b ]]",
    "[[ $a =~ (<(§)) || $b ]]",
    "[[ $a == @(x|`§`) || $b ]]",
    "[[ $a > $(§) ]]",
    "[[ $a ||\n$(§) ]]",
    "[[ $a == b#c || $(§) ]]",
    // A test in a test's own substitution.
    "[[ $a || $([[ $b || $c ]] && §) ]]",
    // zsh runs =( ), and bash refuses the line.
    "[[ -e =(§) ]]",
    "[[ a == =(§) ]]",
  ]);
});

// Text with a [[ that bash does not read as a test, or not to that ]].
describe.each([WRITE, TERM, READ])(
  "a [[ that starts no whole test: %s",
  (write) => {
    runs(
      [
        // No reserved word there.
        "\\if [[ a || § ]]",
        "'if' [[ a || § ]]",
        "echo if [[ a || § ]]",
        "echo then [[ a =~ x|§",
        "a=1 [[ a || § ]]",
        ">/tmp/x [[ a || § ]]",
        ">/tmp/x if [[ a || § ]]",
        "\\[[ a || § ]]",
        "'[[' a || § ]]",
        "case '[[' in\n[[ ) §;; ]] ) ;; esac",
        "case '[[' in\n[[ | x ) §;; ]] ) ;; esac",
        // bash refuses these; what follows runs from a script on stdin or in
        // another shell, so each part stays a command.
        "[[ a; § ]]",
        "[[ a & § ]]",
        "[[ a | § ]]",
        "[[ a ) § ]]",
        "[[ a && ( b ]] ) §",
        "[[ a\n§ ]]",
        "[[ a\n§\n]]",
        "[[ a == b c\n§ ]]",
        "[[ -n\n§ ]]",
        "[[ ( a ) § ]]",
        "[[ a ||\nb\n§ ]]",
        "[[ -a || § ]]",
        "[[ ! || § ]]",
        "[[ a < < ||\n§ ]]",
        "[[ -z == b ||\n§ ]]",
        "[[ -n < ||\n§ ]]",
        "[[ a || b\n§",
        "[[ a || §",
      ],
      write,
    );

    // The << of a pattern is no heredoc here either.
    runs(
      ["[[ a\n§ ]]", "[[ !(a == @(x <<y) || b ) c ]]\n§\ny"],
      "> ~/.isomux/f",
    );

    // The text of an alias is read again as a line.
    runs(
      [
        "shopt -s expand_aliases\nalias [[=:\n[[ a && § ]]",
        "shopt -s expand_aliases\nalias [[=:\n[[ a || § ]]",
        "shopt -s expand_aliases\nalias if=:\nif [[ a || § ]]; then :; fi",
      ],
      write,
    );
  },
);

describe.each([WRITE, TERM, READ])(
  "a [[ another shell may run: %s",
  (write) => {
    runs(
      [
        "sh -c '[[ a || § ]]'",
        "sh -c '[[ a && § ]]'",
        "sh -c '[[ ( § ) ]]'",
        "sh -c '[[ a =~ x|§ ]]'",
        "sh -c '[[ a\n|| § ]]'",
        "sh -c 'if [[ a || § ]]; then :; fi'",
        "sh -c 'echo $([[ a || § ]])'",
        "dash -c '[[ a || § ]]'",
        "/bin/sh -c '[[ a || § ]]'",
        "$S -c '[[ a || § ]]'",
        "env sh -c '[[ a || § ]]'",
        "bash -c 'sh -c \"[[ a || § ]]\"'",
        "find . -exec sh -c '[[ a || § ]]' \\;",
        "echo a | xargs -I% sh -c '[[ % || § ]]'",
        "git -c alias.x='![[ a || § ]]' x",
        "GIT_PAGER='[[ a || § ]]' git log",
        "awk 'BEGIN { system(\"[[ a || § ]]\") }'",
        "watch '[[ a || § ]]'",
        "sh <<'E'\n[[ a || § ]]\nE",
        "sh <<< '[[ a || § ]]'",
        "echo '[[ a || § ]]' | sh",
        "sh <(echo '[[ a || § ]]')",
      ],
      write,
    );
    runs(["sh -c '[[ a § ]]'"], "> ~/.isomux/f");

    // That shell's own eval, alias and functions, and values it gets from the
    // line outside its -c text.
    runs(
      [
        "sh -c 'eval \"[[ a || § ]]\"'",
        "sh -c 'trap \"[[ a || § ]]\" EXIT'",
        "sh -c 'alias x=\"[[ a || § ]]\"\nx'",
        "sh -c 'eval \"$1\"' _ '[[ a || § ]]'",
        "X='[[ a || § ]]' sh -c 'eval \"$X\"'",
        "export X='[[ a || § ]]'; sh -c 'eval \"$X\"'",
        "X='[[ a || § ]]'; sh -c \"$X\"",
        // bash reads the same text as a test first.
        "echo $([[ a || § ]]); sh -c '[[ a || § ]]'",
      ],
      write,
    );

    it("follows a command the words after -c give", () => {
      expect(reason(`sh -c '[[ a || "$@" ]]' _ ${WRITE}`)).toBe(reason(WRITE));
    });
  },
);
