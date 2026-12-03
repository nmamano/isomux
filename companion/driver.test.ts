// The pinned Cua Driver download: only GitHub hosts, only the pinned bytes.
import { test, expect, afterAll, spyOn } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { allowedDownloadUrl, ensureDriver } from "./driver";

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
