// $PWD after a directory change (task 48e70721). bash keeps it an absolute
// path unless the line gives it a value, so it is never an option, also where
// the check does not know the folder. It names the shell's folder, so a write
// or a read through "$PWD/x" gets the verdict of ./x: no false refusal, and
// never a looser one. These commands are classified only; none of them run.

import { describe, expect, it } from "bun:test";
import { STATE_ROOT } from "./config.ts";
import { evaluateProposedAction } from "./safety-policy.ts";

// The state root is below /tmp in a test run, so a safe folder is below
// /tmp/t-x: nothing protected is in it or above it.
const SAFE = "/tmp/t-x";

const decide = (command: string, cwd: string = SAFE) =>
  evaluateProposedAction({ kind: "shell", command }, { cwd });
const verdict = (command: string, cwd?: string) =>
  decide(command, cwd).decision;

function denial(command: string, cwd?: string) {
  const result = decide(command, cwd);
  if (result.decision !== "deny") throw new Error(`not denied: ${command}`);
  return result;
}
// The reason paragraph of a denial, without the echoed command or target.
const reason = (command: string, cwd?: string) =>
  denial(command, cwd).reason.split("\n\n")[1];
// The last paragraph: what it tells the agent to do.
const advice = (command: string) => denial(command).reason.split("\n\n").at(-1);

// Reference denials: a literal write to office state, a write target the
// check cannot resolve, and a word that may be an option.
const stateRoot = reason("touch ~/.isomux/x");
const nonLiteral = reason('touch "$X"/.isomux/x');
const mayBeOption = reason('read A; sort "$A" f');

describe("$PWD after a directory change", () => {
  it.each([
    // The task's lines.
    `cd ${SAFE} && echo a; cp "$PWD/a" ${SAFE}/b`,
    `cd ${SAFE} && echo a; tar -cf ${SAFE}/x.tar "$PWD"`,
    `cd ${SAFE} && echo a; sort "$PWD"`,
    `cd ${SAFE}; sort "$PWD/f"`,
    'cd "$X" && sort "$PWD/f"',
    `cd ${SAFE} && echo a; bwrap --ro-bind /usr /usr --ro-bind "$PWD" "$PWD" true`,
    // A folder the check does not know, by each way to get there.
    'cd "$X" && sort "${PWD}/f"',
    'cd "$(cat d)" && tar -czf /tmp/t-x/o.tgz "$PWD"',
    `pushd ${SAFE}; sort "$PWD/f"`,
    'cd "$X" && prog --out "$PWD/f"',
    // read gives l a value, not PWD.
    'cd "$X" && while read l; do sort "$PWD/f"; done < f',
    'cd "$X" && until read l; do sort "$PWD/f"; done',
    // A child shell sets its own PWD, to an absolute path too.
    'cd "$X" && bash -c \'sort "$PWD/f"\'',
    `cd ${SAFE} && bash -c 'node "$PWD/x.js"'`,
    `cd ${SAFE}; eval 'touch "$PWD/x"'`,
    // The one folder the shell is in after the second cd.
    `cd ~/.isomux; cd ${SAFE} && touch "$PWD/x"`,
    // The inner shell expands $PWD, after its own cd.
    `cd "$X" && bash -c 'cd ${SAFE} && touch "$PWD/x"'`,
  ])("is an absolute path: allows %p", (command) => {
    expect(verdict(command)).toBe("allow");
  });

  // Each line gives PWD a value, or may. Without that part it passes
  // (sort "$PWD" f in a folder the check does not know).
  it("allows the setter rows' line without the setter", () => {
    expect(verdict('cd "$X"; sort "$PWD" f')).toBe("allow");
  });
  it.each([
    "PWD=-o",
    "PWD+=x",
    "PWD[0]=-o",
    "read PWD",
    "unset PWD",
    "declare PWD=-o",
    "readonly PWD",
    "for PWD in -o; do :; done",
    "((PWD=-1))",
    "let PWD=-1",
    "unset PWD; : ${PWD:=-o}",
    "printf -v PWD %s -o",
    "getopts ab PWD",
    "mapfile PWD",
    "exec {PWD}>/tmp/t-x/o",
    "eval 'PWD=-o'",
    'eval "$c"',
    ". ./e",
    "trap 'PWD=-o' DEBUG",
    "alias q='PWD=-o'",
  ])("may be an option after %p", (setter) => {
    expect(reason(`cd "$X"; ${setter}; sort "$PWD" f`)).toBe(mayBeOption);
  });

  it("may be an option in a child shell whose line sets it", () => {
    expect(reason(`cd "$X"; bash -c 'PWD=-o; sort "$PWD" f'`)).toBe(
      mayBeOption,
    );
  });

  // An operator can cut the leading /.
  it.each(["${PWD##*/}", "${PWD:1}", "${PWD:+-o}", "${PWD-x}"])(
    "may be an option as %p",
    (reference) => {
      expect(reason(`cd "$X" && sort "${reference}" f`)).toBe(mayBeOption);
    },
  );

  // bash can split the folder's name into words, so the fix is the quotes
  // alone: no -- before a word that cannot be an option.
  it("asks only for double quotes around a bare $PWD", () => {
    const { fix } = denial('cd "$X" && sort $PWD/f');
    expect(fix).toBe('cd "$X" && sort "$PWD/f"');
    expect(verdict(fix!)).toBe("allow");
  });
});

