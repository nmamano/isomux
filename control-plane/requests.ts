// The four things a customer may ask us to do, and nothing else.
//
// This is the whole verb surface the web app has over the control plane. It
// exists so that the app can ask for work without being able to NAME work: no
// page holds an operation kind, an enqueue, a fence or a store, and adding a
// fourth thing a customer can do is an edit to this file rather than a side
// effect of writing a route. The web-boundary test asserts both halves of that.
//
// Two rules every function here follows, both learned in slice 2:
//
//   EVERY PRECONDITION IS RE-READ INSIDE THE TRANSACTION THAT WRITES. A check
//   in front of a transaction is a check two callers can both pass.
//
//   THE UNIQUE INDEX IS THE ARBITER, not the precondition. The one-active-per
//   (instance, kind) index is what actually stops a second mint or a second
//   reboot, and a constraint failure here is translated into the same refusal
//   the pre-check would have given - so deleting the pre-check changes the
//   message's provenance, never the outcome.

import { accessForInstance, windowIsOpen, type AccessView } from "./access.ts";
import { paysForKey, serverKeyFor } from "./customer-key-state.ts";
import { customerKeyFingerprint, validateCustomerSshKey } from "./key-lines.ts";
import {
  cancellationStateFrom,
  isEndedByStripe,
  restartAllowedIn,
} from "./lifecycle.ts";
import {
  deadlinesFor,
  newOperationId,
  type OperationKind,
} from "./operations.ts";
import { instanceOwnedBy } from "./signup.ts";
import { ACTIVE_STATUSES, isUniqueViolation, type Store } from "./store.ts";
import { currentSubscriptionForInstance } from "./reinstatement.ts";

/** The kinds a customer may open. Listed, so this file cannot become a general
 * enqueue by someone passing a different string. */
const CUSTOMER_KINDS: OperationKind[] = [
  "mint_invite",
  "revoke_access",
  "reboot",
];

export type RefusalCode =
  | "not_yours"
  | "no_box"
  | "window_not_started"
  | "window_gone"
  | "window_unknown"
  | "not_live"
  | "mint_in_progress"
  | "revocation_in_progress"
  | "already_revoked"
  | "restart_in_progress"
  | "cancellation_suspended"
  | "payment_suspended"
  | "key_not_installed"
  | "key_not_paid"
  | "key_invalid"
  | "key_already_saved"
  | "key_window_closed";

/**
 * What the customer reads. Functional copy; the provisioning actor is "Hosted
 * Isomux Provisioning" wherever an actor is named. The office page words each
 * code from its catalogs (`refusals.request<Code>` in web/lib/i18n), and reads
 * this English only for a code they lack.
 *
 * `window_gone` says what it says because it is the end of the road: minting
 * needs a key on the box, and after the window closes there is not one. Telling
 * someone to try again later would be false comfort.
 */
export const REFUSAL_WORDS: Record<RefusalCode, string> = {
  not_yours: "We could not find that office.",
  no_box: "Your server has not been ordered yet.",
  window_not_started:
    "Hosted Isomux Provisioning does not have a key to your server yet, so it cannot create an invite.",
  window_gone:
    "Hosted Isomux Provisioning no longer has a key to your server, so it cannot create a new invite. Contact support if you cannot get in.",
  window_unknown:
    "Hosted Isomux Provisioning cannot confirm whether it still has a key to your server, so it will not create an invite. This office is already with a person.",
  not_live: "Your office is not serving yet.",
  mint_in_progress:
    "An invite is already being prepared. Try again in a moment.",
  revocation_in_progress: "We are already removing our access.",
  already_revoked: "Hosted Isomux Provisioning has already removed its access.",
  restart_in_progress: "A restart is already running.",
  cancellation_suspended:
    "This office cannot be restarted. Your office dashboard shows the options available now.",
  payment_suspended:
    "This office is powered off because a payment failed. To power it back on, update your card and pay the open invoice under Your plan, or contact support.",
  key_not_installed:
    "Save your server administrator key on your office's page first. This works as soon as the key is on your server.",
  key_not_paid: "Complete the payment for this office first.",
  key_invalid: "That is not a valid SSH public key.",
  key_already_saved:
    "This office already has a server administrator key. Only the private key from the first save works.",
  key_window_closed:
    "Hosted Isomux Provisioning no longer has access to your server, so it cannot add a key. Contact support.",
};

