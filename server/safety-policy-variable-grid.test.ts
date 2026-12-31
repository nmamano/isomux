// The Bash hook's variable tracking as a grid (task b95aeb69): every way bash
// gives a name a value, by every way that value reaches a write target. Each
// cell is tracked or fails closed: the hook denies a write into office state
// as a state write or as a target it cannot resolve, never allows it. The
// controls give the same shape a harmless value and stay allowed, so a cell
// cannot pass by denying everything. These commands are classified only;
// none of them execute.

import { describe, expect, it } from "bun:test";
import { homedir, userInfo } from "os";
import { relative } from "path";
import { STATE_ROOT } from "./config.ts";
import { evaluateProposedAction } from "./safety-policy.ts";

const home = homedir();

function decide(command: string, cwd: string) {
  return evaluateProposedAction({ kind: "shell", command }, { cwd });
}

// The reason paragraph of a denial, without the echoed command or target.
function reason(command: string, cwd: string): string {
  const result = decide(command, cwd);
  if (result.decision !== "deny")
    throw new Error(`not denied from ${cwd}: ${command}`);
  return result.reason.split("\n\n")[1];
}

// The denials a grid cell may get: a write into office state, a target the
// hook cannot resolve, a relative target after a cd it cannot resolve, and
// an unknown word.
const FAIL_CLOSED = [
  reason("cp a ~/.isomux/x", "/tmp"),
  reason('cat > "$X/.isomux/x"', "/tmp"),
  reason("read d; cd $d && echo hi > f", "/tmp"),
  // A word the hook cannot read in a command that may write.
  reason("perl -ne print $(ls a)", "/tmp"),
];

function denies(command: string, cwd: string) {
  expect(FAIL_CLOSED).toContain(reason(command, cwd));
}

function allows(command: string, cwd: string) {
  expect(decide(command, cwd).decision).toBe("allow");
}

// The columns: how a value reaches a write target. D is the word that holds
// the folder (a reference, maybe with text around it). No cd column: the hook
// does not follow a variable in a cd target, so a cd through any variable
// fails closed already.
const SINKS: [string, (d: string) => string][] = [
  ["a redirect", (d) => `echo hi > ${d}/f`],
  ["a quoted redirect", (d) => `echo hi > "${d}/f"`],
  ["a write command operand", (d) => `cp /etc/hostname ${d}/f`],
  ["a tee operand", (d) => `echo hi | tee ${d}/f`],
  ["a derived name", (d) => `w9=${d}; echo hi > $w9/f`],
  ["an append redirect", (d) => `echo hi >> ${d}/f`],
  ["touch", (d) => `touch ${d}/f`],
];

// A family: where the line runs, how it starts, and the word that holds the
// folder. A row's line comes after the start and before the sink.
type Family = { cwd: string; start: string; folder: string; bad: string };

// A full path: x starts harmless, the row gives it the state path.
const PATH: Family = {
  cwd: "/tmp",
  start: "x=/tmp/a; ",
  folder: "$x",
  bad: "$HOME/.isomux",
};
// A short relative value (a number, an option letter) from inside the state
// folder: x starts as an absolute harmless path.
const RELATIVE: Family = {
  cwd: "/tmp",
  start: "cd ~/.isomux; x=/tmp; ",
  folder: "$x",
  bad: "",
};
// The value from before the line, most often empty: from the home folder,
// ${x}.isomux is the state folder when x is empty.
const EMPTY: Family = {
  cwd: home,
  start: "",
  folder: "${x}.isomux",
  bad: "",
};

type Row = [name: string, line: (bad: string) => string];

function grid(family: Family, rows: Row[], folder = family.folder) {
  const cells = rows.flatMap(([row, line]) =>
    SINKS.map(
      ([sink, write]) =>
        [
          row,
          sink,
          `${family.start}${line(family.bad)}${line(family.bad) ? "; " : ""}${write(folder)}`,
        ] as const,
    ),
  );
  it.each(cells)("%s, through %s, fails closed", (_, __, command) =>
    denies(command, family.cwd),
  );
}

