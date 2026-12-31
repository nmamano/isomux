import type { Cases } from "../cases.ts";

export default {
  clean: {
    crash: { LAST: 2 },
    crashLate: { LAST: 3, RECEIVER_CHANGES: 0 },
    late: { LAST: 3, CRASHES: 0 },
    save: { LAST: 2, RECEIVER_CHANGES: 0, FAILED_SAVES: 1 },
    fit: {
      LAST: 2,
      RECEIVER_CHANGES: 0,
      FIT_CHANGES: 2,
      CRASHES: 0,
      PACKED: true,
    },
    quota: { LAST: 2, RECEIVER_CHANGES: 0, CRASHES: 0, QUOTA: 1 },
  },
  limits: {
    quota: {
      "server/scheduled-messages.ts": [
        [
          "export const MAX_PENDING_PER_SENDER = 20;",
          "export const MAX_PENDING_PER_SENDER = 1;",
        ],
      ],
    },
  },
  bugs: {
    removeThenEnqueue: {
      in: "crash",
      breaks: "noLoss",
      edits: {
        "server/scheduled-messages.ts": [
          [
            "        const result = deps.enqueue(entry.receiverAgentId, {",
            `        removeAndPersistBestEffort(entry);
        const result = deps.enqueue(entry.receiverAgentId, {`,
          ],
        ],
      },
    },
    cancelNotSaved: {
      in: "crash",
      breaks: "noDeliveryAfterCancel",
      edits: {
        "server/scheduled-messages.ts": [
          [
            `    const [removed] = entries.splice(idx, 1);
    try {
      save(entries);`,
            `    const [removed] = entries.splice(idx, 1);
    try {`,
          ],
        ],
      },
    },
    noFitCheck: {
      in: "fit",
      breaks: "fitAtFire",
      edits: {
        "server/message-queue.ts": [
          [
            `      msg.sender.kind === "agent" &&
      agentSendDoesNotFit(msg.sender.agentId, agentId)`,
            `      false &&
      msg.sender.kind === "agent" &&
      agentSendDoesNotFit(msg.sender.agentId, agentId)`,
          ],
        ],
      },
    },
    leapfrog: {
      in: "save",
      breaks: "noLeapfrog",
      edits: {
        "server/scheduled-messages.ts": [
          [
            `        blockedReceivers.add(entry.receiverAgentId);
`,
            "",
          ],
        ],
        model: [["const LAST: number = 2;", "const LAST: number = 3;"]],
      },
    },
    noDedupeKey: {
      in: "crashLate",
      breaks: "atMostOnce",
      edits: {
        "server/scheduled-messages.ts": [
          [
            "          dedupeKey: scheduledKey(entry.id),",
            "          dedupeKey: scheduledKey(entry.id) + clock.now(),",
          ],
        ],
      },
    },
  },
  reached: {
    delivered: { in: "crash", when: "!(sent.e1 === 0)" },
    cancelled: {
      in: "crash",
      when: "cancelled.some((name) => sent[name] === 0)",
    },
    afterRestart: {
      in: "crash",
      when: "crashes === 1 && sent.e1 === 1 && made.length === 1 && up",
    },
    removalAgain: {
      in: "save",
      when: "up && readList().some((entry) => sent[entry.text as Name] === 1)",
    },
    dropFit: { in: "fit", when: "dropped.length > 0" },
    refusedQuota: {
      in: "quota",
      when: 'made.length === 1 && pending() === 1 && failures === 0 && now === 1 && ((manager.schedule({ senderAgentId: "s", receiverAgentId: "r", text: "e2", deliverAt: 2 * DELIVERY_DEADLINE_MS }) as any).code === "schedule_full")',
    },
  },
} satisfies Cases;
