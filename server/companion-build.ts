// The Windows companion exe (companion/main.ts), built on first download and
// kept by source hash and Bun version (internal-docs/computer-use.md). The
// cross-compile fetches the Windows Bun runtime of this office's own Bun
// version once; Bun keeps it in its install cache.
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

const REPO = resolve(import.meta.dir, "..");
const SOURCES = [
  join(REPO, "companion"),
  join(REPO, "shared", "computer-protocol.ts"),
];
const EXE = "isomux-companion.exe";

function sourceHash(): string {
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

export function companionBuilder(
  stateDir: string,
): () => Promise<string | null> {
  const root = join(stateDir, "companion");
  // One build at a time; every request during it waits for the same build.
  let building: Promise<string | null> | undefined;
  return () => {
    building ??= build().finally(() => {
      building = undefined;
    });
    return building;
  };

  async function build(): Promise<string | null> {
    try {
      const key = sourceHash();
      const dir = join(root, key);
      const exe = join(dir, EXE);
      if (existsSync(exe)) return exe;
      mkdirSync(root, { recursive: true });
      const partial = join(root, `${key}.partial`);
      rmSync(partial, { recursive: true, force: true });
      mkdirSync(partial, { recursive: true });
      const child = Bun.spawn(
        [
          process.execPath,
          "build",
          "--compile",
          "--target=bun-windows-x64",
          join(REPO, "companion", "main.ts"),
          "--outfile",
          join(partial, EXE),
        ],
        { cwd: REPO, stdin: "ignore", stdout: "ignore", stderr: "pipe" },
      );
      const stderr = await new Response(child.stderr).text();
      if ((await child.exited) !== 0 || !existsSync(join(partial, EXE))) {
        console.error(`[companion] build failed: ${stderr.slice(-2000)}`);
        rmSync(partial, { recursive: true, force: true });
        return null;
      }
      rmSync(dir, { recursive: true, force: true });
      renameSync(partial, dir);
      // Older builds are of older sources.
      for (const name of readdirSync(root))
        if (name !== key)
          rmSync(join(root, name), { recursive: true, force: true });
      return exe;
    } catch (error) {
      console.error(`[companion] build failed: ${(error as Error).message}`);
      return null;
    }
  }
}
