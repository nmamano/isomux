// The write check reads the positional parameters ($1, "$@") with the values
// the line gives them (task dc5aeeec): the operands of every set on the
// level when one runs first, a -c line's data words, and the literal
// arguments of every call of a line function. A use that may see a value the hook does not know stays
// unknown, as before. Each row compares the line with a twin that writes the
// values as literal words (or with the bare use, for an unknown value), so
// the test does not depend on the reason text. These commands are classified
// only; none of them execute.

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
const STATE = outcome(`touch ${STATE_ROOT}/x`);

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
        expect([UNKNOWN_WRITE, UNKNOWN_FIND]).toContain(want);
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
