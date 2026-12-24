// The app supervisor's host as an isolated member (member-app-host.ts,
// slice 3b of task b94dfd25) and its sync transport (sync-transport.ts). The
// properties:
// - a runner that does not answer costs the office one bound, then the
//   breaker answers at once, with no connect, until it closes;
// - a runner that answers, even with an error, opens no breaker;
// - only systemctl and journalctl run, with her environment only;
// - the "no user manager" answer is held, and a fresh ask never reads it;
// - the transport sends nothing to a listener of another uid, and gives a
//   real runner's answers back (files, a rename that never replaces).
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { spawn, type ChildProcess } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AppSupervisorError } from "../app-supervisor.ts";
import {
  createMemberAppHost,
  runnerSyncCall,
  type SyncCall,
} from "../member-app-host.ts";
import {
  encodeData,
  encodeJson,
  FRAME_STDOUT,
  RUNNER_PATH_MAX,
  type RunnerRequest,
} from "../agent-runner/frames.ts";
import { terminateSyncWorkerForTests } from "../agent-runner/sync-transport.ts";

const UID = 4711;
const exitReply = (code: number, stdout = "") => ({
  control: { type: "exit" as const, code, signal: null },
  stdout: Buffer.from(stdout),
  stderr: Buffer.alloc(0),
});

function host(call: SyncCall, clock = { t: 0 }) {
  return createMemberAppHost({
    userId: "u-alice",
    memberName: "Alice",
    uid: UID,
    socketPath: "/nowhere.sock",
    home: "/home/isomux-alice",
    agentRoot: "/home/isomux-alice/.isomux-agent",
    call,
    now: () => clock.t,
  });
}

const codeOf = (fn: () => unknown): string | null => {
  try {
    fn();
    return null;
  } catch (error) {
    return error instanceof AppSupervisorError ? error.code : "other";
  }
};

// Task 74638432: the cgroup tree is readable by all, so a slow or hostile
// runner has no part in it, and the read works while the breaker is open.
describe("a cgroup file of a member's app", () => {
  it("is read by the office itself, never through the runner", () => {
    let calls = 0;
    const h = host(() => {
      calls++;
      return null;
    });
    // /proc/self/cgroup names this process's own cgroup on every Linux.
    const own = readFileSync("/proc/self/cgroup", "utf8")
      .split("\n")
      .find((line) => line.startsWith("0::"))!
      .slice("0::".length);
    const file = join("/sys/fs/cgroup", own, "cgroup.procs");
    expect(h.readCgroupFile!(file)).toContain(String(process.pid));
    expect([h.readCgroupFile!("/sys/fs/cgroup/not-there"), calls]).toEqual([
      null,
      0,
    ]);
  });
});

describe("the breaker of a member's host", () => {
  // MUTANT: send() without the openUntil check (dies on the call count).
  it("answers at once for 60 s after a call that got no answer, then asks once", () => {
    let calls = 0;
    let answer = false;
    const clock = { t: 1_000 };
    const h = host(() => {
      calls++;
      return answer ? exitReply(0) : null;
    }, clock);
    expect(codeOf(() => h.run(["systemctl", "--user", "daemon-reload"]))).toBe(
      "member_os_user",
    );
    clock.t += 59_000;
    expect([
      codeOf(() => h.run(["systemctl", "--user", "daemon-reload"])),
      codeOf(() => h.readFile("/home/isomux-alice/x")),
      calls,
    ]).toEqual(["member_os_user", "member_os_user", 1]);
    answer = true;
    clock.t += 2_000;
    expect([
      h.run(["systemctl", "--user", "daemon-reload"]).code,
      calls,
    ]).toEqual([0, 2]);
  });

  // MUTANT: a runner error opens the breaker (dies on the second call).
  it("stays closed when the runner answers with an error", () => {
    let calls = 0;
    const h = host(() => {
      calls++;
      return {
        control: { type: "error", code: "EACCES", message: "denied" },
        stdout: Buffer.alloc(0),
        stderr: Buffer.alloc(0),
      };
    });
    expect(h.readFile("/home/isomux-alice/x")).toBeNull();
    expect(h.readFile("/home/isomux-alice/y")).toBeNull();
    expect(calls).toBe(2);
  });
});

