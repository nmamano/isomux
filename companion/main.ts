// The Isomux companion: a program on a member's own computer that lets the
// member's agents use its apps, through Cua Driver
// (internal-docs/computer-use.md). Built by server/companion-build.ts for
// Windows (bun-windows-x64) and the Mac (bun-darwin-arm64).
//
// First run: asks for the pairing key from Integrations > Computer Use,
// installs itself in its folder (platform.ts), starts at every sign-in,
// downloads the pinned Cua Driver. Its console window (Terminal on the Mac)
// logs what agents do; closing it stops everything, Cua Driver included.
// `--unpair` forgets the office and every app grant. It updates itself from
// its office (update.ts); `--build` prints the build id the office compiled
// into it.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { homedir, hostname, release } from "node:os";
import { join } from "node:path";
import {
  appId,
  createCore,
  installedIdentity,
  plainLine,
  type Core,
} from "./core";
import { DRIVER_ENV, driverApp, driverPath, ensureDriver } from "./driver";
import {
  createDriverSupervisor,
  macLaunchCommand,
  socketPath,
  type DriverSupervisor,
} from "./driver-daemon";
import { GrantStore, NEVER_LIST, type AppIdentity } from "./grants";
import { createResolver } from "./identity";
import { takeLock } from "./lock";
import { McpClient, type ToolResult } from "./mcp";
import { connect, parsePairingKey, socketUrl } from "./office";
import { companionHome, createPlatform } from "./platform";
import { createPrompt } from "./prompt";
import { CHECK_EVERY_MS, createUpdater, siblingPath } from "./update";
import type { CompanionTarget } from "../shared/computer-protocol";

// The office's builder defines it (server/companion-build.ts); a run from
// source is "dev", which never updates and is never named out of date.
declare const ISOMUX_COMPANION_BUILD: string | undefined;
export const COMPANION_BUILD =
  typeof ISOMUX_COMPANION_BUILD === "string" ? ISOMUX_COMPANION_BUILD : "dev";

const windows = process.platform === "win32";
const mac = process.platform === "darwin";
// A console window that closes when the program ends: keep the last message
// on screen until the member presses Enter.
const holdWindow = windows || mac;
const home = companionHome(process.platform, process.env, homedir());

// The driver once it runs, so every way out can stop it.
let activeDriver: DriverSupervisor | undefined;
const SIGNALS = ["SIGHUP", "SIGINT", "SIGTERM"] as const;
// Before a blocking prompt: prompt() holds the event loop, so a signal
// handler could not run, and the window's close (SIGHUP) must end the
// program as it does by default.
function releaseSignals(): void {
  for (const signal of SIGNALS) process.removeAllListeners(signal);
}
const configPath = join(home, "office.json");
const grantsPath = join(home, "grants.json");
const lockPath = join(home, "companion.pid");
const TARGETS: Partial<Record<NodeJS.Platform, CompanionTarget>> = {
  win32: "windows-x64",
  darwin: "darwin-arm64",
};

const UPDATE_BY_HAND =
  "This companion cannot update itself. Close it, download the companion again in Isomux (Integrations > Computer Use) and run it.";

const stamp = () => new Date().toTimeString().slice(0, 8);
const log = (line: string) => console.log(`${stamp()}  ${plainLine(line)}`);

type Config = { origin: string; credential: string };

function readConfig(): Config | undefined {
  try {
    const raw = JSON.parse(readFileSync(configPath, "utf8")) as Partial<Config>;
    if (
      typeof raw.origin === "string" &&
      typeof raw.credential === "string" &&
      socketUrl(raw.origin)
    )
      return { origin: raw.origin, credential: raw.credential };
  } catch {
    // none yet
  }
  return undefined;
}

function writeConfig(config: Config): void {
  mkdirSync(home, { recursive: true });
  writeFileSync(configPath, JSON.stringify(config), { mode: 0o600 });
}

// Runs cmd and resolves with its exit code. With timeoutMs, a command
// that runs longer is killed and the result is "timeout".
async function run(cmd: string[]): Promise<number>;
async function run(
  cmd: string[],
  timeoutMs: number,
): Promise<number | "timeout">;
async function run(
  cmd: string[],
  timeoutMs?: number,
): Promise<number | "timeout"> {
  const child = Bun.spawn(cmd, {
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
  });
  if (timeoutMs === undefined) return child.exited;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill("SIGKILL");
  }, timeoutMs);
  const code = await child.exited;
  clearTimeout(timer);
  return timedOut ? "timeout" : code;
}

// How long `cua-driver stop` may take before the companion exits anyway.
const DRIVER_STOP_TIMEOUT_MS = 10_000;

