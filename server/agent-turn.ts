/**
 * Central `runAgentTurn` helper and outbound server notices.
 *
 * `runAgentTurn` is the single entry point for every send-and-await-turn
 * path: sendMessage, flushQueue, executeSkill, editMessage. It owns:
 *
 *   1. Assembling the outbound envelope from the built-in blocks (the wake and settings,
 *      automatic-handoff, context-fullness and memory-size notices), prepended to the outgoing
 *      text with a `User message:` separator.
 *      stripOutboundEnvelope is the exact inverse (used by edit-to-fork
 *      matching).
 *   2. beginTurn + createTurnDeferred + session.send + await turn.
 *
 * Each call site keeps its own catch block because the error semantics
 * differ (SessionSwappedError on session swap, BackendNotConfiguredError
 * for setup issues, edit-fork rollback in editMessage, queue retention
 * in flushQueue). `runAgentTurn` re-throws so the caller's catch handles
 * them; the internal cleanup (rejecting the deferred if session.send threw
 * before await turn ran) is symmetric with the pre-refactor patterns in
 * each call site.
 */

import { noteLoopActivity } from "./event-loop-stall.ts";
import { defuseFileMentions } from "../shared/identity.ts";
import type { Attachment, QueuedMessage } from "../shared/types.ts";
import {
  BackendSignedOutError,
  SessionSwappedError,
  StoredSessionNotFoundError,
  type ManagedAgent,
} from "./internal-types.ts";
import {
  memberUsageCap,
  UsageCapError,
  type Admission,
} from "./member-usage-cap.ts";
import { autoHandoffPossible } from "./auto-handoff.ts";
import { SIGN_IN_NOTICE_TEXT } from "./provider-fallback.ts";
import type { SettingsNoticeArm } from "./settings-notice.ts";
import {
  cancelErrorSince,
  cutBeforeTurn,
  settleSend,
  type UntakenSend,
} from "./untaken-send.ts";
import { setTurnStarter, type TurnStarter } from "./usage-split.ts";
import {
  AttemptLetGoError,
  endAttempt,
  waitOn,
  type DeliveryAttempt,
} from "./delivery-attempt.ts";

export interface RunAgentTurnOpts {
  managed: ManagedAgent;
  /** Outgoing text with sender prefix already applied. */
  sdkText: string;
  attachments?: Attachment[];
  /** The user ids of the members whose messages start this turn
   *  (AgentInfo.turnMemberIds); empty for machine traffic. */
  memberIds: string[];
  /** Who started this turn, for the usage split (server/usage-split.ts). */
  starter: TurnStarter;
  /** Called synchronously after session.send resolves. Use this for "log only
   *  on send-accepted" patterns - flushQueue uses it to write user_message
   *  entries and drain its queue once the backend accepts the prompt. */
  onSendAccepted?: () => void;
  /** The input is one the member usage cap covers (server/member-usage-cap.ts).
   *  When the cap is on, the turn first asks it for admission and throws
   *  UsageCapError on a refusal. flushQueue decides per item itself and
   *  leaves this unset. */
  usageCapped?: boolean;
  /** The human who sent the input directly, for the language of the usage
   *  heads-up entry. Unset: the agent's manager's language. */
  usageCapUsername?: string;
  /** sdkText is a slash command the engine expands itself, which it does
   *  only when the command starts the message. No notice goes ahead of it;
   *  every armed notice waits for the next turn. */
  nativeCommand?: boolean;
  /** Epoch ms until which the context notice waits for an in-flight context
   *  sample. flushQueue takes it before its usage-cap admission, so the wait
   *  runs during the admission. Unset: now + the sample wait. */
  contextSampleDeadline?: number;
  /** The input as queue items, to send again on another free model if the
   *  provider refuses an office-seeded free model (ManagedAgent.
   *  freeModelResend). Unset: the turn is not sent again. */
  resend?: QueuedMessage[];
  /** This turn is that second send. */
  modelRetry?: boolean;
  /** The record of this send, which the caller opened and closes
   *  (server/untaken-send.ts). Unset: a handoff's brief turn, which no Send
   *  now cuts. */
  send?: UntakenSend;
  /** The delivery this turn is part of, which the caller opened and ends. Once
   *  the queue watchdog let go of it, runAgentTurn throws AttemptLetGoError
   *  and changes nothing more. */
  attempt?: DeliveryAttempt;
}

