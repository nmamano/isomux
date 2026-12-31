import type { Cases, Constants } from "../cases.ts";

const FAMILIES: Record<string, number> = {
  rooms: 2,
  roles: 2,
  pack: 4,
  close: 2,
  agents: 5,
  expiry: 2,
  removal: 4,
};
const words = (text: string) => text.split(" ").filter(Boolean);
const numbers = (count: number) =>
  `=${Array.from({ length: count }, (_, n) => n).join(" | ")}`;
/** One run: who calls, what, and on which rooms (`ROOMS`) or in the 1:1 chats with each member; and the changes of the office between the calls. */
const run = (
  group: "room" | "dm",
  who: string,
  ops: string,
  rooms: string,
  changes: string,
  more: Constants = {},
): Constants => ({
  GROUP: group,
  WHO: who,
  [group === "room" ? "ROOM_OPS" : "DM_OPS"]: ops,
  ...(group === "room" ? { ROOMS: rooms } : {}),
  CHANGES: changes,
  ...(changes ? {} : { MAX_CHANGES: 0 }),
  ...(group === "room" ? { MAX_WRITES: 2 } : {}),
  "type CallNo": numbers(
    words(who).length *
      words(ops).length *
      (group === "room" ? words(rooms).length : 3),
  ),
  "type ChangeNo": numbers(
    Math.max(
      1,
      words(changes).reduce((sum, name) => sum + FAMILIES[name], 0),
    ),
  ),
  ...more,
});
const ALL = "olga mia vera miaToken veraToken a b";

export default {
  uses: ["logs"],
  byHand: ["server/isomux-office.ts", "server/office-users-routes.ts"],
  clean: {
    whoRead: run("room", ALL, "page file", "lobby r1 r2", ""),
    whoEdit: run("room", ALL, "file edit delete", "r1 r2", ""),
    whoPost: run("room", ALL, "post pin markRead", "lobby r1", ""),
    rooms: run(
      "room",
      "mia vera miaToken",
      "page post markRead",
      "r1 r2",
      "rooms roles",
    ),
    pack: run("room", "mia vera veraToken b", "page post", "lobby r2", "pack"),
    agents: run(
      "room",
      "a b",
      "page edit delete markRead",
      "r1 r2",
      "agents roles",
    ),
    close: run(
      "room",
      "olga vera miaToken",
      "page file post",
      "r2",
      "close rooms",
      { MAX_CHANGES: 3 },
    ),
    removal: run(
      "room",
      "mia vera veraToken b",
      "page post",
      "lobby r2",
      "removal",
      { MAX_CHANGES: 3 },
    ),
    expiry: run("room", "vera mia b", "page post", "lobby r2", "expiry rooms"),
    reads: run("room", "mia vera", "file delete markRead", "r1 r2", "rooms", {
      MAX_CHANGES: 1,
      FAILED_READS: 1,
    }),
    dmRead: run("dm", ALL, "page file", "", ""),
    dmWrite: run(
      "dm",
      "olga mia vera miaToken b",
      "file post edit delete",
      "",
      "",
    ),
    dmPack: run("dm", "mia vera veraToken b", "page post", "", "pack"),
    dmRemoval: run(
      "dm",
      "mia vera veraToken",
      "page post thumbsUp delete",
      "",
      "removal",
      { MAX_CHANGES: 3 },
    ),
    dmAgents: run("dm", "mia vera a b", "page post", "", "agents expiry"),
  },
  bugs: {
    unreadableIsEmpty: {
      in: "reads",
      breaks: "deletedGone",
      edits: {
        "server/members-chat.ts": [
          ["    if (isMissing(err)) return null;\n", "    return null;\n"],
        ],
      },
    },
    unreadableMarks: {
      in: "reads",
      breaks: "pointerOnlyOwn",
      edits: {
        "server/members-chat.ts": [
          ["    if (isMissing(err)) return null;\n", "    return null;\n"],
        ],
      },
    },
    ownerEdits: {
      in: "whoEdit",
      breaks: "onlyAuthorChanges",
      edits: {
        "server/routes/handlers/members-chat.ts": [
          [
            "        chatEditAllowed(ctx.identity, existing),",
            "        chatDeleteAllowed(ctx.identity, existing, (i) => deps.isOwner(i)),",
          ],
        ],
      },
    },
    anyPair: {
      in: "dmRead",
      breaks: "dmOnlyPair",
      edits: {
        "server/routes/handlers/member-dms.ts": [
          [
            "    deps.dms.existing(p.me.id, p.peer.id);",
            '    deps.dms.existing(p.me.id, p.peer.id) ?? deps.dms.existing(p.peer.id, "00000002");',
          ],
        ],
      },
    },
    postToRemoved: {
      in: "dmRemoval",
      breaks: "dmPostOnlyLive",
      edits: {
        "server/routes/handlers/member-dms.ts": [
          [
            `      if (p.peer.removed) return peerRemoved();
      const author = deps.authorFor`,
            "      const author = deps.authorFor",
          ],
        ],
      },
    },
    sessionWithoutPack: {
      in: "pack",
      breaks: "roomOnlyAccess",
      edits: {
        model: [
          [
            `? withMemberPack(
          {
            scope: "user",
            userId: user.id,
            role: user.role,
            capabilities: capabilitySet({ kind: "user" } as never),
          } as never,
          getUserById,
        )`,
            '? { scope: "user", userId: user.id, role: user.role, capabilities: capabilitySet({ kind: "user" } as never) } as any',
          ],
        ],
      },
    },
    pushWithoutPack: {
      in: "pack",
      breaks: "pushOnlyAccess",
      edits: {
        model: [
          [
            "  if (!office.wsPushAllowed(socket.data.session, kind)) return;\n",
            "",
          ],
        ],
      },
    },
    pushToRemoved: {
      in: "dmRemoval",
      breaks: "removedReadsNothing",
      edits: {
        model: [
          [
            "  if (!office.wsPushAllowed(socket.data.session, kind)) return;\n",
            "",
          ],
        ],
      },
    },
    gainStaysUnread: {
      in: "rooms",
      breaks: "gainOpensRead",
      edits: {
        model: [
          [
            `setOnUserAccessChanged((id: string, changed: any) =>
  office.openNewRoomChatsRead(id, changed),
);`,
            "",
          ],
        ],
      },
    },
    closedRoomListed: {
      in: "close",
      breaks: "closedAnswersNobody",
      edits: {
        model: [
          [
            "  getRooms: () => rooms.map(",
            '  getRooms: () => [LOBBY, "r1", "r2"].map(',
          ],
        ],
      },
    },
  },
  reached: {
    pushAfterExpiry: { in: "expiry", when: 'last.includes("pushExpired")' },
    fileGone: { in: "whoEdit", when: 'last.includes("fileGone")' },
    readFailed: { in: "reads", when: "failedReads === 1 && writes === 2" },
    cutPeerNotTold: {
      in: "dmPack",
      when: 'last.includes("postToCutPeer") && !last.includes("notified")',
    },
    readOfRemovedPeer: {
      in: "dmRemoval",
      when: 'removing !== null && last.includes("dmRead")',
    },
    restored: {
      in: "removal",
      when: 'changes === 3 && removedOne === null && removing === null && live("vera") && live("mia")',
    },
  },
} satisfies Cases;
