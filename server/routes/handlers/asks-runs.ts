// The runs a member starts from an ask's card.

import {
  askRunLine,
  askRunNotice,
  askRunReply,
  type AskRunResult,
} from "../../ask-command-runner.ts";
import {
  isRunnableCommand,
  runSucceeded,
} from "../../../shared/runnable-command.ts";
import { ok, fail, noContent, type RouteHandler } from "../executor.ts";
import type { Identity } from "../../identity/index.ts";
import { RUN_NOT_YOURS } from "../../identity/member-reach.ts";
import type { AskCommandRun } from "../../../shared/types.ts";
import { isPolicyFailure } from "../../policy/schedules.ts";
import { AsksUnavailableError } from "../../ask-persistence.ts";
import { AgentMovingError } from "../../agent-host-work.ts";
import { askVisibleToChecked } from "../../ask-audience.ts";
import type { AsksDeps } from "./asks.ts";
import type { AskHandlerContext } from "./asks-context.ts";
import type { askAnswers } from "./asks-answer.ts";

// The runs a member starts from an ask's card: its action step, its commands and
// the answer to a computer prompt.
export function askRuns(
  deps: AsksDeps,
  context: AskHandlerContext,
  { sendAnswer }: Pick<ReturnType<typeof askAnswers>, "sendAnswer">,
) {
  const { store } = deps;
  const {
    delivering,
    audienceFor,
    readableBy,
    unchecked,
    answeredBy,
    notFound,
    computerPrompt,
    dispatchFailure,
    running,
  } = context;

  // Asks with a command run in flight (task c3b91695): one at a time.
  const commandRunning = new Set<string>();

  // POST /api/asks/:askId/computer-answer: the route admits a member's
  // browser session only; computer-prompts.ts checks the card and the member.
  const computerAnswer: RouteHandler = (ctx) => {
    const prompts = deps.computerPrompts;
    if (!prompts) return notFound();
    // A member's browser session only, also past the route guard: an
    // agent, an app or an API token never grants an app on a computer.
    const userId = ctx.identity.userId;
    if (ctx.identity.scope !== "user" || !userId) return notFound();
    const body = (ctx.body ?? {}) as Record<string, unknown>;
    const result = prompts.answer(
      ctx.params.askId,
      userId,
      body.answer,
      body.updatedAt,
    );
    return result.ok
      ? ok(undefined, 202)
      : fail(result.status, result.code, result.error);
  };

  // The member the ask is for runs its action step (task e3d1bc63): the
  // step's own route, dispatched as the caller, answers. The run does not
  // close the ask; the change does, through reconcile. A body with `seen`
  // runs nothing: it closes an ask that waits for the member to see how the
  // command ended (task 34574d6e).
  const runAction: RouteHandler = async (ctx) => {
    const id = ctx.params.askId;
    const entry = store.get(id);
    if (!entry?.memberUserId) return notFound();
    const seen = askVisibleToChecked(
      entry,
      ctx.identity.userId,
      audienceFor(ctx.identity),
    );
    if (isPolicyFailure(seen)) return unchecked(seen);
    if (!seen) return notFound();
    if (entry.computer) return computerPrompt();
    const runs = deps.stepRuns;
    const pick = ctx.body as { seen?: unknown } | null | undefined;
    if (typeof pick === "object" && pick !== null && "seen" in pick) {
      const { step } = entry;
      if (!step || !runs?.closeSeen)
        return fail(409, "not_runnable", "This ask has no result to close.");
      const refused = await runs.closeSeen({ ...entry, step }, pick.seen);
      return refused
        ? fail(refused.status, refused.code, refused.message)
        : noContent();
    }
    const run =
      entry.step && runs
        ? runs.routeOf(
            entry.step,
            entry.memberUserId,
            ctx.callerSessionIdHash,
            ctx.body,
          )
        : null;
    if (!runs || !run)
      return fail(409, "not_runnable", "This ask has no action to run.");
    if (!run.ok) return fail(run.status, run.code, run.message);
    // Claimed before the first await.
    if (running.has(id))
      return fail(409, "action_in_flight", "This action is running.");
    running.add(id);
    try {
      // The routes in order, to the end of the list even when the change
      // closes the ask on the way; the first refusal stops the run and
      // answers. The last route's answer is the run's.
      let res: { status: number; body: unknown } = { status: 204, body: null };
      for (const route of run.routes) {
        res = await runs.dispatch(ctx.identity, route, {
          askId: id,
          callerSessionIdHash: ctx.callerSessionIdHash,
          // None only on a hand-built context: refuse, never a frozen identity.
          resolveAgain: ctx.resolveAgain ?? (() => null),
        });
        if (res.status >= 400) break;
      }
      if (res.status < 400)
        return res.status === 204 ? noContent() : ok(res.body, res.status);
      return dispatchFailure(res);
    } finally {
      running.delete(id);
    }
  };

  // The member's Run of one of the ask's commands (task c3b91695). The run
  // starts here and ends in finishRun; the route answers at the start.
  const runCommand: RouteHandler = async (ctx) => {
    const runs = deps.commandRuns;
    const entry = readableBy(ctx.identity, ctx.params.askId);
    if (isPolicyFailure(entry)) return unchecked(entry);
    if (!entry || !deps.agent(entry.agentId) || !ctx.identity.userId)
      return notFound();
    if (entry.computer) return computerPrompt();
    if (!runs || entry.secret || entry.sudo || entry.messaging)
      return fail(409, "not_runnable", "This ask has no command to run.");
    const refusal = runs.refusal(ctx.identity, entry.agentId);
    if (refusal === "terminal_forbidden")
      return fail(
        403,
        refusal,
        "You cannot use this agent's terminal, so you cannot run its commands.",
      );
    if (refusal === "member_reach") return fail(403, refusal, RUN_NOT_YOURS);
    // A failure of the policy core: a bug, not a refusal (core.ts).
    if (refusal === "policy_facts_invalid" || refusal === "policy_engine_error")
      return fail(500, refusal);
    if (refusal === "agent_limited")
      return fail(403, refusal, "Run is off for agents below Standard access.");
    const command = (ctx.body as { command?: unknown } | null)?.command;
    if (typeof command !== "string" || !entry.commands?.includes(command))
      return fail(
        409,
        "command_changed",
        "The ask no longer has this command. Read it again.",
      );
    if (!isRunnableCommand(command))
      return fail(
        409,
        "command_not_runnable",
        "This command has characters that do not show, so it has no Run.",
      );
    // Claimed before the first await, until the run's end is handled.
    if (commandRunning.has(entry.id))
      return fail(409, "run_in_progress", "A command of this ask is running.");
    commandRunning.add(entry.id);
    const run: AskCommandRun = {
      command,
      by: ctx.identity.userId,
      startedAt: runs.now(),
      state: "running",
    };
    let started: { done: Promise<AskRunResult> };
    try {
      store.setRun(entry.id, command, run);
      started = await runs.start(entry.agentId, command);
    } catch (err) {
      commandRunning.delete(entry.id);
      try {
        store.setRun(entry.id, command, null);
      } catch (cleanup) {
        console.error(
          `[asks] ${entry.id}: a failed run stays running:`,
          cleanup,
        );
      }
      if (err instanceof AsksUnavailableError) throw err;
      if (err instanceof AgentMovingError)
        return fail(409, "move_in_progress", err.message);
      console.error(`[asks] ${entry.id}: the command could not start:`, err);
      return fail(500, "run_failed", "The command could not start.");
    }
    const identity = ctx.identity;
    void started.done
      .then(
        (result) => finishRun(entry.id, entry.agentId, identity, run, result),
        (err: unknown) =>
          finishRun(entry.id, entry.agentId, identity, run, {
            exitCode: null,
            signal: null,
            timedOut: false,
            durationMs: runs.now() - run.startedAt,
            output: `The run failed: ${err instanceof Error ? err.message : String(err)}`,
          }),
      )
      .catch((err: unknown) =>
        console.error(`[asks] ${entry.id}: the end of a run failed:`, err),
      )
      .finally(() => commandRunning.delete(entry.id));
    return ok(run, 202);
  };

  // The end of a run. The store is read again: the ask can have closed, or
  // the agent can have dropped the command, while it ran. Then the agent
  // hears it: the ask's answer when every command of the ask has now
  // succeeded, else a notice.
  const finishRun = async (
    askId: string,
    agentId: string,
    identity: Identity,
    run: AskCommandRun,
    result: AskRunResult,
  ) => {
    const runs = deps.commandRuns!;
    const done: AskCommandRun = {
      ...run,
      state: "done",
      exitCode: result.exitCode,
      signal: result.signal,
      ...(result.timedOut ? { timedOut: true as const } : {}),
      durationMs: result.durationMs,
      output: result.output,
    };
    const member = deps.memberName(identity.userId ?? "") ?? "A member";
    const notice = () =>
      runs.notify(agentId, askRunNotice(askId, member, done), {
        askId,
        memberUserId: run.by,
        line: askRunLine(done),
      });
    const entry = store.get(askId);
    const written =
      entry && entry.commands?.includes(run.command)
        ? store.setRun(askId, run.command, done)
        : null;
    if (!written) return notice();
    const allSucceeded = (written.commands ?? []).every((command) =>
      written.runs?.some((r) => r.command === command && runSucceeded(r)),
    );
    // A failure of the policy core answers nothing for the member: the run's
    // notice goes to the agent, as for an ask the member no longer reads.
    const readable = readableBy(identity, askId);
    if (
      !allSucceeded ||
      delivering.has(askId) ||
      !readable ||
      isPolicyFailure(readable)
    )
      return notice();
    const text = askRunReply(written);
    delivering.add(askId);
    try {
      const accepted = await sendAnswer(
        identity,
        written,
        text,
        { dismissed: false, device: undefined },
        {
          kind: "close",
          how: { outcome: "replied", ...answeredBy(identity, text) },
        },
      );
      if (!accepted.ok) {
        console.warn(
          `[asks] ${askId}: the run's answer was refused (${accepted.code}); the ask stays open`,
        );
        return;
      }
    } finally {
      delivering.delete(askId);
    }
  };

  return { computerAnswer, runAction, runCommand };
}
