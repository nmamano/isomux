// The level-triggered refresh of linked subscriptions (task be694469).
//
// A webhook is the latency edge, never the guarantee: Stripe stops retrying an
// event after three days, so a missed customer.subscription.deleted would
// otherwise leave the cache saying active for good. Once a day per row, the
// lifecycle cadence fetches every linked subscription that has not ended (on
// an office that is not deprovisioned) and
// applies it through the same decision as a webhook
// (reconcile.ts applyRefreshedSubscription). Once a day keeps each
// subscription far below Stripe's read allowance (500 reads per payment over
// 30 days) and inside Stripe's three days of event retries.
//
// What it never does: read a 404 as a cancellation. A webhook's signed event
// names the subscription, so its absence there is the deletion; a refresh has
// no event, and Stripe keeps cancelled subscriptions retrievable, so a 404 here
// means a wrong key, account or mode. Inferring an end would power off every
// office within a day.

import type { Store } from "../store.ts";
import { UNPAID } from "./dunning.ts";
import type { StripeObjectReader } from "./reader.ts";
import {
  applyRefreshedSubscription,
  StaleStripeSnapshot,
} from "./reconcile.ts";
import type { InvoiceSnapshot } from "./shapes.ts";
import { refreshDueSql } from "./refresh-due.ts";

/** How long a refreshed row waits before its next fetch. */
export const SUBSCRIPTION_REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000;
/** After a Stripe outage ends a pass, when every due row is tried again. */
export const REFRESH_RETRY_MS = 5 * 60 * 1000;
/** At most this many rows per pass: the cadence blocks the tick loop. */
export const SUBSCRIPTION_REFRESH_BATCH = 25;
/** Wall-clock budget of one pass, checked between rows. */
export const SUBSCRIPTION_REFRESH_BUDGET_MS = 5_000;

export interface SubscriptionRefreshSummary {
  examined: number;
  changed: number;
  unchanged: number;
  stale: number;
  failed: number;
}

/**
 * One refresh pass. Every row it examines leaves the due set, whatever
 * happens to it; the first `unavailable` ends the pass and defers every due
 * row by REFRESH_RETRY_MS, so an outage costs one hung GET per retry delay.
 */
export async function refreshLinkedSubscriptions(
  store: Store,
  reader: StripeObjectReader,
  now: number = store.now(),
  report: (line: string) => void = () => {},
): Promise<SubscriptionRefreshSummary> {
  const summary: SubscriptionRefreshSummary = {
    examined: 0,
    changed: 0,
    unchanged: 0,
    stale: 0,
    failed: 0,
  };
  const startedAt = store.now();
  // The version is read here, before each row's GET: the snapshot applies only
  // against it (reconcile.ts StaleStripeSnapshot).
  const due = await store.sqlAll<{ id: string; version: number }>(
    `select s.id, s.version from subscriptions s where ${refreshDueSql("$1")} ` +
      "order by coalesce(s.stripe_refresh_at, 0), s.id limit $2",
    [now, SUBSCRIPTION_REFRESH_BATCH],
  );
  for (const candidate of due) {
    if (
      summary.examined > 0 &&
      store.now() - startedAt >= SUBSCRIPTION_REFRESH_BUDGET_MS
    ) {
      break; // The rest stay due for the next pass.
    }
    summary.examined++;
    try {
      const fetched = await reader.getSubscription(candidate.id);
      if (fetched.kind === "unavailable") {
        summary.failed++;
        await deferEveryDueRow(store, now);
        report(
          `Stripe is unavailable (${fetched.reason}); every due subscription ` +
            `is tried again in ${REFRESH_RETRY_MS / 60_000} minutes`,
        );
        return summary;
      }
      if (fetched.kind === "absent") {
        summary.failed++;
        report(
          `${candidate.id}: Stripe does not know this linked subscription; ` +
            `left as it is (check the Stripe key, account and mode)`,
        );
        await pushRefresh(store, candidate.id, now);
        continue;
      }
      const subscription = fetched.object;
      let invoice: InvoiceSnapshot | null = null;
      if (UNPAID.has(subscription.status) && subscription.latestInvoiceId) {
        const read = await reader.getInvoice(subscription.latestInvoiceId);
        if (read.kind === "unavailable") {
          summary.failed++;
          await deferEveryDueRow(store, now);
          report(
            `Stripe is unavailable (${read.reason}); every due subscription ` +
              `is tried again in ${REFRESH_RETRY_MS / 60_000} minutes`,
          );
          return summary;
        }
        invoice = read.kind === "ok" ? read.object : null;
      }
      const outcome = await store.tx(() =>
        applyRefreshedSubscription(
          store,
          {
            subscription,
            invoice,
            expectedVersion: Number(candidate.version),
            now,
          },
          report,
        ),
      );
      if (outcome.kind === "changed") {
        summary.changed++;
        report(`${candidate.id}: ${outcome.note}`);
      } else {
        summary.unchanged++;
      }
    } catch (err) {
      if (err instanceof StaleStripeSnapshot) {
        // A webhook wrote the row during this fetch; what it wrote is newer.
        summary.stale++;
      } else {
        summary.failed++;
        report(`${candidate.id}: refresh failed: ${messageOf(err)}`);
      }
    }
    // Outside the transaction, so a failed apply still leaves the due set.
    await pushRefresh(store, candidate.id, now);
  }
  return summary;
}

/** The next fetch of one row. No version bump: it schedules, it holds no
 * Stripe truth, so it never makes a concurrent apply stale. */
async function pushRefresh(
  store: Store,
  id: string,
  now: number,
): Promise<void> {
  await store.sqlRun(
    "update subscriptions set stripe_refresh_at = $1 where id = $2",
    [now + SUBSCRIPTION_REFRESH_INTERVAL_MS, id],
  );
}

/** After an outage: one statement for every due row, not one GET per row. */
async function deferEveryDueRow(store: Store, now: number): Promise<void> {
  await store.sqlRun(
    `update subscriptions s set stripe_refresh_at = $2 where ${refreshDueSql("$1")}`,
    [now, now + REFRESH_RETRY_MS],
  );
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
