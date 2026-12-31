// A write to office state through an unquoted expansion that bash splits
// into words, or that moves which word is the write target (task db5e8060).
// bash expands, splits and removes empty words before the command reads its
// arguments, so the hook picks the command and its write targets from the
// words bash makes. Where it cannot know them, a write fails closed.

import { describe, expect, it } from "bun:test";
import { homedir } from "os";
import { STATE_ROOT } from "./config.ts";
import { evaluateProposedAction } from "./safety-policy.ts";

// These commands are classified only; none of them execute.
const tmpCwd = "/tmp/safety-split";

function decide(command: string, cwd = tmpCwd) {
  return evaluateProposedAction({ kind: "shell", command }, { cwd });
}

// The reason paragraph of a denial, without the echoed command or target.
function reason(command: string, cwd = tmpCwd): string {
  const result = decide(command, cwd);
  if (result.decision !== "deny") throw new Error(`not denied: ${command}`);
  return result.reason.split("\n\n")[1];
}

// Reference denials: a literal write to office state, and a write target
// the hook cannot resolve.
const stateRoot = reason("cp a ~/.isomux/x");
const nonLiteral = reason('cat > "$X/.isomux/x"');
const unknownWord = reason("perl -ne print $(ls a)");

describe("an unquoted variable that bash splits into words", () => {
  it.each([
    // The task's lines.
    'D="a $HOME/.isomux"; touch $D',
    'D="a $HOME/.isomux"; cp x $D',
    'D="a $HOME/.isomux/y"; scp x host:$D',
    // One word, but bash strips the leading blank.
    'D=" $HOME/.isomux"; touch $D',
    // The split moves the destination: cp -t ~/.isomux x.
    'D="-t $HOME/.isomux"; cp $D x',
    'D="-t $HOME/.isomux"; mv $D x',
    // Tabs and newlines are in the default IFS too.
    `D="a"$'\\t'"$HOME/.isomux"; touch $D`,
  ])("denies %p as a state-root write", (command) => {
    expect(reason(command)).toBe(stateRoot);
  });

  it.each([
    // The field .isomux, relative to the home folder.
    'D="x/.isomux"; IFS=/; touch $D',
    'IFS=:; D="a:.isomux"; touch $D',
    // IFS+= keeps the blanks and adds the character.
    'IFS+=:; D="a:.isomux"; touch $D',
  ])("splits on the IFS set on the line: %p", (command) => {
    expect(reason(command, homedir())).toBe(stateRoot);
  });

  it("splits only the text the expansion makes", () => {
    // bash: cp -t "a b/../.isomux" x. The quoted blank does not split, so
    // the target is the state root, not "a".
    expect(reason('A="-t a"; cp $A" b/../.isomux" x', homedir())).toBe(
      stateRoot,
    );
    // bash: cp -t a/../.isomux x. The literal "/" after $D does not split.
    expect(reason('IFS=/; D="-t/a"; cp $D/../.isomux x', homedir())).toBe(
      stateRoot,
    );
  });
});

describe("the words bash makes from a split", () => {
  it("removes an unquoted word whose expansion is empty", () => {
    // bash: cp -t ~/.isomux x.
    expect(reason("E=; cp -t $E ~/.isomux x")).toBe(stateRoot);
  });

  it("keeps an empty field between two IFS characters that are not blanks", () => {
    // bash: sed -i -e '' ~/.isomux/x.
    expect(reason('IFS=:; X="-e::$HOME/.isomux/x"; sed -i $X')).toBe(stateRoot);
  });

  it("starts with an empty field after a leading IFS character that is not a blank", () => {
    // bash: sed -i -e '' ~/.isomux/x.
    expect(reason('IFS=:; X=":$HOME/.isomux/x"; sed -i -e $X')).toBe(stateRoot);
  });

  it("starts a field at an empty quoted part", () => {
    // bash: ""$X gives an empty word and then the path.
    expect(reason('X=" $HOME/.isomux/x"; sed -i -e ""$X')).toBe(stateRoot);
  });
});

describe("an expansion that changes which word is the write target", () => {
  it.each([
    // The command name.
    "C=touch; $C ~/.isomux/x",
    'C=touch; "$C" ~/.isomux/x',
    'C="cp x $HOME/.isomux"; $C',
    'C="tee $HOME/.isomux/x"; echo hi | $C',
    // A flag or an operand with its option.
    "T=-t; cp $T ~/.isomux x",
    'T=-t; cp "$T" ~/.isomux x',
    "O=of=$HOME/.isomux/x; dd if=/dev/zero $O",
    // A find action.
    "F=-exec; find . $F touch ~/.isomux/x \\;",
    'C="find . -exec touch $HOME/.isomux/x ;"; $C',
  ])("denies %p as a state-root write", (command) => {
    expect(reason(command)).toBe(stateRoot);
  });

  it.each([
    'C="bash -c"; $C "touch ~/.isomux/x"',
    'P=-c; bash $P "touch ~/.isomux/x"',
    'B=bash; $B -c "touch ~/.isomux/x"',
    'E=eval; $E "touch ~/.isomux/x"',
  ])("checks the payload of a shell it makes: %p", (command) => {
    expect(reason(command)).toBe(stateRoot);
  });
});

