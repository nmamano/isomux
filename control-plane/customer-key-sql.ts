// The customer-key rules as SQL fragments, so the sweeps (customer-key.ts) and
// the work schedule (store.ts) apply one rule. It imports nothing, so store.ts
// can use it without reaching attention.ts.

/** The source id of the operator warning. The customer does not see it as work
 * of ours: the key card tells them what to do. */
export const CUSTOMER_KEY_ATTENTION_SOURCE = "customer-key";
/** How long before the access window closes the warning opens. */
export const CUSTOMER_KEY_WARNING_LEAD_MS = 3 * 24 * 60 * 60_000;
/** A customer who has just paid is still on the page with the key. */
export const CUSTOMER_KEY_PAID_GRACE_MS = 60 * 60_000;

const ACTIVE = "('pending', 'running', 'ambiguous')";
const PAID = "('active', 'trialing')";

function hasOperation(i: string, kind: string, statuses: string): string {
  return (
    `exists (select 1 from operations o where o.instance_id = ${i}.id ` +
    `and o.kind = '${kind}' and o.status in ${statuses})`
  );
}

/** An office whose saved key can be put on its server now: `i` is an instances
 * alias, `now` a SQL expression. A failed install stays with the operator it
 * alerted. */
export function customerKeyInstallDueSql(i: string, now: string): string {
  return (
    `(${i}.service_state in ('provisioning', 'live') ` +
    `and ${i}.customer_ssh_key is not null ` +
    `and ${i}.customer_ssh_key_fingerprint is null ` +
    `and ${i}.access_window_expires_at > ${now} ` +
    `and ${hasOperation(i, "arm_revocation", "('succeeded')")} ` +
    `and not ${hasOperation(i, "revoke_access", "('succeeded')")} ` +
    `and not ${hasOperation(i, "revoke_access", ACTIVE)} ` +
    `and not ${hasOperation(i, "install_customer_key", "('failed')")} ` +
    `and not ${hasOperation(i, "install_customer_key", ACTIVE)})`
  );
}

/** A paid office with no installed key and no way in. The operator warning
 * opens at customerKeyWarnAtSql and stays open while this holds. */
export function customerKeyMissingSql(i: string): string {
  return (
    `(${i}.service_state in ('provisioning', 'live') ` +
    `and ${i}.customer_ssh_key_fingerprint is null ` +
    `and ${i}.access_window_expires_at is not null ` +
    `and exists (select 1 from subscriptions s where s.instance_id = ${i}.id ` +
    `and s.status in ${PAID}) ` +
    `and not ${hasOperation(i, "mint_invite", "('succeeded')")} ` +
    `and not ${hasOperation(i, "revoke_access", "('succeeded')")})`
  );
}

/**
 * When the operator warning opens, for a row customerKeyMissingSql accepts:
 * `leadMs` before the access window closes, but not in the first `graceMs`
 * after the payment, and never after the window closes.
 */
export function customerKeyWarnAtSql(
  i: string,
  leadMs: string,
  graceMs: string,
): string {
  const closes = `${i}.access_window_expires_at`;
  return (
    `(select least(${closes}, greatest(${closes} - ${leadMs}, ` +
    `min(s.created_at) + ${graceMs})) from subscriptions s ` +
    `where s.instance_id = ${i}.id and s.status in ${PAID})`
  );
}