// "$PWD/x" and ./x name one path, so a line has one verdict with either.
describe("$PWD and . get one verdict", () => {
  const uses = [
    'touch "$PWD/x"',
    'echo hi > "$PWD/x"',
    '{ ls; } >> "$PWD/x"',
    'cp /tmp/t-x/q "$PWD"',
    'tee "$PWD/x" < f',
    'rm "$PWD/x"',
    'prog -o "$PWD/x"',
    'sort "$PWD/f"',
    'cat "$PWD/secrets/k"',
    'cat < "$PWD/secrets/k"',
    'grep -r k "$PWD"',
    `bash -c 'touch "$PWD/x"'`,
    `bash -c 'cat "$PWD/secrets/k"'`,
    'find /tmp/t-x/d -exec touch "$PWD/x" \\;',
    // rg reads the pipe, not the folder.
    'echo a | rg "$PWD"',
  ];
  // "$PWD/x" as ./x, and a whole "$PWD" as a dot.
  const relative = (command: string) =>
    command.replace(/"\$PWD([^"]*)"/g, (_, rest: string) => `.${rest}`);
  // The rows name the state root STATE, so that a test keeps its name in
  // each run.
  const place = (text: string) => text.replaceAll("STATE", STATE_ROOT);

  it.each([
    `cd ${SAFE}/a; `,
    `cd ${SAFE}/a && echo a; `,
    `cd "${SAFE}/a b"; `,
    'cd "$X" && ',
    'cd "$X"; ',
    "cd STATE; ",
    "cd STATE && ",
    "cd STATE && echo a; ",
    "cd STATE | true; ",
    "(cd STATE); ",
    'D=STATE; cd "$D" && ',
    "pushd STATE; ",
  ])("after %p", (row) => {
    const move = place(row);
    for (const cwd of [SAFE, STATE_ROOT])
      expect(uses.map((use) => [use, verdict(move + use, cwd)])).toEqual(
        uses.map((use) => [use, verdict(move + relative(use), cwd)]),
      );
  });

  // The rows above compare. These say what the two ends are.
  it("refuses each write and secret read in the state root, and none in a safe folder", () => {
    const harmless = ['sort "$PWD/f"', 'echo a | rg "$PWD"'];
    for (const use of uses) {
      expect([use, verdict(`cd ${STATE_ROOT}; ${use}`)]).toEqual([
        use,
        harmless.includes(use) ? "allow" : "deny",
      ]);
      expect([use, verdict(`cd ${SAFE}/a; ${use}`)]).toEqual([use, "allow"]);
    }
  });
});

