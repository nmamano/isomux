// Sudo requests (task 43a28eed): an agent asks to run one command as root,
// and an office owner types the box account's password in the ask. The
// server runs the command once with it (sudo-runner.ts) and tells the agent
// the result. The password goes from the run body to sudo's stdin and
// nowhere else: no function here returns, logs, stores or emits it.
//
// An open request is an ask (AskEntry.sudo). It closes when the run starts,
// when the member declines it, or after SUDO_WRONG_PASSWORD_MAX attempts
// where sudo did not start the command (422 not_started, with sudo's reason:
// a wrong password, or a command the account may not run).
//
// One run per agent: run() takes the agent's lock before its first await and
// keeps it until sudo refuses or the run ends.
//
// The run's row (sudo-runs.json) is written before sudo is spawned and goes
// when sudo refuses or the run ends (task 5cb34bef), so a stop anywhere in a
// run leaves a row: the boot's recover() closes the request and tells the
// agent that the result is unknown. The routes answer before recover() runs,
// so a row also holds its request until then: a second Run could start the
// command again.

import { randomUUID } from "node:crypto";

import type { AskEntry, SudoAskRequest } from "../shared/types.ts";
import {
  msg,
  renderLogText,
  type LogMessage,
} from "../shared/i18n/log-message.ts";
import { english } from "./i18n.ts";
import { type AskStore } from "./asks.ts";
import { AsksUnavailableError } from "./ask-persistence.ts";
import { askVisibleToChecked, type AskAudienceDeps } from "./ask-audience.ts";
import {
  checkSudoCommand,
  SUDO_COMMAND_MAX,
  type SudoCommandError,
} from "./sudo-command.ts";
import {
  SUDO_OUTPUT_TAIL,
  SUDO_TIMEOUT_MS,
  type SudoProbe,
  type SudoRunResult,
  type SudoStart,
  type SudoStartOptions,
} from "./sudo-runner.ts";
import type { SudoRunRow, SudoRunStore } from "./sudo-run-store.ts";
import { askName } from "./policy/asks.ts";
import type { PolicyFailure } from "./policy/core.ts";
import { isPolicyFailure } from "./policy/schedules.ts";

export type SudoOutcome =
  | "started" // the run started; the ask closed
  | "declined" // the member declined; the ask closed
  | "locked_out" // SUDO_WRONG_PASSWORD_MAX wrong passwords; the ask closed
  | "finished" // the run ended
  | "restarted"; // the server restarted during the run; its result is unknown

export const SUDO_REQUEST_REASON_MAX = 500;
// A sanity bound, not a quota.
export const SUDO_REQUESTS_OPEN_MAX = 10;
// Each wrong password goes to the box's auth log, and PAM can lock the
// account after a few.
export const SUDO_WRONG_PASSWORD_MAX = 3;
// sudo -S reads one line per attempt, and the rest of stdin goes to the
// command: a password is one line.
export const SUDO_PASSWORD_MAX = 1024;

// One line of 1 to SUDO_PASSWORD_MAX characters, also for the owner's Run
// on the Members page (member-os-user-run.ts).
export function isSudoPassword(password: unknown): password is string {
  return (
    typeof password === "string" &&
    password !== "" &&
    password.length <= SUDO_PASSWORD_MAX &&
    !/[\n\r\0]/.test(password)
  );
}
export const INVALID_SUDO_PASSWORD = {
  ok: false as const,
  status: 400 as const,
  code: "invalid_password",
  message: `password: one line of 1 to ${SUDO_PASSWORD_MAX} characters`,
};

