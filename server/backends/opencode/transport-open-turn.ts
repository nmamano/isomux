import type { OpenCodeBackground } from "./transport-background.ts";
import type { SignInFailure } from "./transport-provider-failure.ts";
import type { OpenCodeSession } from "./transport-session.ts";
import type { PendingSteer } from "./transport-steers.ts";
import type {
  EventSink,
  OpenCodeContextBreakdown,
  OpenCodeProviderFailure,
  OpenCodeSafeErrorSink,
  OpenCodeStreamDropSink,
  OpenCodeStreamSilenceSink,
  SafeOpenCodeError,
  TurnInput,
} from "./transport-types.ts";

// The state of the open turn that more than one part of the transport reads or
// writes: the turn's send, its stream, and the background work.
export class OpenTurn {
  active = false;
  // Set when this turn's prompt request starts. A later mark for a server
  // that stopped answering replaces it even while other turns run on it.
  promptSent = false;
  promptSentAt = 0;
  // The open turn's end has begun (its terminal frame arrived): a steer
  // admitted now could only wait for the next turn, so steer() refuses it.
  closing = false;
  abortRequested = false;
  // Ends the prompt's wait for the reports of an earlier stop.
  endStopWait: (() => void) | null = null;
  // The open turn did something a second prompt could repeat or contradict:
  // a frame of its run beyond the input's queueing, or a steer (task
  // 824be3df). Only a turn without one is retried.
  effect = false;
  // From a retry's start until its turn begins on the new server: a stop
  // then only marks the turn, since no prompt is out to interrupt.
  retrying = false;
  input: TurnInput = {
    id: null,
    armed: false,
    early: [],
    rejected: false,
    rejecting: [],
  };
  // Agent steers admitted into OpenCode's inbox that it has not delivered
  // yet: the inbox id (msg_<steerId>, chosen here so the delivered frame is
  // recognized even when it outruns the admit's answer) -> the orchestrator's
  // steer id and the admit, which a cancel waits on so it never races it.
  readonly steers = new Map<string, PendingSteer>();
  // The open turn's question forms: form id -> session id.
  readonly forms = new Map<string, string>();
  // The open turn's sink, so a request that OpenCode closes outside a member
  // answer can be withdrawn from the orchestrator.
  sink: EventSink | null = null;
  // Date.now() of the last sign that the open turn makes progress: a step of
  // its send, a frame of its sessions, or the server's answer that its session
  // runs.
  progressAt = 0;
  // Restarts the open turn's progress check after a member answer.
  resumeProgressCheck: (() => void) | null = null;
}

// What the read of a turn takes from the transport.
export interface TurnAccess {
  session: OpenCodeSession;
  background: OpenCodeBackground;
  turn: OpenTurn;
  safeErrorSink: OpenCodeSafeErrorSink | undefined;
  streamSilenceSink: OpenCodeStreamSilenceSink | undefined;
  streamDropSink: OpenCodeStreamDropSink | undefined;
  completedStepSink:
    ((breakdown: OpenCodeContextBreakdown) => void) | undefined;
  cancelPendingSteers: () => Promise<void>;
  classifyProviderFailure: (
    error: SafeOpenCodeError,
    signal: AbortSignal,
  ) => Promise<OpenCodeProviderFailure>;
  signInFailure: (
    error: SafeOpenCodeError,
    failure: "authentication" | "provider_not_connected",
  ) => Promise<SignInFailure>;
  // The models of the kept list that need no key. Empty when it did not load.
  freeModels: () => Promise<string[]>;
}
