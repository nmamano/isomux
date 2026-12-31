// How an agent's usage is counted: the real ledger functions of server/persistence.ts, the report's lifetime of server/usage-report.ts and
// the Codex meter, under resumes, kills, forks and failed writes. The TLA+ original is formal/usage/Usage.tla (Ledger.tla is the code itself).
import {
  accumulateSessionUsage,
  loadSessionsMap,
  persistSessionFork,
  rollSessionUsageOnResume,
  setRestoredResumeCost,
} from "../../../server/persistence.ts";
import { readAgentUsage } from "../../../server/usage-report.ts";
import { sessionUsageTotal } from "../../../server/session-usage.ts";
import { CodexContextMeter } from "../../../server/backends/codex/context-meter.ts";
import { disk } from "../stand-ins/fs.ts";

// The configuration.
const ENGINE: string = "claude";
const MAX_TURNS: number = 2;
const MAX_STARTS: number = 3;
const WRITE_FAIL: boolean = false;
const READ_FAIL: boolean = false;
const OFFICE_NULL: boolean = false; // the office reads no restored cost while the CLI does
const REDELIVER: boolean = false; // OpenCode reports a completion again

type Session = "s1" | "s2";
type Outcome = "ok" | "writeFails" | "readFails";
type StartFault =
  | "none"
  | "rollWrite"
  | "rollRead"
  | "refineWrite"
  | "refineRead"
  | "noAnswer"
  | "later";
type Usage = { tok: number; cost: number };
// A report on its way: what it says, and what its turn used.
type Report = {
  tok: number;
  cost: number;
  id: string;
  used: Usage;
  replay: boolean;
};
const AGENT = "a";
const PER_TURN = ENGINE === "opencode";
const RESTORED = ENGINE === "claude" ? ("last-reported" as const) : null;

let created: Session[] = ["s1"];
let ran: Session[] = []; // the next process of these sessions is a resume
let alive: Session | null = null;
let pending: Report | null = null;
let last: {
  s1: { report: Report; lost: boolean } | null;
  s2: { report: Report; lost: boolean } | null;
} = { s1: null, s2: null };
let turns = 0;
let starts = 0;
// The engine: the Claude process's counter and each transcript's last cost-state, and the Codex thread totals.
let counter = 0;
let costState = { s1: 0, s2: 0 };
let total = { s1: 0, s2: 0 };
let meter: CodexContextMeter | null = null;
let metered = 0;
// What really happened.
let counted = { s1: 0, s2: 0 }; // the counter value up to which the ledger has counted
let spent: { s1: Usage; s2: Usage } = {
  s1: { tok: 0, cost: 0 },
  s2: { tok: 0, cost: 0 },
};
let gap: Usage = { tok: 0, cost: 0 };
let dropped = false;

const tokens = (tok: number) => ({
  inputTokens: tok,
  outputTokens: tok,
  cacheReadInputTokens: tok,
  cacheCreationInputTokens: tok,
});
const split = {
  starter: "agent" as const,
  delta: {
    officeCalls: 0,
    agentMessageCalls: 0,
    office: { in: 0, out: 0 },
    agentMessages: { in: 0, out: 0 },
    context: { officeChars: 0, messageChars: 0 },
  },
};
const lifetime = () => {
  const all = readAgentUsage(AGENT, null).lifetime;
  return { tok: all.totalOut, cost: all.costUSD };
};
// One write of the ledger, with a disk that may fail.
const onDisk = (outcome: Outcome, write: () => void) => {
  const before = lifetime();
  disk.failWrite = outcome === "writeFails";
  disk.failRead = outcome === "readFails";
  let stopped = false;
  try {
    write();
  } catch {
    stopped = true;
  }
  disk.failWrite = false;
  disk.failRead = false;
  const after = lifetime();
  if (after.tok < before.tok || after.cost < before.cost) dropped = true;
  return !stopped;
};
// Only a file that is there can fail to be read.
const isAllowed = (outcome: Outcome) =>
  outcome === "ok" ||
  (outcome === "writeFails"
    ? WRITE_FAIL
    : READ_FAIL && Object.keys(disk.files).length > 0);
