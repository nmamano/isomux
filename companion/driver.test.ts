// The pinned Cua Driver download: only GitHub hosts, only the pinned bytes.
import { test, expect, afterAll, spyOn } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import {
  CUA_DRIVER_VERSION,
  allowedDownloadUrl,
  driverApp,
  driverPath,
  ensureDriver,
  macDriverIconSet,
  macIconCommand,
  migrateMacDriverApp,
  runIconCommand,
} from "./driver";
import { APP_ICON_PNG_BASE64 } from "./icon";

const dir = mkdtempSync(join(tmpdir(), "companion-driver-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test.each([
  ["https://github.com/trycua/cua/releases/download/x/a.zip", true],
  [
    "https://objects.githubusercontent.com/github-production-release-asset/1",
    true,
  ],
  [
    "https://release-assets.githubusercontent.com/github-production-release-asset/1",
    true,
  ],
  ["http://github.com/trycua/cua/releases/download/x/a.zip", false],
  ["https://github.com.evil.example/a.zip", false],
  ["https://evilgithub.com/a.zip", false],
  ["https://github.com@evil.example/a.zip", false],
  ["https://evil.example/?u=https://github.com/a.zip", false],
  ["https://raw.githubusercontent.com/trycua/cua/main/a.zip", false],
  ["https://github.com:8443/a.zip", false],
  ["file:///C:/a.zip", false],
  ["not a url", false],
])("download url %p allowed: %p", (url, allowed) => {
  expect(allowedDownloadUrl(url)).toBe(allowed);
});

function fakeFetch(answer: (url: string) => Response) {
  const urls: string[] = [];
  const redirects: unknown[] = [];
  const spy = spyOn(globalThis, "fetch").mockImplementation(((
    input: RequestInfo | URL,
    init?: RequestInit,
  ) => {
    const url = input instanceof Request ? input.url : String(input);
    urls.push(url);
    // A followed redirect happens inside fetch, out of the companion's check.
    redirects.push(input instanceof Request ? input.redirect : init?.redirect);
    return Promise.resolve(answer(url));
  }) as typeof fetch);
  return { urls, redirects, restore: () => spy.mockRestore() };
}

test("bytes that do not match the pinned SHA-256 are not installed", async () => {
  const target = mkdtempSync(join(dir, "sha-"));
  const f = fakeFetch(
    () => new Response(new Uint8Array([0x50, 0x4b, 3, 4, 1, 2, 3])),
  );
  try {
    await expect(ensureDriver(target)).rejects.toThrow();
    expect(f.urls.length).toBeGreaterThan(0);
    expect(f.urls.every(allowedDownloadUrl)).toBe(true);
  } finally {
    f.restore();
  }
  expect(
    readdirSync(target, { recursive: true }).filter((p) =>
      String(p).endsWith(".exe"),
    ),
  ).toHaveLength(0);
});

test("redirects are checked by the companion: GitHub hosts are followed, others are not", async () => {
  const target = mkdtempSync(join(dir, "redirect-"));
  const asset =
    "https://objects.githubusercontent.com/github-production-release-asset/1";
  const f = fakeFetch((url) =>
    url.startsWith("https://evil.example")
      ? new Response("evil")
      : url === asset
        ? new Response(null, {
            status: 302,
            headers: { Location: "https://evil.example/cua.zip" },
          })
        : new Response(null, { status: 302, headers: { Location: asset } }),
  );
  try {
    await expect(ensureDriver(target)).rejects.toThrow();
    expect(f.urls).toContain(asset);
    expect(f.urls.some((u) => u.startsWith("https://evil.example"))).toBe(
      false,
    );
    expect(f.redirects.every((r) => r === "manual")).toBe(true);
  } finally {
    f.restore();
  }
});

