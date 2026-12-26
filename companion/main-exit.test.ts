// How the companion program ends (task d3f0ca18). On the Mac its LaunchAgent
// has KeepAlive with SuccessfulExit false: launchd starts it again after a
// non-zero exit or a crash, never after an exit 0. So every stop the
// companion makes on purpose, and every stop it tells the member about,
// exits 0; else the member gets the same dialog again every 10 s.
// Runs the real program (companion/main.ts) in a child, here on Linux, with
// a fake Cua Driver at the driver path and an office that does not answer.
import { afterAll, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { driverPath } from "./driver";
import {
  endedWithoutStop,
  LOCK_FILE,
  OS_LOCK_FILE,
  STOPPED_FILE,
} from "./lock";
import { OFFICE_KEEPS_COMPUTER, STILL_PAIRED } from "./shutdown";
import { RESTART_FLAG, SIGN_IN_FLAG, SUPERVISED_FLAG } from "./supervise";
import { companionHome, createPlatform } from "./platform";
import { siblingPath } from "./update";

const root = mkdtempSync(join(tmpdir(), "companion-exit-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const MAIN = join(import.meta.dir, "main.ts");
const linux = process.platform === "linux";

let n = 0;
// A paired companion's folder under a fresh HOME, with a fake driver that
// runs `driver` (a bun script; its markers go next to it).
function paired(driver: string) {
  const user = join(root, String(++n));
  const home = companionHome("linux", {}, user);
  mkdirSync(home, { recursive: true });
  writeFileSync(
    join(home, "office.json"),
    // A closed loopback port: the companion keeps trying to connect.
    JSON.stringify({
      origin: "http://127.0.0.1:9",
      credential: "C".repeat(43),
    }),
  );
  const exe = driverPath(home, "linux");
  mkdirSync(dirname(exe), { recursive: true });
  writeFileSync(exe, `#!${process.execPath}\n${driver}`);
  chmodSync(exe, 0o755);
  return { user, home };
}

function start(
  user: string,
  o: {
    args?: string[];
    env?: Record<string, string>;
    preload?: string;
    stdin?: "ignore" | Blob;
  } = {},
) {
  return Bun.spawn(
    [
      process.execPath,
      ...(o.preload ? ["--preload", o.preload] : []),
      MAIN,
      ...(o.args ?? []),
    ],
    {
      env: { HOME: user, PATH: process.env.PATH ?? "/usr/bin:/bin", ...o.env },
      stdin: o.stdin ?? "ignore",
      stdout: "pipe",
      stderr: "pipe",
    },
  );
}

// A driver that answers MCP, so the companion runs on to the office. It
// writes <driver>-ready once the companion's MCP session is up.
const MCP_DRIVER = `
const fs = require("node:fs");
const marker = process.argv[1];
let buf = "";
process.stdin.on("data", (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf("\\n")) >= 0) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    const m = JSON.parse(line);
    if (m.method === "notifications/initialized") fs.writeFileSync(marker + "-ready", "");
    if (m.id !== undefined)
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "fake", version: "1" } } }) + "\\n");
  }
});
process.stdin.on("end", () => process.exit(0));
`;

// The same, but once the companion stops it (the ordered stop has begun) it
// writes <driver>-stopping and holds the stop until <driver>-go is there. The
// companion kills it after 2 s.
const HELD_DRIVER = MCP_DRIVER.replace(
  `process.stdin.on("end", () => process.exit(0));`,
  `process.stdin.on("end", () => {
  fs.writeFileSync(marker + "-stopping", "");
  setInterval(() => { if (fs.existsSync(marker + "-go")) process.exit(0); }, 10);
});`,
);

async function until(done: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (!done() && Date.now() < end) await Bun.sleep(20);
  return done();
}

test.skipIf(!linux)(
  "a fatal error is told to the member and exits 0: launchd does not start it again",
  async () => {
    // The driver dies before it answers: the driver start fails.
    const c = paired(
      `require("node:fs").writeFileSync(process.argv[1] + "-ran", ""); process.exit(3);`,
    );
    const child = start(c.user);
    const code = await child.exited;
    // The driver phase was reached, and the ordered stop ran (it frees the
    // lock).
    expect(existsSync(driverPath(c.home, "linux") + "-ran")).toBe(true);
    expect(existsSync(join(c.home, LOCK_FILE))).toBe(false);
    expect(code).toBe(0);
  },
);

test.skipIf(!linux)(
  "a quit (SIGTERM, as Activity Monitor's Quit and logout send) while it runs exits 0",
  async () => {
    const c = paired(MCP_DRIVER);
    const child = start(c.user);
    const ready = driverPath(c.home, "linux") + "-ready";
    // Precondition: the companion runs, past the driver start.
    expect(await until(() => existsSync(ready), 4000)).toBe(true);
    expect(existsSync(join(c.home, LOCK_FILE))).toBe(true);
    child.kill("SIGTERM");
    const code = await child.exited;
    expect(existsSync(join(c.home, LOCK_FILE))).toBe(false);
    expect(code).toBe(0);
  },
);

test.skipIf(!linux)(
  "an error before the companion can stop in order exits 0 too",
  async () => {
    const user = join(root, String(++n));
    mkdirSync(user);
    // The companion's folder cannot be made: ~/.local is a file.
    writeFileSync(join(user, ".local"), "");
    const child = start(user);
    const code = await child.exited;
    // Precondition: the program ran its own error path (it said why), not
    // a crash before it.
    const out = await new Response(child.stdout).text();
    const err = await new Response(child.stderr).text();
    expect(out).toContain("ENOTDIR");
    expect(err).not.toContain("error:");
    expect(code).toBe(0);
  },
);

test.skipIf(!linux)(
  "a start that cannot remove the binary left from the last update still runs (task 6d811e71)",
  async () => {
    // On Windows the old watchdog runs from isomux-companion.old.exe for a
    // moment after an update, so the new companion cannot delete it. Here a
    // non-empty directory stands in: rmSync without recursive throws on it.
    const c = paired(MCP_DRIVER);
    const installed = createPlatform({
      platform: "linux",
      home: c.home,
      execPath: process.execPath,
      run: async () => 0,
    }).installedExe;
    const old = siblingPath(installed, "old");
    mkdirSync(join(old, "held"), { recursive: true });
    const child = start(c.user);
    const ready = driverPath(c.home, "linux") + "-ready";
    // The companion runs on, past the driver start.
    const reached = await until(() => existsSync(ready), 4000);
    child.kill("SIGTERM");
    expect(await child.exited).toBe(0);
    // Precondition: the .old was still there to fail on.
    expect(existsSync(join(old, "held"))).toBe(true);
    expect(reached).toBe(true);
  },
);

// Task d6bc1f48: every exit 0 is a stop on purpose and removes LOCK_FILE, so
// a LOCK_FILE left behind tells the next start (and Windows' scheduled task,
// which starts the companion again only then) that the last run ended with
// no stop. An error the companion tells the member before it can stop in
// order must not leave it: the task would start it again, and show the same
// dialog, every few minutes.
test.skipIf(!linux)(
  "an error after the lock and before the ordered stop frees the lock",
  async () => {
    const user = join(root, String(++n));
    const home = companionHome("linux", {}, user);
    mkdirSync(home, { recursive: true });
    // Not paired: the companion asks for a key (stdin on Linux), then
    // clears the grants, which fails: grants.json.tmp cannot be written.
    mkdirSync(join(home, "grants.json.tmp"));
    const child = start(user, {
      stdin: new Blob(["http://127.0.0.1:9#abc\n"]),
    });
    const code = await child.exited;
    const out = await new Response(child.stdout).text();
    // Precondition: it took the key and failed on the grants, in main's own
    // error path.
    expect(out).toContain("EISDIR");
    expect(code).toBe(0);
    expect(existsSync(join(home, LOCK_FILE))).toBe(false);
  },
);

// The last log line's time, as the activity log writes times (the
// companion runs with TZ=UTC).
const LAST_LINE = new Date(Date.UTC(2026, 0, 2, 3, 4, 5));
const LAST_LINE_TEXT = "2026-01-02 03:04:05";

// A paired companion whose last run was killed: LOCK_FILE names a pid that
// does not run, and the activity log was last written at LAST_LINE.
async function killedBefore() {
  const c = paired(MCP_DRIVER);
  const gone = Bun.spawn(["true"]);
  await gone.exited;
  writeFileSync(join(c.home, LOCK_FILE), String(gone.pid));
  const logFile = join(c.home, "activity.log");
  writeFileSync(logFile, "an earlier line\n");
  utimesSync(logFile, LAST_LINE, LAST_LINE);
  return { ...c, logFile };
}

// Runs the companion until its driver is up, then quits it (SIGTERM, a stop
// that frees the lock).
async function runOnce(
  c: { user: string; home: string },
  args: string[] = [],
): Promise<void> {
  const ready = driverPath(c.home, "linux") + "-ready";
  rmSync(ready, { force: true });
  const child = start(c.user, { args, env: { TZ: "UTC" } });
  const reached = await until(() => existsSync(ready), 4000);
  child.kill("SIGTERM");
  expect(await child.exited).toBe(0);
  expect(reached).toBe(true);
  expect(existsSync(join(c.home, LOCK_FILE))).toBe(false);
}

const linesWith = (file: string, text: string) =>
  readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.includes(text)).length;

test.skipIf(!linux)(
  "a start after a run that ended with no stop logs it once, with the time of the last log line",
  async () => {
    const c = await killedBefore();
    await runOnce(c);
    expect(linesWith(c.logFile, LAST_LINE_TEXT)).toBe(1);
    // The last run stopped in order: the next start logs nothing of the
    // kind.
    utimesSync(c.logFile, LAST_LINE, LAST_LINE);
    await runOnce(c);
    expect(linesWith(c.logFile, LAST_LINE_TEXT)).toBe(1);
  },
);

test.skipIf(!linux)(
  "a child of the watchdog does not log it: the watchdog has logged the end already",
  async () => {
    const c = await killedBefore();
    await runOnce(c, [SUPERVISED_FLAG]);
    expect(linesWith(c.logFile, LAST_LINE_TEXT)).toBe(0);
    // Precondition: the run wrote to the log.
    expect(readFileSync(c.logFile, "utf8").split("\n").length).toBeGreaterThan(
      2,
    );
  },
);

const holderScript = join(import.meta.dir, "test-fixtures", "lock-holder.ts");

test.skipIf(!linux)(
  "the Run entry's and the scheduled task's starts say nothing when a companion runs; a start by hand says so",
  async () => {
    const c = paired(MCP_DRIVER);
    const holder = Bun.spawn([process.execPath, holderScript, c.home], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "inherit",
    });
    try {
      const reader = holder.stdout.getReader();
      const first = await reader.read();
      expect(new TextDecoder().decode(first.value)).toContain('"took":true');
      const logFile = join(c.home, "activity.log");
      for (const flag of [SIGN_IN_FLAG, RESTART_FLAG]) {
        const child = start(c.user, { args: [flag] });
        expect(await child.exited).toBe(0);
        expect(await new Response(child.stdout).text()).toBe("");
        expect(existsSync(logFile)).toBe(false);
      }
      // A double-click: the member is told it already runs.
      const byHand = start(c.user);
      expect(await byHand.exited).toBe(0);
      expect((await new Response(byHand.stdout).text()).trim()).not.toBe("");
      // The holder still runs and holds the lock.
      expect(readFileSync(join(c.home, LOCK_FILE), "utf8")).toBe(
        String(holder.pid),
      );
    } finally {
      holder.kill();
      await holder.exited;
    }
  },
);

// An error no code catches (a throw in a callback, a rejection with no
// handler): Bun printed it to stderr, which the Windows watchdog drops. The
// companion logs it and exits non-zero, so the watchdog or launchd starts it
// again.
test.skipIf(!linux)(
  "an uncaught error or unhandled rejection is logged and exits non-zero",
  async () => {
    for (const kind of ["throw", "reject"]) {
      const c = paired(MCP_DRIVER);
      const token = `crash-${kind}-${crypto.randomUUID()}`;
      const child = start(c.user, {
        preload: join(import.meta.dir, "test-fixtures", "crash-after-ready.ts"),
        env: {
          CRASH_AFTER: driverPath(c.home, "linux") + "-ready",
          CRASH_KIND: kind,
          CRASH_TOKEN: token,
        },
      });
      const code = await Promise.race([
        child.exited,
        Bun.sleep(2000).then(() => "timeout" as const),
      ]);
      if (code === "timeout") child.kill("SIGKILL");
      // Precondition: the companion reached its driver before the error.
      expect(existsSync(driverPath(c.home, "linux") + "-ready")).toBe(true);
      expect(code).not.toBe("timeout");
      expect(code).not.toBe(0);
      expect(linesWith(join(c.home, "activity.log"), token)).toBe(1);
    }
  },
);

// Task 047761b1: a Stop or an Unpair stays, whatever file cannot be removed.
// Exit 0 keeps the watchdog and launchd from a new start, and
// endedWithoutStop false keeps Windows' scheduled task from one. A folder with
// mode 0500 stands in for a file held by a virus scanner.
const noRoot = test.skipIf(!linux || process.getuid?.() === 0);

noRoot.each([
  ["can only be emptied", 0o600],
  // STOPPED_FILE is there already, since the folder takes no new file.
  ["can be neither removed nor emptied", 0o400],
])(
  "a stop whose companion.pid %s exits 0, and nothing starts the companion again",
  async (_name, mode) => {
    const c = paired(MCP_DRIVER);
    const child = start(c.user);
    const ready = driverPath(c.home, "linux") + "-ready";
    const lock = join(c.home, LOCK_FILE);
    try {
      expect(await until(() => existsSync(ready), 4000)).toBe(true);
      expect(readFileSync(lock, "utf8")).toBe(String(child.pid));
      writeFileSync(join(c.home, STOPPED_FILE), "");
      chmodSync(lock, mode);
      chmodSync(c.home, 0o500);
      child.kill("SIGTERM");
      expect(await child.exited).toBe(0);
      // Precondition: the file could not be removed.
      expect(existsSync(lock)).toBe(true);
      expect(readFileSync(lock, "utf8")).toBe(
        mode === 0o600 ? "" : String(child.pid),
      );
      expect(endedWithoutStop(c.home)).toBe(false);
    } finally {
      child.kill("SIGKILL");
      chmodSync(c.home, 0o700);
    }
  },
);

test.skipIf(!linux).each(["throw", "reject"])(
  "an error no code catches during a stop (%s) is logged, and the stop goes on to exit 0",
  async (kind) => {
    const c = paired(HELD_DRIVER);
    const driver = driverPath(c.home, "linux");
    const token = `crash-${kind}-${crypto.randomUUID()}`;
    const logFile = join(c.home, "activity.log");
    const child = start(c.user, {
      preload: join(import.meta.dir, "test-fixtures", "crash-after-ready.ts"),
      env: {
        CRASH_AFTER: driver + "-stopping",
        CRASH_KIND: kind,
        CRASH_TOKEN: token,
      },
    });
    try {
      expect(await until(() => existsSync(driver + "-ready"), 4000)).toBe(true);
      child.kill("SIGTERM");
      // The error comes while the stop waits for the driver.
      expect(await until(() => linesWith(logFile, token) > 0, 1500)).toBe(true);
      writeFileSync(driver + "-go", "");
      expect(await child.exited).toBe(0);
      expect(linesWith(logFile, token)).toBe(1);
      expect(existsSync(join(c.home, LOCK_FILE))).toBe(false);
    } finally {
      child.kill("SIGKILL");
    }
  },
);

noRoot.each([
  ["can only be emptied", 0o600],
  ["can be neither removed nor emptied", 0o400],
])(
  "--unpair whose office.json %s says whether the computer is still paired",
  async (_name, mode) => {
    const c = paired("");
    const config = join(c.home, "office.json");
    // The folder takes no new file, so the files of a run are there already.
    for (const name of [LOCK_FILE, OS_LOCK_FILE, "activity.log"])
      writeFileSync(join(c.home, name), "");
    chmodSync(config, mode);
    chmodSync(c.home, 0o500);
    try {
      const child = start(c.user, { args: ["--unpair"] });
      const out = await new Response(child.stdout).text();
      expect(await child.exited).toBe(0);
      const kept = mode === 0o400;
      expect(readFileSync(config, "utf8").includes("credential")).toBe(kept);
      // The last thing it says.
      expect(out.trim().split("\n").at(-1) === STILL_PAIRED).toBe(kept);
    } finally {
      chmodSync(c.home, 0o700);
    }
  },
  10_000,
);

// The refused frame forgets the pairing inside the socket's handler: an error
// there ended the companion non-zero, so it started again and was refused
// again, for ever.
test.skipIf(!linux)(
  "a refused companion that cannot remove its credential stops with exit 0",
  async () => {
    const c = paired(MCP_DRIVER);
    const config = join(c.home, "office.json");
    let hellos = 0;
    const office = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (req, server) =>
        server.upgrade(req) ? undefined : new Response(null, { status: 400 }),
      websocket: {
        message(ws) {
          if (++hellos > 1) return;
          // A non-empty folder: it can be neither removed nor emptied.
          rmSync(config);
          mkdirSync(join(config, "held"), { recursive: true });
          ws.send(JSON.stringify({ kind: "refused" }));
        },
      },
    });
    writeFileSync(
      config,
      JSON.stringify({
        origin: `http://127.0.0.1:${office.port}`,
        credential: "C".repeat(43),
      }),
    );
    const child = start(c.user);
    try {
      expect(await child.exited).toBe(0);
      expect(hellos).toBe(1);
      expect(existsSync(join(config, "held"))).toBe(true);
      expect(existsSync(join(c.home, LOCK_FILE))).toBe(false);
      // The office forgot this computer: nothing to unpair there.
      const out = await new Response(child.stdout).text();
      expect(out).not.toContain(STILL_PAIRED);
      expect(out).not.toContain(OFFICE_KEEPS_COMPUTER);
    } finally {
      child.kill("SIGKILL");
      await office.stop(true);
    }
  },
  10_000,
);
