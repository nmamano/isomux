import type { Cases } from "../cases.ts";

export default {
  uses: ["editor"],
  byHand: ["server/isomux-office.ts", "server/office-front-door.ts"],
  clean: {
    rooms: {},
    pack: { CHANGES: "pack" },
    kill: { CHANGES: "kill rooms" },
    session: { CHANGES: "session" },
  },
  bugs: {
    lateWatch: {
      in: "session",
      breaks: "noOrphanWatch",
      edits: {
        model: [
          [
            "const SEE_LATE_WATCH: boolean = false;",
            "const SEE_LATE_WATCH: boolean = true;",
          ],
        ],
      },
    },
    watchNoRecheck: {
      in: "rooms",
      breaks: "editorOnlyAccess",
      edits: {
        "server/office-editor-routes.ts": [
          [
            "          } else if (!mayPush()) {",
            "          } else if (false) {",
          ],
        ],
      },
    },
    watchNoPackCut: {
      in: "pack",
      breaks: "watchOnlyFilesPack",
      edits: {
        "server/office-editor-routes.ts": [
          [
            "          } else if (!mayPush()) {",
            "          } else if (false) {",
          ],
        ],
        model: [
          [
            `          if (!pushAllowedForPack(user(name).pack, kind as never)) continue;
`,
            "",
          ],
        ],
      },
    },
    editorNoReach: {
      in: "rooms",
      breaks: "editorOnlyAccess",
      edits: {
        model: [
          [
            "  memberIsolated: (id: string) => id === idOf.vera,",
            "  memberIsolated: () => false,",
          ],
        ],
      },
    },
    closeKeepsWatch: {
      in: "session",
      breaks: "noOrphanWatch",
      edits: {
        model: [
          [
            `    for (const watch of watchers.get("mia")?.values() ?? []) stopWatch(watch);
    watchers.delete("mia");
`,
            "",
          ],
        ],
      },
    },
  },
  reached: {
    refused: { in: "rooms", when: "seen.refused" },
    pushed: { in: "rooms", when: "seen.pushed" },
    watchEnds: { in: "rooms", when: "seen.ended" },
    saveAfterLoss: {
      in: "rooms",
      when: 'seen.saved && !user("mia").allowedRooms.includes("r1") && editorHost.saved.includes("anew")',
    },
  },
} satisfies Cases;
