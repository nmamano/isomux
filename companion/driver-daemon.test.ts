// The driver supervisor (task 545c377a). On the Mac the companion starts Cua
// Driver's daemon from its own folder on its own socket and speaks MCP
// through a proxy child that exits when the daemon stops. The daemon is not
// the companion's child, so the companion must stop it itself, and must
// never start a second one while its own answers.
import { test, expect } from "bun:test";
import { join } from "node:path";
import {
  MAX_SOCKET_PATH,
  createDriverSupervisor,
  macLaunchCommand,
  socketPath,
  type DaemonDeps,
  type DriverClient,
} from "./driver-daemon";
import { DRIVER_ENV } from "./driver";
import type { ToolResult } from "./mcp";

test("the socket lives in the companion's folder; a path macOS cannot bind is refused, counted in bytes", () => {
  const home = "/Users/mom/Library/Application Support/Isomux/companion";
  expect(socketPath(home)).toBe(join(home, "driver.sock"));
  const tail = "/driver.sock".length;
  // Exactly at the limit binds; one byte over does not.
  const fits = "/" + "a".repeat(MAX_SOCKET_PATH - tail - 1);
  expect(Buffer.byteLength(socketPath(fits))).toBe(MAX_SOCKET_PATH);
  expect(() => socketPath(fits + "a")).toThrow();
  // Under the limit in characters, over it in bytes (é is two bytes).
  const wide = "/" + "é".repeat(Math.ceil((MAX_SOCKET_PATH - tail) / 2));
  expect(wide.length + tail).toBeLessThanOrEqual(MAX_SOCKET_PATH);
  expect(() => socketPath(wide)).toThrow();
});

test("the daemon starts from the companion's copy of the app, in the background, telemetry and the update check off, on the companion's socket", () => {
  const app =
    "/Users/mom/Library/Application Support/Isomux/companion/cua-driver-0.68.0/Isomux.app";
  const socket =
    "/Users/mom/Library/Application Support/Isomux/companion/driver.sock";
  const argv = macLaunchCommand(app, socket);
  expect(argv[0]).toBe("/usr/bin/open");
  const at = argv.indexOf(app);
  expect(at).toBeGreaterThan(0);
  const opts = argv.slice(1, at);
  // A new instance (-n), not brought to the front (-g); `open` passes no
  // environment otherwise, and the first start would report an install.
  expect(opts).toContain("-n");
  expect(opts).toContain("-g");
  const envs = opts.flatMap((o, i) => (o === "--env" ? [opts[i + 1]] : []));
  // Every pair of the env the companion gives each driver run: telemetry
  // and the update check off.
  for (const [k, v] of Object.entries(DRIVER_ENV))
    expect(envs).toContain(`${k}=${v}`);
  expect(envs).toContain("DO_NOT_TRACK=1");
  expect(envs).toContain("CUA_DRIVER_RS_UPDATE_CHECK=false");
  // macOS asks the member once whether CuaDriver.app may capture the
  // screen; without this the daemon takes no screenshot until a grant
  // through /Applications (task 545c377a, S1).
  expect(envs).toContain("CUA_DRIVER_ALLOW_CAPTURE_CONSENT_ALERT=1");
  // Cua's own setup window names "Cua Driver", which contradicts the
  // Isomux.app name macOS shows; macOS still asks for both grants
  // (task b22fc09a).
  expect(envs).toContain("CUA_DRIVER_RS_PERMISSIONS_PANEL=0");
  expect(argv.slice(at + 1)).toEqual(["--args", "serve", "--socket", socket]);
});

// A fake proxy child: answers calls until it exits.
function fakeClient(name: string) {
  let exit!: (code: number | null) => void;
  const exited = new Promise<number | null>((resolve) => (exit = resolve));
  let closed = false;
  const client: DriverClient = {
    call: (tool) =>
      closed
        ? Promise.reject(new Error("closed"))
        : Promise.resolve({
            isError: false,
            text: `${name}:${tool}`,
            images: [],
          } satisfies ToolResult),
    exited,
    close: () => {
      closed = true;
      exit(null);
    },
  };
  return { client, exit, isClosed: () => closed };
}

