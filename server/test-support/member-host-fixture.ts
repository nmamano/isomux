// An isolated member for tests (internal-docs/member-os-user-design.md, slice
// 1a): an entry in the record and a recording stand-in for their runner host,
// registered through the real connectMemberHost path. The stand-in runs
// nothing as the member: process calls are recorded and answered with a
// failing local child; file calls go to the local file system so a session
// can start. Every process call is recorded with its argv and env, and the
// office host is wrapped the same way, so a test can assert both where a call
// went and what it carried.
import { existsSync, mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import {
  localAgentFs,
  MEMBER_AGENT_DIR,
  localAgentHost,
  officeAgentHost,
  setOfficeAgentHost,
  type AgentHost,
} from "../agent-host.ts";
import {
  connectMemberHost,
  resetMemberHosts,
  setMemberHostDeps,
} from "../member-hosts.ts";
import { STATE_ROOT } from "../config.ts";
import {
  anyMemberOsUser,
  forgetMemberOsUser,
  MEMBER_OS_UID_TIES_FILE,
  memberOsUsersPath,
  recordMemberOsUser,
  reloadMemberOsUsers,
} from "../member-os-users.ts";
import { memberRuntimePaths, memberSharePath } from "../member-runtime.ts";

// The runtime hash the recording member runner reports and the fixture's
// runtime deps install: the connect takes it as current.
export const FIXTURE_RUNTIME_HASH = "f".repeat(64);
const FIXTURE_OS_USER = "isomux-test-member";

// The member runtime folder the recording member host names in its engine
// paths (no file is there).
export const FIXTURE_RUNTIME_DIR = join(
  memberSharePath(FIXTURE_OS_USER),
  "runtime",
  FIXTURE_RUNTIME_HASH,
);

export interface HostCall {
  op: string;
  argv: string[];
  env: Record<string | symbol, string | undefined> | undefined;
  // The JSON written to the stdin of a spawnPipe (the terminal sidecar's
  // start message carries the shell's env).
  stdin: string[];
}

export interface RecordingHost {
  host: AgentHost & { readonly member?: string };
  calls: HostCall[];
  // Process calls only: spawnPipe, spawnChild, run, runEntry, isomuxDiff.
  processCalls(): HostCall[];
}

const PROCESS_OPS = new Set([
  "spawnPipe",
  "spawnChild",
  "run",
  "runEntry",
  "isomuxDiff",
]);

function recording(
  base: AgentHost,
  shape: {
    kind: "local" | "runner";
    member?: string;
    baseEnv?: Record<string, string | undefined>;
    home?: string;
    username?: string;
    // A member runtime folder: the engine paths under it.
    runtimeDir?: string;
  },
): RecordingHost {
  const runtime = shape.runtimeDir
    ? memberRuntimePaths(shape.runtimeDir)
    : null;
  const calls: HostCall[] = [];
  const record = (
    op: string,
    argv: string[],
    env?: Record<string, string | undefined>,
  ): HostCall => {
    const call: HostCall = { op, argv, env, stdin: [] };
    calls.push(call);
    return call;
  };
  const host = {
    kind: shape.kind,
    member: shape.member,
    baseEnv: () => shape.baseEnv ?? base.baseEnv(),
    home: () => shape.home ?? base.home(),
    // A member's agent space is in its home, as on a member runner.
    agentRoot: () =>
      shape.member !== undefined
        ? join(shape.home ?? base.home(), MEMBER_AGENT_DIR)
        : base.agentRoot(),
    username: () => shape.username ?? base.username(),
    bunPath: () => (runtime ? runtime.bun : base.bunPath()),
    claudeBin: () => (runtime ? runtime.claudeBin : base.claudeBin()),
    codexLauncher: () =>
      runtime ? runtime.codexLauncher() : base.codexLauncher(),
    openCodeBin: (platform?: NodeJS.Platform) =>
      runtime ? runtime.openCodeBin(platform) : base.openCodeBin(platform),
    ptySidecarArgv: () =>
      runtime ? [...runtime.ptySidecarArgv] : base.ptySidecarArgv(),
    openCodeHelperArgv: () =>
      runtime ? [...runtime.openCodeHelperArgv] : base.openCodeHelperArgv(),
    spawnPipe: (argv: string[]) => {
      const call = record("spawnPipe", argv);
      const proc = localAgentHost.spawnPipe(["false"]);
      return {
        get pid() {
          return proc.pid;
        },
        stdin: {
          write: (data: string | Uint8Array) => {
            call.stdin.push(
              typeof data === "string" ? data : Buffer.from(data).toString(),
            );
            return 0;
          },
          end: () => undefined,
        },
        stdout: proc.stdout,
        exited: proc.exited,
        kill: (signal?: NodeJS.Signals) => proc.kill(signal),
      };
    },
    spawnChild: (
      argv: string[],
      options: { env?: Record<string, string | undefined> } = {},
    ) => {
      record("spawnChild", argv, options.env);
      return localAgentHost.spawnChild(["false"]);
    },
    run: async (
      argv: string[],
      options: { env?: Record<string, string | undefined> } = {},
    ) => {
      record("run", argv, options.env);
      return { exitCode: 1, stdout: "", stderr: "recording host" };
    },
    fs: localAgentFs,
    isomuxDiff: async (req: { agentCwd: string; dir?: string }) => {
      record("isomuxDiff", [req.dir ?? req.agentCwd]);
      return { kind: "clean", cwd: req.dir ?? req.agentCwd } as never;
    },
    runEntry: async (name: string) => {
      record("runEntry", [name]);
      throw new Error("recording host runs no entries");
    },
  } as unknown as AgentHost & { readonly member?: string };
  return {
    host,
    calls,
    processCalls: () => calls.filter((c) => PROCESS_OPS.has(c.op)),
  };
}

export interface IsolatedMember {
  userId: string;
  home: string;
  member: RecordingHost;
  office: RecordingHost;
  // Undo: the record entry, the hosts, the office host.
  dispose(): void;
}

// bun test runs every file in one process with one STATE_ROOT, so the
// fixture leaves the member OS user record as it found it (task 25ea8a81):
// the first live fixture notes which record files exist, and the last one
// disposed removes the files that were not there then. A count, not a flag
// per fixture: members disposed in any order leave the record as found.
let liveFixtures = 0;
let recordFilesBefore = { users: false, ties: false };
const tiesPath = () => join(STATE_ROOT, MEMBER_OS_UID_TIES_FILE);

function holdRecord(): void {
  if (liveFixtures++ === 0)
    recordFilesBefore = {
      users: existsSync(memberOsUsersPath()),
      ties: existsSync(tiesPath()),
    };
}

function releaseRecord(): void {
  if (--liveFixtures > 0) return;
  reloadMemberOsUsers();
  if (!recordFilesBefore.users && !anyMemberOsUser())
    rmSync(memberOsUsersPath(), { force: true });
  if (!recordFilesBefore.ties && !existsSync(memberOsUsersPath()))
    rmSync(tiesPath(), { force: true });
  reloadMemberOsUsers();
}

// Makes `userId` an isolated member whose runner is the recording stand-in,
// and wraps the office host in a recorder. The member's base env holds only
// what a runner reports: no value of this process's env but PATH.
export async function isolateMember(userId: string): Promise<IsolatedMember> {
  const home = mkdtempSync(join(tmpdir(), "member-home-"));
  const previousOffice = officeAgentHost();
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    resetMemberHosts();
    setMemberHostDeps(null);
    try {
      forgetMemberOsUser(userId);
    } finally {
      releaseRecord();
      setOfficeAgentHost(previousOffice);
      rmSync(home, { recursive: true, force: true });
    }
  };
  // Everything from here is undone by dispose when it fails: a count left up
  // would stop every later dispose from cleaning the record files.
  holdRecord();
  try {
    const office = recording(previousOffice, { kind: previousOffice.kind });
    setOfficeAgentHost(office.host);
    const member = recording(localAgentHost, {
      kind: "runner",
      member: userId,
      baseEnv: {
        PATH: process.env.PATH,
        HOME: home,
        USER: "isomux-test-member",
        SHELL: "/bin/sh",
      },
      home,
      username: FIXTURE_OS_USER,
      runtimeDir: FIXTURE_RUNTIME_DIR,
    });
    const uid = process.getuid!();
    recordMemberOsUser(userId, { name: FIXTURE_OS_USER, uid });
    setMemberHostDeps({
      readPeerUid: () => uid,
      lookupUser: () => ({ uid, gid: 4242, groups: [4242] }),
      primaryGroup: async (name: string) => ({ name, others: [] }),
      checks: () => [],
      checkShare: () => ({ ok: true }),
      runtime: {
        hash: async () => FIXTURE_RUNTIME_HASH,
        install: async () => {},
        prune: async () => {},
      },
      connectRunner: async () => ({
        host: member.host,
        runtimeHash: FIXTURE_RUNTIME_HASH,
        exit: async () => {},
      }),
      retryMs: 60_000,
    } as Parameters<typeof setMemberHostDeps>[0]);
    if (!(await connectMemberHost(userId)))
      throw new Error("the recording member host did not connect");
    return { userId, home, member, office, dispose };
  } catch (error) {
    // The first error is the one to see: a dispose that fails on the same
    // broken record would hide it.
    try {
      dispose();
    } catch {
      // dispose put back the count, the office host and the home in its finally
    }
    throw error;
  }
}

// Every string a call carried: argv, env values and stdin, for a canary scan.
export function carried(calls: HostCall[]): string {
  return calls
    .map((c) =>
      [...c.argv, ...Object.values(c.env ?? {}).map(String), ...c.stdin].join(
        "\n",
      ),
    )
    .join("\n");
}