describe("a write through $PWD in the state root", () => {
  it.each([
    'cd ~/.isomux; touch "$PWD/x"',
    'cd ~/.isomux; echo hi > "$PWD/x"',
    // One of the folders the shell may be in.
    `cd ~/.isomux; cd ${SAFE}; touch "$PWD/x"`,
    // bash expands $PWD before the program starts, in its own folder.
    `cd ~/.isomux; env -C ${SAFE} touch "$PWD/x"`,
    `cd ~/.isomux; find ${SAFE}/d -execdir touch "$PWD/x" \\;`,
    `cd ~/.isomux && bash -c "cd ${SAFE} && touch $PWD/x"`,
    // The child shell's folder.
    `cd ~/.isomux && bash -c 'touch "$PWD/x"'`,
    `cd ${SAFE} && env -C ~/.isomux bash -c 'touch "$PWD/x"'`,
    // A name that takes its value there.
    'cd ~/.isomux; A="$PWD/x"; touch "$A"',
    'cd ~/.isomux; A="$PWD"; B="$A/x"; touch "$B"',
    'cd ~; export A="$PWD"; touch "$A/.isomux/x"',
    'cd ~; for A in "$PWD"; do touch "$A/.isomux/x"; done',
    'cd ~; : "${A:=$PWD}"; touch "$A/.isomux/x"',
    `cd ~/.isomux && bash -c 'A="$PWD/x"; touch "$A"'`,
    `cd ${SAFE}; env -C ~/.isomux bash -c 'A="$PWD/x"; touch "$A"'`,
  ])("denies %p", (command) => {
    expect(reason(command)).toBe(stateRoot);
  });

  // The child starts in SAFE and its name gets the folder of its own cd,
  // which is also the folder the line starts in.
  it("denies a name a child shell sets after its own cd", () => {
    const child = `cd ${STATE_ROOT} && A="$PWD/x" && cd ${SAFE} && touch "$A"`;
    expect(verdict(`cd ${SAFE} && bash -c '${child}'`, STATE_ROOT)).toBe(
      "deny",
    );
  });

  // A value of its own, though it is the folder the line starts in.
  it("denies $PWD the line sets to the state root", () => {
    expect(
      verdict(`cd ${SAFE} && PWD=${STATE_ROOT} && touch "$PWD/x"`, STATE_ROOT),
    ).toBe("deny");
  });

  // Each name holds the folder it got its value in, not the other one.
  it.each([
    'ROOT="$PWD"; cd ~/.isomux && ls; touch "$ROOT/x"',
    'ROOT="$PWD"; cd ~/.isomux && LOG="$PWD/log"; cat "$LOG"; touch "$ROOT/x"',
    `cd ${SAFE}/a && bash -c 'ROOT="$PWD"; cd b; touch "$ROOT/x"'`,
    // Only a word that holds the child's line matters, not its arguments.
    `cd ${SAFE}/a && bash -c 'cat "$1" > "$PWD/x"' _ "$f"`,
  ])("allows %p", (command) => {
    expect(verdict(command)).toBe("allow");
  });
});

