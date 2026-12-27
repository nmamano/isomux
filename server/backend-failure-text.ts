// User-visible wording for a backend that died.
//
// Three orchestrator sites log a backend failure into the agent's chat, and all
// three used to paste the raw string the backend threw:
//
//   "Claude Code process exited with code 143"
//   "Agent stopped: error_during_execution. [ede_diagnostic] result_type=user ..."
//
// Neither says what happened, what caused it, or what to do next. This module
// maps the raw string to a sentence that answers all three, and hands the raw
// string back so the caller can keep it in the log entry's metadata.
//
// PASS-THROUGH IS THE DEFAULT. An unrecognized failure keeps its original text
// verbatim: a wrong explanation is worse than an opaque one, and the raw string
// is the only thing that helps when the cause is genuinely novel.
//
// CALLERS MUST CLASSIFY ON THE RAW TEXT, NOT ON `text`. detectAgentAuthError and
// diagnoseProcessExit both pattern-match the backend's own wording; running them
// against the humanized sentence would silently stop recognizing auth failures
// and session-file problems.
//
// The DECISIONS here are made on the raw backend text and are the same in every
// language; the sentence this module selects is a message each reader words
// (task c37a7365). The raw
// string is handed back byte-identical, and an unrecognized failure is still
// passed through exactly as it arrived - that text is the backend's, not ours
// (ruling 11).
//
// `id` is the language-INDEPENDENT identity of a failure. It exists because the
// orchestrator de-duplicates a death that two writers both saw, and it used to
// do that by comparing the rendered sentences, which broke once two writers
// could word one death in two languages; they compare this instead.
//
// It carries the SELECTED KEY AND the parameters that make two failures read
// differently, not just the branch that was taken: signal 130 and signal 131
// produce different explanations and are different deaths, so a bare "signal"
// would have widened the suppression the sentence comparison used to draw.

import {
  msg,
  type LogMessage,
  type LogText,
} from "../shared/i18n/log-message.ts";
import { serverStopping } from "./server-stop.ts";
import {
  OPENCODE_EVENT_STREAM_LOST_FAILURE,
  OPENCODE_SERVER_STOPPED_FAILURE,
} from "./backends/opencode/failure-texts.ts";

// A process killed by signal N exits with code 128+N (POSIX shell convention,
// which is what the SDK reports). 192 is the top of the useful range - beyond it
// the number is far more likely to be an ordinary application exit code.
const SIGNAL_EXIT_MIN = 129;
const SIGNAL_EXIT_MAX = 192;

// The two we can name a likely cause for when the office is not stopping: what
// an out-of-memory killer sends (the kernel and earlyoom SIGKILL, an earlyoom
// with its packaged values SIGTERM first).
const SIGTERM_EXIT = 143;
const SIGKILL_EXIT = 137;

/**
 * What was decided about a failure and on what value, independent of the words
 * used to say it. Two results are the same failure exactly when these match.
 * "unclassified" is the pass-through case, where `text` IS the backend's own
 * string; it never takes part in suppression (only a classified death is ever
 * suppressed), so it needs no parameter.
 */
export type BackendFailureId =
  | `sigterm:${number}`
  | `sigkill:${number}`
  | `signal:${number}`
  | `server-stopped:${number}`
  | "stopped-during-turn"
  | "provider-capacity"
  | "unclassified";

/**
 * The wording for a death with no cause information at all: the stream simply
 * ended mid-turn. Exported so the orchestrator's own stream-ended path words
 * itself identically rather than becoming a fourth inconsistent death surface.
 */
export function backendStoppedDuringTurn(): LogMessage {
  return msg("systemEntries.backendFailure.stoppedDuringTurn");
}

/**
 * The rejection the session manager gives an owned turn when the stream ends
 * mid-turn. It writes the shared wording itself, so this text classifies as the
 * same death and the owning caller's catch stays quiet.
 */
export const STREAM_ENDED_MID_TURN =
  "Backend stream ended unexpectedly mid-turn.";

export interface BackendFailureText {
  // What the user reads in chat: a message each reader words, or the raw
  // string itself when it passes through.
  text: LogText;
  // The original string, present only when `text` differs from it. Callers put
  // this in the log entry's metadata so the diagnostic survives on disk. Always
  // the backend's own bytes.
  raw?: string;
  // What was decided and on what value, for callers that must compare two
  // failures without comparing their words.
  id: BackendFailureId;
}

// Matches the SDK's subprocess-exit wording ("Claude Code process exited with
// code 143"). Anchored on the phrase rather than the product name so a reworded
// or non-Claude variant still classifies.
const EXIT_CODE_RE = /exited with code (\d+)/i;

