// The usage split (GitHub #109): what an agent's tokens went to (calls to the
// office, and of those, messages between agents) and who started the turns
// that spent them. Shown per agent and for the office in the usage view,
// GET /api/usage and /isomux-usage, lifetime only.
//
// The ledger. Each session entry (an agent's sessions.json, a schedule run's
// sessions map) holds a `split` beside `usage`, written by the same ledger
// write (accumulateSessionUsage, accumulateRunSessionUsage) after its dedupe.
// The turn's starter takes what the write adds to the entry: the report's
// tokens and the cost the entry gained (next.costUSD - prev.costUSD). The
// split is never rolled on a resume: every field is a running sum of deltas,
// so a roll would only move numbers between two buckets with the same sum.
// So per entry, Σ startedBy == priorRunsUsage + usage, less what the entry
// held before its first split write (turns before this split existed are not
// split; nothing backfills them). A cumulative cost that goes down with no
// resume base (the overwrite branch) gives a negative delta: it lands as it
// is, unclamped, or the sum would break. A deduped write writes nothing, and
// the caller keeps the counters and estimates for its next write. A write
// that fails loses the report's tokens and their starter share together.
//
// Who started a turn: set at the turn's start (RunAgentTurnOpts.starter); a
// flush takes it from its queue items (starterOfItems). An engine's own turn
// (a background task's wake) and a usage report between turns count for the
// last starter. A schedule run is the schedule's.
//
// Office calls: the front door counts each request of an agent's token, or a
// schedule run's token, to an /api route, at any status, scripts and
// subagents included, and each tool call of the office's MCP server. A
// message is POST /api/agents/:id/messages.
//
// Tokens per model call (the model_call event of each engine, main thread
// only: a subagent's model calls count as work). Codex and OpenCode report
// each call's output; Claude Code reports only the output of the turn (its
// messages carry the usage of the call's start), so on Claude each call takes
// a part of the turn's output by its visible size. Output: a call with at least
// one tool call, all to the office, counts in full (its text too); a call with
// no tool call is work; any other call splits by the characters of its visible
// blocks (text, and each tool call's input as JSON). Thinking is left out: an
// engine streams it empty, summarized or whole, so it would weigh differently
// per engine; the ratio applies to the call's whole output, reasoning
// included. Messages take the same rule over the message calls.
// Input: the office text in the context (office call
// commands and replies, and messages from other agents) at a quarter token per
// character, per call, at most the call's input. A share of the conversation's
// characters would read high, because the server never sees the engine's own
// prompt and tool list. Known biases: JSON is about 3 characters a token and
// CJK about 1, so the estimate reads low for them; Codex shortens long command
// output in the model's context and Claude Code can clear old tool results,
// so a long office reply reads high. The cap at the call's input limits both.
// A compaction empties the office text (the summary counts as work).
import type { NormalizedEvent } from "./backends/types.ts";
import type { QueuedMessage } from "../shared/types.ts";
import type { TurnStarter } from "../shared/contract-shapes.ts";
import { shellIsomuxRequest } from "../ui/log-view/isomux-curl.ts";
import {
  addInOut,
  applySplitWrite,
  type InOut,
  type PersistedSplit,
  type SplitContext,
  type SplitDelta,
  type SplitWrite,
} from "./usage-split-ledger.ts";

export * from "./usage-split-ledger.ts";

export interface OfficeCallCount {
  officeCalls: number;
  agentMessageCalls: number;
}

const MESSAGE_OP = "agents.sendMessage";
const MESSAGE_PATH = /^\/api\/agents\/[^/?]+\/messages(?:\?|$)/;
const CHARS_PER_TOKEN = 4;
// An office call through the office's MCP server (an agent below Standard):
// mcp__isomux__<tool> on Claude and Codex, isomux_<tool> on OpenCode. The
// files server (isomux_files) is not the office.
const OFFICE_MCP_TOOL = /^(?:mcp__isomux__|isomux_(?!files_))(.+)$/;
const MESSAGE_MCP_TOOL = "send_message";

function itemStarter(m: QueuedMessage): TurnStarter {
  if (
    m.limitResume ||
    m.fallbackContinue ||
    m.restartWake ||
    m.handoff ||
    m.notice
  )
    return "office";
  if (m.scheduledFor !== undefined) return "schedule";
  switch (m.sender.kind) {
    case "user":
      return "member";
    case "agent":
      return "agent";
    case "cronjob":
      return "schedule";
    default:
      return "outside";
  }
}

