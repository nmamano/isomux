// What holds the agents while the host they run on changes: a member's own OS
// user is switched on or off (holdMember), or one agent moves to a manager on
// another host (holdAgentForMove). createAgentManager
// (server/agent-manager.ts) wires it; agent-host-work.ts has the marks and the
// live work.
import { errMessage } from "../shared/errors.ts";
import type { AgentState } from "../shared/types.ts";
import {
  agentMovePhase,
  memberHostWork,
  setAgentMovePhase,
  setMemberSwitchPhase,
  type AgentHostWork,
} from "./agent-host-work.ts";
import { openCodeProfileKey } from "./backends/opencode/access.ts";
import { stopOpenCodeServers } from "./backends/opencode/supervisor.ts";
import { prepareRelease } from "./idle-release.ts";
import type { ManagedAgent } from "./internal-types.ts";
import { endLeftCommands, LOST_TRIES, TRY_AGAIN_MS } from "./left-commands.ts";
import { pause } from "./marked-process-end.ts";
import {
  hostFor,
  memberHostConnected,
  memberRunnerAnswers,
} from "./member-hosts.ts";
import type { MemberMoveAgent } from "./member-move.ts";
import { hasMemberOsUser } from "./member-os-users.ts";
import type { MemberHeld } from "./member-user-admin.ts";
import { profileKeyForOwner } from "./opencode-profile-keys.ts";
import { holdQueue, releaseHold } from "./queue-flush.ts";

export interface AgentMoveHoldsDeps {
  agents: Map<string, ManagedAgent>;
  hostWork: AgentHostWork;
  // Cuts the running turn of an agent.
  abort: (agentId: string, opts: { stop: false }) => Promise<unknown>;
  isQueueIdleState: (state: AgentState) => boolean;
  requestFlush: (agentId: string, label: string) => void;
  endAgentTerminal: (managed: ManagedAgent) => void;
  // The keep of the agent's conversation in flight (engine-session-store.ts).
  // It never rejects.
  engineSessionKept: (agentId: string) => Promise<unknown> | undefined;
}

