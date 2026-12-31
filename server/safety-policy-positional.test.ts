// The write check reads the positional parameters ($1, "$@") with the values
// the line gives them (task dc5aeeec): the operands of every set on the
// level when one runs first, a -c line's data words, and the arguments of
// every call of a line function: literal ones, ones made of the caller's own
// parameters (task 2e62149a), and ones made of names the hook knows (task
// 4998c206). A use that may see a value the hook does not know stays unknown,
// as before. Each row compares the line with a twin that writes the values as
// literal words (or with the bare use, for an unknown value), so the test does
// not depend on the reason text. These commands are classified only; none of
// them execute.

import { describe, expect, it } from "bun:test";
import { dirname } from "path";

import { STATE_ROOT } from "./config.ts";
import { evaluateProposedAction } from "./safety-policy.ts";

const CWD = "/tmp/t-x";
// Safe targets. Not /tmp/<name>: the test state root is under /tmp.
const A = "/tmp/t-x/a";
const B = "/tmp/t-x/b";
const S = STATE_ROOT;
const ABOVE = dirname(STATE_ROOT);

function decide(command: string) {
  return evaluateProposedAction({ kind: "shell", command }, { cwd: CWD });
}

// The reason paragraph of a denial (not the command or target it names), or
// the decision.
function outcome(command: string): string {
  const result = decide(command);
  if (result.decision !== "deny") return result.decision;
  const reason = result.reason
    .split("\n\n")
    .find((part) => part.startsWith("Reason:"));
  if (!reason) throw new Error(`no reason paragraph: ${command}`);
  return reason;
}

const UNKNOWN_WRITE = outcome('touch "$1"');
const UNKNOWN_FIND = outcome('find "$@" -delete');
const UNKNOWN_WORD = outcome(`find ${A} "$1"`);
const STATE = outcome(`touch ${STATE_ROOT}/x`);
expect([UNKNOWN_WRITE, UNKNOWN_FIND, UNKNOWN_WORD]).not.toContain("allow");

// [line, twin]: the line gets the twin's decision and reason.
type Row = [string, string];

// Test names stay the same from run to run.
const named = (line: string) => line.split(STATE_ROOT).join("<state root>");

function same(rows: Row[], expected: "allow" | "state" | "unknown") {
  for (const [line, twin] of rows)
    it(named(line), () => {
      const want = outcome(twin);
      // The condition each group is about holds for its twin.
      if (expected === "allow") expect(want).toBe("allow");
      if (expected === "state") expect(want).toBe(STATE);
      if (expected === "unknown")
        expect([UNKNOWN_WRITE, UNKNOWN_FIND, UNKNOWN_WORD]).toContain(want);
      expect(outcome(line)).toBe(want);
    });
}

describe("known positional parameters are read as their values", () => {
  same(
    [
      // The task's lines.
      [
        `set -- ${A} ${B}; find "$@" -exec grep x {} +`,
        `find ${A} ${B} -exec grep x {} +`,
      ],
      [
        `f(){ find "$@" -exec grep x {} +; }; f ${A} ${B}`,
        `find ${A} ${B} -exec grep x {} +`,
      ],
      [
        `bash -c 'find "$@" -exec grep x {} +' _ ${A} ${B}`,
        `find ${A} ${B} -exec grep x {} +`,
      ],
      // Every writer, not only find.
      [`set -- ${A}; touch "$1"`, `touch ${A}`],
      [`set -e -- ${A}; touch "\${1}"`, `touch ${A}`],
      [`f(){ touch "$@"; }; f ${A}`, `touch ${A}`],
      [`bash -c 'touch "$1/x"' _ ${A}`, `touch ${A}/x`],
      [`bash -c 'f(){ touch "$1"; }; f ${A}'`, `touch ${A}`],
      // A case before the set leaves it first.
      [`case x in a) :;; esac; set -- ${A}; touch "$1"`, `touch ${A}`],
      // Words the outer shell expands: a find list, an xargs command and a
      // redirect target.
      [
        `set -- ${B}; find ${A} -exec cp {} "$1" \\;`,
        `find ${A} -exec cp {} ${B} \\;`,
      ],
      [`set -- ${A}; echo hi > "$1"`, `echo hi > ${A}`],
    ],
    "allow",
  );
});

