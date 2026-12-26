// Stand-ins for the tests of an agent's work on its host while that host
// changes (agent-host-work-routes.test.ts, member-switch-work.test.ts): the
// processes of a terminal and of a Run, on the two hosts of
// member-host-fixture.ts, and the requests.
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import {
  AgentHostLostError,
  markedEnv,
  type AgentChild,
  type AgentHost,
  type AgentProcess,
} from "../agent-host.ts";
import {
  bootTicksNow,
  setMarkedProcessDepsForTests,
  type MarkedProcess,
  type MarkedProcessAnswer,
  type MarkedProcessRequest,
} from "../marked-process-end.ts";
import { parseProcessMarker, PROCESS_MARKER_ENV } from "../process-guard.ts";
import type { ProcTable } from "../proc-table.ts";
import { setProcessSessionDepsForTests } from "../process-session-end.ts";
import type { TestServer } from "./harness.ts";

export async function until(
  pred: () => boolean | Promise<boolean>,
  label: string,
): Promise<void> {
  const deadline = Date.now() + 8_000;
  while (!(await pred())) {
    if (Date.now() > deadline) throw new Error(`timed out: ${label}`);
    await Bun.sleep(5);
  }
}

export type Where = "office" | "member";

interface Program {
  pid: number;
  sid: number;
  name: string;
  where: Where;
  // The signals it survives. "all": another user's program, such as one that
  // sudo started.
  survives: "none" | "TERM" | "all";
  starttime: string;
  // The marker of an engine session, in its environment.
  marker?: string;
}

// The processes of the two hosts that a signal can reach. Each terminal and
// each Run leads a session, and can leave programs in it. The pids are above
// the kernel's highest, so no real process has one, and no two worlds share
// one: work of an ended world can still ask for its own.
let nextPid = 5_000_000;
export class Programs {
  private readonly live = new Map<number, Program>();
  // Each signal: the host that sent it, and what it reached.
  readonly signals: { by: Where; signal: string; name: string }[] = [];
  // Called at each SIGKILL, before it is noted and takes effect: a test reads
  // the state there, and needs no poll that must be faster than the limit.
  beforeForce: (() => void) | null = null;
  // Whether the office sees the processes of the member's OS user.
  officeSeesMembers = true;
  // How the member's runner answers a call of its two entries that end
  // processes.
  // "lies": it ends nothing, and says that nothing is left.
  // "hides": as "lies", and it does not even say what it found.
  runner: () => "answers" | "lies" | "hides" | "fails" | "lost" = () =>
    "answers";