// Dependency injection: agent-manager owns beginTurn and createTurnDeferred as
// module-private state. Rather than re-export and pull this module into a cycle,
// we wire them in once at boot.
type AgentTurnDeps = {
  beginTurn: (
    agentId: string,
    opts: { memberIds: string[]; callFrom: string | null },
  ) => void;
  createTurnDeferred: (managed: ManagedAgent) => Promise<void>;
  /** The display name of the agent's engine when it is known to be signed
   *  out, else null. See BackendSignedOutError. */
  signedOutProvider: (managed: ManagedAgent) => string | null;
  contextNoticeSampleWaitMs: number;
  /** Arms the wake notice for ended background work that no wake named, and
   *  for cut work (ManagedAgent.cutWork) that no notice tells. */
  noteUntakenBackground: (managed: ManagedAgent) => void;
  /** Saves ManagedAgent.cutWork. */
  saveCutWork: () => void;
  /** The agent's English text for a pending settings notice. */
  renderSettingsNotice: (
    managed: ManagedAgent,
    arm: SettingsNoticeArm,
  ) => string;
  /** Shows a delivered settings notice to members in the chat. */
  logSettingsNotice: (managed: ManagedAgent, arm: SettingsNoticeArm) => void;
  /** Shows the member usage heads-up in the chat, once per day. */
  logUsageHeadsUp: (
    managed: ManagedAgent,
    headsUp: { dayStartMs: number },
  ) => void;
  /** Keeps an accepted input until the turn ends
   *  (server/unsaved-delivery.ts). `persist`: write it to disk now; else the
   *  caller's onSendAccepted writes it with its queue drain. */
  recordUnsavedDelivery: (
    managed: ManagedAgent,
    items: QueuedMessage[] | undefined,
    persist: boolean,
    // The send's receipt id (BackendSession.send).
    inputId: string | null,
  ) => void;
};

let deps: AgentTurnDeps | null = null;

export function configureAgentTurn(d: AgentTurnDeps): void {
  deps = d;
}

// The member of a batch that holds only their spoken words, else null.
function callSpeakerOf(items: QueuedMessage[] | undefined): string | null {
  const speakers = new Set(
    (items ?? []).map(({ sender }) =>
      sender.kind === "user" && sender.call ? sender.username : undefined,
    ),
  );
  return speakers.size === 1 ? ([...speakers][0] ?? null) : null;
}

/** Owns the entire send-and-await-turn lifecycle.
 *  Throws through whatever the underlying turn threw so callers' catch
 *  blocks continue to handle SessionSwappedError / BackendNotConfiguredError
 *  / etc. with their existing semantics. */
