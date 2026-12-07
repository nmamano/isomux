// Arithmetic in the Bash hook (task f3e199f4): $(( )), $[ ] and a bare
// (( )) give a number and run nothing, so their body is not a command line.
// Only a command substitution inside them runs. The paren matcher skips
// quotes and comments as bash does, and an arithmetic assignment can change
// what a later $x names. These commands are classified only; none of them
// execute.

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

function allows(command: string) {
  expect(decide(command).decision).toBe("allow");
}

const WRITE = "echo hi > ~/.isomux/y";

describe("an arithmetic body is not a command line", () => {
  // `$x - 17` read as a command would make 17 a write target of an unknown
  // command; the `>` in `$x > 2` would be a redirect.
  it.each([
    "echo $(( ($(date +%s%3N) - 1796675786570)/1000 ))s",
    "echo $(( ($x + 17)*10 ))",
    'echo "$(( ($x - 17)/10 ))"',
    "echo $[ ($x - 17)/10 ]",
    'echo "$[ ($x - 17)/10 ]"',
    "(( ($x - 1)/2 ))",
    "for ((i=($x-1)/2; i<3; i++)); do :; done",
    "if (( ($x - 1)/2 )); then :; fi",
    "while (( ($x - 1)/2 )); do :; done",
    "until (( ($x - 1)/2 )); do :; done",
    "! (( ($x - 1)/2 ))",
    "time (( ($x - 1)/2 ))",
    "true && (( ($x - 1)/2 ))",
    "cd /tmp; echo $(( $x > 2 ))",
    "cd /tmp; (( $x > 2 ))",
    "echo $(( $(echo 2) + ($x - 1) ))",
    // In arithmetic `<(` and `>(` are a comparison and a group, not a
    // process substitution.
    "cd ~/.isomux; (( 1 <($x - 17) ))",
    'cd "$D"; echo $(( 1 >($x - 17)/10 ))',
    'cd "$D"; echo $[ 1 <($x - 17) ]',
    'cd "$D"; echo $(( ${a:-1} <($x - 17) ))',
  ])("allows %p", (command) => allows(command));
});

describe("a command substitution inside arithmetic still runs", () => {
  it.each([
    `echo $(( ($(${WRITE}) - 1) ))`,
    `echo "$(( ($(${WRITE}) - 1) ))"`,
    `echo $[ ($(${WRITE}) - 1) ]`,
    `(( ($(${WRITE}) - 1) ))`,
    `if (( $(${WRITE}) )); then :; fi`,
    `for ((i=$(${WRITE}); i<3; i++)); do :; done`,
    `echo $(( (\`${WRITE}\`) - 1 ))`,
    `echo $(( $(( $(${WRITE}) )) + 1 ))`,
    `echo $(( \${x:-$(${WRITE})} + 1 ))`,
  ])("denies %p", (command) => {
    expect(reason(command)).toBe(reason(WRITE));
  });

  it("keeps a subshell that only starts with (( a subshell", () => {
    expect(reason(`((cd /tmp) && (${WRITE}))`)).toBe(reason(WRITE));
  });
});

describe("a quoted ) does not end a substitution", () => {
  // bash skips quotes, escapes and nested expansions when it looks for the
  // ) that closes $( or <(. Ending early hides the write after it.
  it.each([
    `echo $(echo ")"; ${WRITE})`,
    `echo $(echo ")" ) ; ${WRITE}`,
    `echo $(echo ')'; ${WRITE})`,
    `echo $(echo \\); ${WRITE})`,
    `echo $(echo $')'; ${WRITE})`,
    `echo $(echo $'\\')'; ${WRITE})`,
    `echo $(echo \${x:-)}; ${WRITE})`,
    `echo $(echo $(echo ")"); ${WRITE})`,
    `echo $(echo \`echo ")"\`; ${WRITE})`,
    `echo "$(echo ")"; ${WRITE})"`,
    `cat <(echo ")"; ${WRITE})`,
    `echo $(( $(: ")"; echo 1) + 1 )); ${WRITE}`,
  ])("denies %p", (command) => {
    expect(reason(command)).toBe(reason(WRITE));
  });

  it.each([
    'echo $(echo ")")',
    "echo $(echo ')') /tmp/a",
    'echo "$(echo ")")"',
  ])("allows %p", (command) => allows(command));
});

describe("a substitution that the matcher must not read past its end", () => {
  // Read too far, the cd inside the substitution reaches the outer `> out`,
  // which then names ~/.isomux/out instead of /tmp/out.
  it.each([
    "cd /tmp && echo $(cd ~/.isomux; echo a) > out",
    "cd /tmp && echo $(cd ~/.isomux; : # it's\n echo a\n) > out",
    "cd /tmp && echo $(cd ~/.isomux; echo `: #`) > out",
  ])("allows %p", (command) => allows(command));
});