// A loop repeats its own body only: a command after its done runs once, in
// the folder the line has reached (task b264ec06).
describe("a loop that has ended keeps its place on the line", () => {
  const LOOP = "for f in a b; do echo $f; done";
  const changedFolder = reason('cd "$X"; touch x');

  it.each([
    `${LOOP}; ln -s $PWD/x /tmp/t-y/x; cd /tmp/t-y`,
    `${LOOP}\ntouch $PWD/x\ncd /tmp/t-y`,
    `${LOOP} | sort; touch x; cd /tmp/t-y && touch y`,
    `S=/tmp/t-y; ${LOOP}; ln -s $PWD/a $S/a; cd $S`,
    // In the loop's own body, where no command of the body moves.
    "for f in a b; do touch $PWD/x; done; cd /tmp/t-y",
    "while read f; do echo $f; done < l; touch $PWD/x; cd /tmp/t-y",
    "until test -e l; do :; done; touch $PWD/x; cd /tmp/t-y",
    "for ((i=0;i<2;i++)); do :; done; touch $PWD/x; cd /tmp/t-y",
    "for f in a; do for g in b; do :; done; done; touch $PWD/x; cd /tmp/t-y",
    "if true; then for f in a; do :; done; fi; touch $PWD/x; cd /tmp/t-y",
    `time ${LOOP}; touch $PWD/x; cd /tmp/t-y`,
    // A literal folder after a loop that moves.
    "for f in a; do cd ..; done; cd /tmp/t-y && touch x",
  ])("allows %p", (command) => {
    expect(verdict(command)).toBe("allow");
  });

  it.each([
    `cd ~/.isomux; ${LOOP}; touch $PWD/x; cd ${SAFE}`,
    `cd ~/.isomux; ${LOOP}; touch x; cd ${SAFE}`,
    `${LOOP}; cd ~/.isomux; touch $PWD/x; cd ${SAFE}`,
    `${LOOP}; cd ~/.isomux; touch x; cd ${SAFE}`,
    `${LOOP}; ln -s $PWD/x ~/.isomux/x; cd ${SAFE}`,
  ])("denies the write in the state root: %p", (command) => {
    expect(reason(command)).toBe(stateRoot);
  });

  // The write runs again after the cd, or the hook cannot tell that it does
  // not.
  const BODY = "touch x; cd ~/.isomux";
  it.each([
    `for f in a b; do ${BODY}; done`,
    `for f in a b; do ${BODY}; done; cd ${SAFE}`,
    `${LOOP}; for f in a b; do ${BODY}; done; cd ${SAFE}`,
    `while true; do ${LOOP}; ${BODY}; done; cd ${SAFE}`,
    `while ${LOOP}; do ${BODY}; done; cd ${SAFE}`,
    `${LOOP}; { while :; do ${BODY}; done; }; cd ${SAFE}`,
    // The folder a loop leaves is unknown.
    `for f in a b; do cd ~/.isomux; done; touch x; cd ${SAFE}`,
    `for f in a b; do cd "$X"; done; touch x; cd ${SAFE}`,
    // time and coproc before the loop word.
    `time for f in a b; do ${BODY}; done`,
    `time -p while true; do ${BODY}; done`,
    `! time until false; do ${BODY}; done`,
    `if time for f in a b; do ${BODY}; done; then :; fi`,
    `${LOOP}; time for f in a b; do ${BODY}; done; cd ${SAFE}`,
    `${LOOP}; time -p while true; do ${BODY}; done; cd ${SAFE}`,
    `${LOOP}; coproc for f in a b; do ${BODY}; done; cd ${SAFE}`,
    `${LOOP}; coproc W while true; do ${BODY}; done; cd ${SAFE}`,
    // do and done that are no loop words: data, or a case pattern.
    `for f in a b; do :; "done"; ${BODY}; "do"; done; cd ${SAFE}`,
    `for f in a b; do echo\n\\done\n${BODY}; done; cd ${SAFE}`,
    `for f in a b; do case $f in\n(done)\ntouch x;;\n(do)\ncd ~/.isomux;;\nesac; done; cd ${SAFE}`,
    `for f in a b; do case $f in\n(q)\n:;;\n(done)\n:;;\n(do)\n:;;\nesac; ${BODY}; done; cd ${SAFE}`,
    `for f in a b; do coproc W case $f in\n(done)\n:;;\n(do)\n:;;\nesac; ${BODY}; done; cd ${SAFE}`,
    `for f in a b; do case $f in\ndone) touch x;;\n*) cd ~/.isomux;; esac; done; cd ${SAFE}`,
    // A do or a done of zsh's repeat.
    `for f in a b; do repeat 2 do :; done; ${BODY}; done; cd ${SAFE}`,
    `repeat 2; do ${LOOP}; ${BODY}; done; cd ${SAFE}`,
    // The loop's cd runs in a child, or not at all.
    `cd ~/.isomux; for f in a; do cd /tmp/t-y; done | cat; touch x; cd ${SAFE}`,
    // A function body runs at the call.
    `g(){ cd ~/.isomux; }; ${LOOP}; cd /tmp/t-y && g && touch x`,
    `${LOOP}; g(){ cd ~/.isomux; }; cd /tmp/t-y && g && touch x`,
    `${LOOP}; g(){ touch x; }; cd ~/.isomux; g; cd ${SAFE}`,
    `for f in a; do eval 'g(){ cd ~/.isomux; }'; done; cd /tmp/t-y && g && touch x`,
    `g(){ cd ~/.isomux; }; x=$(${LOOP}; cd /tmp/t-y && g && touch x)`,
    `g(){ cd ~/.isomux; }; eval '${LOOP}; cd /tmp/t-y && g && touch x'`,
    `g(){ cd ~/.isomux; }; export -f g; bash -c '${LOOP}; cd /tmp/t-y && g && touch x'`,
    `alias done=:; ${LOOP}; ${BODY}; done; cd ${SAFE}`,
  ])("denies %p", (command) => {
    expect(reason(command)).toBe(changedFolder);
  });
});

describe("a write through $PWD in a folder the check does not know", () => {
  it.each([
    'cd "$X" && touch "$PWD/x"',
    'cd "$X" && echo hi > "$PWD/x"',
    // The outer shell expands these, in its unknown folder: the cd and the
    // -C that follow do not change the value.
    `cd "$X" && bash -c "cd ${SAFE} && touch $PWD/x"`,
    `cd "$X" && bash -c "cd ${SAFE} && touch \\"$PWD/x\\""`,
    `cd "$X" && eval "cd ${SAFE} && touch $PWD/x"`,
    `cd "$X" && env -S "bash -c" "cd ${SAFE} && touch $PWD/x"`,
    `cd "$X" && env -C ${SAFE} bash -c "touch $PWD/x"`,
    `cd "$X" && env -C ${SAFE} touch "$PWD/x"`,
    // These run later, after the last cd.
    `cd ${SAFE}; trap 'touch "$PWD/x"' EXIT; cd ~/.isomux`,
    `cd ${SAFE}; mapfile -C 'touch "$PWD/x"' -c 1 A < f; cd ~/.isomux`,
    // cd cannot set a readonly PWD: it keeps the old folder.
    `cd ~/.isomux; readonly PWD; cd ${SAFE} && touch "$PWD/x"`,
  ])("denies %p", (command) => {
    expect(reason(command)).toBe(nonLiteral);
  });

  it("denies a write -execdir runs in a known folder", () => {
    expect(
      verdict(`cd "$X" && find ${SAFE}/d -execdir touch "$PWD/x" \\;`),
    ).toBe("deny");
  });
});

