// The OpenCode server of an isolated member (task e7e9308b): it starts in
// their own agent space, from the built runner file alone, and the office asks
// their host, never its own file system, whether their config folder is there.
// The member is the recording stand-in of member-host-fixture.ts, so every
// process here has this process's uid; the member rig
// (member-rig-opencode-cases.ts) runs one as a real second OS user.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  localAgentFs,
  localAgentHost,
  tagMemberEnv,
  type AgentFs,
  type AgentHost,
  type RunOptions,
} from "../../agent-host.ts";
import { STATE_ROOT } from "../../config.ts";
import { buildRunnerBundle } from "../../member-runtime.ts";
import { AGENT_ROOT } from "../../split/roots.ts";
import {
  isolateMember,
  type IsolatedMember,
} from "../../test-support/member-host-fixture.ts";
import { expectRejection } from "../../test-support/expect-rejection.ts";
import { makeHealthOnlyBinary } from "../../test-support/opencode-fake-binary.ts";
import { createMember, deleteUserById } from "../../users.ts";
import { openCodeSafetyPluginDir } from "./profile-paths.ts";
import {
  OPENCODE_SAFETY_PLUGIN_ID,
  OPENCODE_SERVER_ONLY_VARIABLES,
} from "./safety-plugin-tool.ts";
import { OpenCodeSupervisor } from "./supervisor.ts";
import {
  failedStart,
  NO_GEMINI,
  root,
  stopSupervisors,
  supervisors,
} from "./supervisor-fixture.ts";

let iso: IsolatedMember;
let alice: string;
let made = 0;

beforeEach(async () => {
  const user = createMember(`OpenCodeAlice${made++}`, { role: "member" });
  if (!user.ok) throw new Error(user.error);
  alice = user.user.id;
  iso = await isolateMember(alice);
});

afterEach(async () => {
  await stopSupervisors();
  iso.dispose();
  deleteUserById(alice);
});

const agentSpace = () => join(iso.home, ".isomux-agent");

// The stand-in's calls, replaced for one test.
function memberHost(over: Partial<AgentHost>): void {
  Object.assign(iso.member.host, over);
}

// A member's launch env, tagged as env-loader.ts tags it. No HOME: the
// member's own comes from their host.
const memberEnv = () => tagMemberEnv({ ...NO_GEMINI }, alice);

function memberSupervisor(
  binary?: string,
  launchEnv: Record<string, string | undefined> = memberEnv(),
): OpenCodeSupervisor {
  const supervisor = new OpenCodeSupervisor({
    profileDir: join(agentSpace(), "opencode", "profiles", "p"),
    launchEnv,
    binary,
    idleShutdownMs: 1000,
  });
  supervisors.push(supervisor);
  return supervisor;
}

// The stand-in's processes run here, without the tag that a local host
// refuses.
const runHere = (argv: string[], options: RunOptions = {}) =>
  localAgentHost.run(argv, {
    ...options,
    env: tagMemberEnv({ ...options.env }, undefined as never),
  });

describe("the folder an OpenCode server starts in", () => {
  it("is the agent space of the host that runs it, for the helper and for the server", async () => {
    const starts: unknown[] = [];
    const record =
      (who: string) =>
      async (_: string[], o: RunOptions = {}) => {
        if (o.env?.OPENCODE_SERVER_ACTION !== "stop")
          starts.push({
            who,
            helper: o.cwd,
            server: o.env?.OPENCODE_SERVER_CWD,
          });
        return {
          exitCode: 1,
          stdout: JSON.stringify({ failure: "recorded" }),
          stderr: "",
        };
      };
    memberHost({ run: record("member") });
    Object.assign(iso.office.host, { run: record("office") });
    await expectRejection(memberSupervisor("/bin/false").acquire(), /recorded/);
    const office = new OpenCodeSupervisor({
      profileDir: join(await root(), "profile"),
      launchEnv: { ...NO_GEMINI },
      binary: "/bin/false",
    });
    supervisors.push(office);
    await expectRejection(office.acquire(), /recorded/);
    // MUTANT: AGENT_ROOT for each host, which a member's OS user cannot enter.
    expect(starts).toEqual([
      { who: "member", helper: agentSpace(), server: agentSpace() },
      { who: "office", helper: AGENT_ROOT, server: AGENT_ROOT },
    ]);
  });
});

