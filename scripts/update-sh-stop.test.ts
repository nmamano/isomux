// scripts/update.sh: a stop signal (systemctl stop, Ctrl-C, a clean reboot) in
// each step.
import { describe, it, expect } from "bun:test";
import { writeFileSync, readFileSync } from "fs";
import { join } from "path";
import {
  buildFixture,
  buildSteps,
  bunModeInstaller,
  bunVersion,
  fx,
  head,
  OLD_BUN,
  PIN,
  pinnedRelease,
  progress,
  readJournal,
  runSignaled,
  runUpdate,
  serviceOps,
  serviceState,
  sh,
  signalStub,
  status,
  UPDATE_SH,
  useUpdateFixture,
} from "./update-sh-fixture.ts";

useUpdateFixture();

// The final message reports a stop, not a failure. Only for runs whose
// recovery worked.
function expectStopMessage(): void {
  expect(status().result).toBe("failed");
  expect(status().message).toMatch(/stopped/);
  expect(status().message).not.toMatch(/fail/);
}

describe("update.sh stop signal", () => {
  it("a stop in deps after the Bun switch points $BUN back and touches nothing else", async () => {
    // The target's installer switches Bun, then the stop lands: the
    // installer is the updater's foreground child at that moment.
    const signalAfterSwitch = bunModeInstaller().replace(
      /\nexit 0\n$/,
      `
for _ in $(seq 200); do [[ -s @BASE@/signal/updater.pid ]] && break; sleep 0.025; done
kill -TERM "$(cat @BASE@/signal/updater.pid)"
echo "TERM at the Bun switch" >> @BASE@/signal/sent.log
exit 0
`,
    );
    expect(signalAfterSwitch).not.toBe(bunModeInstaller());
    await buildFixture({
      newFiles: pinnedRelease({}, signalAfterSwitch),
    });
    const r = await runSignaled([]);
    expect(r.sent).toEqual(["TERM at the Bun switch"]);
    expect(r.code).not.toBe(0);
    expect(progress().phases?.at(-1)?.[0]).toBe("deps");
    expect(bunVersion()).toBe(OLD_BUN);
    expect(head()).toBe(fx.oldCommit);
    expect(buildSteps()).toEqual([]);
    expect(readJournal()).toBeNull();
    expectStopMessage();
  });

  for (const [phase, at] of [
    ["start", "TERM|1|systemctl --user start *"],
    // ready_poll writes to /dev/null; lock_gate reads the body.
    ["readiness", "TERM|1|curl -fsS -o /dev/null *readyz"],
  ] as const) {
    it(`a stop in ${phase} stops the new code, rolls the code back and starts it`, async () => {
      await buildFixture({ newFiles: pinnedRelease() });
      signalStub("curl");
      const r = await runSignaled([at]);
      expect(r.sent).toHaveLength(1);
      expect(r.code).not.toBe(0);
      expect(progress().phases?.at(-1)?.[0]).toBe(phase);
      expect(head()).toBe(fx.oldCommit);
      expect(bunVersion()).toBe(OLD_BUN);
      expect(buildSteps()).toEqual([
        `install ${PIN}`,
        `build ${PIN}`,
        "stop",
        "start",
        "stop",
        `install ${OLD_BUN}`,
        `build ${OLD_BUN}`,
        "start",
      ]);
      expect(serviceState()).toBe("active");
      expect(readJournal()).toBeNull();
      expectStopMessage();
    });
  }

  it("a failed stop after the build rolls the code back and starts it", async () => {
    // systemctl stop gives up (TimeoutStopSec) while the office does stop.
    await buildFixture({});
    fx.env.FAIL_STOPS = "1";
    const r = await runUpdate(["v2026.7.20"]);
    expect(r.code).not.toBe(0);
    expect(progress().phases?.at(-1)?.[0]).toBe("stop");
    expect(head()).toBe(fx.oldCommit);
    expect(buildSteps()).toEqual([
      "install 1.3.11",
      "build 1.3.11",
      "stop",
      "stop",
      "install 1.3.11",
      "build 1.3.11",
      "start",
    ]);
    expect(serviceState()).toBe("active");
    expect(readJournal()).toBeNull();
    expect(status().result).toBe("failed");
    // The message names the step that failed, not a later one.
    expect(status().message).not.toMatch(/readiness/);
  });

  // The second signal lands in the rollback's `bun install`: the updater's
  // shell goes on, the rollback finishes and the run reports. The recovery
  // started from a fault (a broken build) or from the first signal.
  for (const [name, breakBuild, at] of [
    ["TERM after a fault", true, ["TERM|2|bun install *"]],
    ["INT after a fault", true, ["INT|2|bun install *"]],
    ["HUP after a fault", true, ["HUP|2|bun install *"]],
    [
      "TERM after a TERM",
      false,
      ["TERM|1|bun run build:ui*", "TERM|2|bun install *"],
    ],
  ] as const) {
    it(`a ${name} does not stop the rollback`, async () => {
      await buildFixture({
        newFiles: breakBuild ? { BREAK_BUILD: "1" } : {},
      });
      const r = await runSignaled([...at]);
      expect(r.sent).toHaveLength(at.length);
      expect(r.sent.at(-1)).toMatch(/^[A-Z]+ at bun install /);
      expect(r.signal).toBeNull();
      expect(r.code).toBe(1);
      expect(head()).toBe(fx.oldCommit);
      expect(buildSteps()).toEqual([
        "install 1.3.11",
        "build 1.3.11",
        "install 1.3.11",
        "build 1.3.11",
      ]);
      expect(serviceOps()).toEqual([]);
      expect(readJournal()).toBeNull();
      expect(status().result).toBe("failed");
      expect(status().phase).toBe("build");
    });
  }

  // git_ready calls fail_ready directly, not through the ERR trap.
  it("a TERM does not stop the rollback after a failed readiness", async () => {
    await buildFixture({ readyAfterStarts: 2 });
    const r = await runSignaled(["TERM|2|bun install *"]);
    expect(r.sent).toHaveLength(1);
    expect(r.signal).toBeNull();
    expect(r.code).toBe(1);
    expect(head()).toBe(fx.oldCommit);
    expect(buildSteps()).toEqual([
      "install 1.3.11",
      "build 1.3.11",
      "stop",
      "start",
      "stop",
      "install 1.3.11",
      "build 1.3.11",
      "start",
    ]);
    expect(serviceState()).toBe("active");
    expect(readJournal()).toBeNull();
    expect(progress().phases?.at(-1)?.[0]).toBe("readiness");
  });

  it("a TERM does not stop the repair arm's recovery start", async () => {
    await buildFixture({ failStarts: 1 });
    await sh(fx.repo, `git checkout -q --detach ${fx.newCommit}`);
    const r = await runSignaled(["TERM|2|systemctl --user start *"]);
    expect(r.sent).toHaveLength(1);
    expect(r.signal).toBeNull();
    expect(r.code).toBe(1);
    expect(await sh(fx.repo, "git tag --points-at HEAD")).toBe("");
    expect(serviceOps()).toEqual(["stop", "start", "stop", "start"]);
    expect(serviceState()).toBe("active");
    // The repair's recovery ran once: a second run would find the tag
    // already restored and report a failed restore.
    expect(progress().phases?.at(-1)?.[0]).toBe("restart");
  });

  it("a stop in finalize lets the update finish", async () => {
    await buildFixture({});
    signalStub("install");
    const r = await runSignaled(["TERM|1|install -m 755 *"]);
    expect(r.sent).toHaveLength(1);
    expect(r.code).toBe(0);
    expect(status().result).toBe("ok");
    expect(progress().result).toBe("ok");
    expect(head()).toBe(fx.newCommit);
    expect(readFileSync(join(fx.base, "installed-updater"), "utf8")).toContain(
      "v-new",
    );
    expect(readJournal()).toBeNull();
  });

  it("a stop in the repair arm's restart restores the tag and starts the office", async () => {
    await buildFixture({});
    await sh(fx.repo, `git checkout -q --detach ${fx.newCommit}`);
    const r = await runSignaled(["TERM|1|systemctl --user stop *"]);
    expect(r.sent).toHaveLength(1);
    expect(r.code).not.toBe(0);
    expect(progress().phases?.at(-1)?.[0]).toBe("restart");
    expect(await sh(fx.repo, "git tag --points-at HEAD")).toBe("");
    expect(serviceOps().at(-1)).toBe("start");
    expect(serviceState()).toBe("active");
    expect(status().result).toBe("failed");
    expect(status().message).toMatch(/stopped/);
  });

  it("a stop in the repair arm before its first phase restores the tag", async () => {
    // No command runs between the repair arm's ERR trap and its first
    // phase, so a probe call there carries the signal. The rest is the real
    // updater.
    await buildFixture({});
    await sh(fx.repo, `git checkout -q --detach ${fx.newCommit}`);
    const trapLine = "    trap repair_error ERR\n";
    const source = readFileSync(UPDATE_SH, "utf8");
    expect(source.split(trapLine)).toHaveLength(2);
    const probed = join(fx.base, "probed-updater");
    writeFileSync(
      probed,
      source.replace(trapLine, `${trapLine}    signal-point probe\n`),
      { mode: 0o700 },
    );
    const r = await runSignaled(["TERM|1|probe"], probed);
    expect(r.sent).toHaveLength(1);
    expect(r.code).not.toBe(0);
    expect(progress().phases?.at(-1)?.[0]).toBe("fetch");
    expect(await sh(fx.repo, "git tag --points-at HEAD")).toBe("");
    expect(serviceOps()).toEqual([]);
    expect(status().result).toBe("failed");
  });
});
