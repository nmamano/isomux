// scripts/update.sh: the state on the way back to a release from before the
// office database (v2026.10.11). Such a release cannot use what a new one
// writes, so the new release keeps a copy of the files at the top of the state
// root at its first start (server/state-before-update.ts), and a rollback puts
// that copy back. The office here is a stand-in with the real one's traits:
//
// - the new code seeds the Lobby with an agent type the old code does not
//   know, moves the board from tasks.json to office.sqlite, and renews a
//   sign-in in a folder;
// - the old code does not answer on such an agents.json. With oldStarts() it
//   does, with an empty board, as v2026.9.28 to v2026.10.10 do.
import { beforeEach, describe, expect, it } from "bun:test";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "fs";
import { dirname, join } from "path";
import {
  buildFixture,
  bunModeInstaller,
  bunVersion,
  disposeFixture,
  fx,
  head,
  journalPath,
  OLD_BUN,
  pinnedRelease,
  porcelain,
  readJournal,
  runUpdate,
  serviceOps,
  setLateReady,
  sh,
  shortenSleeps,
  status,
  useUpdateFixture,
} from "./update-sh-fixture.ts";

useUpdateFixture();

const TAG = "v2026.7.20";
const copyDir = () => `${fx.stateRoot}-before-update`;
const markPath = () => `${fx.stateRoot}-before-update.restoring`;
const inRoot = (name: string) => join(fx.stateRoot, name);
const read = (name: string) => readFileSync(inRoot(name), "utf8");

// The old release's files at the top of the state root.
const BOARD = '[{"id":"t1","title":"Water the plants"}]\n';
const OLD_STATE: Record<string, string> = {
  "agents.json": '[{"agentType":"claude"}]\n',
  "tasks.json": BOARD,
  "office-config.json": '{"envFile":"/srv/office.env"}\n',
  ".applied": "1\n",
  "-odd name.json": "odd\n",
};
const NEW_AGENTS = '[{"agentType":"opencode"}]\n';

// The regular files at the top of a folder: name to mode and content.
function filesOf(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    const st = lstatSync(path);
    if (st.isFile())
      out[name] =
        `${(st.mode & 0o777).toString(8)} ${readFileSync(path, "utf8")}`;
  }
  return out;
}

// What stands beside the state root, by its suffix.
const beside = () =>
  readdirSync(dirname(fx.stateRoot))
    .filter((n) => n !== ".isomux")
    .map((n) => n.replace(/^\.isomux/, ""))
    .sort();
const kept = () =>
  beside()
    .filter((n) => n.startsWith("-replaced-by-rollback"))
    .map((n) => `${fx.stateRoot}${n}`);

const leftovers = () =>
  beside().filter((n) => !/^-replaced-by-rollback-[\d-]+$/.test(n));

let original: Record<string, string>;

const oldStarts = () => writeFileSync(join(fx.base, "old-starts"), "");

// Whether the new code answers after a start.
function newCode(answers: "never" | "answers" | "fails-once"): void {
  writeFileSync(join(fx.base, "new-code"), `${answers}\n`);
}

const OFFICE = `#!/usr/bin/env bash
set -eu
cd "$TEST_STATE_ROOT"
base=\${ON_START%/*} copy=$TEST_STATE_ROOT-before-update
# Without the test's stubs.
PATH=\${PATH#"$base/bin:"}
rm -f "$READY_FLAG"
code=$(cat "$base/repo/app.txt")
echo "$code" >> "$base/boots"
date +%s > "$OFFICE_SINCE"
if [[ $code == new ]]; then
  : > "$base/new-started"
  if [[ ! -e office.sqlite && ! -e $copy ]]; then
    rm -rf "$base/copy.tmp"; mkdir -m 700 "$base/copy.tmp"
    find . -maxdepth 1 -type f -exec cp -p -- {} "$base/copy.tmp/" ';'
    mv -T "$base/copy.tmp" "$copy"
  fi
  if [[ -e tasks.json ]]; then cat tasks.json > office.sqlite; rm tasks.json; fi
  echo log > office.sqlite-wal
  echo '[{"agentType":"opencode"}]' > agents.json
  if [[ -e office-config.json ]]; then
    echo '{"envFile":null}' > office-config.json
    echo 0123 > office-id
  fi
  echo renewed > codex-home/auth.json
  echo new >> logs/a.log
  mode=$(cat "$base/new-code")
  if [[ $mode == fails-once ]]; then echo answers > "$base/new-code"; fi
  if [[ $mode == answers ]]; then : > "$READY_FLAG"; fi
elif [[ -e $base/old-starts ]] || ! grep -q opencode agents.json; then
  : > "$READY_FLAG"
fi
`;

