// The demo's usage report and account usage.
import { addUsage, EMPTY_USAGE, withDemoSplits } from "../demo-usage-split.ts";
import type {
  UsageBucketWire,
  UsageReportWire,
} from "../../shared/contract-shapes.ts";
import { demoAccountUsageRows } from "../demo-account-usage.ts";
import { ApiError } from "../api.ts";
import { cronjobs, demoCronUsageById } from "./schedules.ts";
import { demoAgentIdOf, type DemoCall, NO_ROUTE, state } from "./state.ts";

// Each researcher: a lifetime of a few dollars, and a session only while it
// works (the busy ones are the odd-numbered researchers).
function demoResearcherUsage(): Record<
  string,
  { session: UsageBucketWire; lifetime: UsageBucketWire }
> {
  const out: Record<
    string,
    { session: UsageBucketWire; lifetime: UsageBucketWire }
  > = {};
  for (let n = 1; n <= 30; n++) {
    const tokens = 90_000 + ((n * 37) % 11) * 14_000;
    const lifetimeCost = Math.round(tokens * 0.042) / 1000;
    const sessionCost = n % 2 === 1 ? Math.round(tokens * 0.006) / 1000 : 0;
    out[demoAgentIdOf(`Researcher ${n}`)] = {
      session:
        sessionCost > 0
          ? {
              totalIn: Math.round(tokens / 7),
              cacheRead: Math.round(tokens / 10),
              cacheCreation: Math.round(tokens / 60),
              totalOut: Math.round(tokens / 50),
              costUSD: sessionCost,
            }
          : {
              totalIn: 0,
              cacheRead: 0,
              cacheCreation: 0,
              totalOut: 0,
              costUSD: 0,
            },
      lifetime: {
        totalIn: tokens,
        cacheRead: Math.round(tokens * 0.75),
        cacheCreation: Math.round(tokens / 10),
        totalOut: Math.round(tokens / 7),
        costUSD: lifetimeCost,
      },
    };
  }
  return out;
}

const DEMO_AGENT_USAGE: Record<
  string,
  { session: UsageBucketWire; lifetime: UsageBucketWire }
> = {
  // Thirty researchers make the swarm the room that costs the most.
  ...demoResearcherUsage(),
  "demo-swarm-coordinator": {
    session: {
      totalIn: 24_000,
      cacheRead: 18_000,
      cacheCreation: 3_000,
      totalOut: 3_600,
      costUSD: 0.94,
    },
    lifetime: {
      totalIn: 263_000,
      cacheRead: 205_000,
      cacheCreation: 24_000,
      totalOut: 35_000,
      costUSD: 9.86,
    },
  },
  "demo-dev-pm": {
    session: {
      totalIn: 42_000,
      cacheRead: 31_000,
      cacheCreation: 5_000,
      totalOut: 6_800,
      costUSD: 1.86,
    },
    lifetime: {
      totalIn: 621_000,
      cacheRead: 474_000,
      cacheCreation: 61_000,
      totalOut: 83_000,
      costUSD: 27.42,
    },
  },
  "demo-dev-worker-1": {
    session: {
      totalIn: 67_000,
      cacheRead: 49_000,
      cacheCreation: 8_000,
      totalOut: 9_400,
      costUSD: 3.91,
    },
    lifetime: {
      totalIn: 884_000,
      cacheRead: 681_000,
      cacheCreation: 92_000,
      totalOut: 118_000,
      costUSD: 52.18,
    },
  },
  "demo-dev-curator": {
    session: {
      totalIn: 18_000,
      cacheRead: 14_000,
      cacheCreation: 2_000,
      totalOut: 2_900,
      costUSD: 0.72,
    },
    lifetime: {
      totalIn: 312_000,
      cacheRead: 249_000,
      cacheCreation: 31_000,
      totalOut: 44_000,
      costUSD: 12.64,
    },
  },
  "demo-designer": {
    session: {
      totalIn: 25_000,
      cacheRead: 19_000,
      cacheCreation: 3_000,
      totalOut: 4_100,
      costUSD: 1.04,
    },
    lifetime: {
      totalIn: 401_000,
      cacheRead: 314_000,
      cacheCreation: 42_000,
      totalOut: 57_000,
      costUSD: 17.83,
    },
  },
  "demo-release": {
    session: {
      totalIn: 9_000,
      cacheRead: 7_000,
      cacheCreation: 1_000,
      totalOut: 1_300,
      costUSD: 0.39,
    },
    lifetime: {
      totalIn: 156_000,
      cacheRead: 124_000,
      cacheCreation: 16_000,
      totalOut: 21_000,
      costUSD: 6.31,
    },
  },
  "demo-support": {
    session: {
      totalIn: 31_000,
      cacheRead: 22_000,
      cacheCreation: 4_000,
      totalOut: 5_600,
      costUSD: 1.29,
    },
    lifetime: {
      totalIn: 278_000,
      cacheRead: 207_000,
      cacheCreation: 34_000,
      totalOut: 49_000,
      costUSD: 10.94,
    },
  },
  "demo-hiking-maps": {
    session: {
      totalIn: 9_000,
      cacheRead: 6_000,
      cacheCreation: 1_000,
      totalOut: 1_400,
      costUSD: 0.52,
    },
    lifetime: {
      totalIn: 88_000,
      cacheRead: 64_000,
      cacheCreation: 9_000,
      totalOut: 12_000,
      costUSD: 3.14,
    },
  },
  "demo-growth-pm": {
    session: {
      totalIn: 38_000,
      cacheRead: 28_000,
      cacheCreation: 4_000,
      totalOut: 6_100,
      costUSD: 1.52,
    },
    lifetime: {
      totalIn: 642_000,
      cacheRead: 488_000,
      cacheCreation: 66_000,
      totalOut: 87_000,
      costUSD: 38.27,
    },
  },
  "demo-security-auditor": {
    session: {
      totalIn: 29_000,
      cacheRead: 21_000,
      cacheCreation: 3_000,
      totalOut: 4_700,
      costUSD: 1.18,
    },
    lifetime: {
      totalIn: 433_000,
      cacheRead: 331_000,
      cacheCreation: 45_000,
      totalOut: 61_000,
      costUSD: 24.95,
    },
  },
  "demo-family-calendar": {
    session: {
      totalIn: 6_000,
      cacheRead: 4_000,
      cacheCreation: 1_000,
      totalOut: 1_100,
      costUSD: 0.31,
    },
    lifetime: {
      totalIn: 121_000,
      cacheRead: 92_000,
      cacheCreation: 13_000,
      totalOut: 17_000,
      costUSD: 4.86,
    },
  },
  "demo-finances": {
    session: {
      totalIn: 14_000,
      cacheRead: 10_000,
      cacheCreation: 2_000,
      totalOut: 3_800,
      costUSD: 0.81,
    },
    lifetime: {
      totalIn: 225_000,
      cacheRead: 171_000,
      cacheCreation: 24_000,
      totalOut: 39_000,
      costUSD: 8.72,
    },
  },
};

