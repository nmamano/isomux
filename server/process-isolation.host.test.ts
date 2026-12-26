// An isolated child (spawnChild with isolate) on both agent hosts: the local
// host and the agent runner (split mode), with a real bwrap. The child is the
// outer bwrap; the command runs inside a new PID namespace. Skips where this
// host cannot make one (checked directly, never through the office's probe).
import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "fs";
import { createServer, type Server } from "net";
import { tmpdir } from "os";
import { join } from "path";
import {
  localAgentHost,
  markedEnv,
  setIsolationSetupFailureListener,
  type AgentChild,
  type AgentHost,
} from "./agent-host.ts";
import { RunnerAgentHost } from "./agent-runner/client.ts";
import { startRunner } from "./agent-runner/runner.ts";
import { PROCESS_MARKER_ENV } from "./process-guard.ts";
import {
  ISOLATION_SETUP_FAILED,
  isolatedArgv,
  probeProcessIsolation,
} from "./process-isolation.ts";
import {
  bwrapMakesPidNamespace,
  killMarked,
  pidsWith,
  waitFor,
} from "./test-support/process-markers.ts";

const pidNamespaces = bwrapMakesPidNamespace();

let dir: string;
let marker: string;
let runner: { stop(): void } | null = null;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "process-isolation-host-"));
  marker = `iso-host-${process.pid}-${Math.random().toString(36).slice(2, 10)}`;
});

afterEach(() => {
  killMarked(marker);
  runner?.stop();
  runner = null;
  rmSync(dir, { recursive: true, force: true });
});

const hosts: [string, () => Promise<AgentHost>][] = [
  ["local host", async () => localAgentHost],
  [
    "agent runner",
    async () => {
      const socketPath = join(dir, "runner.sock");
      runner = startRunner({
        socketPath,
        serverUid: process.getuid!(),
        readPeerUid: () => process.getuid!(),
        killGraceMs: 300,
      });
      return RunnerAgentHost.connect(socketPath);
    },
  ],
];

