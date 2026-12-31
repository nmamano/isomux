// A run that a restart of the office cut (task 585d8ddc): what the boot does
// with its row, and which ends wait for the server stop to show first. The
// pure parts; cronjob-manager.ts and cronjob-run-session.ts call them.
//
// A session run goes on once, in its own conversation and inside what is left
// of its time limit. A command, a message to an agent and a run that is cut
// again end failed, with the failure notice.
import {
  logParts,
  msg,
  renderLogText,
  type LogText,
} from "../shared/i18n/log-message.ts";
import type { CronjobRun } from "../shared/types.ts";
import { deathCouldBeServerStop } from "./backend-failure-text.ts";
import type { CronScheduler } from "./cronjob-manager-deps.ts";
import { english } from "./i18n.ts";
import { afterStopShows } from "./restart-wake.ts";

export type CutRunPlan =
  // fromStart: its session never started, so it begins again.
  | { do: "goOn"; leftMs: number; fromStart: boolean }
  // told: the failure counts, and a notice can follow (afterRunEnd).
  | { do: "end"; reason: LogText; told: boolean };

export interface CutRunFacts {
  jobExists: boolean;
  // Whether the run's folder shows that its engine gave it a session.
  hadSession: boolean;
  // How much of its limit the run used before the cut (usedRunMs).
  usedMs: number;
  limitMs: number;
}

/** What the boot does with a row that still says running. */
export function planCutRun(
  row: Pick<
    CronjobRun,
    "turn" | "rootSessionId" | "commandSnapshot" | "targetAgentSnapshot"
  >,
  facts: CutRunFacts,
): CutRunPlan {
  const told = (reason: LogText): CutRunPlan => ({
    do: "end",
    reason,
    told: true,
  });
  if (!facts.jobExists || row.turn === undefined || row.turn === "followUp")
    return {
      do: "end",
      reason: msg("systemEntries.scheduleRun.serverRestarted"),
      told: false,
    };
  if (row.commandSnapshot !== undefined)
    return told(msg("systemEntries.scheduleRun.commandCut"));
  if (row.targetAgentSnapshot)
    return told(msg("systemEntries.scheduleRun.deliveryCut"));
  if (row.turn === "continued")
    return told(msg("systemEntries.scheduleRun.cutTwice"));
  // The placeholder stays until the engine names its session, which each does
  // before the prompt can run a tool: Claude in its first line (init), Codex
  // in the answer to thread/start, OpenCode when it creates the session. So a
  // run with no session did no work, and the time it waited does not count.
  if (rowNamesNoSession(row)) {
    if (!facts.hadSession)
      return { do: "goOn", leftMs: facts.limitMs, fromStart: true };
    // The save of the session's id failed (a full disk): it worked, but where
    // it stopped is not known.
    return told(goOnRefused(msg("systemEntries.scheduleRun.resumeNoInit")));
  }
  const leftMs = facts.limitMs - facts.usedMs;
  return leftMs > 0
    ? { do: "goOn", leftMs, fromStart: false }
    : told(
        msg("systemEntries.scheduleRun.noTimeLeft", {
          minutes: facts.limitMs / 60_000,
        }),
      );
}

/** The row still has the placeholder of a run whose engine has not named its
 *  session. */
export function rowNamesNoSession(
  row: Pick<CronjobRun, "rootSessionId">,
): boolean {
  return row.rootSessionId.startsWith("pending-");
}

/** The end of a run that the boot found cut and that may not go on. */
export function goOnRefused(reason: LogText): LogText {
  return msg("systemEntries.scheduleRun.goOnRefused", {
    reason: { parts: logParts(reason) },
  });
}

/** The part of its limit that a cut run used. The clock is the wall clock,
 *  from the start of the run to the stop of the server (cutAt); after a crash,
 *  to the last entry in its log. The time that the server was down and the wait
 *  after the boot do not count. */
export function usedRunMs(
  row: Pick<CronjobRun, "startedAt" | "cutAt">,
  // The time of the last entry in the run's log, when it has one.
  lastEntryAt: number | null,
  limitMs: number,
): number {
  const until = row.cutAt ?? lastEntryAt ?? row.startedAt;
  return Math.min(limitMs, Math.max(0, until - row.startedAt));
}

/** Whether a stop of the server could have caused this end of a session turn:
 *  its engine dies with the server (server-stop.ts). An engine's own words for
 *  another cause say no. A stream that ended, or that threw, always could. */
export function endCouldBeServerStop(end: {
  status: "completed" | "interrupted" | "failed";
  error?: LogText;
}): boolean {
  if (end.status === "completed") return false;
  if (end.error === undefined) return true;
  const text = renderLogText(english, end.error);
  // Wider than the rule for an agent's chat line: a wrong answer there costs a
  // line, and here the work of the run.
  return (
    deathCouldBeServerStop(text) ||
    text.includes("error_during_execution") ||
    /exited with code \d|\(code \d|client (?:is )?closed|shut down/i.test(text)
  );
}

/** Resolves false when the server stops, and true once a stop would have
 *  shown (afterStopShows). */
export type ServerStays = () => Promise<boolean>;

export function createServerStays(deps: {
  scheduler: Pick<CronScheduler, "setTimeout" | "clearTimeout">;
  isStopping: () => boolean;
}): ServerStays {
  return () =>
    new Promise((resolve) => {
      if (deps.isStopping()) resolve(false);
      else afterStopShows(deps.scheduler, () => resolve(!deps.isStopping()));
    });
}