export async function runAgentTurn(opts: RunAgentTurnOpts): Promise<void> {
  if (!deps) {
    throw new Error(
      "agent turn runner not configured; call configureAgentTurn at boot",
    );
  }

  const { managed, sdkText, attachments, memberIds, onSendAccepted, attempt } =
    opts;
  const agentId = managed.info.id;
  const checkLetGo = () => {
    if (attempt?.state === "let_go") throw new AttemptLetGoError();
  };
  checkLetGo();

  // A Stop or Send now after the caller claimed the agent.
  const cut = opts.send && cutBeforeTurn(managed, opts.send);
  if (cut) throw cut;

  // 1. Claim the turn lifecycle immediately. Concurrent ingress (sendMessage,
  // executeSkill, enqueueMessage's "isQueueIdleState" branch) would see the agent as
  // not-busy and skip the queue, leading to either a deferred supersession
  // or two send() calls racing into the same backend session.
  //
  // beginTurn is idempotent on state ("thinking" → early-return), so
  // sendMessage's existing early-echo beginTurn at the top of the function
  // remains harmless when runAgentTurn re-enters from the bottom of the
  // same call.
  deps.beginTurn(agentId, {
    memberIds,
    callFrom: callSpeakerOf(opts.resend),
  });
  setTurnStarter(managed, opts.starter);
  noteLoopActivity("turn", `${agentId} ${managed.info.agentType}`);

  // A signed-out engine can only fail at its provider: Codex retries five
  // times per attempt and then reports a raw 401. Stop before the send.
  const signedOut = deps.signedOutProvider(managed);
  if (signedOut) {
    throw new BackendSignedOutError(`${signedOut} is not signed in.`);
  }

  // Snapshot the cancel token immediately after beginTurn. Built-in notice
  // assembly can await a context sample before pendingTurn is installed.
  const cancelTokenAtEntry = managed.sessionManager.turnCancelToken;
  const contextGenAtEntry = opts.send?.contextGen ?? managed.contextGen;
  // The error of a cancel before the backend took the message, or null when
  // nothing cancelled this turn.
  const cancelError = (
    message?: string,
    since = cancelTokenAtEntry,
  ): SessionSwappedError | null =>
    cancelErrorSince(managed, since, contextGenAtEntry, message);
  const checkCancelled = () => {
    checkLetGo();
    const cancelled = cancelError();
    if (cancelled) throw cancelled;
  };

  // Member usage cap. The account it bills is captured with the token above,
  // before the await, so a Stop or swap during the provider read fails the
  // recheck instead of passing on the replacement session.
  // The context notice waits for an in-flight sample until this deadline,
  // taken before the admission so the wait runs during it.
  const sampleDeadline =
    opts.contextSampleDeadline ?? Date.now() + deps.contextNoticeSampleWaitMs;
  let usageHeadsUp: { dayStartMs: number } | undefined;
  if (
    opts.usageCapped &&
    managed.sessionManager.session &&
    memberUsageCap().isEnabled()
  ) {
    // A cancel ends the wait: the reading can take longer than the queue
    // waits for a cut send (untakenSendsSettled).
    let off = () => {};
    let admission: Admission | null;
    waitOn(attempt, "usage_cap");
    try {
      admission = await new Promise<Admission | null>((res, rej) => {
        off = managed.sessionManager.onNextCancel(() => res(null));
        memberUsageCap()
          .admit(managed.billingAccount ?? null)
          .then(res, rej);
      });
    } finally {
      off();
    }
    checkCancelled();
    if (admission?.kind === "refused") {
      throw new UsageCapError(admission.retryAtMs);
    }
    if (admission?.kind === "admitted") usageHeadsUp = admission.headsUp;
  }

  // The bounded await inside buildContextNoticeBlock caps the added latency
  // (sampleDeadline, and only when a sample is still in flight).
  const native = opts.nativeCommand === true;
  if (!native) waitOn(attempt, "context_sample");
  const contextNotice = native
    ? null
    : await buildContextNoticeBlock(managed, sampleDeadline);
  // The await above can straddle a Stop / session swap.
  checkCancelled();
  // Read AFTER that await for the same reason: a session swap in the window
  // re-arms the slot, and we want the value we are actually about to send.
  // `gen` is captured with it, for the same send-accept guard the context
  // notice uses - everything from here to session.send() is synchronous.
  const memoryNotice =
    !native && managed.memoryNotice
      ? { block: managed.memoryNotice, gen: managed.contextGen }
      : null;
  deps.noteUntakenBackground(managed);
  // Read in the same window and for the same reason. Armed by the dormant-wake
  // paths when the previous session died to a restart or an unexpected backend
  // death; this is the only way the warning reaches the agent,
  // since isomux log entries never re-enter a prompt.
  const wakeNotice =
    !native && managed.wakeNotice
      ? { block: managed.wakeNotice, gen: managed.contextGen }
      : null;
  // Armed by a settings change (server/settings-notice.ts); read here for the
  // same reason.
  const settingsNotice =
    !native && managed.settingsNotice
      ? {
          arm: managed.settingsNotice,
          gen: managed.contextGen,
          block: deps.renderSettingsNotice(managed, managed.settingsNotice),
        }
      : null;
  // Armed by newConversation for a conversation an automatic handoff opened;
  // read here for the same reason.
  const autoHandoffNotice =
    !native && managed.autoHandoffNotice
      ? { block: managed.autoHandoffNotice, gen: managed.contextGen }
      : null;
  // Armed by newConversation with the reply a handoff carried (task
  // d45313eb); read here for the same reason.
  const lastReplyNotice =
    !native && managed.lastReplyNotice
      ? { block: managed.lastReplyNotice, gen: managed.contextGen }
      : null;
  // Armed by a move between sign-ins (server/session-accounts.ts); read here
  // for the same reason. No generation: it describes the account, not the
  // transcript.
  const signInNotice = !native ? managed.signInNotice : null;
  // Armed by an agent's abort; read here for the same reason.
  const stopNotice =
    !native && managed.stopNotice
      ? { arm: managed.stopNotice, gen: managed.contextGen }
      : null;

  // 3. Assemble the outbound envelope, then the user payload. The reserved
  // `isomux:` delimiter lets stripOutboundEnvelope round-trip the notices for
  // edit-to-fork matching.
  const envelopeBlocks: string[] = [];
  // First block: it describes the transcript the agent is about to read back,
  // so it belongs ahead of the housekeeping notices.
  if (wakeNotice) {
    envelopeBlocks.push(
      `--- begin isomux: wake-notice ---\n${wakeNotice.block}\n--- end isomux: wake-notice ---`,
    );
  }
  // Next: it explains the same transcript's restart.
  if (settingsNotice) {
    envelopeBlocks.push(
      `--- begin isomux: settings-notice ---\n${settingsNotice.block}\n--- end isomux: settings-notice ---`,
    );
  }
  // It says the brief that follows comes from the old session.
  if (autoHandoffNotice) {
    envelopeBlocks.push(
      `--- begin isomux: auto-handoff ---\n${autoHandoffNotice.block}\n--- end isomux: auto-handoff ---`,
    );
  }
  // The reply the member saw last, after the notice of the handoff.
  if (lastReplyNotice) {
    envelopeBlocks.push(
      `--- begin isomux: last-reply ---\n${lastReplyNotice.block}\n--- end isomux: last-reply ---`,
    );
  }
  if (stopNotice) {
    envelopeBlocks.push(
      `--- begin isomux: stop-notice ---\n${stopNotice.arm.text}\n--- end isomux: stop-notice ---`,
    );
  }
  if (signInNotice) {
    envelopeBlocks.push(
      `--- begin isomux: sign-in ---\n${SIGN_IN_NOTICE_TEXT[signInNotice]}\n--- end isomux: sign-in ---`,
    );
  }
  if (contextNotice) {
    envelopeBlocks.push(
      `--- begin isomux: context-check ---\n${contextNotice.block}\n--- end isomux: context-check ---`,
    );
  }
  if (memoryNotice) {
    envelopeBlocks.push(
      `--- begin isomux: memory-check ---\n${memoryNotice.block}\n--- end isomux: memory-check ---`,
    );
  }
  let finalText = sdkText;
  if (envelopeBlocks.length > 0) {
    // The notices quote names and paths no member typed here (a settings
    // notice names who changed what), so their file mentions are defused.
    finalText = `${defuseFileMentions(envelopeBlocks.join("\n\n"))}${USER_MESSAGE_SEPARATOR}${sdkText}`;
  }

  // Final pre-send cancel check. Catches a Stop/swap that fires after the
  // notice assembly returned but before createTurnDeferred runs - small
  // window but legitimately reachable since assembling the prefix yields
  // the microtask queue.
  checkCancelled();

  // 4. Install the per-turn deferred. pendingTurn makes session.send /
  // await turn cancellable on session swap.
  const turn = deps.createTurnDeferred(managed);
  const ownPending = managed.sessionManager.pendingTurn;
  if (opts.send) opts.send.turn = ownPending;
  managed.freeModelResend = opts.resend ?? null;
  managed.freeModelRetryTurn = opts.modelRetry === true;

  // The prompt tells of cut work, so the fact ends here. Before the send, not
  // after it: a death during the send sets it again, for this turn. A crash
  // meanwhile is in the turn's own record. It comes back when the engine did
  // not take the prompt and its notice still waits for the next send.
  let cutTold =
    managed.cutWork &&
    (wakeNotice !== null || settingsNotice?.arm.interrupted === true);
  const toldGen = managed.contextGen;
  const { saveCutWork } = deps;
  if (cutTold) {
    managed.cutWork = false;
    saveCutWork();
  }
  const cutNotTold = () => {
    if (!cutTold) return;
    cutTold = false;
    if (managed.contextGen !== toldGen || !cutNoticeArmed(managed)) return;
    managed.cutWork = true;
    saveCutWork();
  };

  let thrown: unknown = undefined;
  // The unsaved record holds this send's messages.
  let recorded = false;

  try {
    const sentTo = managed.sessionManager.session;
    if (!sentTo) {
      throw new Error("Cannot send: agent has no session.");
    }
    waitOn(attempt, "send");
    const receipt = await sentTo.send(
      finalText,
      attachments && attachments.length > 0 ? attachments : undefined,
    );
    checkLetGo();
    const taken = receipt?.taken !== false;
    if (!taken) {
      // Here too, not only in the catch: a turn that failed before its input
      // went out can end with no throw.
      cutNotTold();
      // A close, a stop or the end of the process came before the engine got
      // the input. With no cancel the turn ended by itself, and its end says
      // why. The send stays open: its caller settles it as untaken
      // (closeSend) after it handled that end.
      const { streamEndToken } = managed.sessionManager;
      const cancelled = cancelError(
        undefined,
        Math.max(cancelTokenAtEntry, streamEndToken),
      );
      if (cancelled) {
        // After a stop in place the turn's end can come after this answer.
        // Wait for it, or it would end the next turn.
        await turn.catch(() => {});
        throw cancelled;
      }
    }
    if (taken && opts.send) settleSend(managed, opts.send, true);
    // Untaken with no cancel: the turn's own end follows.
    if (attempt) endAttempt(managed, attempt, taken ? "taken" : "ended");
    // A notice that no engine got goes out with the next send.
    if (taken) {
      cutTold = false;
      // Send accepted: consume the fullness notice NOW (never before send, so a
      // failed send doesn't burn a once-per-generation notice). The sample-commit
      // path never touches this set, so runAgentTurn is its sole mutator - see
      // internal-types.ts firedAgentThresholds.
      //
      // Generation guard: `session.send()` can straddle a replaceSession swap
      // (/clear, resume-to-different-id, edit-fork). If the OLD session's send
      // resolves AFTER a reset, the live set is the NEW generation's fresh one -
      // marking it here would burn its notice. Only mark when the generation is
      // unchanged. We guard on `contextGen`, NOT session identity or the cancel
      // token: a model/effort restart swaps the session (and bumps the cancel
      // token) but CONTINUES the same conversation, keeping the same fired-set -
      // there the notice really did go out on the old session's now-resumed
      // transcript, so marking is correct and a session/token guard would wrongly
      // let it re-fire next turn. `contextGen` bumps iff the conversation reset,
      // which is exactly iff the fired-set was replaced.
      if (contextNotice && managed.contextGen === contextNotice.gen) {
        markContextThresholdFired(managed, contextNotice.threshold);
      }
      // Same never-before-send rule for the memory notice: a failed send must not
      // burn it. Generation guard for the same reason as above, and it has to be
      // the generation rather than a comparison against the slot's current text:
      // strings compare BY VALUE, so a /clear during the send that re-armed an
      // identically-worded notice would look like the one we just sent and burn a
      // notice that never went out.
      if (memoryNotice && managed.contextGen === memoryNotice.gen) {
        managed.memoryNotice = null;
        managed.memoryNoticeFired = true;
      }
      // One-shot, and never before send: a failed send keeps the note so the
      // retry still tells the agent what happened to its interrupted command.
      // Same generation guard as above - if a /clear landed during the send, the
      // slot we would clear may already hold the NEW conversation's wake note.
      if (wakeNotice && managed.contextGen === wakeNotice.gen) {
        managed.wakeNotice = null;
      }
      // The chat entry goes with the delivery, ahead of the delivered messages.
      // The slot is cleared only for the arm we sent: a merge during the send
      // made a new arm, which still has to go out.
      if (settingsNotice && managed.contextGen === settingsNotice.gen) {
        if (managed.settingsNotice === settingsNotice.arm)
          managed.settingsNotice = null;
        deps.logSettingsNotice(managed, settingsNotice.arm);
      }
      if (autoHandoffNotice && managed.contextGen === autoHandoffNotice.gen) {
        managed.autoHandoffNotice = null;
        // A failed setting handoff's pointer went out: this conversation now
        // has a turn of its own, so a later change reads it.
        managed.settingHandoffSource = null;
      }
      if (lastReplyNotice && managed.contextGen === lastReplyNotice.gen)
        managed.lastReplyNotice = null;
      // Compared by identity as well: an agent's abort during the send re-arms
      // the slot for a stop this turn never explained.
      if (
        stopNotice &&
        managed.contextGen === stopNotice.gen &&
        managed.stopNotice === stopNotice.arm
      ) {
        managed.stopNotice = null;
      }
      // By value: only alignAccountNow writes the slot, and it does not run
      // while this turn is pending. A /clear during the send leaves it true.
      if (signInNotice && managed.signInNotice === signInNotice) {
        managed.signInNotice = null;
      }
    }
    // Before onSendAccepted: its queue drain writes the record in the same
    // store write that takes the items out of the queue. Only for the
    // session the send went to: a swap during the send installed another
    // one, and these items do not belong to its conversation. A process that
    // ended by itself during the send leaves the conversation as it was, so
    // its items are recorded too (Claude: the CLI reports a missing
    // conversation and exits while the send waits for the MCP servers). Not
    // after a Stop during the send: the record would send the stopped message
    // again.
    const { session, turnCancelToken, streamEndToken } = managed.sessionManager;
    const endedByItself =
      session === null &&
      streamEndToken > cancelTokenAtEntry &&
      streamEndToken === turnCancelToken;
    if (
      (session === sentTo || endedByItself) &&
      !managed.sessionManager.cancelSince(cancelTokenAtEntry)?.stopped
    ) {
      recorded = (opts.resend?.length ?? 0) > 0;
      deps.recordUnsavedDelivery(
        managed,
        opts.resend,
        !onSendAccepted,
        receipt?.inputId ?? null,
      );
    }
    if (onSendAccepted) {
      try {
        onSendAccepted();
      } catch (err) {
        // onSendAccepted is caller-controlled (typically log entries +
        // queue drain). A throw here would be a caller bug - the turn is
        // already in flight on the backend, so we log and continue.
        console.error(`[runAgentTurn] onSendAccepted threw:`, err);
      }
    }
    // After the input's entries, so it reads under the member's message.
    if (usageHeadsUp) deps.logUsageHeadsUp(managed, usageHeadsUp);
    await turn;
  } catch (err) {
    thrown = err;
    cutNotTold();
    // The conversation is gone and no record holds the message (a skill run
    // makes none): the caller puts it back, as after a refused send. Not
    // after a Stop, which ended the message.
    if (
      err instanceof StoredSessionNotFoundError &&
      !err.beforeSend &&
      !recorded &&
      !managed.sessionManager.cancelSince(cancelTokenAtEntry)?.stopped
    )
      thrown = new StoredSessionNotFoundError(err.message, err.sessionId, true);
    // If session.send (or anything before `await turn`) threw, the deferred
    // remains parked in managed.sessionManager.pendingTurn. Reject and clear it only when we
    // still own it so
    // awaiting callers don't hang and concurrent abort/state logic doesn't
    // observe a phantom in-flight turn.
    if (ownPending && managed.sessionManager.pendingTurn === ownPending) {
      managed.sessionManager.pendingTurn = null;
      try {
        ownPending.reject(err);
      } catch {
        // Already-rejected deferred - fine.
      }
    }
    checkLetGo();
    // SessionSwappedError = a swap (abort, /resume, /model, /effort, /clear,
    // editMessage fork install) after the backend took the message. A cancel
    // before the send was thrown by checkCancelled above.
    //
    // A swap while session.send waits closes the session it sends to, and
    // the send then throws its own error (Codex: "session is closed" while a
    // woken session still boots, task 8c15e93e). The swap already rejected
    // this turn: throw what a cancel before the send throws, instead of
    // putting the agent in error.
    //
    // The process can also end on its own while session.send waits, which
    // rejects this turn as a death. A cancel after that, before the send
    // throws, still decides what happens to the message. `settled !== err`:
    // the backend did not take it.
    if (
      !(err instanceof SessionSwappedError) &&
      ownPending &&
      managed.sessionManager.pendingTurn !== ownPending &&
      managed.sessionManager.turnCancelToken !== cancelTokenAtEntry
    ) {
      const settled = await turn.then(
        () => undefined,
        (e: unknown) => e,
      );
      if (settled instanceof SessionSwappedError)
        thrown = cancelError(settled.message) ?? settled;
      else {
        const { streamEndToken } = managed.sessionManager;
        if (settled !== err && streamEndToken > cancelTokenAtEntry)
          thrown = cancelError(undefined, streamEndToken) ?? err;
      }
    }
  }

  if (thrown !== undefined) {
    // Re-throw whatever the underlying turn threw so the caller's catch
    // handles its own error semantics. Cast through Error: every realistic
    // throw site (session.send / await turn / pre-send guards) produces an
    // Error subclass.
    throw thrown as Error;
  }
}

