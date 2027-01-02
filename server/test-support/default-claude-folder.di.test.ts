// A conversation in the default Claude folder (~/.claude) gets the variable
// CLAUDE_CONFIG_DIR as its member's own environment has it, new or resumed:
// with it set, Claude Code reads another .claude.json, and the MCP servers of
// `claude mcp add` are missing (task d1da64f7, GitHub #139). Seam: the agent
// manager on a fake engine; the tests read each session's env. The rule
// itself: server/provider-folders.test.ts. Schedules:
// cronjob-sign-in-fallback.di.test.ts.

import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { localAgentHost, setOfficeAgentHost } from "../agent-host.ts";
import { STATE_ROOT } from "../config.ts";
import { claudeProjectDir } from "../cwd-utils.ts";
import { CLAUDE_NATIVE_BIN } from "../engine-binaries.ts";
import { officeUsageTarget } from "../member-usage-cap.ts";
import { getSessionClaudeConfigDir } from "../persistence.ts";
import { ProviderAccountManager } from "../provider-account-manager.ts";
import type { FakeSession } from "./fake-backend.ts";
import { setTestManagedOfficeEnv } from "./managed-office-env.ts";
import { disconnectedAccountClient } from "./provider-account-fixture.ts";
import {
  aliceId,
  cleanUpMember,
  endTurn,
  HOUR,
  makeHarness,
  makeOffice,
  memberDir,
  memberTurn,
  personal,
  setUpMember,
  spawn,
  toOffice,
  waitUntil,
  type Harness,
} from "./provider-fallback-fixture.ts";
import { resetStateRoot } from "./temp-state.ts";

const before = {
  HOME: process.env.HOME,
  CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
};
let home: string;
let defaultDir: string;
beforeEach(() => {
  setUpMember();
  home = mkdtempSync(join(tmpdir(), "default-claude-"));
  defaultDir = join(home, ".claude");
  process.env.HOME = home;
  // os.homedir() is fixed for the life of the process.
  setOfficeAgentHost({ ...localAgentHost, home: () => home });
  delete process.env.CLAUDE_CONFIG_DIR;
});
afterEach(() => {
  cleanUpMember();
  for (const [name, value] of Object.entries(before))
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  setOfficeAgentHost(localAgentHost);
  rmSync(home, { recursive: true, force: true });
});
afterAll(() => resetStateRoot(STATE_ROOT));

const named = (env: { [key: string]: string | undefined } | undefined) =>
  env === undefined ? "no env" : env.CLAUDE_CONFIG_DIR || "none";

// An office whose own Claude sign-in is in `dir`.
function harness(
  dir: string = defaultDir,
  opts: Parameters<typeof makeHarness>[2] = {},
): Harness {
  const office = makeOffice();
  office.accounts.claude = { dir };
  return makeHarness(office, [], opts);
}

// The transcript of `s` in the default folder, as the engine writes it.
function writeTranscript(s: FakeSession): void {
  const path = join(
    claudeProjectDir(STATE_ROOT, { CLAUDE_CONFIG_DIR: defaultDir }),
    `${s.sessionId}.jsonl`,
  );
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "{}\n");
}

// A conversation that starts, loses its engine process, and is resumed.
async function newAndResumed(h: Harness, whileAsleep: () => void = () => {}) {
  const info = await spawn(h);
  const first = await memberTurn(h, info.id, "before", "claude", false);
  writeTranscript(first);
  await endTurn(h, info.id, first);
  expect(await h.mgr.demoteToLazy(info.id)).toBe(true);
  whileAsleep();
  const next = await memberTurn(h, info.id, "after", "claude", false);
  // The enabling condition: one conversation, pinned to the default folder.
  expect([
    next.isResume,
    next.sessionId,
    getSessionClaudeConfigDir(info.id, first.sessionId),
  ]).toEqual([true, first.sessionId, defaultDir]);
  return { info, first, next };
}

describe("a conversation in ~/.claude", () => {
  it("has no variable, new and resumed", async () => {
    personal.claude = false;
    const { first, next } = await newAndResumed(harness());
    expect([named(first.opts.env), named(next.opts.env)]).toEqual([
      "none",
      "none",
    ]);
  });

  it("has the variable, new and resumed, when the office's variables name that folder", async () => {
    personal.claude = false;
    setTestManagedOfficeEnv({ CLAUDE_CONFIG_DIR: defaultDir });
    const { first, next } = await newAndResumed(harness());
    expect([named(first.opts.env), named(next.opts.env)]).toEqual([
      defaultDir,
      defaultDir,
    ]);
  });

  // The pin stays when the environment picks another folder later, and so do
  // the skills of the folder the engine runs in.
  it("loses the variable and keeps its own skills when it is resumed in an office that moved to another folder", async () => {
    personal.claude = false;
    const moved = join(home, "moved-claude");
    for (const [root, name] of [
      [defaultDir, "skill-of-default"],
      [moved, "skill-of-moved"],
    ]) {
      const folder = join(root, "skills", name);
      mkdirSync(folder, { recursive: true });
      writeFileSync(
        join(folder, "SKILL.md"),
        `---\nname: ${name}\ndescription: ${name}\n---\n${name}\n`,
      );
    }
    const sources = { claude: defaultDir, codex: join(home, ".codex") };
    const h = harness(defaultDir, {
      deps: { providerSkillSourceRoots: sources },
    });
    const { info, next } = await newAndResumed(h, () => {
      setTestManagedOfficeEnv({ CLAUDE_CONFIG_DIR: moved });
      h.office.accounts.claude = { dir: moved };
      sources.claude = moved;
    });
    expect(named(next.opts.env)).toBe("none");
    const skills = () =>
      h.mgr
        .getAgentCommands(info.id)
        .skills.map((s) => s.name)
        .filter((name) => name.startsWith("skill-of-"));
    await waitUntil(() => skills().length > 0, "the skill menu");
    expect(skills()).toEqual(["skill-of-default"]);
  });
});

