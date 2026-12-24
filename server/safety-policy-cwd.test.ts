import { describe, expect, it } from "bun:test";
import { homedir } from "os";
import { basename, dirname } from "path";
import {
  evaluateProposedAction,
  type PolicyDecision,
} from "./safety-policy.ts";
import { STATE_ROOT } from "./config.ts";
import catalogInput from "./test-support/fixtures/safety-hook-cwd-catalog.json";
import functionLines from "./test-support/fixtures/safety-hook-function-lines.json";

// Verbatim f9a24bf9 tool input, including the quoted Catalan heredoc.
// These commands are classified only; none of them execute.
const safe = "/tmp/safety-cwd";
const home = homedir();
const missingCwd = "did not include a non-empty absolute agent cwd";
const changedCwd =
  "could not resolve the relative write target after a shell directory change";
const nonLiteral =
  "could not resolve the write target because it is not a literal path";
const protectedWrite = "Writing to ~/.isomux/ is not allowed";
type Case = {
  name: string;
  command: string;
  cwd?: string | null;
  denied: boolean;
  reason?: string;
};
const cases: Case[] = [
  {
    name: "verbatim catalog with known cwd",
    command: catalogInput.command,
    denied: false,
  },
  {
    name: "literal cd anchors without envelope cwd",
    command: "cd /tmp && cat > .isomux/x",
    cwd: "",
    denied: false,
  },
  {
    name: "single-quoted parentheses",
    command: "cd /tmp && echo 'a(b)' > out.txt",
    denied: false,
  },
  {
    name: "double-quoted parentheses",
    command: 'cd /tmp && echo "a(b)" > out.txt',
    denied: false,
  },
  {
    name: "escaped parentheses",
    command: "cd /tmp && echo a\\(b\\) > out.txt",
    denied: false,
  },
  {
    name: "comment parentheses",
    command: "cd /tmp && cat > out.txt # (note)",
    denied: false,
  },
  {
    name: "descriptor duplication 2>&1",
    command:
      "cd /tmp && sed -i 's/a/b/' probe.ts && bun run probe.ts 2>&1 | head",
    denied: false,
  },
  {
    name: "both descriptors redirect",
    command: "cd /tmp && echo x &> out.txt",
    denied: false,
  },
  {
    name: "quoted heredoc protected target",
    command: "cd ~/.isomux && cat > agents/x <<'EOF'\n// note (x)\nEOF",
    denied: true,
    reason: protectedWrite,
  },
  {
    name: "literal protected cd",
    command: `cd ${STATE_ROOT} && cat > agents/x`,
    denied: true,
    reason: protectedWrite,
  },
  {
    name: "literal home cd",
    command: "cd ~ && cat > .isomux/x",
    denied: true,
    reason: protectedWrite,
  },
  {
    name: "semicolon includes original cwd",
    command: "cd /tmp ; cat > .isomux/x",
    cwd: home,
    denied: true,
    reason: protectedWrite,
  },
  {
    name: "semicolon includes destination cwd",
    command: `cd ${STATE_ROOT} ; cat > agents/x`,
    denied: true,
    reason: protectedWrite,
  },
  {
    name: "semicolon safe union",
    command: "cd /tmp ; cat > out.txt",
    denied: false,
  },
  {
    name: "failed cd with && skips write",
    command: "cd /nonexistent && cat > .isomux/x",
    cwd: home,
    denied: false,
  },
  {
    name: "AND continuation newline",
    command: "cd /tmp &&\ncat > .isomux/x",
    cwd: home,
    denied: false,
  },
  {
    name: "OR uses original cwd",
    command: "cd /tmp || cat > .isomux/x",
    cwd: home,
    denied: true,
  },
  {
    name: "OR excludes successful destination",
    command: `cd ${STATE_ROOT} || cat > agents/x`,
    denied: false,
  },
  {
    name: "AND OR chain preserves failed cd",
    command: "cd /tmp && true || cat > .isomux/x",
    cwd: home,
    denied: true,
  },
  {
    name: "subshell checks internal write",
    command: "(cd ~ && cat > .isomux/x)",
    denied: true,
  },
  {
    name: "subshell keeps parent safe",
    command: "(cd ~) && echo x > out.txt",
    denied: false,
  },
  {
    name: "subshell keeps parent protected",
    command: "(cd /tmp) && cat > .isomux/x",
    cwd: home,
    denied: true,
  },
  {
    name: "subshell redirect uses parent",
    command: "(cd /tmp) > .isomux/x",
    cwd: home,
    denied: true,
    reason: protectedWrite,
  },
  {
    name: "substitution keeps parent safe",
    command: 'echo "$(cd ~)"; cat > out.txt',
    denied: false,
  },
  {
    name: "substitution keeps parent protected",
    command: 'echo "$(cd /tmp)"; cat > .isomux/x',
    cwd: home,
    denied: true,
  },
  {
    name: "substitution checks internal write",
    command: 'echo "$(cd ~ && cat > .isomux/x)"',
    denied: true,
  },
  {
    name: "backticks keep parent protected",
    command: "echo `cd /tmp`; cat > .isomux/x",
    cwd: home,
    denied: true,
  },
  {
    name: "background keeps parent protected",
    command: "cd /tmp & cat > .isomux/x",
    cwd: home,
    denied: true,
  },
  {
    name: "foreground after background changes parent",
    command: "true & cd ~/.isomux; cat > agents/x",
    denied: true,
  },
  {
    name: "foreground after background safe parent",
    command: "true & cd /tmp && cat > .isomux/x",
    cwd: home,
    denied: false,
  },
  {
    name: "background checks internal write",
    command: "cd ~ && cat > .isomux/x & true",
    denied: true,
  },
  {
    name: "pipeline keeps parent safe",
    command: "cd ~ | cat; cat > out.txt",
    denied: false,
  },
  {
    name: "pipeline keeps parent protected",
    command: "cd /tmp | cat; cat > .isomux/x",
    cwd: home,
    denied: true,
  },
  {
    name: "pipeline sibling starts in parent",
    command: "cd /tmp | cat > .isomux/x",
    cwd: home,
    denied: true,
  },
  {
    name: "nested shell checks internal write",
    command: "bash -c 'cd ~ && cat > .isomux/x'",
    denied: true,
  },
  {
    name: "dynamic cd fails closed",
    command: 'cd "$D" && cat > out.txt',
    denied: true,
    reason: changedCwd,
  },
  {
    name: "glob cd fails closed",
    command: "cd /home/* && cat > .isomux/x",
    denied: true,
    reason: changedCwd,
  },
  {
    name: "cd dash fails closed",
    command: "cd - && cat > .isomux/x",
    denied: true,
    reason: changedCwd,
  },
  {
    name: "pushd fails closed",
    command: "pushd ~ && cat > .isomux/x",
    denied: true,
    reason: changedCwd,
  },
  {
    name: "parent-relative target",
    command: "cat > ../.isomux/x",
    cwd: `${home}/workspace`,
    denied: true,
    reason: protectedWrite,
  },
  {
    name: "popd fails closed",
    command: "popd && cat > .isomux/x",
    denied: true,
    reason: changedCwd,
  },
  {
    name: "relative protected copy after cd",
    command: "cd ~ && cp /tmp/x .isomux/agents.json",
    denied: true,
    reason: protectedWrite,
  },
  {
    name: "OR success set includes the right side's cd",
    command: "cd /nonexistent || cd ~; cat > .isomux/x",
    denied: true,
    reason: protectedWrite,
  },
  {
    name: "AND failure set includes the right side's cd",
    command: "cd ~ && cd /nonexistent; cat > .isomux/x",
    denied: true,
    reason: protectedWrite,
  },
  {
    name: "pipeline right side cd does not move the parent",
    command: "cd ~ && true | cd /tmp && cat > .isomux/x",
    denied: true,
    reason: protectedWrite,
  },
  {
    name: "missing cwd protected candidate",
    command: "cat > .isomux/x",
    cwd: "",
    denied: true,
    reason: missingCwd,
  },
  {
    name: "nonliteral target plain",
    command: 'cat > "$X/.isomux/x"',
    denied: true,
    reason: nonLiteral,
  },
  {
    // $HOME is followed: it resolves to the state root (task fc942b38).
    name: "home variable target",
    command: 'cat > "$HOME/.isomux/x"',
    denied: true,
    reason: protectedWrite,
  },
  {
    name: "nonliteral glob target",
    command: "cat > /tmp/*/.isomux/x",
    denied: true,
    reason: nonLiteral,
  },
  {
    name: "literal quoted glob target",
    command: "cat > '/tmp/*/.isomux/x'",
    denied: false,
  },
  {
    name: "case arm without cd keeps cwd",
    command: "case $1 in a) cat > o.txt;; esac",
    denied: false,
  },
  {
    name: "case arm without cd still checks protected cwd",
    command: "case $1 in a) cat > o.txt;; esac",
    cwd: STATE_ROOT,
    denied: true,
    reason: protectedWrite,
  },
  {
    name: "dd tilde output is protected",
    command: "dd if=/dev/null of=~/.isomux/agents.json",
    denied: true,
    reason: protectedWrite,
  },
  {
    name: "dd dynamic output is protected",
    command: 'dd if=/dev/null of="$X/.isomux/x"',
    denied: true,
    reason: nonLiteral,
  },
  {
    name: "dd checks every output operand",
    command: "dd of=/tmp/a of=~/.isomux/agents.json",
    denied: true,
    reason: protectedWrite,
  },
  {
    name: "dd input operand remains readable",
    command: "dd if=~/.isomux/agents.json of=/tmp/a",
    denied: false,
  },
  {
    name: "truncate output is protected",
    command: "truncate -s 0 ~/.isomux/agents.json",
    denied: true,
    reason: protectedWrite,
  },
  {
    name: "truncate reference input remains readable",
    command: "truncate -r ~/.isomux/agents.json /tmp/out",
    denied: false,
  },
  {
    name: "truncate size value is not an output operand",
    command: "truncate -s 0 /tmp/out",
    cwd: STATE_ROOT,
    denied: false,
  },
  {
    name: "truncate long options keep their input and value readable",
    command: "truncate --reference=~/.isomux/agents.json --size=0 /tmp/out",
    // In the state root, so reading an option value as an output operand
    // would deny.
    cwd: STATE_ROOT,
    denied: false,
  },
  {
    name: "truncate option terminator exposes dash-prefixed output",
    command: "truncate -s 0 -- -x",
    cwd: STATE_ROOT,
    denied: true,
    reason: protectedWrite,
  },
  {
    name: "builtin wrapper exposes cd",
    command: "builtin cd ~ && cat > .isomux/x",
    denied: true,
    reason: protectedWrite,
  },
  {
    name: "command wrapper exposes cd",
    command: "command cd ~ && cat > .isomux/x",
    denied: true,
    reason: protectedWrite,
  },
  {
    name: "if keyword exposes cd",
    command: "if cd ~; then cat > .isomux/x; fi",
    denied: true,
    reason: protectedWrite,
  },
  {
    // A loop can repeat its cd, so its body is unresolved.
    name: "while loop with cd leaves its writes unresolved",
    command: "while cd ~; do cat > .isomux/x; done",
    denied: true,
    reason: changedCwd,
  },
  {
    // A loop can repeat its cd, so its body is unresolved.
    name: "until loop with cd leaves its writes unresolved",
    command: "until cd ~; do cat > .isomux/x; done",
    denied: true,
    reason: changedCwd,
  },
  {
    name: "elif keyword exposes cd",
    command: "if false; then :; elif cd ~; then cat > .isomux/x; fi",
    denied: true,
    reason: protectedWrite,
  },
  {
    name: "else keyword exposes cd",
    command: "if false; then :; else cd ~ && cat > .isomux/x; fi",
    denied: true,
    reason: protectedWrite,
  },
  {
    name: "negation keyword exposes cd",
    command: "! cd ~; cat > .isomux/x",
    denied: true,
    reason: protectedWrite,
  },
  {
    name: "opaque unknown keyword before cd stays denied",
    command: "f() { select cd ~; cat > .isomux/x; }; f",
    denied: true,
    reason: changedCwd,
  },
  {
    name: "nonliteral target has bounded segment",
    command: 'cat > "$HOME/.isomux-backup/x"',
    denied: false,
  },
  // The shell removes quotes before a program parses its options, so a quoted
  // flag is still a flag.
  {
    name: "sed single-quoted in-place flag",
    command: "sed '-i' s/a/b/ ~/.isomux/agents.json",
    denied: true,
    reason: protectedWrite,
  },
  {
    name: "sed double-quoted in-place flag",
    command: 'sed "-i" s/a/b/ ~/.isomux/agents.json',
    denied: true,
    reason: protectedWrite,
  },
  {
    name: "sed quoted long in-place flag",
    command: "sed '--in-place' s/a/b/ ~/.isomux/agents.json",
    denied: true,
    reason: protectedWrite,
  },
  {
    name: "sed quoted script that names -i stays a read",
    command: "sed 's/-i/x/' ~/.isomux/agents.json",
    denied: false,
  },
  {
    name: "perl quoted in-place cluster",
    command: "perl '-pi' -e 's/a/b/' ~/.isomux/agents.json",
    denied: true,
    reason: protectedWrite,
  },
  {
    name: "perl quoted in-place flag",
    command: "perl -p '-i' -e 's/a/b/' ~/.isomux/agents.json",
    denied: true,
    reason: protectedWrite,
  },
  {
    name: "perl program text after -e is not a flag",
    command: `perl -e '-d "/tmp" and print "is dir"' ~/.isomux/agents.json`,
    denied: false,
  },
  {
    name: "perl program text attached to -e is not a flag",
    command: `perl -e'print "is dir"' ~/.isomux/agents.json`,
    denied: false,
  },
  {
    name: "perl -M module value is not an in-place cluster",
    command: "perl -MList::Util=sum -ne 'print' ~/.isomux/agents.json",
    denied: false,
  },
  {
    name: "truncate quoted reference flag keeps its input readable",
    command: "truncate '-r' ~/.isomux/agents.json /tmp/out",
    denied: false,
  },
  {
    name: "truncate quoted option terminator exposes dash-prefixed output",
    command: "truncate -s 0 '--' -x",
    cwd: STATE_ROOT,
    denied: true,
    reason: protectedWrite,
  },
  // A function body runs later, where the line's directory changes leave it.
  {
    name: "function keyword body keeps relative writes unresolved",
    command: "function f { cd ~; cat > .isomux/x; }; f",
    denied: true,
    reason: changedCwd,
  },
  {
    name: "function as an argument is not a definition",
    command: "cd /tmp && grep function f > out",
    denied: false,
  },
  {
    name: "eval before a function call keeps relative writes unresolved",
    command: "f() { cat > .isomux/x; }; eval 'cd ~'; f",
    denied: true,
    reason: changedCwd,
  },
  {
    name: "quoted cd before a function call keeps relative writes unresolved",
    command: "f() { cat > .isomux/x; }; 'cd' ~; f",
    denied: true,
    reason: changedCwd,
  },
  // eval runs its payload in the current shell.
  {
    name: "eval cd moves the parent",
    command: "eval cd ~ && cat > .isomux/x",
    denied: true,
    reason: protectedWrite,
  },
  {
    name: "quoted eval cd moves the parent",
    command: "eval 'cd ~'; cat > .isomux/x",
    denied: true,
    reason: protectedWrite,
  },
  {
    name: "command wrapper exposes eval cd",
    command: "command eval cd ~ && cat > .isomux/x",
    denied: true,
    reason: protectedWrite,
  },
  {
    name: "eval cd out of the protected cwd",
    command: "eval cd /tmp && cat > .isomux/x",
    cwd: home,
    denied: false,
  },
  {
    name: "eval OR branch keeps the original cwd",
    command: "eval cd ~ || cat > .isomux/x",
    denied: false,
  },
  {
    name: "eval OR branch follows the payload's failed cd",
    command: "eval 'cd ~ && cd /nonexistent' || cat > .isomux/x",
    denied: true,
    reason: protectedWrite,
  },
  {
    name: "dynamic eval OR branch fails closed",
    command: 'eval "$CMD" || cat > .isomux/x',
    denied: true,
    reason: changedCwd,
  },
  {
    name: "eval without cd keeps the cwd",
    command: "eval 'echo hi'; cat > out.txt",
    denied: false,
  },
  {
    name: "nested shell cd does not move the parent",
    command: "bash -c 'cd ~'; cat > .isomux/x",
    denied: false,
  },
  {
    name: "dynamic eval payload fails closed",
    command: 'eval "$CMD"; cat > .isomux/x',
    denied: true,
    reason: changedCwd,
  },
  {
    name: "eval past the nesting limit fails closed",
    command: "eval eval eval eval eval cd ~ && cat > .isomux/x",
    denied: true,
    reason: changedCwd,
  },
  // CDPATH and cdable_vars let bash resolve a relative cd somewhere else.
  {
    name: "CDPATH prefix cd fails closed",
    command: "CDPATH=~ cd .isomux && cat > agents.json",
    denied: true,
    reason: changedCwd,
  },
  {
    name: "exported CDPATH cd fails closed",
    command: "export CDPATH=~; cd .isomux && cat > agents.json",
    denied: true,
    reason: changedCwd,
  },
  {
    name: "CDPATH reaches an eval cd",
    command: "CDPATH=~; eval cd .isomux && cat > agents.json",
    denied: true,
    reason: changedCwd,
  },
  {
    name: "cdable_vars cd fails closed",
    command: "shopt -s cdable_vars; d=~; cd d && cat > .isomux/x",
    denied: true,
    reason: changedCwd,
  },
  {
    name: "CDPATH leaves an absolute cd resolved",
    command: "CDPATH=~ cd /tmp && cat > out.txt",
    denied: false,
  },
  {
    name: "CDPATH leaves a dot-relative cd resolved",
    command: "CDPATH=~ cd ./sub && cat > out.txt",
    denied: false,
  },
  {
    name: "relative cd without CDPATH stays resolved",
    command: "cd .isomux && cat > agents.json",
    denied: false,
  },
  // A quote that spans lines must not hide the quoted heredoc after it: its
  // body (`a >= 4`) is data, never a redirect to a relative file `=`.
  {
    name: "quoted heredoc after a multi-line quote",
    command:
      "cd /tmp && echo \"\n\"; cat > /tmp/x.ts <<'EOF'\nif (a >= 4) b();\nEOF",
    denied: false,
  },
  {
    // The reported command's shape, with its paths made neutral.
    name: "python -c script then a quoted heredoc script",
    command: [
      'cd ~/game && bun /tmp/probe/augment.ts /tmp/probe/in.json /tmp/probe/out.json && python3 -I -c "',
      "import json;r=json.load(open('/tmp/probe/out.json'))",
      "print(len(r['ranked']), [(i+1,e['gameId']) for i,e in enumerate(r['ranked']) if e['escapes']])",
      "\"; cat > /tmp/probe/esc-probe.ts <<'EOF'",
      "for (let p = 0; p < moves.length; p++)",
      '  if (t.walks[p] === 1 && t.walks[p + 1] >= 4) console.log(p, "->", t.walks[p + 1]);',
      "EOF",
      "bun /tmp/probe/esc-probe.ts /tmp/probe/in.json",
    ].join("\n"),
    denied: false,
  },
  {
    name: "relative heredoc target after a multi-line quote",
    command: 'cd "$D" && echo "\n"; cat <<\'EOF\' > x.ts\nbody\nEOF',
    denied: true,
    reason: changedCwd,
  },
  {
    // `#` opens a comment, and the apostrophe in it opens no quote.
    name: "comment apostrophe before a quoted heredoc",
    command:
      "cd /tmp && true # don't\ncat > /tmp/x.ts <<'EOF'\nif (a >= 4) b();\nEOF",
    denied: false,
  },
  {
    // Inside `${ }`, `#` is a parameter operator, not a comment.
    name: "hash inside a parameter expansion before a quoted heredoc",
    command:
      "cd /tmp && echo \"${x:- #}\"; cat > /tmp/x.ts <<'EOF'\nif (a >= 4) b();\nEOF",
    denied: false,
  },
  {
    // Each closed `$( )`, `${ }` and backtick span leaves no open context.
    name: "closed substitutions before a quoted heredoc",
    command:
      "cd /tmp && echo \"$(date) ${x} `date`\"\ncat > /tmp/x.ts <<'EOF'\nif (a >= 4) b();\nEOF",
    denied: false,
  },
  // Statements before the first function definition or loop run in order,
  // so their directory flow stays exact. Only what follows is unresolved.
  {
    // Neutral paths; the shape of a line the hook refused (task 03588f78).
    name: "verbatim heredoc write before function definitions",
    command: functionLines.heredocBeforeFunctions,
    denied: false,
  },
  {
    // Neutral paths; the shape of a line the hook refused (task 03588f78).
    // The directory flow resolves, and the function's `sed -i "$1"` takes
    // its scripts from the literal calls (task dc5aeeec): each writes only
    // $F in the lane folder.
    name: "verbatim cp before a function that writes through a variable",
    command: functionLines.cpBeforeFunction,
    denied: false,
  },
  {
    name: "relative write before a function definition",
    command: "cd /tmp/a && cat > s.js\nf() { echo; }",
    denied: false,
  },
  {
    name: "every statement before a function definition stays resolved",
    command: "cd /tmp/w && cat > a; cat > b; f() { cd ~; }",
    denied: false,
  },
  {
    name: "function body relative cp after a literal cd",
    command: "cd /tmp/w && F=s/a.sh; f() { cp /tmp/g $F; }; f",
    denied: false,
  },
  {
    name: "protected write before a function definition",
    command: "cd ~ && cat > .isomux/x; f() { :; }",
    denied: true,
    reason: protectedWrite,
  },
  {
    name: "directory before a function definition reaches later writes",
    command: "cd ~; f() { :; }; cat > .isomux/x",
    denied: true,
    reason: protectedWrite,
  },
  {
    name: "function body cd after the definition leaves writes unresolved",
    command: "cd /tmp; f() { cd ~; }; f; cat > .isomux/x",
    denied: true,
    reason: changedCwd,
  },
  {
    name: "cd after a function definition leaves writes unresolved",
    command: "cd /tmp; g() { :; }; cd ~; cat > .isomux/x",
    denied: true,
    reason: changedCwd,
  },
  {
    name: "function definition in a subshell after a resolved write",
    command: "cd /tmp && cat > x; ( f() { cd ~; }; f; cat > .isomux/y )",
    denied: true,
    reason: changedCwd,
  },
  // `&` ends one and-or list; the statements before it run in the parent.
  {
    name: "cd before a background job moves the parent",
    command: "cd ~/.isomux; true & cat > x",
    denied: true,
    reason: protectedWrite,
  },
  {
    // The cd runs in the job, so the parent stays in the safe directory.
    name: "whole and-or list before & is the job",
    command: "cd ~ && true & cat > .isomux/x",
    denied: false,
  },
  {
    // coproc runs its command in a child, like a background job.
    name: "coproc keeps parent protected",
    command: "coproc cd /tmp && cat > .isomux/x",
    cwd: home,
    denied: true,
    reason: protectedWrite,
  },
  // A wrapper program runs cd in a child; the shell's builtin cd moves it.
  // A bare time is a keyword of bash, so its cd moves the shell too
  // (task 078d2ae8).
  ...[
    "time cd ~/.isomux",
    "time -p cd ~/.isomux",
    "! time cd ~/.isomux",
    "time time cd ~/.isomux",
    // The redirect belongs to the command before.
    ">/tmp/out true; time cd ~/.isomux",
  ].map((cd): Case => ({
    name: `the keyword time runs cd in the shell: ${cd}`,
    command: `${cd}; touch x`,
    denied: true,
    reason: protectedWrite,
  })),
  ...[
    "env cd /tmp",
    "timeout 5 cd /tmp",
    "nice cd /tmp",
    "/usr/bin/time cd /tmp",
    "\\time cd /tmp",
    '"time" cd /tmp',
    "A=1 time cd /tmp",
    ">/tmp/out time cd /tmp",
    "command time cd /tmp",
  ].map((cd): Case => ({
    name: `a wrapper's cd stays in its child: ${cd}`,
    command: `${cd} && touch .isomux/x`,
    cwd: home,
    denied: true,
    reason: protectedWrite,
  })),
  ...["builtin cd /tmp", "command cd /tmp"].map((cd): Case => ({
    name: `the builtin cd moves the shell: ${cd}`,
    command: `${cd} && touch .isomux/x`,
    cwd: home,
    denied: false,
  })),
  // A loop body can run its cd any number of times.
  ...[
    "for i in 1 2; do cd ..; done",
    "while true; do cd ..; done",
    "until false; do cd ..; done",
    "select d in a b; do cd ..; done",
    "{ for i in 1 2; do cd ..; done; }",
  ].map((loop): Case => ({
    name: `loop repeats its cd: ${loop.split(";")[0]}`,
    command: `cd ~/q/r; ${loop}; cd .isomux; cat > x`,
    denied: true,
    reason: changedCwd,
  })),
  {
    name: "loop without cd keeps writes resolved",
    command: "cd /tmp && cat > a; for i in 1 2; do echo $i; done; cat > b",
    denied: false,
  },
  {
    name: "write before a loop with cd stays resolved",
    command: "cd /tmp && cat > a; for i in 1; do cd ..; done",
    denied: false,
  },
  // A DEBUG trap runs its payload in the parent before each later command.
  {
    name: "trap payload can move the parent",
    command: "trap 'cd ~/.isomux' DEBUG; cat > x",
    denied: true,
    reason: changedCwd,
  },
  {
    name: "trap in a function body can move the parent",
    command: "f() { trap 'cd ~/.isomux' DEBUG; }; f; cat > x",
    denied: true,
    reason: changedCwd,
  },
  {
    name: "write before a trap stays resolved",
    command: "cd /tmp && cat > x; trap 'rm -f x' EXIT",
    denied: false,
  },
  // A command name from an expansion can be cd.
  {
    name: "variable command name set to a plain command",
    command: "X=echo; cd /tmp && $X hi; cat > out",
    denied: false,
  },
  {
    name: "brace expansion command name can be cd",
    command: "{cd,~/.isomux}; cat > x",
    denied: true,
    // The reason names the command word, not a directory change.
    reason: "`{cd,~/.isomux}`",
  },
  {
    name: "glob command name can be cd",
    command: "c[d] ~/.isomux; cat > x",
    denied: true,
    // The reason names the command word, not a directory change.
    reason: "`c[d]`",
  },
  {
    name: "unknown command name can move the parent",
    // A neutral operand: the words of an unknown command are write targets
    // too (task 0b12c74c), and ~/.isomux would deny before the cd does.
    command: "$CMD /tmp; cat > .isomux/x",
    denied: true,
    // The reason names the command word, not a directory change.
    reason: "`$CMD`",
  },
  {
    name: "variable command name set to cd",
    command: "X=cd; $X ~/.isomux; cat > x",
    denied: true,
  },
  {
    name: "default command name cd",
    command: "${X:-cd} ~/.isomux; cat > x",
    denied: true,
  },
  {
    name: "variable command name cd after a function definition",
    command: "X=cd; f() { :; }; $X ~/.isomux; cat > x",
    denied: true,
  },
  // scp and rsync name a remote file with a colon before the first slash
  // (task 01013d0c). A remote target is not a local write, so a shell
  // directory change cannot make it unresolvable. A host part with a bracket
  // counts as remote only in the form both programs read as a host
  // (OpenSSH colon(), rsync parse_hostspec()); in every other form it is a
  // local path and stays checked.
  ...[
    'cd "$D" && scp -q /tmp/x/w.zip nilo@host:/c/x/w.zip',
    'S="ssh -q nilo@host"; $S "mkdir -p /c/x" && scp -q /tmp/x/w.zip nilo@host:/c/x/w.zip',
    'cd "$D" && scp -q /tmp/x/w.zip host:',
    'cd "$D" && scp w.zip host:x',
    'cd "$D" && scp /tmp/x/w.zip "nilo@host":/c/x/w.zip',
    "cd \"$D\" && scp /tmp/x/w.zip '[::1]:/x'",
    "cd \"$D\" && scp /tmp/x/w.zip 'u@[::1]:x'",
    'cd "$D" && scp /tmp/x/w.zip scp://u@host:2222/x',
    'cd "$D" && rsync -a /tmp/x/w.zip host:/c/x/',
    'cd "$D" && rsync -a /tmp/x/w.zip host::mod/x',
    'cd "$D" && rsync -a /tmp/x/w.zip rsync://host/mod/',
    "cd \"$D\" && rsync -a /tmp/x/w.zip 'u@[::1]:/x'",
    // A local path with a colon after a slash.
    'cd "$D" && scp /tmp/x/w.zip /tmp/a:b',
    // The remote host's directory is not the local state root.
    "cd ~/.isomux && scp /tmp/x/w.zip host:agents.json",
    "cd ~/.isomux && rsync /tmp/x/w.zip host:agents.json",
  ].map((command): Case => ({
    name: `remote copy target: ${command}`,
    command,
    denied: false,
  })),
  ...[
    'cd "$D" && scp /tmp/x/w.zip ./a:b',
    'cd "$D" && scp /tmp/x/w.zip sub/a:b',
    // A leading colon is part of a file name.
    'cd "$D" && scp /tmp/x/w.zip :x',
    // A bracket that is not the form both programs read as a host.
    "cd \"$D\" && scp /tmp/x/w.zip 'a[b:c'",
    "cd \"$D\" && rsync /tmp/x/w.zip 'a[b:c'",
    "cd \"$D\" && scp /tmp/x/w.zip 'a@[b:c'",
    "cd \"$D\" && scp /tmp/x/w.zip '[a]b:c'",
    "cd \"$D\" && rsync /tmp/x/w.zip '[]:c'",
    // An output redirection is a local file whatever its name.
    'cd "$D" && scp /tmp/x/w.zip host:y > host:z',
    // cp and install have no remote syntax.
    'cd "$D" && cp /tmp/x/w.zip host:y',
    'cd "$D" && install /tmp/x/w.zip host:y',
  ].map((command): Case => ({
    name: `local copy target: ${command}`,
    command,
    denied: true,
    reason: changedCwd,
  })),
  // An expansion can hold a slash before the colon, or split the word so
  // that a local path is the last operand.
  ...[
    'cd "$D" && scp /tmp/x/w.zip "$H":/x',
    'cd "$D" && scp /tmp/x/w.zip host:$P',
  ].map((command): Case => ({
    name: `expanded copy target: ${command}`,
    command,
    denied: true,
    reason: nonLiteral,
  })),
  ...[
    "scp /tmp/x/w.zip ~/.isomux/a:b",
    "rsync /tmp/x/w.zip ~/.isomux/a:b",
    "scp /tmp/x/w.zip 'a[b:/../.isomux/y'",
    "rsync /tmp/x/w.zip 'a[b:/../.isomux/y'",
    "scp /tmp/x/w.zip 'a@[b:/../.isomux/y'",
  ].map((command): Case => ({
    name: `local copy target in the state root: ${command}`,
    command,
    cwd: home,
    denied: true,
    reason: protectedWrite,
  })),
];

