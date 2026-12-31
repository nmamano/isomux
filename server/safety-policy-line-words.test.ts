// A program the hook does not know may get a whole command line in one word:
// a script that sends it to another machine, ssh, or docker exec with a
// shell (task 428e99f4). The hook judges such a word as the line it holds,
// so a line that only reads passes. A line that may write, and a word the
// hook cannot read as a line, stay refused. These commands are classified
// only; none of them run.

import { describe, expect, it } from "bun:test";
import { STATE_ROOT } from "./config.ts";
import { unitPrefixFor } from "./office-units.ts";
import { evaluateProposedAction } from "./safety-policy.ts";
import { AGENT_ROOT, AGENT_ROOT_IS_DEFAULT } from "./split/roots.ts";

const F = "~/.isomux/x";
const G = "~/.isomux/logs/*/*.jsonl";
const U = `~/.config/systemd/user/${unitPrefixFor(AGENT_ROOT, AGENT_ROOT_IS_DEFAULT)}x.service`;

const decide = (command: string) =>
  evaluateProposedAction(
    { kind: "shell", command },
    { cwd: "/tmp/t-x/project" },
  );

const quoted = (line: string) => `'${line.replaceAll("'", `'\\''`)}'`;

function reason(command: string) {
  const result = decide(command);
  if (result.decision !== "deny") throw new Error(`not denied: ${command}`);
  return result.reason;
}

// The reason paragraph of a reference denial: a literal write to office
// state, and one to a unit.
const stateRoot = reason(`cp a ${F}`).split("\n\n")[1];
const unit = reason(`cp a ${U}`).split("\n\n")[1];

const allows = (command: string) =>
  expect(decide(command).decision).toBe("allow");

describe("a word that holds a line that only reads", () => {
  const readLines = [
    `cat ${U}`,
    `ls -l ${U}`,
    `grep x ${U}`,
    `cat ${G}`,
    `ls ${G}`,
    `cat ${STATE_ROOT}/x`,
    `cat $(ls ${G} | head -1)`,
    `cat ${F} 2>/dev/null | head -5`,
    `cat < ${F}`,
    `sed -n 1,20p ${F}`,
    "find ~/.isomux -name a",
    `sudo cat ${F}`,
    `for f in ${G}; do cat $f; done`,
    `[ -f ${F} ] && cat ${F}`,
    `systemctl --user is-active isomux-app-x; cat ${U}`,
    // The parentheses are in a quoted word.
    `grep "main(" ${F}`,
  ];
  const forms = [
    "/x/remote.sh",
    "./remote.sh",
    "remote",
    "docker exec box sh -c",
  ];

  it.each(readLines)("passes where the shell call of %s does", (line) => {
    allows(`bash -c ${quoted(line)}`);
    for (const form of forms) allows(`${form} ${quoted(line)}`);
  });

  it.each([
    `ssh box 'cat ${U}'`,
    `ssh box cat ${U}`,
    `ssh -t box 'ls -l ${U}; cat ${U}'`,
    `mosh box -- cat ${U}`,
    // A host before the line, and a word after it.
    `/x/remote.sh box 'cat ${F}'`,
    `/x/remote.sh 'cat ${F}' box`,
    // A value the line gives.
    `F=${F}; /x/remote.sh "cat $F"`,
    `for f in ${F} ${U}; do /x/remote.sh "cat $f"; done`,
  ])("allows %s", allows);

  it("allows a line that reads 200 files", () => {
    const files = Array.from({ length: 200 }, (_, i) => `~/.isomux/${i}`);
    allows(`/x/remote.sh 'cat ${files.join(" ")}'`);
    expect(
      reason(`/x/remote.sh 'cat ${files.join(" ")}; rm ${files[0]}'`),
    ).toContain(stateRoot);
  });
});

describe("a word that holds a line that may write", () => {
  it.each([
    `rm ${F}`,
    "touch ~/.isomux/a",
    `echo x > ${F}`,
    `cat ${F}; echo x > ${F}`,
    `cat ${F}\nrm ${F}`,
    `echo x > ${STATE_ROOT}/x`,
    `sed -i s/a/b/ ${F}`,
    "cd ~/.isomux; cat a > b",
    // A relative path, where the shell starts in the home folder.
    "rm .isomux/x",
    // A function that takes the name of a reader.
    `function cat { rm "$@"; }; cat ${F}`,
    // A program the hook does not know, inside the line.
    `prog ${F}`,
    `/y/other.sh "rm ${F}"`,
    `./cat ${F}`,
  ])("refuses %s as a write to office state", (line) => {
    for (const form of ["/x/remote.sh", "docker exec box sh -c"])
      expect(reason(`${form} ${quoted(line)}`)).toContain(stateRoot);
  });

  // Refused with another reason: a glob, the input of xargs, another user's
  // home.
  it.each([`rm ${G}`, `ls ${F} | xargs rm`, "rm ~root/.isomux/x"])(
    "refuses %s",
    (line) => {
      for (const form of ["/x/remote.sh", "docker exec box sh -c"])
        expect(decide(`${form} ${quoted(line)}`).decision).toBe("deny");
    },
  );

  it.each([`rm ${U}`, `echo x > ${U}`, `cat ${U}; echo x > ${U}`])(
    "refuses %s as a write to a unit",
    (line) => {
      for (const form of ["/x/remote.sh", "ssh box", "docker exec box sh -c"])
        expect(reason(`${form} ${quoted(line)}`)).toContain(unit);
    },
  );

  it.each([
    `ssh box rm ${U}`,
    `ssh box 'cat ${U}' '> ${U}'`,
    // ssh writes its own log there.
    `ssh -E ${U} box 'cat ${U}'`,
    // More levels than the hook reads.
    `ssh box eval eval eval eval eval eval rm ${U}`,
  ])("refuses %s", (command) => {
    expect(reason(command)).toContain(unit);
  });
});

describe("a word that may be no shell line", () => {
  // The hook must read each protected path in the line as a word that a
  // command only reads: a shell passes these, but the program may be an
  // editor, a database client or a plotter.
  it.each([
    F,
    `+w ${F}`,
    `-o ${F}`,
    `--output ${F}`,
    `file=${F} mode=w`,
    `OUT=${F} run`,
    `set output "${F}"`,
    `select 1 into outfile "${F}"`,
    `source ${F}`,
    `export X=${F}`,
    `cat a # ${F}`,
    `cat ${F} # ${F}`,
    `cat "open quote ${F}`,
    `cat ${F} "open quote`,
    // The program's own option, and a command after it.
    `-c; cat ${F}`,
    // A program that only has the name of one the hook knows.
    `./sed -n 1p ${F}`,
    // The folder of a later write that the hook does not read: a next word
    // the program runs, or another language's command.
    "cd ~/.isomux && ls",
    'cd ~/.isomux; set output "x"',
    `cat <<X\n${F}\nX`,
    `for {set i 0} {$i<1} {incr i} {file delete ${F}}`,
    `${F} a`,
    `file_put_contents("${F}","x");`,
    `cat("x",file="${F}")`,
    // Script data: the hook does not read what the script does with it.
    `python3 -c "x" ${F}`,
    `bash x.sh ${F}`,
    `perl -e "unlink shift" ${F}`,
  ])("refuses %s", (line) => {
    expect(reason(`/x/remote.sh ${quoted(line)}`)).toContain(stateRoot);
  });

  it.each([
    // A script may join its words to one line.
    `/x/remote.sh 'ls ${F}' '| xargs rm'`,
    `/x/remote.sh rm 'cat ${F}'`,
    `/x/remote.sh sudo rm 'cat ${F}'`,
    `/x/remote.sh --out='cat ${F}'`,
    // An editor runs each -c in the same session.
    "ex -c 'cd ~/.isomux' -c 'w x' a",
    // Another user's home, with a name that no machine has: what the shell
    // reads there depends on the machine's users.
    "/x/remote.sh 'cat ~nosuchuser/.isomux/x'",
    "/x/remote.sh 'touch ~nosuchuser/.isomux/x'",
    // ffmpeg writes the file its last word names.
    `ffmpeg -i a 'cat ${F}'`,
    // The words of docker itself.
    `docker exec -e A=${F} c sh -c 'cat ${F}'`,
    // An unknown value may be any command.
    `read q; /x/remote.sh "cat ${F}; $q"`,
    `read q; /x/remote.sh "cat ${F}" "$q"`,
    // Each value the line gives is judged.
    `for c in cat rm; do /x/remote.sh "$c ${F}"; done`,
  ])("refuses %s", (command) => {
    expect(decide(command).decision).toBe("deny");
  });

  it("refuses a mount of office state beside such a line", () => {
    const mounts = (path: string) =>
      `docker run -v ${path}:/x img sh -c 'cat ${F}'`;
    allows(mounts("/tmp/t-x/data"));
    expect(reason(mounts("~/.isomux"))).toContain(stateRoot);
  });
});

