// A name the line sets may also hold its value from before the line, the
// empty value, unless each read of it comes after an assignment that ran
// (task 1b9b8668). `tar -C $d` with an empty $d writes below /, so the hook
// refuses it; a loop over /tmp folders was refused for that reason too.

import { describe, expect, it } from "bun:test";
import { basename, dirname } from "path";
import { STATE_ROOT } from "./config.ts";
import { evaluateProposedAction } from "./safety-policy.ts";

// These commands are classified only; none of them execute.
const cwd = "/tmp/t-x";

function denial(command: string, at = cwd): string {
  const result = evaluateProposedAction(
    { kind: "shell", command },
    { cwd: at },
  );
  if (result.decision !== "deny") throw new Error(`not denied: ${command}`);
  return result.reason;
}
// The reason paragraph, without the echoed command or target.
const reason = (command: string, at = cwd) =>
  denial(command, at).split("\n\n")[1];

const T = "tar -xf a.tar -C $d";
const stateRoot = reason("cp a ~/.isomux/x");
const nonLiteral = reason('cat > "$X/.isomux/x"');
// d is read before the line sets it.
const maybeEmpty = reason(`${T}; d=/tmp/t-x/a`);

describe("a name set before each read of it", () => {
  // Each line runs with DIR as a folder under /tmp, which is allowed, and as
  // one in office state, which is refused: the value set is the one checked.
  it.each([
    // The smallest line of the report, and the line itself in shape.
    `for i in 0 1; do d=DIR; ${T}; done`,
    `cd ~/nil/isomux-worktrees/t; sed -n 1,5p README.md
for i in 0 1 2 3; do d=DIR/mut$i; mkdir -p $d; git archive HEAD | tar -x -C $d; ln -sfn $HOME/nil/isomux-worktrees/t/node_modules $d/node_modules; done
cat > /tmp/t-x/mut.py <<'PY'
import sys
for d in sys.argv[1:]:
    print(f"{d} -> done")
PY`,
    `for i in 0 1; do d=DIR; unzip a.zip -d "$d"; done`,
    `for i in 0 1; do d=DIR; rsync -a x/ $d/; done`,
    `for i in 0 1; do d=DIR; if [ $i = 1 ]; then ${T}; fi; done`,
    `for i in 0 1\ndo # each\n  d=DIR\n  ${T}\ndone`,
    `for i in 0; do d=DIR; ${T}; done; for i in 1; do d=DIR; ${T}; done`,
    `while read -r x; do d=DIR; ${T}; done < list`,
    `until false; do d=DIR; ${T}; done`,
    `if true; then d=DIR; ${T}; fi`,
    `if true; then :; else d=DIR; ${T}; fi`,
    `case $x in x) d=DIR; ${T};; esac`,
    `(d=DIR; ${T})`,
    `echo $(d=DIR; ${T})`,
    `{ d=DIR; ${T}; }`,
    `f() { d=DIR; ${T}; }; f`,
    `function f { d=DIR; ${T}; }; f`,
    `true && d=DIR && ${T}`,
    `true &&\nd=DIR &&\n${T}`,
    `for i in 0 1; do export d=DIR; ${T}; done`,
    `declare -rx d=DIR; ${T}`,
    `for i in 0 1; { d=DIR; ${T}; }`,
    `time for i in 0 1; do d=DIR; ${T}; done`,
    `case $x in y) :;; x) d=DIR; ${T};; esac`,
  ])("checks only the value it sets: %p", (line) => {
    const safe = line.replaceAll("DIR", "/tmp/t-x/a");
    const result = evaluateProposedAction(
      { kind: "shell", command: safe },
      { cwd },
    );
    expect(result).toMatchObject({ decision: "allow" });
    // The preload's root has no .isomux in it, so only the value tells.
    expect([stateRoot, nonLiteral]).toContain(
      reason(line.replaceAll("DIR", `${STATE_ROOT}/x`)),
    );
  });
});

