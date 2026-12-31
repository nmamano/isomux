import type { Cases } from "../cases.ts";

export default {
  uses: ["companion", "computeruse"],
  clean: {
    call: { MAX_CALLS: 2, ANSWERS: "session always", PASSES: "unpair wait" },
    restart: {
      MAX_STEPS: 10,
      ANSWERS: "session always",
      MAX_CRASHES: 1,
      MEMBER_STARTS: 1,
    },
    join: { MAX_STEPS: 8, MAX_CALLS: 0, DRIVER_WAIT: true, MAX_CRASHES: 1 },
    card: {
      MAX_STEPS: 10,
      MAX_CALLS: 2,
      CARDS: true,
      MENU: "",
      ANSWERS: "session deny",
      PASSES: "card wait",
    },
    revoke: { REVOKES: true, MENU: "unpair", ANSWERS: "always" },
    pair: { MAX_CALLS: 0, PAIRS: 1, MEMBER_STARTS: 1 },
    lose: { MAX_STEPS: 8, MAX_CALLS: 0, LOSSES: 1, PAIRS: 1 },
    stuck: { MAX_STEPS: 8, MAX_CALLS: 0, STUCK: true },
  },
  bugs: {
    // An answer from an expired card goes to the prompt that is open now.
    cardNoExpiry: {
      in: "card",
      breaks: "cardRules",
      edits: {
        "companion/core.ts": [
          [
            "if (!open || open.settled || open.card !== id) return;",
            "if (!open || open.settled) return;",
          ],
          [
            "const open = cards.get(id);",
            "const open = cards.get(id) ?? [...prompts.values()][0];",
          ],
        ],
      },
    },
    // A call that comes while the Unpair waits for the office (F4 in formal/companion/README.md).
    callInUnpair: {
      in: "call",
      breaks: "stopWins",
      edits: {
        "companion/office.ts": [
          [
            "if (unpairing) {\n      answer(ws, {",
            'if (unpairing && id === "") {\n      answer(ws, {',
          ],
        ],
        "companion/grants.ts": [
          [
            "    if (this.closed) return;\n    this.session.add(key);",
            "    this.session.add(key);",
          ],
        ],
      },
    },
    // A step of the shutdown that fails ends the companion with an error, and the watchdog starts it again.
    stuckRestarts: {
      in: "stuck",
      breaks: "stopWins",
      edits: {
        "companion/shutdown.ts": [
          [
            "    );\n    return undefined;\n  };",
            "    );\n    throw error;\n  };",
          ],
        ],
        "part:companion-main": [["if (stopping()) {", "if (!error) {"]],
      },
    },
    rePairReplacesLive: {
      in: "pair",
      breaks: "pairingRules",
      edits: {
        "server/computer-store.ts": [
          [
            "(c) => c.name === clean && !isLive(c.hash),",
            "(c) => c.name === clean,",
          ],
        ],
      },
    },
    // The grants stay when the office refuses the computer.
    refusedKeepsGrants: {
      in: "revoke",
      breaks: "alwaysEndsAtUnpair",
      edits: {
        "part:companion-main": [
          ["clearGrants: () => grants.clear(),", "clearGrants: () => {},"],
        ],
      },
    },
    denyAllows: {
      in: "card",
      breaks: "grantedOnly",
      edits: {
        model: [
          ["    dialog.answer(answer);", '    dialog.answer("session");'],
        ],
      },
    },
    // The credential stays when its file cannot be changed: the member must read that.
    stillPaired: {
      in: "stuck",
      breaks: "stopWins",
      edits: {
        model: [
          [
            ` ||
    told ||`,
            " ||",
          ],
        ],
      },
    },
  },
  reached: {
    promptAct: { in: "call", when: "seen.acted" },
    cardAct: { in: "card", when: "seen.cardAct" },
    expiredCard: {
      in: "card",
      when: "expired.length === 1 && asks.length === 0 && dialogs.length === 1",
    },
    refused: {
      in: "revoke",
      when: "seen.refused && read(FILES.config) === undefined && !running",
    },
    pairedAgain: {
      in: "pair",
      when: "starts === 1 && pairs === 1 && read(FILES.config) !== undefined && pid === 2 && asked === 1",
    },
    toldStillPaired: { in: "stuck", when: "told && !running" },
  },
} satisfies Cases;