function demoUsageReport(): UsageReportWire {
  const snapshot = state.getState();
  const agents = snapshot.agents
    .map((agent) => {
      // The receptionist has no room: the lobby, like the real report.
      const room = snapshot.rooms.find(
        (candidate) => candidate.id === agent.roomId,
      );
      const usage = DEMO_AGENT_USAGE[agent.id] ?? {
        session: EMPTY_USAGE,
        lifetime: EMPTY_USAGE,
      };
      return {
        id: agent.id,
        name: agent.name,
        roomId: room?.id ?? agent.roomId,
        roomName: room?.name ?? "Lobby",
        ...usage,
      };
    })
    .sort((a, b) => b.lifetime.costUSD - a.lifetime.costUSD);
  const rooms = snapshot.rooms
    .map((room) => {
      const members = agents.filter((agent) => agent.roomId === room.id);
      return {
        id: room.id,
        name: room.name,
        deleted: false,
        session: members.reduce(
          (sum, agent) => addUsage(sum, agent.session),
          EMPTY_USAGE,
        ),
        lifetime: members.reduce(
          (sum, agent) => addUsage(sum, agent.lifetime),
          EMPTY_USAGE,
        ),
      };
    })
    .sort((a, b) => b.lifetime.costUSD - a.lifetime.costUSD);
  const cronUsage = cronjobs
    .map((job) => ({
      id: job.id,
      name: job.name,
      deleted: false,
      lifetime: demoCronUsageById.get(job.id) ?? EMPTY_USAGE,
    }))
    .sort((a, b) => b.lifetime.costUSD - a.lifetime.costUSD);
  const agentSession = agents.reduce(
    (sum, agent) => addUsage(sum, agent.session),
    EMPTY_USAGE,
  );
  const agentLifetime = agents.reduce(
    (sum, agent) => addUsage(sum, agent.lifetime),
    EMPTY_USAGE,
  );
  const cronLifetime = cronUsage.reduce(
    (sum, job) => addUsage(sum, job.lifetime),
    EMPTY_USAGE,
  );
  return withDemoSplits({
    scoped: false,
    agents,
    rooms,
    cronjobs: cronUsage,
    total: {
      session: agentSession,
      lifetime: addUsage(agentLifetime, cronLifetime),
    },
  });
}

export function usageRoutes(call: DemoCall): unknown {
  const { method, pathname, route } = call;
  const accountRow = pathname.match(/^\/api\/office\/account-usage\/([^/]+)$/);
  if (method === "GET" && accountRow) {
    const id = decodeURIComponent(accountRow[1]);
    const row = demoAccountUsageRows().find((r) => r.id === id);
    if (!row) throw new ApiError(404, "not_found", "");
    return row;
  }
  switch (route) {
    case "GET /api/office/account-usage":
      return { rows: demoAccountUsageRows() };
    case "GET /api/usage":
      return demoUsageReport();
  }
  return NO_ROUTE;
}
