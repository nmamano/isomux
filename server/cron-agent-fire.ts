// The fires of a job with an agent target, which open no session.
//
// A plain one (task a0c26f59) sends the prompt to that agent as a message
// from the schedule.
//
// A command job's (task ab6851f2) runs a shell command in its folder with no
// model, and messages its agent target only when the command prints
// something, exits non-zero, is ended by a signal or the time limit, or
// cannot start. A quiet run (exit 0, no output) sends nothing, so it costs no
// model turn.
//
// The command runs as an ask's Run does (ask-command-runner.ts): the terminal
// panel's shell and environment for the job's member, through that member's
// host, with no terminal and no input. It gets no run token.

import {
  ASK_RUN_OUTPUT_TAIL,
  ASK_RUN_TIMEOUT_MS,
  startAskRunOn,
  type AskRunResult,
} from "./ask-command-runner.ts";
import type { HostWork } from "./agent-host-work.ts";
import { cwdProblem } from "./cwd-utils.ts";
import { agentCwdProblem, memberFolderHost } from "./agent-folder.ts";
import { errMessage } from "../shared/errors.ts";
import { errorText } from "./localized-error.ts";
import { hostFor } from "./member-hosts.ts";
import { terminalEnvForUser, type TerminalDeps } from "./terminal.ts";
import {
  generateCronjobRunId,
  type Cronjob,
  type CronjobCommandResult,
  type CronjobRun,
  type CronjobTarget,
} from "../shared/types.ts";
import {
  logTextFields,
  msg,
  type LogText,
} from "../shared/i18n/log-message.ts";
import {
  runEndFields,
  runStartFields,
  type RunEnd,
} from "./cronjob-run-state.ts";
import type { ServerStays } from "./cronjob-restart.ts";
import type { CommandRun, DeliveryRun, RunOwner } from "./cronjob-run-slots.ts";
import type { CwdProblem } from "./cwd-utils.ts";

export type CommandJob = Cronjob & { command: string; target: CronjobTarget };

// `track` gets the command as work, in the step that starts it.
export type RunCommand = (
  job: Cronjob & { command: string },
  opts: { cwd: string; track: (work: HostWork) => void },
) => Promise<{ done: Promise<AskRunResult> }>;

// `recheck`, when given, is the run start's limit check again on the job as
// it is after the send's last await, in the same step as the send: a
// refusal is the send's reason.
export type DeliverToAgent = (
  job: Cronjob & { target: CronjobTarget },
  text: string,
  recheck?: (current: Cronjob) => LogText | null,
) => Promise<
  | { ok: true; messageId: string; agentName: string }
  | { ok: false; reason: LogText }
>;

// The production runCommand: the terminal panel's shell and environment for
// the job's member (throws when the member's variables cannot be read), with
// TERM=dumb, through the member's host.
export function startScheduleCommand(
  deps: Pick<TerminalDeps, "buildEnvForUserId">,
): RunCommand {
  return async (job, opts) => {
    const userId = job.userId ?? null;
    const host = hostFor(userId);
    const { shell, env } = terminalEnvForUser(userId, {
      buildEnvForUserId: deps.buildEnvForUserId,
      host,
    });
    const { run, work } = startAskRunOn(host, "a schedule's command", {
      command: job.command,
      cwd: opts.cwd,
      env: { ...env, TERM: "dumb" },
      shell,
    });
    opts.track(work);
    return run;
  };
}

// Whether a command's end needs nobody: exit 0 and no output.
export function quietEnd(result: AskRunResult): boolean {
  return (
    result.exitCode === 0 &&
    result.signal === null &&
    !result.timedOut &&
    result.output.trim().length === 0
  );
}

