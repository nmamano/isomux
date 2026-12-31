// scripts/update.sh: an update from start to end, the checks before it, the
// failure ladders, and a locked office.

import { describe, it, expect, beforeEach } from "bun:test";
import {
  rmSync,
  writeFileSync,
  mkdirSync,
  existsSync,
  readFileSync,
  readdirSync,
  statSync,
  renameSync,
} from "fs";
import { dirname, join } from "path";
import { parseProgress } from "../server/update-progress.ts";
import {
  buildFixture,
  buildSteps,
  disposeFixture,
  fx,
  head,
  loggedPhases,
  progress,
  type Progress,
  progressAtCalls,
  progressPath,
  readJournal,
  resumeStarts,
  serviceOps,
  runUpdate,
  setReadyBody,
  sh,
  shortenSleeps,
  status,
  stubCalls,
  UPDATE_SH,
  useUpdateFixture,
} from "./update-sh-fixture.ts";

useUpdateFixture();

function statMode(path: string): number {
  return statSync(path).mode & 0o777;
}

describe("update.sh happy path", () => {
  beforeEach(async () => {
    await buildFixture({});
  });

  it("fetches the tag, builds, restarts without a state snapshot, reports ok", async () => {
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.out).toContain("updated");
    expect(r.code).toBe(0);
    expect(head()).toBe(fx.newCommit);

    // stop strictly before start; exactly one of each.
    const svcOps = stubCalls().filter((l) => / (stop|start) /.test(l));
    expect(svcOps).toEqual([
      "systemctl --user stop isomux",
      "systemctl --user start isomux",
    ]);

    // No state snapshot: nothing is written to the snapshot directory, and
    // the state root stays in place untouched.
    expect(existsSync(fx.snapshotDir)).toBe(false);
    expect(r.out).not.toContain("--- snapshot");
    expect(readFileSync(join(fx.stateRoot, "users.json"), "utf8")).toBe(
      '{"u1":{"name":"Morgan"}}\n',
    );
    expect(
      readFileSync(
        join(fx.stateRoot, "opencode/profiles/shared/data/opencode/auth.json"),
        "utf8",
      ),
    ).toBe("PROFILE_AUTH_CANARY_BEFORE\n");

    // Install + build ran for the target.
    const bunOps = stubCalls().filter((l) => l.startsWith("bun"));
    expect(bunOps.some((l) => l.includes("install --frozen-lockfile"))).toBe(
      true,
    );
    expect(bunOps.some((l) => l.includes("run build:ui"))).toBe(true);

    expect(status().result).toBe("ok");
    // The tag lands in the checkout, not just in FETCH_HEAD: server/version.ts
    // identifies the running release with `git tag --points-at HEAD`, so
    // without it the updated box reports a bare sha and the release banner
    // never stops offering the release it is already running.
    expect(await sh(fx.repo, "git tag --points-at HEAD")).toBe("v2026.7.20");
    // The fixture is a user-kind box, so the system-dependency sync stays out
    // of the way (it needs root); sync_system_deps itself is covered in
    // update-deps-sync.test.ts.
    expect(r.out).toContain("SERVICE_KIND=user: skipping");
    // The installed updater copy was refreshed from the NEW checkout.
    expect(readFileSync(join(fx.base, "installed-updater"), "utf8")).toContain(
      "v-new",
    );
    // A finished update leaves no record of an update in flight.
    expect(readJournal()).toBeNull();
  });

  it("publishes each phase of one attempt to the progress file, ending ok", async () => {
    // The build takes over a second, so its phase and the next one start in
    // different seconds.
    fx.env.BUILD_SLEEP = "1.2";
    const t0 = Math.floor(Date.now() / 1000);
    const r = await runUpdate(["v2026.7.20"]);
    const t1 = Math.ceil(Date.now() / 1000);
    expect(r.code).toBe(0);
    const seen = progressAtCalls();
    const at = (call: string) => seen.find((s) => s.call.startsWith(call));
    expect(at("bun install")?.progress.phase).toBe("install");
    expect(at("bun run build:ui")?.progress.phase).toBe("build");
    expect(at("systemctl --user stop")?.progress.phase).toBe("stop");
    expect(at("systemctl --user start")?.progress.phase).toBe("start");
    for (const s of seen) expect(s.progress.result).toBe("running");
    // Only a failed record carries the updater's message.
    for (const s of seen) expect(s.progress).not.toHaveProperty("message");
    const attempts = new Set(seen.map((s) => s.progress.attempt));
    expect(attempts.size).toBe(1);

    const last = progress();
    expect([...attempts]).toEqual([last.attempt]);
    expect(last.attempt).toMatch(/^[a-f0-9]{32}$/);
    expect(last.phase).toBe("finalize");
    expect(last.result).toBe("ok");
    expect(statMode(progressPath())).toBe(0o644);
    // The process identity the server checks names this run's shell.
    expect(Number.isInteger(last.pid)).toBe(true);
    expect(last.pidStart).toMatch(/^[0-9]+$/);
    expect(last.boot).toBe(
      readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim(),
    );
    // Only generated fields: no message, path or free text. The target is
    // the validated CalVer tag.
    expect(Object.keys(last).sort()).toEqual(
      [
        "attempt",
        "boot",
        "phase",
        "pid",
        "pidStart",
        "result",
        "target",
        "started",
        "phases",
        "ended",
      ].sort(),
    );
    expect(last.target).toBe("v2026.7.20");

    // The times, in epoch seconds: the start, each phase as it was entered,
    // and the end.
    const started = last.started!;
    expect(Number.isInteger(started)).toBe(true);
    expect(started).toBeGreaterThanOrEqual(t0);
    expect(started).toBeLessThanOrEqual(t1);
    const phases = last.phases!;
    expect(phases.map(([p]) => p)).toEqual(loggedPhases(r.out));
    expect(phases.map(([p]) => p)).toContain("build");
    let prev = started;
    for (const [p, at] of phases) {
      expect([p, Number.isInteger(at)]).toEqual([p, true]);
      expect([p, at >= prev]).toEqual([p, true]);
      prev = at;
    }
    const ended = last.ended!;
    expect(Number.isInteger(ended)).toBe(true);
    expect(ended).toBeGreaterThanOrEqual(prev);
    expect(ended).toBeLessThanOrEqual(t1);
    const phaseAt = (p: string) => phases.find(([q]) => q === p)![1];
    expect(phaseAt("stop") - phaseAt("build")).toBeGreaterThanOrEqual(1);
    // While it runs, the record carries the same start and the phases so
    // far, and no end.
    const atStop = seen.find((s) =>
      s.call.startsWith("systemctl --user stop"),
    )!.progress;
    expect(atStop.started).toBe(started);
    expect(atStop.phases?.at(-1)?.[0]).toBe("stop");
    expect(atStop).not.toHaveProperty("ended");
    // A no-dot temp file is all that may remain.
    expect(
      readdirSync(fx.statusDir).filter((f) => f.startsWith(".progress.")),
    ).toEqual([]);
  });

  it("waits for an office that answers after its first readiness poll", async () => {
    disposeFixture();
    await buildFixture({ lateReadyPolls: 1 });
    shortenSleeps();
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).toBe(0);
    expect(status().result).toBe("ok");
    expect(head()).toBe(fx.newCommit);
  });

  it("runs on a conf with no snapshot or state keys", async () => {
    writeFileSync(
      fx.conf,
      readFileSync(fx.conf, "utf8")
        .replace(/^STATE_ROOT=.*\n/m, "")
        .replace(/^SNAPSHOT_DIR=.*\n/m, ""),
    );
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).toBe(0);
    expect(status().result).toBe("ok");
  });

  it("a progress publication failure never changes the update", async () => {
    // mktemp fails for the progress file only.
    const bin = join(fx.base, "bin");
    writeFileSync(
      join(bin, "mktemp"),
      `#!/usr/bin/env bash
[[ $* == *.progress.* ]] && exit 1
exec /usr/bin/mktemp "$@"
`,
      { mode: 0o755 },
    );
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).toBe(0);
    expect(head()).toBe(fx.newCommit);
    expect(status().result).toBe("ok");
    expect(existsSync(progressPath())).toBe(false);
  });

  it("an updater that loses the lock never overwrites the live attempt", async () => {
    mkdirSync(fx.statusDir, { recursive: true });
    const live =
      '{"attempt":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","phase":"build","result":"running","pid":1,"pidStart":"1","boot":"x"}\n';
    writeFileSync(progressPath(), live);
    const holder = Bun.spawn(
      ["flock", join(fx.statusDir, "lock"), "sleep", "30"],
      { stdout: "ignore", stderr: "ignore" },
    );
    try {
      // Wait until the holder has the lock.
      for (let i = 0; i < 50; i++) {
        const probe = Bun.spawnSync([
          "flock",
          "-n",
          join(fx.statusDir, "lock"),
          "true",
        ]);
        if (probe.exitCode !== 0) break;
        await Bun.sleep(20);
      }
      const r = await runUpdate(["v2026.7.20"]);
      expect(r.code).not.toBe(0);
      expect(r.out).toContain("another update is already running");
      expect(readFileSync(progressPath(), "utf8")).toBe(live);
    } finally {
      holder.kill();
      await holder.exited;
    }
  });

  it("a stopped updater reports a failed attempt", async () => {
    // The build waits for this file, so the stop lands inside it.
    fx.env.BUILD_GATE = join(fx.base, "build-gate");
    const proc = Bun.spawn(["bash", UPDATE_SH, "v2026.7.20"], {
      env: fx.env,
      stdout: "pipe",
      stderr: "pipe",
    });
    // Signal while the build runs, the long step a stop lands in. (Bash can
    // fail to run a trap that lands inside a command substitution; the
    // server's process-identity check covers that case.)
    for (let i = 0; i < 200; i++) {
      if (stubCalls().some((l) => l.startsWith("bun run build:ui"))) break;
      await Bun.sleep(25);
    }
    expect(progress().phase).toBe("build");
    proc.kill("SIGTERM");
    // Bash runs the trap when the build, its foreground child, ends.
    writeFileSync(fx.env.BUILD_GATE, "");
    const code = await proc.exited;
    expect(code).not.toBe(0);
    expect(progress().result).toBe("failed");
    expect(status().result).toBe("failed");
    expect(status().message).toContain("stopped during build");
    // The stop runs the build phase's recovery: the old code is back on
    // disk, built, and the office that kept running it was never touched.
    expect(head()).toBe(fx.oldCommit);
    expect(buildSteps()).toEqual([
      "install 1.3.11",
      "build 1.3.11",
      "install 1.3.11",
      "build 1.3.11",
    ]);
    expect(readJournal()).toBeNull();
    // A stopped attempt still ends, in the phase it stopped in.
    const last = progress();
    expect(last.phases?.at(-1)?.[0]).toBe("build");
    expect(last.ended).toBeGreaterThanOrEqual(last.phases!.at(-1)![1]);
  });

  it("no-op when already on the target tag, as a new attempt", async () => {
    expect((await runUpdate(["v2026.7.20"])).code).toBe(0);
    const first = progress().attempt;
    rmSync(fx.stubLog);
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).toBe(0);
    expect(progress().attempt).not.toBe(first);
    expect(r.out).toContain("already on");
    expect(r.out).not.toContain("--- deps");
    // Nothing lags, so no record is written again.
    expect(loggedPhases(r.out)).not.toContain("finalize");
    expect(stubCalls().filter((l) => / stop /.test(l))).toEqual([]);
    // A terminal result, so no screen waits on a run that already ended.
    expect(progress().result).toBe("ok");
  });

  it("a tagged box with no dependency record syncs once, then no-ops", async () => {
    // An older updater moved this box to the target and recorded the tag,
    // but never ran the target's dependency sync. The tag must not stand in
    // for the sync.
    await sh(fx.repo, "git fetch -q --tags origin");
    await sh(fx.repo, `git checkout -q --detach ${fx.newCommit}`);
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("--- deps");
    expect(r.out).toContain("SERVICE_KIND=user: skipping");
    // A missing record is the expected first state, not an error to print.
    expect(r.out).not.toContain("deps-synced");
    expect(stubCalls().filter((l) => / stop /.test(l)).length).toBe(1);
    expect(stubCalls().filter((l) => / start /.test(l)).length).toBe(1);
    expect(await sh(fx.repo, "git tag --points-at HEAD")).toBe("v2026.7.20");
    expect(status().result).toBe("ok");

    rmSync(fx.stubLog);
    const again = await runUpdate(["v2026.7.20"]);
    expect(again.code).toBe(0);
    expect(again.out).not.toContain("--- deps");
    expect(stubCalls().filter((l) => / stop /.test(l))).toEqual([]);
  });

  it("a failed sync on a tagged box is not recorded, so the next run syncs", async () => {
    await sh(fx.repo, "git fetch -q --tags origin");
    await sh(fx.repo, `git checkout -q --detach ${fx.newCommit}`);
    const failingUpdater = join(fx.base, "failing-updater");
    const source = readFileSync(UPDATE_SH, "utf8");
    const changed = source.replace(
      "sync_system_deps() {\n",
      "sync_system_deps() {\n  return 42\n",
    );
    expect(changed).not.toBe(source);
    writeFileSync(failingUpdater, changed, { mode: 0o700 });

    const first = await runUpdate(["v2026.7.20"], failingUpdater);
    expect(first.code).not.toBe(0);
    expect(first.out).toContain("--- deps");
    expect(stubCalls().filter((l) => / stop /.test(l))).toEqual([]);
    expect(await sh(fx.repo, "git tag --points-at HEAD")).toBe("v2026.7.20");

    const retry = await runUpdate(["v2026.7.20"]);
    expect(retry.code).toBe(0);
    expect(retry.out).toContain("--- deps");
    expect(status().result).toBe("ok");
  });

  it("a failed restart after the sync is not recorded, so the next run syncs", async () => {
    fx.env.FAIL_STARTS = "1";
    await sh(fx.repo, "git fetch -q --tags origin");
    await sh(fx.repo, `git checkout -q --detach ${fx.newCommit}`);

    const first = await runUpdate(["v2026.7.20"]);
    expect(first.code).not.toBe(0);
    expect(first.out).toContain("--- deps");
    expect(status().result).toBe("failed");
    // The tag was already there, so the failure leaves it in place.
    expect(await sh(fx.repo, "git tag --points-at HEAD")).toBe("v2026.7.20");

    // The stub fails only the first start of the fixture.
    const retry = await runUpdate(["v2026.7.20"]);
    expect(retry.code).toBe(0);
    expect(retry.out).toContain("--- deps");
    expect(status().result).toBe("ok");
  });

  it("a recorded sync is not redone when only the tag is missing", async () => {
    expect((await runUpdate(["v2026.7.20"])).code).toBe(0);
    await sh(fx.repo, "git tag -d v2026.7.20");
    rmSync(fx.stubLog);

    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).toBe(0);
    expect(r.out).not.toContain("--- deps");
    expect(await sh(fx.repo, "git tag --points-at HEAD")).toBe("v2026.7.20");
    expect(stubCalls().filter((l) => / stop /.test(l)).length).toBe(1);
    expect(stubCalls().filter((l) => / start /.test(l)).length).toBe(1);
  });

  it("re-running on the target repairs a checkout with no local tag", async () => {
    // The repair path for boxes updated before the tag was recorded: they sit
    // on the right commit with no tag, so they report a bare sha and keep
    // being offered the release they run. Writing the tag ahead of the
    // already-on-target exit is what makes a plain re-run fix them.
    await sh(fx.repo, `git checkout -q --detach ${fx.newCommit}`);
    expect(await sh(fx.repo, "git tag --points-at HEAD")).toBe("");
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("recorded the release tag");
    expect(await sh(fx.repo, "git tag --points-at HEAD")).toBe("v2026.7.20");
    // A pre-deps-sync updater leaves exactly this shape after its first update:
    // current code and updater, but no tag and none of the target's new system
    // dependencies. The repair run must attempt target deps sync before it
    // restarts. This user-kind fixture skips the root-only body, which has its
    // own focused coverage in update-deps-sync.test.ts.
    expect(r.out).toContain("--- deps");
    expect(r.out).toContain("SERVICE_KIND=user: skipping");
    // The office reads its version once per process, so the tag alone changes
    // nothing a user can see: the repair is only finished after a restart, and
    // one is enough.
    expect(stubCalls().filter((l) => / stop /.test(l)).length).toBe(1);
    expect(stubCalls().filter((l) => / start /.test(l)).length).toBe(1);
  });

  it("a failed repair restores the absent tag so the next run retries deps", async () => {
    await sh(fx.repo, `git checkout -q --detach ${fx.newCommit}`);
    expect(await sh(fx.repo, "git tag --points-at HEAD")).toBe("");

    // Force only the target-dependency seam to fail in a temp copy of the
    // real updater. No product-only test switch reaches the root-running
    // updater, and the unchanged remainder is the branch under test.
    const failingUpdater = join(fx.base, "failing-updater");
    const source = readFileSync(UPDATE_SH, "utf8");
    const changed = source.replace(
      "sync_system_deps() {\n",
      "sync_system_deps() {\n  return 42\n",
    );
    expect(changed).not.toBe(source);
    writeFileSync(failingUpdater, changed, { mode: 0o700 });

    const first = await runUpdate(["v2026.7.20"], failingUpdater);
    expect(first.code).not.toBe(0);
    expect(first.out).toContain("--- deps");
    expect(await sh(fx.repo, "git tag --points-at HEAD")).toBe("");

    const retry = await runUpdate(["v2026.7.20"], failingUpdater);
    expect(retry.code).not.toBe(0);
    expect(retry.out).toContain("--- deps");
    expect(await sh(fx.repo, "git tag --points-at HEAD")).toBe("");
  });

  it("a stop timeout restores the absent tag so retries cannot report a no-op", async () => {
    disposeFixture();
    await buildFixture({ stopStaysActive: true });
    await sh(fx.repo, `git checkout -q --detach ${fx.newCommit}`);
    expect(await sh(fx.repo, "git tag --points-at HEAD")).toBe("");

    // Keep the production timeout fixed while making this sandbox failure
    // quick. The full source line is unique, so this cannot also shorten the
    // separate rollback stop-wait deadline.
    const timeoutLine = "  local deadline=$((SECONDS + 60)) state";
    const source = readFileSync(UPDATE_SH, "utf8");
    expect(source.split(timeoutLine)).toHaveLength(2);
    const timedUpdater = join(fx.base, "timed-updater");
    writeFileSync(
      timedUpdater,
      source.replace(timeoutLine, "  local deadline=$((SECONDS + 0)) state"),
      { mode: 0o700 },
    );

    const first = await runUpdate(["v2026.7.20"], timedUpdater);
    expect(first.code).not.toBe(0);
    expect(first.out).toContain(
      "service did not stop within 60s (state: active)",
    );
    expect(first.out).not.toContain("already on v2026.7.20; nothing to do");
    expect(await sh(fx.repo, "git tag --points-at HEAD")).toBe("");
    expect(status().result).toBe("failed");

    const retry = await runUpdate(["v2026.7.20"], timedUpdater);
    expect(retry.code).not.toBe(0);
    expect(retry.out).toContain("--- deps");
    expect(retry.out).not.toContain("already on v2026.7.20; nothing to do");
    expect(await sh(fx.repo, "git tag --points-at HEAD")).toBe("");
    expect(status().result).toBe("failed");
  });

  it("a failed first start restores the tag and recovers the office", async () => {
    fx.env.FAIL_STARTS = "1";
    // The recovery stop also reports failure. Its guard must keep `set -e`
    // from skipping the second start and the honest final message.
    fx.env.FAIL_RECOVERY_STOP = "1";
    await sh(fx.repo, `git checkout -q --detach ${fx.newCommit}`);

    const r = await runUpdate(["v2026.7.20"]);

    expect(r.code).not.toBe(0);
    expect(await sh(fx.repo, "git tag --points-at HEAD")).toBe("");
    expect(stubCalls().filter((line) => / start /.test(line))).toHaveLength(2);
    expect(r.out).toContain("a second start brought isomux back up");
    expect(r.out).toContain("re-run the update to finish the repair");
    expect(status().result).toBe("failed");
  });

  it("reports the office down when the recovery start also fails", async () => {
    fx.env.FAIL_STARTS = "2";
    await sh(fx.repo, `git checkout -q --detach ${fx.newCommit}`);

    const r = await runUpdate(["v2026.7.20"]);

    expect(r.code).not.toBe(0);
    expect(await sh(fx.repo, "git tag --points-at HEAD")).toBe("");
    expect(serviceOps().filter((op) => op === "start")).toHaveLength(2);
    expect(r.out).toContain("the office is still down");
    expect(status().result).toBe("failed");
  });

  it("does not claim recovery until the office answers", async () => {
    fx.env.FAIL_STARTS = "1";
    fx.env.READY_AFTER_STARTS = "3";
    await sh(fx.repo, `git checkout -q --detach ${fx.newCommit}`);

    const r = await runUpdate(["v2026.7.20"]);

    expect(r.code).not.toBe(0);
    expect(await sh(fx.repo, "git tag --points-at HEAD")).toBe("");
    expect(serviceOps().filter((op) => op === "start")).toHaveLength(2);
    expect(r.out).toContain("the office is still down");
    expect(r.out).not.toContain("a second start brought isomux back up");
    expect(status().result).toBe("failed");
  });

  // The repair's restart fails and its provisional tag cannot be put back:
  // a git shim refuses the restore's update-ref (the only one that names the
  // provisional commit as the old value, or deletes). The final message must
  // name a command that puts the tag back, and with that command run, the
  // next update must finish the repair. `oldTag` is the commit the checkout's
  // tag pointed at before the run, or null for no tag.
  async function unrestorableTagRepair(oldTag: string | null): Promise<void> {
    const tagRef = "refs/tags/v2026.7.20";
    const tagCommit = async () =>
      (await sh(
        fx.repo,
        `git rev-parse -q --verify '${tagRef}^{commit}' || true`,
      )) || null;
    if (oldTag) await sh(fx.repo, `git tag -f v2026.7.20 ${oldTag}`);
    await sh(fx.repo, `git checkout -q --detach ${fx.newCommit}`);
    expect(await tagCommit()).toBe(oldTag);

    const realGit = Bun.which("git");
    expect(realGit).not.toBeNull();
    writeFileSync(
      join(fx.base, "bin", "git"),
      `#!/usr/bin/env bash
if [[ -n \${BREAK_TAG_RESTORE:-} ]]; then
  for ((i = 1; i <= $#; i++)); do
    [[ \${!i} == update-ref ]] || continue
    rest=("\${@:i+1}")
    if [[ \${rest[0]} == -d || \${#rest[@]} -ge 3 ]]; then
      echo "fatal: cannot lock ref" >&2
      exit 128
    fi
  done
fi
exec "$REAL_GIT" "$@"
`,
      { mode: 0o755 },
    );
    fx.env.REAL_GIT = realGit!;
    fx.env.BREAK_TAG_RESTORE = "1";
    fx.env.FAIL_STARTS = "1";

    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).not.toBe(0);
    expect(status().phase).toBe("recovery-failed");
    expect(
      progress()
        .phases?.map(([p]) => p)
        .slice(-2),
    ).toEqual(["restart", "recovery-failed"]);
    // The condition: the restore failed, so the provisional tag is left.
    expect(await tagCommit()).toBe(fx.newCommit);

    // The member runs the one command the message quotes, with the cause of
    // the failed restore gone (no shim on the member's PATH).
    const named = [...status().message.matchAll(/'([^']+)'/g)].map((m) => m[1]);
    expect(named).toHaveLength(1);
    await sh(fx.base, named[0]);
    expect(await tagCommit()).toBe(oldTag);

    // Then the update again: it starts the office and lands. The failed run
    // left the office down, so its journal is there, and the retry is a whole
    // update of the same release.
    delete fx.env.BREAK_TAG_RESTORE;
    fx.env.FAIL_STARTS = "0";
    const retry = await runUpdate(["v2026.7.20"]);
    expect(retry.code).toBe(0);
    expect(status().result).toBe("ok");
    expect(loggedPhases(retry.out)).toContain("start");
    expect(head()).toBe(fx.newCommit);
    expect(await tagCommit()).toBe(fx.newCommit);
    expect(readJournal()).toBeNull();
    expect(readFileSync(join(fx.base, "service-state"), "utf8").trim()).toBe(
      "active",
    );
  }

  it("a repair whose tag cannot be restored names the command that deletes the tag it created", async () => {
    await unrestorableTagRepair(null);
  });

  it("a repair whose tag cannot be restored names the command that puts the old tag back", async () => {
    await unrestorableTagRepair(fx.oldCommit);
  });
});

