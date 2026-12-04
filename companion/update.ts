// The companion updates itself from its own office, for every target
// (internal-docs/computer-use.md): at connect, on an "outdated" frame and once
// a day it asks COMPANION_UPDATE_PATH for a newer build, checks that the new
// binary runs and reports the build the office named, finishes the calls in
// flight, swaps the installed file, and starts the new binary (on the Mac,
// through launchd).
import {
  closeSync,
  chmodSync,
  openSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs";
import { extname } from "node:path";
import {
  COMPANION_UPDATE_PATH,
  type CompanionTarget,
} from "../shared/computer-protocol";
import { writeHandover } from "./lock";
import { socketUrl } from "./office";
import { LAUNCH_AGENT_LABEL } from "./platform";
import { POWERSHELL } from "./windows-system";

// A larger download is refused.
export const UPDATE_MAX_BYTES = 512 * 1024 * 1024;
// How long `<new binary> --build` may take.
export const BUILD_CHECK_MS = 10_000;
// No new attempt this long after a failed one.
export const RETRY_AFTER_FAILURE_MS = 60 * 60_000;
export const CHECK_EVERY_MS = 24 * 60 * 60_000;

export type UpdateOutcome =
  // The office serves this build.
  | "current"
  // The new binary is installed and started; this process exits.
  | "restarting"
  | "failed"
  // Not an installed release build (a dev run, or not the installed binary),
  // or no credential yet.
  | "skipped"
  // A failed attempt was less than RETRY_AFTER_FAILURE_MS ago.
  | "backoff"
  // Another check runs.
  | "busy";

export interface UpdaterOptions {
  // The office origin from the saved config: the only source of the URL.
  origin: string;
  credential(): string | undefined;
  // This binary's build id ("dev" when run from source).
  build: string;
  target: CompanionTarget;
  platform: NodeJS.Platform;
  // The installed binary, and the running one: an update runs only when
  // they are the same file.
  installedPath: string;
  execPath: string;
  // The folder of the lock and hand-over files.
  lockDir: string;
  // Answers new calls with "companion_updating" and resolves when no call is
  // in flight; undrain takes calls again after a failed swap.
  drain(): Promise<void>;
  undrain(): void;
  // Leaves the office socket.
  closeOffice(): void;
  // Stops the Cua Driver child, so it does not outlive this process.
  stopDriver(): Promise<void>;
  // Closes the icon and handles every pick its helper printed (tray.ts
  // close), so a Stop or Unpair picked during the update is not lost.
  closeTray(): Promise<void>;
  // Mac: the LaunchAgent plist (Platform.launchAgentPlist).
  launchAgentPlist?: string;
  // True once the companion stops for another reason (Stop agent use,
  // Unpair, a signal): the update then starts nothing.
  stopped?(): boolean;
  // Starts the new binary (restartCommand).
  spawn(command: RestartCommand): void;
  exit(): void;
  log(line: string): void;
  // Tests only.
  fetch?: typeof fetch;
  runBuild?(path: string, timeoutMs: number): Promise<string | null>;
  now?(): number;
  maxBytes?: number;
}

export interface RestartCommand {
  cmd: string[];
  env?: Record<string, string>;
  // Start it in its own process group and do not wait for it (Mac).
  detached?: boolean;
}

// The update URL of an office origin: https, or http on loopback (socketUrl's
// rule), with the fixed path. Undefined for anything else.
export function updateUrl(
  origin: string,
  target: CompanionTarget,
): string | undefined {
  if (!socketUrl(origin)) return undefined;
  return `${new URL(origin).origin}${COMPANION_UPDATE_PATH}?target=${target}`;
}

// The env variable that carries the installed path to PowerShell, so the
// path is data, never script text.
const EXE_ENV = "ISOMUX_COMPANION_EXE";

// Mac: what the restart script needs to start the companion through
// launchd.
export interface LaunchAgentRestart {
  plist: string;
  // This companion's pid: the script waits until it exits.
  pid: number;
  uid: number;
  // /bin/launchctl; tests only give another.
  launchctl?: string;
}

// The Mac restart script. Arguments: $1 the old companion's pid, $2 the
// uid, $3 the LaunchAgent plist, $4 the installed binary, $5 launchctl;
// data never goes into the script text. It waits until the old companion
// exits (at most 30 s; the new one's takeLock waits for it too), then has
// launchd start the companion: kickstart of the loaded job, else bootstrap
// of the plist (no job loaded, as in the first session after the install),
// else the binary itself, as before launchd started it.
const MAC_RESTART_SCRIPT = `i=0
while kill -0 "$1" 2>/dev/null && [ "$i" -lt 150 ]; do sleep 0.2; i=$((i+1)); done
"$5" kickstart "gui/$2/${LAUNCH_AGENT_LABEL}" || "$5" bootstrap "gui/$2" "$3" || exec "$4"
`;

// How a platform starts the installed binary on its own: Start-Process on
// Windows (a GUI program, it opens no window but its icon); on the Mac the
// restart script in its own process group, so launchd does not end it with
// the old LaunchAgent job. Undefined elsewhere, and on a Mac with no
// launchAgent.
export function restartCommand(
  platform: NodeJS.Platform,
  installedPath: string,
  launchAgent?: LaunchAgentRestart,
): RestartCommand | undefined {
  if (platform === "win32")
    return {
      cmd: [
        POWERSHELL(),
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        `Start-Process -FilePath $env:${EXE_ENV}`,
      ],
      env: { [EXE_ENV]: installedPath },
    };
  if (platform === "darwin") {
    if (!launchAgent) return undefined;
    return {
      cmd: [
        "/bin/sh",
        "-c",
        MAC_RESTART_SCRIPT,
        "sh",
        String(launchAgent.pid),
        String(launchAgent.uid),
        launchAgent.plist,
        installedPath,
        launchAgent.launchctl ?? "/bin/launchctl",
      ],
      detached: true,
    };
  }
  return undefined;
}

// A file next to the installed binary: isomux-companion.<tag>.exe on
// Windows, isomux-companion.<tag> elsewhere.
export function siblingPath(installedPath: string, tag: string): string {
  const ext = extname(installedPath);
  const stem = ext ? installedPath.slice(0, -ext.length) : installedPath;
  return `${stem}.${tag}${ext}`;
}

// Puts `fresh` in the place of the installed binary. The running binary is
// renamed aside first (Windows can rename a running exe, not overwrite it).
// On failure the installed binary is back in place and the error is thrown.
export function swapInstalled(installedPath: string, fresh: string): void {
  const aside = siblingPath(installedPath, "old");
  rmSync(aside, { force: true });
  renameSync(installedPath, aside);
  try {
    renameSync(fresh, installedPath);
  } catch (error) {
    renameSync(aside, installedPath);
    throw error;
  }
}

// An ETag the office sends: "<build>".
function etagBuild(etag: string | null): string | undefined {
  return /^"([A-Za-z0-9_.-]{1,64})"$/.exec(etag ?? "")?.[1];
}

// Streams a response body to `path`, at most maxBytes; throws above it.
async function download(
  res: Response,
  path: string,
  maxBytes: number,
): Promise<void> {
  if (Number(res.headers.get("content-length") ?? 0) > maxBytes)
    throw new Error("the download is too large");
  const reader = res.body?.getReader();
  if (!reader) throw new Error("the download is empty");
  const fd = openSync(path, "w", 0o700);
  try {
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        void reader.cancel();
        throw new Error("the download is too large");
      }
      writeSync(fd, value);
    }
    if (total === 0) throw new Error("the download is empty");
  } finally {
    closeSync(fd);
  }
}

