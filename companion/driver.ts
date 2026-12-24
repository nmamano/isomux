// The pinned Cua Driver release: download once, check the SHA256, unpack,
// turn its telemetry and its update check off. The companion runs
// `cua-driver mcp` from there.
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { APP_ICON_PNG_BASE64 } from "./icon";
import { POWERSHELL } from "./windows-system";

// A new pin: run companion/driver-network.live.test.ts on its Linux build,
// which fails on any network call the driver makes.
export const CUA_DRIVER_VERSION = "0.85.0";
const RELEASE = `https://github.com/trycua/cua/releases/download/cua-driver-rs-v${CUA_DRIVER_VERSION}/`;

// One pinned asset per platform the companion runs on. The SHA-256 values
// are the release's SHA256SUMS, checked against the files.
const ASSETS: Partial<
  Record<
    NodeJS.Platform,
    // strip: leading folders to drop when unpacking.
    { file: string; sha256: string; exe: string; strip?: number }
  >
> = {
  win32: {
    file: `cua-driver-rs-${CUA_DRIVER_VERSION}-windows-x86_64-binary.zip`,
    sha256: "6451f99e8b09de726c38bde5b7bf9def1e25d785f370dcdaad3c1452a96bd051",
    exe: "cua-driver.exe",
  },
  // The Mac build holds CuaDriver.app, signed by Cua AI and notarized: the
  // member's Accessibility and Screen Recording grants are its own
  // (com.trycua.driver), so the unsigned companion needs none. The
  // companion renames the bundle (MAC_APP).
  darwin: {
    file: `cua-driver-rs-${CUA_DRIVER_VERSION}-darwin-universal.tar.gz`,
    sha256: "7f262b7e5c14ff78ebc70f8c32c65ba0b220255b5c4ade4a1ca18efc61b27207",
    exe: "Isomux.app/Contents/MacOS/cua-driver",
    strip: 1,
  },
  // For tests and development only.
  linux: {
    file: `cua-driver-rs-${CUA_DRIVER_VERSION}-linux-x86_64-binary.tar.gz`,
    sha256: "7fd27976b23f5986e9471a4536b68afa52cce120eb6eb179e5bfd31e5526e1ac",
    exe: "cua-driver",
  },
};

const HOSTS = new Set([
  "github.com",
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
]);
const MAX_REDIRECTS = 5;
// The Windows zip is about 30 MB, the Mac tarball about 70 MB; anything far
// larger is not the release asset.
const MAX_BYTES = 200 * 1024 * 1024;

// True for a download URL or redirect the companion follows: https on
// github.com or GitHub's release asset hosts only.
export function allowedDownloadUrl(url: string): boolean {
  const u = URL.parse(url);
  return (
    !!u &&
    u.protocol === "https:" &&
    u.port === "" &&
    u.username === "" &&
    u.password === "" &&
    HOSTS.has(u.hostname)
  );
}

// Fetches with every redirect checked here, not inside fetch.
async function download(url: string): Promise<Uint8Array> {
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!allowedDownloadUrl(current))
      throw new Error(`refused to download from ${current}`);
    const res = await fetch(current, { redirect: "manual" });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      if (!location) throw new Error("redirect without a location");
      current = new URL(location, current).href;
      continue;
    }
    if (!res.ok) throw new Error(`download failed: HTTP ${res.status}`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.byteLength > MAX_BYTES) throw new Error("download too large");
    return bytes;
  }
  throw new Error("too many redirects");
}

async function run(cmd: string[], env?: Record<string, string>): Promise<void> {
  const child = Bun.spawn(cmd, {
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
    env: { ...process.env, ...env },
    windowsHide: true,
  });
  if ((await child.exited) !== 0)
    throw new Error(`${cmd[0]} exited with ${child.exitCode}`);
}

// Telemetry and the update check (a GET to GitHub at every start) off, for
// every driver run the companion starts. Both are also off in the driver's
// config (`telemetry disable`, disableDriverUpdateCheck), which a start
// without this env reads: on the Mac, macOS can start the app on its own.
export const DRIVER_ENV = {
  DO_NOT_TRACK: "1",
  CUA_DRIVER_RS_UPDATE_CHECK: "false",
  // The driver ends a session with no call for this long, 300 s by default,
  // and drops its element ids: those of `more` and `find` (core.ts).
  CUA_DRIVER_RS_SESSION_IDLE_TTL_SECS: "3600",
};

// The driver as an MCP server. --legacy-mcp keeps the single tools the
// companion calls; without it, newer drivers serve a packed set.
export const DRIVER_MCP_ARGS = ["mcp", "--legacy-mcp"];

