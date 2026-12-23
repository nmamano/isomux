// Every refusal of an unknown word of a program off the read list shows a
// fixed line that the check allows (task 84e05fad), so an agent rewrites
// the line once with no guessing:
// (a) a bare expansion inside a quoted word is put in double quotes;
// (b) git and gh: the later options move before the word, and the end of
//     options goes right before it;
// (c) the options of ffmpeg, ffprobe, gh and git that take a value: a value
//     that is only read passes, a value that names a file stays a target;
// (d) the operands of git commands that only read are no write targets.
// Where no line can be shown, git gets the advice for a git name, never ./
// or the end of options before the word alone. These commands are
// classified only; none of them run.

import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "fs";
import { homedir, tmpdir } from "os";
import { dirname, join } from "path";
import { STATE_ROOT } from "./config.ts";
import { evaluateProposedAction, type PolicyContext } from "./safety-policy.ts";

// A project folder: no protected path is in it or above it.
const repo = mkdtempSync(join(tmpdir(), "safety-unlisted-fixes-"));
mkdirSync(join(repo, "src"));
afterAll(() => rmSync(repo, { recursive: true, force: true }));

const atRepo: PolicyContext = { cwd: repo };
const home = homedir();
const atHome: PolicyContext = { cwd: home };

function decide(command: string, context: PolicyContext = atRepo) {
  return evaluateProposedAction({ kind: "shell", command }, context);
}

function denial(command: string, context: PolicyContext = atRepo) {
  const result = decide(command, context);
  if (result.decision !== "deny") throw new Error(`not denied: ${command}`);
  return result;
}

// The fixed line a refusal shows, if any: the reason shows it, and the
// check allows it.
function fixOf(command: string, context: PolicyContext = atRepo) {
  const result = denial(command, context);
  if (result.fix !== undefined) {
    expect(result.reason).toContain(result.fix);
    expect(decide(result.fix, context).decision).toBe("allow");
  }
  return result.fix;
}

// A moved word leaves its blanks to the code: compare the words.
const words = (line: string | undefined) =>
  line === undefined ? undefined : line.trim().split(/\s+/).join(" ");

// The last paragraph of a refusal: what it tells the agent to do.
const advice = (command: string) => denial(command).reason.split("\n\n").at(-1);

// Reference refusals: the advice for a git name (a branch, a commit), and
// the advice to start a word with known text such as ./.
const gitName = advice("read A; git checkout $A");
const knownText = advice("read A; prog $A --flag");
// Why an unknown word that may start with - is refused.
const dashReason = denial("read A; prog $A --flag").reason.split("\n\n")[1];
// Why a write target the check cannot resolve is refused.
const nonLiteral = denial('read X; touch "$X"').reason.split("\n\n")[1];
// Why a word the check cannot read at all is refused.
const unreadable = denial("x=$(cat f); ./b.sh 'a'$x'b'*").reason.split(
  "\n\n",
)[1];
// Reference refusal: a literal write to office state.
const stateRoot = denial("cp a ~/.isomux/x").reason.split("\n\n")[1];

describe("the two reference refusals differ", () => {
  it("tells a git name from a word that takes known text", () => {
    expect(gitName).not.toBe(knownText);
  });
});