/** Whether a notice that waits for the next send tells of cut work
 *  (ManagedAgent.cutWork). */
export function cutNoticeArmed(
  managed: Pick<ManagedAgent, "wakeNotice" | "settingsNotice">,
): boolean {
  return (
    managed.wakeNotice !== null || managed.settingsNotice?.interrupted === true
  );
}

const USER_MESSAGE_SEPARATOR = "\n\nUser message:\n";

// Boundary between the final envelope block and the user payload, anchored on
// the full closing line so we don't false-strip on a `---` substring that
// happens to precede the separator inside a block body. Requiring the
// separator right after the closing line is also what makes this find the LAST
// block when several fire on the same turn.
const END_ENVELOPE_AND_SEPARATOR =
  /(?:^|\n)--- end isomux: [a-z0-9_-]+ ---\n\nUser message:\n/;

/** Recover the unwrapped `sdkText` from a backend-recorded user message.
 *
 *  When at least one built-in block fires, `runAgentTurn` rewrites the
 *  outgoing text as `${blocks}${USER_MESSAGE_SEPARATOR}${sdkText}` (see step 5
 *  above). The backend persists the wrapped form into its session transcript,
 *  but the isomux log entry only carries the unwrapped `sdkText`. Edit-message
 *  matching needs the two to line up, so this helper strips the wrap back off.
 *
 *  Returns the input unchanged when no wrap is present. Two guards keep regular
 *  user text safe from accidental stripping:
 *    1. The text must start with `--- begin isomux: `.
 *    2. The boundary regex matches the FULL `--- end isomux: <id> ---`
 *       closing line shape (not just three dashes), so a block body containing
 *       `---` immediately before a stray separator can't short-circuit the split.
 *  The FIRST match wins, which is the structural boundary - anything that looks
 *  like the pattern in the user payload comes later in the string. */
