// How the companion stops agent use (main.ts): Stop agent use, Unpair, a
// signal, a refused credential, a fatal error and the end of an update all
// go through one shutdown, and `--unpair` from the command line.
// The steps are injected, so the order and the join rules are tested here
// (formal/companion: F7, F8, F6).
// A step that fails is logged and stops no later one: an error that left the
// shutdown would end the process non-zero, and the watchdog or launchd would
// start the companion again after the member stopped it.

export const OFFICE_KEEPS_COMPUTER =
  "This computer is unpaired, but the office did not answer. Unpair it in Integrations too.";

// Unpair could not remove the saved credential, and the office still takes it.
export const STILL_PAIRED =
  "This computer is still paired: the companion could not delete its saved pairing. Unpair it in Integrations.";

type Log = (line: string) => void;

// A log that fails stops nothing either.
const guarded =
  (steps: { log(line: string): void }): Log =>
  (line) => {
    try {
      steps.log(line);
    } catch {
      // nowhere left to say it
    }
  };

// Runs one step: its result, or undefined after an error, which is logged. A
// synchronous step runs, and fails, inside the call.
function attempt<T>(
  log: Log,
  what: string,
  step: () => Promise<T>,
): Promise<T | undefined>;
function attempt<T>(log: Log, what: string, step: () => T): T | undefined;
function attempt(log: Log, what: string, step: () => unknown): unknown {
  const failed = (error: unknown) => {
    log(
      `Could not ${what}: ${error instanceof Error ? error.message : String(error)}`,
    );
    return undefined;
  };
  try {
    const result = step();
    return result instanceof Promise ? result.catch(failed) : result;
  } catch (error) {
    return failed(error);
  }
}

export interface ShutdownSteps {
  // Asks the office to forget this computer: true when it answered. Never
  // rejects (no connection is false).
  unpairOffice(): Promise<boolean>;
  closeOffice(): void;
  // Errors are logged; never rejects.
  stopDriver(): Promise<void>;
  // Resolves when the icon is gone and the picks its helper printed are
  // handled (tray.ts close).
  closeTray(): Promise<void>;
  // runner.killAll: the prompt, dialogs and the log window.
  closeWindows(): void;
  // GrantStore.close: a prompt answered from now on writes no grant.
  closeGrants(): void;
  // True when the saved credential is gone.
  uninstall(): Promise<boolean>;
  removeLock(): void;
  say(text: string): Promise<void>;
  log(line: string): void;
  // process.exit(0).
  exit(): void;
}

export interface ShutdownAfter {
  unpair?: boolean;
  // First ask the office to forget this computer (the menu's Unpair).
  tellOffice?: boolean;
  message?: string;
  // The update's hand-over: the lock stays for the new version.
  keepLock?: boolean;
}

export interface Shutdown {
  shutdown(after?: ShutdownAfter): Promise<never>;
  // True once a shutdown began.
  started(): boolean;
}

