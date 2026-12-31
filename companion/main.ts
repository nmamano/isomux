// The Isomux companion: a program on a member's own computer that lets the
// member's agents use its apps, through Cua Driver
// (internal-docs/computer-use.md). Built by server/companion-build.ts for
// Windows (bun-windows-x64, a GUI program with no console window) and the
// Mac (bun-darwin-arm64).
//
// First run: asks for the pairing key from Integrations > Computer Use,
// installs itself in its folder (platform.ts), starts at every sign-in and
// again after a crash (on Windows through its watchdog, supervise.ts),
// downloads the pinned Cua Driver. It asks in a dialog and lives in the
// notification area (Windows) or the menu bar (Mac) (tray.ts): its menu
// shows the office, the connection and which agent uses which app, opens
// the activity log (every action, one line each), stops all agent use (Cua
// Driver included), and unpairs. Opened from Finder, the Mac program runs in
// Terminal: it starts itself again with no window and exits
// (terminalHandOver). `--unpair` forgets the office and every app grant. It
// updates itself from its office (update.ts); `--build` prints the build id
// the office compiled into it.
import {
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createConnection } from "node:net";
import { homedir, hostname, release } from "node:os";
import { join } from "node:path";
import { appId, installedIdentity } from "./app-list";
import { createCore, promptAppName, plainLine, type Core } from "./core";
import { activityLog, createActivity, oldLogPath } from "./activity";
import {
  DRIVER_ENV,
  DRIVER_MCP_ARGS,
  driverApp,
  driverPath,
  ensureDriver,
  migrateMacDriverApp,
} from "./driver";
import {
  createDriverSupervisor,
  macLaunchCommand,
  macProxyCommand,
  socketPath,
  type DriverSupervisor,
} from "./driver-daemon";
import { removeOrEmpty } from "./files";
import { GrantStore, NEVER_LIST, type AppIdentity } from "./grants";
import { createResolver } from "./identity";
import { endedWithoutStop, releaseLock, takeLock } from "./lock";
import { McpClient, type ToolResult } from "./mcp";
import {
  connect,
  parsePairingKey,
  socketUrl,
  type OfficeConnection,
} from "./office";
import { createPairDialog } from "./pair-dialog";
import { companionHome, createPlatform, terminalHandOver } from "./platform";
import { createPrompt } from "./prompt";
import {
  createShutdown,
  forgetPairing,
  unpairCommand,
  type ShutdownAfter,
} from "./shutdown";
import { createTray, trayStatus, type TrayState } from "./tray";
import {
  childArgs,
  quietStart,
  RESTART_FLAG,
  SUPERVISED_FLAG,
  supervise,
  superviseMode,
} from "./supervise";
import { createUiRunner, showLog, showMessage } from "./ui-runner";
import { CHECK_EVERY_MS, createUpdater, siblingPath } from "./update";
import type { CompanionTarget } from "../shared/computer-protocol";
import { loadDesktop } from "./windows-desktop";

// The office's builder defines it (server/companion-build.ts); a run from
// source is "dev", which never updates and is never named out of date.
declare const ISOMUX_COMPANION_BUILD: string | undefined;
export const COMPANION_BUILD =
  typeof ISOMUX_COMPANION_BUILD === "string" ? ISOMUX_COMPANION_BUILD : "dev";

const windows = process.platform === "win32";
const mac = process.platform === "darwin";
const home = companionHome(process.platform, process.env, homedir());

const SIGNALS = ["SIGHUP", "SIGINT", "SIGTERM"] as const;
const configPath = join(home, "office.json");
const grantsPath = join(home, "grants.json");
const logPath = join(home, "activity.log");
const TARGETS: Partial<Record<NodeJS.Platform, CompanionTarget>> = {
  win32: "windows-x64",
  darwin: "darwin-arm64",
};

const UPDATE_BY_HAND = windows
  ? "This companion cannot update itself. Select its icon in the notification area, then Stop agent use. Then download the companion again in Isomux (Integrations > Computer Use) and run it."
  : mac
    ? "This companion cannot update itself. Select its icon in the menu bar, then Stop agent use. Then download the companion again in Isomux (Integrations > Computer Use) and run it."
    : "This companion cannot update itself. Close it, download the companion again in Isomux (Integrations > Computer Use) and run it.";