export function createAgentMoveHolds(deps: AgentMoveHoldsDeps) {
  const {
    agents,
    hostWork,
    abort,
    isQueueIdleState,
    requestFlush,
    endAgentTerminal,
    engineSessionKept,
  } = deps;

  // The move of a member's files to their own OS user
  // (server/member-user-admin.ts, go-on). holdMember holds each agent's
  // queue, cuts a running turn, ends everything that runs for it
  // (agent-host-work.ts) and stops the member's OpenCode servers; it resolves
  // once all have ended, and rejects when something does not end. New
  // messages queue, and nothing starts for their agents, also for one that
  // becomes theirs meanwhile. releaseMember lets each queue flush, and the
  // next turn resumes on the member's host.
  const memberMoveHolds = new Map<string, Map<string, symbol>>();
  async function holdMember(userId: string): Promise<MemberHeld> {
    setMemberSwitchPhase(userId, "moving");
    if (!memberMoveHolds.has(userId)) memberMoveHolds.set(userId, new Map());
    // The calls with no agent: none starts from here to the release. They end
    // beside the agents, whose queues are held in this same step. Not endAll:
    // after a failed hold it would go on, and end the calls that start then.
    const calls = memberHostWork.endCurrent(userId);
    calls.catch(() => {});
    // The agents whose earlier commands were looked for, also of one that
    // sleeps.
    const looked = new Set<string>();
    for (;;) {
      const theirs = [...agents].filter(
        ([, managed]) => managed.info.userId === userId,
      );
      for (const [, managed] of theirs) holdForMemberSwitch(managed);
      const killed = hostWork
        .agentsWithWorkOf(userId)
        .filter((agentId) => !agents.has(agentId));
      if (
        killed.length === 0 &&
        theirs.every(
          ([id, managed]) => looked.has(id) && nothingRunsFor(managed),
        )
      ) {
        if (memberHostWork.alive(userId).length === 0) break;
        await calls;
        continue;
      }
      // Each to its end, also after one failed: the caller releases them.
      const named = (name: string, end: Promise<void>) =>
        end.catch((err: unknown) => {
          throw new Error(`${name}: ${errMessage(err)}`, { cause: err });
        });
      const ends = await Promise.allSettled([
        ...theirs.map(([agentId, managed]) =>
          named(managed.info.name, endHostWork(agentId, managed)),
        ),
        ...killed.map((agentId) =>
          named("a killed agent", hostWork.endAll(agentId)),
        ),
      ]);
      const failed = ends.flatMap((end) =>
        end.status === "rejected" ? [errMessage(end.reason)] : [],
      );
      if (failed.length > 0) throw new Error(failed.join("; "));
      const ids = theirs.map(([agentId]) => agentId);
      await endLeftCommands(hostFor(userId), ids);
      for (const id of ids) looked.add(id);
    }
    setMemberSwitchPhase(userId, "held");
    return { serversLeft: !(await stopMemberServers(userId)) };
  }

  // False when the member's runner is gone, so nobody can stop them: a disable
  // that gives up the member's files must still work. Rejects when the runner
  // answers and one goes on.
  async function stopMemberServers(userId: string): Promise<boolean> {
    const key = profileKeyForOwner(userId);
    for (let tries = 1; ; tries++) {
      try {
        await stopOpenCodeServers([key, openCodeProfileKey(key, "chat")]);
        // It passes over a host that is not ready.
        return !hasMemberOsUser(userId) || memberHostConnected(userId);
      } catch (err) {
        if (!hasMemberOsUser(userId) || (await memberRunnerAnswers(userId)))
          throw err;
        if (!memberHostConnected(userId) || tries >= LOST_TRIES) {
          console.error(
            `[member-move] ${userId}: the OpenCode servers were not stopped:`,
            errMessage(err),
          );
          return false;
        }
        await pause(TRY_AGAIN_MS);
      }
    }
  }

  // The queue hold of an agent whose manager's OS user is switched now.
  function holdForMemberSwitch(managed: ManagedAgent): void {
    const { id, userId } = managed.info;
    const holds = userId ? memberMoveHolds.get(userId) : undefined;
    if (holds && !holds.has(id))
      holds.set(id, holdQueue(managed, "member-move"));
  }

  function nothingRunsFor(managed: ManagedAgent): boolean {
    return (
      !managed.ptySidecar &&
      !managed.sessionManager.swapping &&
      !managed.sessionManager.session &&
      hostWork.alive(managed.info.id).length === 0
    );
  }

  // Ends everything that runs for the agent on its host, also what a swap
  // that waited for its turn started meanwhile. Rejects when something does
  // not end.
  async function endHostWork(
    agentId: string,
    managed: ManagedAgent,
  ): Promise<void> {
    do {
      await endAgentForMove(agentId, managed);
      await hostWork.endAll(agentId);
    } while (agents.get(agentId) === managed && !nothingRunsFor(managed));
  }

  async function endProcessForMove(
    agentId: string,
    managed: ManagedAgent,
  ): Promise<void> {
    if (
      managed.sessionManager.pendingTurn ||
      !isQueueIdleState(managed.info.state)
    )
      await abort(agentId, { stop: false });
    // A swap that runs has no session yet, and installs one at its end.
    await managed.sessionManager.swapSettled();
    await releaseForMove(managed);
  }

  async function releaseForMove(managed: ManagedAgent): Promise<void> {
    if (!managed.sessionManager.session) return;
    const reason = prepareRelease(managed, "env");
    await managed.sessionManager.closeAndDrainSession(managed, { reason });
  }

  function releaseMember(userId: string): void {
    setMemberSwitchPhase(userId, null);
    const holds = memberMoveHolds.get(userId);
    if (!holds) return;
    memberMoveHolds.delete(userId);
    for (const [agentId, hold] of holds) {
      const managed = agents.get(agentId);
      if (!managed) continue;
      releaseHold(managed, hold);
      requestFlush(agentId, "member move");
    }
  }

  // The per-agent part of holdMember, for a host move of one agent
  // (agent-host-move.ts): the queue held (its own map, by agent id), the
  // turn cut, and everything that runs for it on its host ended
  // (agent-host-work.ts). Rejects when something does not end. New messages
  // queue until releaseAgentMove, and once this resolves no session starts.
  const agentMoveHolds = new Map<string, symbol>();
  async function holdAgentForMove(agentId: string): Promise<void> {
    const managed = agents.get(agentId);
    if (!managed) throw new Error(`no agent ${agentId}`);
    if (!agentMoveHolds.has(agentId))
      agentMoveHolds.set(agentId, holdQueue(managed, "member-move"));
    do {
      await endHostWork(agentId, managed);
      await endLeftCommands(hostFor(managed.info.userId), [agentId]);
    } while (agents.get(agentId) === managed && !nothingRunsFor(managed));
    if (agents.get(agentId) !== managed)
      throw new Error(`${managed.info.name} was removed during the move`);
    if (agentMovePhase(agentId)) setAgentMovePhase(agentId, "held");
  }

  function releaseAgentMove(agentId: string): void {
    setAgentMovePhase(agentId, null);
    const hold = agentMoveHolds.get(agentId);
    if (!hold) return;
    agentMoveHolds.delete(agentId);
    const managed = agents.get(agentId);
    if (!managed) return;
    releaseHold(managed, hold);
    requestFlush(agentId, "agent move");
  }

  // What a move ends of one agent: its turn, its processes and background
  // work, and its terminal, a shell of the host it leaves (the panel would
  // join it after the move). A keep of its conversation in flight ends too:
  // it would add a second name while the files move.
  async function endAgentForMove(
    agentId: string,
    managed: ManagedAgent,
  ): Promise<void> {
    endAgentTerminal(managed);
    await endProcessForMove(agentId, managed);
    // Never rejects; a runner that does not answer ends it by its time bound.
    await engineSessionKept(agentId);
  }

  function memberAgents(userId: string): MemberMoveAgent[] {
    return [...agents.values()]
      .filter((managed) => managed.info.userId === userId)
      .map((managed) => ({
        id: managed.info.id,
        name: managed.info.name,
        agentType: managed.info.agentType,
        cwd: managed.info.cwd,
      }));
  }

  return {
    holdMember,
    releaseMember,
    memberAgents,
    holdAgentForMove,
    releaseAgentMove,
    holdForMemberSwitch,
    releaseForMove,
  };
}