// The provider refusing the request because ITS servers are full. Observed
// wording from the Codex app-server (2026-09-10): "Selected model is at
// capacity. Please try a different model." Isomux reads the account's rate
// limits through a separate channel, and those can be far from exhausted while
// this fires, so the sentence has to say it is not the subscription.
const PROVIDER_CAPACITY_RE = /\bat capacity\b/i;

export function humanizeBackendFailure(raw: string): BackendFailureText {
  const exitMatch = EXIT_CODE_RE.exec(raw);
  if (exitMatch) {
    const code = Number(exitMatch[1]);
    const signalExit = code >= SIGNAL_EXIT_MIN && code <= SIGNAL_EXIT_MAX;
    // A stopping office takes its backends down with it: systemd signals the
    // whole control group, and the server sees the exits while its stop hooks
    // run (server-stop.ts). Name the stop, not out-of-memory protection.
    if (signalExit && serverStopping()) {
      return {
        text: msg("systemEntries.backendFailure.serverStopped", { code }),
        raw,
        id: `server-stopped:${code}`,
      };
    }
    if (code === SIGTERM_EXIT) {
      return {
        text: msg("systemEntries.backendFailure.sigterm", {
          code: SIGTERM_EXIT,
        }),
        raw,
        id: `sigterm:${SIGTERM_EXIT}`,
      };
    }
    if (code === SIGKILL_EXIT) {
      return {
        text: msg("systemEntries.backendFailure.sigkill", {
          code: SIGKILL_EXIT,
        }),
        raw,
        id: `sigkill:${SIGKILL_EXIT}`,
      };
    }
    if (signalExit) {
      return {
        text: msg("systemEntries.backendFailure.signal", {
          signal: code - 128,
          code,
        }),
        raw,
        // The CODE is part of the identity: signal 130 and signal 131 are
        // different deaths with different explanations.
        id: `signal:${code}`,
      };
    }
    // An ordinary non-signal exit code. diagnoseProcessExit already annotates
    // the common causes of those with something specific, so adding a vague
    // sentence here would only push its hint further down the chat.
    return { text: raw, id: "unclassified" };
  }

  if (raw === STREAM_ENDED_MID_TURN) {
    return {
      text: backendStoppedDuringTurn(),
      raw,
      id: "stopped-during-turn",
    };
  }

  // The SDK's error-subtype result. The [ede_diagnostic] blob it carries is
  // harness-internal (result_type, stop_reason, ...) and means nothing to a
  // user, so the whole line is replaced rather than appended to.
  if (raw.includes("error_during_execution")) {
    return {
      text: backendStoppedDuringTurn(),
      raw,
      id: "stopped-during-turn",
    };
  }

  if (PROVIDER_CAPACITY_RE.test(raw)) {
    return {
      text: msg("systemEntries.backendFailure.providerCapacity"),
      raw,
      id: "provider-capacity",
    };
  }

  // Unclassified: the engine's own words, shown as the engine wrote them.
  return { text: raw, id: "unclassified" };
}

/**
 * Whether a server stop could have caused this death: every backend dies with
 * the server (server/server-stop.ts), by a signal or with its stream cut. The
 * chat line of such a death waits for the stop to show (task 51c187f4).
 */
export function deathCouldBeServerStop(raw: string): boolean {
  // A cut stream: ours (STREAM_ENDED_MID_TURN) and OpenCode's event stream.
  if (/\bstream (?:ended|failed)\b/i.test(raw)) return true;
  // OpenCode's words for a cut stream, and for its server stopped by the stop.
  if (
    raw === OPENCODE_EVENT_STREAM_LOST_FAILURE ||
    raw === OPENCODE_SERVER_STOPPED_FAILURE
  )
    return true;
  if (/\bSIG[A-Z]+\b/.test(raw)) return true;
  const code = /(?:exited with code|\(code) (\d+)/i.exec(raw);
  return (
    code !== null &&
    Number(code[1]) >= SIGNAL_EXIT_MIN &&
    Number(code[1]) <= SIGNAL_EXIT_MAX
  );
}

// Convenience for the log-entry metadata blob, with `extra` merged in:
// undefined when nothing was rewritten and `extra` is empty, so an unchanged
// entry doesn't carry a redundant copy of itself.
export function backendFailureMeta(
  failure: BackendFailureText,
  extra: Record<string, unknown> = {},
): Record<string, unknown> | undefined {
  const meta =
    failure.raw === undefined
      ? extra
      : { backendFailureRaw: failure.raw, ...extra };
  return Object.keys(meta).length > 0 ? meta : undefined;
}