export function stripOutboundEnvelope(text: string): string {
  if (!text.startsWith("--- begin isomux: ")) {
    return text;
  }
  const m = END_ENVELOPE_AND_SEPARATOR.exec(text);
  if (!m) return text;
  return text.slice(m.index + m[0].length);
}

// Design: internal-docs/context-fullness-visibility.md §2. The server injects a
// one-line fullness notice into the agent's NEXT outbound message the first time
// the conversation crosses each threshold, so system-prompt rules like "wrap up
// past 200k" fire even when the agent never thinks to poll GET .../context.
// Reads live on ManagedAgent (contextUsage / contextSampleInFlight /
// firedAgentThresholds) - no dependency injection needed; the fired-set is
// reset/restored by resetContextUsage in agent-manager at conversation
// boundaries.

// How long the pre-send step waits for the just-finished turn's fire-and-forget
// sample to land before proceeding with whatever snapshot is already committed.
// A notice delayed by one turn beats delaying every send.
export const CONTEXT_NOTICE_SAMPLE_WAIT_MS = 500;

// Fullness bands (raw percentage), ascending. Once each per conversation
// generation, per audience: the agent-facing injected notice here, and the
// member-facing ephemeral chat line (agent-manager's maybeEmitUiContextNotice)
// share the SAME bands but separate fired-sets. Kept in step with the UI color
// bands in the design doc §3 (50 = orange/plan-around-it, 75 = red/wrap-up).
//
// minWindowTokens gates a band on the REPORTED window size: the 50 band is an
// early budget warning that on a small window (e.g. Codex's ~250k) fires
// within a few turns of normal work and reads as noise, while the 75 wrap-up
// band stays useful at any size. Keyed on maxTokens, not the
// backend, so it self-adjusts if window sizes change.
export const CONTEXT_NOTICE_BANDS = [
  { pct: 50, minWindowTokens: 500_000 },
  { pct: 75, minWindowTokens: 0 },
] as const;

