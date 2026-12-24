// Live tier: the real pinned Cua Driver makes no outbound call when the
// companion starts it. Each run starts the driver under strace with every
// connect() failing (no network; for the Mac proxy, every name lookup), and
// records each try. Runs only with
// ISOMUX_TEST_COMPUTER=1 and CUA_DRIVER_BIN=<path to the pinned cua-driver
// linux binary>, and needs strace. Run it on every new driver pin.
//
// It covers the Rust code the Linux build shares with the Windows and Mac
// builds (`mcp`, the `serve` daemon, `stop`, telemetry, the update check),
// not the code only those builds have.
//
// A case passes only when its control, with the same hold, shows that the
// instrument sees that entry point's call (the update check, telemetry).
import { test, expect, afterAll } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { Subprocess } from "bun";
import { McpClient } from "./mcp";
import {
  CUA_DRIVER_VERSION,
  DRIVER_ENV,
  DRIVER_MCP_ARGS,
  disableDriverUpdateCheck,
} from "./driver";
import { macLaunchCommand, macProxyCommand } from "./driver-daemon";

const BIN = process.env.CUA_DRIVER_BIN;
const STRACE = Bun.which("strace");
const LIVE = process.env.ISOMUX_TEST_COMPUTER === "1" && !!BIN && !!STRACE;
// Long enough for the update check and telemetry: each control must show
// a try inside it.
const HOLD_MS = 2000;
const PATH = "/usr/bin:/bin";
const BUS = `/run/user/${process.getuid?.()}/bus`;

const dir = mkdtempSync(join(tmpdir(), "companion-net-"));
const tracers: Subprocess[] = [];
afterAll(() => {
  for (const t of tracers) t.kill("SIGKILL");
  rmSync(dir, { recursive: true, force: true });
});

let caseCount = 0;
function newCase(name: string): { home: string; log: string; sock: string } {
  const root = join(dir, `${++caseCount}-${name}`);
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  return { home, log: join(root, "strace.log"), sock: join(root, "d.sock") };
}

function pairs(env: Record<string, string>): string[] {
  return Object.entries(env).map(([k, v]) => `${k}=${v}`);
}

// The command line for one traced run: an empty environment except HOME,
// PATH and env (no proxy or other settings from the test's shell), every
// connect() made to fail, and strace's tracees killed when it exits. The Mac
// proxy must connect to its daemon, so there only the send of a name lookup
// fails: no name resolves, and nothing leaves the machine.
function traced(
  c: { home: string; log: string },
  env: Record<string, string>,
  args: string[],
  fail = "connect",
): string[] {
  return [
    "/usr/bin/env",
    "-i",
    `HOME=${c.home}`,
    `PATH=${PATH}`,
    ...pairs(env),
    STRACE!,
    "-f",
    "--kill-on-exit",
    // With -o and a command, strace blocks SIGTERM by default.
    "--interruptible=waiting",
    "-e",
    "trace=execve,connect,sendto,sendmsg,sendmmsg,socket,io_uring_setup",
    "-e",
    `inject=${fail}:error=ENETUNREACH`,
    "-o",
    c.log,
    BIN!,
    ...args,
  ];
}

// strace on SIGTERM writes out its log and, with --kill-on-exit, kills the
// driver (SIGKILL, so the driver writes nothing on its way out).
async function stopTracer(proc: Subprocess): Promise<void> {
  proc.kill("SIGTERM");
  await proc.exited;
}