describe("a comment inside a substitution", () => {
  // bash reads # at word start in $( ) as a comment to the end of the line,
  // so a quote in it opens nothing and the next line still runs.
  it.each(["'", '"', ")"])("denies the write after a comment with %p", (q) => {
    expect(reason(`echo $(: # ${q}\n ${WRITE}\n)`)).toBe(reason(WRITE));
  });
});

describe("a heredoc in a subshell that starts with ((", () => {
  // Not arithmetic, so the heredoc is real: its body is data and the line
  // after the delimiter runs.
  it.each([
    `((true) && cat <<EOF)\nit's\nEOF\n${WRITE}`,
    `((true) && cat <<EOF)\nit"s\nEOF\n${WRITE}`,
  ])("denies %p", (command) => {
    expect(reason(command)).toBe(reason(WRITE));
  });

  it("keeps a bit shift in arithmetic out of heredoc reading", () => {
    // `<<` in (( )) is a shift; read as a heredoc it would hide the write.
    expect(reason(`(( x = 1 << 2 ))\n${WRITE}`)).toBe(reason(WRITE));
    expect(reason(`echo $(( ( 1 ) << 2 ))\n${WRITE}`)).toBe(reason(WRITE));
    expect(reason(`echo $[1<<2]\n${WRITE}`)).toBe(reason(WRITE));
  });
});

describe("a substitution inside an extglob group", () => {
  it.each([
    `shopt -s extglob; ls @(a|$(${WRITE}))`,
    `echo @(a|$(${WRITE}))`,
    `echo +(a|\`${WRITE}\`)`,
    `echo @(a|$(echo ")"; ${WRITE}))`,
    `echo @(a|>(${WRITE}))`,
    `echo !(a|<(${WRITE}))`,
  ])("denies %p", (command) => {
    expect(reason(command)).toBe(reason(WRITE));
  });

  it("allows a plain group", () => allows("ls @(a|b) /tmp"));
});

describe("a substitution inside an unquoted ${ }", () => {
  // ${x:-WORD} and ${x:=WORD} expand WORD when x is unset, so a command
  // substitution in WORD runs.
  it.each([
    [`echo \${x:-$(${WRITE})}`, WRITE],
    [`: \${x:=\`${WRITE}\`}`, WRITE],
    [`echo \${x:-$(echo "}"; ${WRITE})}`, WRITE],
    ["echo ${x:-$(pkill node)}", "pkill node"],
    ["echo ${x:+$(cat .env)}", "cat .env"],
    // A process substitution in WORD runs too.
    ["echo ${a:-<(pkill -f bun)}", "pkill -f bun"],
    [`echo \${a:->(${WRITE})}`, WRITE],
    [": ${a:=<(cat .env)}", "cat .env"],
  ])("denies %p", (command, bare) => {
    expect(reason(command)).toBe(reason(bare));
  });

  it("allows a plain default", () => allows("ls ${x:-/tmp}"));
});

describe("a name that arithmetic assigns", () => {
  // In ~/.isomux, `> $x` writes there unless $x is still the absolute path.
  const setup = "cd ~/.isomux; x=/tmp/a;";
  const numeric = reason("cd ~/.isomux; x=$((5)); echo hi > $x");

  it("allows the write while x keeps its absolute value", () => {
    allows(`${setup} echo hi > $x`);
  });

  it.each([
    ": $((x = 5))",
    ": $((x=5))",
    ': "$(( x = 5 ))"',
    ": $[x = 5]",
    "(( x = 5 ))",
    "((x++))",
    "((--x))",
    "(( x += 1 ))",
    "(( x <<= 1 ))",
    "(( x[0] = 5 ))",
    "(( y = 1, x = 2 ))",
    "for ((x = 0; x < 1; x++)); do :; done",
    "if (( x = 1 )); then :; fi",
    "let x=5",
    'let "x = 5"',
    "let y=1 x=2",
  ])("denies after %p", (step) => {
    expect(reason(`${setup} ${step}; echo hi > $x`)).toBe(numeric);
  });

  it.each([
    ": $(( x == 5 ))",
    ": $(( x <= 5 ))",
    ": $(( x >= 5 ))",
    ": $(( x != 5 ))",
    ": $(( y = x ))",
    "(( x << 1 ))",
    "let y=x",
  ])("allows after %p, which does not assign x", (step) => {
    allows(`${setup} ${step}; echo hi > $x`);
  });

  it("reads ${x:=$(cmd)} in arithmetic as it does outside", () => {
    expect(reason(`${setup} : $(( \${x:=$(date)} )); echo hi > $x`)).toBe(
      reason(`${setup} : \${x:=$(date)}; echo hi > $x`),
    );
  });

  it("allows a counter in an absolute path", () => {
    allows("i=0; ((i++)); echo hi > /tmp/out$i");
  });
});
