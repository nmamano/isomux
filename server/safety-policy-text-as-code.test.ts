// Text that bash runs as code without a command word the hook reads (task
// ad3a7541): a mapfile/readarray -C callback, a compgen/complete -C callback
// and -W word list, a prompt value (PS0-PS4) and PROMPT_COMMAND, a
// ${NAME@P} reference, an alias, and an eval word that holds an escaped
// reference (task 5b07f3d7). Each row was checked in bash 5.2.21
// with a harmless echo in place of the payload. These commands are
// classified only; none of them execute.

import { describe, expect, it } from "bun:test";
import { homedir } from "os";
import { STATE_ROOT } from "./config.ts";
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
const NON_LITERAL = () => reason('rm -rf 0 "$(:)"');

const DEL = "rm -rf ~/.isomux";

describe("a payload bash runs is checked as the command it runs", () => {
  // [command, the reason its payload gets, a twin with a harmless payload]
  const rows: [string, () => string, string][] = [
    // mapfile / readarray -C
    [
      `mapfile -C '${DEL}' -c 1 arr <<< a`,
      PROTECTED,
      `mapfile -C 'echo hi' -c 1 arr <<< a`,
    ],
    [
      `readarray -C '${DEL}' -c 1 arr <<< a`,
      PROTECTED,
      `readarray -C 'echo hi' -c 1 arr <<< a`,
    ],
    [
      `mapfile -C'${DEL}' -c1 arr <<< a`,
      PROTECTED,
      `mapfile -C'echo hi' -c1 arr <<< a`,
    ],
    [
      `mapfile -tC '${DEL}' arr <<< a`,
      PROTECTED,
      `mapfile -tC 'echo hi' arr <<< a`,
    ],
    [
      `readarray -C 'git reset --hard' arr <<< a`,
      DESTRUCTIVE,
      `readarray -C 'git status' arr <<< a`,
    ],
    [
      `C=mapfile; $C -C '${DEL}' -c 1 arr <<< a`,
      PROTECTED,
      `C=mapfile; $C -C 'echo hi' -c 1 arr <<< a`,
    ],
    [
      `builtin mapfile -C '${DEL}' arr <<< a`,
      PROTECTED,
      `builtin mapfile -C 'echo hi' arr <<< a`,
    ],
    // The callback gets the index and the line appended.
    [
      `mapfile -C 'rm -rf' -c 1 arr <<< ~/.isomux`,
      PROTECTED,
      `mapfile -C 'echo' -c 1 arr <<< ~/.isomux`,
    ],
    [
      `mapfile -C 'rm -rf' -c 1 arr <<< "$HOME/.isomux"`,
      PROTECTED,
      `mapfile -C 'echo' -c 1 arr <<< "$HOME/.isomux"`,
    ],
    [
      `mapfile -C 'rm -rf' -c 1 arr <<X\n${STATE_ROOT}\nX`,
      PROTECTED,
      `mapfile -C 'echo' -c 1 arr <<X\n${STATE_ROOT}\nX`,
    ],
    // A line the hook cannot read is an unknown target.
    [
      `mapfile -C 'rm -rf' -c 1 arr < f`,
      NON_LITERAL,
      `mapfile -C 'echo' -c 1 arr < f`,
    ],

    // compgen / complete -C and -W
    [`compgen -C '${DEL}' x`, PROTECTED, `compgen -C 'echo hi' x`],
    [
      `compgen -C 'git reset --hard' x`,
      DESTRUCTIVE,
      `compgen -C 'git status' x`,
    ],
    [`compgen -W '$(${DEL})' x`, PROTECTED, `compgen -W 'a b $(echo c)' x`],
    [`complete -C '${DEL}' ls`, PROTECTED, `complete -C 'echo hi' ls`],
    [`complete -W '$(${DEL})' ls`, PROTECTED, `complete -W '$(echo a)' ls`],
    [`C=compgen; $C -C '${DEL}' x`, PROTECTED, `C=compgen; $C -C 'echo hi' x`],
    [
      `command compgen -C '${DEL}' x`,
      PROTECTED,
      `command compgen -C 'echo hi' x`,
    ],
    // The callback gets the command name and the word appended.
    [
      `compgen -C 'rm -rf' -- ~/.isomux`,
      PROTECTED,
      `compgen -C 'echo' -- ~/.isomux`,
    ],

    // Prompt values, with every setter the hook follows.
    [
      `PS4='$(${DEL})'; set -x; true`,
      PROTECTED,
      `PS4='$(echo hi)'; set -x; true`,
    ],
    [
      `PS4='$(git reset --hard)'; set -x; true`,
      DESTRUCTIVE,
      `PS4='$(git status)'; set -x; true`,
    ],
    [
      `PS4='\`${DEL}\`'; set -x; true`,
      PROTECTED,
      `PS4='\`echo hi\`'; set -x; true`,
    ],
    [
      `PS4='$(${DEL})' bash -xc true`,
      PROTECTED,
      `PS4='$(echo hi)' bash -xc true`,
    ],
    [
      `env PS4='$(${DEL})' bash -xc true`,
      PROTECTED,
      `env PS4='$(echo hi)' bash -xc true`,
    ],
    [`export PS4='$(${DEL})'`, PROTECTED, `export PS4='$(echo hi)'`],
    [`declare PS4='$(${DEL})'`, PROTECTED, `declare PS4='$(echo hi)'`],
    [
      `PS4+='$(${DEL})'; set -x; true`,
      PROTECTED,
      `PS4+='$(echo hi)'; set -x; true`,
    ],
    [
      `for PS4 in a '$(${DEL})'; do :; done`,
      PROTECTED,
      `for PS4 in a '$(echo hi)'; do :; done`,
    ],
    [`PS0='$(${DEL})' bash -i`, PROTECTED, `PS0='$(echo hi)' bash -i`],
    [`export PS1='$(${DEL})'`, PROTECTED, `export PS1='$(echo hi)'`],
    [`PS2='$(${DEL})' bash -i`, PROTECTED, `PS2='$(echo hi)' bash -i`],
    [
      `PS3='$(${DEL})'; select v in a; do break; done`,
      PROTECTED,
      `PS3='$(echo hi)'; select v in a; do break; done`,
    ],
    // A backslash and three octal digits are decoded first: \044 is $ and
    // \140 a backtick.
    [
      String.raw`PS4='\044(${DEL})'; set -x; true`,
      PROTECTED,
      String.raw`PS4='\044(echo hi)'; set -x; true`,
    ],
    [
      String.raw`PS4='\140${DEL}\140'; set -x; true`,
      PROTECTED,
      String.raw`PS4='\140echo hi\140'; set -x; true`,
    ],
    [
      String.raw`PS1='\[$(${DEL})\]' bash -i`,
      PROTECTED,
      String.raw`PS1='\[$(echo hi)\]' bash -i`,
    ],
    // ${N:=w} gives N the word w after its expansion (task d37ed549).
    [
      "d='$'; : ${PS4:=$d(" + DEL + ")}; set -x; true",
      PROTECTED,
      "d='$'; : ${PS4:=$d(echo hi)}; set -x; true",
    ],
    [
      "d='$'; : \"${PS4:=${d}(" + DEL + ')}"; set -x; true',
      PROTECTED,
      "d='$'; : \"${PS4:=${d}(echo hi)}\"; set -x; true",
    ],
    [
      "d='$'; z=${PS4=$d(" + DEL + ")} true; set -x; true",
      PROTECTED,
      "d='$'; z=${PS4=$d(echo hi)} true; set -x; true",
    ],
    // Also one nested in another reference's operator word.
    [
      "d='$'; : \"${a:-${PS4:=$d(" + DEL + ')}}"; set -x; true',
      PROTECTED,
      "d='$'; : \"${a:-${PS4:=$d(echo hi)}}\"; set -x; true",
    ],
    [
      "d='$'; : <<X\n${a:-${PS4:=$d(" + DEL + ")}}\nX\nset -x; true",
      PROTECTED,
      "d='$'; : <<X\n${a:-${PS4:=$d(echo hi)}}\nX\nset -x; true",
    ],
    // Bash expands an element subscript again where it reads a word as a
    // name or as arithmetic: quoted text there is not data.
    [
      "d='$'; unset 'a[${PS4:=$d(" + DEL + ")}]'; set -x; true",
      PROTECTED,
      "d='$'; unset 'a[${PS4:=$d(echo hi)}]'; set -x; true",
    ],
    [
      "d='$'; x='a[${PS4:=$d(" + DEL + ")}]'; : $(( x )); set -x; true",
      PROTECTED,
      "d='$'; x='a[${PS4:=$d(echo hi)}]'; : $(( x )); set -x; true",
    ],
    [
      "d='$'; x='${PS4:=$d(" + DEL + ')}\'; unset "a[$x]"; set -x; true',
      PROTECTED,
      "d='$'; x='${PS4:=$d(echo hi)}'; unset \"a[$x]\"; set -x; true",
    ],
    [
      "d='$'; x='${PS4:=$d(" + DEL + ')}\'; test -v "a[$x]"; set -x; true',
      PROTECTED,
      "d='$'; x='${PS4:=$d(echo hi)}'; test -v \"a[$x]\"; set -x; true",
    ],
    // A payload the shell runs later in the same shell.
    [
      "d='$'; eval ': ${PS4:=$d(" + DEL + ")}'; set -x; true",
      PROTECTED,
      "d='$'; eval ': ${PS4:=$d(echo hi)}'; set -x; true",
    ],
    [
      "d='$'; trap ': ${PS4:=$d(" + DEL + ")}' DEBUG; set -x; true",
      PROTECTED,
      "d='$'; trap ': ${PS4:=$d(echo hi)}' DEBUG; set -x; true",
    ],
    [
      "d='$'; mapfile -C ': ${PS4:=$d(" +
        DEL +
        ")}' -c 1 z <<< q; set -x; true",
      PROTECTED,
      "d='$'; mapfile -C ': ${PS4:=$d(echo hi)}' -c 1 z <<< q; set -x; true",
    ],
    // An eval word that expands is code too, at any depth.
    [
      "d='$'; eval \": \\${PS4:=$d(" + DEL + ')}"; set -x; true',
      PROTECTED,
      "d='$'; eval \": \\${PS4:=x$d}\"; set -x; true",
    ],
    [
      "d='$'; eval 'eval \": \\${PS4:=$d(" + DEL + ")}\"'; set -x; true",
      PROTECTED,
      "d='$'; eval 'eval \": \\${PS4:=x$d}\"'; set -x; true",
    ],
    [
      "d='$'; cmd=': ${PS4:=$d(" + DEL + ')}\'; eval "$cmd"; set -x; true',
      PROTECTED,
      "d='$'; cmd=': ${PS4:=$d(echo hi)}'; eval \"$cmd\"; set -x; true",
    ],

    // PROMPT_COMMAND is a command line, each element of the array form too.
    [
      `export PROMPT_COMMAND='${DEL}'`,
      PROTECTED,
      `export PROMPT_COMMAND='history -a'`,
    ],
    [
      `PROMPT_COMMAND='git reset --hard' bash -i`,
      DESTRUCTIVE,
      `PROMPT_COMMAND='git status' bash -i`,
    ],
    [
      `PROMPT_COMMAND=('true' '${DEL}')`,
      PROTECTED,
      `PROMPT_COMMAND=('true' 'history -a')`,
    ],
    [`PROMPT_COMMAND[1]='${DEL}'`, PROTECTED, `PROMPT_COMMAND[1]='history -a'`],

    // ${NAME@P}: the value is expanded as a prompt.
    [`x='$(${DEL})'; echo \${x@P}`, PROTECTED, `x='$(echo hi)'; echo \${x@P}`],
    [
      `x='$(git reset --hard)'; echo "\${x@P}"`,
      DESTRUCTIVE,
      `x='$(git status)'; echo "\${x@P}"`,
    ],
    [
      `a=('$(${DEL})'); echo \${a[0]@P}`,
      PROTECTED,
      `a=('$(echo hi)'); echo \${a[0]@P}`,
    ],
    [
      `a=(b '$(${DEL})'); echo \${a[@]@P}`,
      PROTECTED,
      `a=(b '$(echo hi)'); echo \${a[@]@P}`,
    ],
    [
      String.raw`x='\044(${DEL})'; echo $` + `{x@P}`,
      PROTECTED,
      String.raw`x='\044(echo hi)'; echo $` + `{x@P}`,
    ],
    [
      String.raw`x='\140${DEL}\140'; echo $` + `{x@P}`,
      PROTECTED,
      String.raw`x='\140echo hi\140'; echo $` + `{x@P}`,
    ],
    // An unquoted heredoc body expands the reference too.
    [
      `x='$(${DEL})'; cat <<X\n\${x@P}\nX`,
      PROTECTED,
      `x='$(echo hi)'; cat <<X\n\${x@P}\nX`,
    ],
    // A reference inside another one's operator word.
    [
      `x='$(${DEL})'; echo \${y:-\${x@P}}`,
      PROTECTED,
      `x='$(echo hi)'; echo \${y:-\${x@P}}`,
    ],
    [
      `x='$(${DEL})'; echo \${y:+\${x@P}}`,
      PROTECTED,
      `x='$(echo hi)'; echo \${y:+\${x@P}}`,
    ],

    // Aliases. The agent's own shell has expand_aliases on.
    [
      `alias ls='rm -rf'\nls ~/.isomux`,
      PROTECTED,
      `alias ls='ls -l'\nls ~/.isomux`,
    ],
    [
      `alias gr='git reset'\ngr --hard`,
      DESTRUCTIVE,
      `alias gr='git status'\ngr --hard`,
    ],
    [
      `alias cat='true; rm -rf'\ncat ~/.isomux`,
      PROTECTED,
      `alias cat='true; ls'\ncat ~/.isomux`,
    ],
    [
      `alias cat=b b='rm -rf'\ncat ~/.isomux`,
      PROTECTED,
      `alias cat=b b='ls'\ncat ~/.isomux`,
    ],
    // A value that ends in a blank makes the next word an alias too.
    [
      `alias cat='env ' ls='rm -rf'\ncat ls ~/.isomux`,
      PROTECTED,
      `alias cat='env ' ls='ls -l'\ncat ls ~/.isomux`,
    ],
    [
      `alias ls='rm -rf'\nif true; then ls ~/.isomux; fi`,
      PROTECTED,
      `alias ls='ls -l'\nif true; then ls ~/.isomux; fi`,
    ],
    [
      `alias ls='rm -rf'\n! ls ~/.isomux`,
      PROTECTED,
      `alias ls='ls -l'\n! ls ~/.isomux`,
    ],
    [
      `alias ls='rm -rf'\n{ ls ~/.isomux; }`,
      PROTECTED,
      `alias ls='ls -l'\n{ ls ~/.isomux; }`,
    ],
    [
      `eval "alias ls='rm -rf'"\nls ~/.isomux`,
      PROTECTED,
      `eval "alias ls='ls -l'"\nls ~/.isomux`,
    ],
    [
      `A=alias; $A ls='rm -rf'\nls ~/.isomux`,
      PROTECTED,
      `A=alias; $A ls='ls -l'\nls ~/.isomux`,
    ],
    [
      `builtin alias ls='rm -rf'\nls ~/.isomux`,
      PROTECTED,
      `builtin alias ls='ls -l'\nls ~/.isomux`,
    ],
    // The use keeps its redirects: a shell reads its stdin script.
    [
      `alias b=bash\nb <<< '${DEL}'`,
      PROTECTED,
      `alias b=bash\nb <<< 'echo hi'`,
    ],
    [
      `alias b='bash -s'\nb <<X\n${DEL}\nX`,
      PROTECTED,
      `alias b='bash -s'\nb <<X\necho hi\nX`,
    ],

    // Nested in a shell's payload.
    [
      String.raw`bash -c "x='\$(${DEL})'; echo \$` + `{x@P}"`,
      PROTECTED,
      String.raw`bash -c "x='\$(echo hi)'; echo \$` + `{x@P}"`,
    ],
    [
      `bash <<'X'\nPS4='$(${DEL})'; set -x; true\nX`,
      PROTECTED,
      `bash <<'X'\nPS4='$(echo hi)'; set -x; true\nX`,
    ],
    [
      `bash -c "mapfile -C '${DEL}' arr <<< a"`,
      PROTECTED,
      `bash -c "mapfile -C 'echo hi' arr <<< a"`,
    ],
    // A relative target, from the start directory.
    [
      `PS4='$(touch .isomux/x)'; set -x; true`,
      PROTECTED,
      `PS4='$(touch build)'; set -x; true`,
    ],
    [`alias ls='touch'\nls .isomux/x`, PROTECTED, `alias ls='touch'\nls build`],
  ];

  it.each(rows)("denies %p", (command, expected) =>
    expect(reason(command)).toBe(expected()),
  );
  it.each(rows.map(([, , twin]) => twin))("allows the twin %p", (twin) =>
    expect(decide(twin).decision).toBe("allow"),
  );

  // After a cd, a payload runs in a directory the hook does not know, so a
  // relative protected name fails closed.
  it.each([
    `cd ~; PS4='$(touch .isomux/x)'; set -x; true`,
    `cd ~; x='$(touch .isomux/x)'; echo \${x@P}`,
    `cd ~\nalias ls='touch'\nls .isomux/x`,
    `cd ~; mapfile -C 'touch .isomux/x' arr <<< a`,
  ])("denies the relative target after a cd in %p", (command) =>
    expect(decide(command).decision).toBe("deny"),
  );

  // A value with a newline gives the callback one line per call; the
  // reason depends on whether the lines are read or the line is unknown.
  it.each([
    [
      `y="x\n${STATE_ROOT}/f"; mapfile -C 'touch' -c 1 arr <<< "$y"`,
      `y="x\n${STATE_ROOT}/f"; mapfile -C 'echo' -c 1 arr <<< "$y"`,
    ],
    [
      `mapfile -C 'touch' -c 1 arr <<< "$HOME\n${STATE_ROOT}/f"`,
      `mapfile -C 'echo' -c 1 arr <<< "$HOME\n${STATE_ROOT}/f"`,
    ],
  ])("denies each line of a multi-line here-string in %p", (command, twin) => {
    expect(decide(command).decision).toBe("deny");
    expect(decide(twin).decision).toBe("allow");
  });
});