// A batch counts for the member when any of its items is a member's message,
// else for its first item's starter.
export function starterOfItems(items: readonly QueuedMessage[]): TurnStarter {
  const starters = items.map(itemStarter);
  if (starters.includes("member")) return "member";
  return starters[0] ?? "office";
}

// --- Office calls -----------------------------------------------------------

const officeCalls = new Map<string, OfficeCallCount>();

// The counter key of an office call: an agent's id, or `run:<cronjobId>:
// <runId>` for a schedule run. Null for any other caller.
export function officeCallKey(identity: {
  scope: string;
  agentId?: string;
  cronjobId?: string;
  runId?: string;
}): string | null {
  if (identity.scope === "agent") return identity.agentId || null;
  if (identity.scope === "cron-run" && identity.cronjobId && identity.runId)
    return runOfficeCallKey(identity.cronjobId, identity.runId);
  return null;
}

export function runOfficeCallKey(cronjobId: string, runId: string): string {
  return `run:${cronjobId}:${runId}`;
}

export function noteOfficeCall(key: string, opId: string): void {
  const count = officeCalls.get(key) ?? {
    officeCalls: 0,
    agentMessageCalls: 0,
  };
  count.officeCalls++;
  if (opId === MESSAGE_OP) count.agentMessageCalls++;
  officeCalls.set(key, count);
}

// The calls counted for `key` since the last take; the count starts again.
export function takeOfficeCalls(key: string): OfficeCallCount {
  const count = officeCalls.get(key);
  officeCalls.delete(key);
  return count ?? { officeCalls: 0, agentMessageCalls: 0 };
}

// Gives back a count whose write did not happen.
export function putBackOfficeCalls(key: string, count: OfficeCallCount): void {
  if (count.officeCalls === 0 && count.agentMessageCalls === 0) return;
  const now = officeCalls.get(key) ?? { officeCalls: 0, agentMessageCalls: 0 };
  now.officeCalls += count.officeCalls;
  now.agentMessageCalls += count.agentMessageCalls;
  officeCalls.set(key, now);
}

// --- The tracker ----------------------------------------------------------------

type Kind = "office" | "message" | "work";

interface Blocks {
  text: number;
  office: number;
  message: number;
  work: number;
  officeTools: number;
  messageTools: number;
  workTools: number;
  // Office and message command characters (and the replies that came before
  // the call's report), which join the context once the call that wrote them
  // is known.
  officeChars: number;
  messageChars: number;
}

const noBlocks = (): Blocks => ({
  text: 0,
  office: 0,
  message: 0,
  work: 0,
  officeTools: 0,
  messageTools: 0,
  workTools: 0,
  officeChars: 0,
  messageChars: 0,
});

function addBlocks(dst: Blocks, src: Blocks): void {
  for (const k of Object.keys(src) as (keyof Blocks)[]) dst[k] += src[k];
}

interface OpenCall {
  id?: string;
  input: number;
  // Undefined: the engine does not report the call's own output.
  output?: number;
  // The context the call read: taken at its first report.
  read: SplitContext;
  blocks: Blocks;
}

const DEFAULT_PORTS = Array.from(
  new Set(["4000", process.env.PORT ?? ""].filter(Boolean)),
);

export class SplitTracker {
  private context: SplitContext;
  private readonly receiverId: string | null;
  private readonly ports: readonly string[];
  private office: InOut = { in: 0, out: 0 };
  private agentMessages: InOut = { in: 0, out: 0 };
  private blocks = noBlocks();
  private open: OpenCall | null = null;
  // The weights of the turn's calls whose output was not reported.
  private unreported = { all: 0, office: 0, messages: 0 };
  // The office and message calls whose replies are still to come.
  private readonly pending = new Map<string, Kind>();
  // The tool calls whose model call has not reported yet.
  private readonly unreportedTools = new Set<string>();

  // `context`: the stored split.context of the session it follows.
  // `receiverId`: the agent whose turns it follows (null for a schedule run).
  // `ports`: the ports the office listens on, for the office-call parser.
  constructor(
    context?: SplitContext,
    opts?: { receiverId?: string | null; ports?: readonly string[] },
  ) {
    this.context = {
      officeChars: context?.officeChars ?? 0,
      messageChars: context?.messageChars ?? 0,
    };
    this.receiverId = opts?.receiverId ?? null;
    this.ports = opts?.ports ?? DEFAULT_PORTS;
  }

