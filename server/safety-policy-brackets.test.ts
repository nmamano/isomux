// A bracket of a glob ([...]) against the name it may match (task 813e0ab1).
// Each match named here was checked in bash 5.2.21 with files of those names,
// also with nocaseglob on and with globasciiranges off. These commands are
// classified only; none of them execute.

import { describe, expect, it } from "bun:test";
import { evaluateProposedAction } from "./safety-policy.ts";

function decide(command: string): { decision: string; reason?: string } {
  return evaluateProposedAction(
    { kind: "shell", command },
    { cwd: "/tmp/project" },
  );
}

/** The refusal without the command it quotes. */
function refusal(command: string) {
  const { decision, reason } = decide(command);
  return { decision, reason: reason?.replace(/\n\nCommand: [\s\S]*$/, "") };
}

describe("a bracket that cannot match a protected name passes", () => {
  const selectors = `'[data-sidebar-agent-settings]' 'button[data-settings-part="engine"]'`;
  const commands = [
    // s-p runs backwards: bash matches nothing with it, not everything.
    `bash foo.sh out 'b[s-p="e"]'`,
    `sh foo.sh out 'b[s-p="e"]'`,
    `source foo.sh out 'b[s-p="e"]'`,
    `. foo.sh out 'b[s-p="e"]'`,
    `(bash scripts/loading-check.sh /tmp/x/out --name agent-engine -- ${selectors} > /tmp/x/out.log 2>&1; echo "ld=$?") &`,
    `touch b[s-p=e]`,
    `touch ~/.isomu[z-a]/f`,
    `cat /proc/12/[z-a]nviron`,
    // The other members count as they are.
    `touch ~/.isomu[[:digit:]]/f`,
    `touch ~/.isomu[![:alpha:]]/f`,
    `touch ~/.isomu[[=y=]]/f`,
    `touch ~/.isomu[[.y.]-z]/f`,
    `touch ~/.isomu[!x]/f`,
    `touch ~/.isomu[!w-y]/f`,
    `touch ~/.isomu[!a-[.z.]]/f`,
    `touch ~/.isomu[!]x]/f`,
    // A bracket is one character of the name, wherever it ends.
    `touch ~/.isom[ux]/f`,
    `touch ~/.isom[a\\]ux]/f`,
    // A bracket with no end is text.
    `touch ~/.isomu[x/f`,
    // Only wildcards: the text does not name environment.d.
    `touch ./*[[:alpha:]]`,
    // The usual glob for names with no leading dot.
    `touch ~/[!.]*/x`,
  ];
  for (const command of commands)
    it(command, () => {
      expect(decide(command).decision).toBe("allow");
    });
});

describe("a bracket that can match a protected name is refused as it is", () => {
  const state = "touch ~/.isomux/f";
  const environ = "cat /proc/12/environ";
  const manager = "touch ~/.config/environment.d/f";
  // [command, the literal command it can be]
  const rows: [string, string][] = [
    // A first ] is a member.
    ["touch ~/.isomu[]x]/f", state],
    ["touch ~/.isomu[!]a]/f", state],
    ["touch ~/.isomu[^]a]/f", state],
    ["touch ~/.isomu[\\]x]/f", state],
    ["cat /proc/12/[]e]nviron", environ],
    ["touch ~/.iso[][m]u[x]/f", state],
    // Classes, equivalence classes and collating elements.
    ["touch ~/.isomu[[:alpha:]]/f", state],
    ["touch ~/.isomu[![:digit:]]/f", state],
    ["touch ~/.isomu[[:digit:]x]/f", state],
    ["touch ~/.isomu[[:alpha:]-a]/f", state],
    ["touch ~/.isomu[[=x=]]/f", state],
    ["touch ~/.isomu[[.x.]]/f", state],
    ["touch ~/.isomu[[.x.]-z]/f", state],
    ["touch ~/.isomu[a-[.z.]]/f", state],
    ["cat /proc/12/[[:alpha:]]nviron", environ],
    ["touch ~/.config/environment.[[:alpha:]]/f", manager],
    // An unknown class or element: x is a member, or nothing is excluded.
    ["touch ~/.isomu[x[:foo:]]/f", state],
    ["touch ~/.isomu[![:foo:]]/f", state],
    ["touch ~/.isomu[![.zz.]]/f", state],
    // bash matches nothing with these; zsh knows more classes.
    ["touch ~/.isomu[[:foo:]]/f", state],
    ["touch ~/.isomu[[.zz.]]/f", state],
    // A [ with no class after it is a member.
    ["touch ~/.isomu[[x]/f", state],
    ["touch ~/.isomu[[:x]/f", state],
    // A backward range: the other members count, and in a negated bracket it
    // excludes nothing.
    ["touch ~/.isomu[z-ax]/f", state],
    ["touch ~/.isomu[!z-a]/f", state],
    ["touch ~/.isomu[!x-a]/f", state],
    ["cat /proc/12/[!e-a]nviron", environ],
    ["touch ~/.config/environment.[z-ad]/f", manager],
    // Its - was quoted: three members.
    [`touch ~/.isomu[x"-"a]/f`, state],
    // Its first - was quoted: 9, then a range from - or a class.
    [`touch ~/.isomu[a9"-"-z]/f`, state],
    [`touch ~/.isomu[z"-"[:alpha:]]/f`, state],
    // A quoted ] is a member, and the bracket ends after it.
    ["touch ~/.isomu[a\\]x]/f", state],
    ["touch ~/.isomu[z-a\\]x]/f", state],
    ["touch ~/.iso[a\\]m]u[x]/f", state],
    ["touch ~/.is[[:alpha:]]mu[x]/f", state],
    ["touch ~/.isomu[a\\]\\[x]/f", state],
    ["touch ~/.config/environment[+-\\]]d/f", manager],
    // A quoted [ opens no class, so the ] after it is the end.
    [`touch ~/.isomu[x"[:"a:]/f`, state],
    // nocaseglob off: X is not x.
    ["touch ~/.isomu[!X]/f", state],
    ["cat /proc/12/[!E]nviron", environ],
    // nocaseglob on: both ends of a range fold.
    ["touch ~/.isomu[X]/f", state],
    ["touch ~/.isomu[a-Z]/f", state],
    ["touch ~/.isomu[_-Z]/f", state],
    ["cat /proc/12/[a-Z]nviron", environ],
    // globasciiranges off: punctuation sorts before letters.
    ["touch ~/.isomu[~-z]/f", state],
    // globasciiranges off: a sorts before A.
    ["cat /proc/12/t[!A-z]sk/12/environ", environ],
    // An extglob group can be any name.
    ["cat /proc/12/@(environ)", environ],
    // A script can run its arguments (eval "$*"): the quotes are gone there.
    [`bash foo.sh touch '~/.isomu["x"]/f'`, state],
    [`bash foo.sh touch '~/.isomu["z-ax"]/f'`, state],
  ];
  for (const [command, literal] of rows)
    it(command, () => {
      const expected = refusal(literal);
      expect(expected.decision).toBe("deny");
      expect(refusal(command)).toEqual(expected);
    });
});
