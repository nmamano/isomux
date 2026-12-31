// Queued stops and restarts against real systemd (task 5b6c710b). Gated behind
// ISOMUX_TEST_SYSTEMD=1, and cleaned up by the same rules as
// app-supervisor.live.test.ts, whose header says why.
//
// Two claims about systemd that no fake can prove: --no-block returns before an
// app that ignores SIGTERM has ended, also for many apps, and a later stop
// takes the place of a queued restart.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { existsSync, lstatSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { APP_PORT_MAX } from "./app-registry.ts";
import { createAppSupervisor, createSystemdHost } from "./app-supervisor.ts";
import {
  checkLiveTestResidue,
  cleanupFailure,
  cleanupLiveTestUnit,
} from "./test-support/live-unit-cleanup.ts";
import type { AppRecord } from "../shared/types.ts";

const LIVE = process.env.ISOMUX_TEST_SYSTEMD === "1";
const suite = LIVE ? describe : describe.skip;
const PREFIX = `isomux-app-test-.live-${process.pid}-`;
// One after the other they need 40 s to end.
const NAMES = [1, 2, 3, 4].map((i) => `stubborn-${i}`);

const root = LIVE
  ? mkdtempSync(join(tmpdir(), "isomux-queue-live-"))
  : join(tmpdir(), "unused");
let clean = false;

beforeAll(() => {
  if (!LIVE) return;
  const failure = cleanupFailure(checkLiveTestResidue(createSystemdHost()));
  if (failure) throw failure;
  clean = true;
});
afterAll(() => {
  if (!LIVE) return;
  const host = createSystemdHost();
  // All at once: after a red case each of them needs its whole stop limit.
  if (clean)
    host.run([
      "systemctl",
      "--user",
      "stop",
      ...NAMES.map((name) => `${PREFIX}${name}.service`),
    ]);
  const failures = (clean ? NAMES : []).map((name) => {
    const unit = `${PREFIX}${name}.service`;
    return cleanupFailure(
      cleanupLiveTestUnit(
        host,
        {
          unit,
          unitFile: join(host.unitDir, unit),
          enableSymlink: join(host.unitDir, "default.target.wants", unit),
          launcher: join(root, "units", `${name}.sh`),
        },
        {
          exists: existsSync,
          lexists: (path) =>
            lstatSync(path, { throwIfNoEntry: false }) !== undefined,
        },
      ),
    );
  });
  rmSync(root, { recursive: true, force: true });
  for (const failure of failures) if (failure) throw failure;
}, 60_000);

suite("queued jobs against real systemd", () => {
  it("apps that ignore SIGTERM restart side by side, and a stop takes the place of a queued restart", async () => {
    const host = createSystemdHost();
    const supervisor = createAppSupervisor({
      host: { ...host, launcherDir: join(root, "units") },
      unitPrefix: PREFIX,
      appHostDomain: () => null,
      secretsDir: join(root, "secrets"),
      cacheMs: 0,
    });
    const pids = () =>
      NAMES.map((name) =>
        host
          .run([
            "systemctl",
            "--user",
            "show",
            supervisor.unitName(name),
            "--property=MainPID",
            "--value",
          ])
          .stdout.trim(),
      );
    const states = () => {
      const now = supervisor.states(NAMES);
      return NAMES.map((name) => now.get(name)?.state);
    };
    const until = async (done: () => boolean, ms: number) => {
      const end = Date.now() + ms;
      while (!done() && Date.now() < end) await Bun.sleep(250);
    };
    for (const name of NAMES)
      supervisor.install({
        name,
        hostLabel: name,
        hostGen: 1,
        port: APP_PORT_MAX,
        // The launcher's shell goes on with the signal ignored.
        command: "trap '' TERM\necho ready\nexec sleep 600",
        cwd: root,
        dataDir: root,
        userId: null,
        username: null,
        createdBy: "live",
        createdAt: 1,
        memoryMb: 64,
        cpus: 0.5,
      } satisfies AppRecord);
    // Each one ignores the signal from here on.
    await until(
      () => NAMES.every((n) => supervisor.logs(n, 5).join().includes("ready")),
      15_000,
    );
    const old = pids();
    expect(new Set(old).size).toBe(NAMES.length);

    const from = performance.now();
    for (const name of NAMES) supervisor.restart(name, { queue: true });
    // One of them alone needs 10 s to end.
    expect(performance.now() - from).toBeLessThan(5_000);
    await until(() => states().every((state) => state === "starting"), 3_000);
    expect(states()).toEqual(NAMES.map(() => "starting"));
    expect(pids()).toEqual(old);
    expect(supervisor.provablyNotRunning(NAMES[0])).toBe(false);

    // A person stops the first one, and the second one is stopped for good too.
    supervisor.stop(NAMES[0], { queue: true });
    supervisor.stop(NAMES[1]);
    // Killed at the stop limit, so systemd can say "failed" for them.
    const atRest = (state?: string) =>
      state === "stopped" || state === "failed";
    const asWanted = () =>
      states().map((state, i) => (i < 2 ? atRest(state) : state === "running"));
    const all = NAMES.map(() => true);
    expect(states().slice(0, 2).map(atRest)).toEqual([true, true]);
    await until(() => asWanted().every(Boolean), 20_000);
    // Time for a start that should not come.
    await Bun.sleep(2_000);
    expect(asWanted()).toEqual(all);
    expect(pids().slice(0, 2)).toEqual(["0", "0"]);
    for (const [i, pid] of pids().entries())
      if (i >= 2) expect([pid === old[i], pid === "0"]).toEqual([false, false]);

    // At rest at once, so the teardowns wait for nobody.
    for (const name of NAMES) supervisor.stop(name, { queue: true });
    await until(
      () => NAMES.every((name) => supervisor.provablyNotRunning(name)),
      20_000,
    );
    for (const name of NAMES) supervisor.teardown(name);
    expect(states()).toEqual(NAMES.map(() => "unknown"));
  }, 120_000);
});
