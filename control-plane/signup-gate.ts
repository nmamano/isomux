// Whether new offices can sign up right now. A READ, and only a read.
//
// The writers live in signup-gate-admin.ts, which the public web app's module
// graph may not reach. A stop holds back new offices only: nothing about an
// existing office, its payment or its renewal reads this.

import type { Store } from "./store.ts";

export interface SignupGate {
  state: "open" | "stopped";
  /** Since when, by whom and why. Null until the first change. */
  changedAt: number | null;
  changedBy: string | null;
  reason: string | null;
}

export interface SignupGateRow {
  state: SignupGate["state"];
  changed_at: number | null;
  changed_by: string | null;
  reason: string | null;
}

/** The gate. Throws when its row is missing: that is never "open". */
export async function signupGate(store: Store): Promise<SignupGate> {
  return gateFrom(
    await store.sqlGet<SignupGateRow>(
      "select * from signup_gate where id = 'current'",
    ),
  );
}

export function gateFrom(row: SignupGateRow | null): SignupGate {
  if (!row) throw new Error("the signup_gate row is missing");
  return {
    state: row.state,
    changedAt: row.changed_at,
    changedBy: row.changed_by,
    reason: row.reason,
  };
}