// The bundle name of the Mac release asset, as an install before task
// b22fc09a kept it. macOS shows the bundle's file name in its permission
// prompts and lists.
function oldMacInstall(home: string): { app: string; exe: string } {
  const app = join(home, `cua-driver-${CUA_DRIVER_VERSION}`, "CuaDriver.app");
  const exe = join(app, "Contents", "MacOS", "cua-driver");
  mkdirSync(dirname(exe), { recursive: true });
  writeFileSync(exe, "old driver");
  return { app, exe };
}

test("Mac: an install with the asset's CuaDriver.app is renamed in place to the companion's bundle, so the grants stay", () => {
  const home = mkdtempSync(join(dir, "migrate-"));
  const old = oldMacInstall(home);
  expect(existsSync(driverPath(home, "darwin"))).toBe(false);
  expect(driverApp(home)).not.toBe(old.app);

  migrateMacDriverApp(home);
  const exe = driverPath(home, "darwin");
  expect(readFileSync(exe, "utf8")).toBe("old driver");
  expect(exe.startsWith(driverApp(home) + "/")).toBe(true);
  expect(existsSync(old.app)).toBe(false);

  // Each start calls it again: nothing changes, nothing throws.
  migrateMacDriverApp(home);
  expect(readFileSync(exe, "utf8")).toBe("old driver");
  expect(existsSync(old.app)).toBe(false);
});

test("Mac: no install, or both bundles present, is left as it is without an error", () => {
  const empty = mkdtempSync(join(dir, "migrate-none-"));
  migrateMacDriverApp(empty);
  expect(readdirSync(empty)).toHaveLength(0);
  migrateMacDriverApp(join(empty, "missing"));
  expect(existsSync(join(empty, "missing"))).toBe(false);

  // A rename onto a non-empty folder fails: the check keeps the start alive.
  const both = mkdtempSync(join(dir, "migrate-both-"));
  const old = oldMacInstall(both);
  const exe = driverPath(both, "darwin");
  mkdirSync(dirname(exe), { recursive: true });
  writeFileSync(exe, "new driver");
  migrateMacDriverApp(both);
  expect(readFileSync(exe, "utf8")).toBe("new driver");
  expect(readFileSync(old.exe, "utf8")).toBe("old driver");
});

test("Mac: the companion's app icon is the bytes of ui/icons/icon-512.png", () => {
  const png = readFileSync(
    join(import.meta.dir, "..", "ui", "icons", "icon-512.png"),
  );
  expect(Buffer.from(APP_ICON_PNG_BASE64, "base64").equals(png)).toBe(true);
});

test("Mac: the icon command is a fixed JXA script; the app path and the PNG reach it only in its environment", () => {
  const app = `/Users/m/Library/Application Support/It's "$HOME" \`id\`/Isomux.app`;
  const { cmd, env } = macIconCommand(app);
  expect(cmd[0]).toBe("/usr/bin/osascript");
  expect(cmd.slice(1, 3)).toEqual(["-l", "JavaScript"]);
  expect(env.ISOMUX_APP).toBe(app);
  expect(env.ISOMUX_ICON).toBe(APP_ICON_PNG_BASE64);
  // The script reads the two names it is given.
  const script = cmd.join("\n");
  expect(script).toContain("ISOMUX_APP");
  expect(script).toContain("ISOMUX_ICON");
  // Nothing of the path or the PNG is in the script text.
  expect(script).not.toContain("It's");
  expect(script).not.toContain(APP_ICON_PNG_BASE64.slice(0, 64));
  expect(macIconCommand("/elsewhere/Isomux.app").cmd).toEqual(cmd);
});

test("Mac: the driver app has an icon only when its Icon\\r file exists", () => {
  const app = join(mkdtempSync(join(dir, "iconset-")), "Isomux.app");
  mkdirSync(app, { recursive: true });
  expect(macDriverIconSet(app)).toBe(false);
  writeFileSync(join(app, "Icon\r"), "");
  expect(macDriverIconSet(app)).toBe(true);
});