export interface SudoRequestDeps {
  // The open requests.
  asks: AskStore;
  // Who sees and answers an ask (askVisibleTo).
  audience: AskAudienceDeps;
  // The agent's manager: a user id, null for an unowned agent, undefined
  // when there is no such agent.
  agentUserId: (agentId: string) => string | null | undefined;
  // The agent's working directory, or null when there is no such agent.
  agentCwd: (agentId: string) => string | null;
  // The agent's working directory checked on the agent's host: the office's
  // files, or the runner of a manager with their own OS user. "not_ready"
  // when that runner cannot be asked.
  cwdState: (agentId: string) => Promise<"ok" | "missing" | "not_ready">;
  // True when the agent's manager has their own OS user: that user cannot
  // use sudo, so the office's "no password needed" does not help the agent,
  // and the run gets root's home.
  ownOsUser: (agentId: string) => boolean;
  // Whether the agent is below Standard access: it reads text from
  // strangers, so a prompt-injected root ask is the likeliest abuse.
  agentLimited: (agentId: string) => boolean;
  isOfficeOwner: (userId: string) => boolean;
  // A member by username (case-insensitive), or null.
  memberByName: (name: string) => { id: string; name: string } | null;
  // A member's name by id, or null when the member is gone.
  memberName: (userId: string) => string | null;
  probe: () => Promise<SudoProbe>;
  start: (
    opts: Omit<SudoStartOptions, "home"> & { ownOsUser: boolean },
  ) => Promise<SudoStart>;
  runs: SudoRunStore;
  // An outcome: a system line in the agent's chat (with the request id and
  // the outcome as metadata), and, unless `notice` is null, an office notice
  // to the agent from `member`, whose act it reports. "started" closes the
  // ask and tells the agent nothing yet; "finished" and "restarted" carry
  // the result in the notice.
  report: (
    agentId: string,
    requestId: string,
    outcome: SudoOutcome,
    line: LogMessage,
    member: string,
    notice: string | null,
  ) => void;
  now: () => number;
}

// The errors of a stat that say the folder is not there for the agent. Any
// other error on a member's host (their runner not ready, gone or failing)
// is "not_ready"; on the office's own files it is "missing".
const CWD_MISSING_CODES = new Set([
  "ENOENT",
  "ENOTDIR",
  "ELOOP",
  "EACCES",
  "ENAMETOOLONG",
]);

// A sudo request's cwd check (SudoRequestDeps.cwdState) on the agent's host.
export async function sudoCwdState(
  stat: (path: string) => Promise<{ type: string }>,
  cwd: string,
  memberHost: boolean,
): Promise<"ok" | "missing" | "not_ready"> {
  try {
    return (await stat(cwd)).type === "dir" ? "ok" : "missing";
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (typeof code === "string" && CWD_MISSING_CODES.has(code))
      return "missing";
    return memberHost ? "not_ready" : "missing";
  }
}

export type SudoRequestFailure = {
  ok: false;
  status: 400 | 403 | 404 | 409 | 422 | 429 | 500;
  code: string;
  message?: string;
  detail?: Record<string, unknown>;
};

export type SudoRequestResult<T> = ({ ok: true } & T) | SudoRequestFailure;

type SudoAsk = AskEntry & { sudo: SudoAskRequest };

const requestFailed: SudoRequestFailure = {
  ok: false,
  status: 500,
  code: "request_failed",
  message: "the request could not be saved",
};

// The line as the agent reads it.
const noticeOf = (line: LogMessage) =>
  `[Isomux: ${renderLogText(english, line)}]`;

function runningIn(seconds: number): string {
  return seconds < 60
    ? `${seconds.toFixed(1)} s`
    : `${Math.round(seconds / 60)} min`;
}

// What the agent hears when the run ends: how it ended and the last output.
function finishedNotice(command: string, member: string, r: SudoRunResult) {
  const took = runningIn(r.durationMs / 1000);
  const end = r.timedOut
    ? `It was stopped at the ${SUDO_TIMEOUT_MS / 60_000}-minute limit (${r.signal ?? "SIGTERM"}) after ${took}.`
    : r.exitCode !== null
      ? `It ended with exit code ${r.exitCode} after ${took}.`
      : `It was ended by ${r.signal ?? "a signal"} after ${took}.`;
  const output =
    r.output === ""
      ? "It wrote no output."
      : `The last ${SUDO_OUTPUT_TAIL} characters of its stdout and stderr:\n${r.output}`;
  return `[Isomux: ${member} ran your sudo request as root: ${command}\n${end} ${output}]`;
}

