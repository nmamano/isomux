// scripts/update.sh: a retry after a crash, and the status and the records that
// a crash leaves.
import { describe, it, expect, beforeEach } from "bun:test";
import {
  rmSync,
  writeFileSync,
  mkdirSync,
  existsSync,
  readFileSync,
  readdirSync,
} from "fs";
import { join } from "path";
import {
  buildFixture,
  buildSteps,
  bunDir,
  bunModeInstaller,
  bunVersion,
  fx,
  head,
  journalPath,
  lateReady,
  loggedPhases,
  OLD_BUN,
  PIN,
  pinnedRelease,
  porcelain,
  progress,
  readJournal,
  readRecord,
  runSignaled,
  runUpdate,
  serviceOps,
  serviceState,
  setLateReady,
  sh,
  shortenSleeps,
  signalStub,
  status,
  stubCalls,
  UPDATE_SH,
  useUpdateFixture,
  writeRecord,
} from "./update-sh-fixture.ts";

useUpdateFixture();

function writeJournal(content: string): void {
  mkdirSync(fx.statusDir, { recursive: true });
  writeFileSync(journalPath(), content);
}

// Runs the update and kills it with SIGKILL (no trap runs, as for a crash or
// a power loss) once `reached` holds, while a child waits on `gate`. The
// orphaned child holds the inherited lock descriptor, so it is let go and the
// lock is waited for.
async function killAt(
  tag: string,
  reached: () => boolean,
  gate: string,
  env: Record<string, string> = {},
): Promise<void> {
  const proc = Bun.spawn(["bash", UPDATE_SH, tag], {
    env: { ...fx.env, ...env },
    stdout: "ignore",
    stderr: "ignore",
  });
  const deadline = Date.now() + 20_000;
  while (!reached()) {
    if (Date.now() > deadline) {
      proc.kill(9);
      writeFileSync(gate, "");
      throw new Error("the update never reached the kill point");
    }
    await Bun.sleep(20);
  }
  proc.kill(9);
  await proc.exited;
  writeFileSync(gate, "");
  await sh(fx.base, `flock -w 10 ${join(fx.statusDir, "lock")} true`);
}

// The kill while the target's UI build runs: after the checkout and the
// install.
async function killDuringBuild(tag: string): Promise<void> {
  const gate = join(fx.base, "build-gate");
  await killAt(
    tag,
    () => stubCalls().some((l) => l.startsWith("bun run build:ui")),
    gate,
    { BUILD_GATE: gate },
  );
}

// What a kill inside `git checkout --detach <target>` leaves: some files of
// the target written (a changed tracked file, a new untracked one), the index
// and HEAD still on the old commit, and the index.lock git held for the whole
// write.
function halfCheckout(): void {
  writeFileSync(join(fx.repo, "app.txt"), "new\n");
  writeFileSync(join(fx.repo, "added.txt"), "added\n");
  writeFileSync(
    join(fx.repo, ".git", "index.lock"),
    readFileSync(join(fx.repo, ".git", "index")),
  );
}

// The whole journal of an update to v2026.7.20 on a box with no record of its
// release, with the time it holds taken as it is.
function journalLines(phase: string): string[] {
  const started = /^started=(\d+)$/m.exec(readJournal() ?? "")?.[1] ?? "";
  // Within this test's run: epoch seconds, not milliseconds.
  expect(Math.abs(Date.now() / 1000 - Number(started))).toBeLessThan(120);
  return [
    `commit=${fx.oldCommit}`,
    `bun=${OLD_BUN}`,
    "target=v2026.7.20",
    `target_commit=${fx.newCommit}`,
    "prev=",
    `started=${started}`,
    `phase=${phase}`,
    "",
  ];
}

