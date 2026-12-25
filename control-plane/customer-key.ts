// The provisioner's half of the customer key: it puts a saved key on the
// server, and it warns an operator when a paid office is about to run out of
// time with none.
//
// Setup does not wait for the key, so the install is no step of the setup
// chain. One sweep opens it for every key, whenever it came: before the server
// existed, during setup, or after the office served. While a customer has saved
// nothing there is no operation at all, so a wait never looks like stuck work.

import { clearAttentionIn, raiseAttentionIn } from "./attention.ts";
import {
  CUSTOMER_KEY_ATTENTION_SOURCE,
  CUSTOMER_KEY_PAID_GRACE_MS,
  CUSTOMER_KEY_WARNING_LEAD_MS,
  customerKeyInstallDueSql,
  customerKeyMissingSql,
  customerKeyWarnAtSql,
} from "./customer-key-sql.ts";
import {
  deadlinesFor,
  newOperationId,
  type OperationKind,
} from "./operations.ts";
import type { Store } from "./store.ts";

export {
  CUSTOMER_KEY_PAID_GRACE_MS,
  CUSTOMER_KEY_WARNING_LEAD_MS,
} from "./customer-key-sql.ts";

export const CUSTOMER_KEY_ACTOR = "customer-key";
/** Constant, because the text is half of the warning's identity. */
export const CUSTOMER_KEY_WARNING_REASON =
  "The customer paid and no administrator key is on the server. Without one before the access window closes, nobody can open this office: write to the customer.";

/** Open install_customer_key for each office with a saved key that is not on
 * its server. Returns how many it opened. */
export async function sweepCustomerKeyInstalls(
  store: Store,
  handles: (kind: OperationKind) => boolean,
): Promise<number> {
  if (!handles("install_customer_key")) return 0;
  const due = `select i.id from instances i where ${customerKeyInstallDueSql("i", "$1")}`;
  const candidates = await store.sqlAll<{ id: string }>(
    `${due} order by i.created_at`,
    [store.now()],
  );
  let opened = 0;
  for (const { id } of candidates) {
    opened += await store.tx(async () => {
      const still = await store.sqlGet<{ id: string }>(
        `${due} and i.id = $2 for update of i`,
        [store.now(), id],
      );
      if (!still) return 0;
      const deadlines = deadlinesFor("install_customer_key");
      const operationId = newOperationId(
        "install_customer_key",
        await store.nextSeq("audit"),
      );
      await store.enqueue({
        id: operationId,
        instance_id: id,
        kind: "install_customer_key",
        inactivity_deadline_at: store.now() + deadlines.inactivityMs,
        absolute_deadline_at: store.now() + deadlines.absoluteMs,
      });
      await store.appendAudit({
        actor: CUSTOMER_KEY_ACTOR,
        instance_id: id,
        action: "open_install_customer_key",
        target: operationId,
        outcome: "started",
        detail: null,
      });
      return 1;
    });
  }
  return opened;
}

/** Raise or clear the operator warning. Returns how many it changed. */
export async function sweepCustomerKeyWarnings(store: Store): Promise<number> {
  const due =
    `(${customerKeyMissingSql("i")} and ` +
    `${customerKeyWarnAtSql("i", "$2", "$3")} <= $1)`;
  const args = [
    store.now(),
    CUSTOMER_KEY_WARNING_LEAD_MS,
    CUSTOMER_KEY_PAID_GRACE_MS,
  ];
  const candidates = await store.sqlAll<{ id: string }>(
    "select i.id from instances i left join attention_reasons r " +
      "on r.instance_id = i.id and r.cleared_at is null " +
      `and r.source_op_id = $4 where ${due} <> (r.id is not null) ` +
      "order by i.created_at",
    [...args, CUSTOMER_KEY_ATTENTION_SOURCE],
  );
  let changed = 0;
  for (const { id } of candidates) {
    changed += await store.tx(async () => {
      const row = await store.sqlGet<{ due: boolean; closes: number }>(
        `select ${due} as due, i.access_window_expires_at as closes ` +
          "from instances i where i.id = $4",
        [...args, id],
      );
      if (!row) return 0;
      if (row.due) {
        const raised = await raiseAttentionIn(store, {
          instanceId: id,
          sourceOpId: CUSTOMER_KEY_ATTENTION_SOURCE,
          reasonClass: "operation_condition",
          reason: CUSTOMER_KEY_WARNING_REASON,
          severity: "warning",
          actor: CUSTOMER_KEY_ACTOR,
          detail: `access window closes ${new Date(row.closes).toISOString()}`,
        });
        return raised ? 1 : 0;
      }
      let cleared = 0;
      for (const open of await store.openReasons(id)) {
        if (open.source_op_id !== CUSTOMER_KEY_ATTENTION_SOURCE) continue;
        await clearAttentionIn(store, id, open.id, CUSTOMER_KEY_ACTOR);
        cleared++;
      }
      return cleared;
    });
  }
  return changed;
}