export function createSudoRequests(deps: SudoRequestDeps) {
  // The agents with a run in progress: from the run's first check to the
  // end of sudo's auth, or to the end of the run.
  const busy = new Set<string>();
  // Attempts sudo refused, by request.
  const refusals = new Map<string, number>();
  // The agents whose Run waits for sudo's answer, with the callbacks that
  // wait for run() to handle it (whenAnswered).
  const answering = new Map<string, (() => void)[]>();
  // The rows a stop left, read before the server listens: only these are
  // recover()'s, never a run this server starts.
  let leftRows: SudoRunRow[] | null;
  try {
    leftRows = deps.runs.list();
  } catch {
    console.error("[sudo-requests] the run rows could not be read");
    leftRows = [];
  }
  // The callbacks that wait for recover() (whenAnswered); null once it ran.
  let recoverWaiting: (() => void)[] | null = [];

  function whenAnswered(agentId: string, then: () => void): void {
    const waiting = answering.get(agentId);
    if (waiting) waiting.push(then);
    else if (recoverWaiting && leftRows?.some((row) => row.agentId === agentId))
      recoverWaiting.push(then);
    else runEach([then]);
  }

  function runEach(callbacks: (() => void)[]): void {
    for (const then of callbacks) {
      try {
        then();
      } catch {
        console.error("[sudo-requests] a callback after sudo's answer failed");
      }
    }
  }

  // Whether a row holds the request; null when the rows cannot be read.
  function rowHolds(requestId: string): boolean | null {
    try {
      return deps.runs.list().some((row) => row.requestId === requestId);
    } catch {
      console.error("[sudo-requests] the run rows could not be read");
      return null;
    }
  }

  function dropRow(requestId: string): void {
    try {
      deps.runs.remove(requestId);
    } catch {
      console.error("[sudo-requests] a run row could not be removed");
    }
  }

  const openRequests = (): SudoAsk[] =>
    deps.asks.listAll().filter((e): e is SudoAsk => e.sudo !== undefined);

  // An unavailable asks store is the request's failure, never a throw.
  function guarded<T>(run: () => T): T | SudoRequestFailure {
    try {
      return run();
    } catch (err) {
      if (err instanceof AsksUnavailableError) return requestFailed;
      throw err;
    }
  }

  // A failure of the policy core: the rules made no choice (a bug, never a
  // refusal). 500 with its code.
  const unchecked = (f: PolicyFailure): SudoRequestFailure => ({
    ok: false,
    status: 500,
    code: f.failure,
    message: "Isomux could not check the request",
  });

  // The request, when this member may answer it: the member it names, and
  // still an office owner (the box account's password is the owner's).
  // ask.see use "sudo" (server/policy/asks.ts): the audience's owner answer
  // (false for a room-limited token) and the member's role.
  function answerable(
    userId: string | null,
    agentId: string,
    requestId: string,
    audience: AskAudienceDeps,
  ): SudoRequestResult<{ entry: SudoAsk; userId: string }> {
    const entry = openRequests().find((e) => e.sudo.requestId === requestId);
    if (!entry || entry.agentId !== agentId)
      return { ok: false, status: 404, code: "not_found" };
    const seen = askVisibleToChecked(entry, userId, audience, {
      roleOwner: (id) => deps.isOfficeOwner(id),
    });
    if (isPolicyFailure(seen)) return unchecked(seen);
    if (!userId || !seen) return { ok: false, status: 403, code: "forbidden" };
    return { ok: true, entry, userId };
  }

  const inProgress: SudoRequestFailure = {
    ok: false,
    status: 409,
    code: "run_in_progress",
    message: "a sudo command of this agent is running",
  };

  // Calls `report`; a throw there (the agent went) never reaches the caller.
  function report(...args: Parameters<SudoRequestDeps["report"]>): void {
    try {
      deps.report(...args);
    } catch {
      console.error("[sudo-requests] the agent was not told an outcome");
    }
  }

  function memberLabel(userId: string): string {
    return deps.memberName(userId) ?? "A member";
  }

  // The run ended (or its promise failed): drop the row, tell the agent,
  // free the agent.
  function finish(
    entry: SudoAsk,
    userId: string,
    result: SudoRunResult | null,
  ): void {
    const { requestId, command } = entry.sudo;
    dropRow(requestId);
    try {
      if (result)
        report(
          entry.agentId,
          requestId,
          "finished",
          result.timedOut
            ? msg("systemEntries.sudoRequest.timedOut", { command })
            : result.exitCode !== null
              ? msg("systemEntries.sudoRequest.exited", {
                  command,
                  code: String(result.exitCode),
                })
              : msg("systemEntries.sudoRequest.killed", {
                  command,
                  signal: result.signal ?? "",
                }),
          userId,
          finishedNotice(command, memberLabel(userId), result),
        );
      else {
        const line = msg("systemEntries.sudoRequest.lost", { command });
        report(
          entry.agentId,
          requestId,
          "finished",
          line,
          userId,
          noticeOf(line),
        );
      }
    } catch {
      console.error("[sudo-requests] the agent was not told a run's end");
    } finally {
      busy.delete(entry.agentId);
    }
  }

  // run() once the agent is busy: the row, sudo, and sudo's answer.
  async function runHeld(
    entry: SudoAsk,
    userId: string,
    password: string,
  ): Promise<SudoRequestResult<{ requestId: string }>> {
    const { agentId } = entry;
    const { requestId, command } = entry.sudo;
    // The row before sudo is spawned, so a stop from here on tells the
    // agent. No row, no run: a run a stop cuts would leave the request open
    // and the agent untold.
    try {
      deps.runs.add({
        requestId,
        agentId,
        command,
        startedAt: deps.now(),
        memberUserId: userId,
      });
    } catch {
      busy.delete(agentId);
      console.error("[sudo-requests] a run row could not be written");
      return requestFailed;
    }
    let start: SudoStart;
    try {
      start = await deps.start({
        command,
        cwd: entry.sudo.cwd,
        password,
        ownOsUser: deps.ownOsUser(agentId),
      });
    } catch {
      dropRow(requestId);
      busy.delete(agentId);
      console.error("[sudo-requests] sudo could not be started");
      return {
        ok: false,
        status: 500,
        code: "run_failed",
        message: "sudo could not be started",
      };
    }
    if (start.kind === "auth_failed") {
      dropRow(requestId);
      const count = (refusals.get(requestId) ?? 0) + 1;
      const attemptsLeft = Math.max(0, SUDO_WRONG_PASSWORD_MAX - count);
      if (attemptsLeft === 0) {
        refusals.delete(requestId);
        try {
          deps.asks.remove(entry.id, { outcome: "refused", byUserId: userId });
        } catch {
          console.error("[sudo-requests] a refused request stayed open");
        }
        const line = msg("systemEntries.sudoRequest.lockedOut", {
          command,
          attempts: String(SUDO_WRONG_PASSWORD_MAX),
        });
        report(agentId, requestId, "locked_out", line, userId, noticeOf(line));
      } else refusals.set(requestId, count);
      busy.delete(agentId);
      return {
        ok: false,
        status: 422,
        code: "not_started",
        message: "sudo did not start the command",
        detail: { reason: start.reason, attemptsLeft },
      };
    }
    refusals.delete(requestId);
    try {
      deps.asks.remove(entry.id, { outcome: "ran", byUserId: userId });
    } catch {
      console.error("[sudo-requests] a started request stayed open");
    }
    report(
      agentId,
      requestId,
      "started",
      msg("systemEntries.sudoRequest.started", { command }),
      userId,
      null,
    );
    start.done.then(
      (result) => finish(entry, userId, result),
      () => finish(entry, userId, null),
    );
    return { ok: true, requestId };
  }

  function open(
    agentId: string,
    body: unknown,
  ): Promise<SudoRequestResult<{ requestId: string }>> | SudoRequestFailure {
    const manager = deps.agentUserId(agentId);
    const cwd = deps.agentCwd(agentId);
    if (manager === undefined || cwd === null)
      return { ok: false, status: 404, code: "not_found" };
    // ask.name use "sudoOpener" (server/policy/asks.ts).
    const opener = askName({
      use: "sudoOpener",
      limited: () => deps.agentLimited(agentId),
    });
    if (isPolicyFailure(opener)) return unchecked(opener);
    if (!opener)
      return {
        ok: false,
        status: 403,
        code: "agent_limited",
        message:
          "an agent below Standard access may not ask to run a command as root",
      };
    const b = (typeof body === "object" && body !== null ? body : {}) as {
      command?: unknown;
      reason?: unknown;
      member?: unknown;
      room?: unknown;
    };
    // The password is one owner's: never a list or the room (task 9461c464).
    if (Array.isArray(b.member) || b.room !== undefined)
      return {
        ok: false,
        status: 422,
        code: "invalid_members",
        message: "a sudo request is for one office owner: name one member",
      };
    const commandError = checkSudoCommand(b.command);
    if (commandError)
      return {
        ok: false,
        status: 400,
        code: "invalid_command",
        message: COMMAND_ERRORS[commandError],
        detail: { reason: commandError },
      };
    const command = b.command as string;
    if (
      typeof b.reason !== "string" ||
      b.reason.trim() === "" ||
      b.reason.length > SUDO_REQUEST_REASON_MAX
    )
      return {
        ok: false,
        status: 400,
        code: "invalid_reason",
        message: `reason: 1 to ${SUDO_REQUEST_REASON_MAX} characters`,
      };
    const reason = b.reason;
    let memberUserId: string | null = manager;
    if (b.member !== undefined) {
      const found =
        typeof b.member === "string" ? deps.memberByName(b.member) : null;
      if (!found)
        return {
          ok: false,
          status: 422,
          code: "unknown_member",
          message: "no member has this name",
        };
      memberUserId = found.id;
    }
    // ask.name use "sudo" (server/policy/asks.ts).
    const named = askName({
      use: "sudo",
      memberIsOfficeOwner: () =>
        memberUserId !== null && deps.isOfficeOwner(memberUserId),
    });
    if (isPolicyFailure(named)) return unchecked(named);
    if (memberUserId === null || !named)
      return {
        ok: false,
        status: 403,
        code: "member_not_allowed",
        message: "only an office owner answers a sudo request",
      };
    const answerId = memberUserId;
    return (async (): Promise<SudoRequestResult<{ requestId: string }>> => {
      const cwdState = await deps.cwdState(agentId);
      if (cwdState === "not_ready")
        return {
          ok: false,
          status: 409,
          code: "member_os_user",
          message: "The member's own OS user is not ready; try again later.",
        };
      if (cwdState === "missing")
        return {
          ok: false,
          status: 422,
          code: "cwd_not_found",
          message: "your working folder does not exist or is not a folder",
        };
      const probe = await deps.probe();
      if (probe === "unavailable")
        return {
          ok: false,
          status: 409,
          code: "sudo_unavailable",
          message: "the office's account cannot use sudo on this box",
        };
      if (probe === "no_password_needed" && !deps.ownOsUser(agentId))
        return {
          ok: false,
          status: 409,
          code: "no_password_needed",
          message:
            "sudo runs without a password here: run the command yourself (in a session with its own process namespace: systemd-run --user --wait --pipe --same-dir sudo <command>)",
        };
      return guarded((): SudoRequestResult<{ requestId: string }> => {
        const tooMany: SudoRequestFailure = {
          ok: false,
          status: 429,
          code: "too_many_requests",
          message: `at most ${SUDO_REQUESTS_OPEN_MAX} open sudo requests per agent`,
        };
        if (
          openRequests().filter((e) => e.agentId === agentId).length >=
          SUDO_REQUESTS_OPEN_MAX
        )
          return tooMany;
        const requestId = randomUUID();
        const made = deps.asks.create({
          agentId,
          memberUserId: answerId,
          prompt: reason,
          sudo: { requestId, command, cwd },
        });
        if (!made.ok) return tooMany;
        return { ok: true, requestId };
      });
    })();
  }

  return {
    open: (
      agentId: string,
      body: unknown,
    ): Promise<SudoRequestResult<{ requestId: string }>> =>
      Promise.resolve(guarded(() => open(agentId, body))),

    // The owner's run. Every check and the lock come before the first
    // await, so a second run, a decline or the agent's withdraw waits for
    // sudo's answer.
    async run(
      userId: string | null,
      agentId: string,
      requestId: string,
      body: unknown,
      audience: AskAudienceDeps = deps.audience,
    ): Promise<SudoRequestResult<{ requestId: string }>> {
      const found = guarded(() =>
        answerable(userId, agentId, requestId, audience),
      );
      if (!found.ok) return found;
      const password =
        typeof body === "object" && body !== null
          ? (body as { password?: unknown }).password
          : undefined;
      if (!isSudoPassword(password)) return INVALID_SUDO_PASSWORD;
      if (busy.has(agentId)) return inProgress;
      const held = rowHolds(requestId);
      if (held === null) return requestFailed;
      if (held) return inProgress;
      busy.add(agentId);
      const waiting: (() => void)[] = [];
      answering.set(agentId, waiting);
      try {
        return await runHeld(found.entry, found.userId, password);
      } finally {
        answering.delete(agentId);
        // Through whenAnswered again: before recover(), a row a stop left
        // still holds them.
        for (const then of waiting) whenAnswered(agentId, then);
      }
    },

    decline(
      userId: string | null,
      agentId: string,
      requestId: string,
      audience: AskAudienceDeps = deps.audience,
    ): SudoRequestResult<{ requestId: string }> {
      return guarded((): SudoRequestResult<{ requestId: string }> => {
        const found = answerable(userId, agentId, requestId, audience);
        if (!found.ok) return found;
        if (busy.has(agentId)) return inProgress;
        const held = rowHolds(requestId);
        if (held === null) return requestFailed;
        if (held) return inProgress;
        try {
          deps.asks.remove(found.entry.id, {
            outcome: "declined",
            byUserId: found.userId,
          });
        } catch {
          return requestFailed;
        }
        refusals.delete(requestId);
        const line = msg("systemEntries.sudoRequest.declined", {
          command: found.entry.sudo.command,
        });
        report(
          agentId,
          requestId,
          "declined",
          line,
          found.userId,
          noticeOf(line),
        );
        return { ok: true, requestId };
      });
    },

    // Whether the agent's sudo request is held by a run of the agent, or by
    // its row until recover() drops it: the agent's own withdraw of the ask
    // waits too (handlers/asks.ts). Rows that cannot be read hold it.
    runInProgress: (agentId: string, requestId: string): boolean =>
      busy.has(agentId) || rowHolds(requestId) !== false,

    // Runs `then` now, or once sudo has answered the agent's Run and run()
    // has handled the answer; before the boot's recover(), also once
    // recover() ran when a stop left a row of the agent: where sudo outlives
    // a stop, that row's command may still start. The removal of an agent
    // closes its asks through it, so a request closed as agent_removed never
    // starts (task 5cb34bef).
    whenAnswered,

    // At boot: a row a stop left was a run in progress, or a Run whose
    // sudo had not answered. Its request closes as ran when still open, its
    // agent hears that the result is unknown, and the removals that waited
    // for it go on.
    recover(): void {
      const rows = leftRows ?? [];
      leftRows = null;
      const open = guarded(openRequests);
      const openNow = Array.isArray(open) ? open : [];
      for (const row of rows) {
        // The request may still be open: the stop came before the ask closed.
        const entry = openNow.find((e) => e.sudo.requestId === row.requestId);
        if (entry)
          try {
            deps.asks.remove(entry.id, {
              outcome: "ran",
              byUserId: row.memberUserId,
            });
          } catch {
            console.error("[sudo-requests] a cut request stayed open");
          }
        report(
          row.agentId,
          row.requestId,
          "restarted",
          msg("systemEntries.sudoRequest.restarted", { command: row.command }),
          row.memberUserId,
          `[Isomux: the server restarted during the run of your sudo request; its result is unknown. The command: ${row.command}]`,
        );
        dropRow(row.requestId);
      }
      // No Run of the agent can be in flight here: a removed agent's ask
      // is no longer answerable (askVisibleTo needs the agent's room).
      const waiting = recoverWaiting ?? [];
      recoverWaiting = null;
      runEach(waiting);
    },
  };
}

const COMMAND_ERRORS: Record<SudoCommandError, string> = {
  missing: "command: one shell line, without sudo",
  too_long: `command: at most ${SUDO_COMMAND_MAX} characters`,
  leading_sudo: "command: leave out the leading sudo; the server adds it",
  forbidden_character:
    "command: one line, with no tabs, line breaks, control or invisible characters, and no spaces but U+0020",
};

export type SudoRequests = ReturnType<typeof createSudoRequests>;