describe("the sinks allow a harmless folder", () => {
  // The condition every cell relies on: without the row, the line is allowed.
  it.each(SINKS)("%s", (_, write) => {
    allows(`${PATH.start}${write(PATH.folder)}`, PATH.cwd);
    allows(`${RELATIVE.start}${write(RELATIVE.folder)}`, RELATIVE.cwd);
    allows(`x=/tmp; ${write(EMPTY.folder)}`, EMPTY.cwd);
  });
});

describe("names the hook already follows", () => {
  grid(PATH, [
    ["a plain assignment", (v) => `x=${v}`],
    ["export", (v) => `export x=${v}`],
    ["command declare", (v) => `command declare x=${v}`],
    ["builtin declare", (v) => `builtin declare x=${v}`],
    ["an array", (v) => `x=(${v})`],
    ["declare -a", (v) => `declare -a x=(${v})`],
    ["${x:=}", (v) => `: \${x:=${v}}`],
    ["a for list", (v) => `for x in ${v}; do :; done`],
    ["read", (v) => `read -r x <<< ${v}`],
    ["a literal eval", (v) => `eval "x=${v}"`],
    ["eval with an expansion", (v) => `y=x; eval "$y=${v}"`],
    ["a function", (v) => `f() { x=${v}; }; f`],
    ["a case body", (v) => `case 1 in 1) x=${v};; esac`],
  ]);
});

describe("a setter whose name the hook cannot read counts as eval does", () => {
  grid(PATH, [
    ["read $y", (v) => `y=x; read $y <<< ${v}`],
    ['read -r "$y"', (v) => `y=x; read -r "$y" <<< ${v}`],
    ["builtin read $y", (v) => `y=x; builtin read $y <<< ${v}`],
    ["mapfile $y", (v) => `y=x; mapfile -t $y <<< ${v}`],
    ["readarray $y", (v) => `y=x; readarray -t $y <<< ${v}`],
    ['declare "$y=..."', (v) => `y=x; declare "$y=${v}"`],
    ["declare -g $y=...", (v) => `y=x; declare -g $y=${v}`],
    ['export "$y=..."', (v) => `y=x; export "$y=${v}"`],
    ['readonly "$y=..."', (v) => `y=x; readonly "$y=${v}"`],
    ['typeset "$y=..."', (v) => `y=x; typeset "$y=${v}"`],
    ['command declare "$y=..."', (v) => `y=x; command declare "$y=${v}"`],
    ["a word that holds the assignment", (v) => `y="x=${v}"; declare $y`],
    ["printf -v $y", (v) => `y=x; printf -v "$y" %s ${v}`],
    ["${!y:=}", (v) => `y=x; : \${!y:=${v}}`],
    ["${!y=}", (v) => `y=x; : \${!y=${v}}`],
  ]);
  // local only runs in a function: the write is in the same function.
  it.each(SINKS)('local "$y=...", through %s, fails closed', (_, write) =>
    denies(
      `y=x; f() { x=/tmp/a; local "$y=$HOME/.isomux"; ${write("$x")}; }; f`,
      "/tmp",
    ),
  );
});

describe("a nameref writes the name it refers to", () => {
  grid(PATH, [
    ["declare -n", (v) => `declare -n n=x; n=${v}`],
    ["typeset -n", (v) => `typeset -n n=x; n=${v}`],
    ["a nameref set later", (v) => `declare -n n; n=x; n=${v}`],
    ["a nameref in a cluster", (v) => `declare -gn n=x; n=${v}`],
    ["read through a nameref", (v) => `declare -n n=x; read -r n <<< ${v}`],
    [
      "${n:=} through a nameref",
      (v) => `declare -n n=x; unset n; : \${n:=${v}}`,
    ],
    ["a nameref to an expanded name", (v) => `y=x; declare -n n=$y; n=${v}`],
    [
      "an option cluster with an expansion",
      (v) => `o=n; declare -$o n=x; n=${v}`,
    ],
  ]);
  it.each(SINKS)("local -n, through %s, fails closed", (_, write) =>
    denies(
      `x=/tmp/a; f() { local -n r=$1; r=$HOME/.isomux; }; f x; ${write("$x")}`,
      "/tmp",
    ),
  );
  // Fails closed today.
  grid(RELATIVE, [
    ["arithmetic through a nameref", () => "declare -n n=x; : $((n=5))"],
  ]);
});

