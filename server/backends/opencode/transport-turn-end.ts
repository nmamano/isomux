// The end of a turn's busy period, mapped to the turn's end.
import type { KeyCannotPay } from "../../provider-fallback.ts";
import type { NormalizedEvent, TurnOutage } from "../types.ts";
import { authSignal } from "../auth-signal.ts";
import {
  openCodeErrorMessage,
  openCodeModelUnavailableRefusal,
  openCodeProviderRefusal,
} from "./errors.ts";
import { asRecord } from "./records.ts";
import {
  allowError,
  detectOpenCodeAuthError,
  openCodeModelGoneFailure,
  openCodeModelUnavailableFailure,
  openCodeKeyCannotPay,
  openCodeModelUnlistedFailure,
  openCodePlanLimit,
  splitModel,
} from "./transport-failures.ts";
import type { TurnAccess } from "./transport-open-turn.ts";
import { interruptedToolResults } from "./transport-permissions.ts";
import type { TurnFrames } from "./transport-turn-frames.ts";
import type { EventSink, TurnInput } from "./transport-types.ts";

// What the member needs to know beside the end itself.
export interface TurnEndOptions {
  authNeeded?: boolean;
  usageLimit?: boolean;
  resetsAtMs?: number;
  freeLimit?: boolean;
  keyCannotPay?: KeyCannotPay;
}

// A turn that ends on a sign-in failure sends auth_needed first.
export function emitTurnEnd(
  at: TurnAccess,
  sink: EventSink,
  event: NormalizedEvent,
  options: TurnEndOptions,
): void {
  if (options.usageLimit || options.keyCannotPay)
    sink({
      kind: "usage_limit_stop",
      ...(options.resetsAtMs !== undefined
        ? { resetsAtMs: options.resetsAtMs }
        : {}),
      ...(options.freeLimit
        ? {
            freeLimit: {
              keyless:
                at.session.lease?.hasLaunchVariable("OPENCODE_API_KEY") !==
                true,
            },
          }
        : {}),
      ...(options.keyCannotPay ? { keyCannotPay: options.keyCannotPay } : {}),
    });
  if (options.authNeeded) {
    sink({ kind: "auth_needed" });
    sink(event);
    return;
  }
  for (const out of authSignal(event, detectOpenCodeAuthError)) sink(out);
}