// Every window the companion shows starts through this one runner.
const runner = createUiRunner();
// A message box on Windows, an alert on the Mac; elsewhere a console line.
const say = (text: string) =>
  showMessage(text, { platform: process.platform, runner });

// The activity log: the member's record of what agents do (Open activity
// log in the companion's menu).
const writeLog = activityLog(logPath);
// Local time, as the member reads it ("2026-11-29 15:04:05").
const stamp = (at = new Date()) => at.toLocaleString("sv-SE");
const log = (line: string) => {
  const entry = `${stamp()}  ${plainLine(line)}`;
  writeLog(entry);
  console.log(entry);
};

// The last run ended with no stop on purpose (endedWithoutStop): a Windows
// sign-out or shutdown, a power loss, a kill or a crash. Nothing could log
// that end, so the next start does, with the time of the last log line.
// Called before this process writes a line.
function logEndWithoutStop(): void {
  let last: string | undefined;
  try {
    last = stamp(statSync(logPath).mtime);
  } catch {
    // no log yet
  }
  log(
    last
      ? `The companion's last run ended after ${last} (a sign-out, a shutdown or a crash).`
      : "The companion's last run ended with no log line (a sign-out, a shutdown or a crash).",
  );
}

// True once the shutdown began.
let stopping = () => false;

