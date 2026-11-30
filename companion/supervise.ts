// Windows: the companion's watchdog (task 6d811e71). The Run key, a
// double-click and an update's Start-Process start the exe with no flag;
// that process starts the companion as its child (SUPERVISED_FLAG) and
// starts it again when it dies with a non-zero exit (an uncaught error, a
// kill). Every stop the companion makes on purpose exits 0, and then the
// watchdog exits too: the rule of the Mac LaunchAgent (KeepAlive,
// SuccessfulExit false).

import { isBun } from "./platform";

// The child's flag: it runs the companion itself.
export const SUPERVISED_FLAG = "--supervised";

// A start at most this often, as launchd's default ThrottleInterval: a crash
// at every start does not spin.
export const RESTART_GAP_MS = 10_000;

// True when this process is the watchdog: on Windows, a compiled companion
// (not bun itself) started with no flag.
export function superviseMode(run: {
  platform: NodeJS.Platform;
  argv: string[];
  execPath: string;
}): boolean {
  // A compiled program's argv: ["bun", "<bunfs path>", ...args].
  return (
    run.platform === "win32" && !isBun(run.execPath) && run.argv.length <= 2
  );
}

export interface SuperviseDeps {
  // Starts the companion child; resolves to its exit code (null: ended by
  // a signal).
  start(): Promise<number | null>;
  sleep(ms: number): Promise<void>;
  now(): number;
  log(line: string): void;
}

// Starts the companion and starts it again after each non-zero exit;
// resolves after an exit 0, or when a start fails.
export async function supervise(deps: SuperviseDeps): Promise<void> {
  for (;;) {
    const startedAt = deps.now();
    let code: number | null;
    try {
      code = await deps.start();
    } catch (error) {
      deps.log(
        `The companion could not start (${(error as Error).message}). Run it again.`,
      );
      return;
    }
    if (code === 0) return;
    deps.log(
      "The companion stopped unexpectedly. It starts again in a few seconds.",
    );
    await deps.sleep(Math.max(0, startedAt + RESTART_GAP_MS - deps.now()));
  }
}
