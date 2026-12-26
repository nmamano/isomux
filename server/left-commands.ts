// What the finished commands of agents and schedule runs left running on a
// host, ended there at a change of host and at the kill of an agent
// (marked-process-end.ts). A terminal and a Run have no marker:
// left-processes.ts.
//
// The step runs as the OS user of that host. The office checks in its own
// process table what the step says it ended. A program of the member can
// still hide from the step, as one in a session of its own can from
// left-processes.ts.

import {
  AgentHostLostError,
  OFFICE_MARKER,
  type AgentHost,
} from "./agent-host.ts";
import { notEnded, type HostWork } from "./agent-host-work.ts";
import { namesOf } from "./left-processes.ts";
import {
  checkedMarkedAnswer,
  endMarkedProcesses,
  pause,
  stillRunning,
  type MarkedProcess,
  type MarkedProcessAnswer,
  type MarkedProcessRequest,
} from "./marked-process-end.ts";
import { MEMBER_HOST_NOT_READY } from "./member-hosts.ts";
import { errMessage } from "../shared/errors.ts";

// Above the step's own SIGTERM and SIGKILL times.
const STEP_TIMEOUT_MS = 15_000;
// As LOST_ENDS (left-processes.ts): systemd starts a runner again.
const LOST_TRIES = 3;
const TRY_AGAIN_MS = 1_000;

export interface LeftCommands {
  host: AgentHost;
  // Agent ids, and stream ids of schedule runs.
  owners: readonly string[];
  // bootTicksNow() of a kill (MarkedProcessRequest).
  startedBefore?: string;
}

// Rejects, with the names, when something goes on. Resolves when the host's
// runner is gone: nobody can end them now, and a disable that gives up the
// member's files must still work.
export async function endLeftCommands(
  host: AgentHost,
  owners: readonly string[],
  startedBefore?: string,
): Promise<void> {
  const left = await endAll({ host, owners, startedBefore });
  if (left.length > 0) throw new Error(notEnded([labelOf(left)]));
}

const labelOf = (left: readonly MarkedProcess[]) =>
  left.length === 0
    ? "an earlier command"
    : `an earlier command (${namesOf(left)})`;

// The same as host work, from the moment `after` settles: at a kill, or a new
// owner of a schedule on another host. It stays tracked until a step ended
// all of it, so a later hold of that host tries again.
export function leftCommandsWork(
  opts: LeftCommands,
  after: Promise<unknown>,
): HostWork {
  const over = Promise.withResolvers<void>();
  let left: MarkedProcess[] = [];
  let busy = true;
  const step = async () => {
    busy = true;
    try {
      left = await endAll(opts);
      if (left.length === 0) over.resolve();
      else console.error(`[left-commands] ${notEnded([labelOf(left)])}`);
    } catch (err) {
      console.error(`[left-commands] ${labelOf(left)}:`, errMessage(err));
    } finally {
      busy = false;
    }
  };
  void after.then(step, step);
  return {
    get what() {
      return labelOf(left);
    },
    onlyLeft: true,
    done: over.promise,
    end: () => {
      if (!busy) void step();
    },
  };
}

// What goes on after the step on that host.
async function endAll({
  host,
  owners,
  startedBefore,
}: LeftCommands): Promise<MarkedProcess[]> {
  if (owners.length === 0) return [];
  const answer = await stepOn(host, {
    office: OFFICE_MARKER,
    owners: [...owners],
    ...(startedBefore !== undefined ? { startedBefore } : {}),
  });
  if (!answer) return [];
  const seen = stillRunning(answer.found);
  const pids = new Set(seen.map(({ pid }) => pid));
  return [...seen, ...answer.left.filter(({ pid }) => !pids.has(pid))];
}

async function stepOn(
  host: AgentHost,
  request: MarkedProcessRequest,
): Promise<MarkedProcessAnswer | null> {
  if (host.kind !== "runner") return endMarkedProcesses(request);
  for (let tries = 1; ; tries++) {
    try {
      return checkedMarkedAnswer(
        await host.runEntry("marked-process-end", request, STEP_TIMEOUT_MS),
      );
    } catch (err) {
      const notReady =
        (err as NodeJS.ErrnoException).code === MEMBER_HOST_NOT_READY;
      if (!notReady && !(err instanceof AgentHostLostError)) throw err;
      if (notReady || tries >= LOST_TRIES) {
        console.error(
          `[left-commands] ${request.owners.join(", ")}: the runner is gone, so what earlier commands left goes on.`,
        );
        return null;
      }
      await pause(TRY_AGAIN_MS);
    }
  }
}
