// The agent steers that a running turn takes, and their cancel at its end.
import { asRecord, listData, stringField } from "./records.ts";
import type { EventSink } from "./transport-types.ts";

// A steer this turn admitted: the orchestrator's id of it and the admit.
export interface PendingSteer {
  steerId: string;
  admitted: Promise<boolean>;
}

// What the steers take from the open turn.
export interface SteerAccess {
  sessionId: string | null;
  pendingSteers: Map<string, PendingSteer>;
  turnSink: () => EventSink | null;
  contractShapeSink: ((shape: string) => void) | undefined;
  request: (path: string, init?: RequestInit) => Promise<Response>;
}

export async function admitSteer(
  at: SteerAccess,
  inboxId: string,
  text: string,
): Promise<boolean> {
  if (!at.sessionId) return false;
  try {
    const response = await at.request(
      `/api/session/${encodeURIComponent(at.sessionId)}/prompt`,
      {
        method: "POST",
        body: JSON.stringify({
          id: inboxId,
          text,
          delivery: "steer",
          resume: false,
        }),
      },
    );
    const data = asRecord(asRecord(await response.json()).data);
    // The admit must carry the id this transport chose: the delivered
    // frame and the cancel both key on it. A duplicate id is a 409 the
    // catch below turns into a refusal.
    if (stringField(data, "id") !== inboxId) return false;
    at.contractShapeSink?.("http:prompt:{data:{id:string}}");
    return true;
  } catch {
    return false;
  }
}

// Every steer this turn admitted that OpenCode has not delivered: cancel
// its inbox row, so no later run promotes it after the orchestrator
// released the items to the flush (a duplicate for the model). The cancel
// route answers 204 for every row of an existing session - it swallows the
// conflict of a delivered or unknown one (2.2.5
// server/src/handlers/session.ts, session.inbox.cancel) - so the pending
// list decides first: a row still listed is cancelled; a row gone from it
// was promoted into the run, which is the delivery this stream missed and
// is reported as such. Runs at the terminal frame, before the completion
// is emitted: the run has stopped and only Isomux wakes the session, so the
// list cannot change between the read and the cancel. Also runs before the
// next turn's prompt, and after the interrupt on the failed turn's stop
// chain and on close(). 2.2.5 answers the interrupt before the run stops,
// so there a promote in flight can commit after the read, and the flush
// sends its items again (at-least-once, steer-delivery-design.md §3.1).
export async function cancelPendingSteers(at: SteerAccess): Promise<void> {
  if (at.pendingSteers.size === 0) return;
  const entries = [...at.pendingSteers.entries()];
  at.pendingSteers.clear();
  const sessionId = at.sessionId;
  if (!sessionId) return;
  const session = encodeURIComponent(sessionId);
  await Promise.all(
    entries.map(async ([inboxId, entry]) => {
      if (!(await entry.admitted)) return;
      let pending = false;
      try {
        const list = listData(
          await at
            .request(`/api/session/${session}/inbox`)
            .then((r) => r.json()),
        );
        pending = list.some(
          (row) => stringField(asRecord(row), "id") === inboxId,
        );
      } catch {
        // A list this turn cannot read leaves the items to the flush.
        return;
      }
      if (!pending) {
        at.turnSink()?.({
          kind: "steer_delivered",
          steerId: entry.steerId,
        });
        return;
      }
      try {
        await at.request(
          `/api/session/${session}/inbox/${encodeURIComponent(inboxId)}`,
          { method: "DELETE" },
        );
      } catch {
        // Best effort: a row this cancel missed is promoted by the next
        // run, which the flush's copy then duplicates (at-least-once, the
        // policy of §3.1).
      }
    }),
  );
}
