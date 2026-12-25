// The CLI process of one SDK query. The SDK does not say when it exits, only
// when the message stream ends, and the two can be far apart.
import type { Options, SpawnedProcess } from "@anthropic-ai/claude-agent-sdk";

// How long a stopped CLI gets between SIGTERM and SIGKILL.
const KILL_GRACE_MS = 5_000;

export interface ClaudeProcessWatch {
  // The query's options, with its start observed.
  watch(options: Options): Options;
  // The query's stream ended: a query that started no process starts none.
  queryEnded(): void;
  // Ends the process, for a query that is stopped.
  stop(): void;
  // Resolves when the process exited, when its start failed, or when the
  // query ended without one. Where the SDK starts the CLI itself (no custom
  // spawn), the end of the stream is all there is to know.
  readonly ended: Promise<void>;
}

export function watchClaudeProcess(): ClaudeProcessWatch {
  const end = Promise.withResolvers<void>();
  let child: SpawnedProcess | null = null;
  let queryOver = false;
  let exited = false;
  const over = () => {
    exited = true;
    end.resolve();
  };
  return {
    ended: end.promise,
    watch(options) {
      const spawn = options.spawnClaudeCodeProcess;
      if (!spawn) return options;
      return {
        ...options,
        spawnClaudeCodeProcess: (spawnOptions) => {
          if (queryOver)
            throw new Error("The query ended before its CLI started.");
          const started = spawn(spawnOptions);
          child = started;
          started.once("exit", over);
          // A failed start: "error", and no exit. An "error" of a process
          // that runs (a signal that did not arrive) is no end.
          started.once("error", () => {
            if ((started as { pid?: number }).pid === undefined) over();
          });
          // After the exit, or after a start that failed late.
          (started as unknown as NodeJS.EventEmitter).once("close", over);
          return started;
        },
      };
    },
    queryEnded() {
      queryOver = true;
      if (!child) over();
    },
    stop() {
      const running = child;
      if (!running || exited) return;
      running.kill("SIGTERM");
      const timer = setTimeout(() => running.kill("SIGKILL"), KILL_GRACE_MS);
      void end.promise.then(() => clearTimeout(timer));
    },
  };
}
