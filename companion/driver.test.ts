// The pinned Cua Driver download: only GitHub hosts, only the pinned bytes.
import { test, expect, afterAll, spyOn } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import {
  CUA_DRIVER_VERSION,
  DRIVER_ENV,
  allowedDownloadUrl,
  disableDriverUpdateCheck,
  driverApp,
  driverPath,
  ensureDriver,
  finishInstall,
  macIconCommand,
  migrateMacDriverApp,
  removeOldDrivers,
  runIconCommand,
} from "./driver";
import { APP_ICON_PNG_BASE64 } from "./icon";

const dir = mkdtempSync(join(tmpdir(), "companion-driver-"));
// A start writes the driver's config under HOME: keep it out of the real
// home.
const realHome = process.env.HOME;
const startHome = join(dir, "start-home");
process.env.HOME = startHome;
afterAll(() => {
  process.env.HOME = realHome;
  rmSync(dir, { recursive: true, force: true });
});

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

// The icon runs at install only. A start that finds an install never runs
// it: a write into a bundle macOS already guards shows the "prevented from
// modifying apps" notice, and a retry at every start shows it every time.
function iconRun(fail = false) {
  const runs: { cmd: string[]; env: Record<string, string> }[] = [];
  const logs: string[] = [];
  return {
    runs,
    logs,
    runIcon: (command: { cmd: string[]; env: Record<string, string> }) => {
      runs.push(command);
      return fail
        ? Promise.reject(new Error("osascript failed"))
        : Promise.resolve();
    },
    log: (line: string) => void logs.push(line),
  };
}

function noFetch() {
  return spyOn(globalThis, "fetch").mockImplementation((() =>
    Promise.reject(
      new Error("no network in this test"),
    )) as unknown as typeof fetch);
}

