// scripts/update.sh: the small state copy (update-sh-state.test.ts) when a cut
// update ends by itself at the next boot (update-sh-resume.test.ts): the
// restore, its mark and the gate, with nobody who runs the update again (tasks
// 2240fc70 and 16627d00).
import { describe, expect, it } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "fs";
import { basename, dirname, join } from "path";
import {
  buildFixture,
  fx,
  head,
  readJournal,
  serviceOps,
  sh,
  signalStub,
  status,
  useUpdateFixture,
  writeRecord,
} from "./update-sh-fixture.ts";
import {
  answers,
  armResume,
  boot,
  journalValue,
  mixedStarts,
  officeStarts,
  resume,
  trackWorld,
  update,
  whole,
  world,
  writeJournal,
  writeRelease,
} from "./update-sh-boot.ts";

useUpdateFixture();

const copy = () => `${fx.stateRoot}-before-update`;
const mark = () => `${copy()}.restoring`;
const inRoot = (name: string) => join(fx.stateRoot, name);
const OLD_STATE = { "agents.json": "old\n", "tasks.json": "old board\n" };

// The office at each start. The new code copies the old state, moves the board
// into its database and answers only with new-answers there; the old code does
// not answer on the new state. "half" in its log: it started under the mark.
const OFFICE = `#!/bin/bash
PATH=\${PATH#"\${ON_START%/*}/bin:"}
cd "$TEST_STATE_ROOT" || exit 1
rm -f "$READY_FLAG"
code=$(cat "\${ON_START%/*}/repo/app.txt") half=whole
[[ ! -e $TEST_STATE_ROOT-before-update.restoring ]] || half=half
echo "$code $half" >> "\${ON_START%/*}/state-starts"
if [[ $code == old ]]; then
  [[ $(cat agents.json) != old || -e office.sqlite ]] || : > "$READY_FLAG"
  exit 0
fi
if [[ ! -e office.sqlite && ! -e $TEST_STATE_ROOT-before-update ]]; then
  mkdir "$TEST_STATE_ROOT-before-update"
  cp -p agents.json tasks.json "$TEST_STATE_ROOT-before-update/"
fi
[[ ! -e tasks.json ]] || mv tasks.json office.sqlite
echo wal > office.sqlite-wal
echo new > agents.json
[[ ! -e \${ON_START%/*}/new-answers ]] || : > "$READY_FLAG"
`;

async function box(): Promise<void> {
  await buildFixture({ newFiles: { "server/state-before-update.ts": "//\n" } });
  trackWorld();
  rmSync(inRoot("users.json"));
  for (const [name, content] of Object.entries(OLD_STATE))
    writeFileSync(inRoot(name), content);
  writeFileSync(join(fx.base, "on-start"), OFFICE, { mode: 0o755 });
  for (const name of ["git", "curl", "cp", "mv", "rm", "mkdir"])
    signalStub(name);
}
const newAnswers = () => writeFileSync(join(fx.base, "new-answers"), "");