describe("update.sh retry after a crash", () => {
  it("records the commit and Bun it came from before its first change, the Bun switch", async () => {
    // The target's installer switches $BUN, then waits: the kill comes
    // right after the first change.
    await buildFixture({
      newFiles: pinnedRelease(
        {},
        bunModeInstaller().replace(
          /exit 0\n$/,
          'touch "@BASE@/bun-switched"\nuntil [[ -e "@BASE@/bun-gate" ]]; do sleep 0.05; done\nexit 0\n',
        ),
      ),
    });
    await killAt(
      "v2026.7.20",
      () => existsSync(join(fx.base, "bun-switched")),
      join(fx.base, "bun-gate"),
    );
    expect(bunVersion()).toBe(PIN);
    expect(head()).toBe(fx.oldCommit);
    expect(journalLines("deps")).toEqual(readJournal()!.split("\n"));
  });

  it("keeps the record while it runs", async () => {
    await buildFixture({ newFiles: pinnedRelease() });
    await killDuringBuild("v2026.7.20");
    expect(head()).toBe(fx.newCommit);
    expect(bunVersion()).toBe(PIN);
    expect(journalLines("mixed")).toEqual(readJournal()!.split("\n"));
  });

  it("a retry of a bad release killed after its checkout builds it and rolls back to the recorded commit and Bun", async () => {
    // F1, new release bad: the retry must not take the already-on-target
    // repair (start the new code on the old node_modules, no rollback).
    await buildFixture({ newFiles: pinnedRelease(), readyAfterStarts: 2 });
    await killDuringBuild("v2026.7.20");
    expect(head()).toBe(fx.newCommit);
    expect(bunVersion()).toBe(PIN);
    const before = buildSteps().length;

    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).not.toBe(0);
    expect(head()).toBe(fx.oldCommit);
    expect(bunVersion()).toBe(OLD_BUN);
    expect(buildSteps().slice(before)).toEqual([
      `install ${PIN}`,
      `build ${PIN}`,
      "stop",
      "start",
      "stop",
      `install ${OLD_BUN}`,
      `build ${OLD_BUN}`,
      "start",
    ]);
    expect(status().result).toBe("failed");
    expect(status().phase).toBe("readiness");
    expect(await porcelain()).toBe("");
    // The box is the old world again: the record is gone.
    expect(readJournal()).toBeNull();
  });

  it("a retry of a good release killed after its checkout installs and builds it, and reports where it came from", async () => {
    // F1, new release good: the repair arm would report ok on a half install.
    await buildFixture({ newFiles: pinnedRelease() });
    await killDuringBuild("v2026.7.20");
    expect(head()).toBe(fx.newCommit);
    const before = buildSteps().length;

    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).toBe(0);
    expect(status().result).toBe("ok");
    expect(head()).toBe(fx.newCommit);
    expect(buildSteps().slice(before)).toEqual([
      `install ${PIN}`,
      `build ${PIN}`,
      "stop",
      "start",
    ]);
    expect(status().from).toBe(
      await sh(
        fx.repo,
        `git describe --tags --always --match 'v*' ${fx.oldCommit}`,
      ),
    );
    // The prune keeps the recorded Bun for the next rollback.
    expect(readdirSync(bunDir())).toContain(OLD_BUN);
    expect(readJournal()).toBeNull();
  });

  it("a retry finishes its own half checkout instead of refusing it as dirty", async () => {
    // F8: a kill during `git checkout`.
    await buildFixture({ newFiles: { "added.txt": "added\n" } });
    writeJournal(`commit=${fx.oldCommit}\nbun=${OLD_BUN}\n`);
    halfCheckout();

    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).toBe(0);
    expect(status().result).toBe("ok");
    expect(head()).toBe(fx.newCommit);
    expect(await porcelain()).toBe("");
    expect(existsSync(join(fx.repo, ".git", "index.lock"))).toBe(false);
    expect(buildSteps()).toEqual([
      `install ${OLD_BUN}`,
      `build ${OLD_BUN}`,
      "stop",
      "start",
    ]);
    expect(readJournal()).toBeNull();
  });

  it("a retry finishes a checkout killed after the index was written but before HEAD moved", async () => {
    await buildFixture({});
    writeJournal(`commit=${fx.oldCommit}\nbun=${OLD_BUN}\n`);
    // A copied file has another inode and ctime than the copied index holds.
    await sh(fx.repo, "git update-index -q --refresh");
    await sh(fx.repo, `git read-tree -m -u ${fx.oldCommit} ${fx.newCommit}`);
    writeFileSync(join(fx.repo, ".git", "HEAD.lock"), `${fx.newCommit}\n`);
    expect(head()).toBe(fx.oldCommit);

    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).toBe(0);
    expect(status().result).toBe("ok");
    expect(head()).toBe(fx.newCommit);
    expect(await porcelain()).toBe("");
    expect(existsSync(join(fx.repo, ".git", "HEAD.lock"))).toBe(false);
    expect(readJournal()).toBeNull();
  });

  it("a retry finishes the update over a rollback checkout that was killed half way", async () => {
    // A killed rollback checkout (new -> old) leaves the index on the target
    // and files of the old commit in the tree, untracked when the target
    // deleted them. Forcing the target alone would keep those files.
    await buildFixture({});
    await killDuringBuild("v2026.7.20");
    expect(head()).toBe(fx.newCommit);
    writeFileSync(join(fx.repo, "app.txt"), "old\n");
    writeFileSync(join(fx.repo, "removed-by-target.txt"), "old only\n");
    writeFileSync(
      join(fx.repo, ".git", "index.lock"),
      readFileSync(join(fx.repo, ".git", "index")),
    );

    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).toBe(0);
    expect(status().result).toBe("ok");
    expect(head()).toBe(fx.newCommit);
    expect(readFileSync(join(fx.repo, "app.txt"), "utf8")).toBe("new\n");
    expect(await porcelain()).toBe("");
    expect(readJournal()).toBeNull();
  });

  it("a record with no Bun is a record", async () => {
    // bun_running is empty when $BUN does not answer.
    await buildFixture({ newFiles: { "added.txt": "added\n" } });
    writeJournal(`commit=${fx.oldCommit}\nbun=\n`);
    halfCheckout();
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).toBe(0);
    expect(head()).toBe(fx.newCommit);
    expect(await porcelain()).toBe("");
  });

  it("without a record, the same half checkout is the operator's and is refused untouched", async () => {
    await buildFixture({ newFiles: { "added.txt": "added\n" } });
    halfCheckout();
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).not.toBe(0);
    expect(status().phase).toBe("validate");
    expect(status().result).toBe("failed");
    expect(head()).toBe(fx.oldCommit);
    expect(readFileSync(join(fx.repo, "app.txt"), "utf8")).toBe("new\n");
    expect(existsSync(join(fx.repo, "added.txt"))).toBe(true);
    expect(existsSync(join(fx.repo, ".git", "index.lock"))).toBe(true);
  });

  // A record that is not well formed is no record: the run acts as if none
  // existed, so a dirty checkout is still refused (never fail open).
  const MALFORMED: Record<string, (old: string) => string> = {
    "an empty file (a power cut before the data reached the disk)": () => "",
    "a commit that is not 40 hex": (old) =>
      `commit=${old.slice(0, 39)}g\nbun=${OLD_BUN}\n`,
    "a commit given by a name, not a hash": () =>
      `commit=HEAD\nbun=${OLD_BUN}\n`,
    "a commit the checkout does not have": () =>
      `commit=${"a".repeat(40)}\nbun=${OLD_BUN}\n`,
    "a Bun that is not a version (it becomes a root path)": (old) =>
      `commit=${old}\nbun=../../../tmp/x\n`,
    "no Bun line": (old) => `commit=${old}\n`,
    "a phase the updater does not know": (old) =>
      `commit=${old}\nbun=${OLD_BUN}\ntarget=v2026.7.20\ntarget_commit=${old}\nprev=\nstarted=1\nphase=other\n`,
    "a target that is not a release tag": (old) =>
      `commit=${old}\nbun=${OLD_BUN}\ntarget=main\ntarget_commit=${old}\nprev=\nstarted=1\nphase=mixed\n`,
  };
  for (const [name, content] of Object.entries(MALFORMED)) {
    it(`a record with ${name} is ignored and the half checkout is refused untouched`, async () => {
      await buildFixture({ newFiles: { "added.txt": "added\n" } });
      writeJournal(content(fx.oldCommit));
      halfCheckout();
      const r = await runUpdate(["v2026.7.20"]);
      expect(r.code).not.toBe(0);
      expect(status().phase).toBe("validate");
      expect(head()).toBe(fx.oldCommit);
      expect(readFileSync(join(fx.repo, "app.txt"), "utf8")).toBe("new\n");
      expect(existsSync(join(fx.repo, "added.txt"))).toBe(true);
      expect(existsSync(join(fx.repo, ".git", "index.lock"))).toBe(true);
    });
  }

  it("a retry that fails before its own checkout rolls the half checkout back to the recorded commit, leaving a clean checkout", async () => {
    // The record is inherited, so the box is not the old world: the deps
    // failure takes the full rollback (stop, old code, start), and the half
    // checkout's new file does not stay behind as an untracked file.
    await buildFixture({
      newFiles: pinnedRelease(
        { "added.txt": "added\n" },
        bunModeInstaller({ failAfterSwitch: true }),
      ),
    });
    writeJournal(`commit=${fx.oldCommit}\nbun=${OLD_BUN}\n`);
    halfCheckout();

    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).not.toBe(0);
    expect(status().result).toBe("failed");
    expect(status().phase).toBe("deps");
    expect(status().message).not.toContain("readiness");
    expect(head()).toBe(fx.oldCommit);
    expect(readFileSync(join(fx.repo, "app.txt"), "utf8")).toBe("old\n");
    expect(await porcelain()).toBe("");
    expect(bunVersion()).toBe(OLD_BUN);
    expect(buildSteps()).toEqual([
      "stop",
      `install ${OLD_BUN}`,
      `build ${OLD_BUN}`,
      "start",
    ]);
    expect(readJournal()).toBeNull();

    // The next run starts from the old world: it passes validation, and its
    // own deps failure leaves the running service alone.
    const again = await runUpdate(["v2026.7.20"]);
    expect(again.code).not.toBe(0);
    expect(status().phase).toBe("deps");
    expect(serviceOps()).toEqual(["stop", "start"]);
    expect(readJournal()).toBeNull();
  });

  it("an update back to the recorded commit is not refused as a downgrade", async () => {
    // v2026.7.19 -> v2026.7.20 killed after the checkout; the operator goes
    // back to the release the box ran.
    await buildFixture({});
    await sh(fx.base, `git -C origin.git tag v2026.7.19 ${fx.oldCommit}`);
    writeRecord("v2026.7.19\n");
    await killDuringBuild("v2026.7.20");
    expect(head()).toBe(fx.newCommit);

    const r = await runUpdate(["v2026.7.19"]);
    expect(r.code).toBe(0);
    expect(status().result).toBe("ok");
    expect(head()).toBe(fx.oldCommit);
    expect(await porcelain()).toBe("");
    expect(serviceOps()).toEqual(["stop", "start"]);
    expect(readJournal()).toBeNull();
  });

  it("a first run's Bun switch that fails before switching clears the record and leaves the service alone", async () => {
    await buildFixture({
      newFiles: pinnedRelease(
        {},
        `#!/usr/bin/env bash
ISOMUX_INSTALL_BUN_MODE_VERSION=1
echo "no download" >&2
exit 1
`,
      ),
    });
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).not.toBe(0);
    expect(status().phase).toBe("deps");
    expect(bunVersion()).toBe(OLD_BUN);
    expect(head()).toBe(fx.oldCommit);
    expect(serviceOps()).toEqual([]);
    expect(readJournal()).toBeNull();
  });

  it("a first run's failed build on a stopped office rolls back and starts the old code", async () => {
    // The service is not running, so the box is not the old world as it
    // ran: the full rollback, not the rebuild that leaves the service alone.
    await buildFixture({ newFiles: { BREAK_BUILD: "1" } });
    writeFileSync(join(fx.base, "service-state"), "inactive\n");
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).not.toBe(0);
    expect(status().result).toBe("failed");
    expect(status().phase).toBe("build");
    expect(head()).toBe(fx.oldCommit);
    expect(serviceOps()).toEqual(["stop", "start"]);
    expect(readJournal()).toBeNull();
  });
});