// Sets update_check_enabled false in the driver's config file, where the
// driver reads it: <HOME, else USERPROFILE>/.cua-driver/config.json. Keeps
// the other keys (telemetry_enabled), and replaces the file by a rename, so
// a crash never leaves a cut file. Throws on a file that is not a JSON
// object, and leaves it as it is.
export function disableDriverUpdateCheck(
  env: Record<string, string | undefined> = process.env,
): void {
  const home = env.HOME || env.USERPROFILE;
  if (!home) throw new Error("neither HOME nor USERPROFILE is set");
  const folder = join(home, ".cua-driver");
  const file = join(folder, "config.json");
  let config: Record<string, unknown> = {};
  if (existsSync(file)) {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      throw new Error(`${file} is not a JSON object`);
    config = parsed as Record<string, unknown>;
    if (config.update_check_enabled === false) return;
  }
  config.update_check_enabled = false;
  mkdirSync(folder, { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(temp, JSON.stringify(config, null, 2) + "\n");
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}

// Mac: the release asset's bundle, and the name the companion gives it.
// macOS names an app by its bundle's file name in its permission prompts and
// System Settings lists, so members see Isomux there. Renaming the folder
// keeps Cua AI's signature valid, and the grants follow the signature, not
// the path: they survive companion updates and new driver versions.
const ASSET_MAC_APP = "CuaDriver.app";
const MAC_APP = "Isomux.app";

// Mac: the companion's copy of the driver app, which it starts as a daemon.
export function driverApp(dir: string): string {
  return join(dir, `cua-driver-${CUA_DRIVER_VERSION}`, MAC_APP);
}

// Mac: renames the asset's bundle of an older install in place. Does
// nothing when there is no old bundle or the new one exists (a rename onto
// it would fail).
export function migrateMacDriverApp(dir: string): void {
  const old = join(dir, `cua-driver-${CUA_DRIVER_VERSION}`, ASSET_MAC_APP);
  const app = driverApp(dir);
  if (existsSync(old) && !existsSync(app)) renameSync(old, app);
}

// Mac: the command that sets the Isomux icon on the driver app, as a Finder
// custom icon (an Icon\r file at the bundle root): it lies outside Cua's
// signature, so the grants stay, and System Settings shows it next to
// Isomux. The script text is fixed; the app path and the PNG reach it only
// in the environment. It exits non-zero when macOS refuses the icon.
const MAC_ICON_SCRIPT = `
ObjC.import('Cocoa');
function run() {
  const env = $.NSProcessInfo.processInfo.environment;
  const app = env.objectForKey('ISOMUX_APP');
  const png = env.objectForKey('ISOMUX_ICON');
  if (app.isNil() || png.isNil()) throw new Error('ISOMUX_APP or ISOMUX_ICON is missing');
  const data = $.NSData.alloc.initWithBase64EncodedStringOptions(png, 0);
  const image = $.NSImage.alloc.initWithData(data);
  if (image.isNil()) throw new Error('the icon is not an image');
  const ok = $.NSWorkspace.sharedWorkspace.setIconForFileOptions(image, app, 0);
  if (String(ok) !== 'true') throw new Error('macOS did not set the icon');
}
`;

export function macIconCommand(app: string): {
  cmd: string[];
  env: Record<string, string>;
} {
  return {
    cmd: ["/usr/bin/osascript", "-l", "JavaScript", "-e", MAC_ICON_SCRIPT],
    env: { ISOMUX_APP: app, ISOMUX_ICON: APP_ICON_PNG_BASE64 },
  };
}

// How long the icon command may run before it is killed: the install waits
// for it.
export const ICON_TIMEOUT_MS = 10_000;

// Runs a command with a time limit; rejects on a non-zero exit, or kills the
// command at the limit and rejects.
export async function runIconCommand(
  command: { cmd: string[]; env: Record<string, string> },
  timeoutMs = ICON_TIMEOUT_MS,
): Promise<void> {
  const child = Bun.spawn(command.cmd, {
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
    env: { ...process.env, ...command.env },
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), timeoutMs);
  });
  try {
    const result = await Promise.race([child.exited, limit]);
    if (result === "timeout") {
      child.kill("SIGKILL");
      await child.exited;
      throw new Error(`${command.cmd[0]} did not finish in time`);
    }
    if (result !== 0)
      throw new Error(`${command.cmd[0]} exited with ${result}`);
  } finally {
    clearTimeout(timer);
  }
}

export interface EnsureDriverOptions {
  // Defaults to process.platform.
  platform?: NodeJS.Platform;
  // Mac: runs the icon command; the default runs it with a time limit.
  runIcon?: (command: {
    cmd: string[];
    env: Record<string, string>;
  }) => Promise<void>;
  log?: (line: string) => void;
}

