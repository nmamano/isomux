// How long a call to an app's host (systemctl, the container's supervisor, a
// member's runner) may hold the office now. Each of them is synchronous, so a
// call that hangs holds the whole server.
//
// The limit: one end for all app calls of the boot, or of one later pass
// (app-boot-later.ts). A call gets the time that is left, and none is made after
// the end. It is open from start to end, also over awaits: a sandbox switch
// that a boot pass started goes on between them.
//
// Cut: the limit refused a call or ended it, the office's or a member's, so work
// is left.
//
// Closed: an office call hung inside a limit, or a question of the later pass had
// no answer, so systemd (or the container's supervisor) does not answer. Every
// office call is then refused at once, until the later pass has an answer. A
// member's host has its own breaker (member-app-host.ts) and is never closed
// here.

// What an office call that is not made says.
export const APP_CALL_REFUSED =
  "the server's app service does not answer now; try again in a minute";

export interface AppCallLimit {
  // This limit refused or ended a call: work is left.
  cut(): boolean;
  // The calls have their own limits again. Idempotent.
  end(): void;
}

// A call that had this long and did not end hangs. One that had less, at the
// end of a limit, can be only slow.
const HANGS_MS = 2_000;

let open: { ms: number; endsAt: number; cut: boolean } | null = null;
let closed = false;

// Replaces a limit that is still open.
export function openAppCallLimit(ms: number): AppCallLimit {
  const limit = { ms, endsAt: performance.now() + ms, cut: false };
  open = limit;
  return {
    cut: () => limit.cut,
    end: () => {
      if (open === limit) open = null;
    },
  };
}

const left = (most: number): number =>
  open
    ? Math.max(0, Math.min(most, Math.floor(open.endsAt - performance.now())))
    : most;

// The time an office call may take now, `most` at most. 0: make no call.
export function officeAppCallMs(most: number): number {
  const ms = closed ? 0 : left(most);
  if (ms === 0 && open) open.cut = true;
  return ms;
}

// The same for a call to a member's runner. Closed does not stop it.
export function memberAppCallMs(most: number): number {
  return left(most);
}

// A call to a member's runner had less than its own time, or none, and no answer.
// One that had its whole time is no cut: the runner's breaker holds the next
// calls, and the later pass does not wait for that member again and again.
export function memberAppCallCut(): void {
  if (open) open.cut = true;
}

// An office call did not end in `ms`. Under a limit, that is a cut, and it
// closes the office calls when the call had time enough. Without one, nothing
// changes.
export function officeAppCallTimedOut(ms = Infinity): void {
  if (!open) return;
  open.cut = true;
  if (ms >= Math.min(HANGS_MS, open.ms / 2)) closed = true;
}

// A question to the host had no answer.
export function closeOfficeAppCalls(): void {
  closed = true;
}

export function officeAppCallsClosed(): boolean {
  return closed;
}

// systemd answers again.
export function openOfficeAppCalls(): void {
  closed = false;
}

// No limit, and not closed.
export function _testResetAppCallLimit(): void {
  open = null;
  closed = false;
}
