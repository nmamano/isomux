// The runner and its client as one user: a test cannot change uid, so the peer
// check runs through an injected uid reader here. The split rig
// (server/test-support/split-rig.integration.test.ts) checks a real foreign uid.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { execFileSync, spawnSync } from "child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "fs";
import { connect, createServer, type Server } from "net";
import { tmpdir } from "os";
import { dirname, join } from "path";
import {
  AgentHostLostError,
  officeAgentHost,
  setOfficeAgentHost,
  type SpawnChildOptions,
} from "../agent-host.ts";
import { SANDBOX_REFUSED_EXIT } from "../app-sandbox/spec.ts";
import { claudeProjectDir } from "../cwd-utils.ts";
import {
  copySessionFilesInAgentSpace,
  removeSessionSourceInAgentSpace,
} from "../session-account-move.ts";
import { runIsomuxDiff } from "../isomux-diff.ts";
import {
  exitRunner,
  readRunnerInfo,
  RunnerAgentHost,
  RunnerChild,
  RUNNER_PEER_REFUSED,
  RunnerProcess,
  runnerFs,
  runRunnerEntry,
} from "./client.ts";
import {
  createFrameDecoder,
  encodeFrame,
  encodeJson,
  encodeData,
  FRAME_STDIN,
  FRAME_JSON,
  FRAME_STDOUT,
} from "./frames.ts";
import { ENTRY_NAMES, parseRunnerArgs, startRunner } from "./runner.ts";
import { AGENT_OOM_SCORE_ADJ } from "../oom-stamp.ts";
import { mintProcessMarker, PROCESS_MARKER_ENV } from "../process-guard.ts";
import { expectRejection } from "../test-support/expect-rejection.ts";
import { oomScoreOf, ownOomScore } from "../test-support/process-markers.ts";
import { requireSafeId } from "../safe-id.ts";
import {
  closedSignInsDb,
  PLANTED,
} from "../test-support/opencode-sign-ins-db.ts";

let dir: string;
let socketPath: string;
let runner: { stop(): void } | null = null;
let fake: Server | null = null;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "agent-runner-"));
  socketPath = join(dir, "runner.sock");
});

afterEach(() => {
  runner?.stop();
  runner = null;
  fake?.close();
  fake = null;
  rmSync(dir, { recursive: true, force: true });
});

function start(peerUid = process.getuid!(), killGraceMs?: number) {
  runner = startRunner({
    socketPath,
    serverUid: process.getuid!(),
    readPeerUid: () => peerUid,
    killGraceMs,
  });
}

// Running, and not a zombie waiting for its parent.
function running(pid: number): boolean {
  try {
    return readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1][0] !== "Z";
  } catch {
    return false;
  }
}

async function waitFor(check: () => boolean, ms = 3000): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (check()) return true;
    await Bun.sleep(25);
  }
  return check();
}

function fakeRunner(onConnection: (socket: import("net").Socket) => void) {
  fake = createServer(onConnection);
  return new Promise<void>((resolve) => fake!.listen(socketPath, resolve));
}