describe("(a) a bare expansion inside a quoted word", () => {
  it.each([
    // The browser helper's JSON word with its target in a variable.
    [
      `read T; ./b.sh '{"action":"screenshot","target":"'$T'"}'`,
      `read T; ./b.sh '{"action":"screenshot","target":"'"$T"'"}'`,
    ],
    // Command output, a substring with an expansion in it, two of them.
    [
      `./b.sh '{"action":"close","target":"'$(cat pg)'"}'`,
      `./b.sh '{"action":"close","target":"'"$(cat pg)"'"}'`,
    ],
    [
      `read C; read i; ./b.sh '{"text":"'\${C:$i:1}'"}'`,
      `read C; read i; ./b.sh '{"text":"'"\${C:$i:1}"'"}'`,
    ],
    [
      `read a; read b; ./b.sh '{"a":"'$a'","b":"'$b'"}'`,
      `read a; read b; ./b.sh '{"a":"'"$a"'","b":"'"$b"'"}'`,
    ],
    // A part already in double quotes stays as it is.
    [
      `read T; read n; ./b.sh '{"t":"'$T'","n":"'"$n"'"}'`,
      `read T; read n; ./b.sh '{"t":"'"$T"'","n":"'"$n"'"}'`,
    ],
    // Plain text between the quoted part and the expansion.
    [`read t; ./b.sh 'a'b$t`, `read t; ./b.sh 'a'b"$t"`],
  ])("refuses %s and shows %s", (command, fixed) => {
    expect(fixOf(command)).toBe(fixed);
  });

  // Double quotes would change these words: "$@", ${a[@]} and $* give a
  // word per value, and bash expands an unquoted glob or brace.
  it.each([
    `./b.sh '{"t":"'$@'"}'`,
    `read -a a; ./b.sh '{"t":"'\${a[@]}'"}'`,
    `./b.sh '{"t":"'$*'"}'`,
    `read T; ./b.sh '{"t":"'$T'"}'*`,
    `read T; ./b.sh '{"t":"'$T'"}'{a,b}`,
  ])("refuses %s with no fixed line", (command) => {
    expect(fixOf(command)).toBeUndefined();
  });
});

describe("(b) later options that block the end of options", () => {
  it.each([
    // The task's line, with and without pathspecs after --.
    [
      "git diff $(git merge-base main HEAD)..HEAD --stat",
      "git diff --stat --end-of-options $(git merge-base main HEAD)..HEAD",
    ],
    [
      "git diff $(git merge-base main HEAD)..HEAD --stat -- formal/",
      "git diff --stat --end-of-options $(git merge-base main HEAD)..HEAD -- formal/",
    ],
    // Earlier options stay; the moved ones keep their order.
    [
      "read X; git log --oneline $X --stat",
      "read X; git log --oneline --stat --end-of-options $X",
    ],
    [
      "read X; git log $X --stat --reverse -3",
      "read X; git log --stat --reverse -3 --end-of-options $X",
    ],
    // A value moves with its option: joined, or by the table (-n of log).
    [
      "read X; git log $X --format=%H",
      "read X; git log --format=%H --end-of-options $X",
    ],
    ["read X; git log $X -n 5", "read X; git log -n 5 --end-of-options $X"],
    // An option of unknown arity before another option moves with it.
    [
      "read X; git log $X --frob --stat",
      "read X; git log --frob --stat --end-of-options $X",
    ],
    // Later operands stay after the word, in their order.
    [
      "read B; git diff $B ce633c070 --stat",
      "read B; git diff --stat --end-of-options $B ce633c070",
    ],
    [
      "read A; read B; git diff $A $B --stat",
      "read A; read B; git diff --stat --end-of-options $A $B",
    ],
    [
      "read a; read b; git diff -U0 $a $b -- '*.lean'",
      "read a; read b; git diff -U0 --end-of-options $a $b -- '*.lean'",
    ],
    // A redirect stays in its place.
    [
      "git diff $(git merge-base main HEAD)..HEAD 2>/dev/null --stat",
      "git diff --stat --end-of-options $(git merge-base main HEAD)..HEAD 2>/dev/null",
    ],
    // gh reads options anywhere and ends them with --.
    [
      "read id; gh run view $id --log-failed",
      "read id; gh run view --log-failed -- $id",
    ],
    [
      "read id; gh run view $id --repo o/r --json jobs --jq '.jobs[]'",
      "read id; gh run view --repo o/r --json jobs --jq '.jobs[]' -- $id",
    ],
  ])("refuses %s and shows %s", (command, fixed) => {
    expect(words(fixOf(command))).toBe(words(fixed));
  });

  // No line keeps the meaning: an option of unknown arity before a word
  // that may be its value or an operand, a line inside eval that the fix
  // cannot rewrite, and a git command that has no end of options. git then
  // gets the advice for a git name.
  it.each([
    "read X; git log $X --frob foo",
    "read A; eval 'git diff $A --stat'",
    "read B; git range-diff $B",
  ])("refuses %s with the advice for a git name", (command) => {
    expect(fixOf(command)).toBeUndefined();
    expect(advice(command)).toBe(gitName);
  });

  it("shows no fixed line for gh when an unknown option takes the move", () => {
    expect(fixOf("read id; gh run view $id --frob x")).toBeUndefined();
  });
});