// Runs `<path> --build` and returns its output; null when it fails or takes
// longer than timeoutMs.
async function runBuild(
  path: string,
  timeoutMs: number,
): Promise<string | null> {
  try {
    const child = Bun.spawn([path, "--build"], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
    });
    const timer = setTimeout(() => child.kill(), timeoutMs);
    const [out, code] = await Promise.all([
      new Response(child.stdout).text(),
      child.exited,
    ]);
    clearTimeout(timer);
    return code === 0 ? out : null;
  } catch {
    return null;
  }
}

export function createUpdater(options: UpdaterOptions): {
  check(): Promise<UpdateOutcome>;
} {
  const o = options;
  const now = () => (o.now ? o.now() : Date.now());
  let running = false;
  let failedAt: number | undefined;
  const same =
    o.platform === "win32"
      ? o.execPath.toLowerCase() === o.installedPath.toLowerCase()
      : o.execPath === o.installedPath;

  async function attempt(
    url: string,
    credential: string,
    restart: RestartCommand,
  ): Promise<"current" | "restarting" | "failed"> {
    let res: Response;
    try {
      res = await (o.fetch ?? fetch)(url, {
        headers: {
          Authorization: `Bearer ${credential}`,
          "If-None-Match": `"${o.build}"`,
        },
        redirect: "error",
      });
    } catch (error) {
      o.log(`Could not check for an update: ${(error as Error).message}`);
      return "failed";
    }
    if (res.status === 304) return "current";
    const build = etagBuild(res.headers.get("etag"));
    if (res.status !== 200 || !build || build === o.build) {
      void res.body?.cancel();
      o.log("No update arrived from the office.");
      return "failed";
    }
    o.log("Downloading an update...");
    const fresh = siblingPath(o.installedPath, "new");
    try {
      await download(res, fresh, o.maxBytes ?? UPDATE_MAX_BYTES);
      if (o.platform !== "win32") chmodSync(fresh, 0o755);
    } catch (error) {
      rmSync(fresh, { force: true });
      o.log(`The update did not download: ${(error as Error).message}`);
      return "failed";
    }
    const printed = await (o.runBuild ?? runBuild)(fresh, BUILD_CHECK_MS);
    if (printed?.trim() !== build) {
      rmSync(fresh, { force: true });
      o.log("The downloaded update did not pass its check.");
      return "failed";
    }
    o.log("Installing the update. The companion restarts in a moment.");
    await o.drain();
    try {
      swapInstalled(o.installedPath, fresh);
    } catch (error) {
      try {
        rmSync(fresh, { force: true });
      } catch {
        // the folder may refuse it too
      }
      o.log(`The update did not install: ${(error as Error).message}`);
      o.undrain();
      return "failed";
    }
    // From here this process ends whatever happens: it has no office and
    // no driver, and soon no icon, so a companion left running could be
    // neither stopped nor started again.
    try {
      o.closeOffice();
      try {
        await o.stopDriver();
      } catch (error) {
        // Logged and passed, as in the shutdown.
        o.log(`Could not stop Cua Driver: ${(error as Error).message}`);
      }
      // Before the decision: a Stop or Unpair picked until the icon is gone
      // is handled first, and none can come while the new version starts
      // (on Windows spawnSync blocks this process).
      await o.closeTray();
      // The member stopped the companion meanwhile: no new version starts.
      if (o.stopped?.()) {
        o.log("The update is installed. It runs at the next start.");
        return "restarting";
      }
      writeHandover(o.lockDir, process.pid);
      o.log("Starting the new version.");
      try {
        o.spawn(restart);
      } catch (error) {
        o.log(
          `The update is installed, but the new version did not start (${(error as Error).message}). Start the companion again, or it starts at your next sign-in.`,
        );
      }
      return "restarting";
    } finally {
      o.exit();
    }
  }

  return {
    async check() {
      if (o.build === "dev" || !same) return "skipped";
      const credential = o.credential();
      const url = updateUrl(o.origin, o.target);
      const restart = restartCommand(
        o.platform,
        o.installedPath,
        o.launchAgentPlist
          ? {
              plist: o.launchAgentPlist,
              pid: process.pid,
              uid: process.getuid?.() ?? 0,
            }
          : undefined,
      );
      if (!credential || !url || !restart) return "skipped";
      if (running) return "busy";
      if (failedAt !== undefined && now() - failedAt < RETRY_AFTER_FAILURE_MS)
        return "backoff";
      running = true;
      try {
        const outcome = await attempt(url, credential, restart);
        failedAt = outcome === "failed" ? now() : undefined;
        return outcome;
      } catch (error) {
        o.log(`The update failed: ${(error as Error).message}`);
        failedAt = now();
        return "failed";
      } finally {
        running = false;
      }
    },
  };
}
