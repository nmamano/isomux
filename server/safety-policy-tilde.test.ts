// bash expands a ~ only at the start of a word (or after NAME= in a word
// that looks like an assignment), and only when no character up to the
// first / is quoted. Any other ~ is a name in the folder: `touch '~'` in the
// state root writes <state root>/~ (task 3a80e07f). The write check reads
// such a ~ as that name too, and keeps the home reading. Each row compares
// the line with a twin that spells the name as ./~, so the test does not
// depend on the reason text. These commands are classified only; none of
// them execute.

import { describe, expect, it } from "bun:test";
import { homedir } from "os";
import { basename, dirname } from "path";

import { STATE_ROOT } from "./config.ts";
import { evaluateProposedAction } from "./safety-policy.ts";

const CWD = "/tmp/t-x";
const S = STATE_ROOT;
// The test state root is a temp folder; HOME=<ABOVE> makes ~/<BASE> name it.
const ABOVE = dirname(STATE_ROOT);
const BASE = basename(STATE_ROOT);
const HOME = homedir();

function decide(command: string) {
  return evaluateProposedAction({ kind: "shell", command }, { cwd: CWD });
}

// The reason paragraph of a denial (not the command or target it names), or
// the decision.
function outcome(command: string): string {
  const result = decide(command);
  if (result.decision !== "deny") return result.decision;
  const reason = result.reason
    .split("\n\n")
    .find((part) => part.startsWith("Reason:"));
  if (!reason) throw new Error(`no reason paragraph: ${command}`);
  return reason;
}

const STATE = outcome(`touch ${S}/x`);

// [line, twin]: the line gets the twin's decision and reason.
type Row = [string, string];

// Test names stay the same from run to run.
const named = (line: string) =>
  line.split(S).join("<state root>").split(ABOVE).join("<above>");

function same(rows: Row[], expected: "allow" | "state") {
  for (const [line, twin] of rows)
    it(named(line), () => {
      const want = outcome(twin);
      // The condition each group is about holds for its twin.
      expect(want).toBe(expected === "allow" ? "allow" : STATE);
      expect(outcome(line)).toBe(want);
    });
}

// In the state root: a ~ that bash leaves as a name writes there.
const IN = `cd ${S} &&`;

describe("a ~ that bash does not expand is a name in the folder", () => {
  same(
    [
      // Each way to quote it.
      [`${IN} touch '~'`, `${IN} touch ./~`],
      [`${IN} touch \\~`, `${IN} touch ./~`],
      [`${IN} touch "~"`, `${IN} touch ./~`],
      [`${IN} touch $'~'`, `${IN} touch ./~`],
      [`${IN} touch ''~`, `${IN} touch ./~`],
      [`${IN} touch '~'/x`, `${IN} touch ./~/x`],
      [`${IN} touch "~/x"`, `${IN} touch ./~/x`],
      [`${IN} touch \\~/x`, `${IN} touch ./~/x`],
      // A quote in the prefix (before the first /) stops the expansion.
      [`${IN} touch ~'/x'`, `${IN} touch ./~/x`],
      [`${IN} touch ~"/x"`, `${IN} touch ./~/x`],
      [`${IN} touch ~\\/x`, `${IN} touch ./~/x`],
      // Each kind of writer.
      [`${IN} echo hi > '~'`, `${IN} echo hi > ./~`],
      [`${IN} ls 2>"~"`, `${IN} ls 2>./~`],
      [`${IN} cp /etc/hosts '~'`, `${IN} cp /etc/hosts ./~`],
      [`${IN} cp -r /etc '~'`, `${IN} cp -r /etc ./~`],
      [`${IN} mv /tmp/t-x/a '~'`, `${IN} mv /tmp/t-x/a ./~`],
      [`${IN} ln -s /tmp/t-x/a '~'`, `${IN} ln -s /tmp/t-x/a ./~`],
      [`${IN} cp -t '~' /etc/hosts`, `${IN} cp -t ./~ /etc/hosts`],
      [
        `${IN} cp /etc/hosts --target-directory='~'`,
        `${IN} cp /etc/hosts --target-directory=./~`,
      ],
      [
        `${IN} install -D /etc/hosts '~/y'`,
        `${IN} install -D /etc/hosts ./~/y`,
      ],
      [`${IN} tee '~' </dev/null`, `${IN} tee ./~ </dev/null`],
      [`${IN} tee -a '~' </dev/null`, `${IN} tee -a ./~ </dev/null`],
      [`${IN} mkdir '~'`, `${IN} mkdir ./~`],
      [`${IN} mkdir -p '~/x'`, `${IN} mkdir -p ./~/x`],
      [`${IN} find '~' -delete`, `${IN} find ./~ -delete`],
      [`${IN} rsync -a /etc/hosts '~'`, `${IN} rsync -a /etc/hosts ./~`],
      [`${IN} tar -cf '~' /etc/hosts`, `${IN} tar -cf ./~ /etc/hosts`],
      [`${IN} sort -o '~' /etc/hosts`, `${IN} sort -o ./~ /etc/hosts`],
      [
        `${IN} curl -o '~' http://example.com`,
        `${IN} curl -o ./~ http://example.com`,
      ],
      [
        `${IN} wget -O '~' http://example.com`,
        `${IN} wget -O ./~ http://example.com`,
      ],
      [`${IN} dd if=/etc/hosts of='~'`, `${IN} dd if=/etc/hosts of=./~`],
      // An attached option value: bash never expands a ~ inside a word, so
      // the unquoted -o~ is a name too.
      [`${IN} tar -cf'~' /etc/hosts`, `${IN} tar -cf./~ /etc/hosts`],
      [`${IN} sort -o'~' /etc/hosts`, `${IN} sort -o./~ /etc/hosts`],
      [`${IN} sort -o~ /etc/hosts`, `${IN} sort -o./~ /etc/hosts`],
      // A line an inner shell runs.
      [`${IN} bash -c "touch '~'"`, `${IN} bash -c "touch ./~"`],
      // A word an unlisted program may write.
      [`${IN} ./tool '~/x'`, `${IN} ./tool ./~/x`],
      // The value of a variable is not expanded again.
      [`cd ${S}; D='~'; touch "$D"`, `cd ${S}; touch ./~`],
      [`cd ${S}; D='~/x'; touch $D`, `cd ${S}; touch ./~/x`],
      [`cd ${S}; D='~'; E=$D; touch "$E"`, `cd ${S}; touch ./~`],
      // Known text before a value the hook does not know.
      [`${IN} ./tool '~/'"$f"`, `${IN} ./tool ./~/"$f"`],
    ],
    "state",
  );
});