// Settles or fails the turn from a terminal frame of its session. True, as
// TurnFrames.read says that the turn ended.
export async function endTurn(
  at: TurnAccess,
  frame: Record<string, unknown>,
  turn: {
    input: TurnInput;
    frames: TurnFrames;
    sink: EventSink;
    signal: AbortSignal;
    settle: (event: NormalizedEvent, options?: TurnEndOptions) => void;
    fail: (error: unknown, context: string) => void;
  },
): Promise<true> {
  const { input, frames, sink, settle } = turn;
  at.turn.closing = true;
  // A steer the run never picked up is cancelled before the completion
  // reaches the orchestrator, whose flush would send its items again.
  // A cancel that finds the row promoted reports the delivery first.
  await at.cancelPendingSteers();
  const data = asRecord(frame.data);
  if (frame.type === "session.execution.succeeded") {
    settle({ kind: "turn_completed", status: "completed" });
    return true;
  }
  if (frame.type === "session.execution.interrupted") {
    // T3: a Deny without a message ends the busy period like this. A
    // member's stop wins over it.
    if (!at.turn.abortRequested) await Promise.all(input.rejecting);
    if (!at.turn.abortRequested && input.rejected) {
      for (const result of interruptedToolResults(frames.tools.values()))
        sink(result);
      settle({ kind: "turn_completed", status: "completed" });
      return true;
    }
    if (at.turn.abortRequested || data.reason !== "shutdown") {
      // The busy period is over, so every shell whose spawn returned is
      // in the list. The sweep runs before the turn ends, on the turn's
      // lease.
      if (at.turn.abortRequested)
        await at.background.sweepLeakedShells(at.background.shellSweepScope());
      for (const result of interruptedToolResults(frames.tools.values()))
        sink(result);
      settle({ kind: "turn_completed", status: "interrupted" });
      return true;
    }
    // A shutdown that Isomux did not cause is a failure.
    turn.fail(new Error(), "OpenCode shut down the turn");
    return true;
  }
  const { model } = at.session;
  const error = allowError(data.error ?? frames.lastStepError);
  try {
    at.safeErrorSink?.(error, at.session.errorContext());
  } catch {
    /* Logging cannot end a turn. */
  }
  // A key that stops the turn stops every paid model. Which ones are free
  // only a list tells: one that did not load gives no outage.
  const keyOutage = async (
    reason: "key_missing" | "key_cannot_pay",
  ): Promise<{ outage?: TurnOutage }> => {
    const freeModels = await at.freeModels();
    return freeModels.length > 0 ? { outage: { reason, freeModels } } : {};
  };
  const refusal = openCodeProviderRefusal(error, splitModel(model)[0]);
  const failure =
    refusal === null
      ? await at.classifyProviderFailure(error, turn.signal)
      : null;
  if (failure === "authentication" || failure === "provider_not_connected") {
    const signIn = await at.signInFailure(error, failure);
    settle(
      {
        kind: "turn_completed",
        status: "failed",
        error: signIn.error,
        ...(signIn.pickModel ? { pickModel: true as const } : {}),
        ...(signIn.authNeeded ? await keyOutage("key_missing") : {}),
      },
      { authNeeded: signIn.authNeeded },
    );
    return true;
  }
  const cannotPay = openCodeKeyCannotPay(error, model);
  const refused = cannotPay ? { keyCannotPay: "refused" as const } : {};
  const refusedOutage = cannotPay ? await keyOutage("key_cannot_pay") : {};
  // The key or another model fixes this turn. No auth_needed: the agent stays
  // in error, and a seeded agent can move to another free model.
  if (
    failure === "model_unlisted_without_key" ||
    failure === "model_unlisted_with_key" ||
    failure === "model_unroutable"
  ) {
    settle(
      {
        kind: "turn_completed",
        status: "failed",
        error:
          failure === "model_unroutable"
            ? openCodeModelUnavailableFailure(model, true)
            : openCodeModelUnlistedFailure(
                model,
                failure === "model_unlisted_with_key",
              ),
        pickModel: true,
        unlistedModel: model,
        modelUnavailable: true,
        ...(failure === "model_unroutable"
          ? {}
          : await keyOutage(
              failure === "model_unlisted_with_key"
                ? "key_cannot_pay"
                : "key_missing",
            )),
      },
      failure === "model_unlisted_with_key" ? { keyCannotPay: "hidden" } : {},
    );
    return true;
  }
  // Another model fixes this turn: the line offers the picker.
  if (failure === "model_gone" || failure === "model_refused") {
    settle(
      {
        kind: "turn_completed",
        status: "failed",
        error:
          failure === "model_gone"
            ? openCodeModelGoneFailure(model)
            : openCodeModelUnavailableFailure(model),
        pickModel: true,
        ...(failure === "model_gone"
          ? { goneModel: model, outage: { reason: "model_gone" as const } }
          : refusedOutage),
        modelUnavailable: true,
      },
      refused,
    );
    return true;
  }
  settle(
    {
      kind: "turn_completed",
      status: "failed",
      error: refusal ?? openCodeErrorMessage(error),
      // Another model fixes the turn: the line offers the picker.
      ...(refusal !== null && openCodeModelUnavailableRefusal(error)
        ? { modelUnavailable: true as const, pickModel: true as const }
        : {}),
      ...refusedOutage,
    },
    {
      usageLimit: refusal !== null && openCodePlanLimit(error, model),
      resetsAtMs: error.resetsAtMs,
      freeLimit: error.name === "provider.free-limit",
      ...refused,
    },
  );
  return true;
}