function script(name: string, body: string): string {
  const path = join(dir, name);
  writeFileSync(path, `#!/bin/bash\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

// Every event of a child, in order; done resolves at close.
function record(child: AgentChild): { events: string[]; done: Promise<void> } {
  const events: string[] = [];
  child.on("spawn", () => events.push("spawn"));
  child.on("exit", (code, signal) => events.push(`exit:${code}:${signal}`));
  child.on("error", (error: NodeJS.ErrnoException) =>
    events.push(`error:${error.code}`),
  );
  const done = new Promise<void>((resolve) =>
    child.on("close", () => resolve()),
  );
  return { events, done };
}

async function stdoutOf(child: AgentChild): Promise<string> {
  let out = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => (out += chunk));
  await new Promise<void>((resolve) => child.on("close", () => resolve()));
  return out;
}

// A command that traps SIGTERM and takes half a second to clean up before it
// writes `${dir}/${name}.graceful`, so a SIGKILL that follows the signal at
// once leaves no file. It starts a marked background sleep (its output
// closed, so it cannot hold the child's stdout open), prints "ready" and
// waits.
function slowCleanup(name: string, extra = "", seconds = 0.5): string {
  return script(
    `${name}.sh`,
    `trap 'sleep ${seconds}; echo graceful > ${dir}/${name}.graceful; exit 0' TERM
(exec -a ${marker}-${name}-bg sleep 300) </dev/null >/dev/null 2>&1 &
${extra}
echo ready
wait; wait`,
  );
}

async function ready(child: AgentChild): Promise<void> {
  child.stdout.setEncoding("utf8");
  await new Promise<void>((resolve) => {
    let out = "";
    const onData = (chunk: string) => {
      out += chunk;
      if (out.includes("ready")) {
        child.stdout.off("data", onData);
        child.stdout.resume();
        resolve();
      }
    };
    child.stdout.on("data", onData);
  });
}

describe.skipIf(!pidNamespaces).each(hosts)(
  "isolated child on the %s",
  (_name, makeHost) => {
    let host: AgentHost;
    beforeEach(async () => {
      host = await makeHost();
    });

    it("does not show the command processes outside its namespace", async () => {
      const outside = Bun.spawn([
        "bash",
        "-c",
        `exec -a ${marker}-outside sleep 300`,
      ]);
      try {
        expect(
          await waitFor(() => pidsWith(`${marker}-outside`).length === 1),
        ).toBe(true);
        const list = ["bash", "-c", "cat /proc/[0-9]*/cmdline | tr '\\0' ' '"];
        const inside = await stdoutOf(host.spawnChild(list, { isolate: true }));
        // The enabling condition: the listing read the namespace's own processes.
        // Booleans, not the listing: a failure must not print every command
        // line on the host.
        expect(inside.includes("cat")).toBe(true);
        expect(inside.includes(`${marker}-outside`)).toBe(false);
        // The control: the same listing without isolate sees the process.
        const plain = await stdoutOf(host.spawnChild(list));
        expect(plain.includes(`${marker}-outside`)).toBe(true);
      } finally {
        outside.kill("SIGKILL");
      }
    });

    it("lets the command clean up on kill(SIGTERM), then ends the whole namespace", async () => {
      const child = host.spawnChild([slowCleanup("kill")], { isolate: true });
      const { done } = record(child);
      await ready(child);
      expect(
        await waitFor(() => pidsWith(`${marker}-kill-bg`).length === 1),
      ).toBe(true);
      child.kill("SIGTERM");
      await done;
      expect(existsSync(join(dir, "kill.graceful"))).toBe(true);
      expect(
        await waitFor(() => pidsWith(`${marker}-kill-bg`).length === 0, 1000),
      ).toBe(true);
    });

    // signalGroup reaches a whole launcher tree today (the Codex close path
    // relies on it). Inside a namespace it reaches a process that left the
    // group too, and the command still gets its clean-up time.
    it("signals every process in the namespace on signalGroup(SIGTERM)", async () => {
      // own-session.sh says it is ready only after its trap is set, and the
      // command waits for that before it says ready itself.
      const own = script(
        "own-session.sh",
        `trap 'sleep 0.3; echo graceful > ${dir}/own.graceful; exit 0' TERM
touch ${dir}/own.ready
sleep 300 & wait`,
      );
      const child = host.spawnChild(
        [
          slowCleanup(
            "group",
            `setsid ${own} </dev/null >/dev/null 2>&1 &
while [ ! -e ${dir}/own.ready ]; do sleep 0.01; done`,
          ),
        ],
        { isolate: true },
      );
      const { done } = record(child);
      await ready(child);
      child.signalGroup("SIGTERM");
      await done;
      expect(existsSync(join(dir, "group.graceful"))).toBe(true);
      expect(
        await waitFor(() => existsSync(join(dir, "own.graceful")), 1000),
      ).toBe(true);
    });

    it("ends the whole namespace at once on kill(SIGKILL)", async () => {
      const child = host.spawnChild([slowCleanup("sigkill")], {
        isolate: true,
      });
      const { done } = record(child);
      await ready(child);
      expect(
        await waitFor(() => pidsWith(`${marker}-sigkill-bg`).length === 1),
      ).toBe(true);
      child.kill("SIGKILL");
      await done;
      expect(
        await waitFor(
          () => pidsWith(`${marker}-sigkill-bg`).length === 0,
          1000,
        ),
      ).toBe(true);
      expect(existsSync(join(dir, "sigkill.graceful"))).toBe(false);
    });

    // The real bwrap, first on the child's PATH behind a wrapper that adds a
    // bind of a missing source: bwrap reports its child pid, then fails its
    // setup. The command never runs, and the start fails as an error, not as
    // the command's exit.
    it("reports a failed bwrap setup as an error and never runs the command", async () => {
      const bin = join(dir, "bin");
      mkdirSync(bin);
      writeFileSync(
        join(bin, "bwrap"),
        `#!/bin/bash\nexec ${Bun.which("bwrap")} --bind ${dir}/missing ${dir}/target "$@"\n`,
      );
      chmodSync(join(bin, "bwrap"), 0o755);
      const ran = join(dir, "ran");
      const child = host.spawnChild(["bash", "-c", `echo yes > ${ran}`], {
        isolate: true,
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
      });
      const { events, done } = record(child);
      await done;
      expect(existsSync(ran)).toBe(false);
      expect(events).toContain(`error:${ISOLATION_SETUP_FAILED}`);
    });

    // The kernel limit (processCap) and the hidden systemd socket, as the
    // command sees them. The user manager's folder is private to its user, so
    // each host looks for the socket itself.
    it("gives the command its task limit, hides the user manager's socket, and stays pid 2", async () => {
      const listeners: Server[] = [];
      const listen = async (path: string) => {
        const server = createServer();
        listeners.push(server);
        await new Promise<void>((resolve) => server.listen(path, resolve));
      };
      mkdirSync(join(dir, "systemd"));
      await listen(join(dir, "systemd", "private"));
      await listen(join(dir, "bus"));
      const look = [
        "bash",
        "-c",
        'echo "$$ $(ulimit -Su) $(ulimit -Hu)"; for s in systemd/private bus; do [ -S "$XDG_RUNTIME_DIR/$s" ] && echo "$s"; done; true',
      ];
      const env = { ...process.env, XDG_RUNTIME_DIR: dir };
      try {
        // The control: outside, both are there.
        expect((await host.run(look, { env })).stdout).toContain(
          "systemd/private\nbus\n",
        );
        const capped = await stdoutOf(
          host.spawnChild(look, { env, isolate: true, processCap: 2_048 }),
        );
        expect(capped).toBe("2 2048 2048\nbus\n");
        // run takes the same options (the probe uses them).
        const ran = await host.run(look, {
          env,
          isolate: true,
          processCap: 3_072,
        });
        expect(ran.stdout).toBe("2 3072 3072\nbus\n");
      } finally {
        for (const server of listeners) server.close();
      }
    });

    // The guard finds the sessions on a shared OpenCode server by it: their
    // processes run in a namespace that no host spawned as a session's.
    it("lets the office read the marker of a process in the namespace", async () => {
      const env = markedEnv({ ...process.env }, "agent-a");
      const child = host.spawnChild([slowCleanup("marked")], {
        isolate: true,
        env,
      });
      const { done } = record(child);
      await ready(child);
      const inside = `${marker}-marked-bg`;
      expect(await waitFor(() => pidsWith(inside).length === 1)).toBe(true);
      const environ = readFileSync(
        `/proc/${pidsWith(inside)[0]}/environ`,
        "utf8",
      ).split("\0");
      // A boolean: a failure must not print an environment.
      expect(
        environ.includes(`${PROCESS_MARKER_ENV}=${env[PROCESS_MARKER_ENV]}`),
      ).toBe(true);
      child.kill("SIGKILL");
      await done;
    });

    it("starts a session whose hard limit is already below the cap", async () => {
      const child = host.spawnChild(["bash", "-c", "ulimit -Hu"], {
        isolate: true,
        // Far above any machine's own hard limit.
        processCap: 2 ** 31,
      });
      const { events, done } = record(child);
      const out = await stdoutOf(child);
      await done;
      expect(events).toContain("exit:0:null");
      expect(Number(out)).toBeLessThan(2 ** 31);
    });

    it("reports the command's own failing exit as an exit, not a setup error", async () => {
      const child = host.spawnChild(["bash", "-c", "exit 3"], {
        isolate: true,
      });
      const { events, done } = record(child);
      await done;
      expect(events).toContain("exit:3:null");
      expect(events.filter((event) => event.startsWith("error"))).toEqual([]);
    });
  },
);