// A Mac rig: a daemon that answers on the socket after launch, and proxies
// that can be made to exit.
function macRig(
  options: {
    answering?: boolean;
    neverAnswers?: boolean;
    timeoutMs?: number;
    // How long a launched daemon takes to answer on its socket.
    answerAfterMs?: number;
  } = {},
) {
  let answering = options.answering ?? false;
  const events: string[] = [];
  // events plus the moment the daemon answers, for the shutdown race.
  const timeline: string[] = [];
  const proxies: ReturnType<typeof fakeClient>[] = [];
  const deps: DaemonDeps = {
    launch: () => {
      events.push("launch");
      timeline.push("launch");
      if (!options.neverAnswers)
        setTimeout(() => {
          answering = true;
          timeline.push("answering");
        }, options.answerAfterMs ?? 20);
      return Promise.resolve();
    },
    socketAnswers: () => Promise.resolve(answering),
    spawnProxy: () => {
      events.push(answering ? "proxy" : "proxy-without-daemon");
      const p = fakeClient(`proxy${proxies.length + 1}`);
      proxies.push(p);
      return Promise.resolve(p.client);
    },
    stop: () => {
      events.push("stop");
      timeline.push("stop");
      answering = false;
      // The daemon going away ends the proxy, as the real one does.
      for (const p of proxies) p.exit(1);
      return Promise.resolve();
    },
    launchTimeoutMs: options.timeoutMs ?? 2000,
    log: () => {},
  };
  return {
    deps,
    events,
    timeline,
    isAnswering: () => answering,
    proxies,
    supervisor: createDriverSupervisor(deps),
    daemonDies: () => {
      answering = false;
      proxies.at(-1)!.exit(1);
    },
  };
}

const settle = () => Bun.sleep(50);

test("Mac cold start: the daemon is launched, and the proxy starts once it answers", async () => {
  const rig = macRig();
  await rig.supervisor.start();
  expect(rig.events).toEqual(["launch", "proxy"]);
  expect((await rig.supervisor.call("list_windows", {})).text).toBe(
    "proxy1:list_windows",
  );
});

test("Mac start while the companion's daemon already answers: no second daemon", async () => {
  // Left from a crash, or reopened by macOS after the Screen Recording grant.
  const rig = macRig({ answering: true });
  await rig.supervisor.start();
  expect(rig.events).toEqual(["proxy"]);
});

test("Mac: two calls from cold start one daemon and one proxy", async () => {
  const rig = macRig();
  const [a, b] = await Promise.all([
    rig.supervisor.call("list_windows", {}),
    rig.supervisor.call("list_apps", {}),
  ]);
  expect([a.text, b.text]).toEqual(["proxy1:list_windows", "proxy1:list_apps"]);
  expect(rig.events).toEqual(["launch", "proxy"]);
});

test("Mac: a daemon that never answers fails the start, and no proxy starts", async () => {
  const rig = macRig({ neverAnswers: true, timeoutMs: 300 });
  const started = Date.now();
  await expect(rig.supervisor.start()).rejects.toThrow();
  expect(Date.now() - started).toBeLessThan(2000);
  expect(rig.events).toEqual(["launch"]);
});

test("Mac: a proxy that exits while the daemon answers is started again, without a second daemon", async () => {
  const rig = macRig();
  await rig.supervisor.start();
  rig.proxies[0].exit(1);
  await settle();
  expect((await rig.supervisor.call("list_windows", {})).text).toBe(
    "proxy2:list_windows",
  );
  expect(rig.events).toEqual(["launch", "proxy", "proxy"]);
});

test("Mac: a daemon that stops is launched again before the next proxy", async () => {
  const rig = macRig();
  await rig.supervisor.start();
  rig.daemonDies();
  await settle();
  expect((await rig.supervisor.call("list_windows", {})).text).toBe(
    "proxy2:list_windows",
  );
  expect(rig.events).toEqual(["launch", "proxy", "launch", "proxy"]);
});

test("Mac stop: the companion's daemon is stopped, the proxy closed, and nothing starts again", async () => {
  const rig = macRig();
  await rig.supervisor.start();
  await rig.supervisor.stop();
  // The proxy exits because the daemon stopped: that exit is no crash.
  await settle();
  expect(rig.events).toEqual(["launch", "proxy", "stop"]);
  // A call during shutdown does not bring the daemon back.
  await expect(rig.supervisor.call("list_windows", {})).rejects.toThrow();
  await rig.supervisor.stop();
  await settle();
  expect(rig.events.filter((e) => e === "launch")).toHaveLength(1);
  expect(rig.events.filter((e) => e.startsWith("proxy"))).toHaveLength(1);
});

