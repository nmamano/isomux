// Calls to a member's systemd user manager that do not block the office thread,
// each with a limit. The member controls their runner, so it can hang, and these
// calls never use the ones, or the breaker, that their other apps wait on
// (member-app-host.ts).
//
// The proof that a member's app runs in its sandbox, for the door of a public
// app (app-public.ts), is AppSupervisor.isolationActive made this way.

import { memberEnvOwner, tagMemberEnv, type AgentHost } from "./agent-host.ts";
import {
  activeInvocation,
  ISOLATION_PROOF_PROPERTIES,
} from "./app-supervisor.ts";
import { memberManagerEnv } from "./member-app-host.ts";

// The longest one proof may take. The runner's calls that are left are ended.
export const MEMBER_PROOF_MS = 1_500;
// More output than any of these calls has.
const OUTPUT_MAX = 64 * 1024;
// An invocation id and a line end.
const READY_MAX = 64;

type MemberHost = Pick<AgentHost, "spawnChild" | "fs" | "fsWithin" | "baseEnv">;

export interface MemberProofInput {
  host: MemberHost;
  uid: number;
  unit: string;
  readyFile: string;
  limitMs?: number;
}

export interface ManagerAnswer {
  code: number | null;
  stdout: string;
  stderr: string;
}

// Runs systemctl or systemd-run with the member's user manager. null: it did
// not start, said too much or did not end within the limit; it is ended then.
export function runWithManager(
  host: MemberHost,
  uid: number,
  argv: string[],
  limitMs: number,
): Promise<ManagerAnswer | null> {
  return new Promise((resolve) => {
    const base = host.baseEnv();
    const env = memberManagerEnv(base.HOME ?? "/", uid);
    const owner = memberEnvOwner(base);
    const child = host.spawnChild(argv, {
      cwd: "/",
      env: owner === undefined ? env : tagMemberEnv(env, owner),
    });
    const said = { stdout: "", stderr: "" };
    const settle = (answer: ManagerAnswer | null) => {
      clearTimeout(timer);
      resolve(answer);
    };
    const giveUp = () => {
      settle(null);
      // A runner that hangs does not answer a signal: its connection goes.
      const { dispose } = child as { dispose?: () => void };
      if (dispose) dispose.call(child);
      else child.signalGroup("SIGKILL");
    };
    const timer = setTimeout(giveUp, limitMs);
    const read = (name: keyof typeof said) => (chunk: Buffer) => {
      said[name] += chunk.toString("utf8");
      if (said[name].length > OUTPUT_MAX) giveUp();
    };
    child.stdout.on("data", read("stdout"));
    child.stderr?.on("data", read("stderr"));
    child.on("error", () => settle(null));
    child.on("close", (code: number | null) => settle({ code, ...said }));
    child.stdin.on("error", () => {});
    child.stdin.end();
  });
}

// False on any doubt; never rejects.
export async function proveMemberApp(
  input: MemberProofInput,
): Promise<boolean> {
  const { host, uid, unit, readyFile, limitMs = MEMBER_PROOF_MS } = input;
  const end = performance.now() + limitMs;
  try {
    const shown = await runWithManager(
      host,
      uid,
      ["systemctl", "--user", "show", unit, ISOLATION_PROOF_PROPERTIES],
      limitMs,
    );
    if (shown?.code !== 0) return false;
    const id = activeInvocation(shown.stdout, unit);
    if (id === null) return false;
    const left = Math.max(1, end - performance.now());
    const files = host.fsWithin?.(left) ?? host.fs;
    const ready = await files.readBytes(readyFile, READY_MAX);
    return ready.toString("utf8").trim() === id;
  } catch {
    return false;
  }
}
