// A CSS attribute selector that bash may read as a glob (task 2cdefe82):
// `bash foo.sh out '[data-ask="a"]'` hands the script a literal word, and the
// check also reads the arguments as a line the script may run (eval "$*"),
// where the quotes are gone. Each match named here was checked in bash 5.2.21
// with files of those names. These commands are classified only; none of them
// execute.

import { describe, expect, it } from "bun:test";
import { homedir } from "os";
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
