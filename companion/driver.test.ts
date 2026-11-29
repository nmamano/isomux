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
  migrateMacDriverApp,
} from "./driver";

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