export function formatContextNotice(
  threshold: number,
  snap: { totalTokens: number; maxTokens: number; percentage: number },
): string {
  const pct = Math.round(snap.percentage);
  const used = snap.totalTokens.toLocaleString("en-US");
  const max = snap.maxTokens.toLocaleString("en-US");
  const advice =
    threshold >= 75
      ? "Wrap up: finish or hand off current work."
      : "Budget accordingly.";
  return `[context check: ${pct}% full - ${used} / ${max} tokens. ${advice}]`;
}

// Auto-loaded memory is capped per scope (shared/memory-caps.ts) and the
// caps are HARD: a save that would push a scope over is refused at write time
// (fail loud and early); nothing is ever silently dropped
// from the prompt. This notice arrives as a MESSAGE, which asks for a decision,
// and it fires BEFORE the cap is reached so the trimming can happen while
// saves still succeed. A message rather than a prompt line is also deliberate:
// a size figure in the system prompt would change on every write, which is the
// kind of per-agent variability the prompt keeps out.
//
// Armed by agent-manager at session creation (it already renders memory there)
// and consumed here on the first accepted send of the conversation.

// A scope this full (fraction of its cap) is worth telling the agent about.
// At 1.0 new saves to the scope are refused; 0.8 gives the member a chance to
// curate before that happens. Fills above 1 exist only on legacy files written
// before caps were write-enforced.
export const MEMORY_NOTICE_FILL_RATIO = 0.8;

