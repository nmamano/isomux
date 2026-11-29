// The companion binary (companion/main.ts), built per target on first
// download and kept by build id: the hash of its sources and the Bun version
// (internal-docs/computer-use.md). The build id goes into the binary, which
// sends it in its hello and checks it at an update. The cross-compile fetches
// the Bun runtime of the target at this office's own Bun version once; Bun
// keeps it in its install cache.
import { createHash } from "node:crypto";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  existsSync,
} from "node:fs";
import { join, resolve } from "node:path";
import type { CompanionTarget } from "../shared/computer-protocol";

const REPO = resolve(import.meta.dir, "..");
const SOURCES = [
  join(REPO, "companion"),
  join(REPO, "shared", "computer-protocol.ts"),
];
// The file name and Bun target of each companion target.
const TARGETS: Record<CompanionTarget, { file: string; bun: string }> = {
  "windows-x64": { file: "isomux-companion.exe", bun: "bun-windows-x64" },
  "darwin-arm64": { file: "isomux-companion", bun: "bun-darwin-arm64" },
};

// The build id of the companion this office serves, for every target. Read
// at each call: the sources can change on disk while the office runs.
export function companionBuild(): string {
  const hash = createHash("sha256").update(Bun.version);
  const files: string[] = [];
  for (const source of SOURCES) {
    if (source.endsWith(".ts")) files.push(source);
    else
      for (const name of readdirSync(source, { recursive: true }))
        if (
          String(name).endsWith(".ts") &&
          !String(name).includes(".test.") &&
          !String(name).startsWith("test-fixtures")
        )
          files.push(join(source, String(name)));
  }
  for (const f of files.sort())
    hash.update(f.slice(REPO.length)).update(readFileSync(f));
  return hash.digest("hex").slice(0, 16);
}

export type CompanionBinary = { path: string; build: string };

export function companionBuilder(
  stateDir: string,
  // Tests only: runs the bun build command; resolves to its exit code and
  // stderr.
  run: (cmd: string[]) => Promise<{ code: number; stderr: string }> = runBuild,
): (target?: CompanionTarget) => Promise<CompanionBinary | null> {
  const root = join(stateDir, "companion");
  // One build at a time per target; every request during it waits for the
  // same build.
  const building = new Map<CompanionTarget, Promise<CompanionBinary | null>>();
  return (target = "windows-x64") => {
    let pending = building.get(target);
    if (!pending) {
      pending = build(target).finally(() => building.delete(target));
      building.set(target, pending);
    }
    return pending;
  };

  async function build(
    target: CompanionTarget,
  ): Promise<CompanionBinary | null> {
    try {
      const { file, bun } = TARGETS[target];
      const key = companionBuild();
      const targetRoot = join(root, target);
      const dir = join(targetRoot, key);
      const exe = join(dir, file);
      if (existsSync(exe)) return { path: exe, build: key };
      mkdirSync(targetRoot, { recursive: true });
      const partial = join(targetRoot, `${key}.partial`);
      rmSync(partial, { recursive: true, force: true });
      mkdirSync(partial, { recursive: true });
      const { code, stderr } = await run([
        process.execPath,
        "build",
        "--compile",
        `--target=${bun}`,
        "--define",
        `ISOMUX_COMPANION_BUILD=${JSON.stringify(key)}`,
        join(REPO, "companion", "main.ts"),
        "--outfile",
        join(partial, file),
      ]);
      if (code !== 0 || !existsSync(join(partial, file))) {
        console.error(`[companion] build failed: ${stderr.slice(-2000)}`);
        rmSync(partial, { recursive: true, force: true });
        return null;
      }
      rmSync(dir, { recursive: true, force: true });
      renameSync(partial, dir);
      // Older builds of this target are of older sources. Builds from before
      // targets (<state>/companion/<key>) go too.
      for (const name of readdirSync(targetRoot))
        if (name !== key)
          rmSync(join(targetRoot, name), { recursive: true, force: true });
      for (const name of readdirSync(root))
        if (!(name in TARGETS))
          rmSync(join(root, name), { recursive: true, force: true });
      return { path: exe, build: key };
    } catch (error) {
      console.error(`[companion] build failed: ${(error as Error).message}`);
      return null;
    }
  }
}

async function runBuild(
  cmd: string[],
): Promise<{ code: number; stderr: string }> {
  const child = Bun.spawn(cmd, {
    cwd: REPO,
    stdin: "ignore",
    stdout: "ignore",
    stderr: "pipe",
  });
  const stderr = await new Response(child.stderr).text();
  return { code: await child.exited, stderr };
}
