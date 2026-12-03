// Whether Hosted still serves an office. The certificate renewal seam
// (certificate-credentials.ts) and the mail relay (mail-relay.ts) both ask it.
// Kept apart so the relay, which the web tier reaches, does not import the
// renewal seam's attention writes.

import type { InstanceRow, Store } from "./store.ts";

/** The office's instance while Hosted still serves it: it exists, is not
 * deprovisioned and holds its name reservation. Else null. */
export async function officeStillServed(
  store: Store,
  instanceId: string,
): Promise<InstanceRow | null> {
  const instance = await store.getInstance(instanceId);
  if (!instance || instance.service_state === "deprovisioned") return null;
  const reservation = await store.sqlGet<{ instance_id: string }>(
    "select instance_id from name_reservations where instance_id = $1",
    [instanceId],
  );
  return reservation ? instance : null;
}