test.each([
  ["the companion's bundle", "new"],
  ["an older install's bundle, renamed at this start", "old"],
])(
  "Mac: a start that finds %s never runs the icon command, also when the bundle has no icon",
  async (_name, layout) => {
    const spy = noFetch();
    try {
      const home = mkdtempSync(join(dir, `start-${layout}-`));
      const exe = driverPath(home, "darwin");
      if (layout === "old") oldMacInstall(home);
      else {
        mkdirSync(dirname(exe), { recursive: true });
        writeFileSync(exe, "driver");
      }
      expect(existsSync(join(driverApp(home), "Icon\r"))).toBe(false);
      const r = iconRun();
      expect(
        await ensureDriver(home, {
          platform: "darwin",
          runIcon: r.runIcon,
          log: r.log,
        }),
      ).toBe(exe);
      expect(existsSync(exe)).toBe(true);
      expect(r.runs).toHaveLength(0);
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  },
);

// An unpacked release as installDriver leaves it in staging. The driver is a
// script that appends its arguments and DO_NOT_TRACK to a record, so a test
// sees whether and when it ran.
function stagedRelease(
  home: string,
  platform: NodeJS.Platform,
): { staging: string; record: string } {
  const staging = join(home, "staging");
  const record = join(home, "driver-runs");
  const rel =
    platform === "darwin"
      ? "CuaDriver.app/Contents/MacOS/cua-driver"
      : platform === "win32"
        ? "cua-driver.exe"
        : "cua-driver";
  const exe = join(staging, rel);
  mkdirSync(dirname(exe), { recursive: true });
  writeFileSync(exe, `#!/bin/sh\necho "$DO_NOT_TRACK $*" >> '${record}'\n`, {
    mode: 0o755,
  });
  return { staging, record };
}

test("Mac install: the icon is set once on the bundle in place, before anything in it runs; then telemetry is turned off", async () => {
  const home = mkdtempSync(join(dir, "install-mac-"));
  const { staging, record } = stagedRelease(home, "darwin");
  const exe = driverPath(home, "darwin");
  const atIcon: { exeInPlace: boolean; driverRan: boolean }[] = [];
  const r = iconRun();
  await finishInstall(home, staging, "darwin", {
    runIcon: (command) => {
      atIcon.push({
        exeInPlace: existsSync(exe),
        driverRan: existsSync(record),
      });
      return r.runIcon(command);
    },
    log: r.log,
  });
  expect(r.runs).toEqual([macIconCommand(driverApp(home))]);
  expect(atIcon).toEqual([{ exeInPlace: true, driverRan: false }]);
  expect(readFileSync(record, "utf8")).toBe("1 telemetry disable\n");
  expect(existsSync(staging)).toBe(false);
  expect(
    existsSync(join(home, `cua-driver-${CUA_DRIVER_VERSION}`, "CuaDriver.app")),
  ).toBe(false);
  expect(r.logs).toHaveLength(0);
});

test("Mac install: a refused icon is logged once with its cause, and the install goes on", async () => {
  const home = mkdtempSync(join(dir, "install-mac-fail-"));
  const { staging, record } = stagedRelease(home, "darwin");
  const r = iconRun(true);
  await finishInstall(home, staging, "darwin", {
    runIcon: r.runIcon,
    log: r.log,
  });
  expect(r.runs).toHaveLength(1);
  expect(r.logs).toHaveLength(1);
  expect(r.logs[0]).toContain("osascript failed");
  expect(readFileSync(record, "utf8")).toBe("1 telemetry disable\n");
  expect(existsSync(driverPath(home, "darwin"))).toBe(true);
});

test.each(["linux", "win32"] as const)(
  "%s install: no icon command; the driver is placed and telemetry is turned off",
  async (platform) => {
    const home = mkdtempSync(join(dir, `install-${platform}-`));
    const { staging, record } = stagedRelease(home, platform);
    const r = iconRun();
    await finishInstall(home, staging, platform, {
      runIcon: r.runIcon,
      log: r.log,
    });
    expect(r.runs).toHaveLength(0);
    expect(existsSync(driverPath(home, platform))).toBe(true);
    expect(readFileSync(record, "utf8")).toBe("1 telemetry disable\n");
  },
);

// An update leaves the driver of the version before it: about 87 MB.
function driverFolders(home: string): string[] {
  const names = [
    `cua-driver-${CUA_DRIVER_VERSION}`,
    "cua-driver-0.1.0",
    "cua-driver-0.12.3",
    // None of these is the folder of another version.
    "cua-driver-0.1.0.partial",
    "cua-driver-0.1",
    "my-cua-driver-0.1.0",
    "cua-driver-notes",
  ];
  for (const name of names) {
    mkdirSync(join(home, name));
    writeFileSync(join(home, name, "file"), "x");
  }
  // A file with such a name is not one either.
  writeFileSync(join(home, "cua-driver-0.2.0"), "x");
  return [...names, "cua-driver-0.2.0"].sort();
}
const OLD_DRIVERS = ["cua-driver-0.1.0", "cua-driver-0.12.3"];

test.each(["win32", "darwin"] as const)(
  "%s: a good install removes the folders of other driver versions on Windows only, and nothing else",
  async (platform) => {
    const home = mkdtempSync(join(dir, `old-${platform}-`));
    const all = driverFolders(home);
    // The install puts this version's folder there.
    rmSync(join(home, `cua-driver-${CUA_DRIVER_VERSION}`), { recursive: true });
    const { staging } = stagedRelease(home, platform);
    const r = iconRun();
    await finishInstall(home, staging, platform, r);
    expect(existsSync(driverPath(home, platform))).toBe(true);
    expect(
      readdirSync(home)
        .filter((name) => name !== "driver-runs")
        .sort(),
    ).toEqual(
      platform === "win32" ? all.filter((n) => !OLD_DRIVERS.includes(n)) : all,
    );
    expect(r.logs).toEqual([]);
  },
);

test("an install that fails keeps the driver of the version before it", async () => {
  const home = mkdtempSync(join(dir, "old-kept-"));
  driverFolders(home);
  rmSync(join(home, `cua-driver-${CUA_DRIVER_VERSION}`), { recursive: true });
  const { staging } = stagedRelease(home, "win32");
  writeFileSync(join(staging, "cua-driver.exe"), "#!/bin/sh\nexit 3\n");
  await expect(finishInstall(home, staging, "win32")).rejects.toThrow();
  for (const name of OLD_DRIVERS)
    expect(existsSync(join(home, name))).toBe(true);
});

test("an old driver that cannot be removed is logged, and the others still go", () => {
  const home = mkdtempSync(join(dir, "old-locked-"));
  driverFolders(home);
  const locked = join(home, OLD_DRIVERS[0]!);
  const logs: string[] = [];
  chmodSync(locked, 0o500);
  try {
    removeOldDrivers(home, "win32", (line) => void logs.push(line));
  } finally {
    chmodSync(locked, 0o700);
  }
  expect(existsSync(locked)).toBe(true);
  expect(existsSync(join(home, OLD_DRIVERS[1]!))).toBe(false);
  expect(logs).toHaveLength(1);
  expect(logs[0]).toContain(OLD_DRIVERS[0]!);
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

// The update check (a GET to GitHub at every `mcp` and `serve` start) is
// off: in the env of each driver run, and in the config the driver reads
// when macOS starts it with no env. The live proof is
// driver-network.live.test.ts.
test("the env of each driver run turns off telemetry and the update check", () => {
  expect(DRIVER_ENV).toMatchObject({
    DO_NOT_TRACK: "1",
    CUA_DRIVER_RS_UPDATE_CHECK: "false",
  });
});

function configIn(home: string): string {
  return join(home, ".cua-driver", "config.json");
}

test("the update check is turned off in a new config, folder included", () => {
  const home = mkdtempSync(join(dir, "cfg-new-"));
  disableDriverUpdateCheck({ HOME: home });
  expect(JSON.parse(readFileSync(configIn(home), "utf8"))).toEqual({
    update_check_enabled: false,
  });
});

test("the config keeps its other keys, and is replaced by a rename, never cut in place", () => {
  const home = mkdtempSync(join(dir, "cfg-keep-"));
  const file = configIn(home);
  mkdirSync(dirname(file), { recursive: true });
  // telemetry_enabled is what `telemetry disable` wrote at the install.
  writeFileSync(
    file,
    JSON.stringify({
      telemetry_enabled: false,
      update_check_enabled: true,
      other: { a: 1 },
    }),
  );
  const before = statSync(file).ino;
  disableDriverUpdateCheck({ HOME: home });
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
    telemetry_enabled: false,
    update_check_enabled: false,
    other: { a: 1 },
  });
  // A crash during an in-place write would leave a cut file without
  // telemetry_enabled; a rename leaves the old file or the new one.
  expect(statSync(file).ino).not.toBe(before);
  expect(readdirSync(dirname(file))).toEqual(["config.json"]);
});

test("a config with the update check already off is not written", () => {
  const home = mkdtempSync(join(dir, "cfg-off-"));
  const file = configIn(home);
  mkdirSync(dirname(file), { recursive: true });
  const bytes = '{"update_check_enabled": false, "telemetry_enabled": false}';
  writeFileSync(file, bytes);
  const before = statSync(file).ino;
  disableDriverUpdateCheck({ HOME: home });
  expect(statSync(file).ino).toBe(before);
  expect(readFileSync(file, "utf8")).toBe(bytes);
});

test.each(["[1]", "null", '"text"', "{not json"])(
  "a config that is not a JSON object (%s) is left as it is, with an error",
  (bytes) => {
    const home = mkdtempSync(join(dir, "cfg-bad-"));
    const file = configIn(home);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, bytes);
    expect(() => disableDriverUpdateCheck({ HOME: home })).toThrow();
    expect(readFileSync(file, "utf8")).toBe(bytes);
    expect(readdirSync(dirname(file))).toEqual(["config.json"]);
  },
);