// The office's sign-in is in ~/.claude, and Alice has one of her own, whose
// folder her environment names.
describe("a fallback to the office sign-in in ~/.claude", () => {
  for (const [title, officeNames, want] of [
    ["has no variable", false, () => "none"],
    [
      "has the variable when the office's variables name that folder",
      true,
      () => defaultDir,
    ],
  ] as const)
    it(`${title}: the moved conversation, a new one, and a topic`, async () => {
      setTestManagedOfficeEnv({
        // A topic runs only where its env is signed in.
        CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-office",
        ...(officeNames ? { CLAUDE_CONFIG_DIR: defaultDir } : {}),
      });
      const topics: string[] = [];
      const h = harness(defaultDir, {
        oneShot: async (_prompt, opts) => {
          topics.push(named(opts.env));
          return "A label";
        },
      });
      const info = await spawn(h);
      const { before: own, after } = await toOffice(
        h,
        info.id,
        "claude",
        h.office.clock.now() + HOUR,
      );
      const other = await spawn(h, "claude", { name: "Other" });
      const fresh = await memberTurn(h, other.id, "new", "claude", false);
      await waitUntil(() => topics.length === 2, "both topics");
      expect({
        own: named(own.opts.env),
        moved: [after.isResume, named(after.opts.env)],
        fresh: [fresh.isResume, named(fresh.opts.env)],
        topics,
      }).toEqual({
        own: memberDir("claude"),
        moved: [true, want()],
        fresh: [false, want()],
        topics: [memberDir("claude"), want()],
      });
    });
});

// On macOS the sign-in itself is under another Keychain name with the
// variable set, so the office signs in, and reads its account, as its
// conversations run.
it("the office's sign-in and its usage reader name ~/.claude as a conversation does", async () => {
  const seen = async () => {
    const envs: Record<string, string | undefined>[] = [];
    const manager = new ProviderAccountManager(
      () => {},
      disconnectedAccountClient as never,
      undefined,
      (id) => id,
      undefined,
      ((env: Record<string, string | undefined>) => {
        envs.push(env);
        return disconnectedAccountClient();
      }) as never,
    );
    await manager.list(aliceId(), true, {
      provider: "claude",
      scope: "office",
      refresh: true,
      signal: new AbortController().signal,
    });
    const usage = officeUsageTarget("claude");
    return {
      signIn: envs.map(named),
      usage: [usage.dir, named(usage.env)],
    };
  };
  expect(await seen()).toEqual({
    signIn: ["none"],
    usage: [defaultDir, "none"],
  });
  setTestManagedOfficeEnv({ CLAUDE_CONFIG_DIR: defaultDir });
  expect(await seen()).toEqual({
    signIn: [defaultDir],
    usage: [defaultDir, defaultDir],
  });
});

// The member's own steps of GitHub #139 on the real Claude CLI, in a scratch
// home, with no sign-in and no model call.
it("an MCP server added with the real CLI is there in a new and in a resumed conversation", async () => {
  personal.claude = false;
  const { first, next } = await newAndResumed(harness());
  const cwd = join(home, "project");
  mkdirSync(cwd);
  const claude = (
    env: { [key: string]: string | undefined } | undefined,
    ...args: string[]
  ) => {
    const run = Bun.spawnSync([CLAUDE_NATIVE_BIN, ...args], {
      cwd,
      env: {
        PATH: process.env.PATH,
        // What the session's env gives the CLI to find its files.
        HOME: env?.HOME,
        ...(env?.CLAUDE_CONFIG_DIR !== undefined
          ? { CLAUDE_CONFIG_DIR: env.CLAUDE_CONFIG_DIR }
          : {}),
        DISABLE_AUTOUPDATER: "1",
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      },
    });
    return { code: run.exitCode, out: run.stdout.toString() };
  };
  // In the agent's terminal: its env names no folder.
  const added = claude(
    { HOME: home },
    ...["mcp", "add", "--scope", "local", "probe-server", "--", "true"],
  );
  expect([added.code, added.out]).toEqual([
    0,
    expect.stringContaining("probe-server"),
  ]);
  for (const session of [first, next])
    expect(claude(session.opts.env, "mcp", "get", "probe-server")).toEqual({
      code: 0,
      out: expect.stringContaining("probe-server"),
    });
}, 30_000);