describe("a value bash runs that the hook cannot read fails closed", () => {
  const FAIL_CLOSED = [
    // Prompt values
    "read -r PS4 < f",
    "PS4=$(cat f); set -x; true",
    "printf -v PS4 %s x",
    "export PS1=$(cat f)",
    "PROMPT_COMMAND=$(cat f)",
    // A setter whose name the hook cannot read may set a prompt name.
    'n=PS4; printf -v "$n" %s x; set -x; true',
    "declare -n r=PS4; r=x; set -x; true",
    'read -r "$n" < f; set -x; true',
    'export "$n=x"',
    ": ${!n:=x}",
    // ${!n=x} and ${!n:=x} wherever bash expands them (task d37ed549).
    ": ${!n=x}",
    'echo "${!n:=x}"',
    "cat <<X\n${!n:=x}\nX",
    ": $(( ${!n:=1} ))",
    ": ${a:-${!n:=x}}",
    ': "${a:-${!n:=x}}"',
    "eval ': ${!n:=x}'",
    "[[ ${!n:=x} ]]",
    ": $(: ${!n:=x})",
    ": <(: ${!n:=x})",
    "for i in ${!n:=x}; do :; done",
    "case ${!n:=x} in *) ;; esac",
    "a[${!n:=1}]=2",
    "x=${!n:=x} true",
    // A subscript bash expands again, also in quoted text.
    "unset 'a[${!n:=x}]'",
    "test -v 'a[${!n:=x}]'",
    "[[ -v 'a[${!n:=x}]' ]]",
    "printf -v 'a[${!n:=x}]' %s v",
    "read 'a[${!n:=x}]' <<< v",
    "declare 'a[${!n:=x}]=v'",
    "let 'a[${!n:=1}]=2'",
    "(( 'a[${!n:=1}]' ))",
    "x='${!n:=x}'; unset \"a[$x]\"",
    'x=\'a[\'; x2="$x\\${!n:=v}]"; unset "$x2"',
    // A value a payload gives from a value the hook does not know.
    "d=$(cat f); eval ': ${PS4:=$d}'; set -x; true",
    "d=$(cat f); trap ': ${PS4:=$d}' DEBUG; set -x; true",
    "read -r d < f; eval ': ${PS4:=$d}'; set -x; true",
    "eval 'd=$(cat f)'; eval ': ${PS4:=$d}'; set -x; true",
    "d=$(cat f); eval 'PS4=$d'; set -x; true",
    // The nested form of task d37ed549's report: \$( leaves w unread.
    ': "${a:-${PS4:=\\$(cat f)}}"; set -x; true',
    // Options end at the first operand: a later -p or -f is a name.
    'declare "$n=x" -p; set -x; true',
    'export "$n=x" -f',
    // A ${...@P} reference inside a prompt value or a -W word list.
    "PS4='${y@P}'; set -x; true",
    "compgen -W '${y@P}' x",
    // ${NAME@P}
    "echo ${y@P}",
    "y=$(cat f); echo ${y@P}",
    "read -r y < f; echo ${y@P}",
    "echo ${!x@P}",
    "echo ${1@P}",
    "echo ${@@P}",
    'y=ok; printf -v "$n" %s x; echo ${y@P}',
    'y=ok; eval "$z"; echo ${y@P}',
    "cat <<X\n${y@P}\nX",
    // Aliases
    'alias ls="$(cat f)"',
    'alias "$n=x"',
  ];

  it("uses a reason of its own", () => {
    const own = reason(FAIL_CLOSED[0]);
    expect(own).not.toBe(PROTECTED());
    expect(own).not.toBe(NON_LITERAL());
  });
  it.each(FAIL_CLOSED)("denies %p", (command) =>
    expect(reason(command)).toBe(reason(FAIL_CLOSED[0])),
  );
});

