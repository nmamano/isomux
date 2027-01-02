// The site tests in the state of the site image: the site built, and a version
// in each address that a page names (site-host/version-assets.ts). The "Site
// image" workflow runs it with --in-place and then puts site/ in the image; a
// red run there stops the deploy of isomux.com. CI runs the same steps on a
// copy of the checkout, because they rewrite the tracked pages.
import {
  lstatSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { cp } from "node:fs/promises";
import { constants, tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");

/** The arguments of bun for each step, in order. */
function steps(dir: string): string[][] {
  const api = [...new Bun.Glob("api/_*.test.ts").scanSync(dir)].sort();
  if (api.length === 0) throw new Error(`no api/_*.test.ts in ${dir}`);
  return [
    ["scripts/build-demo.ts"],
    ["scripts/build-docs.ts"],
    ["site-host/version-assets.ts", "site"],
    [
      "test",
      ...[
        "site-host/server.test.ts",
        "site-host/blog.test.ts",
        "site-host/deploy/egress-proxy.test.ts",
        ...api,
      ].map((path) => `./${path}`),
    ],
  ];
}

let stopped: NodeJS.Signals | undefined;
let running: ReturnType<typeof Bun.spawn> | undefined;

/**
 * Copies what git tracks or would add, as it is on disk. Real files: Bun
 * resolves a linked folder, and a test in it would read the checkout's site/.
 */
async function copyCheckout(to: string): Promise<void> {
  const list = Bun.spawnSync(
    ["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    { cwd: ROOT, stderr: "inherit" },
  );
  if (list.exitCode !== 0) throw new Error("git ls-files failed");
  const paths = list.stdout.toString().split("\0").filter(Boolean);
  const next = paths.values();
  const copyRest = async () => {
    for (const path of next) {
      if (stopped) return;
      const from = join(ROOT, path);
      // Deleted on disk, and still in the index.
      if (!lstatSync(from, { throwIfNoEntry: false })) continue;
      await cp(from, join(to, path), {
        recursive: true,
        verbatimSymlinks: true,
      });
    }
  };
  await Promise.all(Array.from({ length: 16 }, copyRest));
  symlinkSync(join(ROOT, "node_modules"), join(to, "node_modules"));
}

/** Runs the steps in `dir` until one fails, and returns its exit code. */
async function runSteps(dir: string): Promise<number> {
  for (const args of steps(dir)) {
    if (stopped) break;
    console.log(`→ bun ${args.join(" ")}`);
    // Not detached: CI ends a stage at its ceiling through its process group.
    running = Bun.spawn([process.execPath, ...args], {
      cwd: dir,
      stdout: "inherit",
      stderr: "inherit",
    });
    const code = await running.exited;
    running = undefined;
    if (code !== 0) return code;
  }
  return 0;
}

async function main(args: string[]): Promise<number> {
  const inPlace = args[0] === "--in-place";
  if (args.length > (inPlace ? 1 : 0)) {
    console.error("usage: bun scripts/site-image-tests.ts [--in-place]");
    return 2;
  }
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
    process.on(signal, () => {
      stopped ??= signal;
      running?.kill("SIGKILL");
    });
  let copy: string | undefined;
  let code: number;
  try {
    if (!inPlace) {
      copy = realpathSync(mkdtempSync(join(tmpdir(), "isomux-site-image-")));
      await copyCheckout(copy);
    }
    code = await runSteps(copy ?? ROOT);
  } finally {
    if (copy) rmSync(copy, { recursive: true, force: true });
  }
  return stopped ? 128 + constants.signals[stopped] : code;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