describe("(c) the options that take a value", () => {
  // A value the program only reads is no option and no target.
  it.each([
    'read t; read V; ffmpeg -ss "$t" -i "$V" out.png',
    'read t; ffmpeg -ss "$t" -t "$t" -i a.mp4 -to "$t" out.mp4',
    // A stream specifier after the option's name.
    'read n; read V; ffmpeg -i "$V" -frames:v "$n" out.png',
    'read s; ffprobe -v error -select_streams "$s" -i in.mp4',
    `read r; gh run list -R "$r" -L 1 --json databaseId -q '.[0].databaseId'`,
    'read r; read q; gh pr list --repo "$r" --limit 5 --jq "$q"',
    // -w is --workflow in gh run list.
    'read w; gh run list -w "$w"',
    // -n is the count in git log.
    'read N; git log -n "$N" --oneline',
  ])("allows %s", (command) => {
    expect(decide(command).decision).toBe("allow");
  });

  // Unquoted, bash can split the value into more words.
  it("quotes an unquoted value", () => {
    expect(fixOf("read t; ffmpeg -ss $t -i a.mp4 o.png")).toBe(
      'read t; ffmpeg -ss "$t" -i a.mp4 o.png',
    );
  });

  // A table holds an option's arity in the command that has it: -w is
  // --web (no value) in gh pr view, and -n is --numbered in git
  // format-patch, so the word after it may be an option.
  it.each(['read n; gh pr view -w "$n"', 'read X; git format-patch -n "$X"'])(
    "does not read the word after a flag as a value in %s",
    (command) => {
      expect(denial(command).reason.split("\n\n")[1]).toBe(dashReason);
    },
  );

  // git flags that take no value: the word after one is an operand, and
  // its fix is the end of options (ls-tree and describe take it too).
  it.each([
    [
      "read B; git log --oneline -1 $B",
      "read B; git log --oneline -1 --end-of-options $B",
    ],
    ["read B; git log -p -U3 $B", "read B; git log -p -U3 --end-of-options $B"],
    ["read B; git diff -w $B", "read B; git diff -w --end-of-options $B"],
    ["read B; git show -s $B", "read B; git show -s --end-of-options $B"],
    ["read B; git ls-tree -r $B", "read B; git ls-tree -r --end-of-options $B"],
    [
      "read B; git describe --tags $B",
      "read B; git describe --tags --end-of-options $B",
    ],
  ])("refuses %s and shows %s", (command, fixed) => {
    expect(fixOf(command)).toBe(fixed);
  });

  // A value that can name a file to write stays a target.
  it.each([
    "ffmpeg -i a.mp4 -progress ~/.isomux/x out.mp4",
    "ffmpeg -i a.mp4 -passlogfile ~/.isomux/x out.mp4",
    "ffmpeg -i a.mp4 -vstats_file ~/.isomux/x out.mp4",
    "ffmpeg -i a.mp4 -sdp_file ~/.isomux/x out.mp4",
  ])("refuses %s as a write to office state", (command) => {
    expect(denial(command).reason).toContain(stateRoot);
  });

  it.each([
    'read X; ffmpeg -i a.mp4 -progress "$X" out.mp4',
    'read X; ffmpeg -i a.mp4 -vf "$X" out.png',
  ])("refuses %s, whose value may name a file", (command) => {
    expect(decide(command).decision).toBe("deny");
  });
});