  observe(ev: NormalizedEvent): void {
    switch (ev.kind) {
      case "assistant_text":
        this.blocks.text += ev.text.length;
        break;
      case "tool_call": {
        if (ev.subagent) break;
        const kind = this.kindOf(ev.name, ev.input);
        const weight = JSON.stringify(ev.input ?? {}).length;
        this.blocks[kind] += weight;
        this.blocks[`${kind}Tools`]++;
        this.unreportedTools.add(ev.toolUseId);
        if (kind !== "work") {
          this.pending.set(ev.toolUseId, kind);
          this.blocks.officeChars += weight;
          if (kind === "message") this.blocks.messageChars += weight;
        }
        break;
      }
      case "tool_result": {
        if (ev.subagent) break;
        const kind = this.pending.get(ev.toolUseId);
        if (!kind) break;
        this.pending.delete(ev.toolUseId);
        // Codex reports a call's usage after its tools ran: a reply that
        // comes before its call's report is not in that call's input.
        if (this.unreportedTools.has(ev.toolUseId)) {
          this.blocks.officeChars += ev.content.length;
          if (kind === "message") this.blocks.messageChars += ev.content.length;
        } else this.addContext(kind, ev.content.length);
        break;
      }
      case "model_call":
        this.modelCall(ev.callId, ev.inputTokens, ev.outputTokens);
        break;
      case "compacted":
        this.close();
        this.context = { officeChars: 0, messageChars: 0 };
        break;
      case "turn_completed": {
        // The calls whose output the engine did not report share the turn's.
        this.close();
        const u = this.unreported;
        const out = ev.usage?.outputTokens ?? 0;
        if (u.all > 0 && out > 0) {
          this.office.out += Math.round((out * u.office) / u.all);
          this.agentMessages.out += Math.round((out * u.messages) / u.all);
        }
        this.unreported = { all: 0, office: 0, messages: 0 };
        break;
      }
    }
  }

  // A queued item the engine gets (a flush, or a steer inside a turn): a
  // message from another agent is message text in the context.
  noteIncoming(item: QueuedMessage): void {
    const s = item.sender;
    if (
      s.kind !== "agent" ||
      s.agentId === this.receiverId ||
      item.handoff ||
      item.limitResume ||
      item.fallbackContinue ||
      item.restartWake ||
      item.notice
    )
      return;
    this.addContext("message", item.text.length);
  }

  // The pending delta; the tracker starts a new one.
  take(): SplitDelta {
    this.close();
    const delta: SplitDelta = {
      officeCalls: 0,
      agentMessageCalls: 0,
      office: this.office,
      agentMessages: this.agentMessages,
      context: { ...this.context },
    };
    this.office = { in: 0, out: 0 };
    this.agentMessages = { in: 0, out: 0 };
    return delta;
  }

  // Gives back a delta whose write did not happen.
  putBack(delta: SplitDelta): void {
    addInOut(this.office, delta.office);
    addInOut(this.agentMessages, delta.agentMessages);
  }

  private kindOf(name: string, input: unknown): Kind {
    const tool = OFFICE_MCP_TOOL.exec(name);
    if (tool) return tool[1] === MESSAGE_MCP_TOOL ? "message" : "office";
    const req = shellIsomuxRequest(name, input, this.ports);
    if (!req) return "work";
    return req.method === "POST" && MESSAGE_PATH.test(req.path)
      ? "message"
      : "office";
  }

  private addContext(kind: Kind, chars: number): void {
    if (kind === "work") return;
    this.context.officeChars += chars;
    if (kind === "message") this.context.messageChars += chars;
  }

  // Blocks seen since the last report belong to this report's call. Reports
  // with the call's id add to it (the last one's usage counts); any other
  // report closes it and opens its own.
  private modelCall(
    id: string | undefined,
    input: number,
    output: number | undefined,
  ) {
    const blocks = this.blocks;
    this.blocks = noBlocks();
    this.unreportedTools.clear();
    if (this.open && id !== undefined && this.open.id === id) {
      addBlocks(this.open.blocks, blocks);
      this.open.input = input;
      this.open.output = output;
    } else {
      this.close();
      this.open = { id, input, output, read: { ...this.context }, blocks };
    }
    // The call's own commands are in the context of the calls after it.
    this.context.officeChars += blocks.officeChars;
    this.context.messageChars += blocks.messageChars;
  }

