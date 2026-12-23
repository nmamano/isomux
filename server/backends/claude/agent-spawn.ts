// Claude Code as the agent user (internal-docs/os-user-split-design.md,
// section 2.1). In split mode every SDK query starts the CLI through the agent
// host, with the agent host's environment when the caller gave none (the SDK
// would copy the server's process.env). In single-user mode a session starts
// the CLI through the host on Linux, for its process guard, and wherever it
// runs in its own PID namespace (server/process-isolation.ts); otherwise the
// SDK spawns the CLI itself.
import type {
  Options,
  SpawnedProcess,
  SpawnOptions,
} from "@anthropic-ai/claude-agent-sdk";
import { markedEnv, type AgentHost } from "../../agent-host.ts";
import type { SessionFilesPrepare } from "../../engine-session-store.ts";
import type { CostStateRead } from "../../agent-runner/frames.ts";
import {
  applyClaudeKeyMove,
  CLAUDE_CLOUD_CREDENTIALS_ENV,
  CLAUDE_PROVIDER_KEY_ENV,
  claudeEnvCarriesVertexKey,
  claudeVertexKeyFilePath,
  type ClaudeKeyStep,
} from "./engine-env.ts";
import { randomUUID } from "node:crypto";
import { hostForEnv } from "../../member-hosts.ts";
import { isolatedSpawnOptions } from "../../process-isolation-state.ts";

export function spawnClaudeThroughHost(
  host: AgentHost,
  { command, args, cwd, env, signal }: SpawnOptions,
  isolate = false,
  // A resume through a runner host: the runner's step before the CLI starts
  // (server/engine-session-store.ts prepareResume).
  prepare?: SessionFilesPrepare,
  // A resume through a runner host: the runner reads the cost the CLI
  // restores after the prepare and answers it before the CLI's output.
  restoredCost?: {
    costState: CostStateRead;
    onRestoredCost: (restoredCostUSD: number | null) => void;
  },
  // A runner host: the key step it runs before the CLI starts
  // (engine-env.ts applyClaudeKeyMove).
  claudeKeys?: ClaudeKeyStep,
): SpawnedProcess {
  // The SDK reads no stderr from a custom spawn.
  const child = host.spawnChild([command, ...args], {
    cwd,
    env,
    stderr: "ignore",
    ...(isolate ? isolatedSpawnOptions() : {}),
    ...(prepare && host.kind === "runner" ? { prepare } : {}),
    ...(restoredCost && host.kind === "runner" ? restoredCost : {}),
    ...(claudeKeys && host.kind === "runner" ? { claudeKeys } : {}),
  });
  if (signal.aborted) child.kill("SIGTERM");
  else {
    const onAbort = () => child.kill("SIGTERM");
    signal.addEventListener("abort", onAbort, { once: true });
    const done = () => signal.removeEventListener("abort", onAbort);
    child.once("exit", done);
    child.once("error", done);
  }
  return child;
}

// Starts the CLI through the host (so its exit is seen) and removes the
// one-shot's key file at the exit or a spawn error.
function withOneShotKeyFile(
  options: Options,
  host: AgentHost,
  vertexKeyFile: string,
  isolate: boolean,
): Options {
  const remove = () => {
    void host.fs.rm(vertexKeyFile).catch(() => {});
  };
  const spawnThrough =
    options.spawnClaudeCodeProcess ??
    ((spawn: SpawnOptions) => spawnClaudeThroughHost(host, spawn, isolate));
  return {
    ...options,
    pathToClaudeCodeExecutable:
      options.pathToClaudeCodeExecutable ?? host.claudeBin(),
    spawnClaudeCodeProcess: (spawn) => {
      let child: SpawnedProcess;
      try {
        child = spawnThrough(spawn);
      } catch (err) {
        remove();
        throw err;
      }
      child.once("exit", remove);
      child.once("error", remove);
      return child;
    },
  };
}

function withoutProviderKey(env: { [key: string]: string | undefined }): {
  [key: string]: string | undefined;
} {
  const copy = { ...env };
  delete copy[CLAUDE_PROVIDER_KEY_ENV];
  delete copy[CLAUDE_CLOUD_CREDENTIALS_ENV];
  return copy;
}

// isolate: the CLI runs in its own PID namespace (server/process-isolation.ts).
// Only the agent session call sites ask for it.
export function withAgentSpawn(
  options: Options,
  {
    isolate = false,
    session,
    prepare,
    costState,
    onRestoredCost,
    claudeKeys = {},
  }: {
    isolate?: boolean;
    // An agent session or a one-shot, not a helper: on Linux it starts
    // through the host, isolated or not, where the process guard knows it
    // (server/process-guard.ts). `owner`: whose chat hears of a stop.
    session?: { owner?: string };
    prepare?: SessionFilesPrepare;
    costState?: CostStateRead;
    onRestoredCost?: (restoredCostUSD: number | null) => void;
    // The key step (engine-env.ts). Absent: a one-shot or a reader, no env
    // file; the move still runs.
    claudeKeys?: ClaudeKeyStep;
  } = {},
): Options {
  // A one-shot or a reader on a Vertex key: its own key file, removed when
  // its CLI exits (task e1aabe70).
  const keyHost = hostForEnv(options.env);
  if (
    !claudeKeys.vertexKeyFile &&
    options.env &&
    claudeEnvCarriesVertexKey(options.env)
  ) {
    const vertexKeyFile = claudeVertexKeyFilePath(
      keyHost.agentRoot(),
      `oneshot-${randomUUID()}`,
    );
    return withOneShotKeyFile(
      withAgentSpawn(options, {
        ...{ isolate, session },
        prepare,
        costState,
        onRestoredCost,
        claudeKeys: { ...claudeKeys, vertexKeyFile },
      }),
      keyHost,
      vertexKeyFile,
      isolate,
    );
  }
  // An isolated member's env names its member: the CLI starts on that
  // member's host, which refuses any env not built for them.
  const host = hostForEnv(options.env);
  // The key step (engine-env.ts): a runner host runs it on its own side, on
  // its own files, so the env goes to it whole. On the office host it runs
  // here, and the env is always set: left unset, the SDK would copy the
  // server's own process env, key included.
  const runner = host.kind === "runner";
  // The host's own env never carries a provider key: only the store sets
  // the private name (env-loader.ts).
  const given = options.env ?? withoutProviderKey(host.baseEnv());
  const moved = runner ? given : applyClaudeKeyMove(given, claudeKeys);
  const guarded = session !== undefined && process.platform === "linux";
  const env = guarded ? markedEnv(moved, session.owner) : moved;
  if (!runner && !isolate && !guarded) return { ...options, env };
  return {
    ...options,
    // The host's own CLI: a member host runs the member runtime's copy.
    pathToClaudeCodeExecutable: host.claudeBin(),
    env,
    spawnClaudeCodeProcess: (spawn) =>
      spawnClaudeThroughHost(
        host,
        spawn,
        isolate,
        prepare,
        costState && onRestoredCost ? { costState, onRestoredCost } : undefined,
        runner ? claudeKeys : undefined,
      ),
  };
}
