// The Isomux companion: a program on a member's own computer that lets the
// member's agents use its apps, through Cua Driver
// (internal-docs/computer-use.md). Built with
// `bun build --compile --target=bun-windows-x64 companion/main.ts`.
//
// First run: asks for the pairing key from Integrations > Computer Use,
// installs itself under %LOCALAPPDATA%\Isomux\companion, starts at every
// sign-in, downloads the pinned Cua Driver. Its console window logs what
// agents do; closing it stops everything. `--unpair` forgets the office and
// every app grant. It updates itself from its office (update.ts); `--build`
// prints the build id the office compiled into it.
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, hostname, release } from "node:os";
import { join } from "node:path";
import {
  appId,
  createCore,
  installedIdentity,
  plainLine,
  type Core,
} from "./core";
import { DRIVER_ENV, ensureDriver } from "./driver";
import { GrantStore, NEVER_LIST, type AppIdentity } from "./grants";
import { createResolver } from "./identity";
import { McpClient, type ToolResult } from "./mcp";
import { takeLock } from "./lock";
import { connect, parsePairingKey, socketUrl } from "./office";
import { createPrompt } from "./prompt";
import { CHECK_EVERY_MS, createUpdater, siblingPath } from "./update";
import { REG } from "./windows-system";
import type { CompanionTarget } from "../shared/computer-protocol";

// The office's builder defines it (server/companion-build.ts); a run from
// source is "dev", which never updates and is never named out of date.
declare const ISOMUX_COMPANION_BUILD: string | undefined;
export const COMPANION_BUILD =
  typeof ISOMUX_COMPANION_BUILD === "string" ? ISOMUX_COMPANION_BUILD : "dev";
const EXE_NAME = "isomux-companion.exe";
const RUN_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const RUN_VALUE = "IsomuxCompanion";

const windows = process.platform === "win32";
const home = windows
  ? join(
      process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"),
      "Isomux",
      "companion",
    )
  : join(homedir(), ".local", "share", "isomux-companion");
const configPath = join(home, "office.json");
const grantsPath = join(home, "grants.json");
const lockPath = join(home, "companion.pid");
const installedPath = join(home, EXE_NAME);
const TARGETS: Partial<Record<NodeJS.Platform, CompanionTarget>> = {
  win32: "windows-x64",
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

async function run(cmd: string[]): Promise<number> {
  const child = Bun.spawn(cmd, {
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
  });
  return child.exited;
}

// The compiled exe copies itself to its own folder and starts at every
// sign-in, so nobody runs it again by hand.
async function install(): Promise<void> {
  if (!windows || !process.execPath.toLowerCase().endsWith(".exe")) return;
  if (/[\\/]bun\.exe$/i.test(process.execPath)) return;
  const target = installedPath;
  if (process.execPath.toLowerCase() !== target.toLowerCase()) {
    mkdirSync(home, { recursive: true });
    try {
      copyFileSync(process.execPath, target);
    } catch {
      // The installed copy is running: keep it.
    }
  }
  await run([
    REG(),
    "add",
    RUN_KEY,
    "/v",
    RUN_VALUE,
    "/t",
    "REG_SZ",
    "/d",
    `"${target}"`,
    "/f",
  ]);
}

async function uninstall(): Promise<void> {
  rmSync(configPath, { force: true });
  new GrantStore(grantsPath).clear();
  if (windows) await run([REG(), "delete", RUN_KEY, "/v", RUN_VALUE, "/f"]);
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

// The driver child, started again when it stops.
function driverSupervisor(exe: string) {
  let client: McpClient | undefined;
  let starting: Promise<McpClient> | undefined;
  let stopping = false;
  const start = (): Promise<McpClient> => {
    starting ??= McpClient.spawn([exe, "mcp"], {
      env: DRIVER_ENV,
      timeoutMs: 60_000,
    })
      .then((c) => {
        client = c;
        void c.exited.then((code) => {
          if (stopping) return;
          log(`Cua Driver stopped (${String(code)}); starting it again.`);
          client = undefined;
          starting = undefined;
        });
        return c;
      })
      .catch((error: unknown) => {
        starting = undefined;
        throw error;
      });
    return starting;
  };
  return {
    start,
    // Before this process exits for an update: a child Windows would leave
    // running.
    async stop(): Promise<void> {
      stopping = true;
      const c = client ?? (await starting?.catch(() => undefined));
      if (!c) return;
      c.close();
      await c.exited;
    },
    async call(
      name: string,
      args: Record<string, unknown>,
      timeoutMs?: number,
    ): Promise<ToolResult> {
      const c = client ?? (await start());
      return c.call(name, args, timeoutMs);
    },
  };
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
    await uninstall();
    console.log("This computer is unpaired. Agents can no longer use it.");
    return;
  }
  if (!(await takeLock(home))) {
    console.log("The Isomux companion is already running on this computer.");
    return;
  }
  // Left from the last update.
  rmSync(siblingPath(installedPath, "old"), { force: true });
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
  await install();

  log("Getting Cua Driver ready...");
  const exe = await ensureDriver(home);
  const driver = driverSupervisor(exe);
  await driver.start();
  log("Cua Driver is ready.");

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
      installedPath,
      execPath: process.execPath,
      lockDir: home,
      drain: () => connection.drain(),
      undrain: () => connection.undrain(),
      closeOffice: () => connection.close(),
      stopDriver: () => driver.stop(),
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
  if (how === "outdated") {
    // Only a pairing code, so no credential to update with. Nothing to
    // unpair.
    log(UPDATE_BY_HAND);
    rmSync(lockPath, { force: true });
    if (windows) prompt("Press Enter to close.");
    process.exit(1);
  }
  if (how === "refused") {
    // As after an unpair: no start at sign-in that would only ask for a
    // pairing key again.
    await uninstall();
    rmSync(lockPath, { force: true });
    if (windows) prompt("Press Enter to close.");
    process.exit(1);
  }
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(`The companion stopped: ${(error as Error).message}`);
    if (windows) prompt("Press Enter to close.");
    process.exit(1);
  });
}