const outcomeOf = (fault: StartFault, step: "roll" | "refine"): Outcome =>
  fault === `${step}Write`
    ? "writeFails"
    : fault === `${step}Read`
      ? "readFails"
      : "ok";

export const start = (session: Session, fault: StartFault) => {
  if (alive || !created.includes(session) || starts === MAX_STARTS) return;
  const resumes = ran.includes(session);
  const refines =
    resumes &&
    ENGINE === "claude" &&
    fault !== "later" &&
    !fault.startsWith("roll");
  if (fault === "noAnswer" && !(OFFICE_NULL && refines)) return;
  if (fault.startsWith("roll") && !resumes) return;
  if (fault.startsWith("refine") && !refines) return;
  const rollOutcome = outcomeOf(fault, "roll");
  const refineOutcome = outcomeOf(fault, "refine");
  if (!isAllowed(rollOutcome) || !isAllowed(refineOutcome)) return;
  starts = starts + 1;
  // agent-manager.ts createSession: the roll, then the cost that the CLI restores.
  if (
    resumes &&
    !onDisk(rollOutcome, () =>
      rollSessionUsageOnResume(AGENT, session, RESTORED),
    )
  )
    return;
  if (
    refines &&
    fault !== "noAnswer" &&
    !onDisk(refineOutcome, () =>
      setRestoredResumeCost(AGENT, session, costState[session]),
    )
  )
    return;
  if (fault === "later") return;
  alive = session;
  counter = costState[session];
  counted = {
    ...counted,
    [session]: Math.min(counted[session], costState[session]),
  };
  if (!resumes) ran = [...ran, session];
  if (ENGINE === "codex") {
    metered = 0;
    meter = new CodexContextMeter(
      { resumed: resumes, modelFamily: "m" },
      (event) => {
        if (event.kind === "usage_update")
          metered = event.tokenUsage.outputTokens;
      },
    );
  }
};

const breakdown = (tok: number) => ({
  totalTokens: 3 * tok,
  inputTokens: 2 * tok,
  cachedInputTokens: tok,
  outputTokens: tok,
  reasoningOutputTokens: 0,
});
const codexSays = (turnId: string, all: number, turn: number) => {
  meter!.update({
    threadId: "t",
    turnId,
    tokenUsage: {
      total: breakdown(all),
      last: breakdown(turn),
      modelContextWindow: null,
    },
  } as never);
  return metered;
};

// Codex sends the last usage of a resumed thread again, under an old turn.
export const replay = () => {
  if (ENGINE !== "codex" || !alive || pending || total[alive] === 0) return;
  pending = {
    tok: codexSays("old", total[alive], 1),
    cost: 0,
    id: "",
    used: { tok: 0, cost: 0 },
    replay: true,
  };
};

export const turn = (tok: 0 | 1, cost: 0 | 1) => {
  if (
    !alive ||
    pending ||
    turns === MAX_TURNS ||
    (ENGINE === "codex" && cost > 0)
  )
    return;
  turns = turns + 1;
  const used = { tok, cost };
  spent = {
    ...spent,
    [alive]: { tok: spent[alive].tok + tok, cost: spent[alive].cost + cost },
  };
  const id = `u${turns}`;
  if (ENGINE === "claude") {
    counter = counter + cost;
    pending = { tok, cost: counter, id: "", used, replay: false };
  } else if (ENGINE === "codex") {
    total = { ...total, [alive]: total[alive] + tok };
    meter!.ownTurnStarted(id);
    pending = {
      tok: codexSays(id, total[alive], tok),
      cost: 0,
      id: "",
      used,
      replay: false,
    };
  } else pending = { tok, cost, id, used, replay: false };
};

const accumulate = (session: Session, report: Report, outcome: Outcome) =>
  onDisk(outcome, () => {
    accumulateSessionUsage(
      AGENT,
      session,
      tokens(report.tok),
      report.cost,
      PER_TURN ? { costMode: "turn", usageId: report.id } : undefined,
      split,
    );
  });