describe("update.sh validation", () => {
  beforeEach(async () => {
    await buildFixture({});
  });

  it("refuses a non-CalVer target", async () => {
    const r = await runUpdate(["main"]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("CalVer");
    expect(stubCalls()).toEqual([]);
    expect(head()).toBe(fx.oldCommit);
  });

  it("refuses an unknown tag, service untouched", async () => {
    const r = await runUpdate(["v2099.1.1"]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("not found at");
    expect(head()).toBe(fx.oldCommit);
    expect(stubCalls().filter((l) => / (stop|start) /.test(l))).toEqual([]);
  });

  it("refuses a dirty checkout", async () => {
    writeFileSync(join(fx.repo, "app.txt"), "local edit\n");
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("dirty");
  });

  it("a local-only tag in the service checkout is never accepted", async () => {
    // Reviewer regression (finding 2): a CalVer tag planted in the
    // service-user-writable checkout, absent upstream, must be refused -
    // the configured upstream is the only tag authority.
    await sh(fx.repo, `git tag -a v2026.7.30 -m planted ${fx.oldCommit}`);
    const r = await runUpdate(["v2026.7.30"]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("not found at");
    expect(head()).toBe(fx.oldCommit);
    expect(stubCalls().filter((l) => / (stop|start) /.test(l))).toEqual([]);
  });

  it("a tag that moved upstream is refused", async () => {
    // First update pins v2026.7.20 into the trust repo; then the tag is
    // force-moved upstream. The non-forced trust fetch must refuse it.
    expect((await runUpdate(["v2026.7.20"])).code).toBe(0);
    await sh(
      fx.base,
      `git -C origin.git tag -f v2026.7.20 ${fx.oldCommit} 2>/dev/null || git -C origin.git update-ref refs/tags/v2026.7.20 ${fx.oldCommit}`,
    );
    const r = await runUpdate(["v2026.7.20", "--allow-downgrade"]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("not found at");
    expect(head()).toBe(fx.newCommit);
  });

  it("conf values are data, never code: an injection in REPO_URL is inert and refused", async () => {
    // Reviewer regression (config injection): the conf used to be sourced;
    // a value with shell syntax would have executed as the updater's user
    // (root on VPS boxes). The literal parser stores it as a string and the
    // REPO_URL charset validation refuses it.
    writeFileSync(
      fx.conf,
      readFileSync(fx.conf, "utf8").replace(
        /REPO_URL=.*/,
        `REPO_URL=$(touch ${join(fx.base, "pwned")})`,
      ),
    );
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("not a plain git URL/path");
    expect(existsSync(join(fx.base, "pwned"))).toBe(false);
  });

  it("a multi-line conf value fails closed as an unknown key", async () => {
    writeFileSync(
      fx.conf,
      readFileSync(fx.conf, "utf8").replace(
        /SERVICE_NAME=.*/,
        `SERVICE_NAME=isomux\nEVIL_KEY=1`,
      ),
    );
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("unknown key");
  });
});

// The failure message on the progress file (task 0cee48c9): the office
// reads it and shows it on the failed update screen, so a member can report
// the failure without a shell. The file goes to every session of the office,
// so the updater cleans the message here: it is the boundary.
describe("update.sh failure message on the progress file", () => {
  beforeEach(async () => {
    await buildFixture({});
  });

  function useRepoDir(dir: string): void {
    const conf = readFileSync(fx.conf, "utf8");
    expect(conf).toContain(`REPO_DIR=${fx.repo}\n`);
    renameSync(fx.repo, dir);
    writeFileSync(
      fx.conf,
      conf.replace(`REPO_DIR=${fx.repo}\n`, `REPO_DIR=${dir}\n`),
    );
    fx.repo = dir;
  }

  it("a dirty checkout fails in validate with a message that names the first changed files", async () => {
    // Letters, not digits, so the count of the rest is the only number. The
    // non-ASCII letter must stay readable (no octal quoting).
    const names = [..."abcdefgh"].map((c) => `zz-local-${c}é.txt`);
    for (const n of names) writeFileSync(join(fx.repo, n), "x\n");
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).not.toBe(0);
    const p = progress();
    expect([p.result, p.phase]).toEqual(["failed", "validate"]);
    const m = p.message ?? "";
    // The updater's own message, as the root-only status.json keeps it
    // (nothing in it needs cleaning).
    expect(m).toBe(status().message);
    expect(m).toContain(fx.repo);
    // git lists untracked files sorted: the first five by name, then how
    // many more.
    expect(names.filter((n) => m.includes(n))).toEqual(names.slice(0, 5));
    expect(m.replaceAll(fx.repo, "").match(/\d+/g)).toEqual(["3"]);
  });

  it("control characters in the message never break the progress file", async () => {
    // ESC, DEL, CR, a quote and a backslash in the checkout's path reach the
    // message through REPO_DIR. A raw control character in a JSON string
    // makes the whole file unreadable, which would hide the failure.
    useRepoDir(join(fx.base, 're\x1bpo\x7f\rq"x\\y'));
    writeFileSync(join(fx.repo, "app.txt"), "local edit\n");
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).not.toBe(0);
    const raw = readFileSync(progressPath(), "utf8");
    const p = JSON.parse(raw) as Progress;
    expect([p.result, p.phase]).toEqual(["failed", "validate"]);
    const m = p.message ?? "";
    expect(m).toContain("app.txt");
    expect(m).toContain(join(fx.base, "re"));
    const unsafe = [...m].filter((c) => {
      const code = c.charCodeAt(0);
      return code < 0x20 || code === 0x7f || c === '"' || c === "\\";
    });
    expect(unsafe).toEqual([]);
    // The office reads the same record, message included.
    expect(parseProgress(raw)?.message).toBe(m);
  });

  it("a URL's credentials never reach the progress file", async () => {
    // A token that holds an @ itself: everything up to the last @ before the
    // host goes.
    const secretUrl = "https://isomux-user:s3cr3t@part2@127.0.0.1:9/isomux.git";
    const conf = readFileSync(fx.conf, "utf8");
    expect(conf).toMatch(/^REPO_URL=/m);
    writeFileSync(
      fx.conf,
      conf.replace(/^REPO_URL=.*$/m, `REPO_URL=${secretUrl}`),
    );
    fx.env.GIT_TERMINAL_PROMPT = "0";
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).not.toBe(0);
    const p = progress();
    expect([p.result, p.phase]).toEqual(["failed", "fetch"]);
    expect(p.message ?? "").toContain("https://127.0.0.1:9/isomux.git");
    const raw = readFileSync(progressPath(), "utf8");
    for (const secret of ["isomux-user", "s3cr3t", "part2"]) {
      expect([secret, raw.includes(secret)]).toEqual([secret, false]);
    }
  });

  it("a long message is cut to 1000 bytes, and the office keeps it", async () => {
    // In a UTF-8 locale a cut by characters keeps this message whole (about
    // 350 characters, 1300 bytes); the cut must count bytes.
    fx.env.LC_ALL = "C.UTF-8";
    for (const c of "abcde") {
      writeFileSync(join(fx.repo, `${c}${"😀".repeat(60)}.txt`), "x\n");
    }
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).not.toBe(0);
    const bytes = readFileSync(progressPath());
    const key = Buffer.from('"message":"');
    const at = bytes.indexOf(key);
    expect(at).toBeGreaterThan(-1);
    const start = at + key.length;
    const length = bytes.indexOf('"', start) - start;
    expect(length).toBeLessThanOrEqual(1000);
    // Cut, not dropped.
    expect(length).toBeGreaterThan(900);
    const raw = bytes.toString("utf8");
    const p = JSON.parse(raw) as Progress;
    expect(p.result).toBe("failed");
    expect(p.message ?? "").toContain(fx.repo);
    // A cut inside a character still leaves a message the office keeps.
    expect(parseProgress(raw)?.message).toBe(p.message!);
  });
});