describe("(d) the operands of git commands that only read", () => {
  it.each([
    // A revision and a path from the line's own values.
    'S=abc; read src; git show $S:"$src"',
    // rev-parse only reads every word after its name.
    "read c; git rev-parse $c^{tree}",
    "read c; t=$(git -C repo rev-parse $c^{tree})",
    "git rev-parse $(git merge-base main HEAD)",
  ])("allows %s", (command) => {
    expect(decide(command).decision).toBe("allow");
  });

  // The check does not compute ${p%%:*}: src is unknown, and bash may
  // split it bare.
  it("quotes an operand with an unknown part", () => {
    const line = (word: string) =>
      `S=9be93e897; for p in "a.sh:/usr/local/sbin/x" "b.sh:/etc/systemd/system/y.service"; do src=\${p%%:*}; git show ${word} | sha256sum; done`;
    expect(fixOf(line("$S:$src"))).toBe(line('"$S:$src"'));
  });

  // An operand that may start with - may still be an option.
  it("shows the end of options for an unknown operand", () => {
    expect(fixOf("read S; read src; git show $S:$src")).toBe(
      "read S; read src; git show --end-of-options $S:$src",
    );
  });

  // The word after a value option, or after an option of unknown arity, is
  // that option's value: a file the command may write.
  it.each([
    ["git diff --output ~/.isomux/x HEAD", atRepo],
    ["git show --output ~/.isomux/x HEAD", atRepo],
    ["read X; git log $X --output ~/.isomux/x", atRepo],
    ["git diff --output=.isomux/x HEAD", atHome],
    ["git archive -o ~/.isomux/x HEAD", atRepo],
    ["git archive --output ~/.isomux/x HEAD", atRepo],
    ["git format-patch -o ~/.isomux/p -1", atRepo],
    ["git format-patch --output-directory ~/.isomux/p -1", atRepo],
    ["git log --frob ~/.isomux/x HEAD", atRepo],
  ] as [string, PolicyContext][])(
    "refuses %s as a write to office state",
    (command, context) => {
      expect(denial(command, context).reason).toContain(stateRoot);
    },
  );

  // Only the words after rev-parse: a global option keeps its check.
  it("still refuses an unknown config value before rev-parse", () => {
    expect(
      decide('read X; git -c core.pager="$X" rev-parse HEAD').decision,
    ).toBe("deny");
  });
});

describe("the reference refusals of the later rounds differ", () => {
  it("tells an unresolved target from an unreadable word", () => {
    expect(nonLiteral).not.toBe(unreadable);
    expect(nonLiteral).not.toBe(dashReason);
  });
});

// A known value with no IFS or glob character is one word bare.
describe("known values in a bare word", () => {
  it.each([
    [
      `S='a b'; read src; git show $S:"$src"`,
      `S='a b'; read src; git show "$S":"$src"`,
    ],
    [
      `IFS=b; S=abc; read src; git show $S:"$src"`,
      `IFS=b; S=abc; read src; git show "$S":"$src"`,
    ],
    [
      `read IFS; S=abc; read src; git show $S:"$src"`,
      `read IFS; S=abc; read src; git show "$S":"$src"`,
    ],
    [
      `S='a*'; read src; git show $S:"$src"`,
      `S='a*'; read src; git show "$S":"$src"`,
    ],
  ])(
    "refuses %s, where bash may split or glob, and shows %s",
    (command, fixed) => {
      expect(fixOf(command)).toBe(fixed);
    },
  );
});

// The value of an option the program writes to may name any file: an
// unknown start is no name in the folder.
describe("the value of a write option", () => {
  it.each([
    'read X; git diff --output "$X" HEAD',
    'read X; git diff --output="$X" HEAD',
    'read X; git archive -o "$X" HEAD',
  ])("refuses %s as a target it cannot resolve", (command) => {
    expect(denial(command).reason.split("\n\n")[1]).toBe(nonLiteral);
  });
});