// The files at the top of the state root.
function state(): Record<string, string> {
  return Object.fromEntries(
    readdirSync(fx.stateRoot, { withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => [e.name, readFileSync(inRoot(e.name), "utf8")]),
  );
}
const beside = () =>
  readdirSync(dirname(fx.stateRoot)).filter(
    (n) => n !== basename(fx.stateRoot),
  );
const kept = () => beside().filter((n) => /-replaced-by-rollback-\d/.test(n));
const halfStarts = () =>
  readFileSync(join(fx.base, "state-starts"), "utf8")
    .split("\n")
    .filter((l) => l.endsWith(" half"));

function expectOldRuns(own: Record<string, string> = OLD_STATE): void {
  expect(world()).toEqual(whole("old"));
  expect(head()).toBe(fx.oldCommit);
  expect(answers()).toBe(true);
  expect(state()).toEqual(own);
  expect(beside().filter((n) => !kept().includes(n))).toEqual([]);
  expect(readJournal()).toBeNull();
  expect(halfStarts()).toEqual([]);
  expect(mixedStarts()).toEqual([]);
}

// A cut at each command of the restore and of the copy's removal, and whether
// the mark is there then.
const RESTORE: [string, string, boolean][] = [
  ["the folder for what it replaces", "KILL|1|mkdir *-rollback.tmp", false],
  ["the name of that folder", "KILL|1|mv *-rollback.tmp *", false],
  ["its first file", "KILL|1|cp *.isomux-restore.tmp", true],
  ["the rename of its second file", "KILL|2|mv *.isomux-restore.tmp *", true],
  ["the removal of a new file", "KILL|1|rm *office.sqlite", true],
  ["the removal of the mark", "KILL|1|rm *.restoring", true],
];
const DROP: [string, string][] = [
  ["the copy's removal", "KILL|1|mv *-before-update.removed"],
  ["the end of the copy's removal", "KILL|2|rm *-before-update.removed"],
];

describe("a power cut in an update from a release that cannot read the new state, then one boot", () => {
  for (const [step, at, marked] of RESTORE) {
    it(`at ${step}, in the rollback: the old release runs on its own state`, async () => {
      await box();
      const cut = await update([at]);
      expect(cut.signal).toBe("SIGKILL");
      expect(existsSync(mark())).toBe(marked);
      expect(journalValue("phase")).toBe("back");
      expect((await boot())?.code).toBe(0);
      expectOldRuns();
    });

    it(`at ${step}, in the resume: the next boot ends on the old release and its own state`, async () => {
      await box();
      await update(["KILL|2|curl *readyz*"]);
      expect(journalValue("phase")).toBe("whole");
      expect(state()["agents.json"]).toBe("new\n");
      const second = await boot([at]);
      expect(second?.signal).toBe("SIGKILL");
      expect(existsSync(mark())).toBe(marked);
      expect(answers()).toBe(false);
      expect((await boot())?.code).toBe(0);
      expectOldRuns();
    });
  }

  for (const [step, at] of DROP) {
    it(`at ${step}: the office runs, and a later update does not put the copy back`, async () => {
      await box();
      const cut = await update([at]);
      expect(cut.signal).toBe("SIGKILL");
      expect(readJournal()).toBeNull();
      expect(await boot()).toBeNull();
      expect(answers()).toBe(true);
      const work = { ...OLD_STATE, "tasks.json": "days of work\n" };
      writeFileSync(inRoot("tasks.json"), work["tasks.json"]);
      expect((await update()).code).not.toBe(0);
      expectOldRuns(work);
    });
  }

  it("before the new release answered, and it does after the boot: it lands on its own state", async () => {
    await box();
    await update(["KILL|2|curl *readyz*"]);
    newAnswers();
    expect((await boot())?.code).toBe(0);
    expect(world()).toEqual(whole("new"));
    expect(state()).toMatchObject({
      "agents.json": "new\n",
      "office.sqlite": "old board\n",
    });
    expect(beside()).toEqual([]);
    expect(readJournal()).toBeNull();
  });

  it("while a person goes back by hand: no release starts on half of the restore", async () => {
    // The disk holds the chosen release whole at that moment.
    await box();
    writeRecord("v2026.7.19\n");
    await update(["KILL|2|curl *readyz*"]);
    await sh(fx.base, `git -C origin.git tag v2026.7.19 ${fx.oldCommit}`);
    const cut = await update(
      ["KILL|2|mv *.isomux-restore.tmp *"],
      "v2026.7.19",
    );
    expect(cut.signal).toBe("SIGKILL");
    expect(existsSync(mark())).toBe(true);
    expect(world()).toEqual(whole("old"));
    expect((await boot())?.code).toBe(0);
    expectOldRuns();
  });
});

// The state in the middle of a restore: the old agents, both boards.
async function halfRestored(): Promise<void> {
  await box();
  expect((await armResume()).code).toBe(0);
  mkdirSync(copy());
  for (const [name, content] of Object.entries(OLD_STATE)) {
    writeFileSync(join(copy(), name), content);
    writeFileSync(inRoot(name), content);
  }
  writeFileSync(inRoot("office.sqlite"), "new board\n");
  writeFileSync(mark(), "");
}

describe("a resume that leaves the checkout alone ends a restore first", () => {
  for (const [why, spoil] of [
    [
      "a person moved the checkout",
      async () => {
        await sh(
          fx.repo,
          "git checkout -q --detach && git commit -q --allow-empty -m mine",
        );
        writeJournal({ phase: "back" });
      },
    ],
    [
      "the journal names no commit of the checkout",
      async () => writeJournal({ phase: "back", commit: "a".repeat(40) }),
    ],
  ] as const) {
    it(`when ${why}`, async () => {
      await halfRestored();
      await spoil();
      const at = head();
      expect((await boot())?.code).toBe(0);
      expect(head()).toBe(at);
      expect(state()).toEqual(OLD_STATE);
      expect(existsSync(mark())).toBe(false);
      expect(answers()).toBe(true);
      expect(halfStarts()).toEqual([]);
      expect(readJournal()).toBeNull();
    });
  }
});

it("a cut restore whose journal is gone: the next update also keeps what the office wrote since", async () => {
  // With no journal nothing held the office, so the folder of the cut restore
  // can be older than people's work.
  await halfRestored();
  const first = `${fx.stateRoot}-replaced-by-rollback-20200101-000000`;
  mkdirSync(first);
  writeFileSync(join(first, "office.sqlite"), "new board\n");
  writeFileSync(mark(), `${first}\n`);
  writeFileSync(inRoot("office.sqlite"), "work since\n");
  newAnswers();
  expect((await update()).code).toBe(0);
  expect(world()).toEqual(whole("new"));
  const boards = kept()
    .sort()
    .map((n) =>
      readFileSync(join(dirname(fx.stateRoot), n, "office.sqlite"), "utf8"),
    );
  expect(boards).toEqual(["new board\n", "work since\n"]);
});

it("a restore that fails in the resume keeps the office down and is tried again, with one folder of what it replaced", async () => {
  await box();
  await update(["KILL|2|curl *readyz*"]);
  // The new code runs once more; then the state root takes no writes.
  writeFileSync(
    join(fx.base, "on-start"),
    `${OFFICE}chmod 555 "$TEST_STATE_ROOT"\n`,
    { mode: 0o755 },
  );
  const first = await boot();
  expect(first?.again).toBe(true);
  // systemd tries again for as long as it fails.
  for (let i = 0; i < 2; i++) expect((await resume())?.again).toBe(true);
  const folders = kept().length;
  chmodSync(fx.stateRoot, 0o755);
  writeFileSync(join(fx.base, "on-start"), OFFICE, { mode: 0o755 });
  expect(status().phase).toBe("recovery-failed");
  expect(journalValue("phase")).toBe("back");
  expect(answers()).toBe(false);
  expect(officeStarts().at(-1)).toMatchObject({ app: "new" });

  expect((await resume())?.code).toBe(0);
  expectOldRuns();
  // Each folder holds the whole state, so a new one per try fills the disk.
  expect(folders).toBe(1);
});

describe("which running office a retry goes back to", () => {
  // An earlier run's copy, and an office that has run for an hour.
  async function answering(app: "old" | "new", phase: string): Promise<void> {
    await box();
    mkdirSync(copy());
    for (const [name, content] of Object.entries(OLD_STATE))
      writeFileSync(join(copy(), name), content);
    await sh(fx.repo, "git fetch -q --tags origin");
    if (app === "new") {
      await sh(fx.repo, `git checkout -q --detach ${fx.newCommit}`);
      writeRelease("node_modules", "new\n");
      writeRelease(join("ui", "dist"), "new\n");
    }
    writeJournal({ phase });
  }

  it("not one from before the journal called the new release whole", async () => {
    await answering("new", "whole");
    rmSync(inRoot("tasks.json"));
    writeFileSync(inRoot("office.sqlite"), "new board\n");
    expect((await update()).code).not.toBe(0);
    expectOldRuns();
  });

  it("the old release that an earlier retry already found in use: its work stays", async () => {
    // That retry wrote "restored" and was killed before the copy went.
    await answering("old", "restored");
    writeFileSync(inRoot("tasks.json"), "days of work\n");
    expect((await update()).code).not.toBe(0);
    expect(serviceOps()).toContain("start");
    expectOldRuns({ ...OLD_STATE, "tasks.json": "days of work\n" });
  });
});
