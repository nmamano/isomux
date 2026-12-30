// findmnt, lsblk, journalctl and systemctl only read with some of their
// options and verbs (task b5a8eaad). A call whose every word the hook knows to
// only read passes, in a protected folder too; any other call counts as one
// that can write, as before. These commands are classified only; none of them
// run.

import { describe, expect, it } from "bun:test";
import { homedir } from "os";
import { dirname } from "path";
import { STATE_ROOT } from "./config.ts";
import { evaluateProposedAction } from "./safety-policy.ts";

const decide = (command: string) =>
  evaluateProposedAction(
    { kind: "shell", command },
    { cwd: "/tmp/t-x/project" },
  );

function reason(command: string) {
  const result = decide(command);
  if (result.decision !== "deny") throw new Error(`not denied: ${command}`);
  return result.reason;
}

// The reason paragraph of a reference denial: a literal write to office
// state.
const stateRoot = reason("cp a ~/.isomux/x").split("\n\n")[1];

const inState = (command: string) => `cd ~/.isomux && ${command}`;

describe("a call that only reads", () => {
  it.each([
    "findmnt /",
    `findmnt -no FSTYPE,OPTIONS ${dirname(homedir())}`,
    "findmnt -T ~/.isomux",
    "findmnt --target ~/.isomux --output=SOURCE --json",
    "/usr/bin/findmnt /",
    `lsblk ${dirname(STATE_ROOT)}`,
    "lsblk -fpo NAME,SIZE /",
  ])("allows %s", (command) => {
    expect(decide(command).decision).toBe("allow");
  });

  it.each([
    "journalctl -u isomux --no-pager",
    "journalctl -u isomux --since 05:21 --no-pager | grep error",
    // A cluster that ends in an option with a value, and a joined value.
    "journalctl -xeu isomux -n50",
    "journalctl -u isomux -n 50 -o cat _PID=1",
    // A value that starts with a dash.
    "journalctl -u isomux --since -1h",
    "journalctl -u isomux -b -1",
    "journalctl -u isomux --boot -1",
    "journalctl --quiet -- _PID=1",
    // The pager's value is a command the hook reads on its own.
    "SYSTEMD_PAGER=cat journalctl -u isomux",
    "sudo journalctl -u isomux",
    "systemctl status isomux",
    "systemctl show -p MainPID --value isomux",
    "systemctl --user cat isomux.service",
    "systemctl is-active isomux",
    "systemctl is-enabled isomux",
    "systemctl is-failed isomux",
    "systemctl list-units --all 'isomux*'",
    "systemctl list-timers isomux.timer",
    // The verb after an option's value, and options after the verb.
    "systemctl -n 5 status isomux --no-pager -l",
    // A glob that starts with literal text cannot become an option.
    "systemctl status isomux*",
    "systemctl status -- *",
    // find gives each path after its start folder.
    "find . -exec journalctl -u isomux {} +",
  ])("allows %s in a protected folder", (command) => {
    expect(decide(inState(command)).decision).toBe("allow");
  });
});

