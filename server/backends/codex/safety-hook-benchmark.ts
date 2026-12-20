/**
 * Quiet-window benchmark for the standalone Codex safety hook.
 *
 * With `--from-logs <state root>` (for example ~/.isomux), it also replays
 * the Bash commands agents ran in the last 4 days, from the office logs,
 * through the policy, and reports the time per call. It prints numbers only,
 * never a command: the commands can hold secrets.
 */

import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "fs";
import { homedir, loadavg, tmpdir } from "os";
import { join } from "path";
import { evaluateProposedAction } from "../../safety-policy.ts";
import { buildCodexSafetyHook } from "./safety-hook-build.ts";

const coldSamples = 50;
const warmupSamples = 30;
const warmSamples = 300;
const policySamples = 20_000;
const hashSamples = 300;

function percentile(sorted: number[], fraction: number): number {
  return sorted[
    Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1)
  ];
}

function distribution(values: number[]) {
  const sorted = [...values].sort((left, right) => left - right);
  const total = sorted.reduce((sum, value) => sum + value, 0);
  return {
    n: sorted.length,
    minMs: sorted[0],
    p50Ms: percentile(sorted, 0.5),
    p95Ms: percentile(sorted, 0.95),
    p99Ms: percentile(sorted, 0.99),
    maxMs: sorted.at(-1),
    meanMs: total / sorted.length,
  };
}