// ---- The status and the records after a crash (formal/update F3, F5, F6,
// F10) ----

function installedUpdater(): string | null {
  const path = join(fx.base, "installed-updater");
  return existsSync(path) ? readFileSync(path, "utf8") : null;
}

function depsSynced(): string | null {
  const path = join(fx.statusDir, "deps-synced");
  return existsSync(path) ? readFileSync(path, "utf8").trim() : null;
}

// Sets (or, with null, removes) one key of the fixture's update.conf.
function setConf(key: string, value: string | null): void {
  const lines = readFileSync(fx.conf, "utf8")
    .split("\n")
    .filter((l) => l !== "" && !l.startsWith(`${key}=`));
  if (value !== null) lines.push(`${key}=${value}`);
  writeFileSync(fx.conf, `${lines.join("\n")}\n`);
}

// A PATH stub in front of a real command: it exits 1 when the bash test
// `failWhen` holds (with the call's arguments in "$@"), else runs the real
// command.
function failStub(name: string, failWhen: string): void {
  const real = Bun.which(name, { PATH: process.env.PATH ?? "" });
  if (!real) throw new Error(`no ${name} on PATH`);
  writeFileSync(
    join(fx.base, "bin", name),
    `#!/usr/bin/env bash
if ${failWhen}; then echo "${name} $* (failed by the test)" >> "$STUB_LOG"; exit 1; fi
exec ${real} "$@"
`,
    { mode: 0o755 },
  );
}

