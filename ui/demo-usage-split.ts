// The demo office's usage report helpers, and a made-up usage split for each
// agent (server/usage-split.ts), so the usage view shows its split tables.
import type {
  UsageBucketWire,
  UsageReportWire,
  UsageSplitWire,
} from "../shared/contract-shapes.ts";
import { TURN_STARTER_ORDER } from "../shared/usage-split-shares.ts";

export const EMPTY_USAGE: UsageBucketWire = {
  totalIn: 0,
  cacheRead: 0,
  cacheCreation: 0,
  totalOut: 0,
  costUSD: 0,
};

export function addUsage(
  a: UsageBucketWire,
  b: UsageBucketWire,
): UsageBucketWire {
  return {
    totalIn: a.totalIn + b.totalIn,
    cacheRead: a.cacheRead + b.cacheRead,
    cacheCreation: a.cacheCreation + b.cacheCreation,
    totalOut: a.totalOut + b.totalOut,
    costUSD: Number((a.costUSD + b.costUSD).toFixed(2)),
  };
}

// A fixed split per agent, from its id and lifetime usage.
function demoSplit(
  id: string,
  life: UsageBucketWire,
): UsageSplitWire | undefined {
  if (life.totalIn + life.totalOut === 0) return undefined;
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const f = (n: number) => ((h >>> n) % 1000) / 1000;
  const officeIn = 0.08 + 0.3 * f(1);
  const officeOut = 0.1 + 0.35 * f(3);
  const msgShare = 0.25 + 0.4 * f(5);
  const shares = {
    agent: 0.15 + 0.5 * f(7),
    schedule: 0.1 * f(9),
    outside: 0.02,
    office: 0.04 * f(11),
    member: 0,
  };
  shares.member =
    1 - shares.agent - shares.schedule - shares.outside - shares.office;
  const calls = Math.round(life.totalOut / 900);
  const startedBy = {} as UsageSplitWire["startedBy"];
  for (const s of TURN_STARTER_ORDER)
    startedBy[s] = {
      in: Math.round(life.totalIn * shares[s]),
      out: Math.round(life.totalOut * shares[s]),
      costUSD: Number((life.costUSD * shares[s]).toFixed(2)),
    };
  return {
    officeCalls: calls,
    agentMessageCalls: Math.round(calls * msgShare),
    office: {
      in: Math.round(life.totalIn * officeIn),
      out: Math.round(life.totalOut * officeOut),
    },
    agentMessages: {
      in: Math.round(life.totalIn * officeIn * msgShare),
      out: Math.round(life.totalOut * officeOut * msgShare),
    },
    startedBy,
  };
}

function addSplits(a: UsageSplitWire, b: UsageSplitWire): UsageSplitWire {
  const startedBy = {} as UsageSplitWire["startedBy"];
  for (const s of TURN_STARTER_ORDER)
    startedBy[s] = {
      in: a.startedBy[s].in + b.startedBy[s].in,
      out: a.startedBy[s].out + b.startedBy[s].out,
      costUSD: Number(
        (a.startedBy[s].costUSD + b.startedBy[s].costUSD).toFixed(2),
      ),
    };
  return {
    officeCalls: a.officeCalls + b.officeCalls,
    agentMessageCalls: a.agentMessageCalls + b.agentMessageCalls,
    office: {
      in: a.office.in + b.office.in,
      out: a.office.out + b.office.out,
    },
    agentMessages: {
      in: a.agentMessages.in + b.agentMessages.in,
      out: a.agentMessages.out + b.agentMessages.out,
    },
    startedBy,
  };
}

// The report with a split for each agent with usage, and their sum as the
// total's.
export function withDemoSplits(report: UsageReportWire): UsageReportWire {
  const agents = report.agents.map((row) => {
    const split = demoSplit(row.id, row.lifetime);
    return split ? { ...row, split } : row;
  });
  const splits = agents.flatMap((row) => (row.split ? [row.split] : []));
  const split = splits.length > 0 ? splits.reduce(addSplits) : undefined;
  return {
    ...report,
    agents,
    total: { ...report.total, ...(split && { split }) },
  };
}
