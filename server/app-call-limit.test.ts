// One limit for all calls to the hosts of the apps (app-call-limit.ts, task
// 5b6c710b), at the two hosts that make them: the office's systemctl
// (createSystemdHost, over a fake program on PATH) and a member's runner.
// The boot around it is in test-support/app-boot-limit.test.ts.
import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  _testResetAppCallLimit,
  officeAppCallsClosed,
  officeAppCallTimedOut,
  openAppCallLimit,
  openOfficeAppCalls,
} from "./app-call-limit.ts";
import { createAppSupervisor, createSystemdHost } from "./app-supervisor.ts";
import { createContainerAppSupervisor } from "./container-app-supervisor.ts";
import { CALL_BOUND_MS, createMemberAppHost } from "./member-app-host.ts";
import {
  installFakeSystemctl,
  type FakeSystemctl,
} from "./test-support/fake-systemctl.ts";

let systemd: FakeSystemctl | null = null;
afterEach(() => {
  _testResetAppCallLimit();
  systemd?.dispose();
  systemd = null;
});

const VERSION = ["systemctl", "--user", "show", "--property=Version"];

describe("the office's systemctl under a limit", () => {
  // MUTANTS: SIGTERM at the end (dies: the call never returns); each call has
  // the whole limit (dies on the calls); no close (dies after end()).
  it("a call that hangs ends with the limit, and no other call is made until systemd answers", () => {
    systemd = installFakeSystemctl();
    const host = createSystemdHost();
    systemd.hang();
    const limit = openAppCallLimit(500);
    expect(limit.cut()).toBe(false);
    const from = performance.now();
    expect(host.run(VERSION).code).not.toBe(0);
    expect(host.run(VERSION).code).not.toBe(0);
    expect(performance.now() - from).toBeLessThan(5_000);
    expect(systemd.calls().length).toBe(1);
    expect(limit.cut()).toBe(true);

    // The end of the limit does not say that systemd answers.
    limit.end();
    systemd.resume();
    expect(officeAppCallsClosed()).toBe(true);
    expect(host.run(VERSION).code).not.toBe(0);
    expect(systemd.calls().length).toBe(1);
    openOfficeAppCalls();
    expect([officeAppCallsClosed(), host.run(VERSION).code]).toEqual([
      false,
      0,
    ]);
  }, 20_000);

  // MUTANT: closed at each cut (dies: a slow boot leaves every route refused).
  it("a limit that ends with no call that hangs refuses the rest and leaves the calls open", async () => {
    systemd = installFakeSystemctl();
    const host = createSystemdHost();
    const limit = openAppCallLimit(300);
    await Bun.sleep(400);
    expect(host.run(VERSION).code).not.toBe(0);
    expect([systemd.calls(), limit.cut(), officeAppCallsClosed()]).toEqual([
      [],
      true,
      false,
    ]);
    limit.end();
    expect(host.run(VERSION).code).toBe(0);
  });

  // MUTANT: closed at each time-out (dies: systemd was only slow, and every
  // route is refused).
  it("a call that had only the short rest of the limit is a cut, and leaves the calls open", async () => {
    systemd = installFakeSystemctl();
    const host = createSystemdHost();
    systemd.hang();
    const limit = openAppCallLimit(2_000);
    await Bun.sleep(1_600);
    expect(host.run(VERSION).code).not.toBe(0);
    // The enabling condition: the call was made.
    expect(systemd.calls().length).toBe(1);
    expect([limit.cut(), officeAppCallsClosed()]).toEqual([true, false]);
  }, 20_000);

  it("a call that hangs with no limit open closes nothing", () => {
    officeAppCallTimedOut();
    expect(officeAppCallsClosed()).toBe(false);
  });

  // MUTANT: the question goes through the closed calls, or has no end.
  it("the question whether systemd answers holds nobody, ends by itself, and is asked while the calls are closed", async () => {
    systemd = installFakeSystemctl();
    const supervisor = createAppSupervisor();
    systemd.hang();
    const limit = openAppCallLimit(200);
    supervisor.states(["hello"]);
    limit.end();
    expect(officeAppCallsClosed()).toBe(true);

    let ticks = 0;
    const timer = setInterval(() => ticks++, 50);
    const asked = supervisor.answers!();
    expect(await asked).toBe(false);
    clearInterval(timer);
    expect(ticks).toBeGreaterThan(5);
    systemd.resume();
    expect(await supervisor.answers!()).toBe(true);
  }, 20_000);
});

