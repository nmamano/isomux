// A line function may run its arguments as text (eval "$1", eval "$*"), so
// the check reads each argument with shell syntax, and all of them joined,
// as a line (task d6c358b2). Where nothing on the line can run text, that
// reading refused plain searches: the joined line lost the quotes of a glob
// (task 9767e455). These commands are classified only; none of them
// execute.

import { describe, expect, it } from "bun:test";
import { evaluateProposedAction } from "./safety-policy.ts";

const decide = (command: string) =>
  evaluateProposedAction({ kind: "shell", command }, { cwd: "/tmp/t-x" })
    .decision;

// Text that does harm when a shell runs it, and no harm as a word.
const HARM = "pkill node";
const SUBSCRIPT = `a[$(${HARM})]`;

describe("an argument is a word where the line runs no text", () => {
  const SEARCHES = [
    'g(){ git grep -n "$1" HEAD -- "$2"; }; g',
    'h(){ grep -n "$1" "$2"; }; h',
  ];
  it.each(
    SEARCHES.flatMap((search) =>
      ["'a\\('", "'a\\.b'", '"a b"'].map(
        (pattern) => `${search} ${pattern} '*.test.ts'`,
      ),
    ),
  )("%s", (line) => {
    expect(decide(line)).toBe("allow");
  });

  // § stands for a pattern that would do harm as a line, and a glob that
  // the joined line would leave without quotes.
  const FORMS = [
    'function h { rg -n "${1}" "${2}"; }; h §',
    'h(){ grep -n "$@"; }\nh §',
    'h(){ grep -n "$1" "$2"; }; cd /tmp/t-x && h § | head -5',
    'cd /tmp/t-x && h(){ grep -n "$1" "$2"; }; h §; echo done',
    'b(){ grep -n "$1" "$2"; }; a(){ b "$1" "$2"; }; a §',
    'h(){ echo "== $PWD"; if grep -q "$1" "$2"; then echo "$1"; fi; }; h §',
    'h(){ while grep -q "$1" "$2"; do return 1; done; }; h §',
    'h(){ cat <<<"$(grep -n "$1" "$2")"; }; h §',
    // Redirects that write no file.
    'h(){ grep -n "$1" "$2" 2>&1; echo "$1" >&2; }; h § 2>/dev/null',
    // The rest of the arguments, and a loop over words of the line.
    'h(){ grep -n "$1" "${@:2}"; }; h §',
    'h(){ for f in a.ts b.ts; do grep -n "$1" "$2" $f; done; }; h §',
    // git's own folder and pager options.
    'g(){ git -C /tmp/t-x --no-pager grep -n "$1" -- "$2"; }; g §',
  ];
  it.each(
    FORMS.map((form) => form.replace("§", () => `'${HARM}' '*.test.ts'`)),
  )("%s", (line) => {
    expect(decide(line)).toBe("allow");
  });

  it.each([
    // A later word that is also a program's name, and a pattern that reads
    // as a function's definition.
    `h(){ grep -n "$1" "$2" "$3"; }; h 'a b' python '*.ts'`,
    `h(){ grep -n "$1" "$2"; }; h 'foo() a' '*.ts'`,
    `h(){ grep -n "$*" f; }; h 'a b' '*.ts'`,
    // Braces and a dash that are no option of git.
    `h(){ rg -n "$1" --glob=*.{ts,tsx} src/{a,b}; }; h 'a b' '*.ts'`,
    // The arguments come from a loop.
    `h(){ grep -rln -- "$1" '*.ts'; }; for s in 'a b' '${HARM}'; do echo "$s: $(h "$s")"; done`,
  ])("%s", (line) => {
    expect(decide(line)).toBe("allow");
  });

  // A parameter in a quoted word with other text (task 106e083e).
  it.each([
    'h(){ echo "x $1"; }; h §',
    'h(){ echo "$1."; }; h §',
    'h(){ echo "$1|${2}|$3"; }; h §',
    'h(){ echo "all: $*, or $@"; }; h §',
    'h(){ rg "$1$2" f; }; h §',
    'h(){ grep -n "$1 = " "$D/$2"; }; h §',
    'h(){ git log "HEAD:$2" --grep "fix: $1"; }; h §',
    'k(){ echo "k $1"; }; h(){ k "h $1"; }; h §',
    // An option of another call.
    'k(){ ls "$1"; }; h(){ echo "$1|$2"; }; h §; k -la',
    'k(){ ls "$1"; }; h(){ echo "$*"; }; h §; k -la "$X"',
  ])("%s", (form) => {
    expect(
      decide(form.replace("§", () => `'${HARM}' '*.test.ts' '&side=before'`)),
    ).toBe("allow");
  });

  it.each([
    'cd /tmp && up(){ echo "$1|$2|$3"; } && up shots/x.png "Settings > Move office, in the old office: before" "&pair=move&side=before"',
    'up(){ echo "x $1"; } && up "a > ~/.isomux/b"',
  ])("%s", (line) => {
    expect(decide(line)).toBe("allow");
  });

  // An unknown $1 in a word of the body gives no name of the line a number,
  // so the call "$t" stays a call (task b264ec06).
  const JSON_ARG = `'{"assignee":"Isomux Worker 8"}'`;
  it.each([
    `t=a; claim(){ curl -s -X POST "localhost:4000/api/tasks/$1/claim" --data-binary "$2"; }; claim "$t" ${JSON_ARG}`,
    `c(){ curl -s "localhost:4000/$1" -d "$2"; }; for t in a b; do c "$t" ${JSON_ARG}; done`,
    `c(){ curl -s "localhost:4000/$1" -d "$2"; }; for t in a b; do c "$t" "{\\"a\\":\\"$t 8\\"}"; done`,
    `c(){ echo "$1 $2"; }; for t in a b; do c "$t" '{"a":"W"}'; done`,
    `c(){ echo "$1 $2"; }; t=a; c "$t" 'a b'`,
  ])("%s", (line) => {
    expect(decide(line)).toBe("allow");
  });
  it.each([
    'c(){ curl -s "localhost:4000/$1" -o "$2"; }; for t in a b; do c "$t" ~/.isomux/tasks.json; done',
    'c(){ curl -s localhost:4000/$1 -o "$2"; }; for t in a b; do c "$t" ~/.isomux/tasks.json; done',
    'c(){ echo "$1" > "$2"; }; t=a; c "$t" ~/.isomux/tasks.json',
    'c(){ "$1" "$2"; }; t=touch; c "$t" ~/.isomux/tasks.json',
  ])("still refuses %s", (line) => {
    expect(decide(line)).toBe("deny");
  });

  it("allows a search helper called on every line of a script", () => {
    const calls = Array.from({ length: 200 }, (_, k) => `h 'a ${k}' '*.ts'`);
    expect(decide([`h(){ grep -n "$1" "$2"; }`, ...calls].join("\n"))).toBe(
      "allow",
    );
  });
});