  start(where: Where, name: string, sid?: number): Program {
    const pid = nextPid++;
    const program: Program = {
      pid,
      sid: sid ?? pid,
      name,
      where,
      survives: "none",
      starttime: String(pid * 2),
    };
    this.live.set(pid, program);
    return program;
  }
  // A program in the session of `leader`, which goes on after the leader.
  leave(
    leader: Program,
    name: string,
    survives: Program["survives"] = "TERM",
  ): Program {
    const program = this.start(leader.where, name, leader.sid);
    program.survives = survives;
    return program;
  }
  // A program that a finished command of an engine session left, in a
  // session of its own: only its marker names the agent, or the stream of a
  // schedule's run. `owner` null: it has no marker.
  leaveMarked(
    where: Where,
    name: string,
    owner: string | null,
    survives: Program["survives"] = "none",
  ): Program {
    const program = this.start(where, name, nextPid++);
    program.survives = survives;
    program.starttime = bootTicksNow() ?? "1";
    if (owner)
      program.marker = markedEnv<Record<string, string | undefined>>({}, owner)[
        PROCESS_MARKER_ENV
      ];
    return program;
  }
  end(program: Program): void {
    this.live.delete(program.pid);
  }
  // What was left on a host: every process that leads no session.
  left(where: Where): string[] {
    return [...this.live.values()]
      .filter((p) => p.where === where && p.pid !== p.sid)
      .map((p) => p.name);
  }
  private signal(by: Where, program: Program, signal: string): boolean {
    if (signal === "SIGKILL") this.beforeForce?.();
    this.signals.push({ by, signal, name: program.name });
    if (program.survives === "all") return false;
    if (signal === "SIGKILL" || program.survives === "none") this.end(program);
    return true;
  }
  // What the office's own process finds and signals.
  install(): void {
    const seen = {
      table: (): ProcTable =>
        new Map(
          [...this.live.values()]
            .filter((p) => p.where === "office" || this.officeSeesMembers)
            .map(({ pid, sid, starttime }) => [
              pid,
              { ppid: 1, threads: 1, sid, starttime },
            ]),
        ),
      name: (pid: number) => this.live.get(pid)?.name ?? "",
      kill: (pid: number, signal: NodeJS.Signals) => {
        const program = this.live.get(pid);
        if (!program)
          throw Object.assign(new Error("kill ESRCH"), { code: "ESRCH" });
        if (!this.signal("office", program, signal))
          throw Object.assign(new Error("kill EPERM"), { code: "EPERM" });
      },
    };
    setProcessSessionDepsForTests({
      ...seen,
      ownSid: () => 4_999_999,
      sleep: () => Bun.sleep(1),
    });
    setMarkedProcessDepsForTests({
      ...seen,
      // The environment of another OS user's process cannot be read.
      marker: (pid) => {
        const program = this.live.get(pid);
        return program?.where === "office" ? (program.marker ?? null) : null;
      },
      ownPid: 4_999_999,
      sleep: () => Bun.sleep(1),
    });
  }
  // The runner's entry "process-session-end".
  async entry(input: unknown): Promise<{ pid: number; name: string }[]> {
    const answer = this.runner();
    if (answer === "lost") throw new AgentHostLostError("the runner is gone");
    if (answer === "fails") throw new Error("the entry failed");
    if (answer === "lies" || answer === "hides") return [];
    const { session, signal } = input as {
      session: { sid: number };
      signal: string | null;
    };
    const theirs = () =>
      [...this.live.values()].filter(
        (p) => p.where === "member" && p.sid === session.sid,
      );
    if (signal) for (const p of theirs()) this.signal("member", p, signal);
    return theirs().map(({ pid, name }) => ({ pid, name }));
  }
  // The runner's entry "marked-process-end".
  async markedEntry(input: unknown): Promise<MarkedProcessAnswer> {
    const answer = this.runner();
    if (answer === "lost") throw new AgentHostLostError("the runner is gone");
    if (answer === "fails") throw new Error("the entry failed");
    if (answer === "hides") return { found: [], left: [] };
    const { office, owners, startedBefore } = input as MarkedProcessRequest;
    const theirs = [...this.live.values()].filter((p) => {
      const marker = p.marker && parseProcessMarker(p.marker);
      return (
        p.where === "member" &&
        !!marker &&
        marker.office === office &&
        owners.includes(marker.owner ?? "") &&
        // One program is one session here.
        (startedBefore === undefined ||
          Number(p.starttime) <= Number(startedBefore))
      );
    });
    const row = ({ pid, name, starttime }: Program): MarkedProcess => ({
      pid,
      name,
      starttime,
    });
    const found = theirs.map(row);
    if (answer === "lies") return { found, left: [] };
    for (const signal of ["SIGTERM", "SIGKILL"])
      for (const p of theirs)
        if (this.live.has(p.pid)) this.signal("member", p, signal);
    return { found, left: theirs.filter((p) => this.live.has(p.pid)).map(row) };
  }
}

// The process of a terminal: it ends at a kill, or, when stubborn, only at a
// forced one.
export class Shell implements AgentProcess {
  readonly pid = undefined;
  // Its shell, which leads the session.
  readonly leader: Program;
  readonly typed: string[] = [];
  alive = true;
  askedToEnd = false;
  // A forced end reached it, also when it goes on.
  forced = false;
  private out!: ReadableStreamDefaultController<Uint8Array>;
  private readonly end = Promise.withResolvers<number>();
  readonly exited = this.end.promise;
  readonly stdout = new ReadableStream<Uint8Array>({
    start: (controller) => {
      this.out = controller;
    },
  });
  constructor(
    readonly where: Where,
    private readonly stubborn: "no" | "until forced" | "always",
    private readonly programs: Programs,
    reportsLate: boolean,
  ) {
    this.leader = programs.start(where, "bash");
    if (!reportsLate) this.report();
  }
  // The sidecar's line about its shell.
  report(): void {
    const { sid, starttime } = this.leader;
    this.line({ type: "shell", sid, starttime });
  }
  readonly stdin = {
    write: (data: string | Uint8Array) => {
      for (const line of String(data).split("\n").filter(Boolean)) {
        const sent = JSON.parse(line) as { type: string; data?: string };
        if (sent.type === "input") this.typed.push(sent.data ?? "");
        if (sent.type === "kill") this.asked();
      }
      return 0;
    },
    end: () => undefined,
  };
  private asked(): void {
    this.askedToEnd = true;
    if (this.stubborn === "no") this.exit();
  }
  kill(signal?: number | NodeJS.Signals): void {
    this.askedToEnd = true;
    if (signal === "SIGKILL" || signal === 9) {
      this.forced = true;
      if (this.stubborn !== "always") this.exit();
    } else this.asked();
  }
  exit(): void {
    if (!this.alive) return;
    this.alive = false;
    this.programs.end(this.leader);
    this.out.close();
    this.end.resolve(0);
  }
  // Its exit is known before its last output, the line about its shell.
  // Resolves after that output.
  async exitThenReport(): Promise<void> {
    this.alive = false;
    this.programs.end(this.leader);
    this.end.resolve(0);
    await Bun.sleep(10);
    this.report();
    this.out.close();
  }
  say(data: string): void {
    this.line({ type: "output", data });
  }
  private line(message: object): void {
    this.out.enqueue(new TextEncoder().encode(JSON.stringify(message) + "\n"));
  }
}