describe("a function passes its parameters on to another", () => {
  same(
    [
      [`b(){ touch "$1"; }; a(){ b "$1"; }; a ${A}`, `touch ${A}`],
      [`a(){ b "$1"; }; b(){ touch "$1"; }; a ${A}`, `touch ${A}`],
      // A ~ in quotes is a name in the folder, not home.
      [`b(){ touch "$1"; }; a(){ b "~/$1"; }; a .isomux/x`, "touch ./~/x"],
      // A body that never runs gives its callee no value.
      [`b(){ touch "$1"; }; a(){ b "$1"; }; b ${A}`, `touch ${A}`],
    ],
    "allow",
  );
  same(
    [
      [`b(){ touch "$1"; }; a(){ b "$1"; }; a ${S}/x`, `touch ${S}/x`],
      [`a(){ b "$1"; }; b(){ rm -rf "$1"; }; a ${S}/x`, `rm -rf ${S}/x`],
      // Two parameters in one word.
      [`b(){ touch "$1"; }; a(){ b "$1$2"; }; a ${S} /x`, `touch ${S}/x`],
      // One of two calls of the outer function.
      [`b(){ touch "$1"; }; a(){ b "$1"; }; a ${A}; a ${S}/x`, `touch ${S}/x`],
      // bash expands ~ in the caller's word, before the parameter.
      [
        'b(){ touch "$1"; }; a(){ b ~/.isomux/"$1"; }; a x',
        "touch ~/.isomux/x",
      ],
    ],
    "state",
  );
  same(
    [
      // One call of the chain has a value the hook does not know.
      [`b(){ touch "$1"; }; a(){ b "$1"; }; a ${A}; a "$x"`, 'touch "$1"'],
      [`b(){ touch "$1"; }; a(){ b "$x"; }; a ${A}`, 'touch "$1"'],
      // Unquoted, one value may become any number of words.
      [`b(){ touch "$1"; }; a(){ b $1; }; a ${A}`, 'touch "$1"'],
      // Lists that never end: one grows in text, one doubles in words.
      [`f(){ touch "$1"; f "$1/x"; }; f ${A}`, 'touch "$1"'],
      [`f(){ touch "$1"; f "$@" "$@"; }; f ${A}`, 'touch "$1"'],
    ],
    "unknown",
  );
});