async function oldOffice(newFiles?: Record<string, string>): Promise<void> {
  // The new release is one that makes the copy; the old one is not.
  await buildFixture({
    newFiles: { "server/state-before-update.ts": "//\n", ...newFiles },
  });
  rmSync(inRoot("users.json"));
  for (const [name, content] of Object.entries(OLD_STATE))
    writeFileSync(inRoot(name), content);
  writeFileSync(inRoot("office.env"), "KEY=1\n", { mode: 0o600 });
  symlinkSync("/dev/null", inRoot("link.json"));
  for (const d of ["codex-home", "logs"]) mkdirSync(inRoot(d));
  writeFileSync(inRoot("codex-home/auth.json"), "old\n");
  writeFileSync(inRoot("logs/a.log"), "old\n");
  original = filesOf(fx.stateRoot);
  writeFileSync(join(fx.base, "on-start"), OFFICE, { mode: 0o755 });
  newCode("never");
}

function writeJournal(phase: string): void {
  mkdirSync(fx.statusDir, { recursive: true });
  const fields = {
    commit: fx.oldCommit,
    bun: OLD_BUN,
    target: TAG,
    target_commit: fx.newCommit,
    prev: "",
    started: Math.floor(Date.now() / 1000),
    phase,
  };
  writeFileSync(
    journalPath(),
    Object.entries(fields)
      .map(([k, v]) => `${k}=${v}\n`)
      .join(""),
  );
}

// The update was cut after its start of the new code, which kept the copy and
// changed the state.
async function cutInReadiness(): Promise<void> {
  await sh(fx.repo, "git fetch -q --tags origin");
  await sh(fx.repo, `git checkout -q --detach ${fx.newCommit}`);
  writeJournal("whole");
  await boot();
  expect(boots()).toEqual(["new"]);
  expect(filesOf(copyDir())).toEqual(original);
}

async function boot(): Promise<void> {
  writeFileSync(join(fx.base, "service-state"), "active\n");
  const p = Bun.spawn([join(fx.base, "on-start")], {
    env: fx.env,
    stdout: "ignore",
    stderr: "pipe",
  });
  const err = await new Response(p.stderr).text();
  if ((await p.exited) !== 0) throw new Error(`the office crashed: ${err}`);
}
const boots = () =>
  readFileSync(join(fx.base, "boots"), "utf8").trim().split("\n");
const answers = () => existsSync(fx.readyFlag);

// The old release runs on its own state, and nothing waits for a later run.
function expectOldWorld(): void {
  expect(head()).toBe(fx.oldCommit);
  expect(boots().at(-1)).toBe("old");
  expect(answers()).toBe(true);
  expect(filesOf(fx.stateRoot)).toEqual(original);
  expect(readJournal()).toBeNull();
  expect(leftovers()).toEqual([]);
}