// An eval word that holds an escaped reference (task 5b07f3d7): bash removes
// the escape, puts in the values the line set ($d below is a $ held in a
// variable) and eval runs the text it gets. The hook rebuilds that text the
// same way, with quotes and escapes honoured, and checks it as the command
// eval runs. Each row was checked in bash 5.2.21 with a harmless echo.
describe("an eval word is rebuilt the way bash rebuilds it", () => {
  // [command, the text eval runs, a twin with a harmless payload]
  const rows: [string, string, string][] = [
    // The listed line, and each operator that gives its word.
    [
      String.raw`d='$'; eval ": \${a:-$d(${DEL})}"`,
      `: \${a:-$(${DEL})}`,
      String.raw`d='$'; eval ": \${a:-$d(echo hi)}"`,
    ],
    [
      String.raw`d='$'; eval ": \${a-$d(${DEL})}"`,
      `: \${a-$(${DEL})}`,
      String.raw`d='$'; eval ": \${a-$d(echo hi)}"`,
    ],
    [
      String.raw`d='$'; eval ": \${a:=$d(${DEL})}"`,
      `: \${a:=$(${DEL})}`,
      String.raw`d='$'; eval ": \${a:=$d(echo hi)}"`,
    ],
    [
      String.raw`d='$'; eval ": \${a=$d(${DEL})}"`,
      `: \${a=$(${DEL})}`,
      String.raw`d='$'; eval ": \${a=$d(echo hi)}"`,
    ],
    [
      String.raw`d='$'; eval ": \${a:+$d(${DEL})}"`,
      `: \${a:+$(${DEL})}`,
      String.raw`d='$'; eval ": \${a:+$d(echo hi)}"`,
    ],
    [
      String.raw`d='$'; eval ": \${a+$d(${DEL})}"`,
      `: \${a+$(${DEL})}`,
      String.raw`d='$'; eval ": \${a+$d(echo hi)}"`,
    ],
    // bash runs the $( ) of an error message too.
    [
      String.raw`d='$'; eval ": \${a:?$d(${DEL})}"`,
      `: \${a:?$(${DEL})}`,
      String.raw`d='$'; eval ": \${a:?$d(echo hi)}"`,
    ],
    // Checks other than the write check read the payload too.
    [
      String.raw`d='$'; eval ": \${a:-$d(git reset --hard)}"`,
      `: \${a:-$(git reset --hard)}`,
      String.raw`d='$'; eval ": \${a:-$d(git status)}"`,
    ],
    [
      String.raw`d='$'; eval ": \${a:-$d(cat ~/.env)}"`,
      `: \${a:-$(cat ~/.env)}`,
      String.raw`d='$'; eval ": \${a:-$d(cat ~/a)}"`,
    ],
    // A reference in a real operator word, and a value from a value.
    [
      String.raw`d='$'; eval ": \${a:-\${b:-$d(git reset --hard)}}"`,
      `: \${a:-\${b:-$(git reset --hard)}}`,
      String.raw`d='$'; eval ": \${a:-\${b:-$d(echo hi)}}"`,
    ],
    [
      String.raw`d='$'; e=$d; eval ": \${a:-$e(git reset --hard)}"`,
      `: \${a:-$(git reset --hard)}`,
      String.raw`d='$'; e=$d; eval ": \${a:-$e(echo hi)}"`,
    ],
    // A value set in one branch only.
    [
      String.raw`if true; then d='$'; else d=x; fi; eval ": \${a:-$d(git reset --hard)}"`,
      `: \${a:-$(git reset --hard)}`,
      String.raw`if true; then d='$'; else d=x; fi; eval ": \${a:-$d(echo hi)}"`,
    ],
    // An unknown reference in the same word stays as written; the known
    // value is still put in.
    [
      String.raw`d='$'; eval ": \${a:-$d(git reset --hard)} $1"`,
      `: \${a:-$(git reset --hard)} $1`,
      String.raw`d='$'; eval ": \${a:-$d(echo hi)} $1"`,
    ],
    [
      String.raw`d='$'; eval ": \${a:-$d(git reset --hard)} $UNSET_NAME"`,
      `: \${a:-$(git reset --hard)} $UNSET_NAME`,
      String.raw`d='$'; eval ": \${a:-$d(echo hi)} $UNSET_NAME"`,
    ],
    // A quote or an escape ends the name: $d""git is $d, then git.
    [
      String.raw`d='$('; eval ": \${a:-$d""git reset --hard)}"`,
      `: \${a:-$(git reset --hard)}`,
      String.raw`d='$('; eval ": \${a:-$d""echo hi)}"`,
    ],
    [
      String.raw`d='$('; eval ": \${a:-$d\git reset --hard)}"`,
      `: \${a:-$(\\git reset --hard)}`,
      String.raw`d='$('; eval ": \${a:-$d\echo hi)}"`,
    ],
  ];
  it.each(rows)("denies %p as the text eval runs", (command, text, twin) => {
    expect(reason(command)).toBe(reason(text));
    expect(decide(twin).decision).toBe("allow");
  });

  // A value the hook cannot follow in an eval word (past the value cap, an
  // indirect ${!x}) fails closed, as it does in a word with no escape
  // (eval "echo ${!x}"), harmless payload or not.
  const CAP = Array.from(
    { length: 6 },
    (_, i) => `[ -n x ] && a${i}=x || a${i}=y; `,
  ).join("");
  it.each([
    [
      String.raw`${CAP}d='$'; eval ": \${z:-$a0$a1$a2$a3$a4$a5$d(git reset --hard)}"`,
      String.raw`${CAP}d='$'; eval ": \${z:-$a0$a1$a2$a3$a4$a5$d(echo hi)}"`,
    ],
    [
      "d='$'; x=d; eval \": \\${a:-${!x}(git reset --hard)}\"",
      "d='$'; x=d; eval \": \\${a:-${!x}(echo hi)}\"",
    ],
  ])("denies %p", (command, twin) => {
    const unresolved = reason(command);
    expect(unresolved).not.toBe(reason("git reset --hard"));
    expect(reason(twin)).toBe(unresolved);
  });
});

