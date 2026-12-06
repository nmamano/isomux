// The agent ceiling when the folder rules make no choice (task 00d83732
// slice 14, Q3 3a, 3b and 3e): a policy core failure is not a refusal. At
// or below the ceiling at a folder stop, the agent stays where it is
// ("unknown", no write); above the ceiling, the ceiling's move still lands,
// at the ceiling stop as an allow would put it, never at Office; a pack save
// is not blocked by an agent the rules could not judge. The wiring through
// the real server is in test-support/folder-rules-failure.test.ts.

import { describe, expect, test } from "bun:test";
import {
  grantAt,
  type AgentAccess,
  type AgentAccessGrant,
} from "../shared/agent-access.ts";
import type { MemberPack } from "../shared/pack-fit.ts";
import type { AgentInfo, UserRecord } from "../shared/types.ts";
import { createMemberCeiling } from "./member-ceiling.ts";
import type { FolderAnswer } from "./policy/folders.ts";

const FAILURE: FolderAnswer = { failure: "policy_engine_error" };
const REFUSAL: FolderAnswer = "refused";

const casey = (agentCeiling: AgentAccess): UserRecord =>
  ({
    id: "casey",
    name: "Casey",
    role: "member",
    pack: { areas: { agents: "write" }, agentCeiling } satisfies MemberPack,
  }) as unknown as UserRecord;

const agentAt = (access: AgentAccess): AgentInfo =>
  ({
    id: `a-${access}`,
    name: `At ${access}`,
    cwd: "/room",
    roomId: "r",
    agentType: "claude",
    userId: "casey",
    access,
  }) as unknown as AgentInfo;

function ceiling(opts: {
  ceilingAt: AgentAccess;
  agent: AgentInfo;
  folder: FolderAnswer;
  runs?: (access: AgentAccess) => boolean;
}) {
  const writes: [string, AgentAccessGrant][] = [];
  const asked: string[] = [];
  const c = createMemberCeiling({
    getUserById: (id) => (id === "casey" ? casey(opts.ceilingAt) : undefined),
    getAllAgents: () => [opts.agent],
    engineRuns: (_agent, access) => {
      asked.push(access);
      return opts.runs ? opts.runs(access) : true;
    },
    folderRefusal: () => opts.folder,
    setAccess: async (id, grant) => {
      writes.push([id, grant]);
    },
  });
  return { c, writes, asked };
}

describe("the agent ceiling when the folder rules make no choice", () => {
  // 3a. MUTANT: "unknown" read as a refusal (moves to Office) or as "keep"
  // with a write (dies on the kind or the writes).
  test("at or below the ceiling at a folder stop: unknown, and no write", async () => {
    for (const [ceilingAt, at] of [
      ["folder", "folder"],
      ["web", "folder"],
      ["web", "web"],
    ] as const) {
      // Enabling condition: a refusal moves it to Office.
      const refused = ceiling({
        ceilingAt,
        agent: agentAt(at),
        folder: REFUSAL,
      });
      expect(refused.c.clampedGrant(agentAt(at))).toEqual({
        kind: "move",
        grant: grantAt("office"),
      });
      const failed = ceiling({
        ceilingAt,
        agent: agentAt(at),
        folder: FAILURE,
      });
      expect({
        ceilingAt,
        at,
        clamp: failed.c.clampedGrant(agentAt(at)),
      }).toEqual({
        ceilingAt,
        at,
        clamp: { kind: "unknown", failure: "policy_engine_error" },
      });
      await failed.c.moveAgentsDown(() => true);
      await failed.c.moveMemberAgentsDown("casey");
      expect({ ceilingAt, at, writes: failed.writes }).toEqual({
        ceilingAt,
        at,
        writes: [],
      });
    }
  });

  // 3b. MUTANT: a failure above the ceiling keeps the agent (no write), or
  // moves it to Office (dies on the grant, or on "cannot" below).
  test("above the ceiling: the move lands at the ceiling stop, never at Office", async () => {
    for (const above of ["standard", "privileged"] as const)
      for (const ceilingAt of ["folder", "web"] as const) {
        const { c, writes } = ceiling({
          ceilingAt,
          agent: agentAt(above),
          folder: FAILURE,
        });
        expect(c.clampedGrant(agentAt(above))).toEqual({
          kind: "move",
          grant: grantAt(ceilingAt),
        });
        await c.moveAgentsDown(() => true);
        expect(writes).toEqual([[`a-${above}`, grantAt(ceilingAt)]]);
        // Enabling condition: a refusal sends it to Office.
        const refused = ceiling({
          ceilingAt,
          agent: agentAt(above),
          folder: REFUSAL,
        });
        expect(refused.c.clampedGrant(agentAt(above))).toEqual({
          kind: "move",
          grant: grantAt("office"),
        });
      }
    // The engine is judged at the ceiling stop: one that runs only at
    // Office and below cannot move.
    const officeOnly = ceiling({
      ceilingAt: "folder",
      agent: agentAt("standard"),
      folder: FAILURE,
      runs: (access) => access === "office" || access === "chat",
    });
    expect(officeOnly.c.clampedGrant(agentAt("standard")).kind).toBe("cannot");
    expect(officeOnly.asked).toEqual(["folder"]);
  });

  // 3e. MUTANT: agentsThatCannotMoveDown counts "unknown" (dies on the list).
  test("a pack save is not blocked by an agent the rules could not judge", () => {
    const pack: MemberPack = {
      areas: { agents: "write" },
      agentCeiling: "folder",
    };
    const never = () => false;
    const failed = ceiling({
      ceilingAt: "folder",
      agent: agentAt("folder"),
      folder: FAILURE,
      runs: never,
    });
    expect(failed.c.agentsThatCannotMoveDown("casey", pack)).toEqual([]);
    // Enabling condition: a refusal it cannot run at Office for blocks.
    const refused = ceiling({
      ceilingAt: "folder",
      agent: agentAt("folder"),
      folder: REFUSAL,
      runs: never,
    });
    expect(
      refused.c.agentsThatCannotMoveDown("casey", pack).map((a) => a.id),
    ).toEqual(["a-folder"]);
  });
});