// Runs a failing update and records the disk before each file command and
// each call of bun and systemctl after the new code started (new-started): what a power cut
// at that moment leaves. `label` is the call.
interface Cut {
  label: string;
  dir: string;
}
const ON_DISK = ["state", "status", "repo"];
async function recordCuts(): Promise<Cut[]> {
  const cuts = await record();
  // The condition: the update failed on the way this file is about.
  expect(status().phase).toBe("readiness");
  expect(boots()).toEqual(["new", "old"]);
  return cuts;
}
async function record(): Promise<Cut[]> {
  const bin = join(fx.base, "bin");
  const cuts = join(fx.base, "cuts");
  mkdirSync(cuts);
  const names = [
    ...["cp", "mv", "rm", "ln", "sync", "mkdir", "rmdir", "install", "find"],
    ...["chmod", "touch", "mktemp", "bun", "systemctl"],
  ];
  for (const name of names) {
    const own = join(bin, name);
    const fake = existsSync(own);
    if (fake) renameSync(own, `${own}.real`);
    const real = fake ? `${own}.real` : Bun.which(name)!;
    writeFileSync(
      own,
      `#!/bin/bash
# Without the stubs: a wrapper on PATH looks its command up again.
PATH=\${PATH#"${bin}:"}
if [[ -e ${fx.base}/new-started ]]; then
  record() {
    local n; n=$(ls ${cuts} | wc -l)
    mkdir ${cuts}/$n
    (cd ${fx.base} && cp -a state status ${cuts}/$n/ && cp -al repo ${cuts}/$n/)
    echo "$1" > ${cuts}/$n/label
  }
  record "${name} $*"
  # A cut can also come in the middle of a folder's removal.
  if [[ ${name} == rm ]]; then
    for a in "$@"; do
      [[ -d $a ]] || continue
      f=$(find "$a" -mindepth 1 -maxdepth 1 | sort | head -1)
      [[ -z $f ]] || { rm -rf -- "$f"; record "half of rm $*"; }
    done
  fi
fi
exec ${real} "$@"
`,
      { mode: 0o755 },
    );
  }
  await runUpdate([TAG]);
  for (const name of names) {
    const own = join(bin, name);
    rmSync(own);
    if (existsSync(`${own}.real`)) renameSync(`${own}.real`, own);
  }
  rmSync(join(fx.base, "new-started"));
  return readdirSync(cuts)
    .map(Number)
    .sort((x, y) => x - y)
    .map((n) => join(cuts, String(n)))
    .map((dir) => ({
      dir,
      label: readFileSync(join(dir, "label"), "utf8").trim(),
    }));
}

// The disk as the cut left it, and a machine start: the unit is enabled, so
// the office starts with whatever is checked out.
async function bootAfter(cut: Cut): Promise<void> {
  await sh(
    fx.base,
    `rm -rf ${ON_DISK.join(" ")} boots && cp -a ${ON_DISK.map((d) => join(cut.dir, d)).join(" ")} .`,
  );
  await boot();
}

// Everything on the disk that the next run can read.
function onDisk(): string {
  const names = beside();
  return JSON.stringify([
    head(),
    readJournal(),
    filesOf(fx.stateRoot),
    // No run reads the kept folders again.
    names
      .filter((n) => !/^-replaced-by-rollback-[\d-]+$/.test(n))
      .map((n) => {
        const path = `${fx.stateRoot}${n}`;
        return [n, statSync(path).isDirectory() ? filesOf(path) : ""];
      }),
  ]);
}

