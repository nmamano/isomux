// The Cua Driver child the companion talks to, started again when it stops.
// Windows (and Linux, for tests): `cua-driver mcp` is the driver itself, one
// stdio child. Mac: the driver must run from its signed app (Isomux.app, Cua
// AI's CuaDriver.app renamed) so the member's Accessibility and Screen
// Recording grants apply, so the companion
// starts that app's daemon on a socket of its own (`open -n -g ... serve
// --socket`) and speaks MCP through `cua-driver mcp --socket`, a stdio proxy
// that goes on when the daemon stops. The companion stops its own daemon on
// exit (`cua-driver stop --socket`), never another copy of Cua Driver.
import { join } from "node:path";
import { DRIVER_ENV, DRIVER_MCP_ARGS } from "./driver";
import type { ToolResult } from "./mcp";

// macOS limits a socket path to 104 bytes, the terminating NUL included.
export const MAX_SOCKET_PATH = 103;

export interface DriverClient {
  call(
    name: string,
    args: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<ToolResult>;
  // Resolves when the child exits.
  readonly exited: Promise<number | null>;
  close(): void;
}

export interface DaemonDeps {
  // Mac only: starts the daemon. Absent: the proxy is the driver itself.
  launch?: () => Promise<void>;
  // Mac only: true when a daemon answers on the companion's socket.
  socketAnswers?: () => Promise<boolean>;
  // Spawns the MCP child and runs its initialize.
  spawnProxy(): Promise<DriverClient>;
  // Mac only: asks the companion's own daemon to exit.
  stop?: () => Promise<void>;
  // How long to wait for the socket after a launch, and after a stop of a
  // daemon that is replaced.
  launchTimeoutMs?: number;
  log(line: string): void;
}

export interface DriverSupervisor {
  start(): Promise<void>;
  call(
    name: string,
    args: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<ToolResult>;
  // Stops the child and, on the Mac, the daemon. Safe to call twice.
  stop(): Promise<void>;
}

// The companion's daemon socket under home; throws when the path is too
// long for macOS.
export function socketPath(home: string): string {
  const path = join(home, "driver.sock");
  if (Buffer.byteLength(path) > MAX_SOCKET_PATH)
    throw new Error(
      `The companion's folder path is too long for its driver socket (${path}).`,
    );
  return path;
}

// The command that starts the daemon from the companion's copy of the app:
// a new instance (-n) in the background (-g), with DRIVER_ENV (open passes
// no other environment), on the companion's socket. Cua Driver
// skips every screenshot until macOS has asked once whether its app may
// capture the screen directly; CUA_DRIVER_ALLOW_CAPTURE_CONSENT_ALERT lets
// the first capture show that alert, and macOS keeps the answer.
// CUA_DRIVER_RS_PERMISSIONS_PANEL=0 keeps Cua's own setup window closed (it
// names "Cua Driver", while macOS names the app Isomux); the daemon still
// asks macOS for each missing grant and opens its System Settings pane.
export function macLaunchCommand(app: string, socket: string): string[] {
  return [
    "/usr/bin/open",
    "-n",
    "-g",
    ...Object.entries(DRIVER_ENV).flatMap(([key, value]) => [
      "--env",
      `${key}=${value}`,
    ]),
    "--env",
    "CUA_DRIVER_ALLOW_CAPTURE_CONSENT_ALERT=1",
    "--env",
    "CUA_DRIVER_RS_PERMISSIONS_PANEL=0",
    app,
    "--args",
    "serve",
    "--socket",
    socket,
  ];
}

// The MCP proxy in front of that daemon. CUA_DRIVER_EMBEDDED belongs to the
// proxy only: with it, a proxy whose daemon died starts no daemon of its own
// (that would be /Applications/CuaDriver.app, without DRIVER_ENV). In the
// daemon it would turn off the questions to macOS for its permissions.
export function macProxyCommand(
  exe: string,
  socket: string,
): { cmd: string[]; env: Record<string, string> } {
  return {
    cmd: [exe, ...DRIVER_MCP_ARGS, "--socket", socket],
    env: { ...DRIVER_ENV, CUA_DRIVER_EMBEDDED: "1" },
  };
}

const LAUNCH_TIMEOUT_MS = 10_000;
const POLL_MS = 100;

export function createDriverSupervisor(deps: DaemonDeps): DriverSupervisor {
  const mac = !!deps.launch;
  let client: DriverClient | undefined;
  let starting: Promise<DriverClient> | undefined;
  let stopped = false;
  // Mac: a launch whose daemon has not answered yet. stop() waits for it,
  // so a daemon that comes up while the companion stops is stopped too.
  let launching: Promise<void> | undefined;
  // A child that came up after stop(): start() closes it, and stop() waits
  // for it to exit.
  let lateExit: Promise<unknown> | undefined;

  // Mac: launch the daemon unless the companion's own already answers. True
  // when it launched one.
  async function ensureDaemon(): Promise<boolean> {
    const { launch, socketAnswers } = deps;
    if (!launch || !socketAnswers) return false;
    if (await socketAnswers()) return false;
    if (stopped) throw new Error("the companion is stopping");
    // Polls on while the companion stops: stop() needs to know when the
    // daemon answers.
    const launched = (async () => {
      await launch();
      const deadline = Date.now() + (deps.launchTimeoutMs ?? LAUNCH_TIMEOUT_MS);
      while (!(await socketAnswers())) {
        if (Date.now() >= deadline)
          throw new Error("Cua Driver did not start in time.");
        await Bun.sleep(POLL_MS);
      }
    })();
    launching = launched;
    try {
      await launched;
    } finally {
      if (launching === launched) launching = undefined;
    }
    return true;
  }

  // Mac: stops the daemon on the socket and launches the companion's own one
  // once the socket is free (a second daemon does not start on a used one).
  async function replaceDaemon(): Promise<void> {
    await deps.stop!();
    const deadline = Date.now() + (deps.launchTimeoutMs ?? LAUNCH_TIMEOUT_MS);
    while (await deps.socketAnswers!()) {
      if (Date.now() >= deadline)
        throw new Error("The Cua Driver that was running did not stop.");
      await Bun.sleep(POLL_MS);
    }
    await ensureDaemon();
  }

  async function startProxy(): Promise<DriverClient> {
    const launched = await ensureDaemon();
    if (stopped) throw new Error("the companion is stopping");
    try {
      return await deps.spawnProxy();
    } catch (error) {
      if (!mac || launched || stopped) throw error;
      // A daemon that this start did not launch can be of another driver
      // version (an update that could not stop it), and the proxy refuses
      // that.
      deps.log("Replacing the Cua Driver that was still running.");
    }
    await replaceDaemon();
    if (stopped) throw new Error("the companion is stopping");
    return deps.spawnProxy();
  }

  const start = (): Promise<DriverClient> => {
    if (stopped) return Promise.reject(new Error("the companion is stopping"));
    starting ??= (async () => {
      const c = await startProxy();
      if (stopped) {
        lateExit = c.exited;
        c.close();
        throw new Error("the companion is stopping");
      }
      client = c;
      void c.exited.then((code) => {
        if (client !== c) return;
        client = undefined;
        starting = undefined;
        if (!stopped)
          deps.log(
            `Cua Driver stopped (${String(code)}); it starts again at the next action.`,
          );
      });
      return c;
    })().catch((error: unknown) => {
      starting = undefined;
      throw error;
    });
    return starting;
  };

  // The client for the next call. The Mac's proxy goes on when its daemon is
  // gone, so each call looks at the socket first.
  async function live(): Promise<DriverClient> {
    const c = client;
    if (c && mac && deps.socketAnswers && !(await deps.socketAnswers())) {
      // Calls that come together see the same dead daemon: the first one
      // closes the proxy.
      if (client === c) {
        client = undefined;
        starting = undefined;
        c.close();
        if (!stopped) deps.log("Cua Driver stopped; it starts again.");
      }
    }
    return client ?? start();
  }

  return {
    async start() {
      await start();
    },
    async call(name, args, timeoutMs) {
      return (await live()).call(name, args, timeoutMs);
    },
    async stop() {
      stopped = true;
      const c = client;
      client = undefined;
      const pending = starting;
      starting = undefined;
      if (mac && deps.stop) {
        // A daemon still starting is stopped once it answers (bounded by
        // the launch timeout); an earlier stop would find no socket.
        await launching?.catch(() => undefined);
        try {
          await deps.stop();
        } catch (error) {
          deps.log(`Could not stop Cua Driver: ${(error as Error).message}`);
        }
      }
      // The child exits before stop() resolves: at an update the process
      // exits next, and Windows would leave a child running. A start in
      // flight ends first (a child it brings is closed by start()).
      // McpClient.close kills a child that does not exit in time.
      if (!c) await pending?.catch(() => undefined);
      if (c) {
        c.close();
        await c.exited;
      }
      await lateExit;
    },
  };
}
