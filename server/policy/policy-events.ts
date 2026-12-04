// The record of policy core failures (core.ts). Small on purpose: the test
// preload imports it in every test process, UI DOM processes too, so it must
// not import cedar.ts or the WASM.

export type PolicyEventKind =
  // Cedar denied by a facts-invalid policy (code policy_facts_invalid).
  | "facts-invalid"
  // The WASM or the rules failed to load, Cedar threw on a request, or a
  // rule errored (code policy_engine_error).
  | "engine-error"
  // A family in shadow: the Cedar answer differs from the TS rule's
  // (server/policy/route-guard.ts).
  | "mismatch";

export interface PolicyEvent {
  kind: PolicyEventKind;
  action: string;
  // Ids and areas only: never message text.
  detail: string;
}

// Nothing takes the events in production (the log and the count are the
// record there), so the list keeps only the latest.
const KEPT = 1000;
const pending: PolicyEvent[] = [];
let total = 0;

// Records one event. It never throws.
export function recordPolicyEvent(event: PolicyEvent): void {
  pending.push(event);
  if (pending.length > KEPT) pending.shift();
  total += 1;
}

// The events since the last take, and clears them.
export function takePolicyEvents(): PolicyEvent[] {
  return pending.splice(0);
}

// Events recorded since the process started.
export function policyEventCount(): number {
  return total;
}
