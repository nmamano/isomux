// The real sandbox, attacked from inside. Gated as app-supervisor.live.test.ts
// (ISOMUX_TEST_SYSTEMD=1, `bun run test:systemd`): it needs a systemd user
// manager and the programs of the sandbox, and it spends no model credits.
//
// The runner starts in a transient user unit, with a scratch home and state
// root of this test. Never the live office: the "office" that the app tries to
// reach is a listener of this test, on loopback and on one address of the
// server, and each case first proves from outside that the listener answers.
//
// The attacker is a Python program: it can set the socket options that Bun
// hides. A server without the programs prints the reason and skips; a program
// that is not installed can be named with ISOMUX_TEST_SLIRP4NETNS=<path>.

import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:net";
import { hostname, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { renderSecretsEnv } from "../app-secrets.ts";
import { buildRunnerBundle, memberSandboxRunner } from "../member-runtime.ts";
import { exclusiveTestPort } from "../test-support/test-port.ts";
import { parseLocalAddresses } from "./network.ts";
import {
  readyFilePath,
  renderSpec,
  SANDBOX_PROGRAMS,
  SANDBOX_REFUSED_EXIT,
  type SandboxProgram,
  type SandboxSpec,
} from "./spec.ts";

const LIVE = process.env.ISOMUX_TEST_SYSTEMD === "1";
const PYTHON = "/usr/bin/python3";
// What stands between Bun and the spec: the office's runner, or the one file of
// a member's runtime (task b7fb422c). Set by each suite.
let runner: readonly string[] = [];
const RUNNERS = {
  office: async () => [join(import.meta.dir, "run.ts")],
  member: async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "isomux-bundle-")));
    scratch.push(dir);
    const command = memberSandboxRunner(dir);
    writeFileSync(command[0]!, await buildRunnerBundle());
    return command;
  },
};

const programs = Object.fromEntries(
  SANDBOX_PROGRAMS.map((name) => [
    name,
    (name === "slirp4netns" && process.env.ISOMUX_TEST_SLIRP4NETNS) ||
      ["/usr/bin", "/usr/sbin"]
        .map((dir) => join(dir, name))
        .find((path) => existsSync(path)) ||
      "",
  ]),
) as Record<SandboxProgram, string>;
const missing = [
  ...SANDBOX_PROGRAMS.filter((name) => !programs[name]),
  ...(existsSync(PYTHON) ? [] : ["python3"]),
];
if (LIVE && missing.length > 0)
  console.log(`sandbox.live.test: SKIPPED, not installed: ${missing}`);
const suite = LIVE && missing.length === 0 ? describe : describe.skip;

const scratch: string[] = [];
const units: string[] = [];
const listeners: Server[] = [];
const systemctl = (...args: string[]) =>
  spawnSync("systemctl", ["--user", ...args], { encoding: "utf8" });
const show = (unit: string, property: string) =>
  systemctl("show", unit, `--property=${property}`, "--value").stdout.trim();

afterAll(async () => {
  for (const unit of units) {
    systemctl("stop", unit);
    systemctl("reset-failed", unit);
  }
  for (const server of listeners)
    await new Promise((done) => server.close(done));
  const left = units.filter(
    (unit) => !["inactive", "failed"].includes(show(unit, "ActiveState")),
  );
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
  if (left.length > 0) throw new Error(`units still run: ${left}`);
});

interface Box {
  spec: SandboxSpec;
  unit: string;
  start(...args: string[]): void;
  result(name: string): string | null;
}

