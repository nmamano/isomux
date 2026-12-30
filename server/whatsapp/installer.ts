// Downloads the bridge package (server/whatsapp/bridge/package.json, pinned by
// its own bun.lock) into STATE_ROOT/whatsapp/runtime/ on the first link, so an
// office that never links WhatsApp never gets it. runtime/.lock-sha256 holds
// the hash of the bun.lock it was installed from; a release that changes the
// pin makes ensure() install again, in runtime/next/, and the package in place
// goes only when the new one is complete: with no network the links go on with
// it. One install at a time: concurrent calls share it.

import { createHash } from "crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "fs";
import { join } from "path";

// previousDir: the package of an earlier release, still installed after the
// download of the new one failed. It serves the existing links only.
export type InstallResult =
  { ok: true; runtimeDir: string } | { ok: false; previousDir?: string };

export interface BridgeInstaller {
  ensure(): Promise<InstallResult>;
  // Ends a running install and resolves once it has ended. From then on
  // ensure() answers { ok: false } and starts nothing.
  stop(): Promise<void>;
}

export interface BridgeInstallerDeps {
  // STATE_ROOT/whatsapp/runtime
  runtimeDir: string;
  // server/whatsapp/bridge (package.json + bun.lock)
  packageDir: string;
  // Runs `bun install --frozen-lockfile --ignore-scripts` in dir after the
  // package files are copied there; resolves to its exit code. The signal
  // aborts at stop(): the run ends early, and resolves only once nothing
  // writes in dir any more.
  runInstall(dir: string, signal: AbortSignal): Promise<number>;
}

const STAMP = ".lock-sha256";
const PACKAGE_FILES = ["package.json", "bun.lock"];

export function createBridgeInstaller(
  deps: BridgeInstallerDeps,
): BridgeInstaller {
  const { runtimeDir, packageDir } = deps;
  const stampPath = join(runtimeDir, STAMP);
  let inFlight: Promise<InstallResult> | null = null;
  const stopping = new AbortController();

  const nextDir = join(runtimeDir, "next");
  const modules = join(runtimeDir, "node_modules");

  function copyPackageFiles(dir: string): void {
    for (const name of PACKAGE_FILES)
      copyFileSync(join(packageDir, name), join(dir, name));
  }

  async function download(): Promise<boolean> {
    // A download that a stop of the machine cut off.
    rmSync(nextDir, { recursive: true, force: true });
    mkdirSync(nextDir, { recursive: true, mode: 0o700 });
    copyPackageFiles(nextDir);
    const code = await deps.runInstall(nextDir, stopping.signal);
    return code === 0 && !stopping.signal.aborted;
  }

  // The stamp goes first and comes last: a package that a stop left half
  // changed is not installed.
  function putInPlace(want: string): void {
    rmSync(stampPath, { force: true });
    if (existsSync(modules)) renameSync(modules, join(nextDir, "old"));
    renameSync(join(nextDir, "node_modules"), modules);
    copyPackageFiles(runtimeDir);
    writeFileSync(stampPath, want + "\n", { mode: 0o600 });
  }

  async function install(): Promise<InstallResult> {
    try {
      const want = createHash("sha256")
        .update(readFileSync(join(packageDir, "bun.lock")))
        .digest("hex");
      if (
        existsSync(stampPath) &&
        readFileSync(stampPath, "utf8").trim() === want
      )
        return { ok: true, runtimeDir };
      if (await download()) {
        putInPlace(want);
        return { ok: true, runtimeDir };
      }
    } catch {
      // The package before, below.
    } finally {
      try {
        rmSync(nextDir, { recursive: true, force: true });
      } catch {
        // The next download removes it.
      }
    }
    return existsSync(stampPath) && !stopping.signal.aborted
      ? { ok: false, previousDir: runtimeDir }
      : { ok: false };
  }

  return {
    ensure() {
      if (stopping.signal.aborted) return Promise.resolve({ ok: false });
      inFlight ??= install().finally(() => {
        inFlight = null;
      });
      return inFlight;
    },
    async stop() {
      stopping.abort();
      await inFlight;
    },
  };
}