// The process group of a Run: the command, and a child of it that ignores
// SIGTERM.
export class Run extends EventEmitter {
  readonly leader: Program;
  readonly pid: number;
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  killed = false;
  alive = true;
  constructor(
    readonly where: Where,
    readonly command: string,
    private readonly programs: Programs,
  ) {
    super();
    this.leader = programs.start(where, "sh");
    this.pid = this.leader.pid;
    setTimeout(() => this.emit("spawn"), 0);
  }
  kill(signal: NodeJS.Signals = "SIGTERM"): boolean {
    this.leaderEnds(signal);
    return true;
  }
  signalGroup(signal: NodeJS.Signals): void {
    if (signal === "SIGKILL") this.alive = false;
    this.leaderEnds(signal);
  }
  // The command ends by itself.
  finish(exitCode: number): void {
    this.alive = false;
    this.exitCode = exitCode;
    this.over();
  }
  private leaderEnds(signal: NodeJS.Signals): void {
    if (this.signalCode || this.exitCode !== null) return;
    this.signalCode = signal;
    this.over();
  }
  private over(): void {
    this.programs.end(this.leader);
    this.stdout.end();
    this.stderr.end();
    setTimeout(() => this.emit("exit", this.exitCode, this.signalCode), 0);
  }
}

export type Auth = { bearer?: string; rawSessionId?: string };
export type Res = { status: number; code?: string; body: unknown };

// A request still open when its test failed ends with the server: that must
// not fail the next test, so the rejection counts as seen. An await of the
// result still throws.
export function call(...args: Parameters<typeof request>): Promise<Res> {
  const answer = request(...args);
  answer.catch(() => {});
  return answer;
}

async function request(
  srv: TestServer,
  method: string,
  path: string,
  auth: Auth,
  json?: unknown,
): Promise<Res> {
  const res = await srv.http(path, {
    method,
    headers: {
      ...(auth.bearer ? { Authorization: `Bearer ${auth.bearer}` } : {}),
      ...(json !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: json === undefined ? undefined : JSON.stringify(json),
    rawSessionId: auth.rawSessionId,
  });
  const body = await res.json().catch(() => null);
  return {
    status: res.status,
    code: (body as { error?: { code?: string } } | null)?.error?.code,
    body,
  };
}

export const answered = (r: Res) => [r.status, r.code];
export const MOVING = [409, "move_in_progress"];

// Makes the terminals and Runs that start on the host stand-ins, and adds
// each one to its list.
export function equipHost(
  host: AgentHost,
  where: Where,
  o: {
    shells: Shell[];
    runs: Run[];
    programs: Programs;
    stubborn?: "no" | "until forced" | "always";
    // The terminal's line about its shell waits for Shell.report().
    reportsLate?: boolean;
  },
): void {
  // Signed in, or no topic and no summary is asked for.
  const env = host.baseEnv();
  host.baseEnv = () => ({ ...env, CLAUDE_CODE_OAUTH_TOKEN: "stand-in" });
  host.spawnPipe = () => {
    const shell = new Shell(
      where,
      o.stubborn ?? "no",
      o.programs,
      o.reportsLate ?? false,
    );
    o.shells.push(shell);
    return shell;
  };
  host.spawnChild = (argv) => {
    const run = new Run(where, argv.at(-1)!, o.programs);
    o.runs.push(run);
    return run as unknown as AgentChild;
  };
  const runEntry = host.runEntry;
  host.runEntry = (name, input, timeoutMs) =>
    name === "process-session-end"
      ? o.programs.entry(input)
      : name === "marked-process-end"
        ? o.programs.markedEntry(input)
        : runEntry(name, input, timeoutMs);
}
