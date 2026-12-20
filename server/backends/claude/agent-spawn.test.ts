// Task 8db21c8b: the Claude CLI of an agent session starts through the agent
// host with isolate, in single-user mode too; other SDK queries (usage,
// account) do not ask for it. A fake local host records each spawn and runs
// `true` in its place, so no CLI starts.
import { afterEach, describe, expect, it } from "bun:test";
import type { SpawnOptions } from "@anthropic-ai/claude-agent-sdk";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";
import {
  localAgentHost,
  setOfficeAgentHost,
  type SpawnChildOptions,
} from "../../agent-host.ts";
import { realV1SdkClient } from "../claude.ts";
import { withAgentSpawn } from "./agent-spawn.ts";
import {
  CLAUDE_CLOUD_CREDENTIALS_ENV,
  claudeEnvFilePath,
} from "./engine-env.ts";

afterEach(() => setOfficeAgentHost(localAgentHost));

function recordingHost() {
  const spawns: SpawnChildOptions[] = [];
  setOfficeAgentHost({
    ...localAgentHost,
    spawnChild: (_argv, options = {}) => {
      spawns.push(options);
      return localAgentHost.spawnChild(["true"], { env: process.env });
    },
  });
  return spawns;
}

function spawnOptions(): SpawnOptions {
  return {
    command: "claude",
    args: [],
    env: { PATH: process.env.PATH },
    signal: new AbortController().signal,
  };
}

describe("withAgentSpawn on the local host", () => {
  it("starts the CLI through the host with isolate only when asked", () => {
    const spawns = recordingHost();
    const isolated = withAgentSpawn({}, { isolate: true });
    expect(isolated.spawnClaudeCodeProcess).toBeDefined();
    isolated.spawnClaudeCodeProcess!(spawnOptions());
    const plain = withAgentSpawn({});
    plain.spawnClaudeCodeProcess?.(spawnOptions());
    expect(spawns.map((options) => options.isolate === true)).toEqual(
      plain.spawnClaudeCodeProcess ? [true, false] : [true],
    );
  });

  it("wraps the CLI of an isolated one-shot query", async () => {
    const spawns = recordingHost();
    await realV1SdkClient
      .oneShotPrompt({
        prompt: "Topic",
        model: "claude-haiku-4-5",
        pathToClaudeCodeExecutable: "/bin/true",
        isolate: true,
      })
      .catch(() => {});
    expect(spawns.length).toBeGreaterThan(0);
    expect(spawns.every((options) => options.isolate === true)).toBe(true);
  });
});

// Task 2abdc171 (GitHub #120), task 36683fb5: every Claude CLI start goes
// through withAgentSpawn, and there the key a member saved as a variable
// leaves the engine env, with or without a Claude sign-in in the agent's
// config folder. On the local host the step runs in process; a runner host
// runs it on its own side, so the server passes the env through with the
// step.
describe("withAgentSpawn and a variable Claude key", () => {
  const KEY = "sk-ant-api03-variable";
  let dir: string | null = null;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = null;
  });
  function signedInEnv(): Record<string, string> {
    dir = mkdtempSync(join(tmpdir(), "agent-spawn-keys-"));
    const config = join(dir, "claude");
    mkdirSync(config);
    writeFileSync(
      join(config, ".credentials.json"),
      JSON.stringify({
        claudeAiOauth: { refreshToken: "r", accessToken: "a" },
      }),
    );
    return {
      PATH: process.env.PATH ?? "/usr/bin",
      CLAUDE_CONFIG_DIR: config,
      ANTHROPIC_API_KEY: KEY,
    };
  }

  it("a one-shot on the local host starts with the key left out and no env file", () => {
    const env = signedInEnv();
    const options = withAgentSpawn({ env });
    expect(options.env?.ANTHROPIC_API_KEY).toBeUndefined();
    expect(options.env?.CLAUDE_ENV_FILE).toBeUndefined();
    expect(options.env?.CLAUDE_CONFIG_DIR).toBe(env.CLAUDE_CONFIG_DIR);
    // The caller's env is not changed.
    expect(env.ANTHROPIC_API_KEY).toBe(KEY);
  });

  it("a session on the local host gets the key back through its env file", () => {
    const env = signedInEnv();
    // No Claude sign-in in the folder: the key still leaves the engine.
    rmSync(join(env.CLAUDE_CONFIG_DIR, ".credentials.json"));
    const envFile = claudeEnvFilePath(join(dir!, "agent-root"), "agent-a1");
    for (const isolate of [false, true]) {
      const options = withAgentSpawn(
        { env },
        { isolate, claudeKeys: { envFile } },
      );
      expect({ isolate, key: options.env?.ANTHROPIC_API_KEY }).toEqual({
        isolate,
        key: undefined,
      });
      expect(options.env?.CLAUDE_ENV_FILE).toBe(envFile);
      expect(readFileSync(envFile, "utf8").includes(KEY)).toBe(true);
    }
  });

  it("with no env given, the host's env is the one the step reads", () => {
    const env = signedInEnv();
    setOfficeAgentHost({ ...localAgentHost, baseEnv: () => env });
    const options = withAgentSpawn({});
    // The SDK would copy the server's own process env when env is unset.
    expect(options.env).toBeDefined();
    expect(options.env?.ANTHROPIC_API_KEY).toBeUndefined();
    expect(options.env?.CLAUDE_CONFIG_DIR).toBe(env.CLAUDE_CONFIG_DIR);
  });

  it("a runner host gets the env whole and the step with the spawn", () => {
    const env = signedInEnv();
    const spawns: SpawnChildOptions[] = [];
    setOfficeAgentHost({
      ...localAgentHost,
      kind: "runner",
      spawnChild: (_argv, options = {}) => {
        spawns.push(options);
        return localAgentHost.spawnChild(["true"], { env: process.env });
      },
    });
    const step = {
      envFile: "/srv/agent-root/claude-env/a1.sh",
    };
    const options = withAgentSpawn({ env }, { claudeKeys: step });
    // The runner decides on its own files, and writes the env file from
    // the key, so the key must reach it.
    expect(options.env?.ANTHROPIC_API_KEY).toBe(KEY);
    options.spawnClaudeCodeProcess!({
      command: "claude",
      args: [],
      env: options.env!,
      signal: new AbortController().signal,
    });
    expect(spawns).toHaveLength(1);
    expect(spawns[0].claudeKeys).toEqual(step);
    expect(spawns[0].env?.ANTHROPIC_API_KEY).toBe(KEY);
    // A one-shot or a reader: the runner still runs the move, with no file.
    const oneShot = withAgentSpawn({ env });
    oneShot.spawnClaudeCodeProcess!({
      command: "claude",
      args: [],
      env: oneShot.env!,
      signal: new AbortController().signal,
    });
    expect(spawns[1].claudeKeys).toEqual({});
  });
});