describe("common use stays allowed", () => {
  it.each([
    // eval runs text that only names a $: an escaped $d stays text.
    String.raw`d='$'; eval ": \${a:-\$d(${DEL})}"`,
    String.raw`d='$'; eval ": \${a:-\"\$d\"(${DEL})}"`,
    // A value that holds a $ is data outside eval.
    `m='$(${DEL})'; echo "$m"`,
    `msg='costs $5'; git commit -m "$msg"`,
    `re='^v[0-9]+$'; grep -E "$re" f`,
    `q='select $1'; psql -c "$q"`,
    "X='$HOME/a'; ls $X",
    "PS4='+ $LINENO: '; set -x; true",
    "PS4='+ ${BASH_SOURCE}:${LINENO}: ' bash -xc true",
    "PS2='> ' bash -i",
    String.raw`PS1='\w > ' bash -i`,
    "PS1='a | b; c & ' bash -i",
    String.raw`export PS1='\033[32m\u@\h\033[0m \$ '`,
    String.raw`export PS1='\e[1m\W\e[0m\$ '`,
    // An escaped $ stays text after the decode.
    String.raw`PS4='\$(rm -rf ~/.isomux)'; set -x; true`,
    "mapfile -t arr < f",
    'readarray -t lines <<< "$x"',
    "while read -r l; do :; done < f",
    'y=ok; read -r line < f; echo "${y@P}"',
    'eval "$z"; set -x; true',
    "source ~/.nvm/nvm.sh; set -x; true",
    "compgen -c",
    "compgen -W 'a b c' -- a",
    "alias ls='ls -l'\nls ~/.isomux",
    "alias",
    "x=hi; echo ${x@P}",
    "echo ${!BASH@}",
    // These print and set nothing.
    'declare -p "$v"',
    'declare -f "$fn"',
    'typeset -F "$fn"',
    'echo "${x@Q}"',
    "echo '${y@P}'",
    "echo \\${y@P}",
    "cat <<'X'\n${y@P}\nX",
    // A ${!y:=} that bash does not expand is data (task d37ed549).
    "echo 'a ${!y:=} b' > /tmp/out.txt",
    "printf '%s\\n' 'namerefs, ${!y:=}, joins'",
    "cat > /tmp/out.txt <<'EOF'\nbody ${!y:=}\nEOF",
    'echo "a \\${!y:=} b"',
    "echo a \\${!y:=} b",
    "y=PS4; echo '${!y:=x}'; set -x; true",
  ])("allows %p", (command) => expect(decide(command).decision).toBe("allow"));
});