describe("an assignment before the command", () => {
  it.each(["A+=x touch ~/.isomux/y", "A[1]=x touch ~/.isomux/y"])(
    "is not read as the command: %p",
    (command) => {
      expect(reason(command)).toBe(stateRoot);
    },
  );
});

describe("a parameter operator", () => {
  it.each([
    // U is set nowhere: bash uses the default, cp -t ~/.isomux x.
    "cp ${U:--t} ~/.isomux x",
    "cp ${U--t} ~/.isomux x",
    // X is set: bash uses the alternative.
    "X=1; cp ${X:+-t} ~/.isomux x",
    // The default splits: cp y x <state root>.
    `cp y \${U:-x ${STATE_ROOT}}`,
  ])("checks the operand as a value: %p", (command) => {
    expect(reason(command)).toBe(stateRoot);
  });

  it("assigns the operand of := for the rest of the line", () => {
    expect(decide(": ${D:=$HOME/.isomux}; touch $D/x").decision).toBe("deny");
    expect(reason(`: \${D:=${STATE_ROOT}}; touch $D/x`)).toBe(stateRoot);
  });

  it("denies a pattern operator on a name the line sets", () => {
    // ${X%.x} is the state root, which the hook does not compute.
    expect(reason(`X=${STATE_ROOT}.x; cp a \${X%.x}`)).toBe(nonLiteral);
  });

  it.each(["mkdir -p ${TMPDIR:-/tmp}/foo", "cp a ${U:-/tmp/b}"])(
    "allows a default outside the state root: %p",
    (command) => {
      expect(decide(command).decision).toBe("allow");
    },
  );
});

describe("a split the hook cannot follow", () => {
  it.each([
    // Its words, and so the write target, are unknown.
    // cp $D x could be cp -t ~/.isomux x.
    "printf -v D %s x; cp $D x",
    // As a shell flag: bash -c, or not.
    'printf -v P -c; bash $P "touch /tmp/x"',
    // An IFS the hook cannot read.
    "IFS=$X; D=/tmp/a; touch $D",
    "read IFS; D=/tmp/a; touch $D",
    "read -r l IFS < f; D=/tmp/a; touch $D",
  ])("denies %p", (command) => {
    expect(reason(command)).toBe(unknownWord);
  });

  it.each([
    // The words of an unknown command are write targets too (task 0b12c74c).
    "printf -v C touch; $C ~/.isomux/x",
    "printf -v U x; C=touch; $C $U ~/.isomux/x",
    'C="cp x"; printf -v U y; $C $U ~/.isomux',
    "X=a; C=touch; $C ${X%.y} ~/.isomux/x",
    'C=touch; $C ${U:-"q"} ~/.isomux/x',
  ])("denies %p, where an expansion names the command", (command) => {
    // The other words are unknown, but the command is touch or cp.
    expect([nonLiteral, stateRoot, unknownWord]).toContain(reason(command));
  });

  it("allows a bare word after an eval that gives IFS a literal value", () => {
    const command = "eval 'IFS=,'; S=abc; git show $S:x";
    expect(decide(command).decision).toBe("allow");
  });

  it("denies past the cap when an expansion names the command", () => {
    const names = Array.from({ length: 6 }, (_, i) => `N${i}`);
    const command =
      names.map((n) => `${n}=a || ${n}=b; `).join("") +
      `C=touch; $C ${names.map((n) => `$${n}`).join(" ")} ~/.isomux/x`;
    expect([nonLiteral, stateRoot, unknownWord]).toContain(reason(command));
  });

  it("denies past the cap on word combinations, and stays fast", () => {
    // Each name has two values; six words make 64 combinations.
    const names = Array.from({ length: 6 }, (_, i) => `N${i}`);
    const command =
      names.map((n) => `${n}=/tmp/p || ${n}=/tmp/q; `).join("") +
      `touch ${names.map((n) => `$${n}`).join(" ")}`;
    const started = performance.now();
    expect(reason(command)).toBe(unknownWord);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it.each(["echo $U", "printf -v D %s x; echo $D", "printf -v D %s x; cat $D"])(
    "allows %p, which writes nothing",
    (command) => {
      expect(decide(command).decision).toBe("allow");
    },
  );
});

describe("a split that stays outside the state root", () => {
  it.each([
    // Quoted: one word, the relative folder "a ~".
    ['D="a $HOME/.isomux"; touch "$D"', homedir()],
    ['D="a b"; touch $D', tmpCwd],
    // bash does not split a redirect target ("ambiguous redirect").
    ['D="a $HOME/.isomux"; echo hi > $D', homedir()],
  ])("allows %p", (command, cwd) => {
    expect(decide(command, cwd).decision).toBe("allow");
  });
});
