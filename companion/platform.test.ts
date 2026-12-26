// Installing the companion per platform (task 545c377a): its folder (where
// the pairing and the grants live), the copy of itself, and the start at
// every sign-in. The Mac LaunchAgent is read back by an independent plist
// parser (Python's plistlib), not by the code that wrote it.
import { test, expect, afterAll, spyOn } from "bun:test";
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
  RESTART_EVERY_MINUTES,
  RESTART_TASK_NAME,
  companionHome,
  createPlatform,
  launchAgentPlist,
  terminalHandOver,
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

test("the LaunchAgent starts the companion itself at login, once, in the member's window session", () => {
  // A path with spaces and XML specials stays one argument, as written.
  const exe =
    "/Users/mom <&> co/Library/Application Support/Isomux/companion/isomux-companion";
  const plist = parsePlist(launchAgentPlist(exe));
  expect(plist.Label).toBe(LAUNCH_AGENT_LABEL);
  // No Terminal: the companion lives in the menu bar.
  expect(plist.ProgramArguments).toEqual([exe]);
  expect(plist.RunAtLoad).toBe(true);
  // launchd starts it again after a crash (a non-zero exit or a signal),
  // never after an exit 0: Stop agent use and Unpair stay stopped.
  expect(plist.KeepAlive).toEqual({ SuccessfulExit: false });
  // It serves live agent calls: no background throttling.
  expect(plist.ProcessType).toBe("Interactive");
  // Its menu bar icon and windows need the window server.
  expect(plist.LimitLoadToSessionType).toBe("Aqua");
});

// Opened from Finder, the downloaded program runs in a Terminal window.
const MAC_EXE = "/Users/mom/Downloads/isomux companion/isomux-companion";
// A compiled program's argv: "bun", then its own virtual path.
const PLAIN = ["bun", "/$bunfs/root/isomux-companion"];

test("Mac: a plain start in Terminal starts the program itself again, with nothing else", () => {
  expect(
    terminalHandOver({
      platform: "darwin",
      argv: PLAIN,
      isTTY: true,
      execPath: MAC_EXE,
    }),
  ).toEqual([MAC_EXE]);
});

test.each([
  ["not in a terminal (LaunchAgent, update restart)", { isTTY: false }],
  ["--unpair", { argv: [...PLAIN, "--unpair"] }],
  ["--build", { argv: [...PLAIN, "--build"] }],
  ["any other flag", { argv: [...PLAIN, "--verbose"] }],
  ["Windows", { platform: "win32" as const }],
  ["Linux", { platform: "linux" as const }],
  [
    "a run from source (bun itself)",
    {
      execPath: "/Users/mom/.bun/bin/bun",
      argv: ["/Users/mom/.bun/bin/bun", "/src/isomux/companion/main.ts"],
    },
  ],
])("no Terminal hand-over: %s", (_name, change) => {
  expect(
    terminalHandOver({
      platform: "darwin",
      argv: PLAIN,
      isTTY: true,
      execPath: MAC_EXE,
      ...change,
    }),
  ).toBeNull();
});

function macRig(
  name: string,
  execName = "isomux-companion",
  log?: (line: string) => void,
) {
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
    log,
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
  // The update's restart loads this file when launchd has no job yet.
  expect(rig.platform.launchAgentPlist).toBe(rig.plistPath);
  expect(
    parsePlist(readFileSync(rig.plistPath, "utf8")).ProgramArguments,
  ).toEqual([installed]);
});