describe("an argument made of names the hook knows has their values", () => {
  const CURL = "curl -s localhost:4000/a";
  same(
    [
      // The task's lines: a loop or one value, with and without quotes.
      [
        `c(){ curl -s localhost:4000/$1 -d "$2"; }; for t in a b; do c "$t" '{"a":"W 8"}'; done`,
        `${CURL} -d '{"a":"W 8"}'`,
      ],
      ["c(){ curl -s localhost:4000/$1; }; t=a; c $t", CURL],
      [
        'c(){ curl -s localhost:4000/$1; }; for t in a b; do c "$t"; done',
        CURL,
      ],
      ["f(){ sed -n 1,5p $1; }; for t in a b; do f $t; done", "sed -n 1,5p a"],
      ["f(){ git show $1; }; for t in a b; do f $t; done", "git show a"],
      // Text around the name, and a name in JSON.
      [
        "f(){ sed -n 1,5p $1; }; for t in a b; do f src/${t}.ts; done",
        "sed -n 1,5p src/a.ts",
      ],
      [
        'c(){ curl -s localhost:4000/$1 -d "$2"; }; for t in a b; do c $t "{\\"a\\":\\"$t\\"}"; done',
        `${CURL} -d '{"a":"a"}'`,
      ],
      // Next to a parameter of the caller, and passed on by it.
      ['f(){ touch "$1" "$2"; }; g(){ f "$1" "$t"; }; t=b; g a', "touch a b"],
      ['f(){ touch "$1"; }; g(){ f "$1"; }; t=a; g "$t"', "touch a"],
      // A ~ written before the name is home: one value each, in any folder.
      [
        'f(){ touch "$1"; }; cd "$X"; for t in a b; do f ~/x/$t; done',
        'cd "$X"; touch ~/x/a',
      ],
      // More than half as many values as the hook keeps.
      [
        `f(){ touch "$1"; }; for t in ${Array.from({ length: 20 }, (_, k) => `a${k}`).join(" ")}; do f $t; done`,
        "touch a0",
      ],
      // Names the hook knows without the line.
      ['f(){ touch "$1"; }; f "$PWD/x"', 'touch "$PWD/x"'],
      ['f(){ touch "$1"; }; f $HOME/x', "touch $HOME/x"],
    ],
    "allow",
  );
  same(
    [
      // One value of several.
      [`f(){ touch $1; }; for t in a ${S}/x; do f $t; done`, `touch ${S}/x`],
      [
        `f(){ touch "$1"; }; g(){ f "$1"; }; for t in a ${S}/x; do g "$t"; done`,
        `touch ${S}/x`,
      ],
      ["f(){ touch $1; }; t=x; f ~/.isomux/$t", "touch ~/.isomux/x"],
      ['f(){ touch "$1"; }; f "$HOME/.isomux/x"', "touch ~/.isomux/x"],
      // An empty value without quotes gives no argument.
      [`f(){ touch "$1"; }; t=; f $t ${S}/x`, `touch ${S}/x`],
      // The value may be a name in the folder that starts with ~, not home.
      [
        `cd ${S}; f(){ touch "$1"; }; t='~/x'; f "$t"`,
        `cd ${S}; touch './~/x'`,
      ],
    ],
    "state",
  );
  same(
    [
      // The hook does not know the name, or not every value it may have.
      ["f(){ touch $1; }; f $X", 'touch "$1"'],
      ["f(){ touch $1; }; t=a; f $t; f $X", 'touch "$1"'],
      [`f(){ find ${A} "$1"; }; f b; read t; f "$t"`, `find ${A} "$1"`],
      [
        `f(){ find ${A} "$1"; }; f b; printf -v t %s -delete; f "$t"`,
        `find ${A} "$1"`,
      ],
      ["f(){ touch $1; }; for t in a $(ls); do f $t; done", 'touch "$1"'],
      ["f(){ touch $1; }; for t in *; do f $t; done", 'touch "$1"'],
      // A name that gets its value from a parameter, in another function.
      [`f(){ touch $1; }; g(){ t="$1"; }; t=a; g ${S}/x; f $t`, 'touch "$1"'],
      // A value that may be an option, or more than one word.
      ["f(){ touch $1; }; for t in a -c; do f $t; done", 'touch "$1"'],
      ['f(){ touch $1; }; for t in a "b c"; do f "$t"; done', 'touch "$1"'],
      ["f(){ touch $1; }; IFS=:; t=a:b; f $t", 'touch "$1"'],
      // bash gives the loop -c and b, not the word as written.
      ['f(){ touch "$1"; }; for t in {-c,b}; do f "$t"; done', 'touch "$1"'],
      // bash gives //home/..., not the ~ after the /.
      ['f(){ touch "$1"; }; t=~/.isomux/x; f /$t', 'touch "$1"'],
      // After a directory change, $PWD is another folder.
      [`f(){ touch $1; }; cd ${S}; d=$PWD/a; f $d`, 'touch "$1"'],
      [`f(){ touch "$1"; }; cd ${S}; f "$PWD/a"`, 'touch "$1"'],
    ],
    "unknown",
  );
  it("the read rules see the value too", () => {
    const want = outcome("cat .env");
    expect(want).not.toBe("allow");
    expect(outcome("f(){ cat $1; }; for t in .env; do f $t; done")).toBe(want);
  });
});