  private close(): void {
    const call = this.open;
    if (!call) return;
    this.open = null;
    const b = call.blocks;
    const tools = b.officeTools + b.messageTools + b.workTools;
    const all = b.text + b.office + b.message + b.work;
    const part = (weight: number) => (all > 0 ? weight / all : 0);
    // The parts of the call's output that went to the office and to messages.
    const allOffice = tools > 0 && b.workTools === 0;
    const office = allOffice ? 1 : part(b.office + b.message);
    const messages = allOffice && b.officeTools === 0 ? 1 : part(b.message);
    if (call.output === undefined) {
      // Weighed by its visible size, the call takes its part of the turn's
      // output at the turn's end.
      this.unreported.all += all;
      this.unreported.office += all * office;
      this.unreported.messages += all * messages;
    } else {
      this.office.out += Math.round(call.output * office);
      this.agentMessages.out += Math.round(call.output * messages);
    }
    const estimate = (chars: number) =>
      Math.min(call.input, Math.round(chars / CHARS_PER_TOKEN));
    this.office.in += estimate(call.read.officeChars);
    this.agentMessages.in += estimate(call.read.messageChars);
  }
}

// --- Wiring for the agent and schedule run loops --------------------------------

interface SplitState {
  tracker: SplitTracker | null;
  sessionId: string | null;
  starter: TurnStarter;
}

const states = new WeakMap<object, SplitState>();

function stateOf(holder: object): SplitState {
  let state = states.get(holder);
  if (!state) {
    state = { tracker: null, sessionId: null, starter: "office" };
    states.set(holder, state);
  }
  return state;
}

// The tracker of `holder` (a ManagedAgent or a schedule run) for the session
// it runs now. A session change (a new conversation, a resume, a fork, a
// clear, an engine switch) starts a tracker from that session's stored
// context; a new session whose id is not known yet keeps its tracker.
export function splitTrackerFor(
  holder: object,
  sessionId: string | null,
  readContext: (sessionId: string) => SplitContext | undefined,
  receiverId: string | null,
): SplitTracker {
  const state = stateOf(holder);
  if (
    !state.tracker ||
    (state.sessionId !== null && state.sessionId !== sessionId)
  ) {
    const context = sessionId ? readContext(sessionId) : undefined;
    state.tracker = new SplitTracker(context, { receiverId });
  }
  state.sessionId = sessionId;
  return state.tracker;
}

// The starter of the turn `holder` runs now, or ran last.
export function setTurnStarter(holder: object, starter: TurnStarter): void {
  stateOf(holder).starter = starter;
}

export function turnStarterOf(holder: object): TurnStarter {
  return states.get(holder)?.starter ?? "office";
}

// One usage report's ledger write with its split: the tracker's delta and the
// office calls of `key` since the last write ride along, and a write that did
// not happen (a dedupe, a failed read or save) gives them back.
export function writeWithSplit(
  tracker: SplitTracker,
  key: string,
  starter: TurnStarter,
  write: (split: SplitWrite) => boolean,
): boolean {
  const delta = tracker.take();
  const calls = takeOfficeCalls(key);
  delta.officeCalls = calls.officeCalls;
  delta.agentMessageCalls = calls.agentMessageCalls;
  const written = write({ starter, delta });
  if (!written) {
    tracker.putBack(delta);
    putBackOfficeCalls(key, calls);
  }
  return written;
}

type Accounting = { costMode?: "turn"; usageId?: string };
type Tokens = Parameters<typeof applySplitWrite>[2];

// A schedule run's split, on the run ledger functions the cron manager was
// given: a run's turns are all the schedule's.
export function runSplitWriter(
  loadRunSessionsMap: (
    jobId: string,
    runId: string,
  ) => Record<string, { split?: PersistedSplit }>,
  accumulateRunSessionUsage: (
    jobId: string,
    runId: string,
    sessionId: string,
    tokens: Tokens,
    cost: number,
    accounting?: Accounting,
    split?: SplitWrite,
  ) => boolean,
) {
  type Run = { jobId: string; runId: string; sessionId: string | null };
  const tracker = (run: Run) =>
    splitTrackerFor(
      run,
      run.sessionId,
      (sid) => loadRunSessionsMap(run.jobId, run.runId)[sid]?.split?.context,
      null,
    );
  return {
    observe: (run: Run, ev: NormalizedEvent) => tracker(run).observe(ev),
    accumulate(
      run: Run,
      tokens: Tokens,
      cost: number,
      accounting?: Accounting,
    ) {
      const { jobId, runId, sessionId } = run;
      if (!sessionId) return;
      const key = runOfficeCallKey(jobId, runId);
      writeWithSplit(tracker(run), key, "schedule", (split) =>
        accumulateRunSessionUsage(
          jobId,
          runId,
          sessionId,
          tokens,
          cost,
          accounting,
          split,
        ),
      );
    },
  };
}