test("the config is under HOME, else USERPROFILE, as the driver reads it", () => {
  const home = mkdtempSync(join(dir, "cfg-home-"));
  const profile = mkdtempSync(join(dir, "cfg-profile-"));
  disableDriverUpdateCheck({ HOME: home, USERPROFILE: profile });
  expect(existsSync(configIn(home))).toBe(true);
  expect(existsSync(configIn(profile))).toBe(false);
  disableDriverUpdateCheck({ USERPROFILE: profile });
  expect(existsSync(configIn(profile))).toBe(true);
});

test("a start with the driver installed turns the update check off in the config; a config it cannot write is logged and the start goes on", async () => {
  const spy = noFetch();
  try {
    const home = mkdtempSync(join(dir, "start-cfg-"));
    const exe = driverPath(home, "linux");
    mkdirSync(dirname(exe), { recursive: true });
    writeFileSync(exe, "driver");
    rmSync(startHome, { recursive: true, force: true });
    expect(await ensureDriver(home, { platform: "linux" })).toBe(exe);
    expect(JSON.parse(readFileSync(configIn(startHome), "utf8"))).toMatchObject(
      { update_check_enabled: false },
    );

    writeFileSync(configIn(startHome), "[]");
    const logs: string[] = [];
    expect(
      await ensureDriver(home, {
        platform: "linux",
        log: (line) => logs.push(line),
      }),
    ).toBe(exe);
    expect(logs).toHaveLength(1);
    expect(readFileSync(configIn(startHome), "utf8")).toBe("[]");
    expect(spy).not.toHaveBeenCalled();
  } finally {
    spy.mockRestore();
  }
});