// The copy of itself in its folder, and the start at every sign-in.
const platform = createPlatform({
  platform: process.platform,
  home,
  launchAgents: join(homedir(), "Library", "LaunchAgents"),
  execPath: process.execPath,
  run,
});

async function uninstall(): Promise<void> {
  rmSync(configPath, { force: true });
  new GrantStore(grantsPath).clear();
  await platform.uninstall();
}

async function askPairingKey(): Promise<{ origin: string; code: string }> {
  console.log(
    "Isomux companion: lets your Isomux agents use apps on this computer.",
  );
  console.log(
    "In Isomux, open Integrations > Computer Use, select Create pairing key and copy the key.",
  );
  for (;;) {
    const line = prompt("Paste the pairing key here:") ?? "";
    const key = parsePairingKey(line);
    if (key && socketUrl(key.origin)) return key;
    console.log("That is not a pairing key. Copy it again from Isomux.");
  }
}

// True when something listens on the Unix socket at path.
function socketAnswers(path: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ path });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

// The Cua Driver child. Windows: `cua-driver mcp`. Mac: the companion's
// own CuaDriver.app daemon on its own socket, and `cua-driver mcp --socket`
// as the MCP proxy (driver-daemon.ts).
function driverSupervisor(exe: string): DriverSupervisor {
  const spawn = (args: string[]) => () =>
    McpClient.spawn([exe, ...args], { env: DRIVER_ENV, timeoutMs: 60_000 });
  if (!mac) return createDriverSupervisor({ spawnProxy: spawn(["mcp"]), log });
  const socket = socketPath(home);
  return createDriverSupervisor({
    launch: async () => {
      const code = await run(macLaunchCommand(driverApp(home), socket));
      if (code !== 0) throw new Error(`open exited with ${code}`);
    },
    socketAnswers: () => socketAnswers(socket),
    spawnProxy: spawn(["mcp", "--socket", socket]),
    stop: async () => {
      if (!(await socketAnswers(socket))) return;
      const result = await run(
        [exe, "stop", "--socket", socket],
        DRIVER_STOP_TIMEOUT_MS,
      );
      if (result === "timeout")
        throw new Error(
          `cua-driver stop did not finish in ${DRIVER_STOP_TIMEOUT_MS / 1000} s`,
        );
    },
    log,
  });
}

function records(result: ToolResult): Record<string, unknown>[] {
  const list = result.structured?.windows ?? result.structured?.apps;
  return Array.isArray(list) ? (list as Record<string, unknown>[]) : [];
}

