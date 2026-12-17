// The ledger steps of the usage model (Ledger.tla) on the server's real
// functions: a usage ledger is one entry of an agent's sessions.json
// (server/persistence.ts) or of a schedule run's map
// (server/cronjob-persistence.ts). trace.ts writes the steps of random op
// sequences as TLA+ lines for Trace.tla; conformance.test.ts runs the same
// sequences on the agent side and the run side and compares them.
//
// One token value stands for the four token fields: every step sends it to
// all four, and the readers throw when the four differ. Costs are integers.
// Every report carries a usage split (server/usage-split.ts) for one starter:
// its starter sum is Ledger.tla's `split`.

import {
  accumulateSessionUsage,
  loadSessionsMap,
  persistSessionFork,
  rollSessionUsageOnResume,
  setRestoredResumeCost,
  type PersistedUsage,
  type RestoredCostUSD,
} from "../../server/persistence.ts";
import type {
  PersistedSplit,
  SplitWrite,
} from "../../server/usage-split-ledger.ts";
import { readAgentUsage } from "../../server/usage-report.ts";

export type Op =
  | {
      op: "acc";
      s: string;
      tok: number;
      cost: number;
      mode: "cumulative" | "turn";
      uid: string | null;
    }
  | { op: "roll"; s: string; restored: RestoredCostUSD }
  // The restored cost read after a roll, before the run's first report.
  | { op: "refine"; s: string; restored: number }
  // A fork: a new entry that counts from zero (server/session-usage.ts).
  | { op: "fork"; s: string; parent: string };

export interface U {
  tok: number;
  cost: number;
}

// Ledger.tla's record; null stands for NoUsage, NoBase and NoId.
export interface Ledger {
  cur: U | null;
  prior: U | null;
  base: number | null;
  lastId: string | null;
  // The split's starter sum; null when the entry has no split.
  split: U | null;
}

export interface Lifetime {
  totalIn: number;
  cacheRead: number;
  cacheCreation: number;
  totalOut: number;
  costUSD: number;
}

export interface RawEntry {
  usage?: PersistedUsage;
  priorRunsUsage?: PersistedUsage;
  resumeCostBaseUSD?: number;
  lastAccountedUsageId?: string;
  split?: PersistedSplit;
  forkBaseUsage?: PersistedUsage;
  usageSnapshots?: unknown[];
}

// One side's real functions: the agent's or a schedule run's.
export interface LedgerSide {
  accumulate(
    s: string,
    tokens: Omit<PersistedUsage, "costUSD">,
    cost: number,
    accounting: { costMode?: "turn"; usageId?: string },
    split: SplitWrite,
  ): unknown;
  roll(s: string, restored: RestoredCostUSD): void;
  refine(s: string, restored: number): void;
  fork(child: string, parent: string): void;
  entries(): Record<string, RawEntry>;
  lifetime(): Lifetime;
}

// The agent side: sessions.json of `agentId` under the state root.
export function agentSide(agentId: string): LedgerSide {
  return {
    accumulate: (s, t, cost, accounting, split) =>
      accumulateSessionUsage(agentId, s, t, cost, accounting, split),
    roll: (s, restored) => rollSessionUsageOnResume(agentId, s, restored),
    refine: (s, restored) => setRestoredResumeCost(agentId, s, restored),
    // As agent-manager.ts editMessage calls it for a fork.
    fork: (child, parent) =>
      persistSessionFork(agentId, child, parent, "fork-point", null, "/tmp"),
    entries: () => loadSessionsMap(agentId),
    lifetime: () => readAgentUsage(agentId, null).lifetime,
  };
}

const tokens = (tok: number): Omit<PersistedUsage, "costUSD"> => ({
  inputTokens: tok,
  outputTokens: tok,
  cacheReadInputTokens: tok,
  cacheCreationInputTokens: tok,
});

// The split every report carries: the starter is one of the five, and the
// counters and estimates are not in the model.
export const SPLIT_WRITE: SplitWrite = {
  starter: "agent",
  delta: {
    officeCalls: 0,
    agentMessageCalls: 0,
    office: { in: 0, out: 0 },
    agentMessages: { in: 0, out: 0 },
    context: { officeChars: 0, messageChars: 0 },
  },
};

// The split's starter sum, with the in fields (input, cache read, cache
// creation) three times the out field.
export function splitU(split: PersistedSplit, where: string): U {
  let tokIn = 0;
  let tokOut = 0;
  let cost = 0;
  for (const s of Object.values(split.startedBy)) {
    tokIn += s.in;
    tokOut += s.out;
    cost += s.costUSD;
  }
  if (tokIn !== 3 * tokOut)
    throw new Error(
      `${where}: split token fields differ: ${JSON.stringify(split)}`,
    );
  return { tok: tokOut, cost };
}

export function toU(u: PersistedUsage, where: string): U {
  const t = u.inputTokens;
  if (
    u.outputTokens !== t ||
    u.cacheReadInputTokens !== t ||
    u.cacheCreationInputTokens !== t
  )
    throw new Error(
      `${where}: the four token fields differ: ${JSON.stringify(u)}`,
    );
  return { tok: t, cost: u.costUSD };
}

