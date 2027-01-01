import { describe, expect, it } from "bun:test";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { OPENCODE_CLI_VERSION, resolveOpenCodeBinary } from "./runtime";

const repoRoot = join(import.meta.dir, "../../..");

describe("OpenCode release pin", () => {
  // Nil, 2026-10-23 and 2026-10-25: @opencode/cli exact, with no OpenCode 1
  // package left beside it (task e47be82a). 2.2.5 since 2026-11-03 (task
  // 6dca5910), 2.2.7 since 2026-11-25 (task 3cc9d863), 2.4.4 since
  // 2026-12-03 (task be6635ff), 2.6.6 since 2026-12-21 (task d4f350f0), 2.6.7
  // since 2026-12-31 (task 47c59869).
  it("pins the package exactly, the selected platform package, and every Linux lock entry", async () => {
    const manifest = await Bun.file(join(repoRoot, "package.json")).json();
    expect(OPENCODE_CLI_VERSION).toBe("2.6.7");
    expect(manifest.dependencies["@opencode/cli"]).toBe(OPENCODE_CLI_VERSION);
    expect(
      Object.entries(manifest.dependencies as Record<string, string>).filter(
        ([name, spec]) =>
          name.startsWith("opencode") || spec.includes("opencode-ai"),
      ),
      "no OpenCode 1 package",
    ).toEqual([]);

    const packageRoot = dirname(dirname(resolveOpenCodeBinary()));
    const selectedPackage = await Bun.file(
      join(packageRoot, "package.json"),
    ).json();
    expect(selectedPackage.version).toBe(OPENCODE_CLI_VERSION);

    const lock = await readFile(join(repoRoot, "bun.lock"), "utf8");
    const entries = [
      ...lock.matchAll(
        /^\s*"(@opencode\/cli-linux-[^"]+)": \["[^"]+@([^"]+)", "",[^\n]+"(sha512-[^"]+)"\],$/gm,
      ),
    ];
    // The six Linux builds (gate S10 on 2.1.4, mg-s10-update-pin.json; the
    // same six in every pin since).
    expect(entries.map((entry) => entry[1]).sort()).toEqual([
      "@opencode/cli-linux-arm64",
      "@opencode/cli-linux-arm64-musl",
      "@opencode/cli-linux-x64",
      "@opencode/cli-linux-x64-baseline",
      "@opencode/cli-linux-x64-baseline-musl",
      "@opencode/cli-linux-x64-musl",
    ]);
    for (const [, , version, integrity] of entries) {
      expect(version).toBe(OPENCODE_CLI_VERSION);
      expect(integrity).toStartWith("sha512-");
    }
  });

  // OpenCode's musl packages do not declare their libc, so bun installs them
  // on a glibc host too. bun.lock carries the field by hand (task 3c05673d).
  // On a glibc build it would leave that host with no binary.
  it("marks the musl builds, and only them, as musl in the lockfile", async () => {
    const lock = Bun.JSONC.parse(
      await readFile(join(repoRoot, "bun.lock"), "utf8"),
    ) as { packages: Record<string, [string, string, { libc?: string }]> };
    const builds = Object.entries(lock.packages).filter(([name]) =>
      name.startsWith("@opencode/cli-linux-"),
    );
    expect(builds.length).toBeGreaterThan(0);
    const wrong = builds
      .filter(
        ([name, [, , meta]]) =>
          meta.libc !== (name.endsWith("-musl") ? "musl" : undefined),
      )
      .map(([name]) => name);
    expect(
      wrong,
      'a new @opencode/cli version drops the field: in bun.lock, add "libc": "musl" after "cpu" to each @opencode/cli-linux-*-musl entry, and to no other entry',
    ).toEqual([]);
  });
});
