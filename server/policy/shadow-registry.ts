// The record of Cedar shadow events (core.ts). Small on purpose: the test
// preload imports it in every test process, UI DOM processes too, so it must
// not import cedar.ts or the WASM.

export type ShadowEventKind =
  // TS and Cedar gave different answers (allow, or the deciding rule).
  | "mismatch"
  // Cedar denied by a facts-invalid policy (code policy_facts_invalid).
  | "facts-invalid"
  // The WASM failed to load, or threw on a request.
  | "engine-error";

export interface ShadowEvent {
  kind: ShadowEventKind;
  action: string;
  // Ids and areas only: never message text.
  detail: string;
}

// Nothing takes the events in production (the log and the count are the
// record there), so the list keeps only the latest.
const KEPT = 1000;
const pending: ShadowEvent[] = [];
let total = 0;

// Records one event. It never throws.
export function recordShadowEvent(event: ShadowEvent): void {
  pending.push(event);
  if (pending.length > KEPT) pending.shift();
  total += 1;
}

// The events since the last take, and clears them.
export function takeShadowEvents(): ShadowEvent[] {
  return pending.splice(0);
}

// Events recorded since the process started.
export function shadowEventCount(): number {
  return total;
}