// In a container the office asks supervisor.py over a socket.
describe("the container's supervisor under a limit", () => {
  // MUTANT: the 20 s of a call hold also under a limit (dies on the time).
  it("one that does not answer ends the call with the limit, and closes the calls", async () => {
    const dir = mkdtempSync(join(tmpdir(), "silent-supervisor-"));
    const path = join(dir, "control.sock");
    // It takes the connection and says nothing.
    const silent = createServer(() => {});
    await new Promise<void>((resolve) => silent.listen(path, resolve));
    try {
      const supervisor = createContainerAppSupervisor(path, () => null);
      const limit = openAppCallLimit(1_000);
      const from = performance.now();
      expect(() => supervisor.states(["hello"])).toThrow();
      expect(() => supervisor.states(["hello"])).toThrow();
      expect(performance.now() - from).toBeLessThan(5_000);
      expect([limit.cut(), officeAppCallsClosed()]).toEqual([true, true]);
      limit.end();
    } finally {
      silent.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});

// Her runner has a breaker of its own, for the office and for her.
describe("a member's runner under a limit", () => {
  const exit = {
    control: { type: "exit" as const, code: 0, signal: null },
    stdout: Buffer.alloc(0),
    stderr: Buffer.alloc(0),
  };
  function runner(answer: () => typeof exit | null) {
    const bounds: number[] = [];
    const host = createMemberAppHost({
      userId: "u-alice",
      memberName: "Alice",
      uid: 4711,
      socketPath: "/nowhere.sock",
      home: "/home/isomux-alice",
      agentRoot: "/home/isomux-alice/.isomux-agent",
      call: (_request, _input, boundMs) => {
        bounds.push(boundMs);
        return answer();
      },
      now: () => 1_000,
    });
    const works = () => {
      try {
        return host.run(VERSION).code === 0;
      } catch {
        return false;
      }
    };
    return { bounds, works };
  }

  // MUTANTS: a shortened or a refused call opens the breaker (dies: she waits
  // 60 s); it is no cut (dies on cut: her app keeps its old secrets until the
  // next start of the office); it closes the calls of the office.
  it("a call that the limit shortened or refused opens no breaker, and is work left", async () => {
    let up = false;
    const hers = runner(() => (up ? exit : null));
    const limit = openAppCallLimit(300);
    expect(hers.works()).toBe(false);
    expect(hers.bounds.length).toBe(1);
    expect(hers.bounds[0]).toBeLessThanOrEqual(300);
    expect([limit.cut(), officeAppCallsClosed()]).toEqual([true, false]);

    const next = openAppCallLimit(100);
    await Bun.sleep(200);
    expect(hers.works()).toBe(false);
    expect(hers.bounds.length).toBe(1);
    expect([next.cut(), officeAppCallsClosed()]).toEqual([true, false]);
    next.end();
    up = true;
    expect([hers.works(), hers.bounds.at(-1)]).toEqual([true, CALL_BOUND_MS]);
  });

  // MUTANT: no call under a limit opens the breaker (dies: each app of hers
  // costs 5 s of the boot); it is a cut (dies on cut: each later pass waits for
  // her again).
  it("a call that had its whole time opens the breaker, also under a limit, and is no cut", () => {
    const hers = runner(() => null);
    const limit = openAppCallLimit(60_000);
    expect([hers.works(), hers.works(), hers.bounds]).toEqual([
      false,
      false,
      [CALL_BOUND_MS],
    ]);
    expect(limit.cut()).toBe(false);
  });

  it("is still asked while systemd of the office does not answer", () => {
    const hers = runner(() => exit);
    openAppCallLimit(60_000);
    officeAppCallTimedOut();
    expect([officeAppCallsClosed(), hers.works()]).toEqual([true, true]);
  });
});
