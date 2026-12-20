// Windows: the companion's watchdog (task 6d811e71). A double-click and an
// update's Start-Process start the exe with no flag, the Run entry with
// SIGN_IN_FLAG, the scheduled task (platform.ts) with RESTART_FLAG; that
// process starts the companion as its child (SUPERVISED_FLAG, plus its own
// flag) and starts it again when it dies with a non-zero exit (an uncaught
// error, a kill). Every stop the companion makes on purpose exits 0, and
// then the watchdog exits too: the rule of the Mac LaunchAgent (KeepAlive,
// SuccessfulExit false). When the watchdog goes with its child (a kill of
// both), the scheduled task starts it again (task d6bc1f48).

import { isBun, RESTART_FLAG, SIGN_IN_FLAG } from "./platform";

export { RESTART_FLAG, SIGN_IN_FLAG };

// The child's flag: it runs the companion itself.
export const SUPERVISED_FLAG = "--supervised";

// The flags of a start that is not the member's own (platform.ts): their
// companion stays quiet when another one runs.
const isQuietFlag = (arg: string) =>
  arg === SIGN_IN_FLAG || arg === RESTART_FLAG;

// The arguments the watchdog started with argv gives its child.
export function childArgs(argv: string[]): string[] {
  return [SUPERVISED_FLAG, ...argv.slice(2).filter(isQuietFlag)];
}

// True when this start is not the member's own (SIGN_IN_FLAG or
// RESTART_FLAG): with the lock held it exits 0 and shows nothing.
export function quietStart(argv: string[]): boolean {
  return argv.slice(2).some(isQuietFlag);
}

// The words for a child's exit code in the restart line: decimal, or hex
// for an NTSTATUS (negative or unsigned); a null code is an end by signal.
export function exitCodeText(code: number | null): string {
  if (code === null) return "ended by a signal";
  const unsigned = code >>> 0;
  return unsigned >= 0x80000000
    ? `exit code 0x${unsigned.toString(16).toUpperCase().padStart(8, "0")}`
    : `exit code ${unsigned}`;
}

// A start at most this often, as launchd's default ThrottleInterval: a crash
// at every start does not spin.
export const RESTART_GAP_MS = 10_000;

// True when this process is the watchdog: on Windows, a compiled companion
// (not bun itself) started with no flag, or with only SIGN_IN_FLAG or
// RESTART_FLAG.
export function superviseMode(run: {
  platform: NodeJS.Platform;
  argv: string[];
  execPath: string;
}): boolean {
  // A compiled program's argv: ["bun", "<bunfs path>", ...args].
  const args = run.argv.slice(2);
  return (
    run.platform === "win32" &&
    !isBun(run.execPath) &&
    (args.length === 0 || (args.length === 1 && isQuietFlag(args[0] ?? "")))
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
      `The companion stopped unexpectedly (${exitCodeText(code)}). It starts again in a few seconds.`,
    );
    await deps.sleep(Math.max(0, startedAt + RESTART_GAP_MS - deps.now()));
  }
}
