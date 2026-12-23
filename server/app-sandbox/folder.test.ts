// Which folder may go into a sandbox, and what in it stays out. The walk runs
// on real folders: links, sockets and FIFOs are what it is about.

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  FOLDER_LIMITS,
  scanAppFolder,
  staticFolderRefusal,
  type FolderLimits,
} from "./folder.ts";

let root = "";
let outside = "";
const servers: Server[] = [];

beforeEach(() => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "isomux-scan-")));
  root = join(dir, "app");
  outside = join(dir, "out");
  mkdirSync(root);
  mkdirSync(outside);
  writeFileSync(join(root, "server.ts"), "");
});
afterEach(async () => {
  for (const server of servers.splice(0))
    await new Promise((done) => server.close(done));
  rmSync(dirname(root), { recursive: true, force: true });
});

const file = (rel: string, base = root) => {
  mkdirSync(dirname(join(base, rel)), { recursive: true });
  writeFileSync(join(base, rel), "x");
};
const socket = async (rel: string, base = root) => {
  mkdirSync(dirname(join(base, rel)), { recursive: true });
  const server = createServer();
  servers.push(server);
  await new Promise<void>((done) => server.listen(join(base, rel), done));
};
const scan = (limits: FolderLimits = FOLDER_LIMITS) => {
  const result = scanAppFolder(root, limits);
  if ("refusal" in result) return result;
  return {
    dirs: result.scan.coverDirs.map((p) => p.slice(root.length + 1)).sort(),
    files: result.scan.coverFiles.map((p) => p.slice(root.length + 1)).sort(),
  };
};

describe("app-sandbox: what the walk covers", () => {
  it("covers the agent's folders and files at any depth, and leaves the app's", () => {
    file(".git/config");
    file(".claude/settings.json");
    file("packages/ui/.codex/config.toml");
    file("packages/ui/.opencode/x");
    file("packages/ui/.mcp.json");
    file("worktree/.git"); // a worktree's .git is a file
    file(".env");
    file(".github/workflows/ci.yml");
    expect(scan()).toEqual({
      dirs: [".claude", ".git", "packages/ui/.codex", "packages/ui/.opencode"],
      files: ["packages/ui/.mcp.json", "worktree/.git"],
    });
  });

  // MUTANT: the link itself is covered, or skipped: the target then shows the
  // same content under its own name.
  it("covers the target of a link inside the folder, and skips one outside", () => {
    file("shared/agent/settings.json");
    file("shared/tools.json");
    symlinkSync("shared/agent", join(root, ".claude"));
    symlinkSync("shared/tools.json", join(root, ".mcp.json"));
    file("config.toml", outside);
    symlinkSync(outside, join(root, ".codex"));
    symlinkSync("nowhere", join(root, ".opencode"));
    expect(scan()).toEqual({
      dirs: ["shared/agent"],
      files: ["shared/tools.json"],
    });
  });

  it("follows no other link, also not one to its own parent", async () => {
    await socket("db.sock", outside);
    symlinkSync(outside, join(root, "linked"));
    symlinkSync("..", join(root, "loop"));
    expect(scan()).toEqual({ dirs: [], files: [] });
  });
});

describe("app-sandbox: what the walk refuses", () => {
  // A read-only mount does not stop connect() on a socket.
  it("refuses a socket and names it, but not one that a cover hides", async () => {
    await socket(".git/fsmonitor.ipc");
    expect(scan()).toEqual({ dirs: [".git"], files: [] });
    await socket("node_modules/tool/daemon.sock");
    expect(scan()).toEqual({
      refusal: expect.stringContaining("node_modules/tool/daemon.sock"),
    });
  });

  it("refuses a FIFO and names it", () => {
    expect(spawnSync("mkfifo", [join(root, "pipe")]).status).toBe(0);
    expect(scan()).toEqual({ refusal: expect.stringContaining("pipe") });
  });

  it("refuses more entries, or more covers, than the limits", () => {
    for (let i = 0; i < 3; i++) file(`p${i}/.git`); // 1 + 3 folders + 3 files
    expect(scan({ maxEntries: 7, maxCovers: 3 })).toEqual({
      dirs: [],
      files: ["p0/.git", "p1/.git", "p2/.git"],
    });
    expect(scan({ maxEntries: 6, maxCovers: 3 })).toHaveProperty("refusal");
    expect(scan({ maxEntries: 7, maxCovers: 2 })).toHaveProperty("refusal");
  });

  it.skipIf(process.getuid?.() === 0)("refuses a folder it cannot read", () => {
    mkdirSync(join(root, "closed"));
    chmodSync(join(root, "closed"), 0);
    try {
      expect(scan()).toEqual({ refusal: expect.stringContaining("closed") });
    } finally {
      chmodSync(join(root, "closed"), 0o700);
    }
  });

  it("refuses a folder that is not there", () => {
    rmSync(root, { recursive: true });
    expect(scan()).toHaveProperty("refusal");
  });
});

describe("app-sandbox: the static folder rule", () => {
  const ask = (
    cwd: string,
    over: Partial<Parameters<typeof staticFolderRefusal>[0]> = {},
  ) =>
    staticFolderRefusal({
      cwd,
      realCwd: cwd,
      home: "/home/u",
      stateRoot: "/home/u/office",
      ...over,
    });

  it("allows a folder below home, also beside the state root", () => {
    for (const cwd of [
      "/home/u/site",
      "/home/u/work/site.v2",
      "/home/u/office-site", // shares the state root's prefix only
      "/home/u/a..b/site",
    ])
      expect([cwd, ask(cwd)]).toEqual([cwd, null]);
  });

  it("refuses every other folder", () => {
    const allowed = [
      "/",
      "/home",
      "/home/u",
      "/home/user2/site", // shares home's prefix only
      "/etc",
      "/run/user/1000",
      "/tmp/site",
      "/home/u/.ssh",
      "/home/u/work/.cache/site",
      "/home/u/office",
      "/home/u/office/apps/data/x",
    ].filter((cwd) => ask(cwd) === null);
    expect(allowed).toEqual([]);
    // The state root is below the folder.
    expect(
      ask("/home/u/work", { stateRoot: "/home/u/work/office" }),
    ).toBeString();
  });

  it("refuses a folder that resolves to another one, or to none", () => {
    expect(ask("/home/u/site", { realCwd: "/home/u/other" })).toBeString();
    expect(ask("/home/u/site", { realCwd: null })).toBeString();
  });
});
