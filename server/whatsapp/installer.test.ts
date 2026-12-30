// The bridge package download (task d03a61d8): installs from the pinned
// lockfile into the runtime dir once, again when the pin changes, one install
// at a time, and reports a failure as a result, never a throw. A new package
// takes the old one's place only when it is complete. stop() ends a running
// install and waits for it. runInstall is faked; the files are real.

import { afterEach, describe, expect, it } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "fs";
import { createHash } from "crypto";
import { join } from "path";
import { tmpdir } from "os";
import { createBridgeInstaller } from "./installer.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "t-d03a61d8-inst-"));
  dirs.push(root);
  const packageDir = join(root, "bridge");
  const runtimeDir = join(root, "state", "whatsapp", "runtime");
  mkdirSync(packageDir, { recursive: true });
  const f = {
    packageDir,
    runtimeDir,
    stamp: join(runtimeDir, ".lock-sha256"),
    // The package files each install ran on, and what a bridge could load
    // meanwhile.
    calls: [] as { pkg: string; lock: string; live: unknown }[],
    // The signal of each call.
    signals: [] as AbortSignal[],
    exitCode: 0 as number,
    throwIt: false,
    noModules: false,
    gate: null as Promise<void> | null,
    setPackage(pkg: string, lock: string) {
      writeFileSync(join(packageDir, "package.json"), pkg);
      writeFileSync(join(packageDir, "bun.lock"), lock);
    },
    // The installed package: the lock its modules came from, the package files
    // beside them, and the stamp. A module only LOCK-A has stays out of LOCK-B.
    live() {
      const read = (...p: string[]) => {
        const path = join(runtimeDir, ...p);
        return existsSync(path) ? readFileSync(path, "utf8").trim() : null;
      };
      const modules = join(runtimeDir, "node_modules");
      return {
        modules: existsSync(modules) ? readdirSync(modules).sort() : [],
        from: read("node_modules", "baileys", "from"),
        lock: read("bun.lock"),
        stamp: read(".lock-sha256"),
      };
    },
  };
  f.setPackage('{"dependencies":{"baileys":"7.0.0-rc14"}}', "LOCK-A");
  const installer = createBridgeInstaller({
    runtimeDir,
    packageDir,
    runInstall: async (dir, signal) => {
      f.signals.push(signal);
      const lock = readFileSync(join(dir, "bun.lock"), "utf8");
      f.calls.push({
        pkg: readFileSync(join(dir, "package.json"), "utf8"),
        lock,
        live: f.live(),
      });
      // It writes in its folder also when it fails after that.
      for (const name of f.noModules ? [] : ["baileys", `only-${lock}`]) {
        mkdirSync(join(dir, "node_modules", name), { recursive: true });
        writeFileSync(join(dir, "node_modules", name, "from"), lock);
      }
      if (f.gate) await f.gate;
      if (f.throwIt) throw new Error("spawn bun ENOENT");
      return f.exitCode;
    },
  });
  return { f, installer };
}

const installed = (lock: string) => ({
  modules: ["baileys", `only-${lock}`],
  from: lock,
  lock,
  stamp: sha256(lock),
});
const ENTRIES = [".lock-sha256", "bun.lock", "node_modules", "package.json"];