// The variable of a for loop over literal words holds one of them in the
// body. Empty, `-ss $t -i X` reads as `-ss -i`, and X becomes an output.
describe("the variable of a for loop over literal words", () => {
  const body = "ffmpeg -ss $t -i ~/.isomux/v.mp4 o.png";
  it("reads the input in the loop's body", () => {
    expect(decide(`for t in 1 2; do ${body}; done`).decision).toBe("allow");
  });

  it.each([
    // A mention before the loop or after it.
    `echo $t; for t in 1 2; do ${body}; done`,
    `for t in 1 2; do :; done; ${body}`,
    `for t in 1 2; do ${body}; done; echo $((t+1))`,
    // An empty value set before the loop or in its body.
    `t=; for t in 1 2; do ${body}; done`,
    `for t in 1; do t=; ${body}; done`,
    `for t in 1; do unset t; ${body}; done`,
    `for t in 1; do : \${t:=}; ${body}; done`,
    `for t in 1; do declare t=; ${body}; done`,
    // A function defined in the body runs after the loop.
    `for t in 1; do f() { ${body}; }; done; unset t; f`,
  ])("refuses %s as a write to office state", (command) => {
    expect(denial(command).reason).toContain(stateRoot);
  });

  // A glob or an expansion in the list: a value may split.
  it.each([
    [
      `for t in 1 *; do ${body}; done`,
      `for t in 1 *; do ${body.replace("$t", '"$t"')}; done`,
    ],
    [
      `read x; for t in 1 $x; do ${body}; done`,
      `read x; for t in 1 $x; do ${body.replace("$t", '"$t"')}; done`,
    ],
  ])("refuses %s and shows %s", (command, fixed) => {
    expect(fixOf(command)).toBe(fixed);
  });
});

// A filter graph can name a file to write (metadata=mode=print:file=F),
// and an unknown part of it can add such a filter (w='iw:ih,metadata=...').
describe("an ffmpeg filter graph", () => {
  const state = `${home}/.isomux/x`;
  it.each([
    `ffmpeg -i a.mp4 -vf "metadata=mode=print:file=${state}" o.png`,
    `ffmpeg -i a.mp4 -vf "scale=420:-1,metadata=print:::::${state}" o.png`,
    `ffmpeg -i a.mp4 -af "ametadata=mode=print:file=${state}" o.wav`,
    `ffmpeg -i a.mp4 -filter_complex "[0:v]metadata=mode=print:file=${state}[v]" -map "[v]" o.mp4`,
    `ffmpeg -i a.mp4 -filter:v "metadata=mode=print:file=${state}" o.png`,
    // ffmpeg skips the blanks around a name and a value.
    `ffmpeg -i a.mp4 -vf "metadata=mode=print:file= ${state}" o.png`,
    `ffmpeg -i a.mp4 -vf "metadata = mode=print : file = ${state}" o.png`,
    `ffmpeg -i a.mp4 -vf $'metadata=mode=print:file=\\t${state}\\n' o.png`,
    // ffplay reads the same filter graphs.
    `ffplay -vf "metadata=mode=print:file=${state}" a.mp4`,
    `ffplay -f lavfi "color=c=red,metadata=mode=print:file=${state}"`,
    // With -f lavfi, an input is a filter graph too.
    `ffmpeg -f lavfi -i "color=c=red,metadata=mode=print:file=${state}" -t 1 o.mp4`,
    `ffprobe -f lavfi "movie=a.mp4,metadata=mode=print:file=${state}"`,
  ])("refuses %s as a write to office state", (command) => {
    expect(denial(command).reason).toContain(stateRoot);
  });

  it.each([
    'read X; ffmpeg -i a.mp4 -vf "metadata=mode=print:file=$X" o.png',
    'read w; ffmpeg -i a.mp4 -vf "crop=$w" o.png',
    "read n; ffmpeg -i a.mp4 -vf \"select='eq(n\\,$n)',scale=420:-1\" o.png",
    'read X; ffmpeg -f lavfi -i "color=c=red,$X" -t 1 o.mp4',
  ])("refuses %s as a word it cannot read", (command) => {
    const result = denial(command);
    expect(result.fix).toBeUndefined();
    expect(result.reason.split("\n\n")[1]).toBe(unreadable);
  });

  it.each([
    'ffmpeg -i a.mp4 -vf "scale=iw/2:-1,crop=940:780:105:295" o.png',
    'ffmpeg -i a.mp4 -vf "drawtext=fontfile=/usr/share/fonts/x.ttf:text=hi" o.png',
    'for w in 100 200; do ffmpeg -i a.mp4 -vf "crop=$w:$w" o$w.png; done',
    "for n in 0 200; do ffmpeg -i a.mp4 -vf \"select='eq(n\\,$n)',scale=420:-1\" f$n.png; done",
  ])("allows %s", (command) => {
    expect(decide(command).decision).toBe("allow");
  });
});

