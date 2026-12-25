// What a customer may do about their server administrator key, decided once.
//
// The office page (progress.ts) and the save (requests.ts) read this one
// answer, so the page never offers a key box the save would refuse. It is
// derived from rows and never stored: the subscription, the two key columns
// and the access window hold everything. The provisioner's half, which opens
// the install and warns an operator, is in customer-key.ts.

export { CUSTOMER_KEY_ATTENTION_SOURCE } from "./customer-key-sql.ts";
import { PROVISIONING_STATUSES } from "./provisioning-start.ts";
import {
  ACTIVE_STATUSES,
  type InstanceRow,
  type OperationRow,
} from "./store.ts";

/**
 *   none      - nothing to save: unpaid, ended, or an office from before this
 *               step whose window is closed.
 *   needed    - paid, no key yet, and the window is open.
 *   installing - a key is saved and is not on the server yet.
 *   installed - the key is on the server and the cleanup timer knows it.
 *   missed    - the window closed with no installed key, and the office never
 *               had an owner invite: nobody can open it.
 */
export type ServerKeyState =
  "none" | "needed" | "installing" | "installed" | "missed";

export interface ServerKeyView {
  state: ServerKeyState;
  /** The end of the access window, while a key is `needed`. */
  deadline: number | null;
}

/** Whether a subscription in this status pays for an office that may still get
 * its key. A past-due one does not: the step comes back with the payment. */
export function paysForKey(status: string | null | undefined): boolean {
  return !!status && PROVISIONING_STATUSES.includes(status);
}

const ACTS_ON_BOX: readonly string[] = ["provisioning", "live"];

/** The key's state, from rows the caller loaded. `subscription` is the status
 * of the office's current subscription, or null when nobody ever paid. */
export function serverKeyFor(
  instance: InstanceRow,
  operations: readonly OperationRow[],
  subscription: string | null,
  now: number,
): ServerKeyView {
  const is = (state: ServerKeyState): ServerKeyView => ({
    state,
    deadline: null,
  });
  if (instance.customer_ssh_key_fingerprint !== null) return is("installed");
  const ceiling = instance.access_window_expires_at;
  if (
    !ACTS_ON_BOX.includes(instance.service_state) ||
    ceiling === null ||
    subscription === null
  )
    return is("none");
  const ended = operations.some(
    (op) =>
      op.kind === "revoke_access" &&
      (op.status === "succeeded" || ACTIVE_STATUSES.includes(op.status)),
  );
  if (ended) return is("none");
  const paid = paysForKey(subscription);
  if (now < ceiling) {
    // A saved key is installed whatever the subscription does next.
    if (instance.customer_ssh_key !== null) return is("installing");
    return paid ? { state: "needed", deadline: ceiling } : is("none");
  }
  const invited = operations.some(
    (op) => op.kind === "mint_invite" && op.status === "succeeded",
  );
  return paid && !invited ? is("missed") : is("none");
}
