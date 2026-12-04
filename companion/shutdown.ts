// How the companion stops agent use (main.ts): Stop agent use, Unpair, a
// signal, a refused credential, a fatal error and the end of an update all
// go through one shutdown, and `--unpair` from the command line.
// The steps are injected, so the order and the join rules are tested here
// (formal/companion: F7, F8, F6).

export const OFFICE_KEEPS_COMPUTER =
  "This computer is unpaired, but the office did not answer. Unpair it in Integrations too.";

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
  uninstall(): Promise<void>;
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
// closing icon delivers counts too. A joined Unpair that the shutdown does
// not tell the office (a Stop closed the socket first) tells the member to
// unpair in Integrations too. Every other join (Stop, a signal, a fatal
// error, the update's exit) adds nothing: the first shutdown keeps its lock
// rule and its message. A joined Unpair on a shutdown that already has a
// message (a fatal error) keeps that message; the log has the other.
// It always exits 0: each of these stops is the member's choice or is told
// to the member, and the Mac LaunchAgent (KeepAlive, SuccessfulExit false)
// starts the companion again only after a non-zero exit or a crash.
export function createShutdown(steps: ShutdownSteps): Shutdown {
  let stopping: Promise<never> | undefined;
  let unpair = false;
  let tellsOffice = false;
  let message: string | undefined;

  const join = (after: ShutdownAfter) => {
    if (!after.unpair) return;
    if (!unpair && !tellsOffice) {
      if (after.tellOffice) {
        steps.log(OFFICE_KEEPS_COMPUTER);
        message ??= OFFICE_KEEPS_COMPUTER;
      } else message ??= after.message;
    }
    unpair = true;
  };

  const run = async (keepLock: boolean): Promise<never> => {
    if (tellsOffice && !(await steps.unpairOffice())) {
      steps.log(OFFICE_KEEPS_COMPUTER);
      message ??= OFFICE_KEEPS_COMPUTER;
    }
    // No more calls from the office, no driver (on the Mac its daemon too,
    // which is not this process's child), then the icon goes (a killed
    // helper leaves a ghost icon) with the picks its helper printed.
    steps.closeOffice();
    await steps.stopDriver();
    await steps.closeTray();
    steps.closeWindows();
    if (unpair) await steps.uninstall();
    if (!keepLock) steps.removeLock();
    if (message) await steps.say(message);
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
      steps.closeGrants();
      unpair = after.unpair === true;
      tellsOffice = after.tellOffice === true;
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
// (main.ts).
export function forgetPairing(steps: {
  clearGrants(): void;
  removeCredential(): void;
}): void {
  try {
    steps.clearGrants();
  } finally {
    steps.removeCredential();
  }
}

export interface UnpairCommandSteps {
  platform: NodeJS.Platform;
  // lock.ts takeLock in the companion's folder: false while a companion runs.
  takeLock(): Promise<boolean>;
  // Mac: stops the driver daemon of this companion. Errors are logged.
  stopDriver(): Promise<void>;
  uninstall(): Promise<void>;
  removeLock(): void;
  say(text: string): Promise<void>;
}

// `isomux-companion --unpair`. It takes the lock first: a companion that
// runs keeps its credential, connection and grants in memory, so only its
// own menu can unpair it.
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
  // A Cua Driver daemon of this companion may still run (Mac).
  if (steps.platform === "darwin") await steps.stopDriver();
  await steps.uninstall();
  steps.removeLock();
  await steps.say("This computer is unpaired. Agents can no longer use it.");
}