function check(
  testCase: Case,
  evaluate = evaluateProposedAction,
): PolicyDecision {
  return evaluate(
    { kind: "shell", command: testCase.command },
    { cwd: testCase.cwd ?? safe },
  );
}

describe("shell cwd flow", () => {
  for (const testCase of cases) {
    it(testCase.name, () => {
      const result = check(testCase);
      expect(result.decision === "deny").toBe(testCase.denied);
      if (testCase.reason)
        expect(result.decision === "deny" && result.reason).toContain(
          testCase.reason,
        );
    });
  }
});

// A line whose only unknown directory comes from a command named by an
// expansion says so; the directory-change reason stays for lines that change
// directory (task f395761a). The reason is read by structure: equal to, or
// different from, the Reason line of a plain dynamic cd.
describe("reason for a command named by an expansion", () => {
  const reasonLine = (command: string): string => {
    const result = check({ name: command, command, denied: true });
    expect(result.decision).toBe("deny");
    const line =
      result.decision === "deny" ? result.reason.match(/Reason: .*/)?.[0] : "";
    expect(line).toBeTruthy();
    return line!;
  };
  const cdReason = reasonLine('cd "$d"; echo > f');

  for (const [command, word] of [
    ["a=(1); c=unset; $c 'a[1]'", "$c"],
    ["for c in declare; do $c -i n; done", "$c"],
    ["c=declare; $c -i n; echo > f", "$c"],
    ["a=(1); c=unset; $c b", "$c"],
    ["c=cd; $c /tmp; echo > f", "$c"],
    // The cd resolves; only $c leaves the directory unknown.
    ["cd sub; c=declare; $c -i n; echo > f", "$c"],
    // A prompt runs after the command named by $X.
    ["PS4='$(echo > f)'; set -x; X=true; $X", "$X"],
    // command runs a builtin of this shell, and source runs in this shell.
    ["c=declare; command $c -i n; echo > f", "$c"],
    [`source s.sh a '[x="y"]'; echo > f`, `[x="y"]`],
  ])
    it(`names the command word: ${command}`, () => {
      const line = reasonLine(command);
      expect(line).not.toBe(cdReason);
      expect(line).toContain(word);
    });

  for (const command of [
    'c=declare; $c -i n; cd "$d"; echo > f',
    // A relative cd from a directory the hook does not know.
    "c=declare; $c -i n; cd sub; echo > f",
    // The directory was already unknown before $c ran.
    'cd "$d"; c=declare; $c -i n; echo > f',
    // The same, where the command named by $CMD has no write target of its
    // own, so the write after it decides.
    'cd "$d"; $CMD; echo > f',
    // The || union holds both causes.
    'c=declare; $c -i n || cd "$d"; echo > f',
    // Opaque syntax with a literal cd on the line.
    'a=(1); c=unset; cd "$d"; $c b',
    // A loop body and a function body: $c's target before the cd.
    'for c in declare; do $c b; cd "$d"; done',
    'f() { cd "$d"; }; $CMD b',
    `PS4='$(echo > f)'; set -x; cd "$d"`,
  ])
    it(`keeps the directory-change reason: ${command}`, () => {
      expect(reasonLine(command)).toBe(cdReason);
    });

  // A substitution's cd moves PWD inside it (task 0b12c74c); the hook must
  // not read $PWD there as the envelope cwd.
  it("a cd in a command substitution leaves PWD unknown", () => {
    const write = `touch "$PWD/${basename(STATE_ROOT)}/x"`;
    const parent = dirname(STATE_ROOT);
    const moved = `echo "$(cd ${parent}; ${write})"`;
    const stays = `echo "$(true; ${write})"`;
    expect(check({ name: moved, command: moved, denied: true }).decision).toBe(
      "deny",
    );
    // Without the cd, $PWD is the envelope cwd and the write is allowed.
    expect(check({ name: stays, command: stays, denied: false }).decision).toBe(
      "allow",
    );
  });

  // A program of its own (a shell, timeout) cannot move this shell, whatever
  // command an expansion names there (task 9f6337df).
  for (const command of [
    `bash s.sh a '[x="y"]'\necho > f`,
    "timeout 5 $C a\necho > f",
    `for i in 1 2; do bash s.sh a '[x="y"]'; echo > f; done`,
    "for i in 1 2; do timeout 5 $C; echo > f; done",
    "PS4='$(echo > f)'; set -x; timeout 5 $C",
  ])
    it(`a child leaves the folder known: ${command}`, () => {
      expect(check({ name: command, command, denied: false }).decision).toBe(
        "allow",
      );
    });

  it("a function that drops the child's name still moves the folder", () => {
    const command = `f(){ shift; "$@"; }; f timeout eval 'cd ..'; echo > f`;
    expect(reasonLine(command)).toBe(cdReason);
  });

  it("still allows an absolute target after the command", () => {
    const command = "c=declare; $c -i n && echo > /tmp/f";
    expect(check({ name: command, command, denied: false }).decision).toBe(
      "allow",
    );
  });
});
