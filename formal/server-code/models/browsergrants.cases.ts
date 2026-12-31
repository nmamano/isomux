import type { Cases } from "../cases.ts";

export default {
  uses: ["browser"],
  clean: {
    offer: { AGENTS: "a", ACCESSES: "", POPUP: "offer off" },
    access: {
      MAX_STEPS: 7,
      START_ON: true,
      ACCESSES: "mine office",
      POPUP: "",
      COMMANDS: "evaluate shot",
      CLIENT_ENDS: "close",
    },
    room: {
      MAX_STEPS: 7,
      START_ON: true,
      AGENTS: "a",
      ACCESSES: "",
      CHANGES: "room",
      POPUP: "off",
      COMMANDS: "evaluate shot",
    },
    unpair: {
      MAX_STEPS: 7,
      START_ON: true,
      AGENTS: "a",
      ACCESSES: "",
      CHANGES: "unpairOffice",
      POPUP: "off",
      LOSSES: 1,
    },
    open: {
      TABS: "",
      AGENTS: "a",
      ACCESSES: "mine mineOpen",
      START_ACCESS: "mineOpen",
      OPENS: true,
      POPUP: "off closeTab",
      CLIENT_ENDS: "revoke",
    },
    lose: {
      START_ON: true,
      AGENTS: "a",
      ACCESSES: "",
      POPUP: "off disconnect",
      LOSSES: 1,
    },
    pages: {
      MAX_STEPS: 8,
      START_ON: true,
      AGENTS: "a",
      ACCESSES: "",
      POPUP: "off",
      PAGES: "7 close 7 swap",
      TIMERS: true,
    },
    popups: {
      START_ON: true,
      AGENTS: "a",
      ACCESSES: "",
      POPUP: "",
      COMMANDS: "evaluate popup",
      PAGES: "9 close 9 swap",
      POPUPS: true,
      TIMERS: true,
      ROOT_STAYS: true,
    },
    write: {
      MAX_STEPS: 6,
      START_ON: true,
      AGENTS: "b",
      ACCESSES: "mine office",
      POPUP: "",
      FAIL_WRITES: true,
    },
  },
  bugs: {
    // The clients of a tab stay when the setting gets narrower, and the check of a command does not look at the setting.
    noCutAtAccess: {
      in: "access",
      breaks: "driveAuthorized",
      edits: {
        "server/browser-extension-connection.ts": [
          ['      else this.cutActor(a, "access_changed");\n', ""],
          [
            "return a.peer === client.peer && this.accessible(a, client.actor);",
            "return a.peer === client.peer;",
          ],
        ],
      },
    },
    offKeepsResume: {
      in: "lose",
      breaks: "endedStaysEnded",
      edits: {
        "browser-extension/background.ts": [
          ["  if (!c.closed) dropResumable(c, id);\n", ""],
        ],
      },
    },
    failedRecoveryStaysOn: {
      in: "pages",
      breaks: "noForeignAttachment",
      edits: {
        "browser-extension/background.ts": [
          [
            "      if (tab === main || [...main.popups.values()].includes(tab)) retire();\n",
            "",
          ],
        ],
      },
    },
    popupEndsRoot: {
      in: "popups",
      breaks: "popupCloseKeepsRoot",
      edits: {
        "browser-extension/background.ts": [
          [
            "  if (tabId === tab.tabId) {\n    void revoke(",
            "  if (tabId > 0) {\n    void revoke(",
          ],
        ],
      },
    },
    // Chrome cannot save a narrower setting: the popup shows it, and the office does not hear of it.
    unsavedNotTold: {
      in: "write",
      breaks: "officeKnowsSetting",
      edits: {
        "browser-extension/background.ts": [
          [
            "  applyAccess(office, narrowerAccess(accessOf(office), access));\n",
            "  settings.set(office, access);\n",
          ],
        ],
      },
    },
    // The end of a lost connection looks like a refusal by the office.
    lossIsRefusal: {
      in: "lose",
      breaks: "noBlockWhilePaired",
      edits: {
        model: [
          [
            "link.ext.onclose({ code: 1006 });",
            "link.ext.onclose({ code: 4003 });",
          ],
        ],
      },
    },
  },
  reached: {
    otherAgentRuns: { in: "access", when: "seen.otherRan" },
    agentOpened: { in: "open", when: "seen.opened" },
    resumedRuns: {
      in: "lose",
      when: 'losses > 0 && worker() !== undefined && tabsOn()[0]?.[1].phase === "on"',
    },
    refused: {
      in: "unpair",
      when: 'browser.local["connection:" + OFFICE].blocked === true',
    },
    swapRecovered: {
      in: "pages",
      when: 'clocks.last > 0 && clocks.waiting.length === 0 && tabsOn()[0]?.[1].phase === "on" && grants()[0]?.state.kind === "offered" && net.links[0].toOffice.length === 0',
    },
    popupRuns: { in: "popups", when: "seen.popupRan" },
  },
} satisfies Cases;