// bwrap's status pipe (fd 3) can end after the child's "close" (task
// eda8113e: Bun emitted "close" before the status of a fast command came).
// A fake bwrap first on the child's PATH exits at once while a background
// process holds fd 3, so the order is certain, and no real bwrap is needed.
describe.each(hosts)("bwrap status on the %s", (_name, makeHost) => {
  let host: AgentHost;
  let setupFailures: number;
  beforeEach(async () => {
    host = await makeHost();
    setupFailures = 0;
    setIsolationSetupFailureListener(() => setupFailures++);
  });
  afterEach(() => setIsolationSetupFailureListener(null));

  // The fake bwrap: holder runs in the background with fd 3 and no other
  // output (so only fd 3 stays open); once it runs, the script runs end. The holder
  // leads its own session, so the runner's stop of the child's process group
  // at the end of the operation does not end it.
  function fakeBwrapEnv(holder: string, end: string): NodeJS.ProcessEnv {
    const bin = join(dir, "bin");
    mkdirSync(bin);
    writeFileSync(
      join(bin, "bwrap"),
      `#!/bin/bash
setsid bash -c 'touch ${dir}/held; ${holder}' ${marker}-holder </dev/null >/dev/null 2>&1 &
while [ ! -e ${dir}/held ]; do sleep 0.01; done
${end}
`,
    );
    chmodSync(join(bin, "bwrap"), 0o755);
    return { ...process.env, PATH: `${bin}:${process.env.PATH}` };
  }

  it("reads an exit-code that comes after the close as the command's exit", async () => {
    // What a real bwrap writes for a command that ran and exited 0.
    const status = join(dir, "status");
    writeFileSync(status, '{"child-pid": 2}\n{"exit-code": 0}\n');
    const env = fakeBwrapEnv(`sleep 0.2; cat ${status} >&3`, "exit 0");
    const child = host.spawnChild(["true"], { isolate: true, env });
    const { events, done } = record(child);
    await done;
    expect(events.filter((event) => event !== "spawn")).toEqual([
      "exit:0:null",
    ]);
    expect(setupFailures).toBe(0);
  });

  // The flip: the same late end of fd 3 with no exit-code line is still a
  // failed setup.
  it("reports a setup failure when fd 3 ends late with no exit-code", async () => {
    const env = fakeBwrapEnv("sleep 0.2", "exit 0");
    const child = host.spawnChild(["true"], { isolate: true, env });
    const { events, done } = record(child);
    await done;
    expect(events.filter((event) => event !== "spawn")).toEqual([
      `error:${ISOLATION_SETUP_FAILED}`,
    ]);
    expect(setupFailures).toBe(1);
  });

  // A signal exit needs no status: the close does not wait for fd 3, which
  // stays open until the test releases it.
  it("closes at once on a signal exit while fd 3 is still open", async () => {
    const release = join(dir, "release");
    const env = fakeBwrapEnv(
      `while [ ! -e ${release} ]; do sleep 0.01; done`,
      "kill -TERM $$",
    );
    const child = host.spawnChild(["true"], { isolate: true, env });
    const { events, done } = record(child);
    try {
      const closed = await Promise.race([
        done.then(() => true),
        Bun.sleep(2000).then(() => false),
      ]);
      // The enabling condition: fd 3 was still held when the close came. Not a
      // count of 1: the holder's loop forks, and a child shows the marker too
      // until it execs sleep.
      expect(pidsWith(`${marker}-holder`).length).toBeGreaterThan(0);
      expect(closed).toBe(true);
      expect(events.filter((event) => event !== "spawn")).toEqual([
        "exit:null:SIGTERM",
      ]);
      expect(setupFailures).toBe(0);
    } finally {
      writeFileSync(release, "");
    }
  });
});

