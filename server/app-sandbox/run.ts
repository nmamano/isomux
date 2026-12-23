// The sandbox runner: the main process of an isolated app's systemd unit. It
// builds the walls, starts the app, and keeps two checks running for the
// app's whole life: the server's addresses and the free disk space.
//
//   bun run.ts '<spec JSON>'
//   bun run.ts --probe '<spec JSON>'   build it all, attack it from inside,
//                                      print the refusal or nothing
//
// The order, and why:
//   1. bubblewrap makes the namespaces and stops at the start gate: a shell
//      that waits to read "go". The app's command comes after that word on the
//      same pipe, so the end of the pipe (a dead runner) starts nothing.
//      The app's environment is inside already, and a secret named LD_PRELOAD
//      runs code there: so each wall is up before what it guards.
//   2. The filter and the routes close the sandbox's network to the server,
//      while it has no device yet.
//   3. slirp4netns adds the device, through a process of ours that sees none of
//      the server's files.
//   4. The ready file proves this run, and the gate opens.
//
// Everything here runs outside the walls. So nothing of the app's folder or of
// its secrets may reach this process or its tools: no working directory, no
// environment, no PATH.

import { dlopen } from "bun:ffi";
import {
  spawn,
  type ChildProcess,
  type SpawnOptions,
} from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statfsSync,
  writeFileSync,
} from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { Writable } from "node:stream";
import { bwrapArgs, SANDBOX_HOSTNAME, type BwrapFds } from "./bwrap-args.ts";
import { DISK_RULE, diskRefusal } from "./disk.ts";
import { FOLDER_LIMITS, scanAppFolder, staticFolderRefusal } from "./folder.ts";
import {
  parseLocalAddresses,
  renderFilter,
  renderFilterAdd,
  renderRoutes,
  SANDBOX_DNS,
} from "./network.ts";
import { openProbe, type Probe } from "./probe.ts";
import { parseSecretsEnv } from "./secrets-env.ts";
import { seccompProgram } from "./seccomp.ts";
import {
  parseSpec,
  SANDBOX_ENV_NAMES,
  SANDBOX_REFUSED_EXIT,
  type SandboxSpec,
} from "./spec.ts";

const TOOL_ENV = { PATH: "/usr/bin:/usr/sbin:/bin:/sbin", LC_ALL: "C" };
const SETUP_LIMIT_MS = 20_000;
const CHECK_EVERY_MS = 1000;
const TAP = "tap0";
// The exit statuses systemd takes for a normal end of a program that a signal
// ended (HUP, INT, PIPE, TERM); the shell reports them as 128 + the signal.
const CLEAN_SIGNAL_EXITS = new Set([129, 130, 141, 143]);
const SHELLS = new Set(["sh", "dash", "bash", "busybox"]);

// The gate, inside the sandbox. `eval` and not a file: the app must not see
// where its launcher lives. Only shell builtins: the app's environment is here
// already, and a secret can change what a program prints.
const GATE_FD = 4;
const GATE = `IFS= read -r go <&${GATE_FD}; [ "$go" = go ] || exit ${SANDBOX_REFUSED_EXIT}
script=; while IFS= read -r go <&${GATE_FD} || [ -n "$go" ]; do script="$script$go
"; done; unset go; exec ${GATE_FD}<&-; eval "$script"`;

// slirp4netns runs in the namespace that owns the sandbox's network, where our
// user counts as root. It sees /etc and an empty /run (with the resolver's
// file): not the user bus, not docker's socket.
const SLIRP_WALLS = `r=$(/usr/bin/realpath /etc/resolv.conf); c=$(/usr/bin/cat "$r")
/usr/bin/mount -t tmpfs -o size=64k tmpfs /run
case $r in /run/*) /usr/bin/mkdir -p "\${r%/*}"; printf '%s\\n' "$c" > "$r";; esac
exec "$@"`;

class Refusal extends Error {}
// A slow server, not a refusal: systemd tries again.
class NotReady extends Error {}

const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

interface Finished {
  code: number;
  stderr: string;
}

