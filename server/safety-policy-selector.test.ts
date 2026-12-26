// A CSS attribute selector that bash may read as a glob (task 2cdefe82):
// `bash foo.sh out '[data-ask="a"]'` hands the script a literal word, and the
// check also reads the arguments as a line the script may run (eval "$*"),
// where the quotes are gone. Each match named here was checked in bash 5.2.21
// with files of those names. These commands are classified only; none of them
// execute.

import { describe, expect, it } from "bun:test";
import { homedir } from "os";
import { STATE_ROOT } from "./config.ts";
import { evaluateProposedAction } from "./safety-policy.ts";

function decide(command: string, cwd = "/tmp/project") {
  return evaluateProposedAction({ kind: "shell", command }, { cwd }).decision;
}

describe("a script's argument that is an attribute selector passes", () => {
  const selectors = [
    `[data-ask="a"]`,
    `[data-x='a']`,
    `[data-a-b="z"]`,
    `[href^="https://a.b/c?d=1"]`,
    `[a="b"], [c="d"]`,
    `[x="a"] [data-open]`,
    `.card [data-x="a"]`,
    `[data-x="a"] > b`,
    `[data-x="a"]:hover`,
    `[role="tab"][data-id="a-b"]`,
    // As a glob it matches the name - alone, which is no option.
    `[data-testid="a-b"]`,
  ];
  for (const selector of selectors)
    it(selector, () => {
      const argument = `'${selector.replaceAll("'", `'\\''`)}'`;
      expect(decide(`bash foo.sh out --root ${argument}`)).toBe("allow");
    });

  it("with more than one selector, in a subshell with a redirect", () => {
    expect(
      decide(
        `(timeout 140 bash check.sh /tmp/x/card --root '[data-ask="d0"]' -- '[data-nav="asks"]' > /tmp/x/card.log 2>&1; echo "ld=$?") &`,
      ),
    ).toBe("allow");
  });
});

it("seven selectors that can match - pass in one call", () => {
  const selectors = `'[data-testid="a-b"]' `.repeat(7);
  expect(decide(`bash foo.sh out ${selectors}`)).toBe("allow");
});

describe("a bracket glob that may name more than an operand is refused", () => {
  // [command, a word bash can make of the glob]
  const rows: [string, string][] = [
    // An option, or a +word.
    [`prog [!a="b"]:hover`, "-:hover"],
    [`prog [a="-"]:hover`, "-:hover"],
    [`prog [a="b-c"][d="e"]`, "-e"],
    [`prog [a-b-c="x"]:hover`, "-:hover"],
    [`vim [a="+"]:hover`, "+:hover"],
    [`prog [""!a]x`, "-x"],
    [`prog [""]-]x`, "-x"],
    [`prog ["\n"-]x`, "-x"],
    // A subcommand or a key.
    [`npm [r="r"]un x`, "run"],
    [`npm [r="r"][u="u"][n="n"] x`, "run"],
    [`npm [c][i]`, "ci"],
    [`git [r="r"][m="m"] -rf x`, "rm"],
    [`tar [x="x"][f="f"] a.tar`, "xf"],
    [`bash foo.sh 'git [r="r"][m="m"] -rf x'`, "rm"],
    // Standard input.
    [`make -f [a="-"]`, "-"],
    [`bash foo.sh make -f '[a="-"]'`, "-"],
    // The option before it is any of its values, not the first only.
    [`x=-k; x=-f; make $x [a="-"]`, "-"],
    [`for x in -k -f; do make $x [a="-"]; done`, "-"],
  ];
  for (const [command, word] of rows)
    it(`${JSON.stringify(command)} can hold ${word}`, () => {
      expect(decide(command)).toBe("deny");
    });
});

describe("a selector hides no other word of its line", () => {
  const rows: [string, string?][] = [
    [`bash foo.sh touch ~/.isomux/x '[data-ask="a"]'`],
    [`bash foo.sh out '[data-ask="a"]' '*"b"'`],
    [`bash foo.sh 'prog [data-ask="a"]; rm -rf ~/.isomux'`],
    [`bash foo.sh "prog *" '[data-ask="a"]'`, homedir()],
  ];
  for (const [command, cwd] of rows)
    it(command, () => {
      expect(decide(command, cwd)).toBe("deny");
    });
});

// A script's arguments are also read as a line the script may run, where a
// quoted > is a redirect and the glob before it a word of its own (task
// 9f6337df).
describe("a glob before a quoted redirect passes as a script's argument", () => {
  const rows = [
    `bash foo.sh /tmp/t-x/out --name d --root '[data-tabs]' -- '[data-tab="personal"]' '[data-picker]=>Ines'`,
    `bash foo.sh out '[data-x]= > Ines'`,
    `bash foo.sh out '*=>Ines'`,
    `bash foo.sh out '* => Ines'`,
    `bash foo.sh out "[data-x]=>Ines"`,
    `bash foo.sh out '[data-x]=<b>'`,
    `zsh foo.sh out '[data-x]=>Ines'`,
    `fish foo.sh out '[data-x]=>Ines'`,
    `source foo.sh out '[data-x]=>Ines'`,
    `bash -s out '[data-x]=>Ines' < foo.sh`,
    `$C out '[data-x]=>Ines'`,
  ];
  for (const command of rows)
    it(command, () => {
      expect(decide(command)).toBe("allow");
    });

  for (const arrow of ["->", "=>"])
    it(`in two lines, with ${arrow}`, () => {
      const line = `bash foo.sh /tmp/t-x/out --name d -- '[data-tab="personal"]' '[data-picker] ${arrow} Ines'`;
      expect(decide(`${line}\n${line}`)).toBe("allow");
    });
});

describe("a glob before a redirect that may be real stays refused", () => {
  // [command, the word or target its refusal names]
  const rows: [string, string][] = [
    // The rest of the argument, and of the line, is still read.
    [`bash foo.sh out '[x]=> ~/.isomux/f'`, "~/.isomux/"],
    [`bash foo.sh out '[x]=> f; rm -rf ~/.isomux'`, "~/.isomux/"],
    [`bash foo.sh out '[x]=> f; touch' ~/.isomux/x`, "~/.isomux/"],
    [`bash foo.sh out '*=>f' '?"b"'`, `?"b"`],
    // The same text in an argument of its own.
    [`bash foo.sh out '*=>f' '*='`, "*="],
    [`bash foo.sh out '[x]=' '>Ines'`, "[x]="],
    // The whole argument may be a command line.
    [`bash foo.sh 'prog *.txt > f'`, "*.txt"],
    // No quotes: bash globs it and opens the file.
    ["out [data-x]=>Ines", "[data-x]="],
    // A program whose words the check knows.
    [`bash foo.sh git '[r]m > x' -rf y`, "[r]m"],
    [`bash foo.sh make '*=>f'`, "*="],
    // The line shows that the text runs again.
    [`bash -c 'eval "$*"' _ prog '*.txt > f'`, "*.txt"],
    [`f(){ eval "$*"; }; f prog '*.txt > f'`, "*.txt"],
    [`set -- prog '*.txt > f'; eval "$*"`, "*.txt"],
    [`bash -s prog '*.txt > f' <<< 'eval "$*"'`, "*.txt"],
    [`bash -s prog '*.txt > f' <<'X'\neval "$*"\nX`, "*.txt"],
    [`echo 'eval "$*"' | bash -s prog '*.txt > f'`, "*.txt"],
    [`bash <(echo 'eval "$*"') prog '*.txt > f'`, "*.txt"],
    [`source /dev/stdin prog '*.txt > f' <<< 'eval "$*"'`, "*.txt"],
    // So does a script the check cannot read whole, and a name that is
    // command output or may be a shell with its script on the line.
    [`bash <(cat a.sh; echo 'eval "$*"') prog '*.txt > f'`, "*.txt"],
    [`source <(cat a.sh; echo 'eval "$*"') prog '*.txt > f'`, "*.txt"],
    [`$(echo eval) prog '*.txt > f'`, "*.txt"],
    [`$C -s prog '*.txt > f' <<< 'eval "$*"'`, "*.txt"],
    [`$C <(echo 'eval "$*"') prog '*.txt > f'`, "*.txt"],
    [`$C -c x prog '*.txt > f'`, "*.txt"],
    // The target is relative to a folder the check does not know.
    [`cd "$D"; bash foo.sh cat '*.txt > joined.log'`, "joined.log"],
  ];
  for (const [command, named] of rows)
    it(command, () => {
      const result = evaluateProposedAction(
        { kind: "shell", command },
        { cwd: "/tmp/project" },
      );
      expect(result.decision).toBe("deny");
      // The word or target, not the command, which a refusal can echo.
      const reason = result.decision === "deny" ? result.reason : "";
      expect(reason.replaceAll(command, "")).toContain(named);
    });
});

// "a -> b" and "a => b" in a script's argument are text, not a write of b
// (task 4f6404e4). The hook cannot know that, so after a cd to a folder it
// does not know, only a target that may be protected is refused.
describe("an arrow in a script's argument is no write of a relative file", () => {
  const rows = [
    `D=/tmp/no-such-dir; cd $D/keyed; bash scripts/no-such.sh $D/x -- '[data-a] -> Marco'; true`,
    `cd "$D"; bash /abs/x.sh 'a -> b'`,
    `cd "$D"; bash x.sh out -- '[data-a] => Marco' '[b] -> Open in editor'`,
    `cd "$D"; bash x.sh '[data-a] -> [data-b]'`,
    `cd "$D"; source x.sh 'a -> b'`,
    `cd "$D"; bash -s 'a -> b' < x.sh`,
    // A command that may move the shell.
    `$Q x; bash x.sh 'a -> b'`,
    // The controls of the folder rows below.
    `D=/tmp/x; cd $D; bash x.sh 'a -> b'`,
    `D=~/.config; cd $D; bash x.sh 'a -> 10.conf'`,
    // An argument that may be a folder command of the script.
    `bash x.sh . 'a -> b'`,
    `bash x.sh cd /tmp/x 'a -> b'`,
    // $PWD in the argument: the check reads it a second time.
    `cd "$D"; bash x.sh 'X=$PWD; a -> b'`,
    // A * elsewhere on the line names no protected folder.
    `rm -f -- /tmp/out/*; cd "$D"; bash x.sh 'a -> b'`,
  ];
  for (const command of rows)
    it(command, () => {
      expect(decide(command)).toBe("allow");
    });
});

describe("an arrow whose target may be protected stays refused", () => {
  const rows = [
    `cd "$D"; bash x.sh 'a -> ~/.isomux/x'`,
    `cd "$D"; bash x.sh 'a -> ../.isomux/x'`,
    `cd "$D"; bash x.sh 'a -> .iso*/x'`,
    // The folder is known to the read rules.
    `D=~/.isomux; cd $D; bash x.sh 'a -> b'`,
    `D=~/.isomux; cd $D; bash x.sh 'a -> [x]b'`,
    `D=.iso; cd ~/\${D}mux; bash x.sh 'a -> b'`,
    `D=~/.config/environment.d; cd $D; bash x.sh 'a -> 10.conf'`,
    // The script may move, or stay where it starts.
    `cd ~/.isomux; bash x.sh . 'a -> b'`,
    `cd ~/.isomux; bash x.sh . 'bash y.sh "a -> b"'`,
    // The arguments name the folder.
    `bash x.sh cd ~/.isomux 'a -> b'`,
    `bash x.sh 'cd ~/.isomux' 'a -> b'`,
    // The line names the folder, and the rest of the path is unknown.
    `cd ~/.isomux; cd "$X"; bash x.sh 'a -> b'`,
    `cd ~/.isomux/$X; bash x.sh 'a -> b'`,
    `cd ~/.iso"mux"/$X; bash x.sh 'a -> b'`,
    `cd ~/.isomu?/$X; bash x.sh 'a -> b'`,
    `cd ~/{.isomux,x}/$X; bash x.sh 'a -> b'`,
    `cd $ISOMUX_HOME/$X; bash x.sh 'a -> b'`,
    `cd ~/.config/systemd/$X; bash x.sh 'a -> 10.conf'`,
    `cd ~/.config/environment.d/$X; bash x.sh 'a -> 10.conf'`,
    // A state root that is not named .isomux.
    `cd ${STATE_ROOT}/$X; bash x.sh 'a -> b'`,
    `cd ${STATE_ROOT}; bash x.sh . 'a -> b'`,
    `bash x.sh cd ${STATE_ROOT} 'a -> b'`,
  ];
  for (const command of rows)
    it(command.replaceAll(STATE_ROOT, "STATE_ROOT"), () => {
      expect(decide(command)).toBe("deny");
    });

  it("where the agent's own folder is protected, or not known", () => {
    const command = `bash x.sh . 'a -> b'`;
    expect(decide(command, `${homedir()}/.isomux`)).toBe("deny");
    expect(decide(command, "")).toBe("deny");
  });
});