async function main(): Promise<void> {
  if (process.argv.includes("--build")) {
    console.log(COMPANION_BUILD);
    return;
  }
  process.title = "Isomux companion";
  if (process.argv.includes("--unpair")) {
    // A Cua Driver daemon of this companion may still run (Mac).
    const exe = driverPath(home);
    if (mac) await driverSupervisor(exe).stop();
    await uninstall();
    console.log("This computer is unpaired. Agents can no longer use it.");
    return;
  }
  if (!(await takeLock(home))) {
    console.log("The Isomux companion is already running on this computer.");
    return;
  }
  // Left from the last update.
  rmSync(siblingPath(platform.installedExe, "old"), { force: true });
  let config = readConfig();
  let auth: { code: string } | { credential: string };
  let origin: string;
  if (config) {
    origin = config.origin;
    auth = { credential: config.credential };
  } else {
    const key = await askPairingKey();
    origin = key.origin;
    auth = { code: key.code };
  }
  console.log(`Office: ${origin}`);
  await platform.install();

  log("Getting Cua Driver ready...");
  const exe = await ensureDriver(home);
  const driver = driverSupervisor(exe);
  activeDriver = driver;
  // Every way out stops the driver. On the Mac its daemon is not the
  // companion's child: closing the Terminal window (SIGHUP) would leave it
  // running with the member's grants.
  let exiting = false;
  const shutdown = async (code: number) => {
    if (exiting) return;
    exiting = true;
    await driver.stop();
    process.exit(code);
  };
  for (const signal of SIGNALS) process.on(signal, () => void shutdown(0));
  await driver.start();
  log("Cua Driver is ready.");
  if (mac) await checkMacPermissions(driver);

  const listWindows = async () =>
    records(await driver.call("list_windows", {})).filter(
      (r): r is { window_id: number; pid: number; app_name?: string } =>
        typeof r.window_id === "number" && typeof r.pid === "number",
    );
  const grants = new GrantStore(grantsPath);
  const installed = async () =>
    records(await driver.call("list_apps", {}))
      .map(installedIdentity)
      .filter((app): app is AppIdentity => app !== null);
  const resolveApp = async (app: string): Promise<AppIdentity | null> =>
    (await installed()).find(
      (found) => appId(found).toLowerCase() === app.toLowerCase(),
    ) ?? null;
  const resolver = createResolver({
    platform: process.platform,
    listWindows,
    listApps: installed,
  });
  const promptPids = new Set<number>();
  const core: Core = createCore({
    platform: process.platform,
    driver,
    resolveWindow: (id) => resolver.resolveWindow(id),
    resolveApp,
    prompt: (() => {
      const ask = createPrompt({
        platform: process.platform,
        pids: promptPids,
      });
      return (agent, app) =>
        ask(agent, {
          ...app,
          name: `${app.name} (${app.aumid ?? app.exeName})`,
        });
    })(),
    grants,
    never: { ...NEVER_LIST, pathPrefixes: [home] },
    ownProcess: (pid) => promptPids.has(pid),
    log,
  });

  // Bound after connect: the updater drains the connection.
  let checkForUpdate = (_outdated = false): void => {};
  let toldOutdated = false;
  const connection = connect(
    socketUrl(origin)!,
    auth,
    (call) => core.handleCall(call),
    {
      companion: COMPANION_BUILD,
      os: `${process.platform} ${release()}`,
      computerName: hostname(),
    },
    {
      paired: (credential) => {
        config = { origin, credential };
        writeConfig(config);
        checkForUpdate();
      },
      ready: () => checkForUpdate(),
      // The office dials back every minute at most; one line is enough.
      outdated: () => {
        if (!toldOutdated)
          log("This companion is out of date for its office. Updating...");
        toldOutdated = true;
        // With only a pairing code, the connection stops and says why.
        if (config) checkForUpdate(true);
      },
      refused: () => {
        rmSync(configPath, { force: true });
        grants.clear();
      },
      log,
    },
  );
  const target = TARGETS[process.platform];
  if (target) {
    const updater = createUpdater({
      origin,
      credential: () => config?.credential,
      build: COMPANION_BUILD,
      target,
      platform: process.platform,
      installedPath: platform.installedExe,
      execPath: process.execPath,
      lockDir: home,
      drain: () => connection.drain(),
      undrain: () => connection.undrain(),
      closeOffice: () => connection.close(),
      // Mac: also stops the daemon, which is not this process's child.
      stopDriver: () => {
        exiting = true;
        return driver.stop();
      },
      spawn: (command) => {
        Bun.spawnSync(command.cmd, {
          env: { ...process.env, ...command.env },
          stdin: "ignore",
          stdout: "ignore",
          stderr: "ignore",
        });
      },
      exit: () => process.exit(0),
      log,
    });
    let toldByHand = false;
    checkForUpdate = (outdated = false) => {
      void updater.check().then((outcome) => {
        if (outdated && outcome === "skipped" && !toldByHand) {
          toldByHand = true;
          log(UPDATE_BY_HAND);
        }
      });
    };
    setInterval(() => checkForUpdate(), CHECK_EVERY_MS);
  }
  log(
    "Agents of this office can ask to use apps here. Close this window to stop.",
  );
  const how = await connection.done;
  exiting = true;
  await driver.stop();
  if (how === "outdated") {
    // Only a pairing code, so no credential to update with. Nothing to
    // unpair.
    log(UPDATE_BY_HAND);
    rmSync(lockPath, { force: true });
    releaseSignals();
    if (holdWindow) prompt("Press Enter to close.");
    process.exit(1);
  }
  if (how === "refused") {
    // As after an unpair: no start at sign-in that would only ask for a
    // pairing key again.
    await uninstall();
    rmSync(lockPath, { force: true });
    releaseSignals();
    if (holdWindow) prompt("Press Enter to close.");
    process.exit(1);
  }
}

// Mac: until the member turns on Accessibility and Screen Recording for Cua
// Driver (its own window walks them through it), the driver refuses every
// action. Say so in the companion's window.
async function checkMacPermissions(driver: DriverSupervisor): Promise<void> {
  try {
    const result = await driver.call("check_permissions", { prompt: false });
    const s = result.structured;
    if (
      !result.isError &&
      s?.accessibility === true &&
      s.screen_recording === true
    )
      return;
  } catch {
    // Same message: the member can check the switches.
  }
  log(
    "Cua Driver needs two switches in System Settings > Privacy & Security: Accessibility and Screen Recording. Its window shows the steps. Agents can use apps here after that.",
  );
}

if (import.meta.main) {
  main().catch(async (error: unknown) => {
    console.error(`The companion stopped: ${(error as Error).message}`);
    await activeDriver?.stop();
    releaseSignals();
    if (holdWindow) prompt("Press Enter to close.");
    process.exit(1);
  });
}
