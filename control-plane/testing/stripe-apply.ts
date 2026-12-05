// Test helpers for the fetched-truth writers (task be694469). A test that
// applies snapshots one after another reads the row version just before each
// apply, the same as the webhook and the poll read it just before their
// subscription GET. So the stale guard never fires in such a test; a test that
// exercises the guard passes expectedVersion itself.

import type { Store } from "../store.ts";
import { readSubscriptionVersion } from "../stripe/billing-store.ts";
import {
  applyEvent,
  applyPolledCheckout,
  type PolledCheckoutInput,
  type ReconcileInput,
} from "../stripe/reconcile.ts";

/** applyEvent against the version the row has now. Inside `store.tx`. */
export async function applyEventAtReadVersion(
  store: Store,
  input: Omit<ReconcileInput, "expectedVersion">,
  report?: (line: string) => void,
): ReturnType<typeof applyEvent> {
  const expectedVersion = await readSubscriptionVersion(
    store,
    input.subscription.id,
  );
  return applyEvent(store, { ...input, expectedVersion }, report);
}

/** applyPolledCheckout against the version the row has now. Inside `store.tx`. */
export async function applyPolledCheckoutAtReadVersion(
  store: Store,
  input: Omit<PolledCheckoutInput, "expectedVersion">,
  report?: (line: string) => void,
): ReturnType<typeof applyPolledCheckout> {
  const expectedVersion = await readSubscriptionVersion(
    store,
    input.subscription.id,
  );
  return applyPolledCheckout(store, { ...input, expectedVersion }, report);
}

/** Far past any date a test uses. */
export const REFRESHED_UNTIL = Date.parse("2200-01-01T00:00:00Z");

/**
 * Mark every cached subscription as refreshed (stripe/subscription-refresh.ts)
 * until REFRESHED_UNTIL. With Stripe configured, a linked row that was never
 * refreshed is real cadence work, so a test that a different arm wakes the
 * cadence and then goes idle marks its rows first, and the arm under test
 * alone decides the answer.
 */
export async function markSubscriptionsRefreshed(store: Store): Promise<void> {
  await store.sqlRun("update subscriptions set stripe_refresh_at = $1", [
    REFRESHED_UNTIL,
  ]);
}