// Task e1aabe70: a one-shot or a reader (topic, account read, usage probe)
// on a Vertex service account key has no session key file: the step names
// one of its own, and it goes when the CLI exits or its spawn fails, so the
// key does not stay on disk.
// MUTANTS: the one-shot gets no key file (the engine falls back to the
// machine's credentials); the file stays after the exit; a failed spawn
// leaves it.
describe("withAgentSpawn and a one-shot on a Vertex key", () => {
  const SA = JSON.stringify({
    type: "service_account",
    private_key:
      "-----BEGIN PRIVATE KEY-----\nMIIoneShot\n-----END PRIVATE KEY-----\n",
    client_email: "a@p.iam.gserviceaccount.com",
  });
  const env = () => ({
    PATH: process.env.PATH ?? "/usr/bin",
    CLAUDE_CODE_USE_VERTEX: "1",
    [CLAUDE_CLOUD_CREDENTIALS_ENV]: JSON.stringify({
      env: {},
      vertexKeyJson: SA,
    }),
  });
  const gone = async (file: string) => {
    const deadline = Date.now() + 2000;
    while (existsSync(file)) {
      if (Date.now() > deadline) throw new Error(`still there: ${file}`);
      await new Promise((r) => setTimeout(r, 5));
    }
  };

  it("gets its own key file, which goes when its CLI exits", async () => {
    recordingHost();
    const first = withAgentSpawn({ env: env() });
    const second = withAgentSpawn({ env: env() });
    const file = first.env?.GOOGLE_APPLICATION_CREDENTIALS ?? "";
    expect(first.env?.[CLAUDE_CLOUD_CREDENTIALS_ENV]).toBeUndefined();
    expect(readFileSync(file, "utf8")).toBe(SA);
    // Two one-shots never share a file.
    expect(second.env?.GOOGLE_APPLICATION_CREDENTIALS).not.toBe(file);
    const child = first.spawnClaudeCodeProcess!({
      command: "claude",
      args: [],
      env: first.env!,
      signal: new AbortController().signal,
    });
    await new Promise((r) => child.once("exit", r));
    await gone(file);
    rmSync(second.env?.GOOGLE_APPLICATION_CREDENTIALS ?? "", { force: true });
  });

  it("a spawn that fails removes it", async () => {
    setOfficeAgentHost({
      ...localAgentHost,
      spawnChild: () => {
        throw new Error("spawn failed");
      },
    });
    const options = withAgentSpawn({ env: env() });
    const file = options.env?.GOOGLE_APPLICATION_CREDENTIALS ?? "";
    expect(existsSync(file)).toBe(true);
    expect(() =>
      options.spawnClaudeCodeProcess!({
        command: "claude",
        args: [],
        env: options.env!,
        signal: new AbortController().signal,
      }),
    ).toThrow("spawn failed");
    await gone(file);
  });
});