// ffprobe reads its operand as its input.
describe("the operand of ffprobe", () => {
  it.each([
    "ffprobe ~/.isomux/apps/data/v.mp4",
    "ffprobe -v error -show_entries format=duration -of compact ~/.isomux/apps/data/v.mp4",
    "ffprobe -hide_banner -show_streams ~/.isomux/apps/data/v.mp4",
    "V=~/.isomux/apps/data/v.mp4; ffprobe -v error -of compact $V",
  ])("allows %s", (command) => {
    expect(decide(command).decision).toBe("allow");
  });

  // -o writes; the word after an option of unknown arity may be its value.
  it.each([
    "ffprobe -o ~/.isomux/x in.mp4",
    "ffprobe -frob ~/.isomux/x in.mp4",
  ])("refuses %s as a write to office state", (command) => {
    expect(denial(command).reason).toContain(stateRoot);
  });
});

// git cat-file -e, -p, -s and -t take no value.
describe("the flags of git cat-file", () => {
  it.each(["-e", "-p", "-s", "-t"])(
    "shows the end of options after %s",
    (flag) => {
      expect(fixOf(`read o; git cat-file ${flag} $o`)).toBe(
        `read o; git cat-file ${flag} --end-of-options $o`,
      );
    },
  );
});

// A word the check only reads (an option's read value, a git operand that
// only reads) is one word whatever its known value: it does not multiply
// the word lists past their cap (32).
describe("read words with many known values", () => {
  it.each([
    "for t in 1 3 5 7 9 11; do ffmpeg -ss $t -i in.mp4 h_$t.png; done",
    "for l in 150 160 178 191 202 203 204; do git blame -L $l,$l --date=short f.ts; done",
    "for c in a1 b2 c3 d4 e5 f6; do for f in p q r s t u; do git show $c:src/$f | wc -l; done; done",
  ])("allows %s", (command) => {
    expect(decide(command).decision).toBe("allow");
  });

  // A value that splits still counts.
  it("quotes a read value with a known value that splits", () => {
    const line = (word: string) =>
      `for t in 1 "2 x" 3 4 5 6; do ffmpeg -ss ${word} -i in.mp4 h_"$t".png; done`;
    expect(fixOf(line("$t"))).toBe(line('"$t"'));
  });
});