describe.skipIf(process.platform !== "linux")(
  "the built runner file, alone in its folder",
  () => {
    it("starts a member's OpenCode server in their agent space, with the office's safety plugin", async () => {
      const path = await root();
      const { binary } = await makeHealthOnlyBinary(path);
      // No checkout beside it, as in a member's runtime folder.
      const runtime = join(path, "runtime");
      mkdirSync(runtime);
      const bundle = join(runtime, "runner.js");
      writeFileSync(bundle, await buildRunnerBundle());
      const helper = [process.execPath, bundle, "opencode-helper"];
      const runs: string[][] = [];
      memberHost({
        run: (argv, options) => {
          runs.push(argv.slice(-helper.length));
          return runHere(argv, options);
        },
        openCodeHelperArgv: () => [...helper],
      });
      const supervisor = memberSupervisor(binary);
      const lease = await supervisor.acquire();
      try {
        // MUTANT: the office's own helper, run or written there.
        expect(runs).toEqual([helper]);
        expect(readdirSync(supervisor.profileDir)).not.toContain(
          "start-server.js",
        );
        expect(readlinkSync(`/proc/${lease.pid}/cwd`)).toBe(agentSpace());
        const file = join(
          openCodeSafetyPluginDir(supervisor.profileDir),
          "index.js",
        );
        const plugin = (await import(pathToFileURL(file).href)) as {
          default: { id: string; setup(ctx: unknown): unknown };
        };
        expect(plugin.default.id).toBe(OPENCODE_SAFETY_PLUGIN_ID);
        // Its setup deletes these from this process's environment.
        const before = OPENCODE_SERVER_ONLY_VARIABLES.map(
          (name) => [name, process.env[name]] as const,
        );
        let check: ((event: unknown) => unknown) | undefined;
        const hook = (name: string, callback: typeof check) => {
          if (name === "execute.before") check = callback;
          return Promise.resolve({ dispose: async () => {} });
        };
        try {
          await plugin.default.setup({
            location: { directory: path },
            tool: { hook },
            shell: { hook: () => hook("", undefined) },
          });
        } finally {
          for (const [name, value] of before)
            if (value !== undefined) process.env[name] = value;
        }
        const write = async (target: string) => {
          try {
            await check!({
              tool: "write",
              sessionID: "ses_1",
              agent: "build",
              messageID: "msg_1",
              id: "call_1",
              input: { path: target, content: "" },
            });
            return "allowed";
          } catch {
            return "refused";
          }
        };
        // The roots are the office's: its state is refused in a member's
        // server too, and an ordinary file is not.
        // MUTANT: the plugin text with no roots, or with the member's.
        expect({
          state: await write(join(STATE_ROOT, "agents.json")),
          file: await write(join(path, "notes.txt")),
        }).toEqual({ state: "refused", file: "allowed" });
      } finally {
        lease.release();
      }
    }, 30_000);

    // The runner file loads the helper with a dynamic import, so an error of
    // the helper reaches the process another way than in the office's own.
    it("reports why a member's server did not start", async () => {
      const path = await root();
      const binary = join(path, "broken-opencode");
      writeFileSync(binary, "#!/bin/sh\nexit 37\n", { mode: 0o700 });
      const runtime = join(path, "runtime");
      mkdirSync(runtime);
      const bundle = join(runtime, "runner.js");
      writeFileSync(bundle, await buildRunnerBundle());
      memberHost({
        run: runHere,
        openCodeHelperArgv: () => [process.execPath, bundle, "opencode-helper"],
      });
      const { message, logged } = await failedStart(() =>
        memberSupervisor(binary).acquire(),
      );
      expect(message).toMatch(/^.*\b37\b.*$/);
      expect(message).not.toContain(bundle);
      expect(logged).toHaveLength(1);
    }, 30_000);
  },
);

describe("a member's OpenCode config folder", () => {
  // A folder in a 0700 home: only the member's host sees it.
  const seenBy = (dirs: string[]): AgentFs => ({
    ...localAgentFs,
    exists: async (path) => dirs.includes(path) || localAgentFs.exists(path),
  });
  const ownDir = () => join(iso.home, ".config", "opencode");

  it("reaches the shells of their agents when their host sees it, and is left out when it does not", async () => {
    const chosen = join(iso.home, "chosen");
    const cases: [string, string[], Record<string, string>, string][] = [
      ["their home's", [ownDir()], {}, ownDir()],
      ["one they chose", [chosen], { OPENCODE_CONFIG_DIR: chosen }, chosen],
      ["absent", [], {}, "none"],
    ];
    for (const [label, dirs, variables, want] of cases) {
      memberHost({ fs: seenBy(dirs) });
      const env = tagMemberEnv({ ...NO_GEMINI, ...variables }, alice);
      const tools = await memberSupervisor().toolEnvironment(env);
      // MUTANT: the office's own existsSync.
      expect({ label, dir: tools.OPENCODE_CONFIG_DIR ?? "none" }).toEqual({
        label,
        dir: want,
      });
    }
  });

  it("is made in their home by the start on their host, and is the folder their lease names", async () => {
    const { binary } = await makeHealthOnlyBinary(await root());
    memberHost({
      run: runHere,
      openCodeHelperArgv: () => localAgentHost.openCodeHelperArgv(),
    });
    expect(existsSync(ownDir())).toBe(false);
    const lease = await memberSupervisor(binary).acquire();
    try {
      // MUTANT: the launch env without the host's own, so the folder is the
      // office user's.
      expect(existsSync(ownDir())).toBe(true);
      expect(lease.configDir).toBe(ownDir());
    } finally {
      lease.release();
    }
  }, 20_000);

  it("fails the shells' environment while their host does not answer, instead of reading as none", async () => {
    memberHost({
      fs: {
        ...localAgentFs,
        exists: () => Promise.reject(new Error("runner gone")),
      },
    });
    // MUTANT: a catch that gives null.
    await expectRejection(
      memberSupervisor().toolEnvironment(memberEnv()),
      /^runner gone$/,
    );
    memberHost({ fs: localAgentFs });
  });
});