async function runProcess(executablePath: string, payload: string) {
  const started = performance.now();
  const child = Bun.spawn([executablePath], {
    stdin: new Blob([payload]),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [exitCode, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  const durationMs = performance.now() - started;
  if (exitCode !== 0 || stderr || JSON.stringify(JSON.parse(stdout)) !== "{}") {
    throw new Error(
      `benchmark hook failed: exit=${exitCode}, stderr=${stderr}, stdout=${stdout}`,
    );
  }
  return durationMs;
}

const REPLAY_DAYS = 4;

type ReplayCall = { command: string; cwd: string };

// The fields of an office log line the replay reads.
type LogEntry = {
  kind?: string;
  content?: string;
  timestamp?: number;
  metadata?: { input?: { command?: unknown } };
};

// Each agent's folder by id, from the office's agents.json (rooms of agents).
function agentFolders(stateRoot: string): Map<string, string> {
  const folders = new Map<string, string>();
  const file = join(stateRoot, "agents.json");
  if (!existsSync(file)) return folders;
  const rooms = JSON.parse(readFileSync(file, "utf8")) as {
    agents?: { id: string; cwd?: string }[];
  }[];
  for (const room of rooms)
    for (const agent of room.agents ?? [])
      if (agent.cwd) folders.set(agent.id, agent.cwd);
  return folders;
}

// The Bash commands of the last REPLAY_DAYS in the office logs, each with
// its agent's folder (the home folder when the agent is gone).
function loggedCalls(stateRoot: string): ReplayCall[] {
  const since = Date.now() - REPLAY_DAYS * 24 * 60 * 60 * 1000;
  const folders = agentFolders(stateRoot);
  const logs = join(stateRoot, "logs");
  const calls: ReplayCall[] = [];
  for (const agent of readdirSync(logs)) {
    const dir = join(logs, agent);
    if (!statSync(dir).isDirectory()) continue;
    for (const name of readdirSync(dir)) {
      if (!/\.jsonl(\.gz)?$/.test(name)) continue;
      const file = join(dir, name);
      if (statSync(file).mtimeMs < since) continue;
      const bytes = readFileSync(file);
      const text = name.endsWith(".gz")
        ? new TextDecoder().decode(Bun.gunzipSync(bytes))
        : bytes.toString("utf8");
      for (const line of text.split("\n")) {
        if (!line.includes('"tool_call"')) continue;
        let entry: LogEntry;
        try {
          entry = JSON.parse(line) as LogEntry;
        } catch {
          continue;
        }
        const command = entry.metadata?.input?.command;
        if (
          entry.kind !== "tool_call" ||
          entry.content !== "Bash" ||
          (entry.timestamp ?? 0) < since ||
          typeof command !== "string"
        )
          continue;
        calls.push({ command, cwd: folders.get(agent) ?? homedir() });
      }
    }
  }
  return calls;
}

// Two passes over the logged calls; the second is reported, so the first
// warms the runtime. Numbers only.
function replayLoggedCalls(stateRoot: string) {
  const calls = loggedCalls(stateRoot);
  if (calls.length === 0) throw new Error("benchmark found no logged calls");
  let durations: number[] = [];
  let denials = 0;
  for (let pass = 0; pass < 2; pass++) {
    durations = [];
    denials = 0;
    for (const call of calls) {
      const started = performance.now();
      const decision = evaluateProposedAction(
        { kind: "shell", command: call.command },
        { cwd: call.cwd },
      );
      durations.push(performance.now() - started);
      if (decision.decision === "deny") denials++;
    }
  }
  return {
    definition: `in-process policy evaluation of each Bash call in the office logs of the last ${REPLAY_DAYS} days, second of two passes`,
    denials,
    ...distribution(durations),
  };
}

function policyDurationMs() {
  const started = performance.now();
  const decision = evaluateProposedAction({
    kind: "shell",
    command: "git status --short",
  });
  const durationMs = performance.now() - started;
  if (decision.decision !== "allow") {
    throw new Error("benchmark policy control did not allow");
  }
  return durationMs;
}

function sha256DurationMs(executablePath: string) {
  const started = performance.now();
  const bytes = readFileSync(executablePath);
  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update(bytes);
  const digest = hasher.digest("hex");
  const durationMs = performance.now() - started;
  if (digest.length !== 64) throw new Error("benchmark hash control failed");
  return durationMs;
}

export async function runSafetyHookBenchmark(stateRoot?: string) {
  const root = mkdtempSync(join(tmpdir(), "isomux-safety-hook-benchmark-"));
  const keepArtifact = process.env.ISOMUX_BENCHMARK_KEEP === "1";
  try {
    const executablePath = join(root, "isomux-codex-safety-hook");
    const windowStartedAt = new Date().toISOString();
    const loadAverageAtStart = loadavg();
    const buildStarted = performance.now();
    const built = await buildCodexSafetyHook(executablePath);
    const buildDurationMs = performance.now() - buildStarted;
    const payload = JSON.stringify({
      hook_event_name: "PreToolUse",
      tool_name: "Bash",
      tool_input: { command: "git status --short" },
      cwd: tmpdir(),
    });

    // Every sample starts a new process. "Pre-warmup" is the first series
    // immediately after the build-time stamp check; "warmed" follows explicit
    // page-cache/runtime warmups. The benchmark does not claim to flush the OS
    // page cache, which would require a disruptive host-wide operation.
    const preWarmupProcessMs: number[] = [];
    for (let index = 0; index < coldSamples; index++) {
      preWarmupProcessMs.push(await runProcess(executablePath, payload));
    }
    for (let index = 0; index < warmupSamples; index++) {
      await runProcess(executablePath, payload);
    }
    const warmedProcessMs: number[] = [];
    for (let index = 0; index < warmSamples; index++) {
      warmedProcessMs.push(await runProcess(executablePath, payload));
    }

    const policyOnlyMs: number[] = [];
    for (let index = 0; index < policySamples; index++) {
      policyOnlyMs.push(policyDurationMs());
    }

    const fullFileSha256Ms: number[] = [];
    for (let index = 0; index < hashSamples; index++) {
      fullFileSha256Ms.push(sha256DurationMs(executablePath));
    }

    return {
      measuredAt: windowStartedAt,
      completedAt: new Date().toISOString(),
      loadAverageAtStart,
      loadAverageAtEnd: loadavg(),
      concurrency: 1,
      input: "PreToolUse Bash allow: git status --short",
      binary: {
        executablePath: keepArtifact ? executablePath : undefined,
        sizeBytes: built.sizeBytes,
        executableSha256: built.executableSha256,
        sourceSha256: built.sourceSha256,
        sourceFiles: built.sourceFiles,
        buildDurationMs,
      },
      processStartup: {
        definition:
          "fresh process per sample; pre-warmup runs immediately after build stamp check; warmed follows 30 explicit warmups; OS page cache not flushed",
        preWarmup: distribution(preWarmupProcessMs),
        warmed: distribution(warmedProcessMs),
      },
      policyOnly: {
        definition:
          "in-process provider-neutral policy evaluation, no JSON or process",
        ...distribution(policyOnlyMs),
      },
      fullFileSha256: {
        definition: "synchronous full executable read plus Bun SHA-256",
        ...distribution(fullFileSha256Ms),
      },
      loggedCalls: stateRoot ? replayLoggedCalls(stateRoot) : undefined,
    };
  } finally {
    if (!keepArtifact) rmSync(root, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const at = process.argv.indexOf("--from-logs");
  const stateRoot = at === -1 ? undefined : process.argv[at + 1];
  if (at !== -1 && !stateRoot)
    throw new Error("--from-logs needs the office state root");
  console.log(JSON.stringify(await runSafetyHookBenchmark(stateRoot), null, 2));
}