/** The session-start memory notice, or null when every scope is comfortably
 *  under its cap. Scopes are listed fullest first, and only the ones at or over
 *  the ratio are named - the point is what to trim, not an inventory. */
export function formatMemoryNotice(
  measurements: readonly {
    label: string;
    contentChars: number;
    cap: number;
  }[],
): string | null {
  const full = measurements
    .map((m) => ({ label: m.label, fill: m.contentChars / m.cap }))
    .filter((m) => m.fill >= MEMORY_NOTICE_FILL_RATIO)
    .sort((a, b) => b.fill - a.fill);
  if (full.length === 0) return null;
  const listed = full
    .map((m) =>
      m.fill >= 1
        ? `${m.label} at ${Math.round(m.fill * 100)}% (at or over its cap; saves to it fail until it is trimmed)`
        : `${m.label} at ${Math.round(m.fill * 100)}% of its cap`,
    )
    .join(", ");
  return (
    `[memory check: auto-loaded memory is close to its size cap - ${listed}. ` +
    `Caps are hard: a save that would put a scope over its cap is refused. ` +
    `Offer the member specific trims, applying them through the memory read and PUT routes after approval. ` +
    `Let the member know they can also edit memory in Settings.]`
  );
}

/** The highest fullness threshold newly reached (percentage >= threshold) but
 *  not yet fired this generation, or null. Bands whose minWindowTokens exceeds
 *  the reported window are skipped. Pure read - never mutates the fired set.
 *  Uses the raw float percentage, never a rounded display value. */
