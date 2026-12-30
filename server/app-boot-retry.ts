// The apps that failed because the machine had just booted (task f9b2ea68).
//
// systemd starts every enabled app at a boot of the machine. An app that needs
// the network at its start (a VPN address, a name server) can fail before the
// network works, five times in about ten seconds, and systemd gives up on it
// (APP_START_LIMIT_* in app-supervisor.ts). A user manager has no
// network-online.target to wait for, so the office asks again: soon after a
// boot of the machine it starts each failed app that should run, a few times.
// A broken command uses up those tries and rests in failed. An office that
// starts later in the machine's life leaves failed apps alone.

import type { AppRecord } from "../shared/types.ts";
import type { AppRuntime } from "./app-supervisor.ts";

// How long after a boot of the machine an office start still counts as part
// of that boot.
export const MACHINE_BOOT_WINDOW_MS = 10 * 60_000;
// When the tries run, from the start of the office. The last one is late
// because after a power cut the router boots too.
export const APP_RETRY_DELAYS_MS = [60_000, 3 * 60_000, 10 * 60_000];

export interface AppBootRetrySeams {
  // How long the machine runs.
  uptimeMs(): number;
  // Runs `run` once after `ms`. The answer cancels it.
  after(ms: number, run: () => void): () => void;
}

// One timer per try, or none when the machine did not just boot. The answer
// cancels the tries that are left.
export function startAppBootRetry(
  deps: AppBootRetrySeams & { retry(): void },
): () => void {
  if (deps.uptimeMs() >= MACHINE_BOOT_WINDOW_MS) return () => {};
  const cancels = APP_RETRY_DELAYS_MS.map((ms) =>
    deps.after(ms, () => {
      try {
        deps.retry();
      } catch (err) {
        console.error("[apps] the failed apps could not be retried:", err);
      }
    }),
  );
  return () => {
    for (const cancel of cancels) cancel();
  };
}

export interface FailedAppsDeps {
  list(): AppRecord[];
  // An app to leave alone now.
  skip(app: AppRecord): boolean;
  states(appNames: readonly string[]): Map<string, AppRuntime>;
}

// The apps that failed and should run. "failed" alone does not say that: an
// app that a member stopped can end in it too, and only the record knows.
export function failedAppsToRetry(deps: FailedAppsDeps): string[] {
  const wanted = deps
    .list()
    .filter(
      (app) =>
        app.shouldRun !== false &&
        app.archived !== true &&
        // A move took it down: putBackMovedApps knows whether it ran.
        app.ranBeforeMove === undefined &&
        !deps.skip(app),
    )
    .map((app) => app.name);
  const states = deps.states(wanted);
  return wanted.filter((name) => states.get(name)?.state === "failed");
}