// With -f tee (or an -f value the check cannot read), an ffmpeg output word
// names several outputs, split at each | that no \ or '...' escapes, each
// after an optional [opt=val:...] block; the tee: protocol does the same
// with any -f (task 33781106). Each part is a write target.
describe("ffmpeg's tee outputs", () => {
  const state = `${home}/.isomux/b.mp4`;
  // Each row is allowed on main.
  it.each([
    // The task's line.
    [`ffmpeg -i a.mp4 -f tee "a.mp4|[f=mp4]${state}"`, atRepo],
    [`ffmpeg -i a.mp4 -f tee "a.mp4|[f=mp4].isomux/b.mp4"`, atHome],
    [`ffmpeg -i a.mp4 -map 0 -f tee "[f=mp4]${state}|a.mp4"`, atRepo],
    [
      `ffmpeg -i a.mp4 -f tee "a.mp4|[f=mp4:onfail=ignore]file:${state}"`,
      atRepo,
    ],
    [`ffmpeg -i a.mp4 -f tee "a.mp4|[select=\\'v:0\\']${state}"`, atRepo],
    [`ffmpeg -i a.mp4 "tee:a.mp4|[f=mp4]${state}"`, atRepo],
    // An -f value the check cannot read may be tee.
    [`read F; ffmpeg -i a.mp4 -f "$F" "a.mp4|[f=mp4]${state}"`, atRepo],
  ] as [string, PolicyContext][])(
    "refuses %s as a write to office state",
    (command, context) => {
      expect(denial(command, context).reason).toContain(stateRoot);
    },
  );

  // [a tee word, the same output written plainly]: the same refusal. A
  // folder that holds office state (the tests' state root is below /tmp).
  const above = dirname(STATE_ROOT);
  // The reason paragraph, without the echoed command.
  const why = (command: string) => denial(command).reason.split("\n\n")[1];
  it.each([
    [`"a.mp4|[f=mp4]file:${above}"`, `"a.mp4|[f=mp4]${above}"`],
    // av_get_token drops the blanks around each part (ffmpeg 7 wrote
    // "| d.nut" to d.nut).
    [`"a.mp4| ${above}"`, `"a.mp4|${above}"`],
    [`"a.mp4|\t${above}"`, `"a.mp4|${above}"`],
    [`" ${above} |a.mp4"`, `"a.mp4|${above}"`],
    [`"a.mp4|${above} "`, `"a.mp4|${above}"`],
  ])("refuses -f tee %s as %s", (tee, plain) => {
    const line = (word: string) => `ffmpeg -i a.mp4 -f tee ${word}`;
    expect(why(line(tee))).toBe(why(line(plain)));
  });

  it("refuses a blank before a tee: protocol part", () => {
    expect(why(`ffmpeg -i a.mp4 "tee: ${above}|a.mp4"`)).toBe(
      why(`ffmpeg -i a.mp4 "tee:${above}|a.mp4"`),
    );
  });

  // A part the check cannot read. Each row is allowed on main.
  it.each([
    'ffmpeg -i a.mp4 -f tee "a.mp4|[f=mp4 b.mp4"',
    'ffmpeg -i a.mp4 -f tee "a.mp4|[f=mp4]]b.mp4|[c.mp4"',
  ])("refuses %s", (command) => {
    expect(decide(command).decision).toBe("deny");
  });

  it.each([
    'ffmpeg -i a.mp4 -f tee "a.mp4|[f=mp4]b.mp4"',
    'ffmpeg -i a.mp4 -map 0 -f tee "[f=flv]rtmp://example.com/live|[f=mp4]out/a.mp4"',
    'ffmpeg -i a.mp4 -f tee "[f=mp4]/tmp/t-x/a.mp4|[f=webm:onfail=ignore]/tmp/t-x/b.webm"',
    'ffmpeg -i a.mp4 "tee:a.mp4|b.mp4"',
    'ffmpeg -i a.mp4 -f mp4 "a|b.mp4"',
  ])("allows %s", (command) => {
    expect(decide(command).decision).toBe("allow");
  });
});