// One shutdown per process. A second call joins the one under way instead
// of being dropped: an Unpair (or the refused path) still unpairs, since the
// shutdown reads the unpair flag only after the icon is gone, so a pick the
// closing icon delivers counts too. Every other join (Stop, a signal, a fatal
// error, the update's exit) adds nothing: the first shutdown keeps its lock
// rule and its message.
// What an Unpair came to is logged and said once uninstall() ended. When the
// office forgot the computer (it answered, or it refused the credential),
// nothing is left to do, also with a credential that could not be deleted:
// the office refuses it. Otherwise (no answer, or a Stop closed the socket
// before the Unpair joined) the member must unpair in Integrations, and
// STILL_PAIRED says that the credential stayed. It replaces the message of a
// fatal error; OFFICE_KEEPS_COMPUTER does not.
// It always exits 0: each of these stops is the member's choice or is told
// to the member, and the Mac LaunchAgent (KeepAlive, SuccessfulExit false)
// starts the companion again only after a non-zero exit or a crash.
export function createShutdown(steps: ShutdownSteps): Shutdown {
  let stopping: Promise<never> | undefined;
  let unpair = false;
  let tellsOffice = false;
  let message: string | undefined;
  let officeForgot = false;
  const log = guarded(steps);

  const join = (after: ShutdownAfter) => {
    if (!after.unpair) return;
    unpair = true;
    if (after.tellOffice) return;
    officeForgot = true;
    if (!tellsOffice) message ??= after.message;
  };

  const run = async (keepLock: boolean): Promise<never> => {
    if (
      tellsOffice &&
      (await attempt(log, "unpair in the office", () => steps.unpairOffice()))
    )
      officeForgot = true;
    // No more calls from the office, no driver (on the Mac its daemon too,
    // which is not this process's child), then the icon goes (a killed
    // helper leaves a ghost icon) with the picks its helper printed.
    attempt(log, "close the connection", () => steps.closeOffice());
    await attempt(log, "stop Cua Driver", () => steps.stopDriver());
    await attempt(log, "close the icon", () => steps.closeTray());
    attempt(log, "close the windows", () => steps.closeWindows());
    if (unpair) {
      const forgot = await attempt(log, "unpair", () => steps.uninstall());
      if (!officeForgot) {
        const outcome = forgot ? OFFICE_KEEPS_COMPUTER : STILL_PAIRED;
        log(outcome);
        message = forgot ? (message ?? outcome) : outcome;
      }
    }
    if (!keepLock) attempt(log, "free the lock", () => steps.removeLock());
    const text = message;
    if (text) await attempt(log, "show a message", () => steps.say(text));
    steps.exit();
    // process.exit does not return.
    return new Promise<never>(() => {});
  };

  return {
    shutdown(after = {}) {
      if (stopping) {
        join(after);
        return stopping;
      }
      // Before any await: a prompt answered from now on writes no grant.
      attempt(log, "stop new app permissions", () => steps.closeGrants());
      unpair = after.unpair === true;
      tellsOffice = after.tellOffice === true;
      // An unpair that need not tell the office: it refused the credential.
      officeForgot = unpair && !tellsOffice;
      message = after.message;
      stopping = run(after.keepLock === true);
      return stopping;
    },
    started: () => stopping !== undefined,
  };
}

// Unpair's two file steps (the menu's Unpair, `--unpair`, a refused
// credential): the grants first, then the credential, so a crash between
// them leaves a paired computer with no grants, never an unpaired one with
// its old grants (formal/companion F5). A failed clear still removes the
// credential: the unpair wins, and the next pairing clears grants.json
// (main.ts). True when the credential is gone. Never throws: the refused path
// runs it in the socket's handler.
export function forgetPairing(steps: {
  clearGrants(): void;
  removeCredential(): void;
  log(line: string): void;
}): boolean {
  const log = guarded(steps);
  let gone = false;
  attempt(log, "clear the app permissions", () => steps.clearGrants());
  attempt(log, "delete the saved pairing", () => {
    steps.removeCredential();
    gone = true;
  });
  return gone;
}

export interface UnpairCommandSteps {
  platform: NodeJS.Platform;
  // lock.ts takeLock in the companion's folder: false while a companion runs.
  takeLock(): Promise<boolean>;
  // Mac: stops the driver daemon of this companion. Errors are logged.
  stopDriver(): Promise<void>;
  // True when the saved credential is gone.
  uninstall(): Promise<boolean>;
  removeLock(): void;
  say(text: string): Promise<void>;
  log(line: string): void;
}

// `isomux-companion --unpair`. It takes the lock first: a companion that
// runs keeps its credential, connection and grants in memory, so only its
// own menu can unpair it. An error of takeLock goes on to the caller, with
// nothing removed: a companion may run.
export async function unpairCommand(steps: UnpairCommandSteps): Promise<void> {
  if (!(await steps.takeLock())) {
    await steps.say(
      steps.platform === "win32"
        ? "The Isomux companion is running. To unpair this computer, select its icon in the notification area, then Unpair this computer."
        : steps.platform === "darwin"
          ? "The Isomux companion is running. To unpair this computer, select its icon in the menu bar, then Unpair this computer."
          : "The Isomux companion is running. Stop it, then run --unpair again.",
    );
    return;
  }
  const log = guarded(steps);
  // A Cua Driver daemon of this companion may still run (Mac).
  if (steps.platform === "darwin")
    await attempt(log, "stop Cua Driver", () => steps.stopDriver());
  const forgot = await attempt(log, "unpair", () => steps.uninstall());
  attempt(log, "free the lock", () => steps.removeLock());
  await attempt(log, "show a message", () =>
    steps.say(
      forgot
        ? "This computer is unpaired. Agents can no longer use it."
        : STILL_PAIRED,
    ),
  );
}