describe("an argument is still read as a line", () => {
  const run = (body: string, argument = HARM) =>
    `h(){ ${body}; }; h '${argument}'`;
  const KEEPS: [why: string, line: string][] = [
    // A command that runs text.
    ["eval", run('eval "$1"')],
    ["eval of all arguments", `h(){ eval "$*"; }; h 'echo a; pkill' node`],
    [
      "a shell in another function",
      `k(){ echo "$1" | sh; }; h(){ k "$1"; }; h '${HARM}'`,
    ],
    ["a quoted name", run('\\eval "$1"')],
    ["a runner", run('command eval "$1"')],
    ["a pipe to a shell", run('echo "$1" | sh')],
    ["a shell's line", run('sh -c "$1"')],
    ["source", run('source <(echo "$1")')],
    ["trap", run('trap "$1" EXIT')],
    ["an unknown program", run('foo "$1"')],
    ["a script that uses eval", run('zgrep "$1" f')],
    ["a pager option cut short", run('ag --pag "$1" f')],
    ["an unknown git command", run('git foo "$1"')],
    ["a command named by output", run('$(echo "$1")')],
    // Words before a ( or after `function` that name no function.
    ["eval with an empty array", `eval A=(); ${run('eval "$1"')}`],
    ["let with an empty array", `let A=(); ${run('let "$1"', SUBSCRIPT)}`],
    [
      "eval in the body of a function with no braces",
      `function k if eval :; then :; fi; ${run('eval "$1"')}`,
    ],
    [
      "eval before a { that is a word",
      `function k if eval : {; then :; fi; ${run('eval "$1"')}`,
    ],
    // The same name, another program.
    ["a script named as a builtin", run('./echo "$1"')],
    ["a script named as git", run('/tmp/t-x/git log "$1"')],
    ["a script named as a reader", run('./grep "$1" f')],
    [
      "a script named as a function",
      `k(){ echo; }; h(){ ./k "$1"; }; h '${HARM}'`,
    ],
    // A substitution where no command word is.
    ["an input redirect", run('cat < <(eval "$1")')],
    ["a subscript in an input redirect", run('cat < "${a[$1]}"', SUBSCRIPT)],
    ["a here-string", run('cat <<<"$(eval "$1")"')],
    ["a function's own redirect", `h(){ cat; } < <(eval "$1"); h '${HARM}'`],
    ["a heredoc body", `h(){ cat <<E\n$(eval "$1")\nE\n}; h '${HARM}'`],
    // A name that a payload line defines too late.
    [
      "a function outside the payload",
      `h(){ eval "$1"; }; eval 'h "${HARM}"; h(){ echo "$1"; }'`,
    ],
    // An assignment, arithmetic, or an operand read as arithmetic.
    // A program may run the value of a name that no rule knows.
    ["a prefix assignment", run('X="$1" git log')],
    ["an assignment", run('X="$1"; git log')],
    ["test -v", run('test -v "$1"', SUBSCRIPT)],
    ["$(( ))", run('echo "$(( $1 ))"', SUBSCRIPT)],
    ["$[ ]", run('echo "$[ $1 ]"', SUBSCRIPT)],
    ["(( ))", run("(( $1 ))", SUBSCRIPT)],
    ["return in zsh", run('return "$1"', SUBSCRIPT)],
    ["exit in zsh", run('exit "$1"', SUBSCRIPT)],
    // An expansion that is more than the argument as one word.
    ["a subscript", run('echo "${a[$1]}"', SUBSCRIPT)],
    ["a part of an option", run('git grep -O"$1" pat')],
    ["an unquoted argument", run("rg $1 f")],
    ["the last argument", run('echo "$1"; rg $_ f')],
    ["the last argument in quotes", run('echo "$1"; rg "$_" f')],
    ["an option with text", run('git grep "$1" pat', `-O$(${HARM})`)],
    ["an option joined with text", `h(){ rg "$*" f; }; h -n '${HARM}'`],
    [
      "the arguments joined from one on",
      `h(){ rg "\${*:1}" f; }; h -n '${HARM}'`,
    ],
    ["an offset read as arithmetic", run('echo "${@:$1}"', SUBSCRIPT)],
    // A quoted word with other text that is an option, or can become one.
    ["an option in quotes", run('git grep "-O$1" pat')],
    ["a dash before the argument", run('git grep "-$1" pat')],
    ["a file option in quotes", run('git log "--ou$1"')],
    [
      "an option after an empty argument",
      `h(){ git grep "$1-O$2" pat; }; h '' '${HARM}'`,
    ],
    ["an option after an empty name", run('git grep "$X-O$1" pat')],
    [
      "an option from two arguments",
      `h(){ git grep "$1$2" pat; }; h -O '${HARM}'`,
    ],
    [
      "an option from two arguments after an empty name",
      `h(){ git grep "$X$1$2" pat; }; h -O '${HARM}'`,
    ],
    [
      "an option from another function's word",
      `k(){ git grep "$1$2" pat; }; h(){ k -O "$1"; }; h '${HARM}'`,
    ],
    [
      "an option from a glob in another function's word",
      `k(){ rg "$1$3" f; }; h(){ k [-]O x "$1"; }; h '${HARM}'`,
    ],
    [
      "an option from the last of all arguments",
      `h(){ rg "x $@$2" f; }; h a '${HARM}' -O`,
    ],
    ["an option from output", run('git grep "$(echo -O)$1" pat')],
    // A quoted word that is read as more than text.
    ["an unquoted argument between quotes", run('rg "x"$1"y" f')],
    ["a prompt string", run('echo "x ${1@P}"', `$(${HARM})`)],
    ["an indirect name", run('echo "x ${!1}"', SUBSCRIPT)],
    ["a subscript in zsh", run('echo "x $X[$1]"', SUBSCRIPT)],
    [
      "a subscript of an argument in zsh",
      `h(){ echo "x $1[$2]"; }; h a '${SUBSCRIPT}'`,
    ],
    ["a loop over a word with text", run('for x in "a $1"; do rg $x f; done')],
    // A loop that gives a name the text of an argument, or sets a name
    // that changes what a command runs.
    ["a loop with no list", run("for x; do rg $x f; done")],
    ["a loop over the arguments", run('for x in "$@"; do rg $x f; done')],
    ["a loop over output", run('for x in $(echo "$1"); do rg $x f; done')],
    [
      "a loop over folders for programs",
      run('for PATH in /tmp/t-x; do grep "$1" f; done'),
    ],
    [
      "a loop over folders in zsh",
      run('for path in /tmp/t-x; do grep "$1" f; done'),
    ],
    [
      "a loop over joining characters",
      `h(){ for IFS in -; do rg "$*" f; done; }; h '' 'O$(${HARM})'`,
    ],
    // An argument from a loop.
    [
      "a loop around a shell",
      `h(){ echo "$1" | sh; }; for s in a '${HARM}'; do h "$s"; done`,
    ],
    [
      "a loop over an option with text",
      `h(){ rg "$1" f; }; for s in a '-O$(${HARM})'; do h "$s"; done`,
    ],
    // A file that a later command may run.
    ["an output redirect", run('echo "$1" > /tmp/t-x/s')],
    [
      "an output redirect to an argument",
      `h(){ echo "$1" >&"$2"; }; h '${HARM}' /tmp/t-x/s`,
    ],
    // git reads its config from a file that --output can name.
    [
      "a file git writes",
      run('git log --output=/tmp/t-x/s --line-prefix "$1"'),
    ],
    [
      "a file git writes, by an argument",
      `h(){ git log "$@"; }; h --output=/tmp/t-x/s --line-prefix '${HARM}'`,
    ],
    [
      "a file git writes, from a loop",
      run(
        'for o in --output=/tmp/t-x/s; do git log $o --line-prefix "$1"; done',
      ),
    ],
    [
      "a file option from a split loop value",
      run(
        'for o in "-p --output=/tmp/t-x/s"; do git log $o --line-prefix "$1"; done',
      ),
    ],
    [
      "a file option an expansion completes",
      run(
        'for o in output=/tmp/t-x/s; do git log --$o --line-prefix "$1"; done',
      ),
    ],
    [
      "a file option an expansion starts",
      run(
        'for o in --; do git log ${o}output=/tmp/t-x/s --line-prefix "$1"; done',
      ),
    ],
    [
      "a file option a brace completes",
      run('git log -{-output=/tmp/t-x/s,-oneline} --line-prefix "$1"'),
    ],
    ["a file a reader writes", run('zstdcat -f -o /tmp/t-x/s <<<"$1"')],
    ["a redirect that opens to write", run('echo "$1" 1<> /tmp/t-x/s')],
  ];
  it.each(KEEPS)("%s | %s", (_why, line) => {
    expect(decide(line)).toBe("deny");
  });

  // A line of the first group with a glob that is not quoted, and a call
  // that runs its first argument.
  it.each([
    `g(){ git grep -n "$1" HEAD -- "$2"; }; g 'a\\(' *.test.ts`,
    `g(){ git grep -n "$1" HEAD -- $2; }; g 'a\\(' '*.test.ts'`,
    `h(){ grep -n "$1" $2; }; h 'a\\(' '*.ts'`,
    `r(){ "$1" "$2"; }; r 'a\\(' '*.test.ts'`,
  ])("%s", (line) => {
    expect(decide(line)).toBe("deny");
  });
});