// Run one of our tools to its end, with `input` on its standard input.
function tool(argv: string[], input = ""): Promise<Finished> {
  return new Promise((done) => {
    const child = spawn(argv[0], argv.slice(1), {
      env: TOOL_ENV,
      cwd: "/",
      stdio: ["pipe", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (data: Buffer) => (stderr += data.toString()));
    child.on("error", (error) => done({ code: 127, stderr: error.message }));
    child.on("close", (code) => done({ code: code ?? 1, stderr }));
    // A tool that ends without reading its input is judged by its status.
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

// The user namespace that owns the network namespace of `pid`, asked of the
// kernel: bubblewrap makes two, and by pid it is a race which one shows.
function ownerNamespace(netFd: number): number {
  const NS_GET_USERNS = 0xb701;
  const libc = dlopen("libc.so.6", {
    ioctl: { args: ["i32", "u64", "u64"], returns: "i32" },
  });
  const fd = libc.symbols.ioctl(netFd, NS_GET_USERNS, 0);
  if (fd < 0) throw new Error("the kernel did not name the network's owner");
  return fd;
}

const localAddresses = () =>
  parseLocalAddresses(readFileSync("/proc/net/fib_trie", "utf8"));

function appEnvironment(spec: SandboxSpec): Record<string, string> {
  const env: Record<string, string> = { HOME: "/tmp" };
  for (const name of SANDBOX_ENV_NAMES) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  // A secret wins, as with the unit of a plain app.
  if (existsSync(spec.secretsFile))
    Object.assign(env, parseSecretsEnv(readFileSync(spec.secretsFile, "utf8")));
  return env;
}

// The made-up files of the sandbox's /etc.
function etcFiles(): Record<string, string> {
  const uid = process.getuid!();
  const gid = process.getgid!();
  return {
    "/etc/passwd": `root:x:0:0:root:/root:/bin/sh\napp:x:${uid}:${gid}:app:/tmp:/bin/sh\nnobody:x:65534:65534:nobody:/:/bin/false\n`,
    "/etc/group": `root:x:0:\napp:x:${gid}:\nnogroup:x:65534:\n`,
    "/etc/hosts": `127.0.0.1 localhost ${SANDBOX_HOSTNAME}\n`,
    "/etc/resolv.conf": `nameserver ${SANDBOX_DNS}\n`,
    "/etc/nsswitch.conf": "passwd: files\ngroup: files\nhosts: files dns\n",
  };
}

function checkFolder(spec: SandboxSpec) {
  let realCwd: string | null = null;
  try {
    realCwd = realpathSync(spec.cwd);
  } catch {
    // Not there.
  }
  const refusal = staticFolderRefusal({ ...spec, realCwd });
  if (refusal) throw new Refusal(refusal);
  const scanned = scanAppFolder(spec.cwd, FOLDER_LIMITS);
  if ("refusal" in scanned) throw new Refusal(scanned.refusal);
  return scanned.scan;
}

function checkDisk(spec: SandboxSpec): void {
  const refusal = diskRefusal(statfsSync(spec.dataDir), DISK_RULE);
  if (refusal) throw new Refusal(refusal);
}

// One line of JSON from slirp4netns's control socket.
function slirpCall(path: string, call: unknown): Promise<string> {
  return new Promise((done, fail) => {
    let reply = "";
    const socket = connect(path, () => socket.end(JSON.stringify(call)));
    socket.on("data", (data) => (reply += data.toString()));
    socket.on("error", fail);
    socket.on("close", () => done(reply));
  });
}

class Sandbox {
  private bwrap!: ChildProcess;
  private slirp: ChildProcess | null = null;
  // bubblewrap's process 1 in the sandbox.
  private init = 0;
  private netFd = -1;
  // The folder of slirp4netns's control socket.
  private controlFolder: string | null = null;
  private userFd = -1;
  private known = new Set<string>();
  private stopping = false;
  // What ended the app before it ended itself.
  private stopped: { reason: string; exit: number } | null = null;
  readonly ended: Promise<number>;
  private end!: (code: number) => void;

  constructor(
    private readonly spec: SandboxSpec,
    private readonly probe: Probe | null,
  ) {
    this.ended = new Promise((done) => (this.end = done));
  }

  // Everything up to the open gate. Any failure throws; the app did not run.
  async build(): Promise<void> {
    const { spec, probe } = this;
    const arch = process.arch;
    if (arch !== "x64" && arch !== "arm64")
      throw new Refusal(`a sandbox is not available on ${arch}`);
    const scan = checkFolder(spec);
    checkDisk(spec);
    const command = probe?.command ?? readFileSync(spec.launcher, "utf8");
    const env = { ...appEnvironment(spec), ...probe?.env };

    const texts = etcFiles();
    const fds: BwrapFds = { info: 3, gate: GATE_FD, seccomp: 5, data: {} };
    const FIRST_DATA_FD = 7;
    Object.keys(texts).forEach(
      (path, i) => (fds.data[path] = FIRST_DATA_FD + i),
    );
    const args = bwrapArgs({ spec, scan, env, fds, exists: existsSync });

    const out = probe ? "pipe" : "inherit";
    const stdio: SpawnOptions["stdio"] = ["ignore", out, "inherit"];
    for (let fd = 3; fd < FIRST_DATA_FD + Object.keys(texts).length; fd++)
      stdio.push("pipe");
    // All inside starts at the lowest priority, which it cannot raise again, so
    // it cannot starve the checks below.
    this.bwrap = spawn(
      "/usr/bin/nice",
      [
        ...["-n", "19", spec.programs.bwrap, "--args", "6"],
        ...["/bin/sh", "-c", GATE, "sh"],
      ],
      { env: TOOL_ENV, cwd: "/", stdio },
    );
    this.bwrap.on("error", () => this.end(127));
    // "exit", not "close": the gate's pipe may stay open.
    this.bwrap.on("exit", (code, signal) => this.end(code ?? (signal ? 1 : 0)));
    if (probe) probe.listen(this.bwrap.stdout!);
    const pipe = (fd: number) => {
      const stream = this.bwrap.stdio[fd] as Writable;
      // A bubblewrap that ended is reported by its exit.
      stream.on("error", () => {});
      return stream;
    };
    pipe(5).end(seccompProgram(arch));
    pipe(6).end(args.join("\0") + "\0");
    for (const [path, text] of Object.entries(texts))
      pipe(fds.data[path]).end(text);

    this.init = await this.whileAlive(this.childPid(), "bubblewrap");
    await this.whileAlive(this.mapsWritten(), "bubblewrap");
    this.netFd = openSync(`/proc/${this.init}/ns/net`, "r");
    this.userFd = ownerNamespace(this.netFd);
    await this.closeNetwork();
    const control = await this.whileAlive(this.startNetwork(), "bubblewrap");
    await this.openLoopback();
    const reply = await slirpCall(control, {
      execute: "add_hostfwd",
      arguments: {
        proto: "tcp",
        host_addr: "127.0.0.1",
        host_port: probe?.port ?? spec.port,
        guest_addr: "127.0.0.1",
        guest_port: probe?.port ?? spec.port,
      },
    });
    if (!reply.includes('"return"'))
      throw new Refusal(
        `the port ${probe?.port ?? spec.port} could not be opened; another program may use it`,
      );
    // Used once. Without the path, nothing can ask for another port.
    this.removeControl();
    if (!probe) this.writeReady();
    pipe(GATE_FD).end(`go\n${command}`);
  }

  // `work`, unless a process of ours ends first.
  private async whileAlive<T>(work: Promise<T>, what: string): Promise<T> {
    const died = this.ended.then((code) => {
      throw new Refusal(`${what} ended early (${code})`);
    });
    return Promise.race([work, died]);
  }

  private childPid(): Promise<number> {
    return new Promise((done) => {
      let text = "";
      const info = this.bwrap.stdio[3]!;
      info.on("error", () => {});
      info.on("data", (data: Buffer) => {
        text += data.toString();
        const pid = /"child-pid":\s*(\d+)/.exec(text);
        if (pid) done(Number(pid[1]));
      });
    });
  }

  // bubblewrap names the pid before that process has its user maps.
  private async mapsWritten(): Promise<void> {
    const written = (file: string) =>
      readFileSync(`/proc/${this.init}/${file}`, "utf8").trim() !== "";
    while (!written("uid_map") || !written("gid_map")) await Bun.sleep(2);
  }

  // Start slirp4netns; answers with its control socket.
  private async startNetwork(): Promise<string> {
    const { programs } = this.spec;
    this.controlFolder = mkdtempSync(join(tmpdir(), "isomux-net-"));
    const socket = join(this.controlFolder, "s");
    const READY_FD = 3;
    const NET_FD = 4;
    const slirp = spawn(
      programs.nsenter,
      [
        `--user=/proc/${process.pid}/fd/${this.userFd}`,
        "--preserve-credentials",
        ...[programs.unshare, "--mount", "/bin/sh", "-ec", SLIRP_WALLS, "sh"],
        ...[programs.slirp4netns, "--configure", "--mtu=65520"],
        ...["--disable-host-loopback", "--enable-sandbox", "--enable-seccomp"],
        ...["--ready-fd", String(READY_FD), "--api-socket", socket],
        ...["--netns-type=path", `/proc/self/fd/${NET_FD}`, TAP],
      ],
      {
        env: TOOL_ENV,
        cwd: "/",
        stdio: ["ignore", "ignore", "pipe", "pipe", this.netFd],
      },
    );
    this.slirp = slirp;
    let said = "";
    slirp.stderr!.on("data", (data: Buffer) => {
      if (said.length < 2000) said += data.toString();
    });
    await new Promise<void>((done, fail) => {
      const ended = () =>
        fail(new Refusal(`slirp4netns did not start: ${said.trim()}`));
      slirp.on("error", ended);
      slirp.on("exit", ended);
      const ready = slirp.stdio[READY_FD]!;
      ready.on("error", () => {});
      ready.once("data", () => done());
    });
    slirp.on("exit", () => this.stop("the app's network ended", 1));
    return socket;
  }

  private inNetwork(argv: string[], input = ""): Promise<Finished> {
    return tool(
      [
        this.spec.programs.nsenter,
        `--user=/proc/${process.pid}/fd/${this.userFd}`,
        `--net=/proc/${process.pid}/fd/${this.netFd}`,
        "--preserve-credentials",
        ...argv,
      ],
      input,
    );
  }

  private async mustInNetwork(
    what: string,
    argv: string[],
    input = "",
  ): Promise<void> {
    const { code, stderr } = await this.inNetwork(argv, input);
    if (code !== 0) throw new Refusal(`${what} failed: ${stderr.trim()}`);
  }

  private async closeNetwork(): Promise<void> {
    const { nft, ip } = this.spec.programs;
    const own = localAddresses();
    // As an argument: nft reads no socket, and that is what Bun gives a child
    // for its standard input.
    await this.mustInNetwork("the filter", [nft, renderFilter(own)]);
    await this.mustInNetwork(
      "the routes",
      [ip, "-batch", "-"],
      renderRoutes(own),
    );
    this.known = new Set(own);
  }

  // So that the forwarded port reaches an app that listens on 127.0.0.1. A
  // setting of the device, so it waits for the device.
  private async openLoopback(): Promise<void> {
    await this.mustInNetwork("the port", [
      "/bin/sh",
      "-c",
      `echo 1 > /proc/sys/net/ipv4/conf/${TAP}/route_localnet`,
    ]);
  }

  private removeControl(): void {
    if (this.controlFolder)
      rmSync(this.controlFolder, { recursive: true, force: true });
    this.controlFolder = null;
  }

  private writeReady(): void {
    const id = process.env.INVOCATION_ID;
    if (!id) throw new Refusal("systemd did not start this app");
    const temp = `${this.spec.readyFile}.tmp`;
    writeFileSync(temp, id, { mode: 0o600 });
    renameSync(temp, this.spec.readyFile);
  }

  // The two checks, until the app ends. A check that fails, or cannot be made,
  // stops the app.
  async watch(): Promise<void> {
    for (;;) {
      const over = await Promise.race([
        this.ended.then(() => true),
        Bun.sleep(CHECK_EVERY_MS).then(() => false),
      ]);
      if (over) return;
      try {
        checkDisk(this.spec);
        const added = localAddresses().filter((a) => !this.known.has(a));
        if (added.length === 0) continue;
        const { nft, ip } = this.spec.programs;
        await this.mustInNetwork("the filter for a new address", [
          nft,
          renderFilterAdd(added),
        ]);
        await this.mustInNetwork(
          "the route for a new address",
          [ip, "-batch", "-"],
          renderRoutes(added),
        );
        for (const address of added) this.known.add(address);
      } catch (error) {
        this.stop(message(error), SANDBOX_REFUSED_EXIT);
        return;
      }
    }
  }

  // End the app now, for `reason`.
  stop(reason: string, exit: number): void {
    this.stopped ??= { reason, exit };
    this.kill();
  }

  kill(): void {
    // Its process 1 ends with it (--die-with-parent), and all in the sandbox.
    if (this.init) signal(this.init, "SIGKILL");
    this.bwrap?.kill("SIGKILL");
    this.slirp?.kill("SIGKILL");
    this.removeControl();
  }

  // systemd asked for a stop. The app's processes get the signal, as those of a
  // plain app do; systemd kills what is left at its own limit.
  async terminate(): Promise<void> {
    if (this.stopping) return;
    this.stopping = true;
    const all = this.processes();
    if (all.length === 0) return this.kill();
    // The first is the launcher's shell, unless it became the app. The sandbox
    // ends with it, and a shell ends at once: so it is held until the programs
    // it started have ended.
    const [first, ...rest] = all;
    if (rest.length === 0 || !isShell(first)) {
      for (const pid of all) signal(pid, "SIGTERM");
      return;
    }
    signal(first, "SIGSTOP");
    for (const pid of rest) signal(pid, "SIGTERM");
    while (rest.some(isRunning)) await Bun.sleep(20);
    signal(first, "SIGTERM");
    signal(first, "SIGCONT");
  }

  // The pids of the app's processes, the first started first.
  private processes(): number[] {
    const space = (pid: number | string): string | null => {
      try {
        return readlinkSync(`/proc/${pid}/ns/pid`);
      } catch {
        return null;
      }
    };
    const own = space(this.init);
    if (own === null) return [];
    return readdirSync("/proc")
      .filter((name) => /^\d+$/.test(name) && space(name) === own)
      .map(Number)
      .filter((pid) => pid !== this.init)
      .map((pid) => ({ pid, inside: insidePid(pid) }))
      .sort((a, b) => a.inside - b.inside)
      .map(({ pid }) => pid);
  }

  // After the app ended: clean up, and the exit status for systemd.
  finish(code: number): number {
    this.kill();
    if (!this.probe) removeOwn(this.spec.readyFile);
    if (this.netFd >= 0) closeSync(this.netFd);
    if (this.stopped) {
      console.error(`Isomux stopped this app: ${this.stopped.reason}.`);
      return this.stopped.exit;
    }
    if (this.stopping || CLEAN_SIGNAL_EXITS.has(code)) return 0;
    return code === SANDBOX_REFUSED_EXIT ? 1 : code;
  }
}

function signal(pid: number, name: NodeJS.Signals): void {
  try {
    process.kill(pid, name);
  } catch {
    // It has ended.
  }
}

const status = (pid: number, field: string): string | undefined => {
  try {
    return new RegExp(`^${field}:\\s*(.*)$`, "m").exec(
      readFileSync(`/proc/${pid}/status`, "utf8"),
    )?.[1];
  } catch {
    return undefined;
  }
};
const insidePid = (pid: number): number =>
  Number(status(pid, "NSpid")?.split(/\s+/).at(-1) ?? 0);
// A zombie has ended: its parent is stopped and does not collect it.
const isRunning = (pid: number): boolean => {
  const state = status(pid, "State");
  return state !== undefined && !state.startsWith("Z");
};
function isShell(pid: number): boolean {
  try {
    return SHELLS.has(basename(readlinkSync(`/proc/${pid}/exe`)));
  } catch {
    return false;
  }
}

// Remove the ready file if this run wrote it.
function removeOwn(path: string): void {
  try {
    if (readFileSync(path, "utf8") === process.env.INVOCATION_ID)
      rmSync(path, { force: true });
  } catch {
    // Not there.
  }
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const probing = args[0] === "--probe";
  const refuse = (error: unknown): number => {
    // The probe's caller reads its standard output.
    if (probing) console.log(message(error));
    else console.error(`Isomux did not start this app: ${message(error)}.`);
    return error instanceof NotReady ? 1 : SANDBOX_REFUSED_EXIT;
  };

  let sandbox: Sandbox | null = null;
  let probe: Probe | null = null;
  let asked = false;
  process.on("SIGTERM", () => {
    asked = true;
    void sandbox?.terminate();
  });
  try {
    const spec = parseSpec(args.at(-1) ?? "");
    probe = probing ? await openProbe(spec.bun, localAddresses()) : null;
    sandbox = new Sandbox(spec, probe);
    const late = Bun.sleep(SETUP_LIMIT_MS).then(() => {
      throw new NotReady("the sandbox was not ready in time");
    });
    late.catch(() => {});
    await Promise.race([sandbox.build(), late]);
    // A stop during the setup found no process to signal.
    if (asked) void sandbox.terminate();
    if (probe) {
      const refusal = await Promise.race([
        probe.verdict(),
        sandbox.ended.then(() => probe!.verdictAtEnd()),
      ]);
      sandbox.kill();
      if (refusal) throw new Refusal(refusal);
      return 0;
    }
    await sandbox.watch();
    return sandbox.finish(await sandbox.ended);
  } catch (error) {
    sandbox?.kill();
    if (!probing && sandbox) sandbox.finish(1);
    return asked ? 0 : refuse(error);
  } finally {
    probe?.close();
  }
}

process.exit(await main());
