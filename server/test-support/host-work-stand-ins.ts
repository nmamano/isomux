// Stand-ins for the tests of an agent's work on its host while that host
// changes (agent-host-work-routes.test.ts, member-switch-work.test.ts): the
// processes of a terminal and of a Run, on the two hosts of
// member-host-fixture.ts, and the requests.
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { AgentChild, AgentHost, AgentProcess } from "../agent-host.ts";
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

// The process of a terminal: it ends at a kill, or, when stubborn, only at a
// forced one.
export class Shell implements AgentProcess {
  readonly pid = undefined;
  readonly typed: string[] = [];
  alive = true;
  askedToEnd = false;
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
  ) {}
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
      if (this.stubborn !== "always") this.exit();
    } else this.asked();
  }
  exit(): void {
    if (!this.alive) return;
    this.alive = false;
    this.out.close();
    this.end.resolve(0);
  }
  say(data: string): void {
    this.out.enqueue(
      new TextEncoder().encode(JSON.stringify({ type: "output", data }) + "\n"),
    );
  }
}

// The process group of a Run: the command, and a child of it that ignores
// SIGTERM.
export class Run extends EventEmitter {
  readonly pid = undefined;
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
  ) {
    super();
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
  private leaderEnds(signal: NodeJS.Signals): void {
    if (this.signalCode) return;
    this.signalCode = signal;
    this.stdout.end();
    this.stderr.end();
    setTimeout(() => this.emit("exit", null, signal), 0);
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
    stubborn?: "no" | "until forced" | "always";
  },
): void {
  // Signed in, or no topic and no summary is asked for.
  const env = host.baseEnv();
  host.baseEnv = () => ({ ...env, CLAUDE_CODE_OAUTH_TOKEN: "stand-in" });
  host.spawnPipe = () => {
    const shell = new Shell(where, o.stubborn ?? "no");
    o.shells.push(shell);
    return shell;
  };
  host.spawnChild = (argv) => {
    const run = new Run(where, argv.at(-1)!);
    o.runs.push(run);
    return run as unknown as AgentChild;
  };
}