export type RequestOutcome =
  | { ok: true; operationId: string; alreadyOpen: boolean }
  | { ok: false; code: RefusalCode; reason: string };

function refuse(code: RefusalCode): RequestOutcome {
  return { ok: false, code, reason: REFUSAL_WORDS[code] };
}

/** Map a closed window onto the sentence that says WHY it is closed. Four
 * states, four answers: a single "cannot mint" would cover a box that does not
 * exist yet and a handoff that is complete with the same words. */
function windowRefusal(access: AccessView): RefusalCode {
  switch (access.state) {
    case "not_started":
      return "window_not_started";
    case "gone":
      return "window_gone";
    default:
      return "window_unknown";
  }
}

/**
 * Open one customer-requested operation.
 *
 * `via: "dashboard"` is the stamp everything downstream keys on: the mint
 * handler delivers to the in-memory hold instead of the operator's reporter,
 * and the projection describes a revocation as the customer's confirmation only
 * when it carries this. It is a status word, not material.
 *
 * Must run inside the caller's transaction.
 */
async function openCustomerOperation(
  store: Store,
  instanceId: string,
  kind: OperationKind,
  now: number,
): Promise<string> {
  if (!CUSTOMER_KINDS.includes(kind)) {
    throw new Error(`a customer may not open a ${kind} operation`);
  }
  const d = deadlinesFor(kind);
  const id = newOperationId(kind, await store.nextSeq("audit"));
  // RECOVERABLE: the one-active partial index refusing this insert is not a
  // fault, it is the answer to two simultaneous clicks, and all three callers
  // turn it into a customer-facing "already in progress". Without the savepoint
  // that refusal would abort the whole transaction, and the caller's own
  // `return refuse(...)` would then be a transaction that silently rolled back
  // instead of the sentence it looks like.
  await store.recoverable(() =>
    store.enqueue({
      id,
      instance_id: instanceId,
      kind,
      inactivity_deadline_at: now + d.inactivityMs,
      absolute_deadline_at: now + d.absoluteMs,
      evidence: { via: "dashboard" },
    }),
  );
  return id;
}

async function audit(
  store: Store,
  accountId: string,
  instanceId: string,
  action: string,
  outcome: string,
  detail: string,
): Promise<void> {
  await store.appendAudit({
    actor: `account:${accountId}`,
    instance_id: instanceId,
    action,
    target: instanceId,
    outcome,
    detail,
  });
}

/** The fingerprint is written once the key is on the box (handlers.ts). */
async function keyIsInstalled(
  store: Store,
  instanceId: string,
): Promise<boolean> {
  const instance = await store.getInstance(instanceId);
  return !!instance && instance.customer_ssh_key_fingerprint !== null;
}

export interface CustomerRequest {
  accountId: string;
  instanceId: string;
}

/**
 * Ask for an owner invite.
 *
 * The URL is not produced here and never passes through this file: this opens
 * the operation, the leased tick mints, and the browser collects the result
 * from the provisioner's memory. What this decides is whether a mint may happen
 * at all.
 */
export async function requestInvite(
  store: Store,
  req: CustomerRequest,
): Promise<RequestOutcome> {
  return store.tx(async () => {
    if (!(await instanceOwnedBy(store, req.accountId, req.instanceId))) {
      return refuse("not_yours");
    }
    const access = await accessForInstance(store, req.instanceId);
    if (!access) return refuse("not_yours");
    if (!windowIsOpen(access)) {
      const code = windowRefusal(access);
      await audit(
        store,
        req.accountId,
        req.instanceId,
        "request_invite",
        "failed",
        code,
      );
      return refuse(code);
    }
    // After the handoff nobody can add a key, so the way in waits for it.
    if (!(await keyIsInstalled(store, req.instanceId))) {
      await audit(
        store,
        req.accountId,
        req.instanceId,
        "request_invite",
        "failed",
        "key_not_installed",
      );
      return refuse("key_not_installed");
    }
    const active = await store.activeOperation(req.instanceId, "mint_invite");
    if (active) return refuse("mint_in_progress");
    let id: string;
    try {
      id = await openCustomerOperation(
        store,
        req.instanceId,
        "mint_invite",
        store.now(),
      );
    } catch (err) {
      // The INDEX refused it, which is the same fact the pre-check reports and
      // the one that actually holds under two simultaneous clicks.
      if (isUniqueViolation(err)) return refuse("mint_in_progress");
      throw err;
    }
    await audit(
      store,
      req.accountId,
      req.instanceId,
      "request_invite",
      "started",
      id,
    );
    return { ok: true, operationId: id, alreadyOpen: false };
  });
}