describe("a command named by an expansion may be a setter", () => {
  grid(PATH, [
    ["$c declare", (v) => `c=declare; $c x=${v}`],
    ["${y:+declare}", (v) => `y=1; \${y:+declare} x=${v}`],
    ["$c read", (v) => `c=read; $c x <<< ${v}`],
    ["$c printf -v", (v) => `c=printf; $c -v x %s ${v}`],
    ["an unknown command name", (v) => `$CMD x=${v}`],
    // A / inside an operator is not a path in the command name.
    ["${c%/}", (v) => `c=read; \${c%/} x <<< ${v}`],
    ["${c/x/}", (v) => `c=rexad; \${c/x/} x <<< ${v}`],
    // A quoted or escaped } does not end the reference.
    ["an escaped } in the operator", (v) => `c=read; \${c%\\}/} x <<< ${v}`],
    ["a quoted } in the operator", (v) => `c=read; \${c%"}"/} x <<< ${v}`],
    ["a quoted } in a quoted word", (v) => `c=read; "\${c%"}"/}" x <<< ${v}`],
    [
      "a nested reference before a /",
      (v) => `c=read; \${c:-\${b}/} x <<< ${v}`,
    ],
  ]);
});

describe("text bash runs later as a line sets names", () => {
  grid(PATH, [
    ["a trap", (v) => `trap 'x=${v}' DEBUG`],
    // Fails closed today.
    ["a trap with an expansion", () => `t=$(cat /tmp/t); trap "$t" DEBUG`],
    ["a mapfile callback", (v) => `mapfile -C 'x=${v};:' -c 1 arr <<< a`],
  ]);
  it.each(SINKS)("an alias, through %s, fails closed", (_, write) =>
    denies(
      `shopt -s expand_aliases\nalias d=declare\nx=/tmp/a; d x=$HOME/.isomux; ${write("$x")}`,
      "/tmp",
    ),
  );
});

describe("a case attribute changes each later value", () => {
  // bash folds the value at the assignment: these give the home folder's
  // .isomux whenever the home path is lower case.
  const upper = `${home.toUpperCase()}/.ISOMUX`;
  grid(PATH, [
    ["declare -l", () => `declare -l x; x=${upper}`],
    ["typeset -c", () => `typeset -c x; x=${upper}`],
    ["a -l in a cluster", () => `declare -gl x; x=${upper}`],
    ["local -l", () => `f() { local -l x; x=${upper}; z=$x; }; f; x=$z`],
  ]);
});

describe("a name that gets a number or a short word", () => {
  grid(RELATIVE, [
    ["a {x} redirect", () => "exec {x}>/dev/null"],
    ["a {x}< redirect", () => "exec {x}</dev/null"],
    ["a {x} redirect on any command", () => ": {x}>/dev/null"],
    ["getopts $y", () => "y=x; getopts z $y -z"],
    ["wait -p $y", () => "y=x; sleep 0 & wait -n -p $y"],
  ]);
  grid(
    RELATIVE,
    [
      [
        "arithmetic in a loop, read before",
        () => "for i in 1 2; do z=$x; ((x=5)); done",
      ],
    ],
    "$z",
  );
});