describe("a function's parameters are those of its own calls", () => {
  same(
    [
      [`f(){ touch "$1"; }; g(){ echo "$1"; }; f ${A}; g ${S}/x`, `touch ${A}`],
      // The top level has its own too, and a set in a body gives it none.
      [`g(){ echo "$1"; }; set -- ${A}; g ${S}/x; touch "$1"`, `touch ${A}`],
      [
        `g(){ set -- ${S}/x; echo "$1"; }; set -- ${A}; g; touch "$1"`,
        `touch ${A}`,
      ],
      // Commands the walk builds from a node read the node's values.
      [
        `f(){ echo hi > "$1"; }; g(){ echo "$1"; }; f ${A}; g ${S}/x`,
        `echo hi > ${A}`,
      ],
      [
        `f(){ find ${B} -exec touch "$1" \\; ; }; g(){ echo "$1"; }; f ${A}; g ${S}/x`,
        `find ${B} -exec touch ${A} \\;`,
      ],
      [
        `f(){ echo x | xargs touch "$1"; }; g(){ echo "$1"; }; f ${A}; g ${S}/x`,
        `echo x | xargs touch ${A}`,
      ],
    ],
    "allow",
  );
  same(
    [
      [
        `f(){ find ${B} -exec touch "$1" \\; ; }; g(){ echo "$1"; }; f ${S}/x; g ${A}`,
        `find ${B} -exec touch ${S}/x \\;`,
      ],
      [
        `f(){ echo x | xargs touch "$1"; }; g(){ echo "$1"; }; f ${S}/x; g ${A}`,
        `echo x | xargs touch ${S}/x`,
      ],
      [
        `f(){ local p="$1"; touch "$p"; }; g(){ echo "$1"; }; f ${S}/x; g ${A}`,
        `touch ${S}/x`,
      ],
      [
        `f(){ for p in "$@"; do touch "$p"; done; }; g(){ echo "$1"; }; f ${A} ${S}/x; g ${A}`,
        `touch ${S}/x`,
      ],
      // A name defined twice: each body may see each call, also one with a
      // list of its own.
      [
        `f(){ touch "$1"; set -- ${A}; }; f ${S}/x; f(){ echo "$1"; }; f ${A}`,
        `touch ${S}/x`,
      ],
      // A name set inside a substitution, after a command of another place.
      [
        `set -- ${A}; f(){ y=$(p="$1"; touch "$p"); }; f ${S}/x; echo "$1"`,
        `touch ${S}/x`,
      ],
    ],
    "state",
  );
});

describe("a protected value is refused for its real reason", () => {
  same(
    [
      [`set -- ${S}; find "$@" -delete`, `find ${S} -delete`],
      [`set -- ${A} ${S}; find "$@" -delete`, `find ${A} ${S} -delete`],
      [`f(){ find "$@" -delete; }; f ${A}; f ${S}`, `find ${S} -delete`],
      // A call in another function's body.
      [`g(){ f ${S}; }; f(){ touch "$1"; }; f ${A}; g`, `touch ${S}`],
      [`bash -c 'find "$@" -delete' _ ${S}`, `find ${S} -delete`],
      [`bash -c 'touch "$1/x"' _ ${S}`, `touch ${S}/x`],
      // Every set of the level counts, not only the last one.
      [`set -- ${S}; set -- ${A}; touch "$1"`, `touch ${S}`],
      // A set in a function body gives the body's parameters.
      [`f(){ set -- ${S}/x; touch "$1"; }; f ${A}`, `touch ${S}/x`],
      // An empty list: find starts at the folder it runs in.
      [`set --; cd ${S} && find "$@" -delete`, `cd ${S} && find . -delete`],
      // Words the outer shell expands.
      [
        `set -- ${S}; find ${A} -exec touch "$1" \\;`,
        `find ${A} -exec touch ${S} \\;`,
      ],
      [`set -- ${S}/x; echo hi > "$1"`, `echo hi > ${S}/x`],
      [`set -- ${S}; echo x | xargs touch "$1"`, `echo x | xargs touch ${S}`],
      // A known value can be the option that makes a word the target.
      [`set -- -t ${S}; cp "$@" ${A}`, `cp -t ${S} ${A}`],
      // A tilde operand is read as the static reader reads one.
      [`set -- ~/.isomux; find "$@" -delete`, `find ~/.isomux -delete`],
    ],
    "state",
  );
});