const lose = (used: Usage) => {
  gap = {
    tok: gap.tok + used.tok,
    cost: gap.cost + (PER_TURN ? used.cost : 0),
  };
};

export const deliver = (outcome: Outcome) => {
  if (!alive || !pending || !isAllowed(outcome)) return;
  const report = pending;
  pending = null;
  accumulate(alive, report, outcome);
  if (outcome !== "ok") lose(report.used);
  else if (ENGINE === "claude") counted = { ...counted, [alive]: report.cost };
  if (ENGINE === "opencode")
    last = { ...last, [alive]: { report, lost: outcome !== "ok" } };
};

export const deliverAgain = (outcome: Outcome) => {
  if (!REDELIVER || !alive || pending || !last[alive] || !isAllowed(outcome))
    return;
  const { report, lost } = last[alive]!;
  accumulate(alive, report, outcome);
  if (!lost || outcome !== "ok") return;
  gap = { tok: gap.tok - report.used.tok, cost: gap.cost - report.used.cost };
  last = { ...last, [alive]: { report, lost: false } };
};

export const loseReport = () => {
  if (!pending) return;
  lose(pending.used);
  pending = null;
};

export const writeCostState = () => {
  if (ENGINE === "claude" && alive)
    costState = { ...costState, [alive]: counter };
};

export const end = (how: "clean" | "killed") => {
  if (!alive) return;
  if (how === "clean") writeCostState();
  if (pending) lose(pending.used);
  if (ENGINE === "claude")
    gap = {
      ...gap,
      cost: gap.cost + counter - Math.max(counted[alive], costState[alive]),
    };
  pending = null;
  alive = null;
  meter = null;
};

// A fork of the first session, or a fresh session (a clear or a handoff).
export const newSession = (how: "fork" | "fresh", outcome: Outcome) => {
  if (alive || created.includes("s2") || !isAllowed(outcome)) return;
  if (how === "fork" ? !ran.includes("s1") : outcome !== "ok") return;
  created = [...created, "s2"];
  if (how === "fresh") return;
  onDisk(outcome, () => persistSessionFork(AGENT, "s2", "s1", "m", null, "/w"));
  ran = [...ran, "s2"];
  total = { ...total, s2: total.s1 };
};

const entries = () =>
  Object.entries(loadSessionsMap(AGENT)) as [Session, any][];
const waiting = (session: Session) =>
  alive === session
    ? counter - counted[session]
    : Math.max(costState[session], counted[session]) - counted[session];
export const noDoubleCount = (): boolean => {
  const all = lifetime();
  return (
    all.tok <= spent.s1.tok + spent.s2.tok &&
    all.cost <= spent.s1.cost + spent.s2.cost &&
    entries().every(([session, entry]) => {
      const sum = sessionUsageTotal(entry);
      return (
        sum.totalOut <= spent[session].tok && sum.costUSD <= spent[session].cost
      );
    })
  );
};
export const countedOnce = (): boolean => {
  if (OFFICE_NULL) return true; // a cost can be counted too low there, never twice (formal/usage/README.md, A5)
  const all = lifetime();
  const onItsWay = {
    tok: pending?.used.tok ?? 0,
    cost:
      ENGINE === "claude"
        ? waiting("s1") + waiting("s2")
        : PER_TURN
          ? (pending?.used.cost ?? 0)
          : 0,
  };
  return (
    all.tok === spent.s1.tok + spent.s2.tok - gap.tok - onItsWay.tok &&
    all.cost === spent.s1.cost + spent.s2.cost - gap.cost - onItsWay.cost
  );
};
export const splitMatchesTotal = (): boolean =>
  entries().every(([, entry]) => {
    const sum = sessionUsageTotal(entry);
    const by = entry.split?.startedBy.agent ?? { out: 0, costUSD: 0 };
    return by.out === sum.totalOut && by.costUSD === sum.costUSD;
  });
export const lifetimeNeverDrops = (): boolean => !dropped;