describe("agent runner spawn", () => {
  it("pipes stdin to stdout and reports the exit code", async () => {
    start();
    const child = new RunnerProcess(socketPath, ["sh", "-c", "cat; exit 3"]);
    void child.stdin.write("hello runner\n");
    void child.stdin.end();
    expect(await new Response(child.stdout).text()).toBe("hello runner\n");
    expect(await child.exited).toBe(3);
    expect(child.pid).toBeGreaterThan(0);
  });

  // Task 3a2de351: an engine resumed through a runner host gets its session's
  // files back from the store, touched, before it starts; the runner does it
  // as its own user (the agent user, or the member). The store is filled by
  // keepSessionFiles, as at a turn end.
  // MUTANTS: the runner's spawn handler ignores `prepare` (the child sees no
  // file); runs it after startChild (the child can start first: seen as a
  // missing file); RunnerChild drops `prepare` from the spawn frame.
  it("runs the session-files step of a spawn before the child starts", async () => {
    const { keepSessionFiles } = await import("../engine-session-store.ts");
    start();
    const sid = "7e570000-0000-4000-8000-000000000001";
    const root = join(dir, "projects", "-work");
    const transcript = join(root, `${sid}.jsonl`);
    mkdirSync(root, { recursive: true });
    writeFileSync(transcript, "the whole conversation\n");
    const old = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
    utimesSync(transcript, old, old);
    const agentStore = join(dir, "agent-root", "engine-sessions", "agent-r");
    const entries = [`${sid}.jsonl`, `${sid}/`];
    keepSessionFiles({
      root,
      entries,
      agentStore,
      sessionId: requireSafeId(sid),
    });
    rmSync(transcript);
    const host = await RunnerAgentHost.connect(socketPath);
    const child = host.spawnChild(
      ["sh", "-c", `stat -c '%i %Y' '${transcript}'`],
      { prepare: { root, entries, store: join(agentStore, sid) } },
    );
    let out = "";
    child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
    const code = await new Promise<number | null>((resolve) =>
      child.once("close", (c: number | null) => resolve(c)),
    );
    expect([code, out.trim() !== ""]).toEqual([0, true]);
    const [ino, mtimeSec] = out.trim().split(" ").map(Number);
    expect(ino).toBe(statSync(join(agentStore, sid, `${sid}.jsonl`)).ino);
    expect(mtimeSec * 1000).toBeGreaterThan(Date.now() - 60_000);
  });

  // Task a68f2849: a resumed Claude CLI counts its cost on from the last
  // cost-state of its transcript. The runner reads it as its own user after
  // the step put the files back, and answers it in "spawned", before any
  // output, so the office sets the base before the first report.
  // MUTANTS: the read before prepareResume (null: the transcript is only in
  // the store); the answer after the child's output; no answer; an answer
  // without costState.
  it("answers the restored cost of a resume before the child's output", async () => {
    const { keepSessionFiles } = await import("../engine-session-store.ts");
    start();
    const sid = "7e570000-0000-4000-8000-000000000002";
    const root = join(dir, "projects", "-work");
    const transcript = join(root, `${sid}.jsonl`);
    mkdirSync(root, { recursive: true });
    const row = (total: number) =>
      JSON.stringify({
        type: "cost-state",
        sessionId: sid,
        totalCostUSD: total,
      });
    writeFileSync(transcript, `${row(0.25)}\n${row(0.5)}\n{}\n`);
    const agentStore = join(dir, "agent-root", "engine-sessions", "agent-r");
    const entries = [`${sid}.jsonl`, `${sid}/`];
    keepSessionFiles({
      root,
      entries,
      agentStore,
      sessionId: requireSafeId(sid),
    });
    rmSync(transcript);
    const host = await RunnerAgentHost.connect(socketPath);
    const run = async (options: SpawnChildOptions) => {
      const events: string[] = [];
      const child = host.spawnChild(["echo", "out"], {
        ...options,
        onRestoredCost: (cost) => events.push(`cost ${cost}`),
      });
      child.stdout.on("data", () => events.push("stdout"));
      const code = await new Promise<number | null>((resolve) =>
        child.once("close", (c: number | null) => resolve(c)),
      );
      return { code, events: [...new Set(events)] };
    };
    const prepare = { root, entries, store: join(agentStore, sid) };
    expect(
      await run({ prepare, costState: { path: transcript, sessionId: sid } }),
    ).toEqual({ code: 0, events: ["cost 0.5", "stdout"] });
    // Nothing to read: null, still before the output.
    expect(
      await run({
        costState: { path: join(root, "none.jsonl"), sessionId: sid },
      }),
    ).toEqual({ code: 0, events: ["cost null", "stdout"] });
    // No costState: no answer.
    expect(await run({ prepare })).toEqual({ code: 0, events: ["stdout"] });
  });

  // MUTANT: the runner's spawn check lets any costState through.
  it("refuses a spawn with a malformed costState", async () => {
    start();
    const host = await RunnerAgentHost.connect(socketPath);
    for (const costState of [
      { path: "relative.jsonl", sessionId: "s" },
      { path: join(dir, "a.jsonl"), sessionId: 7 },
    ]) {
      const child = host.spawnChild(["echo", "out"], {
        costState: costState as unknown as SpawnChildOptions["costState"],
      });
      let out = "";
      child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
      // The first of an error and a run to its end.
      const end = await new Promise<string | undefined>((resolve) => {
        child.once("error", (e: NodeJS.ErrnoException) => resolve(e.code));
        child.once("close", () => resolve("ran"));
      });
      expect([end, out]).toEqual(["bad_request", ""]);
    }
  });

  // Task 2abdc171 (GitHub #120), task 36683fb5: a Claude CLI started through
  // a runner host gets the key step on the runner's side, as the runner's
  // user: a variable key leaves the CLI's env, with or without a Claude
  // sign-in (this folder has none), and a session's commands get it back
  // from the env file.
  // MUTANTS: the spawn handler ignores claudeKeys (the child sees the key);
  // RunnerChild drops claudeKeys from the spawn frame; the step keeps the key
  // in the engine when no sign-in exists.
  it("runs the Claude key step before the child starts", async () => {
    start();
    const config = join(dir, "claude");
    mkdirSync(config);
    const envFile = join(dir, "agent-root", "claude-env", "agent-r.sh");
    const host = await RunnerAgentHost.connect(socketPath);
    const child = host.spawnChild(
      [
        "sh",
        "-c",
        'printf "%s|%s" "${ANTHROPIC_API_KEY-unset}" "${CLAUDE_ENV_FILE-none}"',
      ],
      {
        env: {
          PATH: process.env.PATH,
          CLAUDE_CONFIG_DIR: config,
          ANTHROPIC_API_KEY: "sk-ant-api03-runner",
        },
        claudeKeys: { envFile },
      },
    );
    let out = "";
    child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
    const code = await new Promise<number | null>((resolve) =>
      child.once("close", (c: number | null) => resolve(c)),
    );
    expect([code, out]).toEqual([0, `unset|${envFile}`]);
    expect(statSync(envFile).mode & 0o777).toBe(0o600);
    const sourced = spawnSync(
      "sh",
      ["-c", '. "$1"; printf %s "$ANTHROPIC_API_KEY"', "_", envFile],
      { env: { PATH: process.env.PATH }, encoding: "utf8" },
    );
    expect(sourced.stdout).toBe("sk-ant-api03-runner");
  });

  // Part 2: the provider key crosses to the runner under its private name;
  // the child gets it as ANTHROPIC_API_KEY and never sees the private name.
  // MUTANT: the runner spawns with the env as it came (no key step).
  it("gives the CLI the provider key as its sign-in, and never the private name", async () => {
    start();
    const envFile = join(dir, "agent-root", "claude-env", "agent-p.sh");
    const host = await RunnerAgentHost.connect(socketPath);
    const child = host.spawnChild(
      [
        "sh",
        "-c",
        'printf "%s|%s" "${ANTHROPIC_API_KEY-unset}" "${ISOMUX_CLAUDE_PROVIDER_KEY-unset}"',
      ],
      {
        env: {
          PATH: process.env.PATH,
          CLAUDE_CONFIG_DIR: join(dir, "no-sign-in"),
          ISOMUX_CLAUDE_PROVIDER_KEY: "sk-ant-api03-provider",
          ANTHROPIC_API_KEY: "sk-ant-api03-variable",
        },
        claudeKeys: { envFile },
      },
    );
    let out = "";
    child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
    const code = await new Promise<number | null>((resolve) =>
      child.once("close", (c: number | null) => resolve(c)),
    );
    expect([code, out]).toEqual([0, "sk-ant-api03-provider|unset"]);
    const sourced = spawnSync(
      "sh",
      ["-c", '. "$1"; printf %s "$ANTHROPIC_API_KEY"', "_", envFile],
      { env: { PATH: process.env.PATH }, encoding: "utf8" },
    );
    expect(sourced.stdout).toBe("sk-ant-api03-variable");
  });

  // Task e1aabe70: a Vertex service account key crosses to the runner under
  // the cloud's private name; the runner writes it to the step's key file
  // as its own user and names that file to the CLI, which never sees the
  // private name. The commands keep their own path through the env file.
  // MUTANTS: the runner spawns with the env as it came (no key step); the
  // runner drops vertexKeyFile from the step.
  it("writes the Vertex key file and names it to the CLI", async () => {
    start();
    const envFile = join(dir, "agent-root", "claude-env", "agent-v.sh");
    const keyFile = join(dir, "agent-root", "claude-env", "agent-v.gcp.json");
    const json = JSON.stringify({
      type: "service_account",
      private_key:
        "-----BEGIN PRIVATE KEY-----\nMIIrunner\n-----END PRIVATE KEY-----\n",
      client_email: "a@p.iam.gserviceaccount.com",
    });
    const host = await RunnerAgentHost.connect(socketPath);
    const child = host.spawnChild(
      [
        "sh",
        "-c",
        'printf "%s|%s" "${GOOGLE_APPLICATION_CREDENTIALS-unset}" "${ISOMUX_CLAUDE_CLOUD_CREDENTIALS-unset}"',
      ],
      {
        env: {
          PATH: process.env.PATH,
          CLAUDE_CODE_USE_VERTEX: "1",
          GOOGLE_APPLICATION_CREDENTIALS: "/home/m/for-commands.json",
          ISOMUX_CLAUDE_CLOUD_CREDENTIALS: JSON.stringify({
            env: {},
            vertexKeyJson: json,
          }),
        },
        claudeKeys: { envFile, vertexKeyFile: keyFile },
      },
    );
    let out = "";
    child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
    const code = await new Promise<number | null>((resolve) =>
      child.once("close", (c: number | null) => resolve(c)),
    );
    expect([code, out]).toEqual([0, `${keyFile}|unset`]);
    expect(readFileSync(keyFile, "utf8")).toBe(json);
    expect(statSync(keyFile).mode & 0o777).toBe(0o600);
    const sourced = spawnSync(
      "sh",
      [
        "-c",
        '. "$1"; printf %s "$GOOGLE_APPLICATION_CREDENTIALS"',
        "_",
        envFile,
      ],
      { env: { PATH: process.env.PATH }, encoding: "utf8" },
    );
    expect(sourced.stdout).toBe("/home/m/for-commands.json");
  });

  // MUTANTS: the runner's spawn check lets any claudeKeys through; it
  // checks envFile and not vertexKeyFile.
  it("refuses a spawn with a malformed claudeKeys", async () => {
    start();
    const host = await RunnerAgentHost.connect(socketPath);
    for (const claudeKeys of [
      "no",
      { envFile: "relative/a.sh" },
      { envFile: 7 },
      // Task e1aabe70: the runner writes the key file as its user too.
      { vertexKeyFile: "relative/k.json" },
      { vertexKeyFile: 7 },
    ]) {
      const child = host.spawnChild(["echo", "out"], {
        claudeKeys: claudeKeys as unknown as SpawnChildOptions["claudeKeys"],
      });
      let out = "";
      child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
      const end = await new Promise<string | undefined>((resolve) => {
        child.once("error", (e: NodeJS.ErrnoException) => resolve(e.code));
        child.once("close", () => resolve("ran"));
      });
      expect([JSON.stringify(claudeKeys), end, out]).toEqual([
        JSON.stringify(claudeKeys),
        "bad_request",
        "",
      ]);
    }
  });

  // The runner runs as the member, who can send any value: the client keeps
  // only a finite number >= 0 (a forged one can only lower the base, which
  // raises the member's own count).
  // MUTANT: the client passes the field on unchecked.
  it("passes on only a finite, non-negative restored cost", async () => {
    let answer = "";
    await fakeRunner((socket) => {
      socket.once("data", () => {
        socket.write(
          encodeFrame(
            FRAME_JSON,
            Buffer.from(
              `{"type":"spawned","pid":1,"restoredCostUSD":${answer}}`,
            ),
          ),
        );
        socket.end(encodeJson({ type: "exit", code: 0, signal: null }));
      });
    });
    const seen: (number | null)[] = [];
    for (answer of ["-1", "1e999", '"2"', "{}", "2.5"]) {
      const child = new RunnerChild(
        socketPath,
        ["x"],
        {},
        {
          costState: { path: join(dir, "t.jsonl"), sessionId: "s" },
          onRestoredCost: (cost) => seen.push(cost),
        },
      );
      await new Promise((resolve) => child.once("close", resolve));
    }
    expect(seen).toEqual([null, null, null, null, 2.5]);
  });

  // Task 99f1d1ec (formal/usage F4): on a runner host the restored cost comes
  // in "spawned", after the CLI started. When the office cannot save it,
  // onRestoredCost throws: the client stops the child, passes none of its
  // output on (no report of it may reach the ledger), and fails the start
  // with that error. The fake runner sends the child's output in the same
  // write as "spawned".
  // MUTANTS: the throw escapes the socket handler; the client does not
  // signal the child; the stdout frame after "spawned" is still pushed; the
  // child ends with "exit" and no error.
  it("stops the child when its restored cost cannot be saved", async () => {
    const controls: { type: string; op?: string }[] = [];
    await fakeRunner((socket) => {
      const decode = createFrameDecoder();
      let answered = false;
      // No signal: end as a clean exit, so the test fails instead of hanging.
      const timer = setTimeout(
        () => socket.end(encodeJson({ type: "exit", code: 0, signal: null })),
        2000,
      );
      socket.on("data", (chunk: Buffer) => {
        for (const frame of decode(chunk)) {
          if (frame.type !== FRAME_JSON) continue;
          const message = JSON.parse(frame.payload.toString());
          controls.push(message);
          if (!answered) {
            answered = true;
            socket.write(
              Buffer.concat([
                encodeJson({ type: "spawned", pid: 1, restoredCostUSD: 0 }),
                encodeFrame(FRAME_STDOUT, Buffer.from('{"type":"system"}\n')),
              ]),
            );
          } else if (message.type === "signal") {
            clearTimeout(timer);
            socket.end(
              encodeJson({ type: "exit", code: null, signal: message.signal }),
            );
          }
        }
      });
    });
    const failure = new Error("usage not saved");
    let calls = 0;
    const child = new RunnerChild(
      socketPath,
      ["x"],
      {},
      {
        costState: { path: join(dir, "t.jsonl"), sessionId: "s" },
        onRestoredCost: () => {
          calls++;
          throw failure;
        },
      },
    );
    let out = "";
    const errors: unknown[] = [];
    const exits: unknown[] = [];
    child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
    const ended = new Promise((resolve) => child.stdout.once("end", resolve));
    child.on("error", (e) => errors.push(e));
    child.on("exit", (code) => exits.push(code));
    await new Promise((resolve) => child.once("close", resolve));
    await ended;
    expect(calls).toBe(1);
    expect(controls.some((c) => c.type === "signal")).toBe(true);
    expect(out).toBe("");
    expect(exits).toEqual([]);
    expect(errors.length).toBe(1);
    expect((errors[0] as Error).message).toBe(failure.message);
  });

  it("drains late input after the exit report until the peer closes", async () => {
    start();
    const socket = connect({ path: socketPath, allowHalfOpen: true });
    const errors: Error[] = [];
    socket.on("error", (error) => errors.push(error));
    const closed = new Promise<void>((resolve) =>
      socket.once("close", () => resolve()),
    );
    const decode = createFrameDecoder();
    const controls: { type: string; code?: number }[] = [];
    socket.on("data", (chunk: Buffer) => {
      for (const frame of decode(chunk)) {
        if (frame.type === FRAME_JSON)
          controls.push(JSON.parse(frame.payload.toString()));
      }
    });
    const ended = new Promise<void>((resolve) => socket.once("end", resolve));
    try {
      socket.write(encodeJson({ op: "spawn", argv: ["true"] }));
      await ended;
      expect(
        controls.some(
          (message) => message.type === "exit" && message.code === 0,
        ),
      ).toBe(true);
      // The peer has received EOF but still has input in flight. The runner
      // must keep its read side open until this peer closes its write side.
      const writeError = await new Promise<Error | null | undefined>(
        (resolve) => {
          socket.write(
            Buffer.concat(encodeData(FRAME_STDIN, Buffer.alloc(3_000_000))),
            resolve,
          );
        },
      );
      expect(writeError ?? null).toBeNull();
      socket.end();
      await closed;
      expect(errors).toEqual([]);
    } finally {
      socket.destroy();
      await closed;
    }
  });

  it("does not acknowledge input rejected by the dying child's pipe", async () => {
    start();
    const socket = connect(socketPath);
    socket.on("error", () => {});
    const closed = new Promise<void>((resolve) =>
      socket.once("close", () => resolve()),
    );
    socket.once("end", () => socket.destroy());
    const decode = createFrameDecoder();
    let output = "";
    const controls: { type: string; signal?: string }[] = [];
    socket.on("data", (chunk: Buffer) => {
      for (const frame of decode(chunk)) {
        if (frame.type === FRAME_JSON)
          controls.push(JSON.parse(frame.payload.toString()));
        if (frame.type === FRAME_STDOUT) output += frame.payload.toString();
      }
    });
    try {
      socket.write(
        encodeJson({
          op: "spawn",
          argv: [
            "sh",
            "-c",
            "head -c 65536 >/dev/null; echo consumed; exec sleep 30",
          ],
        }),
      );
      // One frame is larger than the child's read plus its pipe capacity. Its
      // write callback stays pending until the kill makes that write fail.
      socket.write(
        Buffer.concat(encodeData(FRAME_STDIN, Buffer.alloc(1_000_000))),
      );
      expect(await waitFor(() => output === "consumed\n")).toBe(true);
      expect(controls.some((message) => message.type === "stdin-ack")).toBe(
        false,
      );
      socket.write(encodeJson({ type: "signal", signal: "SIGKILL" }));
      await closed;
      expect(
        controls.some(
          (message) => message.type === "exit" && message.signal === "SIGKILL",
        ),
      ).toBe(true);
      expect(controls.some((message) => message.type === "stdin-ack")).toBe(
        false,
      );
    } finally {
      socket.destroy();
      await closed;
    }
  });

  it("runs argv without a shell", async () => {
    start();
    const child = new RunnerProcess(socketPath, ["echo", "$HOME", "a;b"]);
    expect(await new Response(child.stdout).text()).toBe("$HOME a;b\n");
    expect(await child.exited).toBe(0);
  });

  it("reports a signal death the way a local spawn does", async () => {
    start();
    const child = new RunnerProcess(socketPath, ["sleep", "30"]);
    await waitFor(() => child.pid !== undefined);
    child.kill("SIGTERM");
    expect(await child.exited).toBe(143);
  });

  it("carries output larger than one frame", async () => {
    start();
    const out = new RunnerProcess(socketPath, [
      "head",
      "-c",
      "5000000",
      "/dev/zero",
    ]);
    expect((await new Response(out.stdout).arrayBuffer()).byteLength).toBe(
      5_000_000,
    );
  });

  // A grandchild that ignores SIGTERM and holds none of the pipes: only the
  // group SIGKILL after the grace period can stop it.
  const STUBBORN =
    '(trap "" TERM; exec sleep 300) </dev/null >/dev/null 2>&1 & echo $!';

  it.each(["end", "destroy"] as const)(
    "stops the whole process group when the server uses %s",
    async (close) => {
      start(process.getuid!(), 300);
      const socket = connect(socketPath);
      const decode = createFrameDecoder();
      let childPid = 0;
      let grandchildPid = 0;
      try {
        socket.on("data", (chunk: Buffer) => {
          for (const frame of decode(chunk)) {
            if (frame.type === FRAME_JSON) {
              const message = JSON.parse(frame.payload.toString());
              if (message.type === "spawned") childPid = message.pid;
            } else if (frame.type === FRAME_STDOUT)
              grandchildPid = Number(frame.payload.toString().trim());
          }
        });
        socket.write(
          encodeJson({ op: "spawn", argv: ["sh", "-c", `${STUBBORN}; wait`] }),
        );
        expect(await waitFor(() => childPid > 0 && grandchildPid > 0)).toBe(
          true,
        );
        expect([running(childPid), running(grandchildPid)]).toEqual([
          true,
          true,
        ]);
        socket[close]();
        expect(
          await waitFor(() => !running(childPid) && !running(grandchildPid)),
        ).toBe(true);
      } finally {
        socket.destroy();
        for (const pid of [childPid, grandchildPid]) {
          if (!running(pid)) continue;
          try {
            process.kill(pid, "SIGKILL");
          } catch {
            // The process may have exited between the check and the signal.
          }
        }
      }
    },
  );

  it("stops what the group left behind after its leader exited", async () => {
    start(process.getuid!(), 300);
    const child = new RunnerProcess(socketPath, ["sh", "-c", STUBBORN]);
    const grandchildPid = Number(
      (await new Response(child.stdout).text()).trim(),
    );
    expect(await child.exited).toBe(0);
    expect(grandchildPid).toBeGreaterThan(0);
    expect(await waitFor(() => !running(grandchildPid))).toBe(true);
  });

  it("settles once with 127 when the program does not exist", async () => {
    start();
    const child = new RunnerProcess(socketPath, [join(dir, "missing")]);
    expect(await new Response(child.stdout).text()).toBe("");
    expect(await child.exited).toBe(127);
  });
});