// Headless Chrome inside the namespace (task ffb7007c): wherever the probe
// turns isolation on, agents must still reach a local page with a browser.
// On Ubuntu with bwrap's AppArmor profile, Chrome there gets no network, so
// the probe must say not available. The case passes at once where the probe
// says not available, as in an agent session, where a nested bwrap fails; it
// tests something only where bwrap works, for example under systemd-run --user.
const chrome = Bun.which("google-chrome") ?? Bun.which("chromium");
describe.skipIf(chrome === null || Bun.which("bwrap") === null)(
  "headless Chrome in the namespace",
  () => {
    it("loads a 127.0.0.1 page wherever the probe turns isolation on", async () => {
      const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: () =>
          new Response(`<p>${marker}</p>`, {
            headers: { "content-type": "text/html" },
          }),
      });
      const load = (wrap: boolean) => {
        const argv = [
          "timeout",
          "30",
          chrome!,
          "--headless=new",
          "--no-sandbox",
          `--user-data-dir=${join(dir, wrap ? "inside" : "outside")}`,
          "--dump-dom",
          `http://127.0.0.1:${server.port}/`,
        ];
        return localAgentHost.run(
          wrap ? isolatedArgv(argv, { dieWithParent: true }) : argv,
        );
      };
      try {
        const probe = await probeProcessIsolation({
          platform: process.platform,
          env: process.env,
          run: (argv, options) => localAgentHost.run(argv, options),
        });
        if (!probe.available) return;
        // The control: Chrome loads the page outside the namespace.
        expect((await load(false)).stdout.includes(marker)).toBe(true);
        // A failed load dumps Chrome's error page, which names the net error.
        const inside = await load(true);
        expect({
          loaded: inside.stdout.includes(marker),
          error: /\bERR_[A-Z_]+/.exec(inside.stdout)?.[0] ?? null,
        }).toEqual({ loaded: true, error: null });
      } finally {
        await server.stop(true);
      }
    }, 90_000);
  },
);