test("Mac install from the installed copy itself keeps it and rewrites the LaunchAgent", async () => {
  const rig = macRig("again");
  await rig.platform.install();
  const again = createPlatform({
    platform: "darwin",
    home: rig.home,
    launchAgents: rig.launchAgents,
    execPath: rig.platform.installedExe,
    run: () => Promise.resolve(0),
  });
  // A LaunchAgent of a companion before the menu bar (545c377a) converges
  // at the next start.
  writeFileSync(
    rig.plistPath,
    launchAgentPlist(rig.platform.installedExe).replace(
      "<array>",
      "<array>\n    <string>/usr/bin/open</string>\n    <string>-a</string>\n    <string>Terminal</string>",
    ),
  );
  expect(
    parsePlist(readFileSync(rig.plistPath, "utf8")).ProgramArguments,
  ).toContain("Terminal");
  await again.install();
  expect(readFileSync(rig.plistPath, "utf8")).toBe(
    launchAgentPlist(again.installedExe),
  );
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

// Task 047761b1: an unpair goes on, whatever file it cannot remove.
test.skipIf(process.getuid?.() === 0)(
  "Mac uninstall with a plist it cannot remove: it empties it, or logs why it cannot, and never fails",
  async () => {
    const sleep = spyOn(Bun, "sleepSync").mockImplementation(() => {});
    try {
      for (const writable of [true, false]) {
        const logged: string[] = [];
        const rig = macRig("held", undefined, (line) => logged.push(line));
        await rig.platform.install();
        const before = readFileSync(rig.plistPath, "utf8");
        chmodSync(rig.plistPath, writable ? 0o600 : 0o400);
        chmodSync(rig.launchAgents, 0o500);
        try {
          await rig.platform.uninstall();
          expect(readFileSync(rig.plistPath, "utf8")).toBe(
            writable ? "" : before,
          );
          expect(logged).toHaveLength(writable ? 0 : 1);
        } finally {
          chmodSync(rig.launchAgents, 0o700);
        }
      }
    } finally {
      sleep.mockRestore();
    }
  },
);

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

// Windows (task d6bc1f48): the Run entry starts the companion at sign-in,
// and a per-user scheduled task starts it again every RESTART_EVERY_MINUTES
// when its last run ended with no stop (its watchdog went with it). The
// task's XML is read back by an independent XML parser (Python's
// ElementTree), not by the code that wrote it.
function parseTaskXml(bytes: Buffer): Record<string, string> {
  const child = Bun.spawnSync(
    [
      "python3",
      "-I",
      "-c",
      `import json,sys,xml.etree.ElementTree as ET
raw=sys.stdin.buffer.read()
assert raw[:2]==b"\\xff\\xfe", "no UTF-16 LE BOM"
root=ET.fromstring(raw[2:].decode("utf-16-le"))
out={}
def walk(e,path):
    tag=e.tag.split("}")[-1]
    p=path+"/"+tag if path else tag
    if len(e)==0: out[p]=(e.text or "").strip()
    for c in e: walk(c,p)
walk(root,"")
print(json.dumps(out))`,
    ],
    { stdin: bytes, stdout: "pipe", stderr: "pipe" },
  );
  if (child.exitCode !== 0)
    throw new Error("not task XML: " + child.stderr.toString());
  return JSON.parse(child.stdout.toString()) as Record<string, string>;
}

function windowsRig(
  name: string,
  codes: {
    schtasks?: number;
    // Instead of the exit code: a code for this call, or an error it throws.
    answer?: (call: number) => number;
  } = {},
) {
  // A user name that XML must escape.
  const root = mkdtempSync(join(dir, `${name}-`));
  const home = join(root, "Tom & Jerry <x>", "companion");
  const downloads = join(root, "Downloads");
  mkdirSync(downloads);
  const execPath = join(downloads, "isomux-companion.exe");
  writeFileSync(execPath, "companion program bytes");
  const calls: string[][] = [];
  const logged: string[] = [];
  // The task file as schtasks reads it, during the call.
  const taskFiles: Buffer[] = [];
  const platform = createPlatform({
    platform: "win32",
    home,
    execPath,
    run: (cmd) => {
      calls.push(cmd);
      const schtasks = /schtasks\.exe$/i.test(cmd[0] ?? "");
      const xmlAt = cmd.findIndex((a) => a.toUpperCase() === "/XML");
      const file = cmd[xmlAt + 1];
      if (schtasks && xmlAt > 0 && file) taskFiles.push(readFileSync(file));
      if (codes.answer) return Promise.resolve(codes.answer(calls.length - 1));
      return Promise.resolve(schtasks ? (codes.schtasks ?? 0) : 0);
    },
    log: (line) => logged.push(line),
  });
  const schtasks = () =>
    calls.filter((c) => /schtasks\.exe$/i.test(c[0] ?? ""));
  const upper = (c: string[]) => c.map((a) => a.toUpperCase());
  const after = (c: string[], flag: string) => c[upper(c).indexOf(flag) + 1];
  return { home, calls, logged, taskFiles, platform, schtasks, upper, after };
}

test("Windows install: the Run entry starts the companion at sign-in as a quiet start, and a scheduled task checks it every few minutes", async () => {
  const rig = windowsRig("win-install");
  const exe = rig.platform.installedExe;
  await rig.platform.install();
  expect(existsSync(exe)).toBe(true);

  // The Run entry's value: the installed program, quoted, with --sign-in.
  const runEntry = rig.calls.find(
    (c) => c.includes("add") && c.some((a) => /\\CurrentVersion\\Run$/.test(a)),
  );
  expect(runEntry).toBeDefined();
  expect(rig.after(runEntry ?? [], "/D")).toBe(`"${exe}" --sign-in`);

  // One task, created over any older one, from an XML file.
  const creates = rig
    .schtasks()
    .filter((c) => rig.upper(c).includes("/CREATE"));
  expect(creates).toHaveLength(1);
  const create = creates[0] ?? [];
  expect(rig.after(create, "/TN")).toBe(RESTART_TASK_NAME);
  expect(rig.upper(create)).toContain("/F");
  // The file lives in the companion's folder, and is gone after the call.
  const file = rig.after(create, "/XML") ?? "";
  expect(file.startsWith(rig.home)).toBe(true);
  expect(existsSync(file)).toBe(false);

  expect(rig.taskFiles).toHaveLength(1);
  const task = parseTaskXml(rig.taskFiles[0] ?? Buffer.alloc(0));
  // Runs the installed program with --restart (the escaped path read back
  // whole).
  expect(task["Task/Actions/Exec/Command"]).toBe(exe);
  expect(task["Task/Actions/Exec/Arguments"]).toBe("--restart");
  // Every RESTART_EVERY_MINUTES from a moment in the past, with no end.
  expect(task["Task/Triggers/TimeTrigger/Repetition/Interval"]).toBe(
    `PT${RESTART_EVERY_MINUTES}M`,
  );
  expect(task["Task/Triggers/TimeTrigger/Repetition/Duration"]).toBeUndefined();
  expect(task["Task/Triggers/TimeTrigger/EndBoundary"]).toBeUndefined();
  const start = Date.parse(
    task["Task/Triggers/TimeTrigger/StartBoundary"] ?? "",
  );
  expect(start).toBeLessThan(Date.now());
  expect(task["Task/Triggers/TimeTrigger/Enabled"] ?? "true").toBe("true");
  // Only while the member is signed in, in their session, with their rights.
  expect(task["Task/Principals/Principal/LogonType"]).toBe("InteractiveToken");
  expect(task["Task/Principals/Principal/RunLevel"]).toBe("LeastPrivilege");
  // A companion it started runs as long as it likes, on battery too, at
  // normal priority, and one at a time.
  const settings = (key: string) => task[`Task/Settings/${key}`];
  expect(settings("ExecutionTimeLimit")).toBe("PT0S");
  expect(settings("DisallowStartIfOnBatteries")).toBe("false");
  expect(settings("StopIfGoingOnBatteries")).toBe("false");
  expect(settings("MultipleInstancesPolicy")).toBe("IgnoreNew");
  expect(settings("Priority")).toBe("4");
  // A missed check is not made up later (the next one comes in minutes).
  expect(settings("StartWhenAvailable") ?? "false").toBe("false");
  expect(settings("Enabled") ?? "true").toBe("true");
});

test("Windows install: a failed schtasks does not stop the install, and leaves no task file", async () => {
  const rig = windowsRig("win-fail", { schtasks: 1 });
  await rig.platform.install();
  const file = rig.after(rig.schtasks()[0] ?? [], "/XML") ?? "";
  expect(file).not.toBe("");
  expect(existsSync(file)).toBe(false);
  // The Run entry is still written.
  expect(
    rig.calls.some(
      (c) => rig.after(c, "/D") === `"${rig.platform.installedExe}" --sign-in`,
    ),
  ).toBe(true);
});

test("Windows uninstall deletes the scheduled task as well as the Run entry", async () => {
  const rig = windowsRig("win-uninstall");
  await rig.platform.uninstall();
  const deletes = rig
    .schtasks()
    .filter((c) => rig.upper(c).includes("/DELETE"));
  expect(deletes).toHaveLength(1);
  expect(rig.after(deletes[0] ?? [], "/TN")).toBe(RESTART_TASK_NAME);
  expect(rig.upper(deletes[0] ?? [])).toContain("/F");
  expect(
    rig.calls.some(
      (c) =>
        c.includes("delete") && c.some((a) => /\\CurrentVersion\\Run$/.test(a)),
    ),
  ).toBe(true);
});

// Task 047761b1: the Run entry above all must go, whatever else fails.
test("Windows uninstall with a command that fails: the others still run, and the error is logged", async () => {
  const clean = windowsRig("win-uninstall-clean");
  await clean.platform.uninstall();
  expect(clean.calls.length).toBeGreaterThan(1);
  expect(clean.logged).toEqual([]);

  for (let failed = 0; failed < clean.calls.length; failed++) {
    const rig = windowsRig("win-uninstall-throws", {
      answer: (call) => {
        if (call === failed) throw new Error(`failed:${call}`);
        return 0;
      },
    });
    await rig.platform.uninstall();
    expect(rig.calls).toEqual(clean.calls);
    expect(rig.logged).toHaveLength(1);
    expect(rig.logged[0]).toContain(`failed:${failed}`);
  }
});

// A Run entry or task that stays starts the companion again, so its exit code
// leaves a trace.
test("Windows uninstall logs a non-zero exit code for the Run entry and for the task", async () => {
  const rig = windowsRig("win-uninstall-codes", { answer: () => 1 });
  await rig.platform.uninstall();
  expect(rig.logged.length).toBeGreaterThanOrEqual(2);
});