describe("whatsapp bridge installer", () => {
  it("installs once from the copied package files and stamps the lockfile hash", async () => {
    const { f, installer } = fixture();
    expect(await installer.ensure()).toEqual({
      ok: true,
      runtimeDir: f.runtimeDir,
    });
    expect(f.calls).toMatchObject([
      { pkg: '{"dependencies":{"baileys":"7.0.0-rc14"}}', lock: "LOCK-A" },
    ]);
    expect(f.live()).toEqual(installed("LOCK-A"));

    expect(await installer.ensure()).toEqual({
      ok: true,
      runtimeDir: f.runtimeDir,
    });
    expect(f.calls).toHaveLength(1);
  });

  it("a release that changes the pin: the old package stays until the new one is complete, then nothing of it is left", async () => {
    const { f, installer } = fixture();
    await installer.ensure();
    f.setPackage('{"dependencies":{"baileys":"7.0.1"}}', "LOCK-B");
    // A download that a stop of the machine cut off.
    const stale = join(f.runtimeDir, "next", "node_modules", "stale");
    mkdirSync(stale, { recursive: true });

    expect(await installer.ensure()).toEqual({
      ok: true,
      runtimeDir: f.runtimeDir,
    });
    expect(f.calls).toHaveLength(2);
    expect(f.calls[1]).toEqual({
      pkg: '{"dependencies":{"baileys":"7.0.1"}}',
      lock: "LOCK-B",
      live: installed("LOCK-A"),
    });
    expect(f.live()).toEqual(installed("LOCK-B"));
    expect(readdirSync(f.runtimeDir).sort()).toEqual(ENTRIES);
  });

  it("concurrent callers share one install", async () => {
    const { f, installer } = fixture();
    let open!: () => void;
    f.gate = new Promise((r) => (open = r));
    const a = installer.ensure();
    const b = installer.ensure();
    await Bun.sleep(5);
    open();
    expect(await Promise.all([a, b])).toEqual([
      { ok: true, runtimeDir: f.runtimeDir },
      { ok: true, runtimeDir: f.runtimeDir },
    ]);
    expect(f.calls).toHaveLength(1);
  });

  it("a failed or throwing install is a result, leaves no stamp, and the next call tries again", async () => {
    const { f, installer } = fixture();
    f.exitCode = 1;
    expect(await installer.ensure()).toEqual({ ok: false });
    expect(existsSync(f.stamp)).toBe(false);

    f.exitCode = 0;
    f.throwIt = true;
    expect(await installer.ensure()).toEqual({ ok: false });
    expect(existsSync(f.stamp)).toBe(false);

    f.throwIt = false;
    expect((await installer.ensure()).ok).toBe(true);
    expect(f.calls).toHaveLength(3);
  });

  // Task 43fca2c4: with no network at an update, every link was dead.
  it.each(["exits with an error", "throws", "is stopped"])(
    "a download of a new pin that %s keeps the old package",
    async (how) => {
      const { f, installer } = fixture();
      await installer.ensure();
      f.setPackage('{"dependencies":{"baileys":"7.0.1"}}', "LOCK-B");
      if (how === "throws") f.throwIt = true;
      else if (how === "exits with an error") f.exitCode = 1;
      const ensured = installer.ensure();
      if (how === "is stopped") {
        await installer.stop();
        expect((await ensured).ok).toBe(false);
      } else
        expect(await ensured).toEqual({
          ok: false,
          previousDir: f.runtimeDir,
        });
      expect(f.calls).toHaveLength(2);
      expect(f.live()).toEqual(installed("LOCK-A"));
      expect(readdirSync(f.runtimeDir).sort()).toEqual(ENTRIES);
      if (how === "is stopped") return;

      // The next call tries again.
      f.throwIt = false;
      f.exitCode = 0;
      expect((await installer.ensure()).ok).toBe(true);
      expect(f.live()).toEqual(installed("LOCK-B"));
    },
  );

  it("a package with no stamp is not whole: a failed download does not name it, and the next one replaces it", async () => {
    const { f, installer } = fixture();
    await installer.ensure();
    rmSync(f.stamp);
    f.setPackage('{"dependencies":{"baileys":"7.0.1"}}', "LOCK-B");
    f.exitCode = 1;
    expect(await installer.ensure()).toEqual({ ok: false });
    f.exitCode = 0;
    expect((await installer.ensure()).ok).toBe(true);
    expect(f.live()).toEqual(installed("LOCK-B"));
  });

  it("a swap that fails part way never names a package that is not whole, and the next call installs", async () => {
    const { f, installer } = fixture();
    await installer.ensure();
    f.setPackage('{"dependencies":{"baileys":"7.0.1"}}', "LOCK-B");
    // It ends well and leaves no modules to put in place.
    f.noModules = true;
    const res = await installer.ensure();
    expect(res.ok).toBe(false);
    expect("previousDir" in res).toBe(f.live().from !== null);

    f.noModules = false;
    expect((await installer.ensure()).ok).toBe(true);
    expect(f.live()).toEqual(installed("LOCK-B"));
  });

  // Task 9f4b886b: an install that outlives the stop writes into a folder the
  // next boot may be removing.
  it("stop ends the running install and waits until it has ended, also a second stop; it does not count as installed", async () => {
    const { f, installer } = fixture();
    let open!: () => void;
    f.gate = new Promise((r) => (open = r));
    const ensured = installer.ensure();
    expect(f.signals.map((s) => s.aborted)).toEqual([false]);

    const settled: string[] = [];
    const stops = ["first", "second"].map((name) =>
      installer.stop().then(() => settled.push(name)),
    );
    expect(f.signals[0].aborted).toBe(true);
    await Bun.sleep(5);
    expect(settled).toEqual([]);

    // The run was done just before the abort reached it: it answers 0.
    open();
    await Promise.all(stops);
    expect(await ensured).toEqual({ ok: false });
    expect(existsSync(f.stamp)).toBe(false);
  });

  it("after a stop, ensure starts nothing", async () => {
    const { f, installer } = fixture();
    await installer.stop();
    expect(await installer.ensure()).toEqual({ ok: false });
    expect(f.calls).toHaveLength(0);
  });
});