// The member controls their runner: its answer decides which folder an app of
// the office's server may show to strangers.
describe("the real paths a member's runner answers", () => {
  const answered = (text: string) => () => ({
    control: { type: "fs" as const },
    stdout: Buffer.from(text),
    stderr: Buffer.alloc(0),
  });
  const ask = (text: string) => () =>
    host(answered(text)).realPaths(["/a", "/b"]);

  it("are taken only as one absolute path or null for each", () => {
    expect(ask('["/x",null]')()).toStrictEqual(["/x", null]);
    const taken = [
      "",
      "{",
      "null",
      '"/x"',
      '{"0":"/x","1":"/y","length":2}',
      '["/x"]',
      '["/x","/y","/z"]',
      '["/x","relative"]',
      '["/x",""]',
      '["/x",7]',
      `["/x","/${"a".repeat(RUNNER_PATH_MAX)}"]`,
    ].filter((text) => {
      try {
        ask(text)();
        return true;
      } catch {
        return false;
      }
    });
    expect(taken).toEqual([]);
  });

  it("throw member_os_user when the runner does not answer", () => {
    expect(codeOf(() => host(() => null).realPaths(["/a"]))).toBe(
      "member_os_user",
    );
  });
});

describe("what a member's host runs", () => {
  it("runs systemctl and journalctl only, as her, with her environment only", () => {
    const seen: RunnerRequest[] = [];
    const h = host((request) => {
      seen.push(request);
      return exitReply(0);
    });
    h.run(["systemctl", "--user", "daemon-reload"]);
    h.run(["journalctl", "--user", "-u", "x"]);
    expect(codeOf(() => h.run(["sh", "-c", "id"]))).toBe("supervisor_failed");
    expect(
      seen.map((r) =>
        r.op === "spawn"
          ? [r.argv[0], Object.keys(r.fullEnv ?? {}).sort(), r.env]
          : r.op,
      ),
    ).toEqual([
      [
        "systemctl",
        ["DBUS_SESSION_BUS_ADDRESS", "HOME", "PATH", "XDG_RUNTIME_DIR"],
        undefined,
      ],
      [
        "journalctl",
        ["DBUS_SESSION_BUS_ADDRESS", "HOME", "PATH", "XDG_RUNTIME_DIR"],
        undefined,
      ],
    ]);
    const env = (seen[0] as { fullEnv: Record<string, string> }).fullEnv;
    expect([env.XDG_RUNTIME_DIR, env.DBUS_SESSION_BUS_ADDRESS]).toEqual([
      `/run/user/${UID}`,
      `unix:path=/run/user/${UID}/bus`,
    ]);
    expect(
      env.PATH.split(":").every(
        (dir) => !dir.includes(process.env.HOME ?? "\0"),
      ),
    ).toBe(true);
  });

  // MUTANT: userManager(true) reads the held answer (dies on the count).
  it("holds the answer about her user manager, and a fresh ask never reads it", () => {
    let asks = 0;
    let up = false;
    const clock = { t: 0 };
    const h = host((request) => {
      if (request.op === "spawn" && request.argv[2] === "show-environment") {
        asks++;
        return exitReply(up ? 0 : 1);
      }
      return exitReply(0);
    }, clock);
    expect(h.userManager(false)).toBe(false);
    up = true;
    expect([h.userManager(false), asks]).toEqual([false, 1]);
    expect([h.userManager(true), asks]).toEqual([true, 2]);
    up = false;
    clock.t += 61_000;
    expect([h.userManager(false), asks]).toEqual([false, 3]);
  });
});