describe("a relative write in an unknown folder stays refused", () => {
  // [command, the target its refusal names]
  const rows: [string, string][] = [
    [`D=/tmp/no-such-dir; cd $D/keyed; echo hi > Marco`, "Marco"],
    // No quotes: bash opens the file.
    [`cd "$D"; a -> b`, "b"],
    // No arrow.
    [`cd "$D"; bash x.sh 'a > b'`, "b"],
    [`cd "$D"; bash x.sh 'a - > b'`, "b"],
    [`cd "$D"; bash x.sh 'a ->> b'`, "b"],
    [`cd "$D"; bash x.sh 'a ->| b'`, "b"],
    [`cd "$D"; bash x.sh "echo '-'> b"`, "b"],
    [`cd "$D"; bash x.sh 'a >&->b'`, "b"],
    // The rest of the argument is still read.
    [`cd "$D"; bash x.sh 'a -> b > c'`, "c"],
    [`cd "$D"; bash x.sh 'a -> b; echo hi > c'`, "c"],
    [`cd "$D"; bash x.sh 'a -> $X'`, "$X"],
    // The line shows that the text runs.
    [`cd "$D"; bash -c 'eval "$1"' _ 'a -> b'`, "b"],
    [`cd "$D"; eval 'a -> b'`, "b"],
    [`cd "$D"; f(){ eval "$1"; }; f 'a -> b'`, "b"],
    [`cd "$D"; set -- 'a -> b'; eval "$1"`, "b"],
    [`cd "$D"; bash -s 'a -> b' <<< 'eval "$1"'`, "b"],
  ];
  for (const [command, target] of rows)
    it(command, () => {
      const result = evaluateProposedAction(
        { kind: "shell", command },
        { cwd: "/tmp/project" },
      );
      expect(result.decision).toBe("deny");
      const reason = result.decision === "deny" ? result.reason : "";
      expect(reason.replaceAll(command, "").split("\n")).toContain(
        `Bash target: ${target}`,
      );
    });
});
