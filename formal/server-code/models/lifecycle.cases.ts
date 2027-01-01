import type { Cases } from "../cases.ts";

export default {
  byHand: [
    "server/agent-restore.ts",
    "server/office-agents-routes.ts",
    "server/office-users-routes.ts",
    "server/routes/table/agents.ts",
  ],
  clean: {
    revive: {
      MAX_STEPS: 5,
      "type TheCaller": '="O" | "V"',
      "type TheRoom": "r1",
    },
    rooms: { MOVES: true, "type TheCeiling": "chat" },
    access: { ACCESS: true, "type TheCaller": "O", "type TheRoom": "r1" },
    spawn: {
      OWNER: false,
      MAX_STEPS: 3,
      MANAGERS: true,
      SPAWNS: true,
      "type TheCaller": '="O" | "M"',
      "type TheCeiling": "office",
      "type TheMode": '="default" | "auto" | "bypassPermissions"',
      "type TheMember": "V",
    },
    waits: {
      OWNER: false,
      ACCESS: true,
      MANAGERS: true,
      WAITS: true,
      TWO: false,
      "type TheAgent": "a",
      "type TheCaller": "O",
      "type TheRoom": "r1",
      "type TheStop": '="office" | "standard"',
      "type TheMember": '="O" | "M"',
    },
    packs: {
      OWNER: false,
      MAX_STEPS: 5,
      "type TheCaller": "O",
      "type TheRoom": "r1",
    },
    // Two agents (TWO): while the removal gives one away, the other still waits.
    removal: {
      MAX_STEPS: 3,
      MANAGERS: true,
      WAITS: true,
      REVIVES: false,
      "type TheCaller": "O",
      "type TheRoom": "r1",
      "type TheCeiling": "office",
      "type TheMember": '="O" | "M" | "V"',
    },
    isolated: {
      OWNER: false,
      ISOLATED: true,
      "type TheCaller": "O",
      "type TheRoom": "r1",
    },
  },
  bugs: {
    noClamp: {
      in: "revive",
      breaks: "reviveWithinTwin",
      edits: {
        "part:lifecycle": [
          [
            '    if (clamp.kind !== "move") return persisted;\n    return { ...persisted, privileged: false, access: clamp.grant.access };',
            "    return persisted;",
          ],
        ],
      },
    },
    noLastRoomCheck: {
      in: "rooms",
      breaks: "reviveWhereMovable",
      edits: {
        "part:lifecycle": [
          [
            "if (!summary || !canAccess(user, summary.lastRoomId)) return denied;",
            "if (!summary) return denied;",
          ],
        ],
      },
    },
    // After its wait for the member's runner, a revive trusts what it checked before.
    twoSessions: {
      in: "isolated",
      breaks: "oneSession",
      edits: {
        "part:lifecycle": [
          [
            "const target = reviveTarget(agentId, roomId, requestedDesk, first);",
            "const target = first;",
          ],
        ],
      },
    },
    sameDesk: {
      in: "isolated",
      breaks: "oneDesk",
      edits: {
        "part:lifecycle": [
          [
            "const target = reviveTarget(agentId, roomId, requestedDesk, first);",
            "const target = first;",
          ],
        ],
      },
    },
    // A queued access change lands at the stop that was asked for, whatever the ceiling is now.
    aboveCeiling: {
      in: "waits",
      breaks: "settledUnderCeiling",
      edits: {
        "part:lifecycle": [
          [
            "const to = landingStop(memberCeilingClamp, info, grant.access);",
            "const to = grant.access;",
          ],
        ],
      },
    },
    noSessionGate: {
      in: "waits",
      breaks: "noSessionAbove",
      edits: { model: [["    office.sessionGate(managed);\n", ""]] },
    },
    spawnOtherRoom: {
      in: "spawn",
      breaks: "spawnWithinSpawner",
      edits: {
        model: [
          [
            `!guardAllows(
      "requiresRoomAccess(bodyRoomId:roomId)",
      identity,
      {},`,
            `identity.scope === "user" &&
    !guardAllows(
      "requiresRoomAccess(bodyRoomId:roomId)",
      identity,
      {},`,
          ],
        ],
      },
    },
    noSpawnerMatch: {
      in: "spawn",
      breaks: "spawnerKillsOwn",
      edits: {
        model: [["agents.get(id)?.info.spawnedByAgentId ?? null,", '"a",']],
      },
    },
    // While the removal runs, an owner gives an agent of the member to somebody else.
    givenAwayMeanwhile: {
      in: "removal",
      breaks: "removalEndsWhole",
      edits: {
        model: [
          [
            'office.transferAgentManager(x, to, "O")',
            'office.transferAgentManager(x, to, "O", { removal: true })',
          ],
        ],
      },
    },
    // The removal starts while a manager change to the member runs.
    removedInAChange: {
      in: "removal",
      breaks: "removalEndsWhole",
      edits: {
        model: [['  if (office.memberUserCallRunning("M")) return;\n', ""]],
      },
    },
    notClosed: {
      in: "removal",
      breaks: "nothingOfRemoved",
      edits: {
        model: [
          [
            'const begun = beginMemberRemoval("M", "O");',
            "const begun: any = { ok: false };",
          ],
        ],
      },
    },
  },
  reached: {
    clamped: { in: "revive", when: "seen.clamped" },
    cannot: { in: "revive", when: "seen.cannot" },
    passed: { in: "revive", when: "seen.passed" },
    givenAway: { in: "revive", when: "!isMember && agents.size === 2" },
    byAgent: { in: "access", when: "seen.byAgent" },
    ownKill: { in: "spawn", when: "seen.ownKill" },
    queued: {
      in: "waits",
      when: "restarts.length === 1 && accessChanges.size === 1 && steps === 3",
    },
  },
} satisfies Cases;