// A fence longer than every backtick run in `text`, so the text cannot
// close it.
function fenceFor(text: string): string {
  let longest = 0;
  for (const run of text.match(/`+/g) ?? [])
    longest = Math.max(longest, run.length);
  return "`".repeat(Math.max(3, longest + 1));
}

function fenced(text: string): string {
  const fence = fenceFor(text);
  return `${fence}\n${text}\n${fence}`;
}

function endLine(result: AskRunResult, stopped?: string): string {
  return stopped !== undefined
    ? `it was stopped before it finished. ${stopped}`
    : `${howItEnded(result)}.`;
}

function howItEnded(result: AskRunResult): string {
  if (result.timedOut)
    return `it was stopped after ${ASK_RUN_TIMEOUT_MS / 60_000} minutes`;
  if (result.signal !== null) return `it was ended by ${result.signal}`;
  if (result.exitCode !== 0) return `it exited with code ${result.exitCode}`;
  return "it exited with code 0 and printed output";
}

// `stopped`: why the command was stopped from outside, a sentence.
type CommandEnd =
  { result: AskRunResult; stopped?: string } | { startError: string };

// The message to the agent target. The prompt and a webhook's data come
// first, as written; then how the command ended, the command, and its output.
export function commandMessage(input: {
  jobName: string;
  prompt: string;
  block?: string;
  command: string;
  end: CommandEnd;
}): string {
  const report =
    "result" in input.end
      ? [
          `Schedule "${input.jobName}" ran its command, and ${endLine(input.end.result, input.end.stopped)}`,
          `Command:\n${fenced(input.command)}`,
          ...(input.end.result.output.trim().length > 0
            ? [
                `Output (last ${ASK_RUN_OUTPUT_TAIL} characters at most, secrets masked):\n${fenced(input.end.result.output)}`,
              ]
            : []),
        ]
      : [
          `Schedule "${input.jobName}" could not run its command: ${input.end.startError}`,
          `Command:\n${fenced(input.command)}`,
        ];
  return [input.prompt.trim(), (input.block ?? "").trim(), ...report]
    .filter((part) => part.length > 0)
    .join("\n\n");
}

function commandResultOf(result: AskRunResult): CronjobCommandResult {
  return {
    exitCode: result.exitCode,
    signal: result.signal,
    timedOut: result.timedOut,
    durationMs: result.durationMs,
    output: result.output,
  };
}

// The limit check of an isolated member's run: a refusal, or a pass with
// its recheck. The recheck is sync: it keeps the folder answers the check
// read through the member's runner and reads the maker's limits and the
// owner's pack again, so the start can follow it in the same step, after
// the last await.
export type MemberLimitCheck =
  { refusal: LogText } | { refusal: null; recheck: () => LogText | null };

// cronjob-manager.ts FireSlot.
export interface FireSlot {
  at: number;
  commit: () => void;
}

export interface AgentFireDeps {
  now: () => number;
  limitRefusal?: (job: Cronjob) => LogText | null;
  // Why a process may not start for the job as it was at the fire: its host
  // changes or changed, or the job is gone.
  startRefusal: (job: Cronjob) => LogText | null;
  // Tracks the work of a run on its host (cronjob-host-hold.ts).
  track: (job: Cronjob, work: HostWork) => void;
  // limitRefusal for a job of an isolated member, whose folders resolve
  // through their runner (MemberLimitCheck).
  memberLimitCheck?: (job: Cronjob) => Promise<MemberLimitCheck>;
  runCommand?: RunCommand;
  deliverToAgent?: DeliverToAgent;
  appendRun: (jobId: string, run: CronjobRun) => void;
  announce: (run: CronjobRun) => void;
  hold: (owner: RunOwner) => void;
  owns: (owner: RunOwner) => boolean;
  endRun: (owner: RunOwner, end: RunEnd, extra?: Partial<CronjobRun>) => void;
  findRun: (jobId: string, runId: string) => CronjobRun | null;
  startCwdText: (problem: CwdProblem) => LogText;
  // Asked before an end counts that a stop of the server can have caused.
  serverStays: ServerStays;
}

// The fire of a command job. The row is written before anything runs, so
// Run now and a webhook can answer its id. Its owner holds the run's slot
// from the start of the command to the end of the send, so a scheduled slot
// that comes meanwhile is skipped.
export function fireCommandJob(
  deps: AgentFireDeps,
  job: CommandJob,
  trigger: CronjobRun["trigger"],
  extra: {
    triggeredBy?: string;
    webhook?: NonNullable<CronjobRun["webhook"]>;
    block?: string;
    slot?: FireSlot;
  },
): CronjobRun {
  const jobId = job.id;
  const runId = generateCronjobRunId();
  const now = deps.now();
  // The limits refuse the job as a whole: nothing runs and nobody is told.
  // An isolated member's job is checked through their host, after the
  // record (below).
  const member = memberFolderHost(job.userId) !== null;
  const refusal =
    deps.startRefusal(job) ??
    (member ? null : (deps.limitRefusal?.(job) ?? null));
  const startState =
    refusal === null
      ? runStartFields()
      : runEndFields({ status: "failed", reason: refusal }, now);
  const placeholderSessionId = `message-${runId}`;
  const run: CronjobRun = {
    id: runId,
    cronjobId: jobId,
    cronjobName: job.name,
    trigger,
    ...(extra.slot ? { slotAt: extra.slot.at } : {}),
    startedAt: now,
    ...startState,
    turn: "first",
    promptSnapshot:
      extra.block === undefined
        ? job.prompt
        : `${job.prompt}\n\n${extra.block}`,
    agentTypeSnapshot: job.agentType,
    modelFamilySnapshot: job.modelFamily,
    effortSnapshot: job.effort,
    cwdSnapshot: job.cwd,
    permissionModeSnapshot: job.permissionMode,
    ...(job.codexSandbox ? { codexSandboxSnapshot: job.codexSandbox } : {}),
    rootSessionId: placeholderSessionId,
    currentSessionId: placeholderSessionId,
    previewText: startState.errorReason ?? "",
    ...(extra.triggeredBy ? { triggeredBy: extra.triggeredBy } : {}),
    ...(extra.webhook ? { webhook: extra.webhook } : {}),
    commandSnapshot: job.command,
  };
  // Throws on a failed write: nothing below runs, and a tick keeps the slot.
  deps.appendRun(jobId, run);
  extra.slot?.commit();
  deps.announce(run);
  if (refusal !== null) return run;

  const owner: CommandRun = { kind: "command", jobId, runId, trigger };
  deps.hold(owner);
  const message = (end: CommandEnd) =>
    commandMessage({
      jobName: job.name,
      prompt: job.prompt,
      ...(extra.block !== undefined ? { block: extra.block } : {}),
      command: job.command,
      end,
    });

  // Sends `text`; ends the run with `end` when the send works, else failed
  // with the send's reason.
  const send = async (
    text: string,
    end: RunEnd,
    kept: Partial<CronjobRun>,
  ): Promise<void> => {
    const deliver = deps.deliverToAgent;
    let reason: LogText;
    try {
      if (!deliver) {
        reason = msg("systemEntries.scheduleRun.sendFailed", {
          error: "this office cannot send schedule messages",
        });
      } else {
        const sent = await deliver(job, text);
        if (sent.ok) {
          deps.endRun(owner, end, {
            ...kept,
            ...(end.status === "completed"
              ? { previewText: sent.agentName }
              : {}),
            targetAgentSnapshot: {
              agentId: job.target.agentId,
              agentName: sent.agentName,
            },
          });
          return;
        }
        reason = sent.reason;
      }
    } catch (err) {
      console.error(
        `Cronjob run ${runId} send to ${job.target.agentId} failed:`,
        errMessage(err),
      );
      reason = msg("systemEntries.scheduleRun.sendFailed", {
        error: errorText(err),
      });
    }
    // A failed start keeps its own reason: the send failing too is logged.
    deps.endRun(
      owner,
      end.status === "failed" ? end : { status: "failed", reason },
      kept,
    );
  };

  const brokenCheck = (err: unknown) =>
    errMessage(err) || "Cannot check the schedule's limits";
  // The checks and the start of the command. "refused": nothing ran and
  // nobody is told, as for the office's limits. "failed": the agent is told.
  type Refused = { kind: "refused"; reason: LogText };
  type Failed = { kind: "failed"; reason: LogText };
  type Start =
    Refused | Failed | { kind: "started"; done: Promise<AskRunResult> };
  const startFailed = (err: unknown) =>
    failed(
      msg("systemEntries.scheduleRun.commandStartFailed", {
        error: errorText(err),
      }),
    );
  const refused = (reason: LogText): Refused => ({ kind: "refused", reason });
  const failed = (reason: LogText): Failed => ({ kind: "failed", reason });
  const start = async (): Promise<Start> => {
    let recheck: (() => LogText | null) | null = null;
    if (member) {
      try {
        const check = await deps.memberLimitCheck?.(job);
        if (check && check.refusal !== null) return refused(check.refusal);
        if (check) recheck = check.recheck;
      } catch (err) {
        return refused(brokenCheck(err));
      }
    }
    let problem: CwdProblem | null;
    try {
      // An isolated member's folder: through their host, as the member.
      problem = member
        ? await agentCwdProblem(job.cwd, job.userId)
        : cwdProblem(job.cwd);
    } catch (err) {
      return failed(errMessage(err) || "Invalid cwd");
    }
    // After the last await, in the start's own step: the run may have ended,
    // the host of the job may have changed, and an owner may have demoted an
    // isolated member's maker or saved a pack meanwhile.
    if (!deps.owns(owner)) return refused("The run ended before its start");
    const moved = deps.startRefusal(job);
    if (moved !== null) return refused(moved);
    if (problem) return failed(deps.startCwdText(problem));
    try {
      const late = recheck?.() ?? null;
      if (late !== null) return refused(late);
    } catch (err) {
      return refused(brokenCheck(err));
    }
    if (!deps.runCommand)
      return failed(
        msg("systemEntries.scheduleRun.commandStartFailed", {
          error: "this office cannot run schedule commands",
        }),
      );
    try {
      owner.started = true;
      const run = await deps.runCommand(job, {
        cwd: job.cwd,
        track: (work) => deps.track(job, work),
      });
      return { kind: "started", done: run.done };
    } catch (err) {
      return startFailed(err);
    }
  };

  type Ended = { kind: "ended"; result: AskRunResult };
  const endedByItself = (begun: Refused | Failed | Ended): boolean =>
    begun.kind === "ended" &&
    (begun.result.timedOut ||
      (begun.result.exitCode === 0 && begun.result.signal === null));

  const toTheEnd = async (): Promise<Refused | Failed | Ended> => {
    const starting = start();
    deps.track(job, { what: "a schedule's start", done: starting });
    const begun = await starting;
    if (begun.kind !== "started") return begun;
    try {
      return { kind: "ended", result: await begun.done };
    } catch (err) {
      return startFailed(err);
    }
  };

  void (async () => {
    const begun = await toTheEnd();
    // A run that was stopped before its command started has ended.
    if (!deps.owns(owner)) return;
    // A stop of the server ends the command too, or its start. Then nothing is
    // sent and the row stays: the next boot ends it (cronjob-restart.ts).
    if (owner.stopped === undefined && !endedByItself(begun)) {
      if (!(await deps.serverStays()) || !deps.owns(owner)) return;
    }
    if (begun.kind === "refused") {
      deps.endRun(owner, { status: "failed", reason: begun.reason });
      return;
    }
    if (begun.kind === "failed") {
      const reason = owner.stopped ?? begun.reason;
      await send(
        message({ startError: logTextFields(begun.reason).content }),
        { status: "failed", reason },
        {},
      );
      return;
    }
    const { result } = begun;
    const kept = { commandResult: commandResultOf(result) };
    if (owner.stopped !== undefined) {
      await send(
        message({ result, stopped: logTextFields(owner.stopped).content }),
        { status: "failed", reason: owner.stopped },
        kept,
      );
      return;
    }
    if (quietEnd(result)) {
      deps.endRun(owner, { status: "completed", reason: null }, kept);
      return;
    }
    await send(
      message({ result }),
      { status: "completed", reason: null },
      kept,
    );
  })().catch((err: unknown) => {
    // Nothing here may reach the process: Bun ends the server on an
    // unhandled rejection. A row that cannot be saved does not throw
    // (cronjob-run-ends.ts), and endRun dropped the slot before the write.
    console.error(`Cronjob run ${runId} end failed:`, errMessage(err));
  });
  return deps.findRun(jobId, runId) ?? run;
}

// A fire of a job with an agent target and no command: the prompt goes to
// that agent as a message from the schedule, and no session runs. The row is
// written before the send, so Run now and a webhook can answer its id. Its
// owner is a delivery, not a session, so a send in flight never makes the
// next slot a skip.
export function fireToAgentJob(
  deps: AgentFireDeps,
  job: Cronjob,
  target: CronjobTarget,
  trigger: CronjobRun["trigger"],
  extra: {
    triggeredBy?: string;
    webhook?: NonNullable<CronjobRun["webhook"]>;
    slot?: FireSlot;
  },
  prompt: string,
): CronjobRun {
  const jobId = job.id;
  const runId = generateCronjobRunId();
  const now = deps.now();
  // The maker agent's limits (below Standard) still stop the fire.
  const refusal = deps.limitRefusal?.(job) ?? null;
  const startState =
    refusal === null
      ? runStartFields()
      : runEndFields({ status: "failed", reason: refusal }, now);
  const placeholderSessionId = `message-${runId}`;
  const run: CronjobRun = {
    id: runId,
    cronjobId: jobId,
    cronjobName: job.name,
    trigger,
    ...(extra.slot ? { slotAt: extra.slot.at } : {}),
    startedAt: now,
    ...startState,
    turn: "first",
    promptSnapshot: prompt,
    agentTypeSnapshot: job.agentType,
    modelFamilySnapshot: job.modelFamily,
    effortSnapshot: job.effort,
    cwdSnapshot: job.cwd,
    permissionModeSnapshot: job.permissionMode,
    ...(job.codexSandbox ? { codexSandboxSnapshot: job.codexSandbox } : {}),
    rootSessionId: placeholderSessionId,
    currentSessionId: placeholderSessionId,
    previewText: startState.errorReason ?? "",
    ...(extra.triggeredBy ? { triggeredBy: extra.triggeredBy } : {}),
    ...(extra.webhook ? { webhook: extra.webhook } : {}),
    targetAgentSnapshot: { agentId: target.agentId, agentName: "" },
  };
  // Throws on a failed write: nothing below runs, and a tick keeps the slot.
  deps.appendRun(jobId, run);
  extra.slot?.commit();
  deps.announce(run);
  if (refusal !== null) return run;

  const owner: DeliveryRun = { kind: "delivery", jobId, runId };
  deps.hold(owner);
  const failWith = (reason: LogText) =>
    deps.endRun(owner, { status: "failed", reason });
  const deliver = deps.deliverToAgent;
  if (!deliver) {
    failWith(
      msg("systemEntries.scheduleRun.sendFailed", {
        error: "this office cannot send schedule messages",
      }),
    );
    return deps.findRun(jobId, runId) ?? run;
  }
  void (async () => {
    try {
      // The maker's limits again on the job as it is after the send's await
      // (deliverCronjobToAgent), right before the enqueue.
      const result = await deliver(
        { ...job, target },
        prompt,
        (current) => deps.limitRefusal?.(current) ?? null,
      );
      if (!result.ok) {
        failWith(result.reason);
        return;
      }
      deps.endRun(
        owner,
        { status: "completed", reason: null },
        {
          previewText: result.agentName,
          targetAgentSnapshot: {
            agentId: target.agentId,
            agentName: result.agentName,
          },
        },
      );
    } catch (err) {
      console.error(
        `Cronjob run ${runId} send to ${target.agentId} failed:`,
        errMessage(err),
      );
      failWith(
        msg("systemEntries.scheduleRun.sendFailed", {
          error: errorText(err),
        }),
      );
    }
  })();
  return run;
}