// A real runner in its own process (the transport blocks this one), run as
// this user, and a listener that accepts and never answers.
describe("the sync transport", () => {
  let dir = "";
  let child: ChildProcess | null = null;
  let silent: Server | null = null;
  const socket = () => join(dir, "runner.sock");
  const silentSocket = () => join(dir, "silent.sock");

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "member-app-host-"));
    const script = join(dir, "start.ts");
    writeFileSync(
      script,
      `import { startRunner } from ${JSON.stringify(join(import.meta.dir, "..", "agent-runner", "runner.ts"))};\nstartRunner({ socketPath: ${JSON.stringify(socket())}, serverUid: process.getuid() });\n`,
    );
    child = spawn(process.execPath, [script], { stdio: "ignore" });
    for (let i = 0; i < 200 && !existsSync(socket()); i++)
      await new Promise((r) => setTimeout(r, 25));
    silent = createServer(() => {});
    await new Promise<void>((r) => silent!.listen(silentSocket(), r));
  });
  afterAll(() => {
    child?.kill("SIGKILL");
    silent?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const me = () => process.getuid!();

  it("gives a real runner's file answers back, and a rename never replaces", () => {
    const call = runnerSyncCall(socket(), me());
    const a = join(dir, "a.txt");
    const b = join(dir, "b.txt");
    const wrote = call(
      { op: "fs", call: "writeText", path: a, mode: 0o600, exclusive: true },
      Buffer.from("hello"),
      5_000,
    );
    expect(wrote?.control.type).toBe("fs");
    const read = call(
      { op: "fs", call: "readText", path: a },
      undefined,
      5_000,
    );
    expect(read?.stdout.toString()).toBe("hello");
    writeFileSync(b, "keep");
    const onto = call(
      { op: "fs", call: "rename", path: a, to: b },
      undefined,
      5_000,
    );
    expect([
      onto?.control.type === "error" ? onto.control.code : onto?.control.type,
      readFileSync(b, "utf8"),
      existsSync(a),
    ]).toEqual(["EEXIST", "keep", true]);
    // A folder there, so the ".." path would resolve without the check.
    mkdirSync(join(dir, "x"));
    const up = call(
      // Not join(): it would take the ".." out.
      { op: "fs", call: "rename", path: a, to: `${dir}/x/../c.txt` },
      undefined,
      5_000,
    );
    expect([up?.control.type, existsSync(a)]).toEqual(["error", true]);
    const moved = call(
      { op: "fs", call: "rename", path: a, to: join(dir, "c.txt") },
      undefined,
      5_000,
    );
    expect([
      moved?.control.type,
      readFileSync(join(dir, "c.txt"), "utf8"),
    ]).toEqual(["fs", "hello"]);
  });

  it("runs a program with exactly the environment it is given", () => {
    const call = runnerSyncCall(socket(), me());
    const r = call(
      {
        op: "spawn",
        argv: ["/usr/bin/env"],
        fullEnv: { ONLY: "this" },
        stderr: "pipe",
      },
      undefined,
      5_000,
    );
    expect([r?.control, r?.stdout.toString().trim()]).toEqual([
      { type: "exit", code: 0, signal: null },
      "ONLY=this",
    ]);
  });

  // Task b7fb422c: the folder check of a sandboxed app asks for many at once.
  it("resolves many paths in one call, as the runner's user, with null for one that is not there", () => {
    let calls = 0;
    const real = runnerSyncCall(socket(), me());
    const h = host((...args) => {
      calls++;
      return real(...args);
    });
    const folder = realpathSync(mkdtempSync(join(dir, "paths-")));
    mkdirSync(join(folder, "site"));
    symlinkSync(join(folder, "site"), join(folder, "link"));
    symlinkSync(join(folder, "loop"), join(folder, "loop"));
    // A name that a line-based answer would split.
    const odd = join(folder, 'a\n"b"');
    mkdirSync(odd);
    expect(
      h.realPaths([
        join(folder, "link"),
        join(folder, "gone"),
        join(folder, "loop"),
        odd,
        join(folder, "site"),
      ]),
    ).toStrictEqual([
      join(folder, "site"),
      null,
      null,
      odd,
      join(folder, "site"),
    ]);
    expect(calls).toBe(1);
  });

  // MUTANT: no SO_PEERCRED check in the transport (dies on a reply).
  it("sends nothing to a listener of another uid", () => {
    const call = runnerSyncCall(socket(), me() + 1);
    expect(
      call(
        { op: "fs", call: "readText", path: join(dir, "c.txt") },
        undefined,
        5_000,
      ),
    ).toBeNull();
  });

  it("gives up on a listener that never answers within its bound", () => {
    const call = runnerSyncCall(silentSocket(), me());
    const begin = Date.now();
    const r = call(
      { op: "fs", call: "readText", path: "/x" },
      undefined,
      1_000,
    );
    const took = Date.now() - begin;
    expect([r, took >= 900, took < 3_000]).toEqual([null, true, true]);
  });

  it("gives null for a socket that is not there", () => {
    const call = runnerSyncCall(join(dir, "none.sock"), me());
    expect(
      call({ op: "fs", call: "readText", path: "/x" }, undefined, 5_000),
    ).toBeNull();
  });

  // Task 80702200 part 2: the transport runs in the office process (a worker
  // thread), not one python3 spawn per call (~65 ms each, most of the app
  // passes' 11.6 s at boot). Same contract as before; the cases below add
  // the properties of the new transport.
  describe("in process", () => {
    // Listeners of this uid: one that records every byte it gets, and one
    // that answers each request LATE_MS after it, with "LATE" on stdout.
    const LATE_MS = 600;
    let recording: Server | null = null;
    let late: Server | null = null;
    let received = 0;
    const recordingSocket = () => join(dir, "recording.sock");
    const lateSocket = () => join(dir, "late.sock");

    beforeAll(async () => {
      recording = createServer((c) => {
        c.on("data", (chunk: Buffer) => {
          received += chunk.length;
        });
        c.on("error", () => {});
      });
      await new Promise<void>((r) => recording!.listen(recordingSocket(), r));
      late = createServer((c) => {
        c.on("error", () => {});
        c.once("data", () => {
          setTimeout(() => {
            if (c.destroyed) return;
            for (const frame of encodeData(FRAME_STDOUT, Buffer.from("LATE")))
              c.write(frame);
            c.write(encodeJson({ type: "exit", code: 0, signal: null }));
          }, LATE_MS);
        });
      });
      await new Promise<void>((r) => late!.listen(lateSocket(), r));
    });
    afterAll(() => {
      recording?.close();
      late?.close();
    });

    const readBack = (call: SyncCall, path: string) =>
      call(
        { op: "fs", call: "readText", path },
        undefined,
        5_000,
      )?.stdout.toString() ?? null;

    // MUTANT: today's transport (spawnSync of python3).
    it("spawns no process: a call works with no python3 on PATH", () => {
      const file = join(dir, "no-spawn.txt");
      writeFileSync(file, "in process");
      const empty = mkdtempSync(join(dir, "empty-path-"));
      const path = process.env.PATH;
      process.env.PATH = empty;
      let got: string | null;
      try {
        got = readBack(runnerSyncCall(socket(), me()), file);
      } finally {
        process.env.PATH = path;
      }
      expect(got).toBe("in process");
    });

    // MUTANT: the peer check after the request is written.
    it("sends not one byte to a listener of another uid", async () => {
      received = 0;
      const r = runnerSyncCall(recordingSocket(), me() + 1)(
        { op: "fs", call: "readText", path: "/x" },
        undefined,
        2_000,
      );
      expect(r).toBeNull();
      // Bytes written before the refusal would be in by now.
      await Bun.sleep(100);
      expect(received).toBe(0);
    });

    // MUTANT: no seq check, and no new worker after a timeout: the late
    // reply waits in the port and is read as the next call's answer.
    it("never gives a late reply of a timed-out call to the next call", async () => {
      const file = join(dir, "own-answer.txt");
      writeFileSync(file, "mine");
      const begin = Date.now();
      const first = runnerSyncCall(lateSocket(), me())(
        { op: "fs", call: "readText", path: "/x" },
        undefined,
        LATE_MS / 2,
      );
      expect(first).toBeNull();
      expect(Date.now() - begin).toBeLessThan(LATE_MS);
      // The late answer has been sent by now, if anything still listens.
      await Bun.sleep(LATE_MS + 300);
      expect(readBack(runnerSyncCall(socket(), me()), file)).toBe("mine");
    });

    // MUTANT: no output bound (OUTPUT_MAX).
    it("gives null for an output over 2 MiB, and the whole output under it", () => {
      const call = runnerSyncCall(socket(), me());
      const head = (bytes: number) =>
        call(
          { op: "spawn", argv: ["head", "-c", String(bytes), "/dev/zero"] },
          undefined,
          5_000,
        );
      const under = head(2 * 1024 * 1024 - 64 * 1024);
      expect(under?.stdout.length).toBe(2 * 1024 * 1024 - 64 * 1024);
      expect(head(2 * 1024 * 1024 + 64 * 1024)).toBeNull();
    });

    // MUTANT: input sent as one frame, or without stdin-end.
    it("delivers an input larger than one frame byte for byte", () => {
      const bytes = Buffer.alloc(1536 * 1024);
      for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 7919) & 0xff;
      const file = join(dir, "big-input.bin");
      const wrote = runnerSyncCall(socket(), me())(
        {
          op: "fs",
          call: "writeText",
          path: file,
          mode: 0o600,
          exclusive: true,
        },
        bytes,
        5_000,
      );
      expect(wrote?.control.type).toBe("fs");
      expect(readFileSync(file).equals(bytes)).toBe(true);
    });

    // MUTANT: a worker that died is used again for every later call.
    it("works again after its worker died", () => {
      const file = join(dir, "after-death.txt");
      writeFileSync(file, "alive");
      const call = runnerSyncCall(socket(), me());
      expect(readBack(call, file)).toBe("alive");
      terminateSyncWorkerForTests();
      // The first call after the death may fail (within its bound) or work.
      const begin = Date.now();
      const next = call(
        { op: "fs", call: "readText", path: file },
        undefined,
        1_000,
      );
      expect(Date.now() - begin).toBeLessThan(2_500);
      expect(next === null || next.stdout.toString() === "alive").toBe(true);
      expect(readBack(call, file)).toBe("alive");
    });
  });
});
