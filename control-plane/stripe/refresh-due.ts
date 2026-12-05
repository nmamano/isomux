// Which subscriptions the refresh fetches (stripe/subscription-refresh.ts),
// kept in a leaf module so store.workSchedule can read the same predicate
// without importing the refresh and its reconciliation.

/** A refresh candidate: linked to an office that is not deprovisioned (no
 * box depends on a gone office's status, and an old row there would only make
 * noise), and not in one of Stripe's terminal statuses. `s` is the
 * subscriptions alias. */
const REFRESH_CANDIDATE_SQL =
  "s.instance_id is not null " +
  "and s.status not in ('canceled', 'incomplete_expired') " +
  "and not exists (select 1 from instances ri where ri.id = s.instance_id " +
  "and ri.service_state = 'deprovisioned')";

/**
 * The rows a pass fetches: candidates that are due. One predicate for the pass
 * and for store.workSchedule, so a row that wakes the cadence is a row the pass
 * handles, and a handled row is idle. `nowParam` is the placeholder of the
 * instant.
 */
export function refreshDueSql(nowParam: string): string {
  return (
    `${REFRESH_CANDIDATE_SQL} ` +
    `and coalesce(s.stripe_refresh_at, 0) <= ${nowParam}`
  );
}

/** When each candidate is next due, for store.workSchedule's next wake. */
export const REFRESH_DUE_AT_SQL =
  "select coalesce(s.stripe_refresh_at, 0) from subscriptions s " +
  `where ${REFRESH_CANDIDATE_SQL}`;