describe("update.sh from a release that cannot read the new state", () => {
  beforeEach(() => oldOffice());

  it("a failed update gives the old release its own state back, and keeps what it replaced", async () => {
    const r = await runUpdate([TAG]);
    expect(r.code).not.toBe(0);
    expect(status().result).toBe("failed");
    expect(status().phase).toBe("readiness");
    // The condition: the new code ran on the state and did not answer.
    expect(boots()).toEqual(["new", "old"]);
    expectOldWorld();
    // Folders stay as the new code left them: a renewed sign-in in one must
    // not go back to the used one.
    expect(read("codex-home/auth.json")).toBe("renewed\n");
    expect(read("logs/a.log")).toBe("old\nnew\n");
    expect(lstatSync(inRoot("link.json")).isSymbolicLink()).toBe(true);
    // What the rollback replaced is in one private folder that the final
    // message names.
    expect(kept()).toHaveLength(1);
    const [dir] = kept();
    expect(statSync(dir!).mode & 0o777).toBe(0o700);
    const replaced = filesOf(dir!);
    expect(replaced["agents.json"]).toEndWith(NEW_AGENTS);
    expect(replaced["office.sqlite"]).toEndWith(BOARD);
    expect(replaced["office.sqlite-wal"]).toEndWith("log\n");
    expect(status().message).toContain(`${fx.stateRoot}-replaced-by-rollback`);
  });

  it("an update that lands drops the copy, and all but the newest folders of earlier rollbacks", async () => {
    newCode("answers");
    const days = ["01", "02", "03", "04", "05"].map(
      (d) => `-replaced-by-rollback-202612${d}-101500`,
    );
    for (const d of days) {
      mkdirSync(`${fx.stateRoot}${d}`);
      writeFileSync(join(`${fx.stateRoot}${d}`, "agents.json"), "work\n");
    }
    const r = await runUpdate([TAG]);
    expect(r.code).toBe(0);
    expect(head()).toBe(fx.newCommit);
    expect(boots()).toEqual(["new"]);
    expect(read("office.sqlite")).toBe(BOARD);
    expect(beside()).toEqual(days.slice(-3));
  });

  it("a failed update never overwrites the folder of an earlier rollback", async () => {
    await runUpdate([TAG]);
    const [first] = kept();
    writeFileSync(join(first!, "work.json"), "days of work\n");
    const r = await runUpdate([TAG]);
    expect(r.code).not.toBe(0);
    expectOldWorld();
    expect(kept()).toHaveLength(2);
    expect(readFileSync(join(first!, "work.json"), "utf8")).toBe(
      "days of work\n",
    );
  });

  it("cut before the new release answered, and it never does: a failed retry still goes back to the old one", async () => {
    await cutInReadiness();
    const r = await runUpdate([TAG]);
    expect(r.code).not.toBe(0);
    expectOldWorld();
  });

  it("cut, but the new release came up by itself and people used it: a failed retry keeps their work and that release", async () => {
    await cutInReadiness();
    newCode("answers");
    await boot();
    writeFileSync(inRoot("agents.json"), "days of work\n");
    // The office is only starting when the retry looks.
    await sh(
      fx.base,
      `sed -i s/^READY_TIMEOUT_S=.*/READY_TIMEOUT_S=2/ ${fx.conf}`,
    );
    shortenSleeps();
    setLateReady(2);
    // The retry's own start does not answer, the start of its rollback does.
    newCode("fails-once");
    await sh(fx.base, "sed -i /agentType/d on-start");
    const r = await runUpdate([TAG]);
    expect(r.code).not.toBe(0);
    expect(status().phase).toBe("readiness");
    expect(boots().slice(2)).toEqual(["new", "new"]);
    expect(head()).toBe(fx.newCommit);
    expect(answers()).toBe(true);
    expect(read("agents.json")).toBe("days of work\n");
    expect(readJournal()).toBeNull();
    expect(beside()).toEqual([]);
  });

  it("cut in the rollback after the old state was back, and people used it: a failed retry keeps their work", async () => {
    const cuts = await recordCuts();
    const build = cuts.findLast((c) => c.label === "bun run build:ui");
    await bootAfter(build!);
    // The state went back whole before the long build, and nothing says that
    // it still has to.
    expect(boots()).toEqual(["old"]);
    expect(filesOf(fx.stateRoot)).toEqual(original);
    expect(existsSync(markPath())).toBe(false);
    expect(readJournal()).not.toBeNull();

    writeFileSync(inRoot("tasks.json"), "days of work\n");
    original = filesOf(fx.stateRoot);
    const r = await runUpdate([TAG]);
    expect(r.code).not.toBe(0);
    expectOldWorld();
  });

  // A cut inside the rollback leaves HEAD on the new release before the old
  // one is whole.
  for (const [what, spoil, newFiles] of [
    [
      "files of the other release in the checkout",
      () => writeFileSync(join(fx.repo, "app.txt"), "old\n"),
      undefined,
    ],
    // Cut between the checkout and the end of the build.
    ["packages of the other release", () => writeJournal("mixed"), undefined],
    // Bun is back, the checkout is not.
    ["a Bun it does not pin", () => {}, pinnedRelease()],
  ] as const)
    it(`an office that answers on ${what} is not taken for a whole release`, async () => {
      if (newFiles) {
        disposeFixture();
        await oldOffice(newFiles);
      }
      await cutInReadiness();
      spoil();
      writeFileSync(fx.readyFlag, "");
      const r = await runUpdate([TAG]);
      expect(r.code).not.toBe(0);
      expect(await porcelain()).toBe("");
      expect(bunVersion()).toBe(OLD_BUN);
      expectOldWorld();
    });

  it("an old release that answers on the new state is not taken for whole either: a failed retry still puts its own state back", async () => {
    // A cut in a run back to the old release: its code is back, its state not.
    await cutInReadiness();
    oldStarts();
    await sh(fx.repo, `git checkout -q --detach ${fx.oldCommit}`);
    writeFileSync(fx.readyFlag, "");
    const r = await runUpdate([TAG]);
    expect(r.code).not.toBe(0);
    expectOldWorld();
  });

  it("a person who goes back to the old release after a cut gets its own state, not an empty board", async () => {
    await cutInReadiness();
    oldStarts();
    await sh(fx.base, `git -C origin.git tag v2026.7.19 ${fx.oldCommit}`);
    const r = await runUpdate(["v2026.7.19"]);
    expect({ code: r.code, result: status().result }).toEqual({
      code: 0,
      result: "ok",
    });
    expectOldWorld();
    // The work since the update is not lost, and the message says where it is.
    expect(kept()).toHaveLength(1);
    expect(status().message).toContain(`${fx.stateRoot}-replaced-by-rollback`);
  });

  it("a retry takes back what says that an earlier run was whole, before its sync changes anything", async () => {
    disposeFixture();
    const seen = "@BASE@/in-sync";
    await oldOffice(
      pinnedRelease(
        {},
        bunModeInstaller().replace(
          "set -e\n",
          `set -e\nmkdir ${seen}; cp @BASE@/status/* ${seen}/ 2>/dev/null || true\n`,
        ),
      ),
    );
    await cutInReadiness();
    writeFileSync(join(fx.statusDir, "deps-synced"), `${fx.newCommit}\n`);
    await runUpdate([TAG]);
    const inSync = join(fx.base, "in-sync");
    expect(readFileSync(join(inSync, "update-journal"), "utf8")).toEndWith(
      "\nphase=back\n",
    );
    expect(existsSync(join(inSync, "deps-synced"))).toBe(false);
  });

  it("a leftover copy that cannot be removed stops the run before any change, since it could go back later", async () => {
    mkdirSync(copyDir());
    writeFileSync(join(copyDir(), "agents.json"), "stale\n");
    chmodSync(copyDir(), 0o555);
    const r = await runUpdate([TAG]);
    // The updater may have renamed it.
    for (const n of beside()) chmodSync(`${fx.stateRoot}${n}`, 0o755);
    expect(r.code).not.toBe(0);
    expect(status().result).toBe("failed");
    expect(status().phase).toBe("validate");
    expect(status().message).toContain(copyDir());
    expect(head()).toBe(fx.oldCommit);
    expect(serviceOps()).toEqual([]);
    expect(filesOf(fx.stateRoot)).toEqual(original);
    expect(readJournal()).toBeNull();
  });

  it("a retry that lands keeps the state in use, and clears a kept folder that a cut left half filled", async () => {
    await cutInReadiness();
    writeFileSync(inRoot("work.json"), "days of work\n");
    const half = `${fx.stateRoot}-replaced-by-rollback.tmp`;
    mkdirSync(half);
    writeFileSync(join(half, "agents.json"), "half\n");
    newCode("answers");
    expect((await runUpdate([TAG])).code).toBe(0);
    expect(read("work.json")).toBe("days of work\n");
    expect(beside()).toEqual([]);
  });

  it("a copy whose removal was cut halfway never goes back", async () => {
    // A cut in the rollback, with the old release and its state back.
    await cutInReadiness();
    await sh(
      fx.base,
      `cp -p ${copyDir()}/* ${fx.stateRoot}/ && rm -f ${fx.stateRoot}/office.sqlite*`,
    );
    await sh(fx.repo, `git checkout -q --detach ${fx.oldCommit}`);
    writeFileSync(inRoot("tasks.json"), "days of work\n");
    original = filesOf(fx.stateRoot);
    writeFileSync(fx.readyFlag, "");
    const rm = join(fx.base, "bin", "rm");
    writeFileSync(
      rm,
      `#!/bin/bash
for a in "$@"; do
  if [[ $a == ${copyDir()}* && -e $a/tasks.json ]]; then
    ${Bun.which("rm")} -f "$a/tasks.json"
    exit 1
  fi
done
exec ${Bun.which("rm")} "$@"
`,
      { mode: 0o755 },
    );
    expect((await runUpdate([TAG])).code).not.toBe(0);
    // The condition: the run stopped in the removal.
    expect(status().phase).toBe("validate");
    rmSync(rm);
    rmSync(fx.readyFlag);
    const r = await runUpdate([TAG]);
    expect(r.code).not.toBe(0);
    expectOldWorld();
  });

  it("a failed build after the office restarted on the new code goes back to the old release in full", async () => {
    // The build of the target fails after it, and the unit restarted the
    // office (a crash) since the checkout.
    const bun = join(fx.base, "bin", "bun");
    renameSync(bun, `${bun}.real`);
    writeFileSync(
      bun,
      `#!/usr/bin/env bash
if [[ $* == "run build:ui" && ! -e "$ON_START.done" ]]; then
  : > "$ON_START.done"; "$ON_START"; exit 1
fi
exec "$0.real" "$@"
`,
      { mode: 0o755 },
    );
    const r = await runUpdate([TAG]);
    expect(r.code).not.toBe(0);
    expect(status().phase).toBe("build");
    expect(boots()).toEqual(["new", "old"]);
    expectOldWorld();
  });

  it("a failed first update leaves the checkout clean for the next one, also of files the new build wrote", async () => {
    const bun = join(fx.base, "bin", "bun");
    renameSync(bun, `${bun}.real`);
    writeFileSync(
      bun,
      `#!/usr/bin/env bash
if [[ $* == "run build:ui" && $(cat app.txt) == new ]]; then
  mkdir -p dist; echo out > dist/out.js
fi
exec "$0.real" "$@"
`,
      { mode: 0o755 },
    );
    const r = await runUpdate([TAG]);
    expect(r.code).not.toBe(0);
    expect(status().phase).toBe("readiness");
    expect(await porcelain()).toBe("");
    newCode("answers");
    expect((await runUpdate([TAG])).code).toBe(0);
  });

  it("without a journal, a copy an earlier update left is dropped, and never goes back", async () => {
    // An updater from v2026.10.8 to v2026.10.10 lands the new release, whose
    // copy it does not know.
    rmSync(inRoot("tasks.json"));
    mkdirSync(copyDir());
    writeFileSync(join(copyDir(), "agents.json"), "stale\n");
    writeFileSync(join(copyDir(), "tasks.json"), "stale\n");
    writeFileSync(inRoot("office.sqlite"), "the board of today\n");
    const r = await runUpdate([TAG]);
    expect(r.code).not.toBe(0);
    expect(read("office.sqlite")).toBe("the board of today\n");
    expect(JSON.stringify(filesOf(fx.stateRoot))).not.toContain("stale");
    expect(beside()).toEqual([]);
  });

  for (const journal of [true, false])
    it(`a restore that was cut is finished by the next run, also when that run lands (${journal ? "with" : "without"} a journal)`, async () => {
      mkdirSync(copyDir(), { mode: 0o700 });
      await sh(
        fx.stateRoot,
        `find . -maxdepth 1 -type f -exec cp -p -- {} ${copyDir()}/ ';'`,
      );
      writeFileSync(markPath(), "");
      // Half of it: the new agents, no board, and the new database.
      writeFileSync(inRoot("agents.json"), NEW_AGENTS);
      rmSync(inRoot("tasks.json"));
      writeFileSync(inRoot("office.sqlite"), "half\n");
      writeFileSync(inRoot("office.sqlite-wal"), "half\n");
      if (journal) {
        writeJournal("back");
      }
      // An office that answers on the half state changes nothing here.
      writeFileSync(fx.readyFlag, "");
      newCode("answers");
      const r = await runUpdate([TAG]);
      expect(r.code).toBe(0);
      expect(head()).toBe(fx.newCommit);
      // The new code read the old board, not the half database.
      expect(read("office.sqlite")).toBe(BOARD);
      expect(JSON.stringify(filesOf(fx.stateRoot))).not.toContain("half");
      expect(leftovers()).toEqual([]);
      // Someone may have worked on the half state.
      expect(kept()).toHaveLength(1);
      expect(filesOf(kept()[0]!)["office.sqlite"]).toEndWith("half\n");
    });

  it("a restore that fails leaves the office stopped and the copy for the next run", async () => {
    // The state root refuses writes once the new code has started.
    await sh(fx.base, `echo 'chmod 555 "$TEST_STATE_ROOT"' >> on-start`);
    const r = await runUpdate([TAG]);
    chmodSync(fx.stateRoot, 0o755);
    expect(r.code).not.toBe(0);
    expect(status().phase).toBe("recovery-failed");
    // The old code never ran on a state it cannot read.
    expect(boots()).toEqual(["new"]);
    expect(serviceOps()).toEqual(["stop", "start", "stop"]);
    expect(filesOf(copyDir())).toEqual(original);
    expect(readJournal()).not.toBeNull();

    writeFileSync(join(fx.base, "on-start"), OFFICE, { mode: 0o755 });
    await runUpdate([TAG]);
    expectOldWorld();
  });
});