/**
 * "Remove Hosted Isomux Provisioning access" - the customer confirming they are in.
 *
 * This is the confirmation the design's ruling 7 is about: an observable act,
 * rather than a clock. The seven-day ceiling stays underneath it as the fail-safe
 * for customers who never click.
 *
 * Refusing while the office is not yet live mirrors the operator path, which
 * will not revoke access to a box it never proved was serving: a customer who
 * cannot reach their office yet is not a customer who is safely in.
 */
export async function confirmHandoff(
  store: Store,
  req: CustomerRequest,
): Promise<RequestOutcome> {
  return store.tx(async () => {
    if (!(await instanceOwnedBy(store, req.accountId, req.instanceId))) {
      return refuse("not_yours");
    }
    const access = await accessForInstance(store, req.instanceId);
    if (!access) return refuse("not_yours");
    if (access.state === "gone") return refuse("already_revoked");
    if (access.state === "not_started") return refuse("no_box");

    const operations = await store.operationsFor(req.instanceId);
    const live = operations.some(
      (op) => op.kind === "verify_https" && op.status === "succeeded",
    );
    if (!live) return refuse("not_live");

    const active = operations.find(
      (op) =>
        op.kind === "revoke_access" && ACTIVE_STATUSES.includes(op.status),
    );
    if (active) {
      // Clicking twice is not an error. The attempt is still recorded, because
      // an anxious customer pressing it again is real history.
      await audit(
        store,
        req.accountId,
        req.instanceId,
        "confirm_handoff",
        "succeeded",
        `already open: ${active.id}`,
      );
      return { ok: true, operationId: active.id, alreadyOpen: true };
    }
    if (!(await keyIsInstalled(store, req.instanceId))) {
      await audit(
        store,
        req.accountId,
        req.instanceId,
        "confirm_handoff",
        "failed",
        "key_not_installed",
      );
      return refuse("key_not_installed");
    }
    let id: string;
    try {
      id = await openCustomerOperation(
        store,
        req.instanceId,
        "revoke_access",
        store.now(),
      );
    } catch (err) {
      if (isUniqueViolation(err)) return refuse("revocation_in_progress");
      throw err;
    }
    await audit(
      store,
      req.accountId,
      req.instanceId,
      "confirm_handoff",
      "started",
      id,
    );
    return { ok: true, operationId: id, alreadyOpen: false };
  });
}

/**
 * Restart the server.
 *
 * Available before AND after handoff, deliberately: once our key is gone this
 * is the only lever the customer has left, and it is the whole reason the
 * design keeps a provider-level reboot in the MVP.
 */
