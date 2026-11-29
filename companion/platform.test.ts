// Installing the companion per platform (task 545c377a): its folder (where
// the pairing and the grants live), the copy of itself, and the start at
// every sign-in. The Mac LaunchAgent is read back by an independent plist
// parser (Python's plistlib), not by the code that wrote it.
import { test, expect, afterAll } from "bun:test";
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
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  LAUNCH_AGENT_LABEL,
  companionHome,
  createPlatform,
  launchAgentPlist,
} from "./platform";

const dir = mkdtempSync(join(tmpdir(), "companion-platform-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function parsePlist(text: string): Record<string, unknown> {
  const child = Bun.spawnSync(
    [
      "python3",
      "-I",
      "-c",
      "import json,plistlib,sys; print(json.dumps(plistlib.loads(sys.stdin.buffer.read())))",
    ],
    { stdin: Buffer.from(text), stdout: "pipe", stderr: "pipe" },
  );
  if (child.exitCode !== 0)
    throw new Error("not a plist: " + child.stderr.toString());
  return JSON.parse(child.stdout.toString()) as Record<string, unknown>;
}

test("the companion's folder: Application Support on the Mac, LOCALAPPDATA on Windows", () => {
  expect(companionHome("darwin", {}, "/Users/mom")).toBe(
    "/Users/mom/Library/Application Support/Isomux/companion",
  );
  // Where today's Windows companions keep their pairing and grants.
  expect(
    companionHome(
      "win32",
      { LOCALAPPDATA: "C:\\Users\\mom\\AppData\\Local" },
      "C:\\Users\\mom",
    ),
  ).toBe(join("C:\\Users\\mom\\AppData\\Local", "Isomux", "companion"));
});

test("the LaunchAgent opens the companion in Terminal at login, once", () => {
  // A path with spaces and XML specials stays one argument, as written.
  const exe =
    "/Users/mom <&> co/Library/Application Support/Isomux/companion/isomux-companion";
  const plist = parsePlist(launchAgentPlist(exe));
  expect(plist.Label).toBe(LAUNCH_AGENT_LABEL);
  expect(plist.ProgramArguments).toEqual([
    "/usr/bin/open",
    "-a",
    "Terminal",
    exe,
  ]);
  expect(plist.RunAtLoad).toBe(true);
  // `open` exits at once: KeepAlive would open Terminal windows in a loop.
  expect("KeepAlive" in plist).toBe(false);
});

function macRig(name: string, execName = "isomux-companion") {
  const root = mkdtempSync(join(dir, `${name}-`));
  const home = join(root, "home");
  const launchAgents = join(root, "LaunchAgents");
  const downloads = join(root, "Downloads");
  mkdirSync(downloads);
  const execPath = join(downloads, execName);
  writeFileSync(execPath, "companion program bytes");
  chmodSync(execPath, 0o755);
  const calls: string[][] = [];
  const platform = createPlatform({
    platform: "darwin",
    home,
    launchAgents,
    execPath,
    run: (cmd) => {
      calls.push(cmd);
      return Promise.resolve(0);
    },
  });
  const plistPath = join(launchAgents, `${LAUNCH_AGENT_LABEL}.plist`);
  return { home, launchAgents, execPath, calls, platform, plistPath };
}

test("Mac install: the program is copied into its folder, unquarantined, and starts at every login", async () => {
  const rig = macRig("install");
  await rig.platform.install();
  const installed = rig.platform.installedExe;
  expect(installed).toBe(join(rig.home, "isomux-companion"));
  expect(readFileSync(installed, "utf8")).toBe("companion program bytes");
  expect(statSync(installed).mode & 0o111).not.toBe(0);
  // The member opened the downloaded file once (Open Anyway); the copy
  // that starts at login must not be blocked again.
  const xattr = rig.calls.find(
    (c) => c[0].endsWith("xattr") && c.includes("com.apple.quarantine"),
  );
  expect(xattr?.at(-1)).toBe(installed);
  expect(readFileSync(rig.plistPath, "utf8")).toBe(launchAgentPlist(installed));
  expect(statSync(rig.plistPath).mode & 0o777).toBe(0o644);
  expect(
    parsePlist(readFileSync(rig.plistPath, "utf8")).ProgramArguments,
  ).toEqual(["/usr/bin/open", "-a", "Terminal", installed]);
});

test("Mac install from the installed copy itself keeps it and writes the LaunchAgent", async () => {
  const rig = macRig("again");
  await rig.platform.install();
  const again = createPlatform({
    platform: "darwin",
    home: rig.home,
    launchAgents: rig.launchAgents,
    execPath: rig.platform.installedExe,
    run: () => Promise.resolve(0),
  });
  rmSync(rig.plistPath);
  await again.install();
  expect(readFileSync(again.installedExe, "utf8")).toBe(
    "companion program bytes",
  );
  expect(existsSync(rig.plistPath)).toBe(true);
});

test("Mac install run by bun (development) installs nothing", async () => {
  const rig = macRig("dev", "bun");
  await rig.platform.install();
  expect(existsSync(rig.platform.installedExe)).toBe(false);
  expect(existsSync(rig.plistPath)).toBe(false);
});

test("Mac uninstall removes the start at login, and is safe to run twice", async () => {
  const rig = macRig("uninstall");
  await rig.platform.install();
  expect(existsSync(rig.plistPath)).toBe(true);
  await rig.platform.uninstall();
  expect(existsSync(rig.plistPath)).toBe(false);
  await rig.platform.uninstall();
  expect(existsSync(rig.plistPath)).toBe(false);
});

test("Mac install of a new download replaces the installed program with a new file, never rewrites it in place", async () => {
  // macOS keeps a signed program's code signature per file: a program
  // rewritten in place is killed at its next start ("Code Signature
  // Invalid"). The new bytes go to a new file that is renamed over it.
  const rig = macRig("replace");
  await rig.platform.install();
  const installed = rig.platform.installedExe;
  const first = statSync(installed).ino;
  writeFileSync(rig.execPath, "companion program bytes, version 2");
  await rig.platform.install();
  expect(readFileSync(installed, "utf8")).toBe(
    "companion program bytes, version 2",
  );
  expect(statSync(installed).ino).not.toBe(first);
  expect(statSync(installed).mode & 0o111).not.toBe(0);
  // Nothing else is left in the companion's folder.
  expect(readdirSync(rig.home)).toEqual(["isomux-companion"]);
});