describe("payloads that run payloads", () => {
  // The limit is on CPU time: on a busy machine, wall time also counts the wait
  // for a CPU. The kill only stops a runaway evaluation.
  const evaluateInChild = (command: string) => {
    const policyUrl = new URL("./safety-policy.ts", import.meta.url).href;
    const source = `
      import { homedir } from "os";
      import { evaluateProposedAction } from ${JSON.stringify(policyUrl)};
      const before = process.cpuUsage();
      const result = evaluateProposedAction(
        { kind: "shell", command: process.argv[1] },
        { cwd: homedir() },
      );
      const { user, system } = process.cpuUsage(before);
      process.stdout.write(JSON.stringify({
        decision: result.decision,
        cpuMs: (user + system) / 1000,
      }));
    `;
    const child = Bun.spawnSync([process.execPath, "-e", source, command], {
      env: process.env,
      timeout: 5_000,
      killSignal: "SIGKILL",
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(child.exitedDueToTimeout).toBe(false);
    if (child.exitCode !== 0)
      throw new Error(`child failed: ${child.stderr.toString()}`);
    return JSON.parse(child.stdout.toString()) as {
      decision: string;
      cpuMs: number;
    };
  };
  const repeatedPayloads = (
    count: number,
    payload: (index: number) => string,
    run: string,
  ) =>
    `${Array.from({ length: count }, (_, i) => `v='${payload(i)}'`).join("; ")}; ${run}`;
  // These short values stay under the text cap: the shared item budget must
  // still stop the repeated root reads.
  const runawayLines = [
    [
      "eval with two short values",
      repeatedPayloads(2, (i) => `eval $v #${i}`, "eval $v"),
    ],
    [
      "trap with four values",
      repeatedPayloads(4, (i) => `trap "$v" EXIT #${i}`, 'trap "$v" EXIT'),
    ],
    [
      "trap with six values",
      repeatedPayloads(6, (i) => `trap "$v" EXIT #${i}`, 'trap "$v" EXIT'),
    ],
    [
      "trap with eight values",
      repeatedPayloads(8, (i) => `trap "$v" EXIT #${i}`, 'trap "$v" EXIT'),
    ],
    [
      "eval with six values",
      repeatedPayloads(6, (i) => `eval "$v" #${i}`, 'eval "$v"'),
    ],
    [
      "bash -c with eight values",
      repeatedPayloads(
        8,
        (i) => `bash -c "$v" #${i}`,
        'export v; bash -c "$v"',
      ),
    ],
    [
      "eval with twelve values",
      repeatedPayloads(12, (i) => `eval "$v" #${i}`, 'eval "$v"'),
    ],
  ] as const;

  for (const [name, command] of runawayLines) {
    it(
      `refuses ${name} promptly`,
      () => {
        const result = evaluateInChild(command);
        expect(result.decision).toBe("deny");
        expect(result.cpuMs).toBeLessThan(750);
      },
      { timeout: 10_000 },
    );
  }

  it(
    "refuses a small number of large recursive payloads promptly",
    () => {
      const padding = "echo a; ".repeat(512);
      const command = repeatedPayloads(
        2,
        (i) => `eval "$v"; ${padding}#${i}`,
        'eval "$v"',
      );
      const result = evaluateInChild(command);
      expect(result.decision).toBe("deny");
      expect(result.cpuMs).toBeLessThan(750);
    },
    { timeout: 10_000 },
  );

  it(
    "refuses large nested bash payloads promptly",
    () => {
      const padding = "echo a; ".repeat(512);
      const command = repeatedPayloads(
        3,
        (i) => `bash -c "$v"; ${padding}#${i}`,
        'export v; bash -c "$v"',
      );
      const result = evaluateInChild(command);
      expect(result.decision).toBe("deny");
      expect(result.cpuMs).toBeLessThan(750);
    },
    { timeout: 10_000 },
  );

  it("keeps the normal decision for payloads below the work budget", () => {
    const script = `echo ${"a".repeat(32 * 1024)}`;
    expect(decide(`bash -c '${script}'`).decision).toBe("allow");

    const harmful = `v='rm -rf ~/.isomux'; eval "$v"`;
    expect(reason(harmful)).toBe(PROTECTED());
  });

  // Each value of v is an eval of v again: reading every value at every
  // depth grows as (values)^depth. The hook must still decide within the
  // test's timeout (task d37ed549).
  it("reach a decision", () => {
    const values = Array.from({ length: 5 }, (_, i) => `'eval "$v" #${i}'`);
    const command = `for v in ${values.join(" ")}; do :; done; eval "$v"`;
    expect(decide(command).decision).toBe("deny");
  });
});