describe("a folder named ~ is a folder in the shell folder", () => {
  same(
    [
      [`${IN} cd '~' && touch x`, `${IN} cd ./~ && touch x`],
      [`${IN} env -C '~' touch x`, `${IN} env -C ./~ touch x`],
      [
        `${IN} find '~' -execdir touch x \\;`,
        `${IN} find ./~ -execdir touch x \\;`,
      ],
    ],
    "state",
  );
});

describe("a name that xargs or entr reads is never expanded", () => {
  // xargs and entr pass the names they read as they are. The outer shell
  // already expanded an unquoted ~.
  same(
    [
      [`${IN} echo '~' | xargs touch`, `${IN} echo ./~ | xargs touch`],
      [
        `${IN} printf '%s\\n' '~' | xargs touch`,
        `${IN} printf '%s\\n' ./~ | xargs touch`,
      ],
      [`${IN} xargs touch <<< '~'`, `${IN} xargs touch <<< ./~`],
      // entr gives the first name it watches as /_.
      [`${IN} echo '~' | entr touch /_`, `${IN} echo ./~ | entr touch /_`],
    ],
    "state",
  );
});

it("a name parallel gets stays refused", () => {
  // Refused before the change too: the home reading names the folder
  // that holds .isomux.
  expect(decide(`${IN} parallel touch ::: '~'`).decision).toBe("deny");
});

describe("rsync reads a ~ in a relative folder option below the destination", () => {
  // bash does not expand a ~ after --name= (the name is no shell name), and
  // rsync does not expand it: the folder is <destination>/~/...
  const DEST = `${ABOVE}/`;
  same(
    [
      [
        `rsync -a -b --backup-dir='~/../${BASE}' /etc/hosts ${DEST}`,
        `rsync -a -b --backup-dir=./~/../${BASE} /etc/hosts ${DEST}`,
      ],
      [
        `rsync -a -b --backup-dir=~/../${BASE} /etc/hosts ${DEST}`,
        `rsync -a -b --backup-dir=./~/../${BASE} /etc/hosts ${DEST}`,
      ],
      [
        `rsync -a --partial-dir='~/../${BASE}' /etc/hosts ${DEST}`,
        `rsync -a --partial-dir=./~/../${BASE} /etc/hosts ${DEST}`,
      ],
      [
        `rsync -a --temp-dir='~/../${BASE}' /etc/hosts ${DEST}`,
        `rsync -a --temp-dir=./~/../${BASE} /etc/hosts ${DEST}`,
      ],
    ],
    "state",
  );
  // A separate word: bash expands the ~ before rsync sees it.
  same(
    [
      [
        `rsync -a -b --backup-dir ~/../${BASE}-b /etc/hosts ${DEST}`,
        `rsync -a -b --backup-dir ${dirname(HOME)}/${BASE}-b /etc/hosts ${DEST}`,
      ],
    ],
    "allow",
  );
});

describe("a ~ that bash expands stays home", () => {
  // The state root as the shell folder: a ./~ reading would deny.
  same(
    [
      [`${IN} touch ~`, `${IN} touch ${HOME}`],
      [`${IN} touch ~/t-x`, `${IN} touch ${HOME}/t-x`],
      [`cd ${S}; D=~/t-x; touch $D`, `cd ${S}; touch ${HOME}/t-x`],
      // A quote after the first / does not stop the expansion.
      [`${IN} touch ~/'t-x'`, `${IN} touch ${HOME}/t-x`],
      [`${IN} cd ~ && touch t-x`, `${IN} cd ${HOME} && touch t-x`],
      // After NAME= in a word that looks like an assignment.
      [
        `${IN} dd if=/etc/hosts of=~/t-x`,
        `${IN} dd if=/etc/hosts of=${HOME}/t-x`,
      ],
    ],
    "allow",
  );
});

describe("a quoted ~ keeps the home reading too", () => {
  // Write targets stay strict: a program may read ~ as home itself.
  same(
    [
      [`HOME=${ABOVE}; touch '~/${BASE}/x'`, `touch ${S}/x`],
      [`HOME=${ABOVE}; echo hi > "~/${BASE}/x"`, `echo hi > ${S}/x`],
      [`HOME=${ABOVE}; cd '~/${BASE}' && touch x`, `cd ${S} && touch x`],
      // A variable that holds a ~ is read as home, as before.
      [`${IN} D='~' && touch "$D"`, `touch ${S}/x`],
    ],
    "state",
  );
});