// The repair arm on a tagged box with no dependency record, with the
// dependency sync failing.
function depsFailingUpdater(): string {
  const path = join(fx.base, "failing-updater");
  const source = readFileSync(UPDATE_SH, "utf8");
  const changed = source.replace(
    "sync_system_deps() {\n",
    "sync_system_deps() {\n  return 42\n",
  );
  expect(changed).not.toBe(source);
  writeFileSync(path, changed, { mode: 0o700 });
  return path;
}

// Task 5371cbf1. Changed files stop an update, but not one that goes on with a
// cut one. The office cannot read the journal, so the record says it.
describe("the record of a failed run says when the journal is still there", () => {
  const said = () => {
    const { result, phase } = progress();
    return [phase, result, "unfinished" in progress()];
  };

  it("a run that fails before its own first change, on what a cut update left", async () => {
    await buildFixture({});
    await killDuringBuild("v2026.7.20");
    // The cut run itself could say nothing.
    expect(said()).toEqual(["build", "running", false]);
    const conf = readFileSync(fx.conf, "utf8");
    expect(conf).toMatch(/^REPO_URL=/m);
    writeFileSync(
      fx.conf,
      conf.replace(/^REPO_URL=.*$/m, `REPO_URL=${join(fx.base, "gone.git")}`),
    );
    expect((await runUpdate(["v2026.7.20"])).code).not.toBe(0);
    expect(readJournal()).not.toBeNull();
    expect(said()).toEqual(["fetch", "failed", true]);
    expect(progress()).toMatchObject({ unfinished: true });
  });

  it("not after a refusal that changed nothing, and not after a whole rollback", async () => {
    await buildFixture({ newFiles: { BREAK_INSTALL: "1" } });
    writeFileSync(join(fx.repo, "mine.txt"), "mine\n");
    expect((await runUpdate(["v2026.7.20"])).code).not.toBe(0);
    expect(said()).toEqual(["validate", "failed", false]);
    rmSync(join(fx.repo, "mine.txt"));
    expect((await runUpdate(["v2026.7.20"])).code).not.toBe(0);
    expect(readJournal()).toBeNull();
    expect(said()).toEqual(["install", "failed", false]);
  });
});