export function pickContextThreshold(managed: ManagedAgent): number | null {
  const snap = managed.contextUsage;
  if (!snap) return null;
  let chosen: number | null = null;
  for (const band of CONTEXT_NOTICE_BANDS) {
    if (snap.maxTokens < band.minWindowTokens) continue;
    if (
      snap.percentage >= band.pct &&
      !managed.firedAgentThresholds.has(band.pct)
    )
      chosen = band.pct;
  }
  return chosen;
}

/** Bounded-await the in-flight sample so the notice reflects the just-finished
 *  turn, then evaluate thresholds against the current snapshot (re-read AFTER
 *  the await, so a mid-await conversation reset degrades cleanly to null). If
 *  the first sample clears multiple bands at once (e.g. lands at 87%), only the
 *  HIGHEST newly-reached band is emitted. Does NOT mark the threshold fired -
 *  that happens only once the send is accepted, so a failed/swapped send never
 *  burns a notice. Captures `contextGen` for the send-accept guard: everything
 *  from here to `session.send()` is synchronous, so this equals the generation
 *  in effect at send time - a reset during the send await bumps `contextGen`
 *  (and replaces the fired-set), and the guard then skips the stale mark. */
async function buildContextNoticeBlock(
  managed: ManagedAgent,
  sampleDeadline: number,
): Promise<{ threshold: number; block: string; gen: number } | null> {
  // Codex compacts its own thread, so /clear or /handoff advice is wrong.
  // OpenCode is also opted out by default: its six connected models measured
  // 200k-1,048,576-token windows on 2026-08-31, but this lane did not prove
  // when its harness-owned compaction makes the advice useful. The bands below
  // already handle different and unknown window sizes without this guard.
  if (
    managed.info.agentType === "codex" ||
    managed.info.agentType === "opencode"
  )
    return null;
  // The automatic handoff stands in for the wrap-up advice while it can still
  // run; nothing is marked fired, so a failed or paused attempt brings it back.
  if (autoHandoffPossible(managed)) return null;
  // The sample in flight now, which may have started during the admission.
  const inFlight = managed.contextSampleInFlight;
  const waitMs = sampleDeadline - Date.now();
  if (inFlight && waitMs > 0) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      inFlight,
      new Promise<void>((res) => (timer = setTimeout(res, waitMs))),
    ]);
    clearTimeout(timer);
  }
  const threshold = pickContextThreshold(managed);
  // pickContextThreshold returns non-null only when contextUsage is present.
  if (threshold === null || !managed.contextUsage) return null;
  return {
    threshold,
    block: formatContextNotice(threshold, managed.contextUsage),
    gen: managed.contextGen,
  };
}

/** Mark `threshold` and every lower threshold fired for this generation. When a
 *  first sample clears multiple bands, only the highest emitted a notice, but
 *  all lower ones are consumed here so they never fire redundantly on a later
 *  turn. The set is reset with the conversation generation (resetContextUsage). */
export function markContextThresholdFired(
  managed: ManagedAgent,
  threshold: number,
): void {
  for (const band of CONTEXT_NOTICE_BANDS) {
    if (band.pct <= threshold) managed.firedAgentThresholds.add(band.pct);
  }
}
