// A messaging delivery that its agent does not take, in the message log
// (task eea114cc). The refusals of a running office go end to end in
// server/test-support/message-log-office.test.ts; here, the reason must
// outlive a restart: a server stop delivers every pending burst at once
// (flushAll), and the boot must not take a refused one for a delivered one.
//
// Seam: createMessagingDelivery on the real message log.

import { afterEach, describe, expect, it } from "bun:test";
import type { EnqueueResult } from "../internal-types.ts";
import {
  CHAT,
  note,
  removeMessageLogs,
  said,
  testMessageLog,
} from "../test-support/message-log-fixture.ts";
import { createMessagingDelivery } from "./delivery.ts";

afterEach(removeMessageLogs);

describe("message log: a delivery that the agent does not take", () => {
  it("is refused with its reason, and stays so after the next boot", () => {
    const cases: [() => EnqueueResult, string][] = [
      [() => ({ ok: false, error: "queue_full", status: 429 }), "queue_full"],
      [() => ({ ok: false, error: "agent_stopped", status: 409 }), "stopped"],
      [
        () => {
          throw new Error("no disk");
        },
        "error",
      ],
    ];
    for (const [enqueue, reason] of cases) {
      const run = testMessageLog();
      const { deliverMessages } = createMessagingDelivery({
        log: run.log,
        enqueue,
        agentName: () => "Helper",
      });
      const deliver = () =>
        deliverMessages("WhatsApp", "whatsapp", {
          userId: CHAT.userId,
          route: { id: "r-1", name: "Mom", agentId: CHAT.agentId },
          text: "hello",
          notes: [note("1")],
        });
      if (reason === "error") expect(deliver).toThrow("no disk");
      else expect(deliver()).toBe(false);
      expect(said(run.log, CHAT.userId)).toEqual([`1: refused ${reason}`]);

      const next = run.nextRun();
      next.log.settleAtBoot({ queued: new Set(), agent: () => "live" });
      expect(said(next.log, CHAT.userId)).toEqual([`1: refused ${reason}`]);
    }
  });
});