// The words after a shell's script file are the script's data, also when a
// variable gives the shell, the script or another word.
describe("a shell's script that a variable names", () => {
  it.each([
    [`R="bash /x/remote.sh"; timeout 50 $R`, "timeout 50 bash /x/remote.sh"],
    ["R=/x/remote.sh; bash $R", "bash /x/remote.sh"],
    ["B=bash; sudo $B /x/remote.sh", "sudo bash /x/remote.sh"],
    ["T=5; timeout $T bash /x/remote.sh", "timeout 5 bash /x/remote.sh"],
  ])("reads %s as %s", (named, literal) => {
    for (const word of [
      quoted(`cat ${U}`),
      quoted(`cat $(ls ${G} | head -1)`),
      quoted(`f=${U}; [ -f $f ] && cat $f; date +%T`),
      quoted(`cat > /srv/x/a.py <<"EOF"\nrun("cat ${G}")\nEOF\npython3 a.py`),
    ]) {
      allows(`${literal} ${word}`);
      allows(`${named} ${word}`);
    }
    for (const line of [`rm ${F}`, `echo x > ${F}`, `cat ${F}; rm ${F}`]) {
      expect(reason(`${literal} ${quoted(line)}`)).toContain(stateRoot);
      expect(reason(`${named} ${quoted(line)}`)).toContain(stateRoot);
    }
  });

  it.each([
    // The program the hook does not know is the command.
    `X=1; prog $X ${F}`,
    `F=${F}; prog "$F"`,
    `R=/x/remote.sh; $R ${F}`,
    `X=1; bash x.sh $X; prog $X ${F}`,
    // A value that ends the shell call's place on the line.
    `T="5 prog"; timeout $T bash x.sh ${F}`,
    `B=bash; prog $B x.sh ${F}`,
  ])("refuses %s", (command) => {
    expect(reason(command)).toContain(stateRoot);
  });
});
