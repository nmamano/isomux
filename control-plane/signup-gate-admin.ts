// Stopping and starting new sign-ups. THE ONLY WRITERS OF `signup_gate`.
//
// Split from signup-gate.ts, which reads it, because the public web app must
// not be able to stop or start sign-ups. The boundary test forbids this module
// in the app's graph.
//
// LOCK ORDER: each writer locks the gate row first and appends its audit row
// after, because the audit sequence is a row lock too. A caller with its own
// transaction must not have appended an audit row before stopSignupsIn.

import {
  gateFrom,
  type SignupGate,
  type SignupGateRow,
} from "./signup-gate.ts";
import { recordTerminalOrdinarySession } from "./signup.ts";
import type { Store } from "./store.ts";
import { endCheckoutSession, type CheckoutEnd } from "./stripe/checkout.ts";
import type { StripeClient } from "./stripe/client.ts";
import type { StripeObjectReader } from "./stripe/reader.ts";

export interface SignupGateChange {
  /** False when the gate already had that state; the gate is then unchanged,
   * so "since" and "why" stay those of the first stop. */
  changed: boolean;
  gate: SignupGate;
}

/** Must run inside a transaction the caller owns. */
export async function stopSignupsIn(
  store: Store,
  args: { by: string; reason: string; instanceId?: string },
): Promise<SignupGateChange> {
  return changeGateIn(store, "stopped", args);
}

export async function startSignups(
  store: Store,
  args: { by: string; reason: string },
): Promise<SignupGateChange> {
  return store.tx(() => changeGateIn(store, "open", args));
}

async function changeGateIn(
  store: Store,
  to: SignupGate["state"],
  args: { by: string; reason: string; instanceId?: string },
): Promise<SignupGateChange> {
  if (!store.inTransaction())
    throw new Error("the sign-up gate must change inside a transaction");
  // The lock is a statement of its own. An UPDATE with the state in its WHERE
  // would skip a row that a start has changed and not committed yet, so a stop
  // that meets a start would be lost.
  const gate = gateFrom(
    await store.sqlGet<SignupGateRow>(
      "select * from signup_gate where id = 'current' for update",
    ),
  );
  if (gate.state === to) return { changed: false, gate };
  const next = gateFrom(
    await store.sqlGet<SignupGateRow>(
      "update signup_gate set state = $1, changed_at = $2, changed_by = $3, " +
        "reason = $4 where id = 'current' returning *",
      [to, store.now(), args.by, args.reason],
    ),
  );
  // The row keeps only the last change; the audit log keeps each one.
  await store.appendAudit({
    actor: args.by,
    instance_id: args.instanceId ?? null,
    action: to === "stopped" ? "stop_signups" : "start_signups",
    target: "signup_gate",
    outcome: "succeeded",
    detail: JSON.stringify({ reason: args.reason }),
  });
  return { changed: true, gate: next };
}

export interface EndedCheckouts {
  /** Office names whose payment page is over. */
  ended: string[];
  /** Paid before the page could end: the webhook or the poll applies it. */
  paid: string[];
  /** No proof that the page is closed; it can still be paid. */
  unknown: { officeName: string; reason: string }[];
}

/**
 * End every open payment page of a new office. A page that ended leaves its
 * reservation dead, so its name is free again.
 */
export async function endOpenCheckouts(
  store: Store,
  client: StripeClient,
  reader: StripeObjectReader,
): Promise<EndedCheckouts> {
  const open = await store.sqlAll<{
    id: string;
    name: string;
    checkout_session_id: string;
  }>(
    "select r.id, r.name, r.checkout_session_id from name_reservations r " +
      "where r.checkout_state = 'pending' and r.checkout_session_id is not null " +
      "and not exists (select 1 from subscriptions s where s.instance_id = r.instance_id) " +
      "order by r.created_at, r.name",
  );
  const result: EndedCheckouts = { ended: [], paid: [], unknown: [] };
  for (const { id, name, checkout_session_id: sessionId } of open) {
    let end: CheckoutEnd;
    try {
      end = await endCheckoutSession(client, reader, sessionId);
      if (end.kind === "over")
        await recordTerminalOrdinarySession(store, id, sessionId);
    } catch (err) {
      // One page that fails must not leave the others open.
      end = {
        kind: "unknown",
        reason: err instanceof Error ? err.message : String(err),
      };
    }
    if (end.kind === "over") result.ended.push(name);
    else if (end.kind === "complete") result.paid.push(name);
    else result.unknown.push({ officeName: name, reason: end.reason });
  }
  return result;
}