// A Mac install as ensureDriver finds it at a start: the executable exists,
// so nothing is downloaded. fetch fails, so a wrong path cannot reach GitHub.
function iconRun(fail = false) {
  const runs: { cmd: string[]; env: Record<string, string> }[] = [];
  const logs: string[] = [];
  return {
    runs,
    logs,
    options: {
      platform: "darwin" as const,
      runIcon: (command: { cmd: string[]; env: Record<string, string> }) => {
        runs.push(command);
        return fail
          ? Promise.reject(new Error("osascript failed"))
          : Promise.resolve();
      },
      log: (line: string) => void logs.push(line),
    },
  };
}

function noFetch() {
  return spyOn(globalThis, "fetch").mockImplementation((() =>
    Promise.reject(
      new Error("no network in this test"),
    )) as unknown as typeof fetch);
}

test("Mac: a start sets the Isomux icon on the companion's bundle, also right after the rename of an older install", async () => {
  const spy = noFetch();
  try {
    const home = mkdtempSync(join(dir, "icon-old-"));
    const old = oldMacInstall(home);
    const r = iconRun();
    expect(await ensureDriver(home, r.options)).toBe(
      driverPath(home, "darwin"),
    );
    expect(existsSync(old.app)).toBe(false);
    expect(r.runs).toEqual([macIconCommand(driverApp(home))]);
    expect(r.logs).toHaveLength(0);
  } finally {
    spy.mockRestore();
  }
});

test("Mac: a start does not set the icon again when the bundle has one", async () => {
  const spy = noFetch();
  try {
    const home = mkdtempSync(join(dir, "icon-set-"));
    const exe = driverPath(home, "darwin");
    mkdirSync(dirname(exe), { recursive: true });
    writeFileSync(exe, "driver");
    writeFileSync(join(driverApp(home), "Icon\r"), "");
    const r = iconRun();
    expect(await ensureDriver(home, r.options)).toBe(exe);
    expect(r.runs).toHaveLength(0);
  } finally {
    spy.mockRestore();
  }
});

test("Mac: a failed icon command is logged and the driver still starts", async () => {
  const spy = noFetch();
  try {
    const home = mkdtempSync(join(dir, "icon-fail-"));
    const exe = driverPath(home, "darwin");
    mkdirSync(dirname(exe), { recursive: true });
    writeFileSync(exe, "driver");
    const r = iconRun(true);
    expect(await ensureDriver(home, r.options)).toBe(exe);
    expect(r.runs).toHaveLength(1);
    expect(r.logs).toHaveLength(1);
  } finally {
    spy.mockRestore();
  }
});

test("other platforms never run the icon command", async () => {
  const spy = noFetch();
  try {
    const home = mkdtempSync(join(dir, "icon-linux-"));
    const exe = driverPath(home, "linux");
    mkdirSync(dirname(exe), { recursive: true });
    writeFileSync(exe, "driver");
    const r = iconRun();
    expect(await ensureDriver(home, { ...r.options, platform: "linux" })).toBe(
      exe,
    );
    expect(r.runs).toHaveLength(0);
  } finally {
    spy.mockRestore();
  }
});

test("the icon runner gives the command its environment and rejects a non-zero exit", async () => {
  await runIconCommand({
    cmd: ["/bin/sh", "-c", '[ "$ISOMUX_APP" = "a b" ]'],
    env: { ISOMUX_APP: "a b" },
  });
  await expect(
    runIconCommand({ cmd: ["/bin/sh", "-c", "exit 3"], env: {} }),
  ).rejects.toThrow();
});

test("the icon runner kills a command that hangs past its limit", async () => {
  const pidFile = join(mkdtempSync(join(dir, "icon-hang-")), "pid");
  const started = Date.now();
  await expect(
    runIconCommand(
      {
        cmd: ["/bin/sh", "-c", 'echo $$ > "$PID_FILE"; exec sleep 30'],
        env: { PID_FILE: pidFile },
      },
      300,
    ),
  ).rejects.toThrow();
  expect(Date.now() - started).toBeLessThan(3000);
  const pid = Number(readFileSync(pidFile, "utf8"));
  expect(pid).toBeGreaterThan(0);
  expect(() => process.kill(pid, 0)).toThrow();
});