describe("agent runner refusals", () => {
  it("refuses a connection from any uid but the server's", async () => {
    start(process.getuid!() + 1);
    await expectRejection(readRunnerInfo(socketPath), /./);
    const child = new RunnerProcess(socketPath, ["echo", "no"]);
    expect(await new Response(child.stdout).text()).toBe("");
    expect(await child.exited).toBe(1);
  });

  it("refuses an entry outside its fixed table and a malformed request", async () => {
    start();
    await expectRejection(
      runRunnerEntry(socketPath, "../runner", {}),
      /no such entry/,
    );
    const child = new RunnerProcess(socketPath, [""]);
    expect(await child.exited).toBe(127);
  });
});

describe("the end of marked processes on the real runner", () => {
  // An office that nothing on this machine names, so nothing gets a signal.
  const request = {
    office: `test-${crypto.randomUUID()}`,
    owners: ["agent-1700000000000-aaaa"],
  };

  it("answers with what it found and what is left, and refuses an empty owner", async () => {
    start();
    expect(
      await runRunnerEntry(socketPath, "marked-process-end", request),
    ).toEqual({ found: [], left: [] });
    await expect(
      runRunnerEntry(socketPath, "marked-process-end", {
        ...request,
        owners: [""],
      }),
    ).rejects.toThrow();
  });
});

