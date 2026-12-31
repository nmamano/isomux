import type { Cases } from "../cases.ts";

export default {
  uses: ["apps"],
  byHand: ["server/isomux-office.ts", "server/auth-middleware.ts"],
  clean: {
    reach: {
      MAX_STEPS: 4,
      OPS: "msgTarget writeTask manageApp",
      STOPS: "office privileged",
      PACK_NAMES: "none read",
      CHANGES: "demote kill keep",
    },
    calls: { MAX_STEPS: 3, CHANGES: "demote rooms kill revive keep" },
    patch: {
      MAX_STEPS: 4,
      OPS: "privOp",
      STOPS: "privileged",
      PACK_NAMES: "",
      CHANGES: "",
      PATCHES: "command cwd",
      CALLERS: "p app",
    },
    makers: {
      MAX_STEPS: 3,
      OPS: "msgTarget privOp",
      STOPS: "privileged",
      PACK_NAMES: "",
      CHANGES: "kill",
      PATCHES: "command makerA makerP makerB cwdMakerP",
      CALLERS: "human a p",
      MAKERS: "a p b",
    },
    boot: {
      MAX_STEPS: 4,
      OPS: "msgTarget writeTask privOp",
      STOPS: "chat privileged",
      PACK_NAMES: "",
      CHANGES: "kill revive keep boot",
      RESTARTS: 2,
    },
  },
  bugs: {
    // The maker is an agent of another member.
    noMatch: {
      in: "reach",
      breaks: "appWithinOwner",
      edits: {
        "server/app-tokens.ts": [
          [
            "owner !== null && app.userId !== null && owner.userId === app.userId",
            "owner !== null && app.userId !== null",
          ],
        ],
      },
    },
    // The pack of the owner does not cut what the app may do as its maker.
    noPackBelow: {
      in: "reach",
      breaks: "appWithinOwner",
      edits: {
        "server/identity/member-pack.ts": [
          [
            "  if (!member) return identity;\n",
            '  if (!member || (identity.scope === "app" && identity.ownerAgent)) return identity;\n',
          ],
        ],
      },
    },
    noSliderLimits: {
      in: "reach",
      breaks: "appWithinOwner",
      edits: {
        "server/app-tokens.ts": [
          ["reach ? agentLimitsAt(reach.access) : undefined", "undefined"],
        ],
      },
    },
    // The resolver answers before the boot has set it.
    bootAllows: {
      in: "boot",
      breaks: "restartNoWiden",
      edits: {
        "server/app-tokens.ts": [
          [
            "  liveOwnerAgentLookup = resolve;",
            '  if (resolve("a") !== null) liveOwnerAgentLookup = resolve;',
          ],
        ],
      },
    },
    // The maker is dead, and its reach stays.
    deadMaker: {
      in: "reach",
      breaks: "restartNoWiden",
      edits: {
        model: [
          [
            `    const one = getAgent(id);
    return one
      ?`,
            '    const one = getAgent(id) ?? { userId: max.id, ...grantAt("standard") };\n    return one ?',
          ],
        ],
      },
    },
    noCwdRecheck: {
      in: "patch",
      breaks: "privReachHumanCode",
      edits: {
        "server/routes/handlers/apps.ts": [
          ["if (refusedPrior) return refusedPrior;", ""],
        ],
      },
    },
    laterPromotion: {
      in: "patch",
      breaks: "privReachHumanCode",
      edits: {
        model: [
          [
            "const EXCUSE_LATER: boolean = true;",
            "const EXCUSE_LATER: boolean = false;",
          ],
        ],
      },
    },
  },
  reached: {
    privCall: { in: "patch", when: "seen.priv" },
    cutBelow: { in: "reach", when: "seen.cut" },
    movedDown: { in: "reach", when: "seen.down" },
    cwdRefused: { in: "patch", when: "seen.refused" },
    otherMaker: {
      in: "makers",
      when: 'app().createdByAgentId === "b" && seen.base',
    },
  },
} satisfies Cases;