describe("a name a read may find empty", () => {
  it.each([
    // The read comes first, or in a part of the line that may run alone.
    `for i in 0 1; do ${T}; d=/tmp/t-x/a; done`,
    `for i in $x; do d=/tmp/t-x/a; done; ${T}`,
    `while ${T}; do d=/tmp/t-x/a; done`,
    `if x; then d=/tmp/t-x/a; fi; ${T}`,
    `if x; then d=/tmp/t-x/a; else ${T}; fi`,
    `if x; then d=/tmp/t-x/a; elif y; then ${T}; fi`,
    `case $x in a) d=/tmp/t-x/a;; b) ${T};; esac`,
    `case $x in a) d=/tmp/t-x/a;; esac; ${T}`,
    `(d=/tmp/t-x/a); ${T}`,
    `echo $(d=/tmp/t-x/a); ${T}`,
    `echo $(d=/tmp/t-x/a; :); ${T}`,
    `f() { d=/tmp/t-x/a; }; ${T}`,
    `for i in $x; do d=/tmp/t-x/a; for j in 1; do { :; }; done; done; ${T}`,
    // Lists: bash may skip the assignment, or run it in a child.
    `[ x ] && d=/tmp/t-x/a; ${T}`,
    `true && d=/tmp/t-x/a || ${T}`,
    `true || d=/tmp/t-x/a && ${T}`,
    `true &&\nd=/tmp/t-x/a; ${T}`,
    `true ||\nd=/tmp/t-x/a; ${T}`,
    `true |\nd=/tmp/t-x/a; ${T}`,
    `d=/tmp/t-x/a | ${T}`,
    `d=/tmp/t-x/a & ${T}`,
    `d=/tmp/t-x/a && true & ${T}`,
    `d=/tmp/t-x/a || true & ${T}`,
    `d=/tmp/t-x/a && { true; } & ${T}`,
    `for i in 1; do d=/tmp/t-x/a && true & ${T}; done`,
    `false && time { :; d=/tmp/t-x/a; }; ${T}`,
    // A redirect on the closing word is not in the body.
    `while read x; do d=/tmp/t-x/a; done < <(${T})`,
    `for d in /tmp/t-x/a; do :; done < <(${T})`,
    `for d in /tmp/t-x/a; do :; done <<< "$(${T})"`,
    // Text a shell runs later.
    `for i in $x; do d=/tmp/t-x/a; done; bash <<X\n${T}\nX`,
    `for i in $x; do d=/tmp/t-x/a; done; cat <<X\n$(${T})\nX`,
    // A case pattern that looks like an assignment or a closing word.
    `case $x in a) :;; d=/tmp/t-x/a) ${T};; esac`,
    `case $x in (d=/tmp/t-x/a) ${T};; esac`,
    `for i in $x; do case $x in a) :;; done) d=/tmp/t-x/a;; esac; done; ${T}`,
    // Words that only look like a loop or an assignment.
    `\\for d in /tmp/t-x/a\n${T}`,
    `> f for d in /tmp/t-x/a\n${T}`,
    `> f for d in /tmp/t-x/a\n${T}\ndone`,
    `\\for d in /tmp/t-x/a\n${T}\ndone`,
    `a=(x\nd=/tmp/t-x/a\n<(${T})); d=/tmp/t-x/a`,
    `[[ -n x && d=/tmp/t-x/a && -e <(${T}) ]]; d=/tmp/t-x/a`,
    `"d=/tmp/t-x/a"; ${T}`,
    `for i in 1; do 'd=/tmp/t-x/a'; ${T}; done`,
    // The assignment is an argument, or lasts for one command.
    // After a | bash runs time as a program, so the } ends the outer {.
    `{ true | time { d=/tmp/t-x/a; ${T}; }; d=/tmp/t-x/a`,
    `coproc { :; d=/tmp/t-x/a; }; ${T}`,
    `d=/tmp/t-x/a a=(x) true; ${T}`,
    `d=/tmp/t-x/a a=(x) | cat && ${T}`,
    // Element 1 of an array: $d is element 0.
    `d[1]=/tmp/t-x/a; ${T}`,
    `export(){ :; }; export d=/tmp/t-x/a; ${T}`,
    // An option with which the builtin sets nothing, or fails.
    `export -f d=/tmp/t-x/a; ${T}`,
    `export -x d=/tmp/t-x/a; ${T}`,
    `declare -p d=/tmp/t-x/a; ${T}`,
    // bash refuses to set a readonly name.
    `readonly d; d=/tmp/t-x/a\n${T}`,
    // The name goes back to empty when the function returns.
    `f() { local d=/tmp/t-x/a; trap '${T}' EXIT; }; f`,
    `f() { declare d=/tmp/t-x/a; trap '${T}' EXIT; }; f`,
    `f() { d=/tmp/t-x/a; trap '${T}' EXIT; }; d=/tmp/t-x/b f`,
    `f() { d=/tmp/t-x/a; g() { ${T}; }; }; d=/tmp/t-x/b f; g`,
    `g() { d=/tmp/t-x/a; trap '${T}' EXIT; }; f() { local d; g; }; f`,
  ])("is refused: %p", (command) => {
    expect(reason(command)).toBe(maybeEmpty);
  });

  it.each([
    `a=(x\nd=/tmp/t-x/a\n$(${T}))`,
    `[[ -n x && d=/tmp/t-x/a && -n $(${T}) ]]`,
    `n=d; for i in $x; do d=/tmp/t-x/a; done; tar -xf a.tar -C \${!n}`,
    `for i in $x; do d=/tmp/t-x/a; done; tar -xf a.tar -C \${x:-$d}`,
  ])("is refused where the hook cannot resolve the read: %p", (command) => {
    expect(reason(command)).toBe(nonLiteral);
  });

  it("is empty in a redirect on the word that closes a loop", () => {
    const parent = dirname(STATE_ROOT);
    const write = `> \${d}${basename(STATE_ROOT)}/x`;
    // With d empty the target is relative to the shell folder.
    expect(reason(`for d in /tmp/t-x; do :; done ${write}`, parent)).toBe(
      stateRoot,
    );
    expect(reason(`for i in $x; do d=/tmp/t-x; done ${write}`, parent)).toBe(
      stateRoot,
    );
  });

  it.each([
    `if x; then d=/tmp/t-x/a; else d=/tmp/t-x/b; fi; ${T}`,
    `for i in 0 1; do d=/tmp/t-x/$i; done; ${T}`,
  ])("the refusal names the word, not office state: %p", (command) => {
    const text = denial(command);
    expect(reason(command)).not.toBe(nonLiteral);
    expect(text).not.toContain(".isomux");
    const own = text.replaceAll(command, "");
    expect(own).toContain("$d");
    expect(own).toContain("tar");
  });

  it("a value in office state is still refused as one", () => {
    expect(
      reason(`if x; then d=/tmp/t-x/a; else d=${STATE_ROOT}/x; fi; ${T}`),
    ).toBe(stateRoot);
  });
});