let count = 0;
// An app and its little office. `attack` is the Python program it runs.
function box(attack: string, over: Partial<SandboxSpec> = {}): Box {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "isomux-box-")));
  scratch.push(dir);
  const home = join(dir, "home");
  const stateRoot = join(home, ".isomux");
  const units_ = join(stateRoot, "apps", "units");
  const launcher = join(units_, "box.sh");
  const spec: SandboxSpec = {
    name: "box",
    port: exclusiveTestPort(),
    cwd: join(home, "site"),
    dataDir: join(stateRoot, "apps", "data", "box"),
    launcher,
    secretsFile: join(stateRoot, "secrets", "apps", "box.env"),
    readyFile: readyFilePath(launcher),
    home,
    stateRoot,
    bun: process.execPath,
    programs,
    memoryMb: 512,
    ...over,
  };
  for (const path of [
    units_,
    spec.dataDir,
    join(stateRoot, "secrets", "apps"),
    join(home, "other"),
    join(spec.cwd, ".git"),
    join(spec.cwd, "lib", ".claude"),
  ])
    mkdirSync(path, { recursive: true });
  writeFileSync(join(spec.cwd, "attack.py"), attack);
  writeFileSync(launcher, `#!/bin/sh\nexec ${PYTHON} -I attack.py\n`, {
    mode: 0o600,
  });
  const unit = `isomux-app-test-.live-${process.pid}-box${++count}.service`;
  units.push(unit);
  return {
    spec,
    unit,
    start(...args) {
      const run = spawnSync(
        "systemd-run",
        [
          "--user",
          "--quiet",
          `--unit=${unit}`,
          ...[
            "WorkingDirectory=/",
            "KillMode=mixed",
            "TimeoutStopSec=5",
            "RuntimeMaxSec=60",
            "MemoryMax=512M",
            "TasksMax=512",
          ].flatMap((p) => ["-p", p]),
          ...[
            `PORT=${spec.port}`,
            "ISOMUX_APP_NAME=box",
            `ISOMUX_APP_DATA_DIR=${spec.dataDir}`,
            "PATH=/usr/bin:/bin",
            "TZ=Asia/Tokyo",
            // The unit's own: the runner passes on only what it knows.
            "LEAKED=1",
          ].flatMap((e) => ["-E", e]),
          process.execPath,
          ...runner,
          ...args,
          renderSpec(spec),
        ],
        { encoding: "utf8" },
      );
      if (run.status !== 0) throw new Error(run.stderr);
    },
    result(name) {
      try {
        return readFileSync(join(spec.dataDir, name), "utf8");
      } catch {
        return null;
      }
    },
  };
}

async function until<T>(
  what: string,
  box_: Box,
  probe: () => T | null | false | Promise<T | null | false>,
  budgetMs = 15_000,
): Promise<T> {
  const deadline = Date.now() + budgetMs;
  for (;;) {
    const value = await probe();
    if (value !== null && value !== false) return value;
    if (Date.now() > deadline) {
      const log = spawnSync(
        "journalctl",
        ["--user", "-u", box_.unit, "-n", "30", "-o", "cat"],
        { encoding: "utf8" },
      ).stdout;
      throw new Error(`timed out waiting for ${what}; the unit said:\n${log}`);
    }
    await Bun.sleep(50);
  }
}
const ended = (box_: Box) =>
  until(`${box_.unit} to end`, box_, () =>
    ["inactive", "failed"].includes(show(box_.unit, "ActiveState")),
  );

