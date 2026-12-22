// The known start of a value keeps through a variable (task 4703ea64):
// after D=/tmp/q/$(x), "$D" is the word /tmp/q/"$(x)", and gets the same
// decision. A value whose start is unknown on any path of the line stays
// unknown from its start. These commands are classified only.

import { describe, expect, it } from "bun:test";
import { homedir } from "os";
import { evaluateProposedAction } from "./safety-policy.ts";

const home = homedir();
const decide = (command: string) =>
  evaluateProposedAction({ kind: "shell", command }, { cwd: "/tmp/t-x" });
const decision = (command: string) => decide(command).decision;
function denial(command: string) {
  const result = decide(command);
  if (result.decision !== "deny") throw new Error(`not denied: ${command}`);
  return result;
}
const why = (command: string) => denial(command).reason.split("\n\n")[1];
// The refusal of a word whose value may start with -.
const dash = why('read D; sort "$D"');

describe("a variable gets the decision of the word written directly", () => {
  const USES: [string, (word: string) => string][] = [
    ["sort", (w) => `sort ${w}`],
    ["a program off the lists", (w) => `prog ${w}`],
    ["a program after --", (w) => `prog -- ${w}`],
    ["git worktree add", (w) => `git worktree add ${w} main`],
    ["git worktree add --", (w) => `git worktree add -- ${w} main`],
    ["git push", (w) => `git push origin ${w}`],
    ["mkdir", (w) => `mkdir ${w}`],
    ["cp", (w) => `cp a ${w}`],
  ];
  const STARTS = [
    "/tmp/t-x/n/",
    "/tmp/t-x/n",
    "~/.isomux/",
    `${home}/.iso`,
    `${home}/`,
    "/proc/",
    "+",
  ];
  // Each way sets the value start$(x) and gives the word that holds it.
  const WAYS: [string, (start: string) => [string, string]][] = [
    ["D=", (s) => [`D=${s}$(x); `, '"$D"']],
    ["D= in quotes", (s) => [`D=${s}"$(x)" && `, '"${D}"']],
    ["export", (s) => [`export D=${s}$(x); `, '"$D"']],
    ["an unknown name", (s) => [`E=$(x); D=${s}$E; `, '"$D"']],
    ["two names", (s) => [`R=${s}$(x); D=$R; `, '"$D"']],
    ["a known name first", (s) => [`R=${s}; E=$(x); `, '"$R$E"']],
  ];
  const cells = STARTS.flatMap((start) =>
    USES.flatMap(([use, line]) =>
      WAYS.map(([way, set]) => {
        const [before, word] = set(start);
        return [start, use, way, before + line(word), line(`${start}"$(x)"`)];
      }),
    ),
  );
  it.each(cells)("%s in %s, through %s", (_, __, ___, variable, direct) => {
    expect(decision(variable)).toBe(decision(direct));
  });

  it.each([
    // The task's lines.
    'D=/tmp/n/$(date +%s); git worktree add "$D" main',
    'D=/tmp/n/$(date +%s); sort "$D"',
    // Text after the value, a joined value, each value with a known start.
    'R=/tmp/q/$(x); D=$R/y; sort "$D"',
    'R=/tmp/q; E=$(x); git worktree add "$R/$E" main',
    'D=/tmp/q; D+=/$(x); sort "$D"',
    'D=/tmp/q/; D+=$(x); sort "$D"',
    'D=/tmp/a; [ -n "$z" ] && D=/tmp/q/$(x); sort "$D"',
    'D=/tmp/a/$(x); [ -n "$z" ] && D=/tmp/b/$(y); sort "$D"',
  ])("allows %s", (command) => {
    expect(decision(command)).toBe("allow");
  });

  // Not in the task: a target a program writes for certain.
  it.each(['mkdir "$D"', 'cp a "$D"', 'echo hi > "$D"', 'sort -o "$D" a'])(
    "still refuses %s",
    (use) => {
      expect(decision(`D=/tmp/q/$(x); ${use}`)).toBe("deny");
    },
  );
});

describe("a start that is unknown on some path", () => {
  it.each([
    ["another value", "D=/tmp/q/$(x); D=$(y)"],
    ["the unknown value first", "D=$(y); D=/tmp/q/$(x)"],
    ["read after it", "D=/tmp/q/$(x); read D"],
    ["read before it", "read D; D=/tmp/q/$(x)"],
    ["read in a branch", "D=/tmp/q/$(x); [ -n z ] && read D"],
    ["mapfile", "D=/tmp/q/$(x); mapfile D < f"],
    ["eval of an unknown line", 'D=/tmp/q/$(x); read L; eval "$L"'],
    ["source", "D=/tmp/q/$(x); source ./f"],
    ["an empty name first", "E=; D=$E$(x)"],
    ["a name that may be empty", '[ -n "$z" ] && A=/tmp/; D=$A$(x)'],
    ["+= on an empty name", "D=; D+=$(x)"],
    ["+= after a branch", '[ -n "$z" ] && D=/tmp/q/; D+=$(x)'],
    ["the start cut off again", "D=/tmp/q/$(x); D=${D#/tmp/q/}"],
    ["a word per parameter", 'for D in "/tmp/q/$@"; do :; done'],
    ["an unquoted for list", "for D in /tmp/q/$(x); do :; done"],
    // A loop where D gets the unknown value only on a later pass.
    [
      "a chain in a loop",
      "D=/tmp/q/$(x); A=/tmp/a; B=/tmp/a; C=/tmp/a; for i in 1 2 3 4; do D=$A; A=$B; B=$C; C=$(y); done",
    ],
  ])("refuses the word: %s", (_, before) => {
    expect(why(`${before}; sort "$D"`)).toBe(dash);
  });

  it("refuses the word after printf -v", () => {
    expect(decision('D=/tmp/q/$(x); printf -v D %s "$(y)"; sort "$D"')).toBe(
      "deny",
    );
  });

  // As for a known value: a variable hides the option from the reader.
  it.each(['sort "$D"', 'prog "$D"', 'git push origin "$D"'])(
    "refuses a value that starts with -: %s",
    (use) => {
      expect(decision(`D=-$(x); ${use}`)).toBe("deny");
    },
  );

  it.each(['"${D#/tmp/q/}"', '"${D:7}"', '"${D/x/-}"'])(
    "refuses an operator on the name: %s",
    (word) => {
      expect(why(`D=/tmp/q/$(x); sort ${word}`)).toBe(dash);
    },
  );
});