// left-processes.ts tells a runner that is gone from one that answers badly.
describe("a fixed entry without an answer", () => {
  const lost = async (timeoutMs?: number): Promise<boolean> => {
    const error = await runRunnerEntry(
      socketPath,
      "process-session-end",
      { nothing: true },
      timeoutMs,
    ).then(
      () => null,
      (err: unknown) => err,
    );
    expect(error).toBeInstanceOf(Error);
    return error instanceof AgentHostLostError;
  };

  it("is a lost host only when no runner answered", async () => {
    expect(await lost()).toBe(true);
    let end: ((socket: import("net").Socket) => void) | null = (socket) =>
      socket.end();
    await fakeRunner((socket) => end?.(socket));
    expect(await lost()).toBe(true);
    // Cut off in the middle of its answer.
    end = (socket) =>
      socket.end(encodeFrame(FRAME_STDOUT, Buffer.from('[{"pid":')));
    expect(await lost()).toBe(true);
    // Connected, and silent until the time limit.
    end = null;
    expect(await lost(50)).toBe(false);
    // An error answer, then an exit without a result.
    for (const answer of [
      { type: "error", code: "unknown_entry", message: "no such entry" },
      { type: "exit", code: 1, signal: null },
    ]) {
      end = (socket) =>
        socket.end(encodeJson(answer as Parameters<typeof encodeJson>[0]));
      expect(await lost()).toBe(false);
    }
  });

  it("is no lost host when the real runner refuses the input", async () => {
    start();
    expect(await lost()).toBe(false);
  });
});

