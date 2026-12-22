// The member runtime (server/member-runtime.ts,
// internal-docs/member-os-user-design.md 1.1): the runner bundle, Bun and the
// engine packages, written by the office user into <share>/runtime/<hash>/.
// The properties: the hash follows every installed byte; the first install
// of a hash copies every file with safe bits, and a later install of it links
// the first share's files, a file only when the member can never write
// through the link and can read it, and copies it otherwise; nothing the
// member can reach is writable while the install runs; a failed install
// changes nothing; the
// install is a no-op on a runtime that is there and passes the share check;
// the prune keeps what a runner may still run; and an office builds the
// bundle once, only for a member.
//
// The engine packages are a fake node_modules in a temp folder. The share
// check needs a root-owned parent, which a test user cannot make, so its
// probe reports the parent as root's; everything else is the real file
// system.
import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "fs";
import { spawnSync } from "child_process";
import * as fsp from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import {
  engineManifest,
  forgetRuntimeLinkSources,
  installMemberRuntime,
  pruneMemberRuntime,
  runtimeHash,
  runtimeSource,
  setMemberRuntimeCodexCatalog,
  setMemberRuntimeCodexHook,
  setMemberRuntimeDeps,
  writeMemberCaBundle,
  type ManifestEntry,
  type RuntimeFs,
  type RuntimeSource,
} from "./member-runtime.ts";
import {
  checkMemberShare,
  realShareProbe,
  type ShareProbe,
} from "./member-share-check.ts";
import { connectMemberHosts, resetMemberHosts } from "./member-hosts.ts";
import { memberOsUsersPath, reloadMemberOsUsers } from "./member-os-users.ts";
import { expectRejection } from "./test-support/expect-rejection.ts";

const GID = process.getgid!();
const PACKAGES = ["pkg-a", "@scope/pkg-b"];

let root: string;
let modules: string;
let share: string;
let bunFile: string;
let umask: number;

beforeEach(() => {
  // This box's umask (bun install left node_modules 0664 here): the install
  // must not depend on a 022 umask for safe bits.
  umask = process.umask(0o002);
  root = mkdtempSync(join(tmpdir(), "member-runtime-"));
  modules = join(root, "office", "node_modules");
  writeEngine("pkg-a/bin/tool", "tool\n", 0o755);
  writeEngine("pkg-a/lib/index.js", "index\n", 0o644);
  writeEngine("@scope/pkg-b/native", "native\n", 0o755);
  bunFile = join(root, "office", "bun");
  writeFileSync(bunFile, "bun bytes\n");
  chmodSync(bunFile, 0o755);
  const parent = join(root, "shares");
  mkdirSync(parent);
  chmodSync(parent, 0o755);
  share = join(parent, "isomux-alice");
  mkdirSync(share);
  chmodSync(share, 0o2750);
});

afterEach(() => {
  process.umask(umask);
  setMemberRuntimeDeps(null);
  setMemberRuntimeCodexHook(null);
  setMemberRuntimeCodexCatalog(null);
  forgetRuntimeLinkSources();
  rmSync(root, { recursive: true, force: true });
});

function writeEngine(rel: string, text: string, mode: number): string {
  const path = join(modules, rel);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  chmodSync(path, mode);
  return path;
}

function source(bundle = "bundle bytes\n"): RuntimeSource {
  const bytes = new TextEncoder().encode(bundle);
  const manifest = engineManifest(PACKAGES, modules);
  return {
    hash: runtimeHash({
      bundle: bytes,
      bun: readFileSync(bunFile),
      manifest,
    }),
    bundle: bytes,
    bunPath: bunFile,
    modules,
    manifest,
    codexHook: null,
    codexCatalog: null,
  };
}

// The real probe, with the share's parent reported as root's.
const probe: ShareProbe = {
  lstat(path) {
    const entry = realShareProbe.lstat(path);
    return entry && path === dirname(share) ? { ...entry, uid: 0 } : entry;
  },
  readdir: (path) => realShareProbe.readdir(path),
};

// Every link the install asks for; `fail` makes it throw that code.
function recordingFs(fail?: (src: string) => string | null): RuntimeFs & {
  linked: string[];
} {
  const linked: string[] = [];
  return {
    linked,
    async link(src, dst) {
      linked.push(src);
      const code = fail?.(src);
      if (code) throw Object.assign(new Error(`${code}: test`), { code });
      const { link } = await import("fs/promises");
      await link(src, dst);
    },
  };
}

// Another member's share next to `share`, made as the office makes one.
function makeShare(name: string): string {
  const path = join(dirname(share), name);
  mkdirSync(path);
  chmodSync(path, 0o2750);
  return path;
}

const installIn = (at: string, src: RuntimeSource, fs?: RuntimeFs) =>
  installMemberRuntime(at, src, { memberGid: GID, fs, probe });
const install = (src: RuntimeSource, fs?: RuntimeFs) =>
  installIn(share, src, fs);

const shareCheck = (at = share) =>
  checkMemberShare({
    share: at,
    officeUid: process.getuid!(),
    memberGid: GID,
    probe,
  });

// Every regular file under `dir`, relative to it.
function filesIn(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((rel) =>
    lstatSync(join(dir, rel)).isFile(),
  );
}

// The lines `run` writes through console.log, console.warn and console.error.
async function logged(run: () => Promise<unknown>): Promise<string[]> {
  const lines: string[] = [];
  const spies = (["log", "warn", "error"] as const).map((level) =>
    spyOn(console, level).mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(" "));
    }),
  );
  try {
    await run();
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
  return lines;
}

const runtimeDir = (hash: string) => join(share, "runtime", hash);
const installed = (hash: string, rel: string) =>
  join(runtimeDir(hash), "node_modules", rel);
const ino = (path: string) => statSync(path).ino;
const nlink = (path: string) => statSync(path).nlink;
const modeOf = (path: string) => lstatSync(path).mode & 0o7777;
const current = () => readlinkSync(join(share, "runtime", "current"));
const runtimeNames = () => readdirSync(join(share, "runtime")).sort();