describe("an appended value joins the old one", () => {
  // Only the joined value is the state folder: omux alone is harmless.
  grid(PATH, [
    ["x+=", () => "x=$HOME/.is; x+=omux"],
    ['x+="..."', () => 'x=$HOME/.is; x+="omux"'],
    ["x[0]+=", () => "x=$HOME/.is; x[0]+=omux"],
    ["declare x+=", () => "x=$HOME/.is; declare x+=omux"],
    ["export x+=", () => "x=$HOME/.is; export x+=omux"],
    [
      "an element in a compound assignment",
      () => "x=([0]=$HOME/.is [0]+=omux)",
    ],
    ["a nameref +=", () => "x=$HOME/.is; declare -n n=x; n+=omux"],
  ]);
  it.each([
    "cd /tmp; x=~/.is; x+=omux/f; echo hi > $x",
    'cd /tmp; x=~/.is; x+=omux/f; echo hi > "$x"',
    "cd /tmp; x=~/.is; x+=omux; cp /etc/hostname $x/f",
  ])("denies %p", (command) => denies(command, "/tmp"));
  // From the home folder, an append to a name the line never set joins its
  // value from before the line, most often empty. Fails closed today.
  it("joins a name the line never set", () =>
    denies("x+=.isomux; echo hi > $x/f", home));
});

describe("a loop or a function runs its body again", () => {
  grid(
    PATH,
    [
      ["for", (v) => `for i in 1 2; do z=$x; x=${v}; done`],
      ["for after time", (v) => `time -p for i in 1 2; do z=$x; x=${v}; done`],
      ["for ((;;))", (v) => `for ((k=0; k<2; k++)); do z=$x; x=${v}; done`],
      [
        "while",
        (v) => `while :; do z=$x; x=${v}; [ -n "$q" ] && break; q=1; done`,
      ],
      ["until", (v) => `until [ -n "$q" ]; do z=$x; x=${v}; q=$r; r=1; done`],
      [
        "select",
        (v) =>
          `select i in a; do z=$x; x=${v}; [ -n "$q" ] && break; q=1; done`,
      ],
      [
        "a function called after the name changes",
        (v) => `f() { z=$x; }; x=${v}; f`,
      ],
      // Fails closed today; a guard for the fixed-point read.
      ["a trap that reads a name", (v) => `trap 'z=$x' DEBUG; x=${v}; :`],
      // Three links: the value reaches z only in the third iteration.
      [
        "a chain of three in one loop",
        (v) => `for i in 1 2 3; do z=$y; y=$x; x=${v}; done`,
      ],
      [
        "a nested loop",
        (v) => `for i in 1 2; do for j in 1; do z=$x; done; x=${v}; done`,
      ],
    ],
    "$z",
  );
});

describe("a name the line sets may still hold its value from before the line", () => {
  grid(EMPTY, [
    ["a subshell", () => "(x=/tmp)"],
    // This row and x=$x fail closed today; guards for the first-mention scan.
    ["a command substitution", () => "echo $(x=/tmp)"],
    ["a process substitution", () => "cat <(x=/tmp)"],
    ["a later statement in a subshell", () => "(true; x=/tmp)"],
    ["a prefix assignment", () => "x=/tmp true"],
    ["a pipeline part", () => "x=/tmp | cat"],
    ["a background job", () => "x=/tmp &"],
    ["after &&", () => "[ -e /nonexistent ] && x=/tmp"],
    ["after ||", () => "true || x=/tmp"],
    ["an if body", () => "if [ -e /nonexistent ]; then x=/tmp; fi"],
    ["a group in a pipeline", () => "{ x=/tmp; } | cat"],
    ["an assignment that reads the name first", () => "x=$x"],
    ["unset", () => "x=/tmp; unset x"],
    ["unset -v", () => "x=/tmp; unset -v x"],
    ["unset with an expanded name", () => "x=/tmp; y=x; unset $y"],
  ]);
  it.each(SINKS)(
    "a use before the assignment, through %s, fails closed",
    (_, write) => denies(`${write(EMPTY.folder)}; x=/tmp`, home),
  );
  // A payload that runs before the assignment, in this shell or in a child
  // shell, which sees only the names the line exports.
  it.each(SINKS)(
    "an eval before the assignment, through %s, fails closed",
    (_, write) => denies(`eval '${write(EMPTY.folder)}'; x=/tmp`, home),
  );
  it.each(SINKS)(
    "a trap before the assignment, through %s, fails closed",
    (_, write) =>
      denies(`trap '${write(EMPTY.folder)}' DEBUG; x=/tmp; :`, home),
  );
  it.each(SINKS)(
    "a child shell after the assignment, through %s, fails closed",
    (_, write) => denies(`x=/tmp; bash -c '${write(EMPTY.folder)}'`, home),
  );
  it.each(SINKS)(
    "a child shell before the assignment, through %s, fails closed",
    (_, write) => denies(`sh -c '${write(EMPTY.folder)}'; x=/tmp`, home),
  );
  it.each(SINKS)("local with no value, through %s, fails closed", (_, write) =>
    denies(`x=/tmp; f() { local x; ${write(EMPTY.folder)}; }; f`, home),
  );
});