describe("update.sh failure ladders", () => {
  it("failed install: restores old deps+UI, never touches the service", async () => {
    await buildFixture({ newFiles: { BREAK_INSTALL: "1" } });
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).not.toBe(0);
    expect(head()).toBe(fx.oldCommit);
    expect(stubCalls().filter((l) => / (stop|start) /.test(l))).toEqual([]);
    // Recovery reinstalled AND rebuilt for the old commit (reviewer point:
    // ui/dist may already be dirty by then).
    const bunOps = stubCalls().filter((l) => l.startsWith("bun"));
    const lastInstall = bunOps.lastIndexOf(
      bunOps.filter((l) => l.includes("install")).at(-1)!,
    );
    const lastBuild = bunOps.lastIndexOf(
      bunOps.filter((l) => l.includes("build:ui")).at(-1)!,
    );
    expect(lastBuild).toBeGreaterThan(lastInstall);
    expect(status().result).toBe("failed");
  });

  it("failed build: same recovery, service untouched", async () => {
    await buildFixture({ newFiles: { BREAK_BUILD: "1" } });
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).not.toBe(0);
    expect(head()).toBe(fx.oldCommit);
    expect(stubCalls().filter((l) => / (stop|start) /.test(l))).toEqual([]);
    expect(status().result).toBe("failed");
    // The old code is back: no update is in flight.
    expect(readJournal()).toBeNull();
    // The failed attempt ends, with every phase it entered.
    const last = progress();
    expect(last.result).toBe("failed");
    expect(last.phases?.map(([p]) => p)).toEqual(loggedPhases(r.out));
    expect(last.phases?.map(([p]) => p)).toContain("build");
    expect(last.ended).toBeGreaterThanOrEqual(last.phases!.at(-1)![1]);
  });

  it("failed readiness: rolls back the code only and starts it", async () => {
    // The new version "migrates" state on start (the stub writes a marker
    // into the state root) and never becomes ready; readiness succeeds only
    // from the second start (the rolled-back old version).
    await buildFixture({ readyAfterStarts: 2, mutateStateOnStart: true });
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("rolled the code back");
    expect(head()).toBe(fx.oldCommit);
    // The old code was reinstalled and rebuilt before its start.
    const ops = stubCalls().filter(
      (l) => / (stop|start) /.test(l) || l.startsWith("bun"),
    );
    const lastStart = ops.findLastIndex((l) => / start /.test(l));
    const lastBuild = ops.findLastIndex((l) => l.includes("build:ui"));
    expect(lastBuild).toBeGreaterThan(-1);
    expect(lastBuild).toBeLessThan(lastStart);

    // No snapshot to restore: the state root stays as the new version left
    // it, and nothing is moved aside.
    expect(existsSync(join(fx.stateRoot, "users.json"))).toBe(true);
    expect(existsSync(join(fx.stateRoot, "migrated-marker"))).toBe(true);
    expect(existsSync(fx.snapshotDir)).toBe(false);
    expect(status().result).toBe("failed");
    expect(progress().result).toBe("failed");
    // Rolled-back service is up: stop, start (fails ready), stop, start.
    const svcOps = stubCalls().filter((l) => / (stop|start) /.test(l));
    expect(svcOps).toEqual([
      "systemctl --user stop isomux",
      "systemctl --user start isomux",
      "systemctl --user stop isomux",
      "systemctl --user start isomux",
    ]);
    expect(readJournal()).toBeNull();
  });

  it("failed readiness with a rollback that never answers ends in recovery-failed", async () => {
    await buildFixture({ readyAfterStarts: 99 });
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).not.toBe(0);
    expect(status().phase).toBe("recovery-failed");
    expect(resumeStarts()).toEqual(["free"]);
    expect(progress().result).toBe("failed");
    // The failed rollback is a phase of its own, after the one that failed.
    const names = progress().phases?.map(([p]) => p) ?? [];
    expect(names.slice(-2)).toEqual(["readiness", "recovery-failed"]);
    // The box is not the old world: the record stays for the retry.
    expect(readJournal()).toStartWith(`commit=${fx.oldCommit}\nbun=1.3.11\n`);
  });
});