export function driverPath(dir: string, platform = process.platform): string {
  const asset = ASSETS[platform];
  if (!asset) throw new Error(`no Cua Driver build for ${platform}`);
  return join(dir, `cua-driver-${CUA_DRIVER_VERSION}`, asset.exe);
}

// Returns the cua-driver executable path under dir, installing it first when
// it is missing.
export async function ensureDriver(
  dir: string,
  options: EnsureDriverOptions = {},
): Promise<string> {
  const platform = options.platform ?? process.platform;
  const asset = ASSETS[platform];
  if (!asset) throw new Error(`no Cua Driver build for ${platform}`);
  if (platform === "darwin") migrateMacDriverApp(dir);
  const exe = driverPath(dir, platform);
  if (!existsSync(exe)) await installDriver(dir, platform, asset, options);
  // At every start, so an install from before this step gets it too.
  try {
    disableDriverUpdateCheck(process.env);
  } catch (error) {
    options.log?.(
      `Could not save the Cua Driver update check setting: ${(error as Error).message}`,
    );
  }
  return exe;
}

// Windows: removes the folders of other driver versions
// (cua-driver-<n>.<n>.<n>) from dir, after a good install. Best effort: a
// failure is logged. Nothing on a Mac: macOS can show a notice when a program
// changes an app that has run.
export function removeOldDrivers(
  dir: string,
  platform: NodeJS.Platform,
  log?: (line: string) => void,
): void {
  if (platform !== "win32") return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (
      !entry.isDirectory() ||
      !/^cua-driver-\d+\.\d+\.\d+$/.test(entry.name) ||
      entry.name === `cua-driver-${CUA_DRIVER_VERSION}`
    )
      continue;
    try {
      rmSync(join(dir, entry.name), { recursive: true, force: true });
    } catch (error) {
      log?.(`Could not remove ${entry.name}: ${(error as Error).message}`);
    }
  }
}

// Places an unpacked driver: on the Mac renames the asset's bundle to
// MAC_APP, then moves staging into place and turns the driver's telemetry
// off. On the Mac it sets the Isomux icon on the bundle once, here and
// never at a later start: when macOS refuses (App Management), it shows a
// notice at each try. It runs before anything in the bundle runs, which
// may be before macOS guards the bundle (unchecked). Best effort: a failure
// is logged.
export async function finishInstall(
  dir: string,
  staging: string,
  platform: NodeJS.Platform,
  options: Pick<EnsureDriverOptions, "runIcon" | "log"> = {},
): Promise<void> {
  if (platform === "darwin")
    renameSync(join(staging, ASSET_MAC_APP), join(staging, MAC_APP));
  renameSync(staging, join(dir, `cua-driver-${CUA_DRIVER_VERSION}`));
  if (platform === "darwin")
    try {
      await (options.runIcon ?? runIconCommand)(macIconCommand(driverApp(dir)));
    } catch (error) {
      options.log?.(
        `Could not set the Isomux icon on Cua Driver: ${(error as Error).message}`,
      );
    }
  // Before the first start of the driver: on the Mac the daemon starts
  // through `open`, and its first start would report an install.
  await run([driverPath(dir, platform), "telemetry", "disable"], DRIVER_ENV);
  removeOldDrivers(dir, platform, options.log);
}

async function installDriver(
  dir: string,
  platform: NodeJS.Platform,
  asset: { file: string; sha256: string; strip?: number },
  options: Pick<EnsureDriverOptions, "runIcon" | "log">,
): Promise<void> {
  const bytes = await download(RELEASE + asset.file);
  const sha = createHash("sha256").update(bytes).digest("hex");
  if (sha !== asset.sha256)
    throw new Error(
      "the Cua Driver download does not match its pinned SHA-256",
    );
  mkdirSync(dir, { recursive: true });
  const archive = join(dir, asset.file);
  const staging = join(dir, `cua-driver-${CUA_DRIVER_VERSION}.partial`);
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true });
  writeFileSync(archive, bytes);
  try {
    if (platform === "win32")
      await run(
        [
          POWERSHELL(),
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "Expand-Archive -LiteralPath $env:ISOMUX_ARCHIVE -DestinationPath $env:ISOMUX_TARGET -Force",
        ],
        { ISOMUX_ARCHIVE: archive, ISOMUX_TARGET: staging },
      );
    else
      await run([
        "tar",
        "-xzf",
        archive,
        "-C",
        staging,
        ...(asset.strip ? [`--strip-components=${asset.strip}`] : []),
      ]);
    await finishInstall(dir, staging, platform, options);
  } finally {
    rmSync(archive, { force: true });
    rmSync(staging, { recursive: true, force: true });
  }
}