// Every line of the log that tries to reach anything but the case's own
// socket or the session D-Bus (AT-SPI): an address of another family, a
// Unix socket elsewhere (nscd and systemd-resolved answer name lookups
// there), a socket that is not a Unix socket (raw, or for io_uring), and
// any io_uring.
function outbound(log: string, sock: string): string[] {
  const allowed = new Set([sock, BUS]);
  return readFileSync(log, "utf8")
    .split("\n")
    .filter((line) => {
      if (/resumed>/.test(line)) return false;
      if (/\bio_uring_setup\(/.test(line)) return true;
      const socket = /\bsocket\((\w+)/.exec(line);
      if (socket) return socket[1] !== "AF_UNIX";
      if (!/\b(connect|sendto|sendmsg)\(/.test(line)) return false;
      const families = [...line.matchAll(/sa_family=(\w+)/g)].map((m) => m[1]);
      if (families.some((f) => f !== "AF_UNIX")) return true;
      const paths = [...line.matchAll(/sun_path=(@?)"([^"]*)"/g)];
      return paths.some(([, abstract, p]) => !!abstract || !allowed.has(p!));
    });
}

// The driver started: strace ran the binary.
function ranDriver(log: string): boolean {
  return readFileSync(log, "utf8")
    .split("\n")
    .some((line) => line.includes(`execve("${BIN}"`) && / = 0$/.test(line));
}

async function runMcp(name: string, env: Record<string, string>) {
  const c = newCase(name);
  const client = await McpClient.spawn(traced(c, env, DRIVER_MCP_ARGS), {
    timeoutMs: 10_000,
  });
  // McpClient.spawn resolved: the driver answered initialize.
  await Bun.sleep(HOLD_MS);
  client.close();
  await client.exited;
  return { ran: ranDriver(c.log), tries: outbound(c.log, c.sock) };
}

// The Mac proxy in front of a running daemon. Its calls at the same time all
// get an answer (the daemon takes one at a time).
async function runProxy(name: string, env?: Record<string, string>) {
  const c = newCase(name);
  const daemon = Bun.spawn([BIN!, "serve", "--socket", c.sock], {
    env: { HOME: c.home, PATH, ...DRIVER_ENV },
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
  });
  tracers.push(daemon);
  for (let i = 0; i < 100 && !existsSync(c.sock); i++) await Bun.sleep(50);
  const proxy = macProxyCommand(BIN!, c.sock);
  const client = await McpClient.spawn(
    traced(c, env ?? proxy.env, proxy.cmd.slice(1), "sendmmsg"),
    { timeoutMs: 10_000 },
  );
  const answers = await Promise.all(
    [1, 2, 3, 4].map(() => client.call("check_permissions", { prompt: false })),
  );
  await Bun.sleep(HOLD_MS);
  client.close();
  await client.exited;
  daemon.kill();
  await daemon.exited;
  return {
    ran: ranDriver(c.log),
    answers: answers.length,
    tries: outbound(c.log, c.sock),
  };
}

async function runServe(
  name: string,
  env: Record<string, string>,
  prepare?: (c: { home: string; log: string; sock: string }) => Promise<void>,
) {
  const c = newCase(name);
  await prepare?.(c);
  const proc = Bun.spawn(traced(c, env, ["serve", "--socket", c.sock]), {
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
  });
  tracers.push(proc);
  await Bun.sleep(HOLD_MS);
  const listening = existsSync(c.sock);
  await stopTracer(proc);
  return {
    ran: ranDriver(c.log),
    listening,
    tries: outbound(c.log, c.sock),
  };
}

async function runFinite(
  c: { home: string; log: string; sock: string },
  env: Record<string, string>,
  args: string[],
) {
  const proc = Bun.spawn(traced(c, env, args), {
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
  });
  tracers.push(proc);
  const timer = setTimeout(() => proc.kill("SIGTERM"), 3 * HOLD_MS);
  await proc.exited;
  clearTimeout(timer);
  return { ran: ranDriver(c.log), tries: outbound(c.log, c.sock) };
}

// The env the Mac daemon gets: the `--env` pairs of the companion's `open`.
function macEnv(): Record<string, string> {
  const argv = macLaunchCommand("/x/Isomux.app", "/x/driver.sock");
  return Object.fromEntries(
    argv.flatMap((a, i) => {
      if (argv[i - 1] !== "--env") return [];
      const at = a.indexOf("=");
      return [[a.slice(0, at), a.slice(at + 1)]];
    }),
  );
}

test.skipIf(!LIVE)("the binary under test is the pinned version", async () => {
  const proc = Bun.spawn([BIN!, "--version"], { stdout: "pipe" });
  const out = await new Response(proc.stdout).text();
  expect(await proc.exited).toBe(0);
  expect(out.split(/\s+/)).toContain(CUA_DRIVER_VERSION);
});

test.skipIf(!LIVE)(
  "Windows path: `cua-driver mcp` with the companion's env makes no outbound try",
  async () => {
    const [control, real] = await Promise.all([
      runMcp("mcp-control", { DO_NOT_TRACK: "1" }),
      runMcp("mcp", DRIVER_ENV),
    ]);
    expect(control.ran).toBe(true);
    expect(control.tries.length).toBeGreaterThan(0);
    expect(real.ran).toBe(true);
    expect(real.tries).toEqual([]);
  },
  20_000,
);

test.skipIf(!LIVE)(
  "Mac path: the proxy with the companion's command makes no outbound try, and answers calls made at the same time",
  async () => {
    const [control, real] = await Promise.all([
      runProxy("proxy-control", { DO_NOT_TRACK: "1" }),
      runProxy("proxy"),
    ]);
    expect(control.ran).toBe(true);
    expect(control.tries.length).toBeGreaterThan(0);
    expect(real.ran).toBe(true);
    expect(real.answers).toBe(4);
    expect(real.tries).toEqual([]);
  },
  20_000,
);

test.skipIf(!LIVE)(
  "Mac path: the daemon makes no outbound try, started with the companion's `open` env, or by macOS with no env and the saved config only",
  async () => {
    // macOS can start the app with no `--env` (Screen Recording's Quit &
    // Reopen, a Finder open): then only the config the companion saved
    // turns telemetry and the update check off. Prepared as the companion
    // does: `telemetry disable` at the install, then the start's write.
    let setup: { ran: boolean; tries: string[] } | undefined;
    const prepareSaved = async (c: {
      home: string;
      log: string;
      sock: string;
    }) => {
      setup = await runFinite({ ...c, log: `${c.log}.setup` }, DRIVER_ENV, [
        "telemetry",
        "disable",
      ]);
      disableDriverUpdateCheck({ HOME: c.home });
    };
    const [control, open, saved] = await Promise.all([
      runServe("serve-control", { DO_NOT_TRACK: "1" }),
      runServe("serve-open", macEnv()),
      runServe("serve-saved", {}, prepareSaved),
    ]);
    expect(control.ran && control.listening).toBe(true);
    expect(control.tries.length).toBeGreaterThan(0);
    expect(open.ran && open.listening).toBe(true);
    expect(open.tries).toEqual([]);
    expect(setup?.ran).toBe(true);
    expect(setup?.tries).toEqual([]);
    expect(saved.ran && saved.listening).toBe(true);
    expect(saved.tries).toEqual([]);
  },
  20_000,
);

test.skipIf(!LIVE)(
  "Mac stop: `cua-driver stop` with the companion's env makes no outbound try",
  async () => {
    const control = newCase("stop-control");
    const real = newCase("stop");
    const [c, r] = await Promise.all([
      runFinite(control, {}, ["stop", "--socket", control.sock]),
      runFinite(real, DRIVER_ENV, ["stop", "--socket", real.sock]),
    ]);
    expect(c.ran).toBe(true);
    expect(c.tries.length).toBeGreaterThan(0);
    expect(r.ran).toBe(true);
    expect(r.tries).toEqual([]);
  },
  20_000,
);