// Network convergence lives in the target release's deps-only installer. The
// installed updater does not mutate the terminator's config, but it must not
// report an unqualified success when the public front door is down.
describe("update.sh public-front-door result", () => {
  const SRC = readFileSync(new URL("./update.sh", import.meta.url), "utf8");
  // The warning names the unit to check.
  const CADDY_WARNING = /warning:.*systemctl status caddy/;

  function updaterWithSystemFrontDoorProbe(): string {
    const path = join(fx.base, "system-front-door-updater");
    const changed = SRC.replaceAll(
      "check_public_front_door\n",
      "SERVICE_KIND=system check_public_front_door\n",
    );
    expect(changed).not.toBe(SRC);
    writeFileSync(path, changed, { mode: 0o700 });
    return path;
  }

  it("warns in both output and status when loopback is ready but Caddy is down", async () => {
    await buildFixture({ caddyActive: false });
    const result = await runUpdate(
      ["v2026.7.20"],
      updaterWithSystemFrontDoorProbe(),
    );
    expect(result.code).toBe(0);
    // A qualified ok, with the warning in both places.
    expect(result.out).toMatch(CADDY_WARNING);
    expect(status().result).toBe("ok");
    expect(status().message).toMatch(CADDY_WARNING);
  });

  it("does not warn on a system office with no Caddy unit", async () => {
    await buildFixture({
      caddyActive: false,
      caddyUnitPresent: false,
    });
    const result = await runUpdate(
      ["v2026.7.20"],
      updaterWithSystemFrontDoorProbe(),
    );
    expect(result.code).toBe(0);
    expect(result.out).not.toMatch(CADDY_WARNING);
    expect(status().message).not.toMatch(CADDY_WARNING);
  });
});

