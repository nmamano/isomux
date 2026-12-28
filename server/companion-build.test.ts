// The companion builder (task b9cbda78): one build per target, with the
// build id the office compares and serves compiled into the binary. The
// cross-compile is replaced by a plain bundle of companion/main.ts, which is
// then run with --build: the id the builder names is the id the binary prints.
import { afterAll, expect, test } from "bun:test";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { companionBuild, companionBuilder } from "./companion-build";

const root = mkdtempSync(join(tmpdir(), "companion-build-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const REPO = resolve(import.meta.dir, "..");

// A scratch HOME: the companion keeps its lock and config under it.
const home = join(root, "home");
mkdirSync(home, { recursive: true });

// Runs a command with a time limit and at most 64 KB of output kept: a
// companion that does not know --build waits for a pairing key forever.
async function run(cmd: string[], cwd = REPO) {
  const child = Bun.spawn(cmd, {
    cwd,
    env: { ...process.env, HOME: home },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const timer = setTimeout(() => child.kill(), 10_000);
  const read = async (stream: ReadableStream<Uint8Array>) => {
    let text = "";
    const decoder = new TextDecoder();
    for await (const chunk of stream) {
      text += decoder.decode(chunk);
      if (text.length > 65_536) {
        child.kill();
        break;
      }
    }
    return text;
  };
  const [stdout, stderr] = await Promise.all([
    read(child.stdout),
    read(child.stderr),
  ]);
  const code = await child.exited;
  clearTimeout(timer);
  return { code, stdout, stderr };
}

// The builder's command, as a bundle for this machine: no --compile and no
// flag of a Windows executable, target bun, and the output next to the
// outfile as .js.
async function bundle(cmd: string[]) {
  const outfile = cmd[cmd.indexOf("--outfile") + 1];
  const js = `${outfile}.js`;
  const plain = cmd
    .filter((arg) => arg !== "--compile" && !arg.startsWith("--windows-"))
    .map((arg) =>
      arg === outfile ? js : arg.startsWith("--target=") ? "--target=bun" : arg,
    );
  const result = await run(plain);
  if (result.code === 0) copyFileSync(js, outfile);
  return { code: result.code, stderr: result.stderr };
}

test("the build id goes into the binary: it prints the id the builder names", async () => {
  const commands: string[][] = [];
  const build = companionBuilder(join(root, "a"), (cmd) => {
    commands.push(cmd);
    return bundle(cmd);
  });
  const binary = await build("windows-x64");
  expect(binary).not.toBeNull();
  expect(binary!.build).toBe(companionBuild());
  expect(binary!.build).toMatch(/^[0-9a-f]{16}$/);
  expect(commands[0]).toContain("--target=bun-windows-x64");
  const printed = await run(
    [process.execPath, `${binary!.path}.js`, "--build"],
    root,
  );
  expect(printed.code).toBe(0);
  expect(printed.stdout.trim()).toBe(binary!.build);
  // Run from source, the companion says it is a dev build.
  const dev = await run([process.execPath, "companion/main.ts", "--build"]);
  expect(dev.code).toBe(0);
  expect(dev.stdout.trim()).toBe("dev");
}, 30_000);

test("one build per target, kept; a failed build is not kept; builds from before targets go", async () => {
  const state = join(root, "b");
  // A build from before targets: <state>/companion/<key>.
  const flat = join(state, "companion", "0123456789abcdef");
  mkdirSync(flat, { recursive: true });
  const commands: string[][] = [];
  let fail = false;
  const build = companionBuilder(state, async (cmd) => {
    commands.push(cmd);
    if (fail) return { code: 1, stderr: "fixture failure" };
    const outfile = cmd[cmd.indexOf("--outfile") + 1];
    await Bun.write(outfile, "binary");
    return { code: 0, stderr: "" };
  });
  const win = await build("windows-x64");
  const mac = await build("darwin-arm64");
  expect(commands.map((c) => c.find((a) => a.startsWith("--target=")))).toEqual(
    ["--target=bun-windows-x64", "--target=bun-darwin-arm64"],
  );
  expect(win!.path).not.toBe(mac!.path);
  expect(win!.path.endsWith(".exe")).toBe(true);
  expect(mac!.path.endsWith(".exe")).toBe(false);
  expect(win!.build).toBe(mac!.build);
  expect(existsSync(flat)).toBe(false);
  // Kept: the next request builds nothing.
  expect(await build("windows-x64")).toEqual(win);
  expect(await build("darwin-arm64")).toEqual(mac);
  expect(commands).toHaveLength(2);
  expect(existsSync(win!.path) && existsSync(mac!.path)).toBe(true);

  const other = companionBuilder(join(root, "c"), async (cmd) => {
    commands.push(cmd);
    return fail ? { code: 1, stderr: "fixture failure" } : bundleStub(cmd);
  });
  fail = true;
  expect(await other("windows-x64")).toBeNull();
  fail = false;
  expect(await other("windows-x64")).not.toBeNull();
  expect(commands).toHaveLength(4);
});

async function bundleStub(cmd: string[]) {
  await Bun.write(cmd[cmd.indexOf("--outfile") + 1], "binary");
  return { code: 0, stderr: "" };
}

// Bun unpacks the fetched runtime of a target in its current folder, and the
// office's user cannot write the code folder of a container image (task
// 26bd4305). The stand-in for Bun writes its current folder as the binary.
test("the build runs inside the state folder, not in the code folder", async () => {
  const state = join(root, "cwd");
  mkdirSync(state);
  const standIn = join(root, "bun-stand-in");
  writeFileSync(
    standIn,
    `#!/bin/sh
while [ "$1" != --outfile ]; do shift; done
pwd -P > "$2"
`,
    { mode: 0o755 },
  );
  const bun = process.execPath;
  process.execPath = standIn;
  try {
    const binary = await companionBuilder(state)("darwin-arm64");
    expect(binary).not.toBeNull();
    const cwd = readFileSync(binary!.path, "utf8").trim();
    expect(cwd + sep).toStartWith(realpathSync(state) + sep);
  } finally {
    process.execPath = bun;
  }
});

// Task 9d76155d: the Windows companion is a GUI program. It opens no console
// window (a console program keeps one on the taskbar all the time).
// IMAGE_OPTIONAL_HEADER.Subsystem: 2 is Windows GUI, 3 is Windows console.
function peSubsystem(exe: string): number {
  const bytes = readFileSync(exe);
  expect(bytes.toString("latin1", 0, 2)).toBe("MZ");
  const pe = bytes.readUInt32LE(0x3c);
  expect(bytes.toString("latin1", pe, pe + 4)).toBe("PE\0\0");
  // PE signature (4) + COFF file header (20), then the optional header;
  // Subsystem is at offset 68 in it, for PE32 and PE32+ alike.
  return bytes.readUInt16LE(pe + 24 + 68);
}

test(
  "the built Windows companion is a Windows GUI program",
  async () => {
    const dir = join(root, "gui");
    const bin = await companionBuilder(dir)("windows-x64");
    expect(bin).not.toBeNull();
    expect(peSubsystem(bin!.path)).toBe(2);
  },
  // The first cross-compile on a machine fetches Bun's Windows runtime.
  { timeout: 120_000 },
);