test("Mac stop before any start still stops a daemon left on the companion's socket", async () => {
  // --unpair runs without starting the driver; a daemon from an earlier run
  // may still hold the grants.
  const rig = macRig({ answering: true });
  await rig.supervisor.stop();
  expect(rig.events).toEqual(["stop"]);
});

test("Windows: the proxy is the driver itself, started again after it exits, and stop closes it", async () => {
  const proxies: ReturnType<typeof fakeClient>[] = [];
  const supervisor = createDriverSupervisor({
    spawnProxy: () => {
      const p = fakeClient(`driver${proxies.length + 1}`);
      proxies.push(p);
      return Promise.resolve(p.client);
    },
    log: () => {},
  });
  await supervisor.start();
  proxies[0].exit(3);
  await settle();
  expect((await supervisor.call("list_windows", {})).text).toBe(
    "driver2:list_windows",
  );
  await supervisor.stop();
  await settle();
  expect(proxies[1].isClosed()).toBe(true);
  expect(proxies).toHaveLength(2);
});

test("a proxy that fails to start fails the call, and the next call tries again", async () => {
  let attempts = 0;
  const supervisor = createDriverSupervisor({
    spawnProxy: () => {
      attempts++;
      if (attempts === 1) return Promise.reject(new Error("initialize failed"));
      return Promise.resolve(fakeClient("driver").client);
    },
    log: () => {},
  });
  await expect(supervisor.call("list_windows", {})).rejects.toThrow();
  expect((await supervisor.call("list_windows", {})).text).toBe(
    "driver:list_windows",
  );
  expect(attempts).toBe(2);
});

test("Mac stop while the daemon is still starting: the daemon that comes up is stopped, not left running", async () => {
  // The Terminal window closed in the seconds after launch: the socket does
  // not answer yet, so a stop that only looks now would find nothing, and
  // the daemon would come up after the companion is gone, with the grants.
  const rig = macRig({ answerAfterMs: 300 });
  const starting = rig.supervisor.start().catch(() => "rejected");
  for (let i = 0; i < 100 && !rig.events.includes("launch"); i++)
    await Bun.sleep(5);
  expect(rig.events).toEqual(["launch"]);
  expect(rig.isAnswering()).toBe(false);
  await rig.supervisor.stop();
  await starting;
  // Give a daemon that answers late its time, then look.
  await Bun.sleep(400);
  // A stop is sent after the daemon answers (an early one finds nothing).
  const answered = rig.timeline.indexOf("answering");
  expect(answered).toBeGreaterThan(0);
  expect(rig.timeline.lastIndexOf("stop")).toBeGreaterThan(answered);
  expect(rig.isAnswering()).toBe(false);
  // No proxy for a stopping companion.
  expect(rig.events.filter((e) => e.startsWith("proxy"))).toHaveLength(0);
});

// A child that takes a while to exit after close, as a real process does.
function slowClient(exitAfterMs: number) {
  let exited = false;
  let exit!: (code: number | null) => void;
  const done = new Promise<number | null>((resolve) => (exit = resolve));
  const client: DriverClient = {
    call: () => Promise.resolve({ isError: false, text: "ok", images: [] }),
    exited: done.then((code) => {
      exited = true;
      return code;
    }),
    close: () => void setTimeout(() => exit(0), exitAfterMs),
  };
  return { client, hasExited: () => exited };
}

test("stop resolves only once the driver child has exited", async () => {
  // Before an update the companion exits right after stop: a child that
  // has not exited yet can outlive it (Windows does not end children with
  // their parent).
  const child = slowClient(150);
  const supervisor = createDriverSupervisor({
    spawnProxy: () => Promise.resolve(child.client),
    log: () => {},
  });
  await supervisor.start();
  await supervisor.stop();
  expect(child.hasExited()).toBe(true);
});

test("stop while the driver child is still starting closes that child and waits for it", async () => {
  const child = slowClient(100);
  let spawned!: () => void;
  const supervisor = createDriverSupervisor({
    spawnProxy: () =>
      new Promise<DriverClient>((resolve) => {
        spawned = () => resolve(child.client);
      }),
    log: () => {},
  });
  const starting = supervisor.start().catch(() => "rejected");
  await Bun.sleep(10);
  const stopping = supervisor.stop();
  // The child comes up after the stop began.
  setTimeout(() => spawned(), 50);
  await stopping;
  expect(child.hasExited()).toBe(true);
  await starting;
});