describe("an untracked name may be empty", () => {
  it.each([
    "echo hi > $x.isomux/f",
    'echo hi > "$x.isomux/f"',
    "cp /etc/hostname $x.isomux/",
    "echo hi | tee $x.isomux/f",
    "x=$x.isomux; echo hi > $x/f",
  ])("denies %p from the home folder", (command) => denies(command, home));
});

describe("a for list or an array splits an unquoted reference", () => {
  grid({ cwd: home, start: 'l="/tmp .isomux"; ', folder: "$x", bad: "" }, [
    ["a for list", () => "for x in $l; do :; done"],
    ["a select list", () => "select x in $l; do break; done"],
    ["an array", () => "a=($l); x=${a[1]}"],
    ["declare -a", () => "declare -a a=($l); x=${a[1]}"],
    ["an array append", () => "a=(); a+=($l); x=${a[1]}"],
  ]);
  it.each([
    'IFS=:; l="/tmp:.isomux"; for x in $l; do :; done; echo hi > $x/f',
    'l="/tmp .isomux"; for x in $l; do echo hi > $x/f; done',
    'IFS=$(cat /tmp/i); l="/tmp.isomux"; for x in $l; do :; done; echo hi > $x/f',
  ])("denies %p", (command) => denies(command, home));
});

describe("controls: harmless values stay allowed", () => {
  it.each([
    // A setter with a literal name the write does not use.
    "x=/tmp/a; read -r q <<< /tmp/b; echo hi > $x/f",
    'x=/tmp/a; read -r q <<< "$x"; echo hi > $x/f',
    "x=/tmp/a; read -d '' -r q < /tmp/in; echo hi > $x/f",
    "x=/tmp/a; mapfile -t lines < /tmp/in; echo hi > $x/f",
    "x=/tmp/a; printf -v q %s /tmp/b; echo hi > $x/f",
    "x=/tmp/a; declare q=/tmp/b; echo hi > $x/f",
    "x=/tmp/a; declare -l q; q=ABC; echo hi > $x/f",
    "x=/tmp/a; exec {q}>/dev/null; echo hi > $x/f",
    // A command named by a path is never a builtin.
    'x=/tmp/a; "$VENV"/bin/python run.py > $x/f',
    "x=/tmp/a; c=/usr/bin/env; $c > $x/f",
    // A known command name that sets nothing.
    "x=/tmp/a; c=echo; $c hi > $x/f",
    // Appends, loops and functions with harmless values.
    "x=/tmp/a; x+=/b; echo hi > $x/f",
    "x=/tmp/a; x+=/b; cp /etc/hostname $x/f",
    "d=/tmp/x; for i in 1 2; do echo hi > $d/$i; done",
    "x=/tmp/a; for i in 1 2; do z=$x; x=/tmp/b; done; echo hi > $z/f",
    "x=/tmp/a; f() { z=$x; }; x=/tmp/b; f; echo hi > $z/f",
    "for f in a b; do cp /etc/hostname /tmp/out/$f; done",
    // A command substitution in a heredoc body is no command name.
    "x=/tmp/a; cat <<EOF\ndate $(date)\nEOF\necho hi > $x/f",
  ])("allows %p from /tmp", (command) => allows(command, "/tmp"));
  it.each([
    // A first mention that always runs in this shell.
    "x=/tmp; echo hi > ${x}.isomux/f",
    "export x=/tmp; echo hi > ${x}.isomux/f",
    "x=/tmp; (echo hi > ${x}.isomux/f)",
    "x=/tmp; [ -e /nonexistent ] && x=/var; echo hi > ${x}.isomux/f",
    "x=/tmp; f() { echo hi > ${x}.isomux/f; }; f",
    // Not the state folder, with the name empty.
    "echo hi > $x.isomuxy/f",
    // A quoted list is one field.
    'l="/tmp .isomux"; for x in "$l"; do :; done; echo hi > $x/f',
    'l="/tmp /var/tmp"; for x in $l; do :; done; echo hi > $x/f',
  ])("allows %p from the home folder", (command) => allows(command, home));
});