export async function requestRestart(
  store: Store,
  req: CustomerRequest,
): Promise<RequestOutcome> {
  return store.tx(async () => {
    if (!(await instanceOwnedBy(store, req.accountId, req.instanceId))) {
      return refuse("not_yours");
    }
    const asset = await store.assetForInstance(req.instanceId);
    if (!asset || !asset.provider_id) return refuse("no_box");
    const cancelled = await currentSubscriptionForInstance(
      store,
      req.instanceId,
    );
    const cancellation = cancellationStateFrom(
      cancelled
        ? {
            id: cancelled.id,
            endedAt: cancelled.ended_at,
            cancellationReason: cancelled.cancellation_reason,
            cancellationPolicy: cancelled.cancellation_policy,
          }
        : null,
      await store.operationsFor(req.instanceId),
      asset,
      store.now(),
    );
    if (cancellation && !restartAllowedIn(cancellation.timeline.phase)) {
      return refuse("cancellation_suspended");
    }
    // A suspended office whose subscription Stripe ended (a dispute, a
    // failed-payment cancel) has no invoice to pay: the office page offers a
    // restart of the subscription instead.
    const instance = await store.getInstance(req.instanceId);
    if (
      instance?.service_state === "suspended" &&
      cancelled &&
      isEndedByStripe({
        status: cancelled.status,
        endedAt: cancelled.ended_at,
        cancellationReason: cancelled.cancellation_reason,
      })
    ) {
      return refuse("cancellation_suspended");
    }
    // Past the cancellation fence, a suspended office is a dunning suspension;
    // requestResume is the way out.
    if (instance?.service_state === "suspended") {
      return refuse("payment_suspended");
    }
    const active = await store.activeOperation(req.instanceId, "reboot");
    if (active) return refuse("restart_in_progress");
    let id: string;
    try {
      id = await openCustomerOperation(
        store,
        req.instanceId,
        "reboot",
        store.now(),
      );
    } catch (err) {
      if (isUniqueViolation(err)) return refuse("restart_in_progress");
      throw err;
    }
    await audit(
      store,
      req.accountId,
      req.instanceId,
      "request_restart",
      "started",
      id,
    );
    return { ok: true, operationId: id, alreadyOpen: false };
  });
}

export interface CustomerKeyRequest extends CustomerRequest {
  /** One OpenSSH public key line. The private half never leaves the browser. */
  publicKey: string;
}

/** `alreadySaved` when this same key was saved before: a lost answer. */
export type SaveKeyOutcome =
  | { ok: true; alreadySaved: boolean }
  | { ok: false; code: RefusalCode; reason: string };

/**
 * Save the office's server administrator key: one key, once. The first key the
 * customer confirms counts, so a stolen dashboard sign-in cannot swap it.
 *
 * It writes the key and opens nothing. The provisioner puts the key on the
 * server when there is one (customer-key.ts).
 */
export async function saveCustomerKey(
  store: Store,
  req: CustomerKeyRequest,
): Promise<SaveKeyOutcome> {
  const refuseKey = (code: RefusalCode): SaveKeyOutcome => ({
    ok: false,
    code,
    reason: REFUSAL_WORDS[code],
  });
  return store.tx(async () => {
    if (!(await instanceOwnedBy(store, req.accountId, req.instanceId))) {
      return refuseKey("not_yours");
    }
    const key = validateCustomerSshKey(req.publicKey);
    if (!key.ok) return refuseKey("key_invalid");
    const fingerprint = customerKeyFingerprint(key.blob);
    // Locked, so two pages that send two keys decide one after the other.
    await store.sqlGet("select id from instances where id = $1 for update", [
      req.instanceId,
    ]);
    const instance = await store.getInstance(req.instanceId);
    if (!instance) return refuseKey("not_yours");
    // The same key again is a lost answer, whatever happened since. After the
    // handoff only the fingerprint is left of it.
    if (
      instance.customer_ssh_key === key.normalized ||
      instance.customer_ssh_key_fingerprint === fingerprint
    ) {
      return { ok: true, alreadySaved: true };
    }
    const subscription = await currentSubscriptionForInstance(
      store,
      req.instanceId,
    );
    const { state } = serverKeyFor(
      instance,
      await store.operationsFor(req.instanceId),
      subscription?.status ?? null,
      store.now(),
    );
    if (state !== "needed") {
      const code: RefusalCode =
        state === "installing" || state === "installed"
          ? "key_already_saved"
          : state === "none" && !paysForKey(subscription?.status)
            ? "key_not_paid"
            : "key_window_closed";
      await audit(
        store,
        req.accountId,
        req.instanceId,
        "save_customer_key",
        "failed",
        code,
      );
      return refuseKey(code);
    }
    if (
      !(await store.casInstance(instance.id, instance.version, {
        customer_ssh_key: key.normalized,
      }))
    ) {
      throw new Error(`instance ${instance.id} moved while it was locked`);
    }
    await audit(
      store,
      req.accountId,
      req.instanceId,
      "save_customer_key",
      "succeeded",
      fingerprint,
    );
    return { ok: true, alreadySaved: false };
  });
}
