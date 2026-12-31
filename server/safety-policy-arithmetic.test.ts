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

// Where a command starts, bash reads `!(` as `!` and a subshell, even
// after `time`: the subshell runs (task fbfeac7f).
describe("a ! before ( where a command starts", () => {
  it.each([
    `time !(${WRITE})`,
    `time -p !(${WRITE})`,
    `true && !(${WRITE})`,
    `! !(${WRITE})`,
    `if !(${WRITE}); then :; fi`,
    `while !(${WRITE}); do break; done`,
  ])("denies %p", (command) => {
    expect(reason(command)).toBe(reason(WRITE));
  });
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

describe("a name that arithmetic sets indirectly (task ebeef692)", () => {
  // Bash evaluates the value of a name in arithmetic as an expression, and
  // it evaluates [[ ]] integer operands, array subscripts, substring offsets
  // and declare -i assignments too. Each step below gives x a number in
  // bash, so `> $x` then writes in ~/.isomux. The hook need not compute the
  // number: x may hold one, as after x=$((5)).
  const setup = "cd ~/.isomux; x=/tmp/a;";
  const numeric = reason("cd ~/.isomux; x=$((5)); echo hi > $x");
  const after = (step: string) => `${setup} ${step}\necho hi > $x`;

  it.each([
    // The value of a name, followed as an expression.
    "y=x=5; : $((y))",
    "v=x; : $(( $v = 5 ))",
    "y=z; z=x=10; : $((y))",
    "y='a[x=4]'; : $((y))",
    "y=x=5; (( y ))",
    "y=x=5; let y",
    "y=x=5; for ((i = y; i < 0; )); do :; done",
    "y=x=9; [[ $y -eq 9 ]]",
    // A value the hook does not know may name any variable.
    "read y <<< x=5; : $((y))",
    "read <<< x=5; : $((REPLY))",
    // [[ ]] integer operands, on either side of each operator.
    "[[ 1 -eq x=5 ]]",
    "[[ x=5 -ne 1 ]]",
    "[[ 1 -lt x=5 ]]",
    "[[ 1 -le x=5 ]]",
    "[[ 1 -gt x=5 ]]",
    "[[ 1 -ge x=5 ]]",
    '[[ "x=5" -eq 5 ]]',
    // [[ ]] wherever it stands, and each part of a && or || in it.
    "if [[ 1 -eq x=5 ]]; then :; fi",
    "while [[ 1 -eq x=5 ]]; do break; done",
    "! [[ 1 -eq x=5 ]]",
    "time [[ 1 -eq x=5 ]]",
    "f() { [[ 1 -eq x=5 ]]; }; f",
    "[[ ( 1 -eq x=5 ) ]]",
    "[[ 1 -eq 1 && 2 -eq x=5 ]]",
    "[[ 1 -eq 2 || 2 -eq x=5 ]]",
    // Array subscripts, wherever a word names an element.
    "[[ -v a[x=7] ]]",
    "[ -v 'a[x=6]' ]",
    ": ${a[x=5]}",
    ': "${a["x=7"]}"',
    "y=x=5; : ${a[y]}",
    "a[x=5]=1",
    ": ${a[b[1]+(x=5)]}",
    "a=(1 2); unset 'a[x=5]'",
    "printf -v 'a[x=5]' %s 1",
    "y='a[x=4]'; : ${!y}",
    // A name the hook cannot see (a file, command output) may hold one.
    "read y < /tmp/sub; : ${!y}",
    "read y < /tmp/sub; [[ -v $y ]]",
    'read y < /tmp/sub; [ -v "$y" ]',
    "y=$(cat /tmp/sub); [[ -v $y ]]",
    "[[ -v $(cat /tmp/sub) ]]",
    "q='[x=5]'; p=a; [[ -v $p$q ]]",
    // A reference inside an operator the hook does not compute.
    "q='[x=5]'; p=a; [[ -v ${p/a/a$q} ]]",
    "echo hi > /dev/null${a[x=3]}",
    ": <<EOF\n${a[x=5]}\nEOF",
    // Substring offset and length.
    "p=abc; : ${p:x=3}",
    "p=abc; : ${p:1:x=2}",
    ": ${@:x=14}",
    "a=(1 2); : ${a[1]:x=1}",
    "p=abc; n=1; : ${p:${n}:x=2}",
    // An integer attribute makes a later assignment arithmetic.
    "declare -i y; y=x=5",
    "declare -i y=x=5",
    "typeset -i y; y=x=5",
    "declare -ai y; y=x=5",
    "declare -i y; read y <<< x=5",
    // Bash removes quotes and line continuations in an arithmetic body.
    '(( "x" = 5 ))',
    ': $(( "x"=5 ))',
    "(( x\\\n= 5 ))",
  ])("denies after %p", (step) => {
    expect(reason(after(step))).toBe(numeric);
  });

  it.each(["a=([x=5]=1)", "declare -a a=([x=5]=1)", "a+=([x=5]=1)"])(
    "denies after the compound assignment %p",
    (step) => {
      // Any [i]=v element already costs the hook the directory, so the
      // reason is the one x=$((5)) gets on the same line.
      expect(reason(after(step))).toBe(
        reason(`cd ~/.isomux; x=$((5)); ${step}\necho hi > $x`),
      );
    },
  );

  it("denies after a read whose name operand is an expansion", () => {
    // read $y may set any name, as eval does: eval's reason.
    expect(reason(after("y='a[x=5]'; read $y <<< 1"))).toBe(
      reason(after("eval '((x=5))'")),
    );
  });

  it("denies a name that an eval payload's arithmetic sets", () => {
    // eval may set every name its payload assigns, so the write target
    // gets eval's reason, which is stricter than a number.
    expect(reason(after("y=x=5; eval ': $((y))'"))).toBe(
      reason(after("eval '((x=5))'")),
    );
  });

  it("denies a name a loop sets after the arithmetic that may change it", () => {
    // The second pass gives w the number; the hook reads the body once.
    const command =
      "cd ~/.isomux; read y <<< w=5; for i in 1 2; do : $((y)); [ $i = 1 ] && w=/tmp/b; done\necho hi > $w";
    expect(reason(command)).toBe(
      reason("cd ~/.isomux; w=$((5)); echo hi > $w"),
    );
  });

  it.each([
    "n=3; : $((n+1))",
    "y=5; : $((y))",
    "n=3; [[ $n -eq 1 ]]",
    "[[ x=5 == x=5 ]]",
    "a=(1 2); : ${a[0]}",
    "p=abc; : ${p:1:2}",
    "p=abc; : ${p:-x=1}",
    "p=abc; : ${p:+x=1}",
    "p=abc; : ${p:=x=1}",
    "y=z; z=y; : $((y))",
    ": $((LINES + 1))",
  ])("allows after %p, which does not change x", (step) => {
    allows(after(step));
  });

  it.each([
    "cd /tmp; x=/tmp/a; read y <<< x=5; : $((y)); echo hi > $x",
    "cd /tmp; x=/tmp/a; declare -i y; y=x=5; echo hi > $x",
    "cd /tmp; x=/tmp/a; [[ 1 -eq x=5 ]]; echo hi > $x",
  ])("allows a number outside protected state: %p", (command) => {
    allows(command);
  });
});

describe("command output is arithmetic only where bash reads it so (task 2427f95b)", () => {
  // Command output elsewhere on the line (echo $(date), y=$(cmd)) sets no
  // name, so the names the line sets keep their values. Bash does read it
  // as arithmetic in a subscript, as a name, as the value of an integer
  // name, as a value of RANDOM, SRANDOM, OPTIND or HISTCMD (each value
  // those four get is arithmetic), and as a declaration value that bash
  // reads again as an array literal (declare -a a=$(cmd), or any declare
  // of a name that is an array). Each deny step was run in bash 5.2.21 in
  // a scratch folder, with "x=5" (or "([x=6]=1)") as the output, and gave
  // x a number there; each allow step left x as it was.
  const setup = "cd ~/.isomux; x=/tmp/a;";
  const numeric = reason("cd ~/.isomux; x=$((5)); echo hi > $x");
  const after = (step: string) => `${setup} ${step}\necho hi > $x`;
  // The same step where a number in x writes outside protected state.
  const outside = (step: string) => `cd /tmp; x=/tmp/a; ${step}\necho hi > $x`;

  it.each([
    // The four names that read each value as arithmetic, by every setter.
    "OPTIND=$(cat /tmp/sub)",
    "export RANDOM=$(cat /tmp/sub)",
    "SRANDOM=`cat /tmp/sub`",
    "HISTCMD=$(cat /tmp/sub)",
    'read OPTIND <<< "$(cat /tmp/sub)"',
    'read "OPT""IND" <<< "$(cat /tmp/sub)"',
    'printf -v HISTCMD %s "$(cat /tmp/sub)"',
    "for SRANDOM in $(cat /tmp/sub); do :; done",
    // No command output: a file, a literal, a glob (a file named x=5).
    "read OPTIND < /tmp/sub",
    "mapfile -t RANDOM < /tmp/sub",
    "OPTIND='x=5'",
    "for RANDOM in *; do :; done",
    // A declaration value bash reads again as an array literal.
    "declare -a a=$(cat /tmp/sub)",
    "f() { local -a a=$(cat /tmp/sub); }; f",
    "typeset -a a=$(cat /tmp/sub)",
    'declare -a "a=($(cat /tmp/sub))"',
    "b=(); declare b=$(cat /tmp/sub)",
    "declare -a b='([x=6]=1)'",
    "y='([x=6]=1)'; declare -a b=$y",
    "b=(); declare b='([x=6]=1)'",
    // Each way the line may make the name an array.
    "read -a b < /tmp/f; declare b=$(cat /tmp/sub)",
    "mapfile b < /tmp/f; declare b=$(cat /tmp/sub)",
    "b[0]=1; declare b=$(cat /tmp/sub)",
    "eval 'b=()'; declare b=$(cat /tmp/sub)",
    // Command output in a subscript.
    ": ${a[$(cat /tmp/sub)]}",
    ": ${a[`cat /tmp/sub`]}",
    'test -v "a[$(cat /tmp/sub)]"',
    "a[$(cat /tmp/sub)]=1",
  ])("denies after %p", (step) => {
    expect(reason(after(step))).toBe(numeric);
    expect(decide(outside(step)).decision).toBe("allow");
  });

  it.each([
    "echo $(cat /tmp/sub)",
    "echo `cat /tmp/sub`",
    "y=$(cat /tmp/sub)",
    "export F=$(cat /tmp/sub)",
    "f() { local v=$(cat /tmp/sub); }; f",
    "for i in $(cat /tmp/sub); do :; done",
    "case $(cat /tmp/sub) in *) ;; esac",
    // A read of RANDOM is no setter.
    "echo $RANDOM $(cat /tmp/sub)",
  ])("allows after %p, which sets no name", (step) => {
    allows(after(step));
  });

  it("denies after a declaration in an eval payload, which cannot see the line's arrays", () => {
    // eval may set every name its payload numbers: eval's reason.
    expect(reason(after("b=(); eval 'declare b=$(cat /tmp/sub)'"))).toBe(
      reason(after("eval '((x=5))'")),
    );
  });

  // Bash reads such a value again as an array literal, so a $( ) in it
  // runs (bash 5.2.21 ran each one, then reported a bad subscript).
  it.each([
    "declare -a a='([$(touch ~/.isomux/x)]=1)'",
    "declare -ia a='([$(touch ~/.isomux/x)]=1)'",
    "declare -A a='([$(touch ~/.isomux/x)]=1)'",
    "declare -a a='(v $(touch ~/.isomux/x))'",
    "d='([$(touch ~/.isomux/x)]=1)'; declare -a e=$d",
    "b=(); declare b='([$(touch ~/.isomux/x)]=1)'",
  ])("denies the command line in the array literal %p", (command) => {
    expect(reason(command)).toBe(reason("touch ~/.isomux/x"));
    expect(decide(command.replace("~/.isomux/x", "/tmp/t-x/y")).decision).toBe(
      "allow",
    );
  });

  it("allows a payload write through a known name next to command output", () => {
    allows('m=M1; bash -c "echo hi > /tmp/t-x/final-$m.log"; echo $(true)');
    allows(
      'f() { local v=$(date); m=M1; bash -c "echo hi > /tmp/t-x/final-$m.log"; }; f',
    );
  });

  it("denies a payload write through a name set from command output", () => {
    expect(
      reason('m=$(cat f); bash -c "echo hi > /tmp/t-x/final-$m.log"'),
    ).toBe(reason("echo hi > /tmp/t-x/final-$(cat f).log"));
  });
});

describe("an unknown value is arithmetic only where bash reads it so (task b264ec06)", () => {
  // The value of a may be b[x=5], [x=6]=1 or ([x=6]=1). Each deny step gave x
  // a number in bash 5.2.21 with one of them, and no allow step did.
  const setup = "cd ~/.isomux; x=/tmp/a; read a;";
  const numeric = reason("cd ~/.isomux; x=$((5)); echo hi > $x");
  const after = (step: string) => `${setup} ${step}\necho hi > $x`;

  it.each([
    'test -v "$a"',
    'command test -v "$a"',
    "[[ -v $a ]]",
    "[[ $a -eq 1 ]]",
    'let "$a"',
    ': "${!a}"',
    ': "${b:-${!a}}"',
    ': "${x:$a}"',
    ': "${b[$a]}"',
    "b[$a]=1",
    'declare -i n; n="$a"',
    'OPTIND="$a"',
    'read OPTIND <<< "$a"',
    'u(){ test -v "$1"; }; u "$a"',
    'u(){ : "${!1}"; }; u "$a"',
    // A declaration of an array reads its value again.
    'declare -a b="$a"',
    'declare -a "b=$a"',
    'declare -a b="($a)"',
    'declare -a b="${a%q}"',
    // More values than the hook lists.
    `for c in ${Array.from({ length: 40 }, (_, i) => `v${i}`).join(" ")} '([x=6]=1)'; do declare -a b="$c"; done`,
    'b=(); declare b="$a"',
    "b=(); typeset b=$a",
    'b=(); declare b+="$a"',
    'b[0]=1; declare b="$a"',
    'read -a b <<< q; declare b="$a"',
    'f(){ local -a b="$a"; }; f',
    'n="$a"; declare -a b="$n"',
    'u(){ declare -a b="$1"; }; u "$a"',
  ])("denies after %p", (step) => {
    expect(reason(after(step))).toBe(numeric);
  });

  it.each([
    'echo "$a"',
    'echo "x $a"',
    "echo $a",
    'n="$a"',
    'declare n="$a"',
    'read n <<< "$a"',
    'for n in "$a"; do :; done',
    'case "$a" in *) ;; esac',
    '[ "$a" = q ]',
    "[[ $a == q ]]",
    ': "${b:-$a}"',
    'curl -s localhost:4000/x -d "$a"',
    'u(){ echo "$1"; }; u "$a"',
  ])("allows after %p, which sets no name", (step) => {
    allows(after(step));
  });
});