describe("runtimeHash", () => {
  const base = () => ({
    bundle: new Uint8Array([1, 2, 3]),
    bun: new Uint8Array([4, 5, 6]),
    manifest: [
      { rel: "pkg-a/bin/tool", size: 5, mode: 0o755, mtimeMs: 1000 },
      { rel: "pkg-a/lib/index.js", size: 6, mode: 0o644, mtimeMs: 2000 },
    ] as ManifestEntry[],
  });

  it("is the same for the same inputs, whatever the manifest order", () => {
    const a = base();
    const b = base();
    b.manifest.reverse();
    expect(runtimeHash(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(runtimeHash(b)).toBe(runtimeHash(a));
  });

  const changes: [string, (input: ReturnType<typeof base>) => void][] = [
    ["one bundle byte", (i) => (i.bundle[1] = 9)],
    ["one Bun byte", (i) => (i.bun[2] = 9)],
    ["an engine file's path", (i) => (i.manifest[0].rel = "pkg-a/bin/other")],
    ["an engine file's size", (i) => (i.manifest[0].size = 6)],
    ["an engine file's mode", (i) => (i.manifest[1].mode = 0o664)],
    // A reinstall of the same version with other bytes.
    ["an engine file's mtime", (i) => (i.manifest[1].mtimeMs = 2001)],
    [
      "one engine file more",
      (i) =>
        i.manifest.push({ rel: "pkg-a/x", size: 0, mode: 0o644, mtimeMs: 0 }),
    ],
  ];
  for (const [name, change] of changes) {
    it(`changes with ${name}`, () => {
      const changed = base();
      change(changed);
      expect(runtimeHash(changed)).not.toBe(runtimeHash(base()));
    });
  }

  // Slice 2d-i: other hook bytes are another runtime folder, and a runtime
  // without the hook is not one with it.
  it("changes with the Codex hook's bytes, and with no hook", () => {
    const withHook = (codexHook: string | null) =>
      runtimeHash({ ...base(), codexHook });
    expect(withHook("a".repeat(64))).not.toBe(withHook("b".repeat(64)));
    expect(withHook(null)).not.toBe(withHook("a".repeat(64)));
  });

  // Task 3a33f602: the same for the Codex model catalog; a catalog is never
  // read as a hook with the same bytes.
  it("changes with the Codex model catalog's bytes, and with no catalog", () => {
    const withCatalog = (codexCatalog: string | null) =>
      runtimeHash({ ...base(), codexHook: null, codexCatalog });
    const a = "a".repeat(64);
    expect(withCatalog(a)).not.toBe(withCatalog("b".repeat(64)));
    expect(withCatalog(null)).not.toBe(withCatalog(a));
    expect(withCatalog(a)).not.toBe(
      runtimeHash({ ...base(), codexHook: a, codexCatalog: null }),
    );
  });
});

describe("engineManifest", () => {
  it("lists every regular file of the packages, relative to node_modules", () => {
    expect(
      engineManifest(PACKAGES, modules)
        .map((e) => e.rel)
        .sort(),
    ).toEqual(["@scope/pkg-b/native", "pkg-a/bin/tool", "pkg-a/lib/index.js"]);
  });

  it("refuses a link in a package rather than follow it", () => {
    symlinkSync(bunFile, join(modules, "pkg-a", "lib", "linked"));
    expect(() => engineManifest(PACKAGES, modules)).toThrow();
  });

  it("refuses a fifo in a package", () => {
    const made = spawnSync("mkfifo", [join(modules, "pkg-a", "pipe")]);
    expect(made.status).toBe(0);
    expect(() => engineManifest(PACKAGES, modules)).toThrow();
  });
});

describe("installMemberRuntime", () => {
  // Task fda8694b: the first install of a hash copies every file, so no file
  // in a share is the inode of a file that bun or a build owns (bun gives a
  // cache inode group write again at a later install); every later install of
  // the hash links the first share's files.

  it("copies every file at the first install of a hash, and points current at it", async () => {
    const hookFile = join(root, "office", "hook");
    writeFileSync(hookFile, "hook bytes\n");
    chmodSync(hookFile, 0o755);
    const src = { ...source(), codexHook: { path: hookFile, sha256: "h" } };
    const fs = recordingFs();
    const result = await install(src, fs);
    const dir = runtimeDir(src.hash);
    expect(result).toEqual({
      hash: src.hash,
      dir,
      written: true,
      linked: 0,
      copied: filesIn(dir).length,
    });
    // Even 0755/0644 files of the office are not linked.
    expect(fs.linked).toEqual([]);
    expect(filesIn(dir).sort()).toEqual(
      [
        "runner.js",
        "bun",
        "bin/isomux-codex-safety-hook",
        "node_modules/pkg-a/bin/tool",
        "node_modules/pkg-a/lib/index.js",
        "node_modules/@scope/pkg-b/native",
      ].sort(),
    );
    // A copy: no other name for the inode, in the office or anywhere.
    for (const rel of filesIn(dir)) expect(nlink(join(dir, rel))).toBe(1);
    for (const [rel, office] of [
      ["bun", bunFile],
      ["bin/isomux-codex-safety-hook", hookFile],
      ["node_modules/pkg-a/bin/tool", join(modules, "pkg-a/bin/tool")],
      ["node_modules/pkg-a/lib/index.js", join(modules, "pkg-a/lib/index.js")],
    ] as const)
      expect(readFileSync(join(dir, rel), "utf8")).toBe(
        readFileSync(office, "utf8"),
      );
    expect(readFileSync(join(dir, "runner.js"), "utf8")).toBe("bundle bytes\n");
    // A relative name of the hash, which the share check accepts.
    expect(current()).toBe(src.hash);
    expect(shareCheck()).toEqual({ ok: true });
  });

  // Slice 2d-i: the office's hook artifact is 0700; the member must run it.
  it("carries a 0700 Codex hook as a copy the member can run, under runtime/current", async () => {
    const hookFile = join(root, "office", "hook");
    writeFileSync(hookFile, "hook bytes\n");
    chmodSync(hookFile, 0o700);
    const src = { ...source(), codexHook: { path: hookFile, sha256: "h" } };
    await install(src);
    const hook = join(
      share,
      "runtime",
      "current",
      "bin",
      "isomux-codex-safety-hook",
    );
    expect(lstatSync(hook).isFile()).toBe(true);
    expect(nlink(hook)).toBe(1);
    expect(modeOf(hook)).toBe(0o755);
    expect(readFileSync(hook, "utf8")).toBe("hook bytes\n");
    expect(shareCheck()).toEqual({ ok: true });
  });

  // Task 3a33f602: the member's Codex reads it, and must not change it.
  it("carries the Codex model catalog as a copy the member can only read, under runtime/current", async () => {
    const file = join(root, "office", "catalog");
    writeFileSync(file, '{"models":[]}\n');
    chmodSync(file, 0o600);
    await install({ ...source(), codexCatalog: { path: file, sha256: "c" } });
    const catalog = join(
      share,
      "runtime",
      "current",
      "bin",
      "isomux-codex-models.json",
    );
    expect(lstatSync(catalog).isFile()).toBe(true);
    expect(nlink(catalog)).toBe(1);
    expect(modeOf(catalog)).toBe(0o644);
    expect(readFileSync(catalog, "utf8")).toBe('{"models":[]}\n');
    expect(shareCheck()).toEqual({ ok: true });
  });

  it("copies with safe bits and the source mtime, whatever the office file's mode", async () => {
    const past = new Date("2026-01-02T03:04:05Z");
    utimesSync(join(modules, "pkg-a/lib/index.js"), past, past);
    chmodSync(join(modules, "pkg-a/lib/index.js"), 0o664);
    chmodSync(join(modules, "pkg-a/bin/tool"), 0o775);
    chmodSync(join(modules, "@scope/pkg-b/native"), 0o700);
    const src = source();
    await install(src);
    for (const [rel, mode] of [
      ["pkg-a/bin/tool", 0o755],
      ["pkg-a/lib/index.js", 0o644],
      ["@scope/pkg-b/native", 0o755],
    ] as const)
      expect(modeOf(installed(src.hash, rel))).toBe(mode);
    expect(statSync(installed(src.hash, "pkg-a/lib/index.js")).mtimeMs).toBe(
      past.getTime(),
    );
  });

  // The round-1 finding of task fda8694b: a later bun install re-chmods its
  // cache inode in place; a share must not follow.
  it("keeps every share's modes when the office's files change mode after the install", async () => {
    const src = source();
    const b = makeShare("isomux-bob");
    await install(src);
    await installIn(b, src);
    chmodSync(join(modules, "pkg-a/bin/tool"), 0o775);
    chmodSync(join(modules, "pkg-a/lib/index.js"), 0o666);
    chmodSync(bunFile, 0o777);
    for (const s of [share, b]) {
      const dir = join(s, "runtime", src.hash);
      expect(modeOf(join(dir, "node_modules/pkg-a/bin/tool"))).toBe(0o755);
      expect(modeOf(join(dir, "node_modules/pkg-a/lib/index.js"))).toBe(0o644);
      expect(modeOf(join(dir, "bun"))).toBe(0o755);
    }
  });

  it("links every file of a later share from the first share's runtime", async () => {
    const hookFile = join(root, "office", "hook");
    writeFileSync(hookFile, "hook bytes\n");
    chmodSync(hookFile, 0o700);
    const src = { ...source(), codexHook: { path: hookFile, sha256: "h" } };
    const b = makeShare("isomux-bob");
    await install(src);
    const fs = recordingFs();
    const result = await installIn(b, src, fs);
    const first = runtimeDir(src.hash);
    const later = join(b, "runtime", src.hash);
    expect(filesIn(later).sort()).toEqual(filesIn(first).sort());
    expect(result).toEqual({
      hash: src.hash,
      dir: later,
      written: true,
      linked: filesIn(later).length,
      copied: 0,
    });
    for (const rel of filesIn(later)) {
      expect(statSync(join(later, rel)).dev).toBe(
        statSync(join(first, rel)).dev,
      );
      expect(ino(join(later, rel))).toBe(ino(join(first, rel)));
    }
    expect(fs.linked.every((p) => p.startsWith(first + "/"))).toBe(true);
    expect(readlinkSync(join(b, "runtime", "current"))).toBe(src.hash);
    expect(shareCheck(b)).toEqual({ ok: true });
  });

  it("logs nothing for an install that links every file", async () => {
    const src = source();
    const b = makeShare("isomux-bob");
    await install(src);
    const lines = await logged(() => installIn(b, src, recordingFs()));
    expect(lines).toEqual([]);
  });

  // Boot connects every member at once (connectMemberHosts, Promise.all).
  it("copies once for parallel installs of one hash, and the other shares link", async () => {
    const src = source();
    const shares = [
      share,
      ...["bob", "carol", "dave"].map((n) => makeShare(`isomux-${n}`)),
    ];
    const results = await Promise.all(shares.map((s) => installIn(s, src)));
    const total = filesIn(runtimeDir(src.hash)).length;
    expect(results.map((r) => r.written)).toEqual(shares.map(() => true));
    expect(
      results.filter((r) => r.copied === total && r.linked === 0),
    ).toHaveLength(1);
    expect(
      results.filter((r) => r.linked === total && r.copied === 0),
    ).toHaveLength(3);
    const tool = (s: string) =>
      join(s, "runtime", src.hash, "node_modules/pkg-a/bin/tool");
    expect(new Set(shares.map((s) => ino(tool(s)))).size).toBe(1);
    expect(nlink(tool(share))).toBe(4);
  });

  it("makes a waiting share the first one when the first install fails, and nobody hangs", async () => {
    // Enough files that the first install is still copying when the second
    // starts; the last one is missing from the first install's source.
    const bulk = Array.from(
      { length: 300 },
      (_, i) => `zz-bulk/f${String(i).padStart(4, "0")}`,
    );
    for (const rel of bulk) writeEngine(rel, `${rel}\n`, 0o644);
    const manifest = engineManifest([...PACKAGES, "zz-bulk"], modules);
    expect(manifest.at(-1)?.rel).toBe(bulk.at(-1));
    const broken = join(root, "office-broken", "node_modules");
    cpSync(modules, broken, { recursive: true });
    rmSync(join(broken, bulk.at(-1)!));
    const full = { ...source(), manifest, hash: "f".repeat(64) };
    const failing = { ...full, modules: broken };
    const b = makeShare("isomux-bob");
    let firstSettled = false;
    const first = install(failing).finally(() => (firstSettled = true));
    // The first install is writing engine files (it has registered).
    const runtime = join(share, "runtime");
    while (!(
      existsSync(runtime) &&
      readdirSync(runtime).some(
        (n) =>
          n.startsWith(".tmp-") && existsSync(join(runtime, n, "node_modules")),
      )
    ))
      await Bun.sleep(1);
    const second = installIn(b, full);
    // The enabling condition: the second install started while the first ran.
    expect(firstSettled).toBe(false);
    const [a, bResult] = await Promise.allSettled([first, second]);
    expect(a.status).toBe("rejected");
    expect(existsSync(runtimeDir(full.hash))).toBe(false);
    expect(readdirSync(runtime).filter((n) => n.startsWith(".tmp-"))).toEqual(
      [],
    );
    expect(bResult.status).toBe("fulfilled");
    const later = join(b, "runtime", full.hash);
    const total = filesIn(later).length;
    expect(total).toBe(manifest.length + 2);
    expect(bResult.status === "fulfilled" && bResult.value).toMatchObject({
      written: true,
      linked: 0,
      copied: total,
    });
    // The share that copied is the source now.
    const c = makeShare("isomux-carol");
    const cResult = await installIn(c, full);
    expect(cResult).toMatchObject({ linked: total, copied: 0 });
    expect(ino(join(c, "runtime", full.hash, "bun"))).toBe(
      ino(join(later, "bun")),
    );
  });

  it("copies when the first share's runtime is gone, and that share is the source then", async () => {
    const src = source();
    const b = makeShare("isomux-bob");
    const c = makeShare("isomux-carol");
    await install(src);
    rmSync(runtimeDir(src.hash), { recursive: true });
    const bResult = await installIn(b, src);
    const later = join(b, "runtime", src.hash);
    expect(bResult).toMatchObject({
      written: true,
      linked: 0,
      copied: filesIn(later).length,
    });
    for (const rel of filesIn(later)) expect(nlink(join(later, rel))).toBe(1);
    expect(
      readdirSync(join(b, "runtime")).filter((n) => n.startsWith(".tmp-")),
    ).toEqual([]);
    const cResult = await installIn(c, src);
    expect(cResult).toMatchObject({ linked: filesIn(later).length, copied: 0 });
    expect(ino(join(c, "runtime", src.hash, "bun"))).toBe(
      ino(join(later, "bun")),
    );
  });

  it("starts again as a first install when the source goes away in the middle of a link", async () => {
    const src = source();
    const b = makeShare("isomux-bob");
    await install(src);
    let calls = 0;
    const fs: RuntimeFs = {
      async link(from, to) {
        // The source share is removed (member removed, runtime pruned)
        // after the first file is linked.
        if (++calls === 2) rmSync(runtimeDir(src.hash), { recursive: true });
        await fsp.link(from, to);
      },
    };
    const result = await installIn(b, src, fs);
    // The enabling condition: a link ran into the removed source.
    expect(calls).toBeGreaterThanOrEqual(2);
    const later = join(b, "runtime", src.hash);
    expect(result).toMatchObject({
      written: true,
      linked: 0,
      copied: filesIn(later).length,
    });
    // Only copies: not the file linked before the source went away.
    for (const rel of filesIn(later)) expect(nlink(join(later, rel))).toBe(1);
    expect(
      readdirSync(join(b, "runtime")).filter((n) => n.startsWith(".tmp-")),
    ).toEqual([]);
    expect(shareCheck(b)).toEqual({ ok: true });
  });

  it("registers a runtime that is there and passes the check as the source", async () => {
    const src = source();
    const b = makeShare("isomux-bob");
    await install(src);
    // A new process: nothing in memory, the runtime on disk.
    forgetRuntimeLinkSources();
    expect((await install(src)).written).toBe(false);
    const result = await installIn(b, src);
    expect(result).toMatchObject({
      linked: filesIn(runtimeDir(src.hash)).length,
      copied: 0,
    });
  });

  for (const [name, mode, safe] of [
    // A link shares the inode: the member could write it.
    ["group write", 0o664, 0o644],
    ["other write", 0o646, 0o644],
    ["group write on an executable", 0o775, 0o755],
    // A link shares the mode: the member would run a file with its ids.
    ["setuid", 0o4755, 0o755],
    ["setgid", 0o2755, 0o755],
    // A link shares the mode: the member could not read or run it.
    ["no read for others", 0o600, 0o644],
    ["no run for others", 0o700, 0o755],
    ["no other bits", 0o750, 0o755],
  ] as const) {
    it(`never links a source file with ${name}; its copy has ${safe.toString(8)} and the source mtime`, async () => {
      const src = source();
      const b = makeShare("isomux-bob");
      await install(src);
      const path = installed(src.hash, "pkg-a/bin/tool");
      const past = new Date("2026-01-02T03:04:05Z");
      utimesSync(path, past, past);
      chmodSync(path, mode);
      // The enabling condition: the source really has those bits.
      expect(modeOf(path)).toBe(mode);
      const fs = recordingFs();
      const result = await installIn(b, src, fs);
      const copy = join(b, "runtime", src.hash, "node_modules/pkg-a/bin/tool");
      expect(fs.linked).not.toContain(path);
      expect(nlink(copy)).toBe(1);
      expect(modeOf(copy)).toBe(safe);
      expect(statSync(copy).mtimeMs).toBe(past.getTime());
      expect(result).toMatchObject({
        copied: 1,
        linked: filesIn(runtimeDir(src.hash)).length - 1,
      });
      // The other files are still links.
      expect(ino(join(b, "runtime", src.hash, "bun"))).toBe(
        ino(join(runtimeDir(src.hash), "bun")),
      );
    });
  }

  it("copies when a link is not possible, counts it, and logs one line with the reason", async () => {
    const src = source();
    const b = makeShare("isomux-bob");
    await install(src);
    let result: Awaited<ReturnType<typeof install>> | undefined;
    const lines = await logged(async () => {
      result = await installIn(
        b,
        src,
        recordingFs(() => "EXDEV"),
      );
    });
    const later = join(b, "runtime", src.hash);
    expect(result).toMatchObject({
      written: true,
      linked: 0,
      copied: filesIn(later).length,
    });
    for (const rel of filesIn(later)) expect(nlink(join(later, rel))).toBe(1);
    expect(modeOf(join(later, "node_modules/pkg-a/bin/tool"))).toBe(0o755);
    expect(modeOf(join(later, "node_modules/pkg-a/lib/index.js"))).toBe(0o644);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("EXDEV");
  });

  it("keeps the folder it builds closed to everyone but the office while it writes", async () => {
    const src = source();
    const b = makeShare("isomux-bob");
    await install(src);
    const seen: { folder: string; mode: number }[] = [];
    const fs: RuntimeFs = {
      async link(_src, dst) {
        // The build folder is the runtime/ entry this file is under.
        const rel = dst.slice(join(b, "runtime").length + 1);
        const folder = join(b, "runtime", rel.split("/")[0]);
        seen.push({ folder, mode: modeOf(folder) });
        throw Object.assign(new Error("EXDEV: test"), { code: "EXDEV" });
      },
    };
    await installIn(b, src, fs);
    // The enabling condition: the hook saw the build folder, not the result.
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((s) => s.folder !== join(b, "runtime", src.hash))).toBe(
      true,
    );
    // No group or other access: under a setgid share the folder has the
    // member's group, and a copy is made with the source's bits first.
    expect(seen.map((s) => s.mode & 0o077)).toEqual(seen.map(() => 0));
    // The result is open to read.
    expect(modeOf(join(b, "runtime", src.hash)) & 0o055).toBe(0o055);
  });

  it("leaves no member-writable entry after first, linked and copied installs under umask 002", async () => {
    chmodSync(join(modules, "pkg-a/lib/index.js"), 0o664);
    chmodSync(join(modules, "pkg-a/bin/tool"), 0o775);
    const src = source();
    const b = makeShare("isomux-bob");
    const c = makeShare("isomux-carol");
    await install(src);
    await installIn(b, src);
    await installIn(
      c,
      src,
      recordingFs(() => "EXDEV"),
    );
    const walk = (path: string): string[] => {
      const st = lstatSync(path);
      const own = st.mode & 0o022 && !st.isSymbolicLink() ? [path] : [];
      return st.isDirectory()
        ? [...own, ...readdirSync(path).flatMap((n) => walk(join(path, n)))]
        : own;
    };
    for (const s of [share, b, c]) expect(walk(join(s, "runtime"))).toEqual([]);
  });

  it("refuses a source file that is a link and changes nothing", async () => {
    const first = source();
    await install(first);
    // A manifest that names a link (the source changed under it).
    writeEngine("pkg-a/lib/new.js", "x\n", 0o644);
    const src = source("other bundle\n");
    rmSync(join(modules, "pkg-a/lib/new.js"));
    symlinkSync(bunFile, join(modules, "pkg-a/lib/new.js"));
    await expectRejection(install(src), /./);
    expect(existsSync(runtimeDir(src.hash))).toBe(false);
    expect(current()).toBe(first.hash);
    expect(runtimeNames()).toEqual(["current", first.hash].sort());
  });

  it("changes nothing when a link fails midway, and the first share stays the source", async () => {
    const src = source();
    const b = makeShare("isomux-bob");
    const c = makeShare("isomux-carol");
    await install(src);
    let calls = 0;
    const failing = recordingFs(() => (++calls === 3 ? "EIO" : null));
    await expectRejection(installIn(b, src, failing), /EIO/);
    expect(calls).toBe(3);
    expect(readdirSync(join(b, "runtime"))).toEqual([]);
    const result = await installIn(c, src);
    expect(result).toMatchObject({
      linked: filesIn(runtimeDir(src.hash)).length,
      copied: 0,
    });
  });

  it("does nothing more on a runtime that is there and passes the share check", async () => {
    const src = source();
    await install(src);
    const fs = recordingFs();
    const result = await install(src, fs);
    expect(result).toEqual({
      hash: src.hash,
      dir: runtimeDir(src.hash),
      written: false,
      linked: 0,
      copied: 0,
    });
    expect(fs.linked).toEqual([]);
    expect(current()).toBe(src.hash);
  });

  // A7: a bad old runtime fails the connect's full check after the install
  // (fail closed), but must not cost a rewrite of the wanted one each try.
  it("does not write again when only another runtime folder is bad", async () => {
    const src = source();
    await install(src);
    const old = join(share, "runtime", "9".repeat(64));
    mkdirSync(old);
    writeFileSync(join(old, "x"), "x\n");
    chmodSync(join(old, "x"), 0o666);
    // The enabling condition: the whole share fails the check.
    expect(shareCheck().ok).toBe(false);
    const fs = recordingFs();
    const result = await install(src, fs);
    expect(result.written).toBe(false);
    expect(fs.linked).toEqual([]);
  });

  it("points current back at a runtime that is there", async () => {
    const a = source();
    await install(a);
    const b = source("other bundle\n");
    await install(b);
    expect(current()).toBe(b.hash);
    const result = await install(a, recordingFs());
    expect(result.written).toBe(false);
    expect(current()).toBe(a.hash);
  });

  // The source share itself fails the check: its rewrite must not wait on
  // itself, and a later share links the new files.
  it("replaces a source runtime that fails the share check, and later shares link the new one", async () => {
    const src = source();
    const b = makeShare("isomux-bob");
    await install(src);
    const bad = installed(src.hash, "pkg-a/lib/index.js");
    chmodSync(bad, 0o666);
    const result = await install(src, recordingFs());
    expect(result).toMatchObject({
      written: true,
      linked: 0,
      copied: filesIn(runtimeDir(src.hash)).length,
    });
    expect(modeOf(bad)).toBe(0o644);
    expect(nlink(bad)).toBe(1);
    const bResult = await installIn(b, src);
    expect(bResult).toMatchObject({
      linked: filesIn(runtimeDir(src.hash)).length,
      copied: 0,
    });
    expect(
      ino(join(b, "runtime", src.hash, "node_modules/pkg-a/lib/index.js")),
    ).toBe(ino(bad));
  });
});

// Task 80702200: the first install of a NEW hash in a share that runs an
// older one links each engine file from that share's runtime/current when
// the file there is the office's copy of the same file (same size, mtime
// and safe mode, owned by the office), and copies the rest. Bun and the
// Codex hook are always copied, the bundle is always written, and no file is
// ever the inode of an office file.
describe("installMemberRuntime: a new hash next to the share's current runtime", () => {
  const ENGINE = [
    "pkg-a/bin/tool",
    "pkg-a/lib/index.js",
    "@scope/pkg-b/native",
  ];
  const officeFile = (rel: string) => join(modules, rel);
  // The share's runtime of the bundle `v1`, written as a real first install.
  const installFirst = async () => {
    const src = source("bundle v1\n");
    await install(src);
    expect(current()).toBe(src.hash);
    return src;
  };
  // A new hash with the same engine files (only the bundle changes).
  const next = (bundle = "bundle v2\n") => source(bundle);
  const sameInode = (a: string, b: string) =>
    statSync(a).dev === statSync(b).dev && ino(a) === ino(b);

  // MUTANT: no link source -> copy everything (today's first install).
  // MUTANT: compare the mtime without the copy's rounding (every file copies).
  it("links every unchanged engine file from the share's current runtime", async () => {
    const old = await installFirst();
    const src = next();
    expect(src.hash).not.toBe(old.hash);
    const box: { result?: Awaited<ReturnType<typeof install>> } = {};
    const lines = await logged(async () => {
      box.result = await install(src, recordingFs());
    });
    expect(box.result?.linked).toBe(ENGINE.length);
    for (const rel of ENGINE) {
      expect(
        sameInode(installed(src.hash, rel), installed(old.hash, rel)),
      ).toBe(true);
      expect(sameInode(installed(src.hash, rel), officeFile(rel))).toBe(false);
    }
    expect(readFileSync(join(runtimeDir(src.hash), "runner.js"), "utf8")).toBe(
      "bundle v2\n",
    );
    expect(current()).toBe(src.hash);
    expect(shareCheck()).toEqual({ ok: true });
    expect(lines).toEqual([]);
    // The prune of the old runtime leaves the linked files whole.
    await pruneMemberRuntime(share, [src.hash]);
    for (const rel of ENGINE)
      expect(readFileSync(installed(src.hash, rel), "utf8")).toBe(
        readFileSync(officeFile(rel), "utf8"),
      );
  });

  // MUTANT: bun and the hook placed by the same metadata match as the
  // engine files.
  it("copies bun and the Codex hook even when they did not change", async () => {
    const hookFile = join(root, "office", "hook");
    writeFileSync(hookFile, "hook bytes\n");
    chmodSync(hookFile, 0o755);
    const hook = { path: hookFile, sha256: "h" };
    const old = { ...source("bundle v1\n"), codexHook: hook };
    await install(old);
    const src = { ...next(), codexHook: hook };
    await install(src);
    const HOOK = "bin/isomux-codex-safety-hook";
    for (const rel of ["bun", HOOK]) {
      const now = join(runtimeDir(src.hash), rel);
      expect(sameInode(now, join(runtimeDir(old.hash), rel))).toBe(false);
      expect(nlink(now)).toBe(1);
    }
    // The engine files were linked: the previous runtime was used.
    expect(
      sameInode(installed(src.hash, ENGINE[0]), installed(old.hash, ENGINE[0])),
    ).toBe(true);
    expect(shareCheck()).toEqual({ ok: true });
  });

  // MUTANT: link on a path match alone, without the size or mtime check.
  it.each([
    [
      "size",
      () => {
        // The same mtime (to the ms, as the copy has it): only the size
        // tells the files apart.
        const path = officeFile("pkg-a/lib/index.js");
        const { atime, mtime } = statSync(path);
        writeEngine("pkg-a/lib/index.js", "index, longer\n", 0o644);
        utimesSync(path, atime, mtime);
      },
    ],
    [
      "mtime",
      () => {
        const later = new Date(Date.now() + 60_000);
        utimesSync(officeFile("pkg-a/lib/index.js"), later, later);
      },
    ],
  ] as const)(
    "copies an engine file whose %s changed, and links the others",
    async (_what, change) => {
      const old = await installFirst();
      change();
      const src = next();
      await install(src);
      const rel = "pkg-a/lib/index.js";
      expect(
        sameInode(installed(src.hash, rel), installed(old.hash, rel)),
      ).toBe(false);
      expect(nlink(installed(src.hash, rel))).toBe(1);
      expect(readFileSync(installed(src.hash, rel), "utf8")).toBe(
        readFileSync(officeFile(rel), "utf8"),
      );
      for (const other of ["pkg-a/bin/tool", "@scope/pkg-b/native"])
        expect(
          sameInode(installed(src.hash, other), installed(old.hash, other)),
        ).toBe(true);
      expect(shareCheck()).toEqual({ ok: true });
    },
  );

  // MUTANT: no mode check on the previous file (a 0644 copy linked where the
  // office file is executable, or a 0700 one the member cannot read).
  it.each([
    ["0644", 0o644],
    ["0700", 0o700],
    ["0775", 0o775],
  ] as const)(
    "copies an engine file whose previous copy has mode %s",
    async (_name, mode) => {
      const old = await installFirst();
      const rel = "pkg-a/bin/tool";
      chmodSync(installed(old.hash, rel), mode);
      const src = next();
      await install(src);
      expect(
        sameInode(installed(src.hash, rel), installed(old.hash, rel)),
      ).toBe(false);
      expect(modeOf(installed(src.hash, rel))).toBe(0o755);
      // Only the new runtime: the old one holds the bad mode.
      expect(
        checkMemberShare({
          share,
          officeUid: process.getuid!(),
          memberGid: GID,
          probe,
          scope: { runtime: src.hash },
        }),
      ).toEqual({ ok: true });
    },
  );

  // A test user cannot chown, so the office uid is set to another one: then
  // no previous file is the office's.
  // MUTANT: no owner check on the previous file.
  it("copies every file when the previous runtime is not the office's", async () => {
    const old = await installFirst();
    const src = next();
    const fs = recordingFs();
    const result = await installMemberRuntime(share, src, {
      officeUid: process.getuid!() + 1,
      memberGid: GID,
      fs,
      probe,
    });
    expect(result.linked).toBe(0);
    expect(fs.linked).toEqual([]);
    for (const rel of ENGINE)
      expect(
        sameInode(installed(src.hash, rel), installed(old.hash, rel)),
      ).toBe(false);
  });

  // MUTANT: no (dev, ino) check against the office source file.
  it("never links a previous file that is the office's own inode", async () => {
    const old = await installFirst();
    const rel = "pkg-a/bin/tool";
    // The previous runtime holds the office's inode (made as a link, then a
    // rename over the copy).
    const prev = installed(old.hash, rel);
    const tmp = `${prev}.office`;
    await fsp.link(officeFile(rel), tmp);
    await fsp.rename(tmp, prev);
    expect(sameInode(prev, officeFile(rel))).toBe(true);
    const src = next();
    await install(src);
    expect(sameInode(installed(src.hash, rel), officeFile(rel))).toBe(false);
    expect(nlink(installed(src.hash, rel))).toBe(1);
    // The other files still come from the previous runtime.
    expect(
      sameInode(
        installed(src.hash, "pkg-a/lib/index.js"),
        installed(old.hash, "pkg-a/lib/index.js"),
      ),
    ).toBe(true);
  });

  // MUTANT: ENOENT from the link of a previous file thrown (or the install
  // started again) instead of a copy.
  it("copies a previous file that goes away during the install", async () => {
    const old = await installFirst();
    const rel = "pkg-a/lib/index.js";
    const prev = installed(old.hash, rel);
    const fs = recordingFs((from) => {
      if (from !== prev) return null;
      rmSync(prev);
      return "ENOENT";
    });
    const src = next();
    const result = await install(src, fs);
    expect(fs.linked).toContain(prev);
    expect(result.written).toBe(true);
    expect(readFileSync(installed(src.hash, rel), "utf8")).toBe(
      readFileSync(officeFile(rel), "utf8"),
    );
    expect(nlink(installed(src.hash, rel))).toBe(1);
    expect(
      sameInode(
        installed(src.hash, "pkg-a/bin/tool"),
        installed(old.hash, "pkg-a/bin/tool"),
      ),
    ).toBe(true);
    expect(current()).toBe(src.hash);
    expect(shareCheck()).toEqual({ ok: true });
  });

  // MUTANT: the previous runtime taken from a directory scan, or found
  // through a followed link.
  it.each([
    [
      "there is no runtime/current",
      (_old: RuntimeSource) => rmSync(join(share, "runtime", "current")),
    ],
    [
      "runtime/current names this hash, which is not there",
      (_old: RuntimeSource) => {
        rmSync(join(share, "runtime", "current"));
        symlinkSync(next().hash, join(share, "runtime", "current"));
      },
    ],
    [
      "runtime/<current> is a link to a folder",
      (old: RuntimeSource) => {
        // The same inodes, behind a link.
        const moved = join(root, "elsewhere");
        renameSync(runtimeDir(old.hash), moved);
        symlinkSync(moved, runtimeDir(old.hash));
      },
    ],
  ] as const)("copies every file when %s", async (_what, damage) => {
    const old = await installFirst();
    damage(old);
    const src = next();
    const fs = recordingFs();
    const result = await install(src, fs);
    expect(result.linked).toBe(0);
    expect(fs.linked).toEqual([]);
    for (const rel of filesIn(runtimeDir(src.hash)))
      expect(nlink(join(runtimeDir(src.hash), rel))).toBe(1);
    expect(current()).toBe(src.hash);
  });
});

describe("pruneMemberRuntime", () => {
  it("removes every runtime and temp but the kept hashes, and leaves current and other names", async () => {
    const runtime = join(share, "runtime");
    const kept = "1".repeat(64);
    const running = "2".repeat(64);
    const stale = "3".repeat(64);
    for (const name of [kept, running, stale, ".tmp-abc", "notes"])
      mkdirSync(join(runtime, name), { recursive: true });
    writeFileSync(join(runtime, ".current-abc"), "");
    symlinkSync(kept, join(runtime, "current"));
    const removed = await pruneMemberRuntime(share, [kept, running]);
    expect(removed.sort()).toEqual([".current-abc", ".tmp-abc", stale].sort());
    expect(runtimeNames()).toEqual(["current", "notes", kept, running].sort());
  });

  it("is nothing on a share with no runtime folder", async () => {
    expect(await pruneMemberRuntime(share, [])).toEqual([]);
  });
});

describe("runtimeSource", () => {
  function counting(fail = false) {
    const state = { builds: 0 };
    setMemberRuntimeDeps({
      build: async () => {
        state.builds++;
        if (fail) throw new Error("build failed");
        return new TextEncoder().encode("bundle\n");
      },
      bunPath: bunFile,
      modules,
      packages: () => PACKAGES,
      codexHook: async () => ({ path: bunFile, sha256: "hook" }),
      codexCatalog: async () => ({ path: bunFile, sha256: "catalog" }),
    });
    return state;
  }

  it("builds once per process", async () => {
    const state = counting();
    const [a, b] = await Promise.all([runtimeSource(), runtimeSource()]);
    const c = await runtimeSource();
    expect(state.builds).toBe(1);
    expect(b.hash).toBe(a.hash);
    expect(c.hash).toBe(a.hash);
    expect(a.manifest.map((e) => e.rel).sort()).toEqual([
      "@scope/pkg-b/native",
      "pkg-a/bin/tool",
      "pkg-a/lib/index.js",
    ]);
  });

  it("does not keep a failed build", async () => {
    const state = counting(true);
    await expectRejection(runtimeSource(), /build failed/);
    await expectRejection(runtimeSource(), /build failed/);
    expect(state.builds).toBe(2);
  });

  // Slice 2d-i: a member's Codex is refused only while the hook does not
  // build, not until the server restarts.
  it("does not keep a source without the Codex hook, and keeps the first one with it", async () => {
    const state = { builds: 0 };
    let hookBuilds = true;
    setMemberRuntimeDeps({
      build: async () => {
        state.builds++;
        return new TextEncoder().encode("bundle\n");
      },
      bunPath: bunFile,
      modules,
      packages: () => PACKAGES,
      codexHook: async () => {
        if (hookBuilds) throw new Error("hook build failed");
        return { path: bunFile, sha256: "hook" };
      },
      codexCatalog: async () => ({ path: bunFile, sha256: "catalog" }),
    });
    const without = await runtimeSource();
    expect(without.codexHook).toBeNull();
    expect((await runtimeSource()).codexHook).toBeNull();
    expect(state.builds).toBe(2);
    hookBuilds = false;
    const withHook = await runtimeSource();
    expect(withHook.codexHook).toEqual({ path: bunFile, sha256: "hook" });
    expect(withHook.hash).not.toBe(without.hash);
    expect(await runtimeSource()).toBe(withHook);
    expect(state.builds).toBe(3);
  });

  // Task 52b70fe1: member-runtime does not import the Codex hook module; the
  // server registers the hook source at boot. Until it does, a member's Codex
  // is refused (no hook) and the source is not kept; a source registered
  // later, after the deps were set, is read on the next build.
  it("takes the Codex hook from the registered source, read at each build", async () => {
    let hookCalls = 0;
    setMemberRuntimeDeps({
      build: async () => new TextEncoder().encode("bundle\n"),
      bunPath: bunFile,
      modules,
      packages: () => PACKAGES,
    });
    const without = await runtimeSource();
    expect(without.codexHook).toBeNull();
    setMemberRuntimeCodexHook(async () => {
      hookCalls++;
      return { path: bunFile, sha256: "registered" };
    });
    const withHook = await runtimeSource();
    expect(withHook).not.toBe(without);
    expect(withHook.codexHook).toEqual({ path: bunFile, sha256: "registered" });
    expect(hookCalls).toBe(1);
  });

  // Task 3a33f602: the model catalog is handled as the hook is. A runtime
  // without it still installs (Claude works); the source is not kept.
  it("does not keep a source without the Codex model catalog, and takes a catalog registered later", async () => {
    // Another file of the run may have loaded the server, which registers it.
    setMemberRuntimeCodexCatalog(null);
    let builds = 0;
    const deps = {
      build: async () => {
        builds++;
        return new TextEncoder().encode("bundle\n");
      },
      bunPath: bunFile,
      modules,
      packages: () => PACKAGES,
      codexHook: async () => ({ path: bunFile, sha256: "hook" }),
    };
    setMemberRuntimeDeps(deps);
    const without = await runtimeSource();
    expect(without.codexCatalog).toBeNull();
    expect((await runtimeSource()).codexCatalog).toBeNull();
    expect(builds).toBe(2);
    setMemberRuntimeCodexCatalog(async () => ({
      path: bunFile,
      sha256: "catalog",
    }));
    const kept = await runtimeSource();
    expect(kept.codexCatalog).toEqual({ path: bunFile, sha256: "catalog" });
    expect(kept.hash).not.toBe(without.hash);
    expect(await runtimeSource()).toBe(kept);
    expect(builds).toBe(3);
    setMemberRuntimeDeps({
      ...deps,
      codexCatalog: async () => {
        throw new Error("codex did not run");
      },
    });
    const failed = await runtimeSource();
    expect(failed.codexCatalog).toBeNull();
    expect(failed.codexHook).toEqual({ path: bunFile, sha256: "hook" });
  });

  it("is never built by an office with no isolated member", async () => {
    const state = counting();
    rmSync(memberOsUsersPath(), { force: true });
    reloadMemberOsUsers();
    try {
      await connectMemberHosts();
      expect(state.builds).toBe(0);
    } finally {
      resetMemberHosts();
    }
  });
});

// Slice 2d-ii of task b94dfd25: the copy of the office's CA bundle in a
// member's share. It holds certificates only: the office CA's key must never
// reach a share, in any PEM form.
describe("writeMemberCaBundle", () => {
  const CERT =
    "-----BEGIN CERTIFICATE-----\nMIIBfake\n-----END CERTIFICATE-----\n";
  const bundle = () => join(share, "secrets", "ca-bundle.pem");

  it("writes the text, 0644 in a 0755 secrets folder, and the share check passes", async () => {
    await writeMemberCaBundle(share, CERT + CERT);
    expect(readFileSync(bundle(), "utf8")).toBe(CERT + CERT);
    expect(modeOf(bundle())).toBe(0o644);
    expect(modeOf(dirname(bundle()))).toBe(0o755);
    expect(readdirSync(dirname(bundle()))).toEqual(["ca-bundle.pem"]);
    expect(
      checkMemberShare({
        share,
        officeUid: process.getuid!(),
        memberGid: GID,
        probe,
      }),
    ).toEqual({ ok: true });
  });

  const keys: [string, string][] = [
    ["a PKCS#8 key", "PRIVATE KEY"],
    ["an EC key", "EC PRIVATE KEY"],
    ["an RSA key", "RSA PRIVATE KEY"],
    ["an encrypted key", "ENCRYPTED PRIVATE KEY"],
    ["another block", "PUBLIC KEY"],
  ];
  for (const [what, label] of keys)
    it(`writes nothing for a bundle with ${what}, and keeps the copy it had`, async () => {
      await writeMemberCaBundle(share, CERT);
      const pem = `${CERT}-----BEGIN ${label}-----\nfake\n-----END ${label}-----\n`;
      await expectRejection(writeMemberCaBundle(share, pem), /certificates/);
      expect(readFileSync(bundle(), "utf8")).toBe(CERT);
      expect(readdirSync(dirname(bundle()))).toEqual(["ca-bundle.pem"]);
    });

  it("writes nothing for a text with no certificate", async () => {
    await expectRejection(
      writeMemberCaBundle(share, "nothing\n"),
      /certificates/,
    );
    expect(existsSync(bundle())).toBe(false);
  });
});