// An error no code catches: logged, then a non-zero exit, so the watchdog or
// launchd starts the companion again. During a shutdown only logged: the
// shutdown goes on to exit 0, and the companion stays stopped.
function crashed(error: unknown): void {
  const text = error instanceof Error ? error.message : String(error);
  if (stopping()) {
    log(`An error while the companion stopped: ${text}`);
    return;
  }
  log(`The companion stopped on an error: ${text}`);
  process.exit(1);
}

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
  env?: Record<string, string>,
): Promise<number | "timeout">;
async function run(
  cmd: string[],
  timeoutMs?: number,
  env?: Record<string, string>,
): Promise<number | "timeout"> {
  const child = Bun.spawn(cmd, {
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
    env: { ...process.env, ...env },
    windowsHide: true,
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
  log,
});

// The running companion passes its own store, so its memory is cleared
// too; `--unpair` has none.
const forget = (grants: GrantStore) =>
  forgetPairing({
    clearGrants: () => grants.clear(),
    removeCredential: () => removeOrEmpty(configPath),
    log,
  });

// True when the saved credential is gone.
async function uninstall(
  grants = new GrantStore(grantsPath),
): Promise<boolean> {
  const forgot = forget(grants);
  try {
    await platform.uninstall();
  } catch (error) {
    log(`Could not remove the start at sign-in: ${(error as Error).message}`);
  }
  return forgot;
}

// Null when the member cancels.
async function askPairingKey(): Promise<{
  origin: string;
  code: string;
} | null> {
  const ask = createPairDialog({ platform: process.platform, runner });
  let error: string | undefined;
  for (;;) {
    const text = await ask(error);
    if (text === null) return null;
    const key = parsePairingKey(text);
    if (key && socketUrl(key.origin)) return key;
    error = "That is not a pairing key. Copy it again from Isomux.";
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
// own Isomux.app daemon on its own socket, and `cua-driver mcp --socket`
// as the MCP proxy (driver-daemon.ts).
function driverSupervisor(exe: string): DriverSupervisor {
  const spawn = (cmd: string[], env: Record<string, string>) => () =>
    McpClient.spawn(cmd, { env, timeoutMs: 60_000 });
  if (!mac)
    return createDriverSupervisor({
      spawnProxy: spawn([exe, ...DRIVER_MCP_ARGS], DRIVER_ENV),
      log,
    });
  const socket = socketPath(home);
  const proxy = macProxyCommand(exe, socket);
  return createDriverSupervisor({
    launch: async () => {
      const code = await run(macLaunchCommand(driverApp(home), socket));
      if (code !== 0) throw new Error(`open exited with ${code}`);
    },
    socketAnswers: () => socketAnswers(socket),
    spawnProxy: spawn(proxy.cmd, proxy.env),
    stop: async () => {
      if (!(await socketAnswers(socket))) return;
      const result = await run(
        [exe, "stop", "--socket", socket],
        DRIVER_STOP_TIMEOUT_MS,
        DRIVER_ENV,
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

// Set once main() can stop in order: a fatal error stops agent use in order
// too.
let stopWith: ((message: string) => Promise<never>) | undefined;

async function main(): Promise<void> {
  if (process.argv.includes("--build")) {
    console.log(COMPANION_BUILD);
    return;
  }
  // Windows: this process is the watchdog. It starts the companion as its
  // child and starts it again after a non-zero exit (supervise.ts). No
  // windowsHide: it would also hide the child's first window, and a GUI
  // program opens no console.
  if (
    superviseMode({
      platform: process.platform,
      argv: process.argv,
      execPath: process.execPath,
    })
  ) {
    // The scheduled task's check: go on only after a run that ended with no
    // stop, on a paired computer. Silent otherwise.
    const ended = endedWithoutStop(home);
    if (process.argv.includes(RESTART_FLAG) && !(ended && readConfig()))
      process.exit(0);
    if (ended) logEndWithoutStop();
    await supervise({
      start: () =>
        Bun.spawn([process.execPath, ...childArgs(process.argv)], {
          stdin: "ignore",
          stdout: "ignore",
          stderr: "ignore",
        }).exited,
      sleep: (ms) => Bun.sleep(ms),
      now: () => Date.now(),
      log,
    });
    process.exit(0);
  }
  // Opened from Finder in Terminal: run again with no window.
  const handOver = terminalHandOver({
    platform: process.platform,
    argv: process.argv,
    isTTY: process.stdin.isTTY === true,
    execPath: process.execPath,
  });
  if (handOver) {
    // Its own process group, so closing the Terminal window does not end it.
    Bun.spawn(handOver, {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
      detached: true,
    }).unref();
    console.log(
      "The Isomux companion now runs in the menu bar. You can close this window.",
    );
    return;
  }
  process.title = "Isomux companion";
  process.on("uncaughtException", crashed);
  process.on("unhandledRejection", crashed);
  if (process.argv.includes("--unpair")) {
    await unpairCommand({
      platform: process.platform,
      takeLock: () => takeLock(home, { log }),
      stopDriver: async () => {
        // A failed rename must not keep the credential: the stop below goes
        // through the socket and only logs its own errors.
        try {
          migrateMacDriverApp(home);
        } catch (error) {
          log(`Could not rename the driver app: ${(error as Error).message}`);
        }
        await driverSupervisor(driverPath(home)).stop();
      },
      uninstall,
      removeLock: () => releaseLock(home, log),
      say,
      log,
    });
    return;
  }
  // The watchdog has logged it already (Windows).
  if (!process.argv.includes(SUPERVISED_FLAG) && endedWithoutStop(home))
    logEndWithoutStop();
  if (!(await takeLock(home, { log }))) {
    // The Run entry's or the scheduled task's start: nothing to tell.
    if (quietStart(process.argv)) return;
    await say(
      windows
        ? "The Isomux companion is already running on this computer. Its icon is in the notification area of the taskbar."
        : mac
          ? "The Isomux companion is already running on this computer. Its icon is in the menu bar."
          : "The Isomux companion is already running on this computer.",
    );
    return;
  }
  // Left from the last update. On Windows the old watchdog may still run
  // from it for a moment, and a running exe cannot be removed: the next
  // start removes it.
  try {
    rmSync(siblingPath(platform.installedExe, "old"), { force: true });
  } catch {
    // still in use
  }
  let config = readConfig();
  let auth: { code: string } | { credential: string };
  let origin: string;
  if (config) {
    origin = config.origin;
    auth = { credential: config.credential };
  } else {
    const key = await askPairingKey();
    if (!key) {
      releaseLock(home, log);
      return;
    }
    origin = key.origin;
    auth = { code: key.code };
    // No grant outlives its pairing. Unpair clears grants.json before it
    // removes the credential, which covers a crash between the two; this
    // clear covers a clear that failed there, and a computer an older
    // build left unpaired with grants.
    new GrantStore(grantsPath).clear();
  }
  log(`Office: ${origin}`);
  await platform.install();

  // Before the shutdown and stopWith: both close it.
  const grants = new GrantStore(grantsPath);

  // Set as they start; shutdown stops what has started.
  const live: {
    connection?: OfficeConnection;
    driver?: DriverSupervisor;
  } = {};
  // Stop agent use (shutdown.ts). tellOffice: first ask the office to
  // forget this computer (the menu's Unpair); here, so a Stop during the
  // wait still unpairs.
  const sd = createShutdown({
    unpairOffice: async () =>
      (await live.connection?.unpair().catch(() => false)) ?? false,
    closeOffice: () => live.connection?.close(),
    stopDriver: async () => {
      await live.driver?.stop().catch(() => {});
    },
    closeTray: () => tray.close(),
    closeWindows: () => runner.killAll(),
    closeGrants: () => grants.close(),
    uninstall: () => uninstall(grants),
    removeLock: () => releaseLock(home, log),
    say,
    log,
    exit: () => process.exit(0),
  });
  stopping = () => sd.started();
  const shutdown = (after?: ShutdownAfter) => sd.shutdown(after);
  // The start goes on after each await only when no shutdown began: the
  // shutdown stopped only what had started then (formal/companion F8). The
  // driver's start also rejects once its supervisor stopped
  // (driver-daemon.ts), which the model's DriverUp relies on; this check
  // covers the awaits around it.
  const goOn = async (): Promise<void> => {
    if (sd.started()) await sd.shutdown();
  };

  stopWith = (message) => shutdown({ message });
  // Every way out stops the driver. On the Mac, a signal (launchd's SIGTERM
  // at logout, a SIGHUP from a Terminal run) would otherwise leave its
  // daemon running with the member's grants.
  for (const signal of SIGNALS) process.on(signal, () => void shutdown());

  const state: TrayState = { origin, connection: "connecting", activity: [] };
  const activity = createActivity();
  let shown = "";
  const refresh = () => {
    state.activity = activity.current();
    const status = trayStatus(state);
    const key = JSON.stringify(status);
    if (key === shown) return;
    shown = key;
    tray.update(status);
  };
  // Windows and the Mac: the member's stop control; the companion does not
  // run without it. Elsewhere it does nothing (Ctrl+C in the console stops).
  const tray = createTray({
    platform: process.platform,
    runner,
    onCommand: (command) => {
      if (command === "stop") {
        log("Agent use stopped from the companion's menu.");
        void shutdown();
      } else if (command === "unpair") {
        log("Unpair selected in the companion's menu.");
        void shutdown({ unpair: true, tellOffice: true });
      } else
        showLog({
          platform: process.platform,
          runner,
          path: logPath,
          oldPath: oldLogPath(logPath),
        });
    },
    onFailed: () => {
      log("The companion's icon could not start.");
      void shutdown({
        message: mac
          ? "The companion stopped because its icon in the menu bar could not start. Without the icon you could not stop agent use. Run the companion again."
          : "The companion stopped because its icon in the notification area could not start. Without the icon you could not stop agent use. Run the companion again.",
      });
    },
  });
  refresh();
  // An agent that stops acting leaves the menu after ACTIVE_MS.
  setInterval(refresh, 30_000);

  log("Getting Cua Driver ready...");
  const exe = await ensureDriver(home, { log });
  await goOn();
  const ready = driverSupervisor(exe);
  live.driver = ready;
  await ready.start();
  await goOn();
  log("Cua Driver is ready.");
  if (mac) {
    await checkMacPermissions(
      ready,
      () => sd.started(),
      (text) => tray.balloon(text),
    );
    await goOn();
  }

  // With a pid (Mac popups, identity.ts): that pid's on-screen windows on
  // every layer, within timeoutMs.
  const listWindows = async (pid?: number, timeoutMs?: number) =>
    records(
      await ready.call(
        "list_windows",
        pid === undefined ? {} : { pid, on_screen_only: true },
        timeoutMs,
      ),
    ).filter(
      (
        r,
      ): r is {
        window_id: number;
        pid: number;
        app_name?: string;
        layer?: number;
        is_on_screen?: boolean;
      } => typeof r.window_id === "number" && typeof r.pid === "number",
    );
  const installed = async () =>
    records(await ready.call("list_apps", {}))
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
  const core: Core = createCore({
    platform: process.platform,
    driver: ready,
    resolveWindow: (id) => resolver.resolveWindow(id),
    ...(resolver.raiseWindow
      ? { raiseWindow: (id: number) => resolver.raiseWindow!(id) }
      : {}),
    ...(process.platform === "win32" ? { desktop: loadDesktop() } : {}),
    resolveApp,
    prompt: (() => {
      const ask = createPrompt({ platform: process.platform, runner });
      return (agent, app, signal) =>
        ask(agent, { ...app, name: promptAppName(app) }, signal);
    })(),
    grants,
    never: { ...NEVER_LIST, pathPrefixes: [home] },
    // Every window the companion shows (prompt, dialogs, tray, log window).
    ownProcess: (pid) => runner.owns(pid),
    log,
    used: (agent, app) => {
      activity.used(agent, app);
      refresh();
    },
    // The prompt's card in the member's Inbox (bound after connect).
    promptOpened: (frame) => connection.sendPrompt(frame),
    promptClosed: (frame) => connection.sendPrompt(frame),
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
        // Windows 11 can keep a new icon in the hidden part of the
        // notification area, and a Mac menu bar is easy to miss: say once
        // where it is.
        tray.balloon(
          mac
            ? "The Isomux companion is in the menu bar. Select its icon to see what agents do, or to stop them."
            : "The Isomux companion is in the notification area. Select its icon to see what agents do, or to stop them.",
        );
        checkForUpdate();
      },
      ready: () => checkForUpdate(),
      promptAnswer: (id, answer) => core.answerPrompt(id, answer),
      openPrompts: () => core.openPrompts(),
      // The office dials back every minute at most; one line is enough.
      outdated: () => {
        if (!toldOutdated)
          log("This companion is out of date for its office. Updating...");
        toldOutdated = true;
        // With only a pairing code, the connection stops and says why.
        if (config) checkForUpdate(true);
      },
      refused: () => void forget(grants),
      status: (s) => {
        state.connection = s;
        refresh();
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
      stopDriver: () => ready.stop(),
      closeTray: () => tray.close(),
      launchAgentPlist: platform.launchAgentPlist,
      stopped: () => sd.started(),
      spawn: (command) => {
        const options = {
          env: { ...process.env, ...command.env },
          stdin: "ignore",
          stdout: "ignore",
          stderr: "ignore",
          // No console window for the PowerShell that starts the new version.
          windowsHide: true,
        } as const;
        // Mac: the restart script, in its own process group, and no wait:
        // it runs on after this one exits.
        if (command.detached)
          Bun.spawn(command.cmd, { ...options, detached: true }).unref();
        else Bun.spawnSync(command.cmd, options);
      },
      // The icon goes first (a killed helper leaves a ghost icon); the lock
      // stays for the hand-over to the new version.
      exit: () => void shutdown({ keepLock: true }),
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
  live.connection = connection;
  log("Agents of this office can ask to use apps here.");
  const how = await connection.done;
  if (how === "outdated") {
    // Only a pairing code, so no credential to update with. Nothing to
    // unpair.
    log(UPDATE_BY_HAND);
    await shutdown({ message: UPDATE_BY_HAND });
  }
  if (how === "refused")
    // As after an unpair: no start at sign-in that would only ask for a
    // pairing key again.
    await shutdown({
      unpair: true,
      message:
        "The office refused this computer, so agents can no longer use it. To pair it again, run the companion again.",
    });
}

// Mac: until the member turns on Accessibility and Screen Recording for Cua
// Driver (its own window walks them through it), the driver refuses every
// action. Say so in a notification and the log.
async function checkMacPermissions(
  driver: DriverSupervisor,
  // A shutdown began: the driver is stopping, so the check proves nothing.
  stopped: () => boolean,
  notify: (text: string) => void,
): Promise<void> {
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
  if (stopped()) return;
  const text =
    "Turn on Isomux in System Settings > Privacy & Security, under Accessibility and then Screen Recording. Agents can use apps here after that.";
  log(text);
  notify(text);
}

if (import.meta.main) {
  main().catch(async (error: unknown) => {
    const message = `The companion stopped: ${(error as Error).message}`;
    log(message);
    if (stopWith) await stopWith(message);
    try {
      await say(message);
    } catch (sayError) {
      log(`Could not show a message: ${(sayError as Error).message}`);
    }
    // Told: exit 0, as every stop the companion makes (shutdown), which
    // frees the lock: a lock left behind reads as a run that ended with no
    // stop, and the scheduled task would start it again.
    releaseLock(home, log);
    process.exit(0);
  });
}