// The body of each $( ) runs in every folder the line may be in. It is read
// once for all of them: once for each made the cost grow with the power of
// the depth (27 s at depth 4), and here it uses up the checks of the whole
// line (the next test), so the write after it would be refused.
it("reads a nested $( ) once for all folders", () => {
  const nested = (depth: number): string =>
    `cd a${depth}; cd b${depth}; echo "$PWD"` +
    (depth > 1 ? ` $(${nested(depth - 1)})` : "");
  expect(verdict(`${nested(4)}; touch "$PWD/x"`)).toBe("allow");
});

// Each relative cd before a ; doubles the folders. One more check for each of
// them, for each command of the line, made a long line cost seconds.
it("takes $PWD as unknown past a count of checks for the whole line", () => {
  const line = (commands: number) =>
    "cd a; cd b; cd c; cd d; cd e; cd f; cd g; cd h; " +
    Array.from({ length: commands }, (_, i) => `touch "$PWD/${i}"`).join("; ");
  expect(verdict(line(1))).toBe("allow");
  expect(reason(line(6))).toBe(nonLiteral);
});

// bash expands a glob in a folder's name where $PWD has no quotes.
it("does not know a bare $PWD whose folder name holds a glob", () => {
  expect(verdict(`cd "${SAFE}/a*"; touch "$PWD/x"`)).toBe("allow");
  expect(reason(`cd "${SAFE}/a*"; touch $PWD/x`)).toBe(nonLiteral);
});

// bwrap takes no --opt=value, and runs the word after -- as the command, so
// neither is a fix for a word that may be an option's value.
describe("the hint for an unknown word of bwrap", () => {
  it.each([
    ["--ro-bind", 'bwrap --ro-bind "$X" "$X" true'],
    ["--ro-bind", 'bwrap --ro-bind /w "$X" true'],
    ["--ro-bind", 'env bwrap --ro-bind "$X" /w true'],
    ["--setenv", 'bwrap --setenv A "$X" true'],
  ])("after %s is known text, with no fixed line: %p", (option, command) => {
    const { fix, reason: text } = denial(`read X; ${command}`);
    expect(fix).toBeUndefined();
    expect(text).not.toContain(`${option}=`);
    // The advice for a short option's value, which has no joined form.
    expect(advice(`read X; ${command}`)).toBe(
      advice('read X; prog -o "$X" f')!.replace("-o", option),
    );
  });
});