describe("agent runner client failures", () => {
  it("settles when the socket does not exist", async () => {
    const child = new RunnerProcess(socketPath, ["echo", "x"]);
    expect(await child.exited).toBe(1);
    expect(await new Response(child.stdout).text()).toBe("");
    await expectRejection(readRunnerInfo(socketPath), /./);
  });

  it("settles on a malformed frame, an early close and a cut-off frame", async () => {
    let mode = "garbage";
    await fakeRunner((socket) => {
      if (mode === "garbage") socket.end(Buffer.from([0, 0, 0, 0, 1]));
      else if (mode === "early") socket.end();
      else socket.end(Buffer.from([0, 0, 0, 9, FRAME_STDOUT, 65]));
    });
    for (const next of ["garbage", "early", "cut"]) {
      mode = next;
      const child = new RunnerProcess(socketPath, ["echo", "x"]);
      expect(await new Response(child.stdout).text()).toBe("");
      expect(await child.exited).toBe(1);
    }
    mode = "garbage";
    await expectRejection(
      runRunnerEntry(socketPath, "diff", {}),
      /diff failed/,
    );
  });
});

// Task 232eaed2: a member's runner target names the uid that must listen at
// the socket. The client reads the listener's uid from its own end (here
// through the injected reader) and sends nothing before it matches. A fake
// listener records what each connection sent: a real runner's answer would
// hide whether the request arrived.
// MUTANTS: the uid comparison never refuses (`if (false)`); the connect
// handler sets ready and pumps before it reads the uid; `ready` starts true
// for a peer target; the refusal branch does not report the error control.
describe("the client's listener peer check", () => {
  const uid = process.getuid!();

  // Each connection's bytes, resolved when the connection closes. It answers
  // an fs request, and a spawn once the client sends a signal.
  async function recordingRunner(): Promise<Promise<Buffer>[]> {
    const connections: Promise<Buffer>[] = [];
    await fakeRunner((socket) => {
      const chunks: Buffer[] = [];
      const decode = createFrameDecoder();
      socket.on("error", () => {});
      connections.push(
        new Promise((resolve) =>
          socket.once("close", () => resolve(Buffer.concat(chunks))),
        ),
      );
      socket.on("data", (chunk: Buffer) => {
        chunks.push(chunk);
        for (const frame of decode(chunk)) {
          if (frame.type !== FRAME_JSON) continue;
          const message = JSON.parse(frame.payload.toString());
          if (message.op === "fs")
            socket.end(encodeJson({ type: "fs", value: true }));
          else if (message.type === "signal")
            socket.end(encodeJson({ type: "exit", code: 5, signal: null }));
        }
      });
    });
    return connections;
  }

  // The frames in what a connection sent, JSON frames parsed.
  function framesOf(bytes: Buffer): unknown[] {
    return createFrameDecoder()(bytes).map((frame) =>
      frame.type === FRAME_JSON
        ? JSON.parse(frame.payload.toString())
        : { stdin: frame.payload.toString() },
    );
  }

  async function nthConnection(
    connections: Promise<Buffer>[],
    n: number,
  ): Promise<Buffer> {
    expect(await waitFor(() => connections.length >= n)).toBe(true);
    return connections[n - 1];
  }

  it("sends an fs request only to a listener of the member's uid", async () => {
    const connections = await recordingRunner();
    const cases: [number | null, string | null][] = [
      [uid, null],
      [uid + 1, RUNNER_PEER_REFUSED],
      [null, RUNNER_PEER_REFUSED],
    ];
    for (const [index, [listener, refusal]] of cases.entries()) {
      const fds: unknown[] = [];
      const target = {
        path: socketPath,
        peer: {
          uid,
          read: (fd: number) => {
            fds.push(fd);
            return listener;
          },
        },
      };
      const outcome = await runnerFs(target, {
        call: "exists",
        path: dir,
      }).then(
        (answer) => ({ value: answer.value, code: null }),
        (error: NodeJS.ErrnoException) => ({ value: null, code: error.code }),
      );
      const sent = await nthConnection(connections, index + 1);
      expect(fds).toHaveLength(1);
      expect(Number.isInteger(fds[0]) && (fds[0] as number) >= 0).toBe(true);
      if (refusal === null) {
        // The recorder sees a request that is sent.
        expect(outcome).toEqual({ value: true, code: null });
        expect(framesOf(sent)).toEqual([
          { op: "fs", call: "exists", path: dir },
        ]);
      } else {
        expect(outcome).toEqual({ value: null, code: refusal });
        expect(sent.length).toBe(0);
      }
    }
  });

  it("holds input and a signal until the check, and drops them on a refusal", async () => {
    const connections = await recordingRunner();
    const early = (child: RunnerProcess) => {
      void child.stdin.write("early input");
      void child.stdin.end();
      child.kill("SIGTERM");
    };
    // Input while the check runs: the socket is connected, the uid not known.
    const duringCheck = (listener: number) => {
      const child: RunnerProcess = new RunnerProcess(
        {
          path: socketPath,
          peer: {
            uid,
            read: () => {
              early(child);
              return listener;
            },
          },
        },
        ["cat"],
      );
      return child;
    };

    // Matching uid: everything arrives, the request first, the signal last.
    const accepted = duringCheck(uid);
    expect(await accepted.exited).toBe(5);
    expect(framesOf(await nthConnection(connections, 1))).toEqual([
      { op: "spawn", argv: ["cat"], stderr: "pipe" },
      { stdin: "early input" },
      { type: "stdin-end" },
      { type: "signal", signal: "SIGTERM" },
    ]);

    // Another uid, input while the check runs.
    const refusedDuring = duringCheck(uid + 1);
    expect(await refusedDuring.exited).toBe(127);
    expect((await nthConnection(connections, 2)).length).toBe(0);

    // Another uid, input before the connection opens.
    const refusedBefore = new RunnerProcess(
      { path: socketPath, peer: { uid, read: () => uid + 1 } },
      ["cat"],
    );
    early(refusedBefore);
    expect(await refusedBefore.exited).toBe(127);
    expect((await nthConnection(connections, 3)).length).toBe(0);
  });
});

