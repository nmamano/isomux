// One user of the mic at a time on the page: a dictation in one composer or
// ask card stops the one in another, which keeps its words. A call takes the
// mic for itself, and no dictation starts until it ends.

import { useSyncExternalStore } from "react";
import { resetBetweenTestFiles } from "./test-file-resets.ts";

let holder: { stop: () => void; held: boolean } | null = null;
const listeners = new Set<() => void>();

function setHolder(next: typeof holder): void {
  holder = next;
  for (const listener of listeners) listener();
}

// `stop` ends the claimer's use of the mic; pass the same function each time.
export function claimMic(
  stop: () => void,
  opts: { hold?: boolean } = {},
): void {
  if (holder && holder.stop !== stop) holder.stop();
  setHolder({ stop, held: opts.hold === true });
}

export function releaseMic(stop: () => void): void {
  if (holder?.stop === stop) setHolder(null);
}

export function micIsHeld(): boolean {
  return holder?.held === true;
}

export function useMicIsHeld(): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    micIsHeld,
    () => false,
  );
}

resetBetweenTestFiles(() => {
  holder = null;
  listeners.clear();
});