// A name that takes $PWD where the check does not know the folder (task
// a40c9aa2). It is unknown where a cd or pushd of the line names a protected
// folder. A line that names none there keeps the folder it starts in: most
// of them (cd "$(git rev-parse ...)") write nothing protected.
describe("a name with the value of $PWD in a folder the check does not know", () => {
  it.each([
    "cd ~/.isomux/$X; D=$PWD; touch $D/x",
    "pushd ~/.isomux; D=$PWD; touch $D/x",
    "for f in a b; do cd ~/.isomux; done; D=$PWD; touch $D/x",
    "f(){ cd ~/.isomux; }; f; D=$PWD; touch $D/x",
    // The folder's name in a value, and the other ways a shell gets there.
    'P=~/.isomux; cd "$P/$X"; D=$PWD; touch $D/x',
    "for d in ~/.isomux/*; do cd $d; D=$PWD; touch $D/x; done",
    "eval 'cd ~/.isomux/$X'; D=$PWD; touch $D/x",
    "bash -c 'cd ~/.isomux/$X; D=$PWD; touch $D/x'",
    "cd ~/.config/systemd/$X; D=$PWD; touch $D/x",
    'go(){ cd "$1"; }; go ~/.isomux; D=$PWD; touch $D/x',
    // Each way a name takes the value.
    "pushd ~/.isomux; export D=$PWD; touch $D/x",
    "pushd ~/.isomux; for D in $PWD; do touch $D/x; done",
    "pushd ~/.isomux; : ${D:=$PWD}; touch $D/x",
    "pushd ~/.isomux; D=$PWD; E=$D/a; touch $E/x",
    "pushd ~/.isomux; a=($PWD); touch $a/x",
    "pushd ~/.isomux; declare -A a=([k]=$PWD); touch ${a[k]}/x",
  ])("denies %p", (command) => {
    expect(reason(command)).toBe(nonLiteral);
  });

  it.each([
    'cd "$X"; D=$PWD; touch $D/x',
    "cd $(git rev-parse --show-toplevel); D=$PWD; echo x > $D/f",
    'cd "$X"; a=($PWD); touch $a/x',
    // The line only reads there.
    'cd "$X"; D=$PWD; cp ~/.isomux/log.txt $D/f',
    "cd $(git rev-parse --show-toplevel) && D=$PWD && cat ~/.isomux/a > $D/f",
    'CDPATH= cd -- "$(dirname -- "$0")"; D=$PWD; cp ~/.isomux/log.txt $D/f',
    'cat ~/.isomux/a; cd "$1"; D=$PWD; echo x > $D/f',
    `f(){ cd "$1"; D=$PWD; cp ~/.isomux/log.txt $D/f; }; f ${SAFE}`,
    // The words of a cd in data.
    `echo 'cd ~/.isomux'; cd "$X"; D=$PWD; touch $D/x`,
    // The value is only read, or was taken before the cd.
    "pushd ~/.isomux; D=$PWD; cat $D/agents.json",
    "D=$PWD; cd ~/.isomux/$X; touch $D/x",
  ])("allows %p", (command) => {
    expect(verdict(command)).toBe("allow");
  });

  // The read rules take the start folder where the folder is unknown.
  it("still denies a secret read below the folder the line starts in", () => {
    const command = "cd ~/.isomux/$X; D=$PWD; cat $D/secrets/k";
    expect(verdict(command, STATE_ROOT)).toBe("deny");
  });
});

// The elements of NAME=( ) get the folder of the command they are in. The
// walk may know that folder or not, so only the verdict counts.
describe("$PWD in an array", () => {
  it.each([
    "cd ~/.isomux; a=($PWD); touch $a/x",
    "cd ~/.isomux; a=(b $PWD); touch ${a[1]}/x",
    "cd ~/.isomux; declare -a a=($PWD); touch $a/x",
    "cd ~/.isomux; a=(\n$PWD\n); touch $a/x",
  ])("denies %p", (command) => {
    expect(verdict(command)).toBe("deny");
  });

  it.each([
    `cd ${SAFE}; a=($PWD); touch $a/x`,
    `cd ${SAFE}; a=(\nb\n$PWD\n); touch \${a[1]}/x`,
    `a=($PWD); cd ${SAFE}/b; touch $a/x`,
  ])("allows %p", (command) => {
    expect(verdict(command)).toBe("allow");
  });
});

// env -C starts the child in a folder the check does not know: $PWD there is
// that folder, not the one the line starts in (task a40c9aa2).
describe("$PWD in a child that starts in a folder the check does not know", () => {
  it.each([
    `env -C "$X" bash -c 'touch "$PWD/x"'`,
    `env -C ~/.isomux/$X bash -c 'touch "$PWD/x"'`,
    `env -C ~/.isomux/$X bash -c 'D=$PWD; touch $D/x'`,
  ])("denies %p", (command) => {
    expect(reason(command)).toBe(nonLiteral);
  });

  it.each([
    `env -C ${SAFE} bash -c 'touch "$PWD/x"'`,
    `env -C "$X" bash -c 'cat "$PWD/f"'`,
    // An absolute path all the same, so no option.
    `env -C "$X" bash -c 'sort "$PWD/f"'`,
    // The child knows its folder again after its own cd.
    `env -C "$X" bash -c 'cd ${SAFE} && touch "$PWD/x"'`,
  ])("allows %p", (command) => {
    expect(verdict(command)).toBe("allow");
  });

  // As after a cd to such a folder: the read rules take the start folder,
  // also for a name with the value of $PWD.
  it.each([
    `env -C "$X" bash -c 'cat "$PWD/secrets/k"'`,
    `env -C "$X" bash -c 'D=$PWD; cat "$D/secrets/k"'`,
  ])("still denies a secret read below the start folder in %p", (command) => {
    expect(verdict(command, STATE_ROOT)).toBe("deny");
  });
});