// A release from before locked mode reads neither marker: on a locked office
// it would start every agent, schedule, webhook and app again. A rollback is
// an update, so the gate is in the updater.
describe("update.sh on a locked office", () => {
  const LOCKED_MODE = { "server/lockdown.ts": "// locked mode\n" };
  const locks: [string, () => void, () => void][] = [
    [
      "the state marker",
      () => writeFileSync(join(fx.stateRoot, "LOCKDOWN"), "{}\n"),
      () => rmSync(join(fx.stateRoot, "LOCKDOWN")),
    ],
    [
      "the root marker next to the updater's config",
      () => writeFileSync(join(dirname(fx.conf), "lockdown"), "{}\n"),
      () => rmSync(join(dirname(fx.conf), "lockdown")),
    ],
    [
      "a /readyz that answers locked",
      () => {
        setReadyBody("locked\n");
        writeFileSync(fx.readyFlag, "");
      },
      () => {
        setReadyBody("ok\n");
      },
    ],
  ];

  function serviceCalls(): string[] {
    return stubCalls().filter((l) => / (stop|start|restart) /.test(l));
  }

  for (const [name, lock, unlock] of locks) {
    it(`locked by ${name}: refuses a release without locked mode before the stop, and takes it once unlocked`, async () => {
      await buildFixture({ readyAfterStarts: 1 });
      lock();
      const refused = await runUpdate(["v2026.7.20"]);
      expect({
        refused: refused.code !== 0,
        head: head(),
        service: serviceCalls(),
        result: status().result,
      }).toEqual({
        refused: true,
        head: fx.oldCommit,
        service: [],
        result: "failed",
      });
      // The condition: the same update on the unlocked office lands.
      unlock();
      expect((await runUpdate(["v2026.7.20"])).code).toBe(0);
      expect(head()).toBe(fx.newCommit);
    });

    it(`locked by ${name}: takes a release that has locked mode`, async () => {
      await buildFixture({ readyAfterStarts: 1, newFiles: LOCKED_MODE });
      lock();
      const r = await runUpdate(["v2026.7.20"]);
      expect(r.code).toBe(0);
      expect(head()).toBe(fx.newCommit);
    });
  }

  // lockdown --stop disables the unit because its HTTP surface is the hole;
  // the update's restart would start it again.
  it("refuses an office that lockdown --stop disabled, even for a release with locked mode, and starts nothing", async () => {
    await buildFixture({ readyAfterStarts: 1, newFiles: LOCKED_MODE });
    writeFileSync(join(fx.stateRoot, "LOCKDOWN"), "{}\n");
    writeFileSync(join(fx.base, "service-state"), "inactive\n");
    fx.env.STUB_DISABLED = "1";
    const refused = await runUpdate(["v2026.7.20"]);
    expect({
      refused: refused.code !== 0,
      head: head(),
      service: serviceCalls(),
    }).toEqual({ refused: true, head: fx.oldCommit, service: [] });
    // The condition: enabled, the same update lands.
    delete fx.env.STUB_DISABLED;
    expect((await runUpdate(["v2026.7.20"])).code).toBe(0);
  });
});