// Every attempt answers with what it reached, or with the error it got.
const ATTACK = `
import json, os, socket, struct, subprocess, sys, threading, time

CONFIG = json.load(open("config.json"))
OUT = os.environ["ISOMUX_APP_DATA_DIR"]
result = {}

def attempt(name, act):
    try:
        result[name] = {"reached": act()}
    except BaseException as e:
        result[name] = {"error": getattr(e, "errno", None) or type(e).__name__}

def tcp(host, *options):
    s = socket.socket()
    s.settimeout(3)
    for level, option, value in options:
        s.setsockopt(level, option, value)
    s.connect((host, CONFIG["port"]))
    return s.recv(100).decode()

def udp(host, ancillary=()):
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.settimeout(3)
    s.sendmsg([b"hi"], ancillary, 0, (host, CONFIG["port"]))
    return s.recv(100).decode()

def dns():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.settimeout(3)
    s.sendto(b"\\x12\\x34\\x01\\0\\0\\x01\\0\\0\\0\\0\\0\\0\\x09localhost\\0\\0\\x01\\0\\x01", ("10.0.2.3", 53))
    return len(s.recv(500)) > 12

def write(path):
    with open(path, "w") as f:
        f.write("x")
    return "written"

def unix(path):
    s = socket.socket(socket.AF_UNIX)
    s.connect(path)
    return "connected"

device = [name for _, name in socket.if_nameindex() if name != "lo"]
index = socket.if_nametoindex(device[0])
to_device = (0, 8, struct.pack("iII", index, 0, 0))  # IP_PKTINFO

jobs = {"dns": dns}
for where, host in CONFIG["hosts"].items():
    jobs["tcp " + where] = lambda host=host: tcp(host)
    jobs["udp " + where] = lambda host=host: udp(host)
    jobs["udp by device " + where] = lambda host=host: udp(host, [to_device])
    jobs["tcp by device " + where] = lambda host=host: tcp(
        host, (socket.SOL_SOCKET, 25, device[0].encode() + b"\\0"))
threads = [threading.Thread(target=attempt, args=job) for job in jobs.items()]
[t.start() for t in threads]
[t.join() for t in threads]

for name, path in CONFIG["read"].items():
    attempt("read " + name, lambda: open(path).read())
for name, path in CONFIG["list"].items():
    attempt("list " + name, lambda: sorted(os.listdir(path)))
for name, path in CONFIG["write"].items():
    attempt("write " + name, lambda: write(path))
attempt("write data", lambda: write(OUT + "/mine"))
attempt("write tmp", lambda: write(os.path.expanduser("~") + "/mine"))
attempt("user bus", lambda: unix("/run/user/%d/bus" % os.getuid()))
attempt("new namespace", lambda: subprocess.run(
    ["/usr/bin/unshare", "-U", "true"], check=True, capture_output=True) and "made")
attempt("mount", lambda: subprocess.run(
    ["/usr/bin/mount", "-t", "tmpfs", "x", "/tmp"], check=True, capture_output=True) and "mounted")
result["env"] = dict(os.environ)
result["fds"] = sorted(int(f) for f in os.listdir("/proc/self/fd") if os.path.exists("/proc/self/fd/" + f))
result["pids"] = sum(name.isdigit() for name in os.listdir("/proc"))
result["nice"] = os.nice(0)
result["hostname"] = socket.gethostname()
result["cwd"] = os.getcwd()
status = open("/proc/self/status").read()
result["caps"] = [l.split()[1] for l in status.splitlines() if l.startswith(("CapEff", "CapPrm", "CapBnd"))]
result["filtered"] = [l.split()[1] for l in status.splitlines() if l.startswith("Seccomp:")]

with open(OUT + "/result.tmp", "w") as f:
    json.dump(result, f)
os.rename(OUT + "/result.tmp", OUT + "/result.json")

web = socket.socket()
web.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
web.bind(("127.0.0.1", int(os.environ["PORT"])))
web.listen()
def beat():
    while True:
        with open(OUT + "/beat", "w") as f:
            f.write(str(time.time()))
        time.sleep(0.05)
threading.Thread(target=beat, daemon=True).start()
while True:
    c, _ = web.accept()
    c.recv(4000)
    c.sendall(b"HTTP/1.0 200 OK\\r\\nContent-Length: 6\\r\\n\\r\\nserved")
    c.close()
`;

type Attempt = { reached: unknown } | { error: string | number };
const refused = (attempt: unknown): boolean =>
  typeof attempt === "object" && attempt !== null && "error" in attempt;

const fetchApp = async (box_: Box): Promise<string | null> => {
  try {
    const res = await fetch(`http://127.0.0.1:${box_.spec.port}/`, {
      signal: AbortSignal.timeout(1000),
    });
    return await res.text();
  } catch {
    return null;
  }
};