describe("a call that may write", () => {
  it.each([
    `journalctl --cursor-file=${STATE_ROOT}/x`,
    `journalctl --cursor-f=${STATE_ROOT}/x`,
    "journalctl --cursor-file ~/.isomux/x",
    // It prints parts of the file it names.
    "findmnt -F ~/.isomux/secrets/x",
    "findmnt -nF ~/.isomux/secrets/x",
    "findmnt --tab-file=.isomux/secrets/x -T ~/.isomux",
    "lsblk --sysroot ~/.isomux",
  ])("refuses %s as a write to office state", (command) => {
    expect(reason(command)).toContain(stateRoot);
  });

  it.each([
    "journalctl --cursor-file=agents.json",
    "journalctl --cursor-f=agents.json",
    "journalctl --rotate -u isomux",
    "journalctl --vacuum-size=1M",
    "journalctl --vac=1M",
    "journalctl --no-such-option -u isomux",
    "journalctl -xZu isomux",
    // The value of these options is only ever joined, so the next word is an
    // option too.
    "findmnt -p -F secrets/x",
    "findmnt --poll -F secrets/x",
    "findmnt --tree -F secrets/x",
    "lsblk -T --sysroot x",
    "lsblk --tree --sysroot x",
    "journalctl -b --cursor-file=agents.json",
    "journalctl --boot --cursor-file=agents.json",
    "journalctl -n --cursor-file=agents.json",
    "journalctl --lines --cursor-file=agents.json",
    "journalctl --case-sensitive --cursor-file=agents.json",
    // Verbs that change something, start a program or do not exist.
    "systemctl restart isomux-x",
    "systemctl edit isomux-x",
    "systemctl help isomux",
    "systemctl stat isomux",
    // status is the value of -n here.
    "systemctl -n status edit isomux-x",
    "systemctl status --no-such-option isomux",
    "systemctl --root=x is-enabled isomux",
    "journalctl -u isomux > out",
    "/tmp/t-x/journalctl -u isomux",
  ])("refuses %s in a protected folder", (command) => {
    expect(reason(inState(command))).toContain(stateRoot);
  });

  // A word that bash may turn into an option, or into more words.
  it.each([
    "journalctl *",
    "journalctl ?-x",
    "journalctl -u *",
    // With nullglob the first value goes away, and --cursor-file is an
    // option.
    "journalctl -u isomux* -u --cursor-file=agents.json",
    "journalctl {x,--cursor-file=agents.json}",
    "journalctl -u {x,--cursor-file=agents.json}",
    "journalctl -u $(x)",
    'journalctl "$(x)"',
    "systemctl $(x) isomux",
    // The run gets words that the line does not show.
    "ls | xargs journalctl -u isomux",
    "ls | xargs -I% journalctl %",
    "ls | xargs systemctl status isomux",
    "find . -exec systemctl {} isomux \\;",
  ])("refuses %s in a protected folder", (command) => {
    expect(decide(inState(command)).decision).toBe("deny");
  });

  it.each([
    "U='x --cursor-file=agents.json'; cd ~/.isomux; journalctl -u $U",
    "read U; cd ~/.isomux; journalctl -u $U",
    'read U; cd ~/.isomux; journalctl "$U"',
    "read V; cd ~/.isomux; systemctl $V isomux",
    // bash puts the value of HOME there.
    `HOME=--cursor-file=agents.json; cd ${STATE_ROOT}; journalctl ~`,
  ])("refuses %s", (command) => {
    expect(decide(command).decision).toBe("deny");
  });
});

describe("a variable that gives the program options or a file", () => {
  it.each([
    // systemd gives its value to less, whose -o writes a file.
    ["SYSTEMD_LESS", "journalctl -u isomux"],
    ["SYSTEMD_LESS", "systemctl status isomux"],
    // A lesskey file or text can set LESS, over the one systemd sets.
    ["LESSKEYIN", "journalctl -u isomux"],
    ["LESSKEY", "journalctl -u isomux"],
    ["LESSKEY_CONTENT", "systemctl status isomux"],
    // libblkid writes its cache there.
    ["BLKID_FILE", "findmnt LABEL=x"],
    // findmnt prints the file, as with -F.
    ["LIBMOUNT_FSTAB", "findmnt -s"],
    ["LIBMOUNT_MTAB", "findmnt -m"],
  ])("refuses %s with %s", (name, call) => {
    for (const command of [
      `${name}=x ${call}`,
      `export ${name}=x; ${call}`,
      `${name}=x find . -exec ${call} \\;`,
    ])
      expect(reason(command)).toContain(name);
  });
});

// The pager runs in the folder of the call.
describe("a pager that may write", () => {
  it.each([
    "SYSTEMD_PAGER='less -oagents.json' journalctl -u isomux",
    "SYSTEMD_PAGER='prog agents.json' journalctl -u isomux",
    "PAGER='prog agents.json' systemctl status isomux",
    "export SYSTEMD_PAGER='prog agents.json'; journalctl -u isomux",
    "LESSOPEN='|-prog agents.json' journalctl -u isomux",
  ])("refuses %s in a protected folder", (command) => {
    expect(decide(inState(command)).decision).toBe("deny");
  });

  it("allows a pager with options in a folder that is not protected", () => {
    expect(
      decide("SYSTEMD_PAGER='less -R' journalctl -u isomux").decision,
    ).toBe("allow");
  });
});