// The runner stops what a connection started when the connection ends (the
// server went away). For an isolated child that stop also gives the command
// its clean-up time: here 0.1 s, inside the runner's 300 ms grace.
describe.skipIf(!pidNamespaces)(
  "isolated child when the runner connection ends",
  () => {
    it("lets the command clean up, then ends the namespace", async () => {
      const host = await hosts[1][1]();
      const child = host.spawnChild([slowCleanup("lost", "", 0.1)], {
        isolate: true,
      });
      await ready(child);
      expect(
        await waitFor(() => pidsWith(`${marker}-lost-bg`).length === 1),
      ).toBe(true);
      runner!.stop();
      runner = null;
      expect(
        await waitFor(() => existsSync(join(dir, "lost.graceful")), 1000),
      ).toBe(true);
      expect(
        await waitFor(() => pidsWith(`${marker}-lost-bg`).length === 0, 1000),
      ).toBe(true);
    });
  },
);

// Task 14e12aa8: the Codex client's SIGKILL escalation fires after its grace
// even when the child has exited. By then an isolated child's namespace is
// gone (--die-with-parent), and the outer pid may be another process's, so
// signalGroup must signal nothing. Runs wherever bwrap exists: where it
// cannot make a namespace, its failed setup is an exited child too.
describe.skipIf(Bun.which("bwrap") === null)(
  "isolated child on the local host, after it exited",
  () => {
    it("signals nothing on signalGroup", async () => {
      const child = localAgentHost.spawnChild(["true"], { isolate: true });
      const { done } = record(child);
      await done;
      // Recorded, never sent: a wrong signal must not reach a real process.
      const kill = spyOn(process, "kill").mockImplementation(() => true);
      try {
        child.signalGroup("SIGKILL");
        child.signalGroup("SIGTERM");
        // The enabling condition: an outer bwrap that started and exited.
        expect({
          started: child.pid !== undefined,
          exited: child.exitCode !== null || child.signalCode !== null,
          signals: kill.mock.calls.length,
        }).toEqual({ started: true, exited: true, signals: 0 });
      } finally {
        kill.mockRestore();
      }
    });
  },
);
