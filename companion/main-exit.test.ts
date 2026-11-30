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
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { driverPath } from "./driver";
import { LOCK_FILE } from "./lock";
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

function start(user: string) {
  return Bun.spawn([process.execPath, MAIN], {
    env: { HOME: user, PATH: process.env.PATH ?? "/usr/bin:/bin" },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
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