export function toLedger(e: RawEntry, where: string): Ledger {
  // Older servers wrote these and the readers ignore them now; a server
  // that writes one again takes a step the model does not hold.
  if (e.forkBaseUsage !== undefined || e.usageSnapshots !== undefined)
    throw new Error(`${where}: fork base or snapshots in ${JSON.stringify(e)}`);
  return {
    cur: e.usage ? toU(e.usage, `${where}.usage`) : null,
    prior: e.priorRunsUsage ? toU(e.priorRunsUsage, `${where}.prior`) : null,
    base: e.resumeCostBaseUSD ?? null,
    lastId: e.lastAccountedUsageId ?? null,
    split: e.split ? splitU(e.split, `${where}.split`) : null,
  };
}

export function toLedgers(
  entries: Record<string, RawEntry>,
  where: string,
): Record<string, Ledger> {
  const out: Record<string, Ledger> = {};
  for (const [s, e] of Object.entries(entries))
    out[s] = toLedger(e, `${where}[${s}]`);
  return out;
}

export function lifetimeU(l: Lifetime, where: string): U {
  const t = l.totalOut;
  if (l.totalIn !== 3 * t || l.cacheRead !== t || l.cacheCreation !== t)
    throw new Error(
      `${where}: lifetime token fields differ: ${JSON.stringify(l)}`,
    );
  return { tok: t, cost: l.costUSD };
}

// Runs one op on a side.
export function runOp(side: LedgerSide, op: Op): void {
  switch (op.op) {
    case "acc":
      side.accumulate(
        op.s,
        tokens(op.tok),
        op.cost,
        {
          ...(op.mode === "turn" ? { costMode: "turn" as const } : {}),
          ...(op.uid !== null ? { usageId: op.uid } : {}),
        },
        SPLIT_WRITE,
      );
      return;
    case "roll":
      side.roll(op.s, op.restored);
      return;
    case "refine":
      side.refine(op.s, op.restored);
      return;
    case "fork":
      side.fork(op.s, op.parent);
      return;
  }
}

// A random op sequence on small values: a root session, new sessions (a
// clear or a handoff), forks, reports in both cost modes with repeated
// usage ids, rolls with every kind of restored cost, and refines. A cumulative cost
// is free (it may go down), so the re-anchor runs too. A roll and a refine
// only target a session with an entry: the code no-ops on an absent one.
export function randomOps(r: () => number, maxLen = 10): Op[] {
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)];
  const known: string[] = [];
  let fresh = 0;
  const ops: Op[] = [];
  const len = 1 + Math.floor(r() * maxLen);
  for (let i = 0; i < len; i++) {
    const x = r();
    if (known.length > 0 && x < 0.1) {
      // The restored cost read after a roll; a known session only, as for a
      // roll (the code no-ops on an absent one).
      ops.push({
        op: "refine",
        s: pick(known),
        restored: pick([0, 1, 2, 3, 4, 5, 6] as const),
      });
    } else if (known.length > 0 && x < 0.3) {
      ops.push({
        op: "roll",
        s: pick(known),
        restored: pick([null, "last-reported", 0, 1, 2, 3, 4, 5, 6] as const),
      });
    } else if (known.length > 0 && x < 0.4) {
      const s = `f${++fresh}`;
      ops.push({ op: "fork", s, parent: pick(known) });
      known.push(s);
    } else {
      const s = known.length === 0 || r() < 0.1 ? `s${++fresh}` : pick(known);
      if (!known.includes(s)) known.push(s);
      ops.push({
        op: "acc",
        s,
        tok: Math.floor(r() * 4),
        cost: Math.floor(r() * 7),
        mode: r() < 0.5 ? "cumulative" : "turn",
        uid: pick([null, "u1", "u2"]),
      });
    }
  }
  return ops;
}

// The code branches an op took, read off the ledgers before and after it.
// trace.ts and conformance.test.ts require each of BRANCHES at least once, so
// a change of the generator cannot drop a branch from the checks unseen.
export const BRANCHES = [
  "acc:overwrite",
  "acc:reanchor",
  "acc:turn",
  "acc:dedupe",
  "roll:null",
  "roll:last-reported",
  "roll:min-restored",
  "roll:min-last",
  "roll:rolled",
  "roll:zero-skip",
  "refine:min-restored",
  "refine:min-last",
  "refine:zero-usage",
  "refine:skip",
  "fork",
] as const;

export function branchesOf(
  op: Op,
  before: Ledger | undefined,
  after: Ledger,
): string[] {
  const b = before ?? {
    cur: null,
    prior: null,
    base: null,
    lastId: null,
    split: null,
  };
  const out: string[] = [];
  if (op.op === "fork") return ["fork"];
  if (op.op === "acc") {
    if (op.mode === "turn") {
      out.push(
        op.uid !== null && b.lastId === op.uid ? "acc:dedupe" : "acc:turn",
      );
    } else if (b.base === null) out.push("acc:overwrite");
    else if (after.base !== b.base) out.push("acc:reanchor");
    return out;
  }
  const last = (b.base ?? 0) + (b.cur?.cost ?? 0);
  if (op.op === "refine") {
    if (b.cur !== null && (b.cur.tok > 0 || b.cur.cost !== 0))
      return ["refine:skip"];
    if (b.cur !== null) out.push("refine:zero-usage");
    out.push(op.restored < last ? "refine:min-restored" : "refine:min-last");
    return out;
  }
  if (op.restored === null) out.push("roll:null");
  else if (op.restored === "last-reported") out.push("roll:last-reported");
  else out.push(op.restored < last ? "roll:min-restored" : "roll:min-last");
  if (b.cur !== null) {
    if (b.cur.tok === 0 && b.cur.cost === 0) out.push("roll:zero-skip");
    else out.push("roll:rolled");
  }
  return out;
}