describe("agent runner identity and entries", () => {
  it("reports its own user and environment", async () => {
    start();
    const info = await readRunnerInfo(socketPath);
    expect(info.uid).toBe(process.getuid!());
    expect(info.env.PATH).toBe(process.env.PATH!);
  });

  it("reports the runner Bun executable", async () => {
    start();
    const host = await RunnerAgentHost.connect(socketPath);
    expect(host.bunPath()).toBe(process.execPath);
  });

  it("returns the same diff as the in-process code", async () => {
    start();
    const repo = join(dir, "repo");
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", repo, ...args], { stdio: "ignore" });
    execFileSync("git", ["init", "-q", repo]);
    writeFileSync(join(repo, "a.txt"), "one\n");
    git("add", "a.txt");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init");
    writeFileSync(join(repo, "a.txt"), "one\ntwo\n");
    writeFileSync(join(repo, "new.txt"), "fresh\n");
    const host = await RunnerAgentHost.connect(socketPath);
    const remote = await host.isomuxDiff({ agentCwd: repo });
    expect(remote.kind).toBe("ok");
    expect(remote).toEqual(runIsomuxDiff({ agentCwd: repo }));
    expect(await host.isomuxDiff({ agentCwd: repo, dir: "missing" })).toEqual({
      kind: "bad_dir",
      attempted: join(repo, "missing"),
    });
  });

  // Task 2008c993: in split mode the account folders are agent space, so a
  // conversation moves between accounts through the runner.
  it("moves a conversation between accounts, and a failed move rejects", async () => {
    start();
    const cwd = join(dir, "work");
    const fromRoot = join(dir, "member");
    const toRoot = join(dir, "office");
    const sid = crypto.randomUUID();
    const transcript = (root: string) =>
      join(claudeProjectDir(cwd, { CLAUDE_CONFIG_DIR: root }), `${sid}.jsonl`);
    mkdirSync(dirname(transcript(fromRoot)), { recursive: true });
    writeFileSync(transcript(fromRoot), "line\n");
    const move = {
      engine: "claude" as const,
      sessionId: sid,
      cwd,
      fromRoot,
      toRoot,
    };
    const previous = officeAgentHost();
    setOfficeAgentHost(await RunnerAgentHost.connect(socketPath));
    try {
      await copySessionFilesInAgentSpace(move);
      expect(readFileSync(transcript(toRoot), "utf8")).toBe("line\n");
      expect(existsSync(transcript(fromRoot))).toBe(true);
      await removeSessionSourceInAgentSpace(move);
      expect(existsSync(transcript(fromRoot))).toBe(false);
      expect(readFileSync(transcript(toRoot), "utf8")).toBe("line\n");
      // Nothing left to copy in the member's folder.
      await expectRejection(copySessionFilesInAgentSpace(move), /./);
    } finally {
      setOfficeAgentHost(previous);
    }
  });

  it("reports each diagnostic try by its error code", async () => {
    start();
    const codeFile = join(dir, "package.json");
    writeFileSync(codeFile, "{}");
    const result = await runRunnerEntry(socketPath, "diagnose", {
      stateFile: join(dir, "absent", "users.json"),
      codeFile,
      shareRoot: dir,
    });
    // The same user may write here, so only the read is refused.
    expect(result).toEqual({
      readState: "ENOENT",
      writeCode: "ok",
      renameCode: "ok",
      createInShare: "ok",
    });
  });
});