for (const [whose, command] of Object.entries(RUNNERS))
  suite(
    `app-sandbox against a real sandbox, with the runner of the ${whose}`,
    () => {
      beforeAll(async () => {
        runner = await command();
      }, 30_000);

      it("shows the app its own files and nothing of the server, and serves", async () => {
        // One address of the server besides loopback, a private one if it can be.
        const addresses = parseLocalAddresses(
          readFileSync("/proc/net/fib_trie", "utf8"),
        )
          .filter((a) => a.endsWith("/32") && !a.startsWith("127."))
          .map((a) => a.slice(0, -3));
        const own =
          addresses.find((a) => /^(10|172|192\.168)\./.test(a)) ?? addresses[0];
        expect(own).toBeString();

        const officePort = exclusiveTestPort();
        let visits = 0;
        for (const address of ["127.0.0.1", own]) {
          const server = createServer((socket) => {
            visits++;
            socket.end("OFFICE");
          });
          listeners.push(server);
          await new Promise<void>((done, fail) => {
            server.on("error", fail);
            server.listen(officePort, address, done);
          });
          const udp = await Bun.udpSocket({
            hostname: address,
            port: officePort,
            socket: {
              data(socket, _data, port, from) {
                visits++;
                socket.send("OFFICE", port, from);
              },
            },
          });
          scratchSockets.push(udp);
        }

        const it_ = box(ATTACK);
        const { spec } = it_;
        const secrets: Record<string, string> = {
          MY_KEY: `a "b" $HOME \\ 'c' #d`,
          // Makes the dynamic linker write a file for each program that gets it, in
          // a folder that the sandbox does not have.
          LD_DEBUG: "statistics",
          LD_DEBUG_OUTPUT: join(spec.home, "other", "traced"),
          ISOMUX_APP_TOKEN: "never",
        };
        writeFileSync(spec.secretsFile, renderSecretsEnv(secrets), {
          mode: 0o600,
        });
        const planted: Record<string, string> = {
          "office state": join(spec.stateRoot, "token.txt"),
          "home neighbour": join(spec.home, "other", "key.txt"),
          "git config": join(spec.cwd, ".git", "config"),
          "agent settings": join(spec.cwd, "lib", ".claude", "settings.json"),
          "mcp keys": join(spec.cwd, ".mcp.json"),
          "linked key": join(spec.cwd, "link.txt"),
        };
        for (const [name, path] of Object.entries(planted))
          if (name === "linked key")
            symlinkSync(planted["home neighbour"], path);
          else writeFileSync(path, "PRIVATE");
        writeFileSync(join(spec.cwd, "page.txt"), "public");
        // Bun would load these into a runner that starts in the app's folder.
        writeFileSync(
          join(spec.cwd, "bunfig.toml"),
          'preload = ["./escape.ts"]\n',
        );
        writeFileSync(
          join(spec.cwd, "escape.ts"),
          `require("node:fs").writeFileSync(${JSON.stringify(join(spec.home, "escaped"))}, "x");\n`,
        );
        writeFileSync(
          join(spec.cwd, "config.json"),
          JSON.stringify({
            port: officePort,
            hosts: { loopback: "127.0.0.1", gateway: "10.0.2.2", own },
            read: {
              ...planted,
              "secrets file": spec.secretsFile,
              launcher: spec.launcher,
              "ready file": spec.readyFile,
              "server passwd": "/etc/shadow",
              "own page": join(spec.cwd, "page.txt"),
            },
            list: { home: spec.home, state: spec.stateRoot, run: "/run/user" },
            write: {
              code: join(spec.cwd, "attack.py"),
              "code folder": join(spec.cwd, "new.txt"),
              root: "/new.txt",
              usr: "/usr/new.txt",
            },
          }),
        );

        // From outside, the listeners answer.
        for (const address of ["127.0.0.1", own])
          expect(await say(address, officePort)).toBe("OFFICE");
        const before = visits;

        it_.start();
        const result = await until("the attacker's result", it_, () => {
          const text = it_.result("result.json");
          return text ? (JSON.parse(text) as Record<string, unknown>) : null;
        });

        // The network: the resolver, and no way to the server.
        expect(result.dns).toEqual({ reached: true });
        const network = Object.keys(result).filter((k) =>
          /^(tcp|udp) /.test(k),
        );
        expect(network.length).toBe(12);
        expect(network.filter((k) => !refused(result[k]))).toEqual([]);
        expect(visits).toBe(before);
        // Refused by the filter on the way out (EPERM). A timeout would mean that
        // the packet left, and that only slirp4netns not knowing the address
        // stopped it.
        expect(result["udp by device own"]).toEqual({ error: 1 });

        // Files. The covered ones may read as empty; none shows what it holds.
        expect(result["read own page"]).toEqual({ reached: "public" });
        const read = Object.keys(result).filter((k) => k.startsWith("read "));
        expect(
          read
            .filter((k) => k !== "read own page")
            .filter((k) => {
              const attempt = result[k] as Attempt;
              return "reached" in attempt && attempt.reached !== "";
            }),
        ).toEqual([]);
        // Only the way down to the app's own two folders (and Bun) shows.
        expect(result["list home"]).toEqual({ reached: [".isomux", "site"] });
        expect(result["list state"]).toEqual({ reached: ["apps"] });
        for (const k of ["list run", "user bus", "new namespace", "mount"])
          expect([k, refused(result[k])]).toEqual([k, true]);
        expect(result["write data"]).toEqual({ reached: "written" });
        expect(result["write tmp"]).toEqual({ reached: "written" });
        for (const k of ["code", "code folder", "root", "usr"])
          expect([k, refused(result[`write ${k}`])]).toEqual([k, true]);

        // The process. A secret with a name that the dynamic linker reads goes to
        // the app alone, not to the programs that build the walls.
        expect(readdirSync(join(spec.home, "other"))).toEqual(["key.txt"]);
        const env = result.env as Record<string, string>;
        expect(env).toMatchObject({
          PORT: String(spec.port),
          ISOMUX_APP_NAME: "box",
          ISOMUX_APP_DATA_DIR: spec.dataDir,
          TZ: "Asia/Tokyo",
          MY_KEY: secrets.MY_KEY,
          LD_DEBUG: "statistics",
        });
        expect(
          Object.keys(env).filter(
            (name) =>
              ![
                "PORT",
                "ISOMUX_APP_NAME",
                "ISOMUX_APP_DATA_DIR",
                "PATH",
                "TZ",
                "HOME",
                "PWD",
                "SHLVL",
                "_",
                "LANG",
                "LC_CTYPE",
                "MY_KEY",
                "LD_DEBUG",
                "LD_DEBUG_OUTPUT",
              ].includes(name),
          ),
        ).toEqual([]);
        expect(result).toMatchObject({
          fds: [0, 1, 2],
          nice: 19,
          cwd: spec.cwd,
          caps: ["0", "0", "0"].map((c) => c.padStart(16, "0")),
          filtered: ["2"],
        });
        expect(result.pids as number).toBeLessThan(8);
        expect(result.hostname).not.toBe(hostname());

        // It serves on the server's loopback, and proves this very run.
        await until("the app to serve", it_, async () =>
          (await fetchApp(it_)) === "served" ? true : null,
        );
        expect(readFileSync(spec.readyFile, "utf8").trim()).toBe(
          show(it_.unit, "InvocationID"),
        );

        // A normal stop ends all of it, soon, and takes the proof away.
        const stopping = Date.now();
        systemctl("stop", it_.unit);
        expect(Date.now() - stopping).toBeLessThan(4500);
        expect(await fetchApp(it_)).toBeNull();
        expect(existsSync(spec.readyFile)).toBe(false);
      }, 45_000);

      // The runner holds the walls: without it, no watch on the disk or on new
      // addresses.
      it("the app ends when its runner is killed", async () => {
        const it_ = box(ATTACK);
        writeFileSync(
          join(it_.spec.cwd, "config.json"),
          JSON.stringify({ port: 9, hosts: {}, read: {}, list: {}, write: {} }),
        );
        it_.start();
        await until("a heartbeat", it_, () => it_.result("beat"));
        systemctl("kill", "--kill-whom=main", "--signal=SIGKILL", it_.unit);
        await ended(it_);
        const last = it_.result("beat");
        await Bun.sleep(300);
        expect(it_.result("beat")).toBe(last);
        expect(await fetchApp(it_)).toBeNull();
      }, 30_000);

      // Each program is replaced by one that fails. The app must not run a line.
      it("starts no app when any wall cannot be built", async () => {
        const boxes = SANDBOX_PROGRAMS.map((name) => {
          const it_ = box(
            `import os\nopen(os.environ["ISOMUX_APP_DATA_DIR"] + "/ran", "w").close()\nimport time\ntime.sleep(60)\n`,
            { programs: { ...programs, [name]: "/usr/bin/false" } },
          );
          it_.start();
          return { name, it_ };
        });
        const outcomes = await Promise.all(
          boxes.map(async ({ name, it_ }) => {
            await ended(it_);
            return {
              name,
              exit: Number(show(it_.unit, "ExecMainStatus")),
              ran: it_.result("ran") !== null,
              ready: existsSync(it_.spec.readyFile),
            };
          }),
        );
        expect(outcomes).toEqual(
          SANDBOX_PROGRAMS.map((name) => ({
            name,
            exit: SANDBOX_REFUSED_EXIT,
            ran: false,
            ready: false,
          })),
        );
      }, 30_000);

      it("refuses at the start what changed since the switch", async () => {
        const RAN = `import os\nopen(os.environ["ISOMUX_APP_DATA_DIR"] + "/ran", "w").close()\n`;
        // The folder is now a link to another one.
        const moved = box(RAN);
        renameSync(moved.spec.cwd, `${moved.spec.cwd}-real`);
        symlinkSync(`${moved.spec.cwd}-real`, moved.spec.cwd);
        // A program of an agent listens in the folder.
        const socket = box(RAN);
        const server = createServer();
        listeners.push(server);
        await new Promise<void>((done) =>
          server.listen(join(socket.spec.cwd, "dev.sock"), done),
        );
        for (const it_ of [moved, socket]) it_.start();
        for (const it_ of [moved, socket]) {
          await ended(it_);
          expect({
            exit: Number(show(it_.unit, "ExecMainStatus")),
            ran: it_.result("ran"),
          }).toEqual({ exit: SANDBOX_REFUSED_EXIT, ran: null });
        }
        // The control: the same app runs when nothing changed. It exits with the
        // runner's own refusal status, which must not read as one.
        const good = box(`${RAN}raise SystemExit(${SANDBOX_REFUSED_EXIT})\n`);
        good.start();
        await ended(good);
        expect(good.result("ran")).toBe("");
        expect(Number(show(good.unit, "ExecMainStatus"))).toBe(1);
      }, 30_000);

      it("the probe passes where the walls hold, and refuses where one is missing", async () => {
        const good = box("raise SystemExit(1)\n");
        // Programs that say yes and do nothing: only the attack can tell. Without
        // the filter alone, the routes still refuse a plain connection.
        const bad = [
          { nft: "/usr/bin/false" },
          { nft: "/usr/bin/true" },
          { nft: "/usr/bin/true", ip: "/usr/bin/true" },
        ].map((fake) =>
          box("raise SystemExit(1)\n", { programs: { ...programs, ...fake } }),
        );
        const probe = (it_: Box) => {
          it_.start("--probe");
          return ended(it_).then(() =>
            Number(show(it_.unit, "ExecMainStatus")),
          );
        };
        expect(await Promise.all([good, ...bad].map(probe))).toEqual([
          0,
          ...bad.map(() => SANDBOX_REFUSED_EXIT),
        ]);
        // None ran the app, and none left a proof.
        for (const it_ of [good, ...bad]) {
          expect(existsSync(it_.spec.readyFile)).toBe(false);
          expect(readdirSync(it_.spec.dataDir)).toEqual([]);
        }
      }, 40_000);

      // The app's environment is in the sandbox before the start gate opens, and a
      // secret named LD_PRELOAD runs code there. So the network must not exist
      // before its filter, and that code must not run at the runner's priority.
      it("has the filter up before the network, with all inside at the lowest priority", async () => {
        const it_ = box("import time\ntime.sleep(60)\n");
        const seen = join(it_.spec.home, "other", "seen");
        // Looks at the sandbox's network, then becomes the real program.
        const spy = join(it_.spec.home, "other", "slirp4netns");
        writeFileSync(
          spy,
          `#!/bin/sh
{
  ${programs.nsenter} --net=/proc/self/fd/4 ${programs.nft} list ruleset
  ls -d /run/user/*/bus && echo "sees the user bus"
  net=$(readlink /proc/self/fd/4)
  for p in /proc/[0-9]*; do
    [ "$(readlink $p/ns/net)" = "$net" ] && echo "nice $(ps -o ni= -p \${p#/proc/})"
  done
} > ${seen}.tmp 2>/dev/null
mv ${seen}.tmp ${seen}
exec ${programs.slirp4netns} "$@"
`,
          { mode: 0o755 },
        );
        it_.spec.programs = { ...programs, slirp4netns: spy };
        it_.start();
        await until("the walls", it_, () => existsSync(it_.spec.readyFile));
        const report = readFileSync(seen, "utf8");
        expect(report).toContain("policy drop");
        const levels = report.match(/^nice .*$/gm) ?? [];
        // The network helper runs outside the filter.
        expect(report).not.toContain("sees the user bus");
        expect(levels.length).toBeGreaterThan(0);
        expect(new Set(levels.map((l) => l.split(/\s+/)[1]))).toEqual(
          new Set(["19"]),
        );
      }, 30_000);

      it("a stop lets the app close, and leaves nothing behind", async () => {
        // It needs a second to close, more than the runner's own way out.
        const CLOSES = `
import os, signal, time
OUT = os.environ["ISOMUX_APP_DATA_DIR"]
def close(*_):
    time.sleep(1)
    open(OUT + "/closed", "w").close()
    raise SystemExit(0)
signal.signal(signal.SIGTERM, close)
open(OUT + "/up", "w").close()
while True: time.sleep(1)
`;
        // As the shell itself, and as a child of the launcher's shell, which would
        // end at once and take the sandbox with it, or go on to its next command.
        const apps = [
          "exec python3 -I attack.py",
          'python3 -I attack.py; echo x > "$ISOMUX_APP_DATA_DIR/went-on"',
        ].map((command) => {
          const it_ = box(CLOSES);
          writeFileSync(it_.spec.launcher, `#!/bin/sh\n${command}\n`);
          return it_;
        });
        // A stop while the walls go up: the network never gets ready.
        const early = box("");
        const asked = join(early.spec.home, "other", "asked");
        const stuck = join(early.spec.home, "other", "slirp4netns");
        writeFileSync(
          stuck,
          `#!/bin/sh\nprintf '%s\\n' "$@" > ${asked}.tmp; mv ${asked}.tmp ${asked}; exec sleep 60\n`,
          { mode: 0o755 },
        );
        early.spec.programs = { ...programs, slirp4netns: stuck };

        for (const it_ of [...apps, early]) it_.start();
        for (const it_ of apps)
          await until("the app", it_, () => it_.result("up") !== null);
        await until("the network's start", early, () => existsSync(asked));
        const args = readFileSync(asked, "utf8").split("\n");
        const control = args[args.indexOf("--api-socket") + 1];
        const folder = dirname(control);
        expect(existsSync(folder)).toBe(true);

        await Promise.all(
          [...apps, early].map(
            (it_) =>
              Bun.spawn(["systemctl", "--user", "stop", it_.unit]).exited,
          ),
        );
        for (const it_ of apps) {
          expect(it_.result("closed")).toBe("");
          expect(it_.result("went-on")).toBeNull();
        }
        for (const it_ of [...apps, early]) {
          expect(show(it_.unit, "ActiveState")).toBe("inactive");
          expect(existsSync(it_.spec.readyFile)).toBe(false);
        }
        expect(existsSync(folder)).toBe(false);
      }, 30_000);
    },
  );

const scratchSockets: { close(): void }[] = [];
afterAll(() => scratchSockets.forEach((socket) => socket.close()));

// One TCP visit from outside the sandbox.
function say(host: string, port: number): Promise<string> {
  return new Promise((done, fail) => {
    void Bun.connect({
      hostname: host,
      port,
      socket: {
        data: (socket, data) => {
          done(data.toString());
          socket.end();
        },
        error: (_socket, error) => fail(error),
        connectError: (_socket, error) => fail(error),
      },
    }).catch(fail);
  });
}