describe("a known value expands as a variable's value does", () => {
  // [positional use, the same value through a variable]
  same(
    [
      // Unquoted: split on IFS, and a glob. An operand with a blank is also
      // read as a line (task ad6eac41), so the split uses another IFS.
      [`IFS=:; set -- '${A}:${S}'; touch $1`, `IFS=:; v='${A}:${S}'; touch $v`],
      [`set -- '${ABOVE}/*'; touch $1`, `v='${ABOVE}/*'; touch $v`],
    ],
    "state",
  );
  same(
    [
      [`set -- '${A} ${B}'; touch $1`, `v='${A} ${B}'; touch $v`],
      // Quoted: one word, no glob.
      [
        `IFS=:; set -- '${A}:${S}'; touch "$1"`,
        `IFS=:; v='${A}:${S}'; touch "$v"`,
      ],
      [`set -- '${A}/*'; touch "$1"`, `v='${A}/*'; touch "$v"`],
    ],
    "allow",
  );
  it("a value that starts with - is read as a variable's", () => {
    expect(outcome(`set -- -delete; find ${A} "$@"`)).toBe(
      outcome(`v=-delete; find ${A} "$v"`),
    );
  });
});

describe("a use that may see another value stays unknown", () => {
  same(
    [
      // No value at the top level, or not for certain before the use.
      ['find "$@" -delete', 'find "$@" -delete'],
      [`touch "$1"; set -- ${A}`, 'touch "$1"'],
      [`false && set -- ${A}; touch "$1"`, 'touch "$1"'],
      [`set -- ${A} | cat; touch "$1"`, 'touch "$1"'],
      [`(set -- ${A}); touch "$1"`, 'touch "$1"'],
      [`if x; then set -- ${A}; fi; touch "$1"`, 'touch "$1"'],
      // A case pattern's ) closes no subshell.
      [`case x in a) :;; esac; (:; set -- ${A}); touch "$1"`, 'touch "$1"'],
      [
        `bash -c 'case x in a) :;; esac; (:; set -- ${A}); touch "$1"' _ "$X"`,
        'touch "$1"',
      ],
      // A set that fails keeps the parameters (checked in bash 5.2): an
      // option bash does not know, a redirect it cannot open, a function
      // or a disabled builtin in its place.
      [`bash -c 'set -o zzz -- ${A}; touch "$1"' _ "$X"`, 'touch "$1"'],
      [`bash -c 'set -Q -- ${A}; touch "$1"' _ "$X"`, 'touch "$1"'],
      [`bash -c 'set -- ${A} < ${B}/no; touch "$1"' _ "$X"`, 'touch "$1"'],
      // A copy of a descriptor that is not open fails too.
      [`bash -c 'set -- ${A} <&7; touch "$1"' _ "$X"`, 'touch "$1"'],
      [`bash -c 'set -- ${A} 2>&7; touch "$1"' _ "$X"`, 'touch "$1"'],
      [`bash -c 'set(){ :; }; set -- ${A}; touch "$1"' _ "$X"`, 'touch "$1"'],
      [`bash -c 'enable -n set; set -- ${A}; touch "$1"' _ "$X"`, 'touch "$1"'],
      // A set with no operand and no -- keeps the parameters.
      ['set -e; find "$@" -delete', 'find "$@" -delete'],
      ['set -; find "$@" -delete', 'find "$@" -delete'],
      ['set -o pipefail; find "$@" -delete', 'find "$@" -delete'],
      ['set; find "$@" -delete', 'find "$@" -delete'],
      // The level may change them where the hook cannot see.
      [`set -- ${A}; shift; touch "$1"`, 'touch "$1"'],
      [`set -- $(x) ${A}; touch "$1"`, 'touch "$1"'],
      [`set -- ${A}; eval "$c"; touch "$1"`, 'touch "$1"'],
      [`set -- ${A}; source ${B}; touch "$1"`, 'touch "$1"'],
      [`set -- ${A}; $c; touch "$1"`, 'touch "$1"'],
      // A function the line may call with words it cannot see.
      ['f(){ touch "$1"; }', 'touch "$1"'],
      [`f(){ touch "$1"; }; f ${A}; f "$x"`, 'touch "$1"'],
      // A body that runs its arguments calls f again with other words.
      [`f(){ touch "$2"; "$@"; }; f f x ${A}`, 'touch "$1"'],
      [`f(){ touch "$2"; $1 "\${@:2}"; }; f f x ${A}`, 'touch "$1"'],
      [`command_not_found_handle(){ touch "$2"; }; zzz ${A}`, 'touch "$1"'],
      [
        `command_not_found_handle(){ touch "$2"; }; command_not_found_handle x ${A}; zzz ${B}`,
        'touch "$1"',
      ],
      [
        `f(){ touch "$2"; }; f x ${A}; mapfile -C f -c 1 a < ${B}`,
        'touch "$1"',
      ],
      [`f(){ touch "$1"; }; f ${A}; PS4='$(f ${B})'; set -x; :`, 'touch "$1"'],
      [`f(){ touch "$1"; }; f ${A}; p='$(f ${B})'; : "\${p@P}"`, 'touch "$1"'],
      [
        `shopt -s expand_aliases; alias g='f ${B}'; f(){ touch "$1"; }; f ${A}\ng`,
        'touch "$1"',
      ],
      [`f(){ touch "$1"; }; f ${A}; trap 'f ${B}' EXIT`, 'touch "$1"'],
      [`f(){ touch "$1"; }; f ${A}; coproc f ${B}`, 'touch "$1"'],
      [
        `f(){ touch "$1"; }; export -f f; f ${A}; bash -c 'f ${B}'`,
        'touch "$1"',
      ],
      [`set -a; f(){ touch "$1"; }; f ${A}; bash -c 'f ${B}'`, 'touch "$1"'],
      // A runner that adds words to a shell's data.
      [`parallel sh -c 'touch "$@"' _ ${A} ::: ${B}`, 'touch "$1"'],
      [`echo ${B} | xargs sh -c 'touch "$@"' _ ${A}`, 'touch "$1"'],
      [`find ${B} -exec sh -c 'touch "$@"' _ ${A} {} +`, 'touch "$1"'],
    ],
    "unknown",
  );
});

it("a positional parameter that names the command stays code", () => {
  // Task 52b95e34 reads "$@" as the command it runs; the values do not
  // turn it into a list of argument words.
  const line = `set -- rm -rf ${S}; "$@"`;
  expect(outcome(line)).toBe(outcome(`rm -rf ${S}`));
});

describe("`function NAME { cmd` has its first command in its body", () => {
  same([[`function g { touch "$1"; }; g ${A}`, `touch ${A}`]], "allow");
  same(
    [
      [`function g { touch "$1"; }; g ${S}/x`, `touch ${S}/x`],
      // That command is a call of another function.
      [
        `f(){ touch "$1"; }; f ${A}; function g { f ${S}/x; }; g`,
        `touch ${S}/x`,
      ],
      [`f(){ touch "$1"; }; function g { f "$1"; }; g ${S}/x`, `touch ${S}/x`],
    ],
    "state",
  );
});

it("a use only in an input redirect leaves the other functions known", () => {
  const line = `f(){ cat < "$1"; }; f "$x"; g(){ touch "$1"; }; g`;
  expect(outcome(`${line} ${A}`)).toBe("allow");
  expect(outcome(`${line} ${S}/x`)).toBe(STATE);
});
