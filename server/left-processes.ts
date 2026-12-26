// A terminal or a command run of an agent as host work (agent-host-work.ts),
// tracked until its session is empty: also what it left running when it
// ended by itself. A move, a switch of the member's OS user and the kill of
// the agent end the rest; nothing else touches it.
//
// The signals are sent on the host that started it, as its OS user. Whether
// something is left is the office's own count, where it sees that host's
// processes: a program of the member can stop or fake the step that runs as
// the member.
//
// Known limits: a process that made its own session is not found, and after a
// restart of the office nothing of an earlier terminal or command is.

import { AgentHostLostError, type AgentHost } from "./agent-host.ts";
import type { HostWork } from "./agent-host-work.ts";
import {
  checkedLeftProcesses,
  emptySessions,
  endProcessSession,
  processesLeft,
  seesSessionLeader,
  type LeftProcess,
  type ProcessSession,
  type ProcessSessionRequest,
} from "./process-session-end.ts";
import { errMessage } from "../shared/errors.ts";

// Well under failAfterMs (agent-host-work.ts): a step that hangs is tried
// again.
const STEP_TIMEOUT_MS = 5_000;
// The ends in a row that must meet no runner before what is left is given up.
// A member's program can end the member's runner, which systemd starts again,
// so one is not enough.
const LOST_ENDS = 3;
const NAMES_SHOWN = 5;

// For the reason of a failed move.
export function namesOf(processes: readonly LeftProcess[]): string {
  const names = [...new Set(processes.map(({ name }) => name))];
  const more = names.length > NAMES_SHOWN ? ", ..." : "";
  return `${names.slice(0, NAMES_SHOWN).join(", ")}${more}`;
}

export interface SessionWork {
  what: string;
  // The host it was started on.
  host: AgentHost;
  // Settles when the terminal or the command itself ended, and its session
  // is known if it ever is.
  main: Promise<unknown>;
  // Ends the terminal or the command itself.
  endMain: (force: boolean) => void;
}

export interface TrackedSession {
  work: HostWork;
  // The session, as soon as it is known. Reads once whether the office sees
  // its processes.
  found: (session: ProcessSession) => void;
  // A host change or a kill ends the main part now, outside work.end. Its
  // programs get the hang-up of the terminal, so the next ask sends them
  // nothing: a SIGTERM in the same moment would cut short what they save.
  ending: () => void;
}

// The sessions that go on after their terminal or command and that the office
// sees, each with the end of its tracking.
const leftovers = new Map<ProcessSession, () => void>();

// Nothing polls, so a program that ended by itself is noticed here, when a
// later terminal or command ends: they must not pile up.
function forgetEnded(): void {
  try {
    for (const session of emptySessions([...leftovers.keys()]))
      leftovers.get(session)?.();
  } catch (err) {
    console.error("[left-processes] the look again failed:", errMessage(err));
  }
}

export function sessionWork(opts: SessionWork): TrackedSession {
  const { what, host } = opts;
  const empty = Promise.withResolvers<void>();
  let session: ProcessSession | null = null;
  let seen = false;
  let mainOver = false;
  let justAsked = false;
  let left: LeftProcess[] = [];
  let stepping = false;
  let lostEnds = 0;

  const onHost = async (
    request: ProcessSessionRequest,
  ): Promise<LeftProcess[]> => {
    if (host.kind === "runner")
      return checkedLeftProcesses(
        await host.runEntry("process-session-end", request, STEP_TIMEOUT_MS),
      );
    return request.signal
      ? endProcessSession(request.session, request.signal)
      : processesLeft(request.session);
  };

  // One look at what is left, after `signal` when there is one. Settles the
  // work when nothing is. Never rejects.
  const step = async (signal: ProcessSessionRequest["signal"]) => {
    if (stepping) return;
    stepping = true;
    try {
      if (!session) return empty.resolve();
      left = processesLeft(session);
      if (seen && left.length === 0) return empty.resolve();
      if (seen && !signal) return;
      // The office does not see that host, or something must end there.
      const answer = await onHost({ session, signal });
      lostEnds = 0;
      left = processesLeft(session);
      if (left.length === 0 && !seen) left = answer;
      if (left.length === 0) empty.resolve();
    } catch (err) {
      if (signal && err instanceof AgentHostLostError) lostEnds++;
      else lostEnds = 0;
      console.error(`[left-processes] ${label()}:`, errMessage(err));
      // Nobody can end them now, and a disable that gives up the member's
      // files must still work (holdMember).
      if (lostEnds >= LOST_ENDS) {
        console.error(
          `[left-processes] ${label()}: its runner is gone, so what is left goes on.`,
        );
        empty.resolve();
      }
    } finally {
      stepping = false;
    }
  };

  const label = () => {
    if (left.length === 0) return what;
    return `${what} (${namesOf(left)})`;
  };

  const over = () => {
    mainOver = true;
    forgetEnded();
    // No await on this path where the office sees the session.
    void step(null);
    if (!session || !seen || left.length === 0) return;
    const known = session;
    leftovers.set(known, empty.resolve);
    void empty.promise.then(() => leftovers.delete(known));
  };
  void opts.main.then(over, over);

  return {
    work: {
      get what() {
        return label();
      },
      done: empty.promise,
      get onlyLeft() {
        return mainOver;
      },
      end: (force) => {
        const asked = justAsked;
        justAsked = false;
        if (!mainOver) opts.endMain(force);
        else if (force) void step("SIGKILL");
        else void step(asked ? null : "SIGTERM");
      },
    },
    found: (known) => {
      if (session) return;
      session = known;
      // In this process the local step reads the same table.
      seen = host.kind === "local" || seesSessionLeader(known);
    },
    ending: () => {
      justAsked = true;
    },
  };
}