describe("update.sh status and records after a crash", () => {
  beforeEach(async () => {
    await buildFixture({});
  });

  // F10: finalize runs with no ERR trap under set -e, so an unguarded step
  // there ended the run with the status still "running".
  it("a failed step in finalize still ends with a final ok status that warns about it", async () => {
    // Every mktemp in finalize fails but the progress file's own.
    failStub(
      "mktemp",
      `grep -q '"phase":"finalize"' "$PROGRESS_FILE" 2>/dev/null && [[ $* != */.progress.* ]]`,
    );
    const r = await runUpdate(["v2026.7.20"]);
    // The condition: the run reached finalize and a mktemp failed there.
    expect(stubCalls().some((l) => l.endsWith("(failed by the test)"))).toBe(
      true,
    );
    expect(r.code).toBe(0);
    expect(head()).toBe(fx.newCommit);
    expect(status().result).toBe("ok");
    expect(progress().result).toBe("ok");
    // The final status names what was not refreshed.
    expect(status().message).toContain(join(fx.base, "installed-updater"));
    // The steps after the failed one ran.
    expect(depsSynced()).toBe(fx.newCommit);
    expect(readJournal()).toBeNull();
  });

  // F10's middle step (install after a good mktemp) and F3/F6: the next run
  // on the same release catches up the installed updater, with no restart.
  it("a failed refresh of the installed updater warns, and the next run installs it without a restart", async () => {
    const updater = join(fx.base, "installed-updater");
    failStub("install", `[[ \${*: -1} == "$FAIL_INSTALL_TO" ]]`);
    fx.env.FAIL_INSTALL_TO = `${updater}.new`;
    const first = await runUpdate(["v2026.7.20"]);
    expect(stubCalls().some((l) => l.endsWith("(failed by the test)"))).toBe(
      true,
    );
    expect(first.code).toBe(0);
    expect(status().result).toBe("ok");
    expect(status().message).toContain(updater);
    expect(installedUpdater()).toBeNull();

    delete fx.env.FAIL_INSTALL_TO;
    rmSync(fx.stubLog);
    const again = await runUpdate(["v2026.7.20"]);
    expect(again.code).toBe(0);
    expect(installedUpdater() ?? "").toContain("v-new");
    expect(serviceOps()).toEqual([]);
    expect(status().result).toBe("ok");
  });

  // The catch-up run's message names what it did, not what it set out to
  // do: a refresh that fails again is only in the warning.
  it("a catch-up run whose refresh fails again does not claim the install", async () => {
    const updater = join(fx.base, "installed-updater");
    failStub("install", `[[ \${*: -1} == "$FAIL_INSTALL_TO" ]]`);
    fx.env.FAIL_INSTALL_TO = `${updater}.new`;
    expect((await runUpdate(["v2026.7.20"])).code).toBe(0);
    rmSync(fx.stubLog);
    const again = await runUpdate(["v2026.7.20"]);
    // The condition: the catch-up run tried the refresh, and it failed.
    expect(stubCalls().some((l) => l.endsWith("(failed by the test)"))).toBe(
      true,
    );
    expect(again.code).toBe(0);
    expect(status().result).toBe("ok");
    expect(installedUpdater()).toBeNull();
    expect(serviceOps()).toEqual([]);
    // The path is in the warning, and nowhere else.
    expect(status().message!.split(updater)).toHaveLength(2);
  });

  // F3: deps-synced is the last record, so a crash before it sends the
  // retry down a path that writes the records again.
  it("a kill in finalize before the last record leaves deps-synced unwritten, and the retry writes every record", async () => {
    signalStub("install");
    const r = await runSignaled(["KILL|1|install -m 755 *"]);
    expect(r.signal).toBe("SIGKILL");
    // The condition: the kill came in the updater refresh, in finalize.
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]).toEndWith(` ${join(fx.base, "installed-updater")}.new`);
    expect(progress().phase).toBe("finalize");
    expect(progress().result).toBe("running");
    expect(depsSynced()).toBeNull();
    await sh(fx.base, `flock -w 10 ${join(fx.statusDir, "lock")} true`);

    delete fx.env.SIGNAL_AT;
    const retry = await runUpdate(["v2026.7.20"]);
    expect(retry.code).toBe(0);
    expect(status().result).toBe("ok");
    expect(head()).toBe(fx.newCommit);
    expect(readRecord()).toBe("v2026.7.20");
    expect(depsSynced()).toBe(fx.newCommit);
    expect(installedUpdater() ?? "").toContain("v-new");
    expect(readJournal()).toBeNull();
  });

  // F3: the repair arm refreshes the installed updater too.
  it("a repair of the release the checkout is on refreshes the installed updater", async () => {
    await sh(fx.repo, `git checkout -q --detach ${fx.newCommit}`);
    expect(installedUpdater()).toBeNull();
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("--- restart");
    expect(status().result).toBe("ok");
    expect(installedUpdater() ?? "").toContain("v-new");
    expect(depsSynced()).toBe(fx.newCommit);
  });

  // F6, the model's trace: the repair arm's provisional tag survives a kill
  // between its stop and its start, and the retry found tag + record.
  it("after a kill between the repair arm's stop and start, the retry starts the office", async () => {
    expect((await runUpdate(["v2026.7.20"])).code).toBe(0);
    await sh(fx.repo, "git tag -d v2026.7.20");
    rmSync(fx.stubLog);
    const killed = await runSignaled(["KILL|1|systemctl --user stop *"]);
    expect(killed.signal).toBe("SIGKILL");
    // The office went down with the stop; the fixture's /readyz follows a
    // flag, not the stub's service state.
    rmSync(fx.readyFlag);
    expect(serviceState()).toBe("inactive");
    // The condition: the provisional tag is still there, and the record.
    expect(await sh(fx.repo, "git tag --points-at HEAD")).toBe("v2026.7.20");
    expect(depsSynced()).toBe(fx.newCommit);
    await sh(fx.base, `flock -w 10 ${join(fx.statusDir, "lock")} true`);

    delete fx.env.SIGNAL_AT;
    rmSync(fx.stubLog);
    const retry = await runUpdate(["v2026.7.20"]);
    expect(retry.code).toBe(0);
    expect(status().result).toBe("ok");
    expect(serviceOps()).toContain("start");
    expect(serviceState()).toBe("active");
    expect(existsSync(fx.readyFlag)).toBe(true);
  });

  // The already-on-target check waits for an office whose unit runs, so a
  // busy office is not restarted.
  it("an already-current office that answers late is waited for, not restarted", async () => {
    expect((await runUpdate(["v2026.7.20"])).code).toBe(0);
    setConf("READY_TIMEOUT_S", "8");
    shortenSleeps();
    // lock_gate's probe takes one 503, the check's first probe the other.
    setLateReady(2);
    rmSync(fx.stubLog);
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).toBe(0);
    // The condition: the check probed again after both late answers.
    expect(lateReady).toBeLessThan(0);
    expect(serviceOps()).toEqual([]);
    expect(status().result).toBe("ok");
  });

  // F6: a lagging record is written with no restart.
  it("an already-current office with a lagging installed-release record gets the record, with no restart", async () => {
    expect((await runUpdate(["v2026.7.20"])).code).toBe(0);
    writeRecord("v2026.7.1\n");
    rmSync(fx.stubLog);
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).toBe(0);
    expect(readRecord()).toBe("v2026.7.20");
    expect(serviceOps()).toEqual([]);
    expect(status().result).toBe("ok");
  });

  // No installed updater to compare: nothing lags, so no finalize loop.
  it("with no installed updater configured, an already-current box stays a true no-op", async () => {
    setConf("UPDATER_PATH", null);
    expect((await runUpdate(["v2026.7.20"])).code).toBe(0);
    rmSync(fx.stubLog);
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).toBe(0);
    expect(loggedPhases(r.out)).not.toContain("finalize");
    expect(serviceOps()).toEqual([]);
    expect(status().result).toBe("ok");
  });

  // F5: the deps failure's message said "the service is still running"
  // without looking. It must depend on what the service is doing.
  it("a failed dependency sync says what it found of the service", async () => {
    await sh(fx.repo, "git fetch -q --tags origin");
    await sh(fx.repo, `git checkout -q --detach ${fx.newCommit}`);
    const failing = depsFailingUpdater();
    const messages: Record<string, string> = {};
    for (const office of ["answering", "busy", "stopped"] as const) {
      if (office === "answering") writeFileSync(fx.readyFlag, "");
      else rmSync(fx.readyFlag, { force: true });
      writeFileSync(
        join(fx.base, "service-state"),
        office === "stopped" ? "inactive\n" : "active\n",
      );
      rmSync(fx.stubLog, { force: true });
      const r = await runUpdate(["v2026.7.20"], failing);
      expect(r.code).not.toBe(0);
      // The condition: the repair arm failed in deps, before it touched
      // the service.
      expect(loggedPhases(r.out).at(-1)).toBe("deps");
      expect(serviceOps()).toEqual([]);
      expect(status().result).toBe("failed");
      messages[office] = status().message!;
    }
    expect(new Set(Object.values(messages)).size).toBe(3);
  });
});