// Slice 1b-i of task b94dfd25 (internal-docs/member-os-user-design.md 1.1):
// the member runner's socket mode, its bundle, and the exit that lets its
// unit start a new runtime.
describe("a member runner", () => {
  const HASH = "c".repeat(64);
  const MEMBER_MAIN = join(import.meta.dir, "member-main.ts");

  it("makes its socket 0660 by default and the mode it is given otherwise", () => {
    runner = startRunner({ socketPath, serverUid: process.getuid!() });
    expect(statSync(socketPath).mode & 0o777).toBe(0o660);
    runner.stop();
    rmSync(socketPath, { force: true });
    runner = startRunner({
      socketPath,
      serverUid: process.getuid!(),
      socketMode: 0o666,
    });
    expect(statSync(socketPath).mode & 0o777).toBe(0o666);
  });

  it("reads --socket-mode as octal and refuses anything else", () => {
    const base = ["--socket", socketPath, "--server-uid", "1001"];
    expect(parseRunnerArgs(base).socketMode).toBeUndefined();
    expect(parseRunnerArgs([...base, "--socket-mode", "0666"]).socketMode).toBe(
      0o666,
    );
    for (const bad of ["666x", "0999", "438", "", "-1"])
      expect(() => parseRunnerArgs([...base, "--socket-mode", bad])).toThrow();
  });

  it("reports its bundle's hash, and none when it runs from the code tree", async () => {
    start();
    expect((await readRunnerInfo(socketPath)).bundleHash).toBeNull();
    runner!.stop();
    rmSync(socketPath, { force: true });
    runner = startRunner({
      socketPath,
      serverUid: process.getuid!(),
      readPeerUid: () => process.getuid!(),
      bundle: { path: MEMBER_MAIN, hash: HASH },
    });
    expect((await readRunnerInfo(socketPath)).bundleHash).toBe(HASH);
  });

  it("takes a reported hash only when it is 64 hex characters", async () => {
    for (const reported of ["../../etc", "c".repeat(63), 7, null]) {
      await fakeRunner((socket) => {
        socket.end(
          encodeJson({
            type: "info",
            uid: 1,
            gid: 1,
            user: "x",
            home: "/x",
            env: {},
            bundleHash: reported,
          }),
        );
      });
      expect((await readRunnerInfo(socketPath)).bundleHash).toBeNull();
      fake!.close();
      fake = null;
      rmSync(socketPath, { force: true });
    }
  });

  it("starts each entry from its bundle when it has one", async () => {
    // A stand-in bundle that answers with how it was started.
    const bundle = join(dir, "bundle.js");
    writeFileSync(
      bundle,
      "process.stdout.write(JSON.stringify({ argv: process.argv.slice(2) }));",
    );
    runner = startRunner({
      socketPath,
      serverUid: process.getuid!(),
      readPeerUid: () => process.getuid!(),
      bundle: { path: bundle, hash: HASH },
    });
    expect(await runRunnerEntry(socketPath, "bun-path", {})).toEqual({
      argv: ["entry", "bun-path"],
    });
  });

  it("on exit from the server: answers, stops listening, ends every process group it started, then exits", async () => {
    let exited = false;
    runner = startRunner({
      socketPath,
      serverUid: process.getuid!(),
      readPeerUid: () => process.getuid!(),
      killGraceMs: 300,
      onExit: () => {
        exited = true;
        aliveAtExit = [leader, grandchild].filter(running);
      },
    });
    let leader = 0;
    let grandchild = 0;
    let aliveAtExit = null as number[] | null;
    // A child that ignores SIGTERM, with a grandchild in its group.
    const child = new RunnerProcess(socketPath, [
      "sh",
      "-c",
      '(trap "" TERM; exec sleep 300) </dev/null >/dev/null 2>&1 & echo $!; trap "" TERM; exec sleep 300',
    ]);
    const reader = child.stdout.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    grandchild = Number(first.trim());
    expect(grandchild).toBeGreaterThan(0);
    expect(await waitFor(() => (child.pid ?? 0) > 0)).toBe(true);
    leader = child.pid!;
    expect([running(leader), running(grandchild)]).toEqual([true, true]);

    await exitRunner(socketPath);
    // The listener is closed at once: a new request is not answered.
    await expectRejection(readRunnerInfo(socketPath), /./);
    expect(await waitFor(() => !running(leader) && !running(grandchild))).toBe(
      true,
    );
    expect(await waitFor(() => exited)).toBe(true);
    // Task 80702200: onExit comes after the SIGKILL, never before it.
    expect(aliveAtExit).toEqual([]);
  });

  // Task 80702200: the grace is an upper limit. The runner exits as soon as
  // every group it signalled is gone, and never before: also a group whose
  // connection closed before the "exit" (the old office's agents at a boot).
  describe("exit waits only as long as a group lives", () => {
    // The grace of the cases that must exit early: a red run waits it out.
    const GRACE_MS = 3000;
    // When onExit was called, and the watched pids running at that time.
    let exitedAt = 0;
    let aliveAtExit: number[] = [];
    let watched: number[] = [];
    const started = (killGraceMs = GRACE_MS) =>
      (runner = startRunner({
        socketPath,
        serverUid: process.getuid!(),
        readPeerUid: () => process.getuid!(),
        killGraceMs,
        onExit: () => {
          exitedAt = performance.now();
          aliveAtExit = watched.filter(running);
        },
      }));
    // A raw connection that spawns `script` and reports the leader pid and
    // the first stdout line (a grandchild's pid).
    const spawnRaw = async (script: string) => {
      const socket = connect(socketPath);
      const decode = createFrameDecoder();
      let leader = 0;
      let line = "";
      socket.on("data", (chunk: Buffer) => {
        for (const frame of decode(chunk)) {
          if (frame.type === FRAME_JSON) {
            const message = JSON.parse(frame.payload.toString());
            if (message.type === "spawned") leader = message.pid;
          } else if (frame.type === FRAME_STDOUT)
            line += frame.payload.toString();
        }
      });
      socket.write(encodeJson({ op: "spawn", argv: ["sh", "-c", script] }));
      expect(await waitFor(() => leader > 0 && line.includes("\n"))).toBe(true);
      return { socket, leader, grandchild: Number(line.trim()) };
    };

    beforeEach(() => {
      exitedAt = 0;
      aliveAtExit = [];
      watched = [];
    });
    afterEach(() => {
      for (const pid of watched) {
        if (!running(pid)) continue;
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // The process may have exited between the check and the signal.
        }
      }
    });

    // MUTANT: exit() waits graceMs + 100 whatever it signalled (today).
    it("exits at once when no process group was started", async () => {
      started();
      const at = performance.now();
      await exitRunner(socketPath);
      expect(await waitFor(() => exitedAt > 0, GRACE_MS + 1000)).toBe(true);
      expect(exitedAt - at).toBeLessThan(GRACE_MS / 2);
    });

    // MUTANT: exit() waits graceMs + 100 whatever it signalled (today).
    it("exits soon after a group that ends on SIGTERM", async () => {
      started();
      const { leader, grandchild } = await spawnRaw(
        "sleep 300 </dev/null >/dev/null 2>&1 & echo $!; exec sleep 300",
      );
      watched = [leader, grandchild];
      expect(watched.map(running)).toEqual([true, true]);
      const at = performance.now();
      await exitRunner(socketPath);
      expect(await waitFor(() => exitedAt > 0, GRACE_MS + 1000)).toBe(true);
      expect(aliveAtExit).toEqual([]);
      expect(exitedAt - at).toBeLessThan(GRACE_MS / 2);
    });

    // MUTANT: exit() waits only for the groups of the connections open at
    // the exit, not for those close() already signalled.
    it("does not exit before a group whose connection closed earlier is gone", async () => {
      // Short: the green run waits for the SIGKILL.
      started(1000);
      // The shell ignores TERM before the fork, so both ignore it from the
      // start (an ignored signal stays ignored through fork and exec).
      const { socket, leader, grandchild } = await spawnRaw(
        'trap "" TERM; sleep 300 </dev/null >/dev/null 2>&1 & echo $!; exec sleep 300',
      );
      watched = [leader, grandchild];
      expect(watched.map(running)).toEqual([true, true]);
      socket.destroy();
      // The runner has seen the close and sent SIGTERM, which both ignore.
      await Bun.sleep(200);
      expect(watched.map(running)).toEqual([true, true]);
      await exitRunner(socketPath);
      expect(await waitFor(() => exitedAt > 0, GRACE_MS + 1000)).toBe(true);
      expect(aliveAtExit).toEqual([]);
    });
  });

  it("refuses exit from any uid but the server's", async () => {
    let exited = false;
    const peers = [process.getuid!() + 1];
    runner = startRunner({
      socketPath,
      serverUid: process.getuid!(),
      readPeerUid: () => peers.shift() ?? process.getuid!(),
      killGraceMs: 50,
      onExit: () => {
        exited = true;
      },
    });
    await exitRunner(socketPath);
    await Bun.sleep(200);
    expect(exited).toBe(false);
    // Still serving the server.
    expect((await readRunnerInfo(socketPath)).uid).toBe(process.getuid!());
  });
});