// A power cut at each step after the new code started, a machine start, and a
// retry. A disk that two cuts leave is tried once.
describe("update.sh cut anywhere between the new release's start and the end of the rollback", () => {
  async function everyCut(
    which: (c: Cut) => boolean,
    check: (at: string) => Promise<void>,
  ): Promise<number> {
    await oldOffice();
    // Few files: each one is some more cuts.
    for (const name of ["office-config.json", ".applied", "-odd name.json"])
      rmSync(inRoot(name));
    rmSync(inRoot("office.env"));
    original = filesOf(fx.stateRoot);
    const seen = new Set<string>();
    for (const cut of await recordCuts()) {
      await sh(
        fx.base,
        `rm -rf ${ON_DISK.join(" ")} && cp -a ${ON_DISK.map((d) => join(cut.dir, d)).join(" ")} .`,
      );
      const disk = onDisk();
      if (seen.has(disk) || !which(cut)) continue;
      seen.add(disk);
      await bootAfter(cut);
      await check(cut.label);
    }
    return seen.size;
  }

  const failsToo = async (at: string) => {
    newCode("never");
    const r = await runUpdate([TAG]);
    expect(r.code, at).not.toBe(0);
    try {
      expectOldWorld();
    } catch (err) {
      throw new Error(`cut at: ${at}`, { cause: err });
    }
  };

  it("in the restore: a retry that fails too ends on the old release with its own state", async () => {
    const cuts = await everyCut(() => existsSync(markPath()), failsToo);
    expect(cuts).toBeGreaterThan(2);
  });

  it("around the restore: a retry that fails too ends on the old release with its own state", async () => {
    const cuts = await everyCut(() => !existsSync(markPath()), failsToo);
    expect(cuts).toBeGreaterThan(2);
  });

  it("in the restore: a retry that lands starts the new release on the whole old state", async () => {
    const cuts = await everyCut(
      () => existsSync(markPath()),
      async (at) => {
        newCode("answers");
        const r = await runUpdate([TAG]);
        expect({ code: r.code, head: head() }, at).toEqual({
          code: 0,
          head: fx.newCommit,
        });
        expect(read("office.sqlite"), at).toBe(BOARD);
        expect(existsSync(inRoot("tasks.json")), at).toBe(false);
        expect(readJournal(), at).toBeNull();
        expect(leftovers(), at).toEqual([]);
      },
    );
    expect(cuts).toBeGreaterThan(2);
  });

  // The other two places where a copy goes. Whatever a cut leaves there, and
  // though the new code does not answer any more, a failed retry ends on one
  // whole state: the one in use on the new release, or the old one's own.
  async function endsOnOneState(cuts: Cut[], used: Record<string, string>) {
    newCode("never");
    const seen = new Set<string>();
    const ends = new Set<string>();
    for (const cut of cuts) {
      await bootAfter(cut);
      const disk = onDisk();
      if (seen.has(disk)) continue;
      seen.add(disk);
      const r = await runUpdate([TAG]);
      expect(r.code, cut.label).not.toBe(0);
      ends.add(head());
      try {
        if (head() === fx.oldCommit) expectOldWorld();
        else {
          expect(filesOf(fx.stateRoot)).toEqual(used);
          expect(existsSync(copyDir())).toBe(false);
        }
      } catch (err) {
        throw new Error(`cut at: ${cut.label}`, { cause: err });
      }
    }
    // Cuts before and after the point of no return.
    expect(ends).toEqual(new Set([fx.oldCommit, fx.newCommit]));
  }

  it("in a retry that takes the running new release over", async () => {
    await oldOffice();
    newCode("answers");
    await cutInReadiness();
    writeFileSync(inRoot("work.json"), "days of work\n");
    newCode("never");
    const used = filesOf(fx.stateRoot);
    const cuts = await record();
    // The part of the run before its own start of the new code.
    const upTo = cuts.findIndex((c) => / stop isomux$/.test(c.label));
    expect(upTo).toBeGreaterThan(0);
    await endsOnOneState(cuts.slice(0, upTo), used);
  });

  it("in the end of an update that landed", async () => {
    await oldOffice();
    newCode("answers");
    const cuts = await record();
    expect(status().result).toBe("ok");
    await endsOnOneState(cuts, filesOf(fx.stateRoot));
  });
});
