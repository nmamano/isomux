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
  forgetMemberHost,
  resetMemberHosts,
  setMemberHostDeps,
  type MemberHostDeps,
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
import type { ProcessStop } from "../process-guard.ts";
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
  // Reports a stop of the process guard to who watches this host.
  tellStop(stop: ProcessStop): void;
  // The runner's side of MemberRunner.watchAnswers: the watch, how many are
  // open, and what the runner's connection tells each of them.
  watchAnswers(listener: (answers: boolean) => void): () => void;
  answerWatches(): number;
  tellAnswers(answers: boolean): void;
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
  const stopListeners = new Set<(stop: ProcessStop) => void>();
  const answerListeners = new Set<(answers: boolean) => void>();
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
    watchProcessStops: (listener: (stop: ProcessStop) => void) => {
      stopListeners.add(listener);
      return () => stopListeners.delete(listener);
    },
    isomuxDiff: async (req: { agentCwd: string; dir?: string }) => {
      record("isomuxDiff", [req.dir ?? req.agentCwd]);
      return { kind: "clean", cwd: req.dir ?? req.agentCwd } as never;
    },
    runEntry: async (name: string) => {
      record("runEntry", [name]);
      // Nothing runs on this host, so nothing is left there.
      if (name === "marked-process-end") return { found: [], left: [] };
      throw new Error("recording host runs no entries");
    },
  } as unknown as AgentHost & { readonly member?: string };
  return {
    host,
    calls,
    processCalls: () => calls.filter((c) => PROCESS_OPS.has(c.op)),
    tellStop: (stop) => stopListeners.forEach((listener) => listener(stop)),
    watchAnswers: (listener) => {
      // A watch of its own for each call, also with one listener twice.
      const own = (answers: boolean) => listener(answers);
      answerListeners.add(own);
      return () => answerListeners.delete(own);
    },
    answerWatches: () => answerListeners.size,
    tellAnswers: (answers) =>
      [...answerListeners].forEach((listener) => listener(answers)),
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
// fixture leaves the member OS user record, the office host and the member
// hosts as it found them (tasks 25ea8a81, 49f72b72). A count, not a flag per
// fixture: the first live fixture notes the record files and the office host
// and installs the member host deps; the last one disposed puts them back.
// Members disposed in any order leave everything as found: a fixture that put
// back the office host it saw at its isolate once left a recorder in place
// for the rest of the process, and every later command run exited 1.
let liveFixtures = 0;
let recordFilesBefore = { users: false, ties: false };
let officeBefore: AgentHost = localAgentHost;
// The recording runner of each live member, for the shared connectRunner.
const liveMembers = new Map<string, RecordingHost>();
const tiesPath = () => join(STATE_ROOT, MEMBER_OS_UID_TIES_FILE);

function holdRecord(): void {
  if (liveFixtures++ > 0) return;
  recordFilesBefore = {
    users: existsSync(memberOsUsersPath()),
    ties: existsSync(tiesPath()),
  };
  officeBefore = officeAgentHost();
  setMemberHostDeps(fixtureMemberHostDeps());
}

// The member host deps of the fixture. A test that changes one of them sets
// them again with its own; the last dispose puts the defaults back.
export function fixtureMemberHostDeps(): Partial<MemberHostDeps> {
  const uid = process.getuid!();
  return {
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
    // A member's own recorder; a member a test recorded by hand on the
    // fixture's OS user gets the last isolated member's, as one runner per
    // OS user answers every member who runs as it.
    connectRunner: async (_socket: string, opts: { userId: string }) => {
      const member =
        liveMembers.get(opts.userId) ?? [...liveMembers.values()].at(-1);
      if (!member) throw new Error(`no live fixture for ${opts.userId}`);
      return {
        host: member.host,
        runtimeHash: FIXTURE_RUNTIME_HASH,
        exit: async () => {},
        watchAnswers: member.watchAnswers,
      };
    },
    retryMs: 60_000,
  };
}

function releaseRecord(): void {
  if (--liveFixtures > 0) return;
  resetMemberHosts();
  setMemberHostDeps(null);
  setOfficeAgentHost(officeBefore);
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
  let disposed = false;
  let office: RecordingHost | null = null;
  let previousOffice: AgentHost | null = null;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    try {
      forgetMemberHost(userId);
      forgetMemberOsUser(userId);
    } finally {
      liveMembers.delete(userId);
      // An inner fixture's recorder stays until its own dispose; the last
      // dispose puts back the host from before the first isolate.
      if (office && officeAgentHost() === office.host)
        setOfficeAgentHost(previousOffice!);
      releaseRecord();
      rmSync(home, { recursive: true, force: true });
    }
  };
  // Everything from here is undone by dispose when it fails: a count left up
  // would stop every later dispose from cleaning the record files.
  holdRecord();
  try {
    previousOffice = officeAgentHost();
    office = recording(previousOffice, { kind: previousOffice.kind });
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
    liveMembers.set(userId, member);
    recordMemberOsUser(userId, {
      name: FIXTURE_OS_USER,
      uid: process.getuid!(),
    });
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
