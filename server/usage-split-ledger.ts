// The stored usage split of a session entry and its ledger write. The rules:
// server/usage-split.ts. Kept apart so that the ledger code
// (server/persistence.ts) does not load the office-call parser.
import type { TurnStarter, UsageSplitWire } from "../shared/contract-shapes.ts";
import { TURN_STARTER_ORDER } from "../shared/usage-split-shares.ts";

export type { TurnStarter } from "../shared/contract-shapes.ts";

export const TURN_STARTERS = TURN_STARTER_ORDER;

export interface InOut {
  in: number;
  out: number;
}

// The office text in the conversation's context, in characters: what the
// input estimate reads. Not shown.
export interface SplitContext {
  officeChars: number;
  messageChars: number;
}

// `split` of a session entry, beside `usage` (server/persistence.ts and
// server/cronjob-persistence.ts).
export interface PersistedSplit {
  startedBy: Record<TurnStarter, InOut & { costUSD: number }>;
  officeCalls: number;
  agentMessageCalls: number;
  office: InOut;
  agentMessages: InOut;
  context?: SplitContext;
}

// What one ledger write adds: the counters and estimates since the last
// write, and the context now (it replaces the stored one).
export interface SplitDelta {
  officeCalls: number;
  agentMessageCalls: number;
  office: InOut;
  agentMessages: InOut;
  context: SplitContext;
}

// The split part of a ledger write: the turn's starter takes the report's
// tokens and cost delta.
export interface SplitWrite {
  starter: TurnStarter;
  delta: SplitDelta;
}

// --- The stored split ---------------------------------------------------------

export function emptySplit(): PersistedSplit {
  const startedBy = {} as PersistedSplit["startedBy"];
  for (const s of TURN_STARTERS) startedBy[s] = { in: 0, out: 0, costUSD: 0 };
  return {
    startedBy,
    officeCalls: 0,
    agentMessageCalls: 0,
    office: { in: 0, out: 0 },
    agentMessages: { in: 0, out: 0 },
  };
}

export function addInOut(dst: InOut, src: InOut): void {
  dst.in += src.in;
  dst.out += src.out;
}

// Adds the counted fields; the context is not a sum and stays out.
export function addSplit(dst: PersistedSplit, src: PersistedSplit): void {
  for (const s of TURN_STARTERS) {
    const from = src.startedBy?.[s];
    if (!from) continue;
    addInOut(dst.startedBy[s], from);
    dst.startedBy[s].costUSD += from.costUSD;
  }
  dst.officeCalls += src.officeCalls ?? 0;
  dst.agentMessageCalls += src.agentMessageCalls ?? 0;
  if (src.office) addInOut(dst.office, src.office);
  if (src.agentMessages) addInOut(dst.agentMessages, src.agentMessages);
}

// The entry's split after a ledger write that added `tokens` and `costDelta`.
export function applySplitWrite(
  stored: PersistedSplit | undefined,
  write: SplitWrite,
  tokens: {
    inputTokens: number;
    outputTokens: number;
    cacheReadInputTokens: number;
    cacheCreationInputTokens: number;
  },
  costDelta: number,
): PersistedSplit {
  const next = emptySplit();
  if (stored) addSplit(next, stored);
  const by = next.startedBy[write.starter];
  by.in +=
    tokens.inputTokens +
    tokens.cacheReadInputTokens +
    tokens.cacheCreationInputTokens;
  by.out += tokens.outputTokens;
  by.costUSD += costDelta;
  const d = write.delta;
  next.officeCalls += d.officeCalls;
  next.agentMessageCalls += d.agentMessageCalls;
  addInOut(next.office, d.office);
  addInOut(next.agentMessages, d.agentMessages);
  next.context = { ...d.context };
  return next;
}

// The lifetime split of a set of entries; undefined when none has one.
export function sumSplits(
  entries: Iterable<{ split?: PersistedSplit }>,
): PersistedSplit | undefined {
  let total: PersistedSplit | undefined;
  for (const entry of entries) {
    if (!entry.split) continue;
    total ??= emptySplit();
    addSplit(total, entry.split);
  }
  return total;
}

// What GET /api/usage shows: the counted fields, not the context.
export function splitWire(split: PersistedSplit): UsageSplitWire {
  const sum = emptySplit();
  addSplit(sum, split);
  const { context: _context, ...wire } = sum;
  return wire;
}
