// The draw leases of one grant (browser-extension-bridge.ts). Chrome on
// Windows draws a background tab about once a second, so an agent's work on
// a tab that is not the active tab of the Agents window would crawl (task
// 9db104c5). A 16 px screencast makes Chrome draw the page. A page session
// (the tab or a popup) has one screencast: a second start restarts it and
// one stop ends it, so the client commands on the page and its frames share
// one lease, from the first send until LIFT_LINGER_MS after the last answer.

export const LIFT_LINGER_MS = 1_000;

export type ScreencastMethod = "Page.startScreencast" | "Page.stopScreencast";

type Lease = {
  // Client commands on the page that Chrome has not settled.
  pending: number;
  // The debugger epoch when its start went out; after a reattach it is off.
  on?: number;
  cancelLinger?: () => void;
};

export class PageDraws {
  private leases = new Map<string, Lease>();
  constructor(
    private clock: {
      schedule(callback: () => void, delayMs: number): () => void;
    },
  ) {}

  // A command on page key that Chrome settles at settled. epoch counts the
  // debugger reattaches; send says whether the command went out.
  hold(
    key: string,
    settled: Promise<void>,
    epoch: () => number,
    send: (method: ScreencastMethod) => boolean,
  ): void {
    let lease = this.leases.get(key);
    if (!lease) this.leases.set(key, (lease = { pending: 0 }));
    const held = lease;
    held.pending++;
    held.cancelLinger?.();
    held.cancelLinger = undefined;
    // Also inside a hold: a reattach ended the screencast.
    if (held.on !== epoch() && send("Page.startScreencast")) held.on = epoch();
    void settled.then(() => {
      // A closed page or a released grant dropped the lease.
      if (this.leases.get(key) !== held || --held.pending > 0) return;
      held.cancelLinger = this.clock.schedule(() => {
        if (this.leases.get(key) !== held || held.pending > 0) return;
        this.leases.delete(key);
        if (held.on === epoch()) send("Page.stopScreencast");
      }, LIFT_LINGER_MS);
    });
  }

  // The page closed, and its screencast with it.
  drop(key: string): void {
    this.leases.get(key)?.cancelLinger?.();
    this.leases.delete(key);
  }

  clear(): void {
    for (const key of [...this.leases.keys()]) this.drop(key);
  }
}