// The bundle's one file (member-main.ts): each verb, and the same fixed
// entries as the runner's table, so an entry the runner offers is never
// missing from the bundle it starts.
describe("member-main", () => {
  const MEMBER_MAIN = join(import.meta.dir, "member-main.ts");
  const run = (args: string[], input = "{}") =>
    spawnSync(process.execPath, [MEMBER_MAIN, ...args], {
      input,
      encoding: "utf8",
      timeout: 15_000,
    });

  it("dispatches every entry of the runner's table", () => {
    // Exit 2 is the usage exit; an entry may fail on {} with its own code.
    const codes = Object.fromEntries(
      [...ENTRY_NAMES].map((name) => [name, run(["entry", name]).status]),
    );
    expect(Object.values(codes).filter((code) => code === 2)).toEqual([]);
    expect(Object.values(codes).every((code) => code !== null)).toBe(true);
  });

  it("refuses an unknown verb, an unknown entry and extra arguments with the usage exit", () => {
    for (const args of [
      [],
      ["nope"],
      ["entry"],
      ["entry", "nope"],
      ["entry", "../runner"],
      ["entry", "constructor"],
      // The backup's own child (opencode-backup-clean.ts): the server cannot
      // ask for it as an entry.
      ["entry", "opencode-clean"],
      ["entry", "diff", "extra"],
      ["pty", "extra"],
      ["opencode-helper", "extra"],
    ])
      expect([args.join(" "), run(args).status]).toEqual([args.join(" "), 2]);
  });

  // Task b7fb422c. The walls themselves: app-sandbox/sandbox.live.test.ts.
  // MUTANT: the verb stays in the arguments, so --probe is not the first one
  // (dies on the reason, which the probe's caller reads from stdout).
  it("app-sandbox runs the sandbox runner, with --probe too", () => {
    const plain = run(["app-sandbox", "{}"]);
    expect([plain.status, plain.stdout]).toEqual([SANDBOX_REFUSED_EXIT, ""]);
    expect(plain.stderr).toContain("spec");
    const probe = run(["app-sandbox", "--probe", "{}"]);
    expect(probe.status).toBe(SANDBOX_REFUSED_EXIT);
    expect(probe.stdout).toContain("spec");
  });

  // The built file, run through runtime/current as its unit runs it: the
  // dynamic imports are in the one file, the entries run, and the runner
  // listens with the member mode. The hash it reports needs a real foreign
  // uid to read (the 1b-ii rig).
  it("works as one built file run through runtime/current", async () => {
    const { buildRunnerBundle } = await import("../member-runtime.ts");
    const hash = "d".repeat(64);
    const runtime = join(dir, "runtime");
    mkdirSync(join(runtime, hash), { recursive: true });
    const bundle = join(runtime, hash, "runner.js");
    writeFileSync(bundle, await buildRunnerBundle());
    symlinkSync(hash, join(runtime, "current"));
    const viaCurrent = join(runtime, "current", "runner.js");
    const entry = spawnSync(
      process.execPath,
      [viaCurrent, "entry", "bun-path"],
      {
        input: "{}",
        encoding: "utf8",
        timeout: 15_000,
      },
    );
    expect(entry.status).toBe(0);
    expect(JSON.parse(entry.stdout).path).toBe(process.execPath);
    expect(
      spawnSync(process.execPath, [viaCurrent, "nope"], { timeout: 15_000 })
        .status,
    ).toBe(2);
    expect(
      spawnSync(process.execPath, [viaCurrent, "app-sandbox", "{}"], {
        timeout: 15_000,
      }).status,
    ).toBe(SANDBOX_REFUSED_EXIT);
    // The clean of an OpenCode database starts the bundle again as its child
    // (task f0bebb2b): a path to a source file does not exist there.
    const space = join(dir, "clean-space");
    const rel = "opencode/profiles/p1/data/opencode/opencode-v2.db";
    const st = statSync(closedSignInsDb(join(space, rel)), { bigint: true });
    const sent = spawnSync(
      process.execPath,
      [viaCurrent, "entry", "backup-files"],
      {
        input: JSON.stringify({
          agentRoot: space,
          files: [
            {
              i: 0,
              p: rel,
              ino: String(st.ino),
              size: Number(st.size),
              mtimeNs: String(st.mtimeNs),
              ctimeNs: String(st.ctimeNs),
              maxBytes: 64 * 1024 * 1024,
            },
          ],
        }),
        timeout: 30_000,
        maxBuffer: 64 * 1024 * 1024,
      },
    );
    expect([sent.status, sent.stderr.toString()]).toEqual([0, ""]);
    expect(sent.stdout.includes('"cleaned":{')).toBe(true);
    expect(sent.stdout.includes("SQLite format 3")).toBe(true);
    expect(sent.stdout.includes(PLANTED)).toBe(false);
    const child = Bun.spawn(
      [
        process.execPath,
        viaCurrent,
        "runner",
        "--socket",
        socketPath,
        "--server-uid",
        String(process.getuid!() + 1),
        "--socket-mode",
        "0666",
      ],
      { stdout: "ignore", stderr: "ignore" },
    );
    try {
      expect(await waitFor(() => existsSync(socketPath), 10_000)).toBe(true);
      expect(statSync(socketPath).mode & 0o777).toBe(0o666);
    } finally {
      child.kill("SIGKILL");
      await child.exited;
    }
  }, 60_000);
});

// Task 82adfb7c: the office's sweep (server/oom-stamp.ts) does not reach the
// agents of a member with their own OS user; their runner sweeps. The production
// entry, runnerMain, in its own process: it refuses its own uid as the server's,
// so the script shows it another one. Raising is one-way: a test process that is
// itself at the agents' score, as in an agent's shell, cannot show it. There, run
// this file with systemd-run --user.
describe.skipIf(ownOomScore() >= AGENT_OOM_SCORE_ADJ)(
  "the out-of-memory score of a runner's children",
  () => {
    // A terminal has no marker for the process guard; an agent session has one.
    const children: [string, (argv: string[]) => () => void][] = [
      [
        "a terminal, with no agent session before it",
        (argv) => {
          const child = new RunnerProcess(socketPath, argv);
          return () => void child.stdin.end();
        },
      ],
      [
        "an agent session",
        (argv) => {
          const marker = mintProcessMarker({
            office: "test",
            kind: "session",
            owner: null,
          });
          const env = { ...process.env, [PROCESS_MARKER_ENV]: marker };
          const child = new RunnerChild(socketPath, argv, env, {});
          return () => void child.stdin.end();
        },
      ],
    ];
    for (const [name, startChild] of children)
      it(`is above the runner's own: ${name}`, async () => {
        const script = join(dir, "runner-main.ts");
        writeFileSync(
          script,
          `import { runnerMain } from ${JSON.stringify(join(import.meta.dir, "runner.ts"))};
const uid = process.getuid();
process.getuid = () => uid + 1;
runnerMain(["--socket", ${JSON.stringify(socketPath)}, "--server-uid", String(uid)]);
`,
        );
        const main = Bun.spawn([process.execPath, script], {
          stdout: "ignore",
          stderr: "ignore",
        });
        let end: (() => void) | undefined;
        try {
          expect(await waitFor(() => existsSync(socketPath), 10_000)).toBe(
            true,
          );
          const pidFile = join(dir, "pid");
          end = startChild(["sh", "-c", `echo $$ > ${pidFile}; exec cat`]);
          const pid = () =>
            existsSync(pidFile) ? Number(readFileSync(pidFile, "utf8")) : 0;
          expect(await waitFor(() => pid() > 0, 10_000)).toBe(true);
          await waitFor(() => oomScoreOf(pid()) === AGENT_OOM_SCORE_ADJ, 5_000);
          expect({
            child: oomScoreOf(pid()),
            runner: oomScoreOf(main.pid),
          }).toEqual({ child: AGENT_OOM_SCORE_ADJ, runner: ownOomScore() });
        } finally {
          end?.();
          main.kill("SIGKILL");
          await main.exited;
        }
      }, 30_000);
  },
);