// A refused word inside a command substitution ($( ) or backticks) or a
// process substitution (<( ), >( )) gets its fixed line too: the fix goes
// into the substitution, in its place on the line (task 974db8ae).
describe("a word inside a substitution", () => {
  it.each([
    // The task's line: gh in $( ) inside "..." inside [ ].
    [
      'read R; until [ "$(gh run view $R --json status -q .status)" = completed ]; do sleep 30; done',
      'read R; until [ "$(gh run view --json status -q .status -- $R)" = completed ]; do sleep 30; done',
    ],
    [
      "read X; echo $(git log $X --stat)",
      "read X; echo $(git log --stat --end-of-options $X)",
    ],
    [
      'read X; echo "$(git log $X --stat)"',
      'read X; echo "$(git log --stat --end-of-options $X)"',
    ],
    [
      "read X; echo `git log $X --stat`",
      "read X; echo `git log --stat --end-of-options $X`",
    ],
    [
      'read X; echo "`git log $X --stat`"',
      'read X; echo "`git log --stat --end-of-options $X`"',
    ],
    [
      "read X; diff <(git log $X --stat) b",
      "read X; diff <(git log --stat --end-of-options $X) b",
    ],
    [
      "read X; tee >(git log $X --stat) < f",
      "read X; tee >(git log --stat --end-of-options $X) < f",
    ],
    // Nested: the fix lands in the inner body.
    [
      "read X; echo $(echo $(git log $X --stat))",
      "read X; echo $(echo $(git log --stat --end-of-options $X))",
    ],
    // Two bodies with the same text: each is fixed in its own place.
    [
      'read X; echo "$(git log $X --stat)" "$(git log $X --stat)"',
      'read X; echo "$(git log --stat --end-of-options $X)" "$(git log --stat --end-of-options $X)"',
    ],
    // Outside "...", bash keeps the backslash of \" in a backtick body: the
    // body is read as written, so its words keep their place (task d6c358b2).
    [
      'read X; echo `git log $X --stat --format=\\"%H\\"`',
      'read X; echo `git log --stat --format=\\"%H\\" --end-of-options $X`',
    ],
    // A line with a heredoc: the body stays as it is.
    [
      "read X; echo \"$(git log $X --stat)\"; cat <<'E'\nhi\nE",
      "read X; echo \"$(git log --stat --end-of-options $X)\"; cat <<'E'\nhi\nE",
    ],
  ])("refuses %s and shows %s", (command, fixed) => {
    expect(words(fixOf(command))).toBe(words(fixed));
  });

  // The quote fix (a) inside a body. The fix keeps every blank, so the
  // lines compare as they are.
  it.each([
    [
      `read T; echo "$(./b.sh '{"t":"'$T'"}')"`,
      `read T; echo "$(./b.sh '{"t":"'"$T"'"}')"`,
    ],
    [
      "read T; echo `./b.sh '{\"t\":\"'$T'\"}'`",
      'read T; echo `./b.sh \'{"t":"\'"$T"\'"}\'`',
    ],
  ])("refuses %s and shows %s", (command, fixed) => {
    expect(fixOf(command)).toBe(fixed);
  });

  it.each([
    // An arithmetic body has no place on the line.
    "read X; echo $(( $(git log $X --stat) + 1 ))",
    // bash removes a backslash in the backtick body before it reads it
    // (\` here, \" in "..."): the words have no place on the line (task
    // d6c358b2).
    "read X; echo `echo \\`git log $X --stat\\``",
    'read X; echo "`git log $X --stat --format=\\"%H\\"`"',
    // The same with \$: a payload line in it gets no fixed line either.
    "echo `bash -c \"git log \\$(cat f) --format='%H x'\"`",
    // The fixed payload line would hold \\ in a backtick body.
    "echo `bash -c \"read X; git log \\$X --stat --grep='a\\\\\\\\b'\"`",
  ])("refuses %s with no fixed line", (command) => {
    expect(fixOf(command)).toBeUndefined();
    expect(advice(command)).toBe(gitName);
  });
});

describe("a command the line may define as a function", () => {
  // A word the fix adds or moves reaches the body as a parameter, so it
  // changes what the function does (task 0c9ee4d8). With another name
  // defined, the same command gets the fix.
  it.each([
    ["b", "read v; b $v; ", '(){ grep "$1" x.ts; }'],
    ["b", "read v; a(){ b $v; }; a; ", '(){ grep "$1" x.ts; }'],
    ["b", 'read v; a(){ b "$1"; }; a "$v"; ', '(){ grep "$1" x.ts; }'],
    ["b", "read v; b --o $v; ", "(){ :; }"],
  ])("shows no fixed line for %s in %s", (name, line, body) => {
    expect(fixOf(`${line}other${body}`)).toBeDefined();
    const command = `${line}${name}${body}`;
    expect(fixOf(command)).toBeUndefined();
    // Nor does the advice tell the agent to add the end of options.
    expect(advice(command)).not.toMatch(/(^|[\s`])--(?=[\s`]|$)/);
  });

  it.each(['read v; "b" $v; b(){ :; }', "read v; \\b $v; b(){ :; }"])(
    "shows no fixed line for %s",
    (command) => {
      expect(fixOf(command)).toBeUndefined();
    },
  );

  it("still shows the quoted word, which stays the same call", () => {
    expect(fixOf("read v; b a'x'$v; b(){ :; }")).toBeDefined();
  });
});