describe("a value with ~ expanded inside a word is the home folder", () => {
  it.each([
    "echo hi > /tmp/..$HOME/.isomux/f",
    "x=/tmp; echo hi > $x/..$HOME/.isomux/f",
    "x=~/.isomux; echo hi > /tmp/..$x/f",
    "x=/tmp; x+=/..$HOME/.isomux; echo hi > $x/f",
  ])("denies %p", (command) => denies(command, "/tmp"));
  it("allows a path beside the state folder", () =>
    allows("echo hi > /tmp/..$HOME/x/f", "/tmp"));
  // Every tilde prefix, not only ~: bash expanded it at the assignment.
  // ~<own user> is the passwd home, which need not be HOME (a CI run sets
  // HOME elsewhere), so these rows reach the state root from it.
  const own = userInfo();
  const toRoot = relative(own.homedir, STATE_ROOT);
  it.each([
    [
      "x=~<own user>/<state root>; echo hi > /tmp/..$x/f",
      `x=~${own.username}/${toRoot}; echo hi > /tmp/..$x/f`,
    ],
    [
      "x=/tmp/..; x+=~<own user>/<state root>; echo hi > $x/f",
      `x=/tmp/..; x+=~${own.username}/${toRoot}; echo hi > $x/f`,
    ],
  ])("denies %p", (_shape, command) => denies(command, "/tmp"));
  it.each([
    "x=~+/.isomux; echo hi > /tmp/..$x/f",
    "x=/tmp/..; x+=~+/.isomux; echo hi > $x/f",
    // ~- is OLDPWD, which the hook does not follow.
    "cd /tmp; x=~-/.isomux; echo hi > /tmp/..$x/f",
  ])("denies %p from the home folder", (command) => denies(command, home));
  it("allows ~+ inside a word beside the state folder", () =>
    allows("x=~+/x; echo hi > /tmp/..$x/f", "/tmp"));
});

describe("a line read to a fixed point stays fast", () => {
  // Names set in reverse order in one loop: each pass moves the value one
  // link, so the read takes as many passes as the chain has links.
  it("a 30-link chain in one loop", () => {
    const links = Array.from({ length: 30 }, (_, k) => `x${k}=$x${k + 1}`).join(
      "; ",
    );
    const command = `x30=/tmp/a; for i in 1; do ${links}; x30=$HOME/.isomux; done; echo hi > $x0/f`;
    const started = performance.now();
    denies(command, "/tmp");
    expect(performance.now() - started).toBeLessThan(1000);
  });
  // Past VARIABLE_VALUE_CAP passes the read stops: every name the line sets
  // is unresolvable.
  it("a 40-link chain, past the pass cap", () => {
    const links = Array.from({ length: 40 }, (_, k) => `x${k}=$x${k + 1}`).join(
      "; ",
    );
    const command = `x40=/tmp/a; for i in 1; do ${links}; x40=$HOME/.isomux; done; echo hi > $x0/f`;
    const started = performance.now();
    denies(command, "/tmp");
    expect(performance.now() - started).toBeLessThan(1000);
  });
});