describe("an unquoted variable", () => {
  it.each(["sort", "prog"])("is shown in quotes: %s", (name) => {
    const { fix } = denial(`D=/tmp/q/$(x); ${name} $D`);
    expect(fix).toBe(`D=/tmp/q/$(x); ${name} "$D"`);
    expect(decision(fix!)).toBe("allow");
  });

  // bash splits or globs the known start too.
  it.each([
    'D="/tmp/a -f/$(x)"; sort $D',
    "IFS=/; D=/tmp/-f/$(x); sort $D",
    'D="/tmp/*$(x)"; sort $D',
  ])("refuses %s", (command) => {
    expect(decision(command)).toBe("deny");
  });
});

// Each value of a loop gives a word list, up to a cap (32).
describe("a line with more word lists than the cap", () => {
  const two = (line: string) =>
    `for r in a b; do for th in l d; do ${line}; done; done`;
  it("allows a word that starts with text on the line", () => {
    expect(
      decision(two('n=L-$(x)-$th; bun s.mjs u "/tmp/t-x/$n" $th "$r" left')),
    ).toBe("allow");
  });

  it("refuses such a word that may be in the state root", () => {
    expect(decision(two('n=.iso$(x)-$th; prog u ~/"$n" $th "$r" left'))).toBe(
      "deny",
    );
  });

  // The other rules read no word lists past the cap.
  const many = (line: string) =>
    `for r in 1 2 3 4 5 6 7 8 9; do for s in a b c d; do ${line}; done; done`;
  it.each([
    'P="+$s$(x)"; git push origin "$r" "$P"',
    'P="$s$(x)"; [ $s = a ] && P=+main; git push origin "$r" "$P"',
    'P="$s$(x)"; git push origin "$r" "+$P"',
  ])("refuses a force push in a loop: %s", (line) => {
    expect(decision(many(line))).toBe("deny");
  });

  // Four starts of $P by nine of $r; $r alone is under the cap.
  it("allows a word that starts with text on the line, past the cap", () => {
    expect(decision(many('P="$s$(x)"; prog u "/tmp/t-x/$P" "$r"'))).toBe(
      "allow",
    );
  });
});

describe("the state root behind a known start", () => {
  const start = `${home}/.iso`;
  // A quoted '$()' is text; the values have the same text.
  it.each([
    `D='${start}$()'; D=${start}$(x)`,
    `D=${start}$(x); D='${start}$()'`,
  ])("refuses a write after %s", (before) => {
    expect(decision(`D='${start}$()'; git worktree add -- "$D" main`)).toBe(
      "allow",
    );
    expect(decision(`${before}; git worktree add -- "$D" main`)).toBe("deny");
  });
});

describe("a value that grows in a loop", () => {
  const loop = 'OUT=; for i in a b; do OUT="$OUT $(x $i)"; done; ';
  it.each([
    `${loop}echo "$OUT"`,
    // A name the line knows stays known.
    `n=/tmp/t-x/n; ${loop}echo "$OUT" > "$n"`,
  ])("allows %s", (command) => {
    expect(decision(command)).toBe("allow");
  });

  // Past a cap of such values the name is unknown from its start.
  it("refuses a name with many values that have a known start", () => {
    const values = Array.from({ length: 12 }, (_, i) => `D=/tmp/q${i}/$(x)`);
    expect(why(`${values.join("; ")}; sort "$D"`)).toBe(dash);
  });

  it("refuses a path that grows at its start", () => {
    expect(decision('D=; for i in 1 2; do D=$(x)/$D; done; sort "$D"')).toBe(
      "deny",
    );
  });
});

describe("another process's environment through a variable", () => {
  const environ = why("cat /proc/1/environ");
  it.each([
    'P=/proc/1; cat "$P/environ"',
    'P=/proc/$(x); cat "$P/environ"',
    'P=/proc/$(x)/environ; cat "$P"',
    'P=/proc/$(x)/environ; sort "$P"',
  ])("refuses %s", (command) => {
    expect(why(command)).toBe(environ);
  });

  it("allows the shell's own", () => {
    expect(decision('P=/proc/self; cat "$P/environ"')).toBe("allow");
  });
});
