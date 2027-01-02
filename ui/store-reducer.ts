// The app store's reducer: the state after each action (store-state.ts).

import * as reads from "./session-reads.ts";
import {
  watchOnClicked,
  watchOnLaunching,
  watchOnHide,
  watchOnStatus,
} from "./update-watch.ts";
import {
  KILLED_AGENT_CHIP_CAP,
  ordinaryRooms,
  type LogEntry,
  type AskMemberWire,
  type CronjobRun,
  type ProviderAccountWire,
  cronjobRunStreamId,
  type AskAutomateAnswer,
} from "../shared/types.ts";
import {
  ATTENTION_STATES,
  endsTurn,
  turnEndMembers,
} from "../shared/turn-end.ts";
import { humanChatId } from "./human-chat.ts";
import { dmsFromSummaries, reduceMemberDm } from "./member-dms-reducer.ts";
import {
  dropRoomChat,
  roomChatRows,
  reduceRoomChat,
  roomChatsFromSummaries,
} from "./room-chats-reducer.ts";
import { upsertUserView, rebuildUserViews } from "./user-merge.ts";
import { resolveSelectedRoomId, applyRoomClose } from "./roomSelection.ts";
import { isClosedTask } from "../shared/task-board.ts";
import { appendBlockToDraft } from "./log-view/draft-append.ts";
import type { DraftAttachment } from "./log-view/draft-attachments.ts";
import {
  type AppState,
  type Action,
  isWorkingState,
  type MessageFlight,
  MAX_FLIGHTS,
  type AskResult,
  commandRunResult,
} from "./store-state.ts";

// A reply draft, an Inbox answer and a send error live until their ask closes.
function without<V>(byAsk: Map<string, V>, askId: string): Map<string, V> {
  if (!byAsk.has(askId)) return byAsk;
  const next = new Map(byAsk);
  next.delete(askId);
  return next;
}
// A sent answer with automate goes once the pushed ask carries the server's.
function withoutServerAnswer(
  sent: Map<string, AskAutomateAnswer>,
  entry: AskMemberWire,
): Map<string, AskAutomateAnswer> {
  return entry.automateRequest?.answer === undefined
    ? sent
    : without(sent, entry.id);
}
// A change of what the answer says ends the Try again of the one that got no
// connection, which holds the old words.
function withoutRetry(
  errors: AppState["askErrors"],
  askId: string,
): AppState["askErrors"] {
  return errors.get(askId)?.kind === "network"
    ? without(errors, askId)
    : errors;
}
function withoutId(ids: Set<string>, askId: string): Set<string> {
  if (!ids.has(askId)) return ids;
  const next = new Set(ids);
  next.delete(askId);
  return next;
}

// Whether an ask is open in either slice: the member's own asks or, for an
// office owner, other members' asks.
function isOpenAsk(state: AppState, id: string): boolean {
  return (
    state.asks.some((e) => e.id === id) ||
    state.othersAsks.some((e) => e.id === id)
  );
}

// The entries of an ask map whose ask is still open in either slice: the
// member's own asks or, for an office owner, other members' asks.
function keepOpenAsks<V>(
  byAsk: Map<string, V>,
  own: readonly AskMemberWire[],
  others: readonly AskMemberWire[],
): Map<string, V> {
  const ids = new Set([...own, ...others].map((e) => e.id));
  if ([...byAsk.keys()].every((id) => ids.has(id))) return byAsk;
  return new Map([...byAsk].filter(([id]) => ids.has(id)));
}

// Silent fallback for a `log_replay_complete` that never arrives. The one case
// that actually happens: a UI build goes live on main as soon as it is built,
// while the server it talks to only picks up its own changes on restart - so
// there is a window where a new client is talking to a server that does not
// send the fence. Also covers a dropped frame. Runs from the moment the window
// opens; when the fence does arrive this never fires.
export const LOG_REPLAY_FALLBACK_MS = 3000;

// Apply a clear (or removal) of one stream to a replay buffer in flight, so
// the eventual commit agrees with what already happened to the live logs.
// Outside a replay window this is a no-op.
function clearStreamInReplay(
  replay: AppState["logsReplay"],
  streamId: string,
  mode: "clear" | "delete" = "clear",
): AppState["logsReplay"] {
  if (!replay) return replay;
  const logs = new Map(replay.logs);
  const logEntryIds = new Map(replay.logEntryIds);
  if (mode === "delete") {
    logs.delete(streamId);
    logEntryIds.delete(streamId);
  } else {
    logs.set(streamId, []);
    logEntryIds.set(streamId, new Set());
  }
  return { ...replay, logs, logEntryIds };
}

// Drop cached cronjob runs whose job this viewer no longer sees,
// and every run transcript stream that is not a kept run's. Conservative on
// purpose: a transcript can be cached for a run with no row in the run lists
// (a run view opened on a run the list never loaded), and such a stream has
// no job to check, so it goes too. An open run view that may still read its
// run refetches the transcript, because its fetch key follows
// cronjobsStateSeq, which every caller bumps. Streams go from a replay buffer
// in flight as well, or its commit would bring them back.
function dropCronjobRuns(
  state: AppState,
  dropJob: (jobId: string) => boolean,
): Pick<AppState, "cronjobRunsByJob" | "logs" | "logEntryIds" | "logsReplay"> {
  const cronjobRunsByJob = new Map<string, CronjobRun[]>();
  const keptStreams = new Set<string>();
  for (const [jobId, runs] of state.cronjobRunsByJob) {
    if (dropJob(jobId)) continue;
    cronjobRunsByJob.set(jobId, runs);
    for (const run of runs) keptStreams.add(cronjobRunStreamId(run.id));
  }
  const runPrefix = cronjobRunStreamId("");
  const dropped = (streamId: string) =>
    streamId.startsWith(runPrefix) && !keptStreams.has(streamId);
  const logs = new Map(state.logs);
  const logEntryIds = new Map(state.logEntryIds);
  let logsReplay = state.logsReplay;
  const streams = new Set([
    ...state.logs.keys(),
    ...state.logEntryIds.keys(),
    ...(state.logsReplay?.logs.keys() ?? []),
  ]);
  for (const streamId of streams) {
    if (!dropped(streamId)) continue;
    logs.delete(streamId);
    logEntryIds.delete(streamId);
    logsReplay = clearStreamInReplay(logsReplay, streamId, "delete");
  }
  return { cronjobRunsByJob, logs, logEntryIds, logsReplay };
}

// Merge fetched runs into a job's cached list: a fetched run replaces the
// cached copy with its id, and a cached run the answer does not carry (one
// that started after the server read runs.json) stays.
function mergeRuns(
  cached: CronjobRun[] | undefined,
  fetched: CronjobRun[],
): CronjobRun[] {
  const ids = new Set(fetched.map((run) => run.id));
  return [...fetched, ...(cached ?? []).filter((run) => !ids.has(run.id))];
}

// The auto-open request for a live card frame with `open: true`, or the
// previous one when the entry is not an editor or terminal card.
function autoOpenFor(
  entry: LogEntry,
  prev: AppState["autoOpen"],
): AppState["autoOpen"] {
  const target =
    entry.kind === "edit-request" && entry.file
      ? { kind: "editor" as const, path: entry.file.path }
      : entry.kind === "terminal-command" && entry.terminal
        ? { kind: "terminal" as const, command: entry.terminal.command }
        : null;
  if (!target) return prev;
  return {
    seq: (prev?.seq ?? 0) + 1,
    agentId: entry.agentId,
    entryId: entry.id,
    target,
  };
}

// The marks without this agent's (logsComplete), the same set when it has
// none.
function withoutMark(
  marks: ReadonlySet<string>,
  agentId: string,
): ReadonlySet<string> {
  if (!marks.has(agentId)) return marks;
  const next = new Set(marks);
  next.delete(agentId);
  return next;
}

// A full_state on a lazy socket (task 9ebe887d). On the SAME socket it is a
// re-projection: the server kept its subscriptions, so the streams, chats and
// commands of the agents still listed stay, and the others go. On a NEW
// socket nothing is subscribed: every stream goes (the chats on screen open
// again through useAgentLog), and the listed agents' entries stay on screen
// until their new load replaces them.
function lazyFullStateLogs(
  state: AppState,
  action: Extract<Action, { type: "full_state" }>,
): Pick<
  AppState,
  | "logs"
  | "logEntryIds"
  | "logsReplay"
  | "logStreams"
  | "logsComplete"
  | "slashCommands"
  | "logsOnOpen"
  | "logSocketGen"
> {
  const listed = new Set(action.agents.map((agent) => agent.id));
  const socketGen = action.socketGen ?? state.logSocketGen;
  const sameSocket = state.logsOnOpen && socketGen === state.logSocketGen;
  const keep = <V>(map: ReadonlyMap<string, V>, when = true) =>
    new Map([...map].filter(([agentId]) => when && listed.has(agentId)));
  return {
    logs: keep(state.logs),
    logEntryIds: keep(state.logEntryIds),
    logsReplay: null,
    logStreams: keep(state.logStreams, sameSocket),
    // The marks stay across sockets: a mounted whole chat reopens whole (D3).
    logsComplete: new Set(
      [...state.logsComplete].filter((id) => listed.has(id)),
    ),
    slashCommands: keep(state.slashCommands, sameSocket),
    logsOnOpen: true,
    logSocketGen: socketGen,
  };
}

// The delta seq after one task delta (task 9ebe887d): the task's row is full
// now, and a read that started before this delta loses to it.
function afterTaskDelta(
  state: AppState,
  taskId: string,
): Pick<AppState, "taskDeltaSeq" | "taskDeltaSeqById" | "summaryTaskIds"> {
  const taskDeltaSeq = state.taskDeltaSeq + 1;
  const taskDeltaSeqById = new Map(state.taskDeltaSeqById);
  taskDeltaSeqById.set(taskId, taskDeltaSeq);
  let summaryTaskIds = state.summaryTaskIds;
  if (summaryTaskIds.has(taskId)) {
    const next = new Set(summaryTaskIds);
    next.delete(taskId);
    summaryTaskIds = next;
  }
  return { taskDeltaSeq, taskDeltaSeqById, summaryTaskIds };
}

// A room switch shows that room: not the Lobby, not the office overview.
const IN_A_ROOM = { lobbyOpen: false, overviewOpen: false } as const;
export function reducer(state: AppState, action: Action): AppState {
  return closeUnreachableRoomChat(reduceAction(state, action));
}

// The open room chat closes when its room leaves the member's reach (closed,
// access lost, hidden), the way an agent chat closes when its agent goes. It
// never stays open as an empty panel whose posts get a 403.
function closeUnreachableRoomChat(state: AppState): AppState {
  const open = state.openHumanChat;
  if (open?.kind !== "room" || !state.hasReceivedInitialState) return state;
  if (roomChatRows(state).some((row) => row.roomId === open.roomId))
    return state;
  return { ...state, openHumanChat: null };
}

function reduceAction(state: AppState, action: Action): AppState {
  switch (action.type) {
    case "full_state": {
      // Keep whichever room the user was viewing if it still exists (e.g.
      // across a server reconnect); otherwise fall back to the first visible
      // room. The Default Room preference was removed - reload view-restore
      // (App.tsx / loadSavedView) reopens the last room on a page reload, and
      // this first-visible fallback covers a genuinely fresh session.
      const currentRoomId = resolveSelectedRoomId(
        action.rooms,
        state.currentRoomId,
      );
      // Wiping `logs` here is what made the conversation blank out and rebuild
      // on every mobile app switch: a backgrounded phone's socket freezes, the
      // resume ping in ws.ts reconnects, and the server answers with
      // full_state followed by a frame-per-entry replay of every visible
      // agent's transcript. So when we already have entries, keep rendering
      // them and buffer the replay instead (see AppState.logsReplay).
      //
      // The eventual swap REPLACES rather than merges, which is what the wipe
      // was protecting: a client that was disconnected across a /clear, a
      // resume, or an edit-fork never saw that clear_logs, and merging would
      // concatenate two conversations. The replayed set is the server's, so
      // taking it wholesale is correct in both cases.
      //
      // Only the FOCUSED agent's transcript is ever on screen (App.tsx renders
      // logs.get(focusedAgent.id), and no other AGENT stream is rendered
      // anywhere - CronjobRunView reads its own cronrun-<runId> stream, which
      // the server's agent-only replay never covers either way), so that is the
      // only one worth holding across the window. Every other
      // stream is dropped right here as before, which keeps the transient
      // double-hold to one conversation instead of every visible agent's -
      // transcripts run to megabytes and phones are where this matters.
      //
      // Nothing cached for it (a genuinely fresh connect, or no agent open)
      // means nothing to protect - stay on the straight-through path so a cold
      // start paints as it goes.
      const focusedId = state.focusedAgentId;
      const heldLogs = focusedId ? state.logs.get(focusedId) : undefined;
      const holding = focusedId != null && (heldLogs?.length ?? 0) > 0;
      const next: AppState = {
        ...state,
        agents: action.agents,
        recentCwds: action.recentCwds,
        office: {
          prompt: action.office.prompt,
          name: action.office.name,
          // OfficeWire omits envFile for members; coerce to null for the
          // store's OfficeSettings shape. Owners carry the real value.
          envFile: action.office.envFile ?? null,
        },
        rooms: action.rooms,
        // Nowhere else to land: a member with no visible room opens on the
        // lobby. Anyone with a room keeps whatever tab they had.
        lobbyOpen:
          ordinaryRooms(action.rooms).length === 0 ? true : state.lobbyOpen,
        killedAgents: action.killedAgents,
        interactions: action.interactions ?? [],
        unavailableEngines: action.unavailableEngines ?? {},
        unavailableFeatures: action.unavailableFeatures ?? {},
        agentReach: action.agentReach ?? {},
        currentRoomId,
        logs:
          holding && focusedId
            ? new Map([[focusedId, heldLogs ?? []]])
            : new Map<string, LogEntry[]>(),
        logEntryIds:
          holding && focusedId
            ? new Map([
                [focusedId, state.logEntryIds.get(focusedId) ?? new Set()],
              ])
            : new Map<string, Set<string>>(),
        logsReplay: holding
          ? {
              logs: new Map(),
              logEntryIds: new Map(),
              seq: (state.logsReplay?.seq ?? 0) + 1,
            }
          : null,
        hydrationEpoch: state.hydrationEpoch + 1,
        // A reconnect may have missed posts: an open panel refetches when
        // loaded drops. The summaries set the badges and prune the rooms the
        // member no longer reaches.
        roomChats: roomChatsFromSummaries(state.roomChats, action.roomChats),
        memberDms: dmsFromSummaries(state.memberDms, action.memberDms),
        // An older server sends none: no floors, not the list from before.
        floors: action.floors ?? [],
        needsAttention: new Set(),
        slashCommands: new Map(),
        stateChangedAt: new Map(
          action.agents
            .filter((a) => a.state !== "idle" && a.state !== "stopped")
            .map((a) => [a.id, Date.now()]),
        ),
        // A reconnect keeps the stretch of an agent that is still working.
        workingSince: new Map(
          action.agents
            .filter((a) => isWorkingState(a.state))
            .map((a) => [a.id, state.workingSince.get(a.id) ?? Date.now()]),
        ),
        hasReceivedInitialState: true,
        serverUiBuild: action.uiBuild ?? null,
      };
      // A socket that loads chats when they open (task 9ebe887d): no
      // connect replay, so no global window; the streams follow W1.
      if (action.logsOnOpen)
        return { ...next, ...lazyFullStateLogs(state, action) };
      return {
        ...next,
        logStreams: new Map(),
        logsComplete: new Set(),
        logsOnOpen: false,
        logSocketGen: action.socketGen ?? state.logSocketGen,
      };
    }
    case "agent_added":
      return { ...state, agents: [...state.agents, action.agent] };
    case "interaction_added":
      return {
        ...state,
        interactions: [
          ...state.interactions.filter(
            (interaction) => interaction.id !== action.interaction.id,
          ),
          action.interaction,
        ],
      };
    case "interaction_removed":
      return {
        ...state,
        interactions: state.interactions.filter(
          (interaction) => interaction.id !== action.interactionId,
        ),
      };
    case "killed_agent_added": {
      // De-dupe in case the server re-emits (defensive) and prepend so the
      // newest kill is left-most in the chip row. Server-side cap (12) is
      // a soft limit; we slice here too in case multi-emit pushes past it.
      const existing = state.killedAgents.filter(
        (k) => k.id !== action.agent.id,
      );
      return {
        ...state,
        killedAgents: [action.agent, ...existing].slice(
          0,
          KILLED_AGENT_CHIP_CAP,
        ),
      };
    }
    case "killed_agent_removed":
      return {
        ...state,
        killedAgents: state.killedAgents.filter((k) => k.id !== action.agentId),
      };
    case "agent_removed": {
      const logs = new Map(state.logs);
      logs.delete(action.agentId);
      const logEntryIds = new Map(state.logEntryIds);
      logEntryIds.delete(action.agentId);
      // Same reason as clear_logs: a buffered replay must not resurrect the
      // transcript of an agent that is gone.
      const logsReplay = clearStreamInReplay(
        state.logsReplay,
        action.agentId,
        "delete",
      );
      const needsAttention = new Set(state.needsAttention);
      needsAttention.delete(action.agentId);
      const logsComplete = withoutMark(state.logsComplete, action.agentId);
      // The server dropped its subscription: a chat of the same agent, back
      // after a revive, loads again.
      const logStreams = new Map(state.logStreams);
      logStreams.delete(action.agentId);
      const sidePanels = new Map(state.sidePanels);
      sidePanels.delete(action.agentId);
      const pendingEditorPaths = new Map(state.pendingEditorPaths);
      pendingEditorPaths.delete(action.agentId);
      const pendingTerminalCommands = new Map(state.pendingTerminalCommands);
      pendingTerminalCommands.delete(action.agentId);
      const quietTerminalCommands = new Set(state.quietTerminalCommands);
      quietTerminalCommands.delete(action.agentId);
      const pendingComposerFocus = new Map(state.pendingComposerFocus);
      pendingComposerFocus.delete(action.agentId);
      return {
        ...state,
        logsComplete,
        logStreams,
        agents: state.agents.filter((a) => a.id !== action.agentId),
        logs,
        logEntryIds,
        logsReplay,
        needsAttention,
        sidePanels,
        pendingEditorPaths,
        pendingTerminalCommands,
        quietTerminalCommands,
        pendingComposerFocus,
        interactions: state.interactions.filter(
          (interaction) => interaction.agentId !== action.agentId,
        ),
        focusedAgentId:
          state.focusedAgentId === action.agentId ? null : state.focusedAgentId,
      };
    }
    case "agent_reach":
      return { ...state, agentReach: action.reach };
    case "agent_updated": {
      const newAgents = state.agents.map((a) =>
        a.id === action.agentId ? { ...a, ...action.changes } : a,
      );
      const needsAttention = new Set(state.needsAttention);
      const stateChangedAt = action.changes.state
        ? new Map(state.stateChangedAt).set(action.agentId, Date.now())
        : state.stateChangedAt;
      let workingSince = state.workingSince;
      if (action.changes.state) {
        const working = isWorkingState(action.changes.state);
        if (working && !workingSince.has(action.agentId))
          workingSince = new Map(workingSince).set(action.agentId, Date.now());
        else if (!working && workingSince.has(action.agentId)) {
          workingSince = new Map(workingSince);
          workingSince.delete(action.agentId);
        }
      }
      // A turn end may set Unread and sound the turn-end sound.
      if (action.changes.state && ATTENTION_STATES.has(action.changes.state)) {
        const prevAgent = state.agents.find((a) => a.id === action.agentId);
        const wasWorking =
          prevAgent && endsTurn(prevAgent.state, action.changes.state);
        let soundTrigger = state.soundTrigger;
        if (wasWorking) {
          // Unread badge and sound: only for a turn this member started, so
          // traffic between agents and other members' turns stay quiet. The
          // badge also needs the member not to be viewing the agent.
          const selfId = state.sessionContext?.userId ?? null;
          const mine =
            selfId !== null &&
            turnEndMembers(prevAgent, action.changes.state).includes(selfId);
          if (mine) {
            const roomId = prevAgent.roomId;
            soundTrigger = {
              seq: state.soundTrigger.seq + 1,
              roomId,
              agentId: action.agentId,
            };
            if (state.focusedAgentId !== action.agentId)
              needsAttention.add(action.agentId);
          }
        }
        return {
          ...state,
          agents: newAgents,
          needsAttention,
          soundTrigger,
          stateChangedAt,
          workingSince,
        };
      }
      return {
        ...state,
        agents: newAgents,
        needsAttention,
        stateChangedAt,
        workingSince,
      };
    }
    case "log_entry": {
      // Per-stream id Set for dedupe. Cloned (not mutated) so the reducer
      // stays pure - future consumers comparing Set identity won't see
      // stale references. Set.add returns the Set, so the chained form
      // works for the new-Set case.
      // Inside a reconnect replay window the entry goes to the buffer instead
      // of the rendered logs, and stays invisible until the fence commits it.
      const streamId = action.entry.agentId;
      // A frame of a read of a past session (task cf2a3311).
      const read = reads.frame(state.sessionReads, action);
      if (read) return { ...state, sessionReads: read };
      // A frame of an open_log replay (task 9ebe887d): into its load's
      // buffer, when it is the agent's current request; else stale.
      const stream = state.logStreams.get(streamId);
      if (action.requestId !== undefined) {
        if (
          stream?.state !== "loading" ||
          stream.requestId !== action.requestId
        )
          return state;
        return {
          ...state,
          logStreams: new Map(state.logStreams).set(streamId, {
            ...stream,
            replay: [...stream.replay, action.entry],
          }),
        };
      }
      // A live entry of a chat that is loading shows at once, and is kept
      // for the swap at log_open_done.
      const logStreams =
        stream?.state === "loading" &&
        !stream.live.some((e) => e.id === action.entry.id)
          ? new Map(state.logStreams).set(streamId, {
              ...stream,
              live: [...stream.live, action.entry],
            })
          : state.logStreams;
      const replay = state.logsReplay;
      const srcLogs = replay ? replay.logs : state.logs;
      const srcIds = replay ? replay.logEntryIds : state.logEntryIds;
      const seen = srcIds.get(streamId);
      if (seen?.has(action.entry.id))
        return logStreams === state.logStreams
          ? state
          : { ...state, logStreams };
      const logs = new Map(srcLogs);
      const logEntryIds = new Map(srcIds);
      logEntryIds.set(streamId, new Set(seen).add(action.entry.id));
      const entries = logs.get(streamId) ?? [];
      logs.set(streamId, [...entries, action.entry]);
      const autoOpen = action.open
        ? autoOpenFor(action.entry, state.autoOpen)
        : state.autoOpen;
      if (replay) {
        return {
          ...state,
          logsReplay: { ...replay, logs, logEntryIds },
          autoOpen,
          logStreams,
        };
      }
      return { ...state, logs, logEntryIds, autoOpen, logStreams };
    }
    case "agent_message_flight": {
      const last = state.flights[state.flights.length - 1];
      const flight: MessageFlight = {
        id: (last?.id ?? 0) + 1,
        from: action.fromAgentId,
        to: action.toAgentId,
      };
      return {
        ...state,
        flights: [...state.flights, flight].slice(-MAX_FLIGHTS),
      };
    }
    case "log_entries_batch": {
      // Merge a fetched historical batch into the per-stream logs, reusing the
      // log_entry dedupe (logEntryIds Set, keyed by entry.agentId). Behaviorally
      // identical to dispatching log_entry per entry, but clones each touched
      // stream's Set + array once instead of N times. Unseen entries append;
      // already-seen ids are skipped, so live entries that overlap the batch are
      // neither dropped nor duplicated. Render-time sorting (in the view) orders
      // the merged stream by timestamp.
      // Inside a reconnect replay window the batch merges into the buffer, on
      // the same terms as a single log_entry.
      const replay = state.logsReplay;
      const srcLogs = replay ? replay.logs : state.logs;
      const srcIds = replay ? replay.logEntryIds : state.logEntryIds;
      const seenByStream = new Map<string, Set<string>>();
      const arrByStream = new Map<string, LogEntry[]>();
      let changed = false;
      for (const entry of action.entries) {
        const streamId = entry.agentId;
        let seen = seenByStream.get(streamId);
        let arr = arrByStream.get(streamId);
        if (seen === undefined || arr === undefined) {
          seen = new Set(srcIds.get(streamId) ?? []);
          arr = [...(srcLogs.get(streamId) ?? [])];
          seenByStream.set(streamId, seen);
          arrByStream.set(streamId, arr);
        }
        if (seen.has(entry.id)) continue;
        seen.add(entry.id);
        arr.push(entry);
        changed = true;
      }
      if (!changed) return state;
      const logs = new Map(srcLogs);
      const logEntryIds = new Map(srcIds);
      for (const [streamId, seen] of seenByStream)
        logEntryIds.set(streamId, seen);
      for (const [streamId, arr] of arrByStream) logs.set(streamId, arr);
      if (replay) {
        return {
          ...state,
          logsReplay: { ...replay, logs, logEntryIds },
        };
      }
      return { ...state, logs, logEntryIds };
    }
    case "focus": {
      const needsAttention = new Set(state.needsAttention);
      if (action.agentId) {
        needsAttention.delete(action.agentId);
      }
      return {
        ...state,
        focusedAgentId: action.agentId,
        needsAttention,
        // An agent chat replaces the open human chat.
        openHumanChat: action.agentId ? null : state.openHumanChat,
      };
    }
    case "open_human_chat":
      return {
        ...state,
        openHumanChat: action.chat,
        focusedAgentId: action.chat ? null : state.focusedAgentId,
      };
    case "set_human_chat_draft": {
      const key = humanChatId(action.chat);
      if ((state.humanChatDrafts[key] ?? "") === action.text) return state;
      const humanChatDrafts = { ...state.humanChatDrafts };
      if (action.text) humanChatDrafts[key] = action.text;
      else delete humanChatDrafts[key];
      return { ...state, humanChatDrafts };
    }
    case "dm_page":
    case "dm_message":
    case "dm_deleted":
    case "dm_read":
      return reduceMemberDm(state, action);
    case "room_chat_page":
    case "room_chat_pins":
    case "room_chat_message":
    case "room_chat_deleted":
    case "room_chat_read":
      return reduceRoomChat(state, action);
    case "connected":
      return { ...state, connected: true };
    case "disconnected":
      // The onclose backoff reports again when its connect() replaces the
      // closed socket.
      return state.connected ? { ...state, connected: false } : state;
    case "session_read_sent":
    case "session_read_closed":
    case "sessions_list":
      return { ...state, ...reads.reduce(state, action) };
    case "set_draft": {
      const drafts = new Map(state.drafts);
      if (action.text) {
        drafts.set(action.agentId, action.text);
      } else {
        drafts.delete(action.agentId);
      }
      if (action.focusCaret === undefined) return { ...state, drafts };
      const pendingComposerFocus = new Map(state.pendingComposerFocus);
      pendingComposerFocus.set(action.agentId, action.focusCaret);
      return { ...state, drafts, pendingComposerFocus };
    }
    case "add_draft_attachments":
    case "patch_draft_attachment":
    case "remove_draft_attachments":
    case "clear_draft_attachments": {
      const prev = state.draftAttachments.get(action.agentId) ?? [];
      let next: DraftAttachment[];
      if (action.type === "add_draft_attachments") {
        next = [...prev, ...action.items];
      } else if (action.type === "patch_draft_attachment") {
        // A late upload answer for an item removed or sent meanwhile.
        if (!prev.some((a) => a.id === action.id)) return state;
        next = prev.map((a) =>
          a.id === action.id ? { ...a, ...action.patch } : a,
        );
      } else if (action.type === "remove_draft_attachments") {
        next = prev.filter((a) => !action.ids.includes(a.id));
      } else {
        next = [];
      }
      if (next.length === 0 && prev.length === 0) return state;
      const draftAttachments = new Map(state.draftAttachments);
      if (next.length > 0) draftAttachments.set(action.agentId, next);
      else draftAttachments.delete(action.agentId);
      return { ...state, draftAttachments };
    }
    case "set_ask_automate": {
      const askAutomate = new Map(state.askAutomate);
      if (action.automate === undefined) askAutomate.delete(action.askId);
      else askAutomate.set(action.askId, action.automate);
      return {
        ...state,
        askAutomate,
        askErrors: withoutRetry(state.askErrors, action.askId),
      };
    }
    case "set_ask_tag": {
      const askTags = new Map(state.askTags);
      if (action.tag === undefined) askTags.delete(action.askId);
      else askTags.set(action.askId, action.tag);
      return {
        ...state,
        askTags,
        askErrors: withoutRetry(state.askErrors, action.askId),
      };
    }
    case "set_ask_draft": {
      const askDrafts = new Map(state.askDrafts);
      if (action.text === null) askDrafts.delete(action.askId);
      else askDrafts.set(action.askId, action.text);
      return {
        ...state,
        askDrafts,
        askErrors: withoutRetry(state.askErrors, action.askId),
      };
    }
    case "ask_answer_edited":
      return {
        ...state,
        askErrors: withoutRetry(state.askErrors, action.id),
      };
    case "set_side_panel": {
      const sidePanels = new Map(state.sidePanels);
      if (action.panel === null) {
        sidePanels.delete(action.agentId);
      } else {
        sidePanels.set(action.agentId, action.panel);
      }
      return { ...state, sidePanels };
    }
    case "open_in_editor": {
      const pendingEditorPaths = new Map(state.pendingEditorPaths);
      pendingEditorPaths.set(action.agentId, action.path);
      const sidePanels = new Map(state.sidePanels);
      sidePanels.set(action.agentId, "editor");
      return { ...state, pendingEditorPaths, sidePanels };
    }
    // A repeated click replaces the pending command, so a cold panel opens
    // with one command instead of racing a mount timer.
    // A click (not quiet) also clears the quiet mark of a command that still
    // waits, so the click takes the focus as it always did.
    case "copy_to_terminal": {
      const pendingTerminalCommands = new Map(state.pendingTerminalCommands);
      pendingTerminalCommands.set(action.agentId, action.command);
      const quietTerminalCommands = new Set(state.quietTerminalCommands);
      if (action.quiet) quietTerminalCommands.add(action.agentId);
      else quietTerminalCommands.delete(action.agentId);
      const sidePanels = new Map(state.sidePanels);
      sidePanels.set(action.agentId, "terminal");
      return {
        ...state,
        pendingTerminalCommands,
        quietTerminalCommands,
        sidePanels,
      };
    }
    case "editor_path_opened": {
      if (!state.pendingEditorPaths.has(action.agentId)) return state;
      const pendingEditorPaths = new Map(state.pendingEditorPaths);
      pendingEditorPaths.delete(action.agentId);
      return { ...state, pendingEditorPaths };
    }
    case "terminal_command_handled": {
      if (!state.pendingTerminalCommands.has(action.agentId)) return state;
      const pendingTerminalCommands = new Map(state.pendingTerminalCommands);
      pendingTerminalCommands.delete(action.agentId);
      const quietTerminalCommands = new Set(state.quietTerminalCommands);
      quietTerminalCommands.delete(action.agentId);
      return { ...state, pendingTerminalCommands, quietTerminalCommands };
    }
    // The ask's text goes at the end of the draft, as a cite does. A second
    // tap on the same ask keeps one copy; focus is asked again, at the end.
    case "append_ask_to_draft": {
      const current = state.drafts.get(action.agentId) ?? "";
      const next = current.includes(action.text)
        ? current
        : appendBlockToDraft(current, action.text);
      const drafts = new Map(state.drafts);
      drafts.set(action.agentId, next);
      const pendingComposerFocus = new Map(state.pendingComposerFocus);
      pendingComposerFocus.set(action.agentId, next.length);
      return { ...state, drafts, pendingComposerFocus };
    }
    case "composer_focus_handled": {
      if (!state.pendingComposerFocus.has(action.agentId)) return state;
      const pendingComposerFocus = new Map(state.pendingComposerFocus);
      pendingComposerFocus.delete(action.agentId);
      return { ...state, pendingComposerFocus };
    }
    case "slash_commands": {
      const slashCommands = new Map(state.slashCommands);
      slashCommands.set(action.agentId, {
        commands: action.commands,
        skills: action.skills,
      });
      return { ...state, slashCommands };
    }
    case "clear_logs": {
      const logs = new Map(state.logs);
      logs.set(action.agentId, []);
      const logEntryIds = new Map(state.logEntryIds);
      logEntryIds.set(action.agentId, new Set());
      // Mirror into a replay buffer in flight, or the commit would put the
      // just-cleared conversation back a moment later.
      const logsReplay = clearStreamInReplay(state.logsReplay, action.agentId);
      // A load in flight goes on (the server restarts it from the new log):
      // what it buffered belongs to the old conversation. A chat that had its
      // last entries is whole now: the server sends every entry of the new
      // conversation after the clear.
      const stream = state.logStreams.get(action.agentId);
      const logStreams = stream
        ? new Map(state.logStreams).set(action.agentId, {
            ...stream,
            state: stream.state === "loading" ? "loading" : "complete",
            replay: [],
            live: [],
          })
        : state.logStreams;
      // A conversation boundary (new-conversation/clear, resume, edit-fork)
      // retires the unread dot everywhere: the dot points at a turn that just
      // got wiped/replaced. Server-broadcast, so ALL connected clients clear
      // in lockstep - previously only the clearing client's dot went away
      // (via its own focus), and everyone else kept a stale dot. A rollback
      // clear (failed edit-fork restoring the PRIOR timeline) is not a
      // boundary - the old unseen result comes back, so the dot stays.
      // A clear (or a rollback) replaces the entries: they are no longer the
      // whole log the mark named (task 9ebe887d slice 3).
      const logsComplete = withoutMark(state.logsComplete, action.agentId);
      if (action.rollback)
        return {
          ...state,
          logs,
          logEntryIds,
          logsReplay,
          logStreams,
          logsComplete,
        };
      const needsAttention = new Set(state.needsAttention);
      needsAttention.delete(action.agentId);
      return {
        ...state,
        logs,
        logEntryIds,
        logsReplay,
        logStreams,
        logsComplete,
        needsAttention,
      };
    }
    case "log_replay_complete": {
      if (!state.logsReplay) return state;
      return {
        ...state,
        logs: state.logsReplay.logs,
        logEntryIds: state.logsReplay.logEntryIds,
        logsReplay: null,
      };
    }
    // Order only, so only the rooms change: no transcript, badge or other
    // slice is touched, unlike full_state.
    case "room_order_updated":
      return {
        ...state,
        rooms: action.rooms,
        currentRoomId: resolveSelectedRoomId(action.rooms, state.currentRoomId),
      };
    case "set_mobile":
      return { ...state, isMobile: action.isMobile };
    case "floors_updated":
      return { ...state, floors: action.floors };
    case "office_settings_updated":
      // envFile is owner-only and no longer rides this all-audience event
      // (3b.5). PRESERVE the existing office.envFile (an owner's loaded value)
      // and update only the public fields, so the event never blanks it.
      return {
        ...state,
        office: {
          ...state.office,
          prompt: action.prompt,
          name: action.name,
        },
      };
    // Whole-board hydration (connect, or this user's room access changed).
    // A whole board (no summary: the demo shim, a fixture) is complete. A
    // summary frame (task 9ebe887d) holds the open and in-progress rows with
    // no description; a row the store holds in full at the same version keeps
    // its description, so a reconnect does not read them all again. Closed
    // rows go: the next read of them belongs to the new epoch.
    case "tasks": {
      const tasksEpoch = state.tasksEpoch + 1;
      if (!action.summary)
        return {
          ...state,
          tasks: action.tasks,
          tasksLoaded: true,
          tasksEpoch,
          summaryTaskIds: new Set(),
          closedTasksLoaded: true,
        };
      const held = new Map(state.tasks.map((t) => [t.id, t]));
      const summaryTaskIds = new Set<string>();
      const tasks = action.tasks.map((row) => {
        const old = held.get(row.id);
        if (
          old &&
          old.version === row.version &&
          !state.summaryTaskIds.has(row.id)
        )
          return old;
        summaryTaskIds.add(row.id);
        return row;
      });
      // Before the first frame, the store holds only what chip lookups read
      // (ui/task-lookup.ts carries their answers into this epoch): keep it.
      const looked = state.tasksLoaded
        ? []
        : state.tasks.filter((t) => isClosedTask(t));
      return {
        ...state,
        tasks: looked.length > 0 ? [...tasks, ...looked] : tasks,
        tasksLoaded: true,
        tasksEpoch,
        summaryTaskIds,
        closedTasksLoaded: false,
      };
    }
    // One task arrived: replace it in place if we already hold it, otherwise
    // append. Both cases are real - an update to a task we know, and a task
    // becoming visible for the first time (a re-file into a room we can access,
    // or a fresh create). Row order doesn't matter: the board sorts client-side.
    // A delta is a full row, and it wins over a read that started before it.
    case "task_upserted": {
      const idx = state.tasks.findIndex((t) => t.id === action.task.id);
      const tasks =
        idx === -1
          ? [...state.tasks, action.task]
          : state.tasks.map((t) => (t.id === action.task.id ? action.task : t));
      return {
        ...state,
        tasks,
        ...afterTaskDelta(state, action.task.id),
      };
    }
    // A GET /api/tasks result (ui/task-lookup.ts). Dropped when a tasks frame
    // came since the request; a row loses to a delta (or a delete) that landed
    // after the request started. version is a hash, not an order, so the
    // delta seq decides.
    // Chats that load when they open (task 9ebe887d slice 2).
    case "log_open_sent":
      return {
        ...state,
        logStreams: new Map(state.logStreams).set(action.agentId, {
          state: "loading",
          requestId: action.requestId,
          ...(action.tail === undefined ? {} : { tail: action.tail }),
          replay: [],
          live: [],
        }),
      };
    case "log_close_sent": {
      if (state.logStreams.get(action.agentId)?.requestId !== action.requestId)
        return state;
      const logStreams = new Map(state.logStreams);
      logStreams.delete(action.agentId);
      return { ...state, logStreams };
    }
    // The load's replay ++ the live entries that came meanwhile, once each,
    // REPLACE what the chat showed: a clear missed across a disconnect must
    // not join two conversations.
    case "log_open_done": {
      const read = reads.done(state.sessionReads, action);
      if (read) return { ...state, sessionReads: read };
      const stream = state.logStreams.get(action.agentId);
      if (stream?.state !== "loading" || stream.requestId !== action.requestId)
        return state;
      const logStreams = new Map(state.logStreams);
      const logs = new Map(state.logs);
      const logEntryIds = new Map(state.logEntryIds);
      if (action.refused) {
        logStreams.delete(action.agentId);
        logs.delete(action.agentId);
        logEntryIds.delete(action.agentId);
        const logsComplete = withoutMark(state.logsComplete, action.agentId);
        return { ...state, logStreams, logs, logEntryIds, logsComplete };
      }
      const seen = new Set<string>();
      const entries: LogEntry[] = [];
      for (const entry of [...stream.replay, ...stream.live]) {
        if (seen.has(entry.id)) continue;
        seen.add(entry.id);
        entries.push(entry);
      }
      logs.set(action.agentId, entries);
      logEntryIds.set(action.agentId, seen);
      // A tail that the server says reached the first entry is the whole log.
      const whole = stream.tail === undefined || action.whole === true;
      logStreams.set(action.agentId, {
        state: whole ? "complete" : "recent",
        requestId: stream.requestId,
        ...(stream.tail === undefined ? {} : { tail: stream.tail }),
        replay: [],
        live: [],
      });
      // The mark follows what the chat now shows: a tail replaced a whole
      // chat (a prefetch after a reconnect) with its last entries.
      const logsComplete = new Set(state.logsComplete);
      if (whole) logsComplete.add(action.agentId);
      else logsComplete.delete(action.agentId);
      return { ...state, logStreams, logs, logEntryIds, logsComplete };
    }
    case "tasks_fetched": {
      if (action.epoch !== state.tasksEpoch) return state;
      const index = new Map(state.tasks.map((t, i) => [t.id, i]));
      const tasks = [...state.tasks];
      const summaryTaskIds = new Set(state.summaryTaskIds);
      for (const row of action.tasks) {
        const last = state.taskDeltaSeqById.get(row.id);
        if (last !== undefined && last > action.seqAtRequest) continue;
        const at = index.get(row.id);
        if (at === undefined) {
          index.set(row.id, tasks.length);
          tasks.push(row);
        } else tasks[at] = row;
        summaryTaskIds.delete(row.id);
      }
      return {
        ...state,
        tasks,
        summaryTaskIds,
        closedTasksLoaded: action.closed ? true : state.closedTasksLoaded,
      };
    }
    // Drop a task: deleted, or re-filed out of our reach. Unknown ids are a
    // no-op rather than an error - the server only sends this to recipients who
    // could see the task, but a race against hydration shouldn't break the board.
    // An id the store does not hold still records its seq: a read in flight
    // can hold it, and the delete must win over it.
    case "task_deleted":
      return {
        ...state,
        tasks: state.tasks.some((t) => t.id === action.taskId)
          ? state.tasks.filter((t) => t.id !== action.taskId)
          : state.tasks,
        ...afterTaskDelta(state, action.taskId),
      };
    // Whole-list replace, not a merge: this is the poll/refetch result, so an
    // app that has gone from it is gone, and stale rows must not survive.
    //
    // Unless a delta landed while it was in flight, in which case the snapshot
    // is older than what we already hold and replacing would undo it. Refused,
    // not merged - the deltas are authoritative and the next poll converges the
    // rest. appsLoaded still flips: the fetch DID succeed, and leaving the tab
    // on its loading state over a won race would be its own bug.
    case "apps_loaded":
      if (action.revision !== state.appsRevision) {
        return { ...state, appsLoaded: true };
      }
      return { ...state, apps: action.apps, appsLoaded: true };
    // Keyed by NAME - an app has no separate id, and a name is bound to one app
    // forever. Same upsert reasoning as tasks: for a recipient this can be the
    // first time they see the app, so replace-or-append rather than two events.
    case "app_upserted": {
      const idx = state.apps.findIndex((a) => a.name === action.app.name);
      const apps =
        idx === -1
          ? [...state.apps, action.app]
          : state.apps.map((a) =>
              a.name === action.app.name ? action.app : a,
            );
      return { ...state, apps, appsRevision: state.appsRevision + 1 };
    }
    // Unknown names are a no-op: the server only tells recipients who could see
    // the app, but a delta racing the tab's first fetch shouldn't break the list.
    case "app_deleted": {
      // The revision moves even for a name we do not hold: an in-flight list
      // GET may well carry that app, and letting it land would resurrect it.
      if (!state.apps.some((a) => a.name === action.name)) {
        return { ...state, appsRevision: state.appsRevision + 1 };
      }
      return {
        ...state,
        apps: state.apps.filter((a) => a.name !== action.name),
        appsRevision: state.appsRevision + 1,
      };
    }
    case "asks_loaded":
      if (action.revision !== state.asksRevision)
        return { ...state, asksFetchSeq: state.asksFetchSeq + 1 };
      return {
        ...state,
        asks: action.entries,
        asksLoadFailed: false,
        asksLoaded: true,
        asksLoadedEpoch: state.hydrationEpoch,
        askDrafts: keepOpenAsks(
          state.askDrafts,
          action.entries,
          state.othersAsks,
        ),
        askTags: keepOpenAsks(state.askTags, action.entries, state.othersAsks),
        askAutomate: keepOpenAsks(
          state.askAutomate,
          action.entries,
          state.othersAsks,
        ),
        answeredAsks: keepOpenAsks(
          state.answeredAsks,
          action.entries,
          state.othersAsks,
        ),
        askSentAnswers: keepOpenAsks(
          state.askSentAnswers,
          action.entries,
          state.othersAsks,
        ),
        askErrors: keepOpenAsks(
          state.askErrors,
          action.entries,
          state.othersAsks,
        ),
      };
    case "ask_upserted": {
      const idx = state.asks.findIndex((e) => e.id === action.entry.id);
      return {
        ...state,
        asks:
          idx === -1
            ? [...state.asks, action.entry]
            : state.asks.map((e) =>
                e.id === action.entry.id ? action.entry : e,
              ),
        askSentAnswers: withoutServerAnswer(state.askSentAnswers, action.entry),
        asksRevision: state.asksRevision + 1,
      };
    }
    // AskCard dispatches it too once an answer is sent, for another member's
    // ask as well: ids are unique across both slices, so it drops the id from
    // either, before the push, and a snapshot of the other slice issued before
    // it is refused.
    case "ask_removed": {
      const wasOthers = state.othersAsks.some((e) => e.id === action.id);
      const open =
        state.asks.find((e) => e.id === action.id) ??
        state.othersAsks.find((e) => e.id === action.id);
      // Closed by another member's answer while this tab was answering.
      const result: AskResult | null =
        commandRunResult(state.asks.find((e) => e.id === action.id)) ??
        (open && action.by && state.answeringAsks.has(action.id)
          ? { kind: "answered-first", agentId: open.agentId, by: action.by }
          : null);
      return {
        ...state,
        ...(result
          ? { askResults: new Map(state.askResults).set(action.id, result) }
          : {}),
        answeringAsks: withoutId(state.answeringAsks, action.id),
        asks: state.asks.filter((e) => e.id !== action.id),
        askDrafts: without(state.askDrafts, action.id),
        askTags: without(state.askTags, action.id),
        askAutomate: without(state.askAutomate, action.id),
        answeredAsks: without(state.answeredAsks, action.id),
        askSentAnswers: without(state.askSentAnswers, action.id),
        askErrors: without(state.askErrors, action.id),
        asksRevision: state.asksRevision + 1,
        ...(wasOthers
          ? {
              othersAsks: state.othersAsks.filter((e) => e.id !== action.id),
              othersAsksRevision: state.othersAsksRevision + 1,
            }
          : {}),
      };
    }
    // The flag stays set until a load lands, so a retry in flight does not
    // show "No open asks".
    case "asks_load_failed":
      return state.asksLoadFailed && state.asksLoaded
        ? state
        : { ...state, asksLoadFailed: true, asksLoaded: true };
    case "others_asks_load_failed":
      return state.othersAsksLoadFailed
        ? state
        : { ...state, othersAsksLoadFailed: true };
    case "asks_load_retry":
      return {
        ...state,
        ...(state.asksLoadFailed
          ? { asksFetchSeq: state.asksFetchSeq + 1 }
          : {}),
        ...(state.othersAsksLoadFailed
          ? { othersAsksFetchSeq: state.othersAsksFetchSeq + 1 }
          : {}),
      };
    case "others_asks_loaded":
      if (action.revision !== state.othersAsksRevision)
        return { ...state, othersAsksFetchSeq: state.othersAsksFetchSeq + 1 };
      return {
        ...state,
        othersAsks: action.entries,
        othersAsksLoadFailed: false,
        askDrafts: keepOpenAsks(state.askDrafts, state.asks, action.entries),
        askTags: keepOpenAsks(state.askTags, state.asks, action.entries),
        askAutomate: keepOpenAsks(
          state.askAutomate,
          state.asks,
          action.entries,
        ),
        answeredAsks: keepOpenAsks(
          state.answeredAsks,
          state.asks,
          action.entries,
        ),
        askSentAnswers: keepOpenAsks(
          state.askSentAnswers,
          state.asks,
          action.entries,
        ),
        askErrors: keepOpenAsks(state.askErrors, state.asks, action.entries),
      };
    case "others_ask_upserted": {
      const idx = state.othersAsks.findIndex((e) => e.id === action.entry.id);
      return {
        ...state,
        othersAsks:
          idx === -1
            ? [...state.othersAsks, action.entry]
            : state.othersAsks.map((e) =>
                e.id === action.entry.id ? action.entry : e,
              ),
        askSentAnswers: withoutServerAnswer(state.askSentAnswers, action.entry),
        othersAsksRevision: state.othersAsksRevision + 1,
      };
    }
    case "others_ask_removed":
      return {
        ...state,
        othersAsks: state.othersAsks.filter((e) => e.id !== action.id),
        askDrafts: without(state.askDrafts, action.id),
        askTags: without(state.askTags, action.id),
        askAutomate: without(state.askAutomate, action.id),
        answeredAsks: without(state.answeredAsks, action.id),
        askSentAnswers: without(state.askSentAnswers, action.id),
        askErrors: without(state.askErrors, action.id),
        othersAsksRevision: state.othersAsksRevision + 1,
      };
    case "ask_answer_started":
      return {
        ...state,
        askErrors: without(state.askErrors, action.id),
        answeringAsks: new Set(state.answeringAsks).add(action.id),
      };
    case "ask_answered": {
      if (!isOpenAsk(state, action.id)) return state;
      const answeredAsks = new Map(state.answeredAsks);
      answeredAsks.set(action.id, action.phase);
      return {
        ...state,
        answeredAsks,
        askErrors: without(state.askErrors, action.id),
      };
    }
    case "ask_sent_answer":
      return {
        ...state,
        askSentAnswers:
          action.answer === null
            ? without(state.askSentAnswers, action.id)
            : new Map(state.askSentAnswers).set(action.id, action.answer),
      };
    case "ask_undone":
      return {
        ...state,
        answeredAsks: without(state.answeredAsks, action.id),
        answeringAsks: withoutId(state.answeringAsks, action.id),
      };
    case "ask_answer_taken":
      return {
        ...state,
        askDrafts: without(state.askDrafts, action.id),
        askTags: without(state.askTags, action.id),
        askAutomate: without(state.askAutomate, action.id),
        answeredAsks: without(state.answeredAsks, action.id),
        answeringAsks: withoutId(state.answeringAsks, action.id),
      };
    case "ask_result_shown": {
      const askResults = new Map(state.askResults);
      askResults.set(action.askId, action.result);
      return { ...state, askResults };
    }
    case "ask_result_closed":
      return { ...state, askResults: without(state.askResults, action.askId) };
    case "ask_answer_failed": {
      // The ask can come back (a take-back), and its card must take an answer.
      if (!isOpenAsk(state, action.id))
        return {
          ...state,
          answeringAsks: withoutId(state.answeringAsks, action.id),
        };
      const askErrors = new Map(state.askErrors);
      askErrors.set(action.id, action.error);
      return {
        ...state,
        answeredAsks: without(state.answeredAsks, action.id),
        askSentAnswers: without(state.askSentAnswers, action.id),
        answeringAsks: withoutId(state.answeringAsks, action.id),
        askErrors,
      };
    }
    case "webhooks_loaded":
      if (action.revision !== state.webhooksRevision) {
        return { ...state, webhooksLoaded: true };
      }
      return { ...state, webhooks: action.webhooks, webhooksLoaded: true };
    case "webhook_upserted": {
      const known = state.webhooks.some((w) => w.id === action.webhook.id);
      const webhooks = known
        ? state.webhooks.map((w) =>
            w.id === action.webhook.id ? action.webhook : w,
          )
        : [...state.webhooks, action.webhook];
      return {
        ...state,
        webhooks,
        webhooksRevision: state.webhooksRevision + 1,
      };
    }
    // The revision moves for an unknown id too: a list GET in flight may
    // still carry the hook.
    case "webhook_deleted":
      return {
        ...state,
        webhooks: state.webhooks.filter((w) => w.id !== action.id),
        webhooksRevision: state.webhooksRevision + 1,
      };
    case "set_current_room":
      return { ...state, ...IN_A_ROOM, currentRoomId: action.roomId };
    case "set_lobby_open":
      // The Lobby tab on the Lobby still closes the office overview.
      if (state.lobbyOpen === action.open && !state.overviewOpen) return state;
      return { ...state, lobbyOpen: action.open, overviewOpen: false };
    case "set_overview_open":
      return { ...state, overviewOpen: action.open };
    case "room_created":
      // Select the new room only when nothing is currently selected (e.g. a
      // member whose visible rooms were all closed, then gains a freshly
      // created room via room_created with no intervening full_state). When a
      // room is already selected, creating another doesn't switch to it.
      return {
        ...state,
        // The create response and live broadcast can arrive in either order.
        rooms: state.rooms.some((room) => room.id === action.room.id)
          ? state.rooms
          : [...state.rooms, action.room],
        currentRoomId: state.currentRoomId ?? action.room.id,
      };
    case "update_status": {
      // The wire union without the WS `type` tag.
      const { type: _type, ...updateInfo } = action;
      return {
        ...state,
        updateAvailable: action.updateAvailable,
        updateInfo,
        updateWatch: watchOnStatus(state.updateWatch, updateInfo),
      };
    }
    case "update_clicked":
      return {
        ...state,
        updateWatch: watchOnClicked(state.updateWatch),
      };
    case "update_launching":
      return {
        ...state,
        updateWatch: watchOnLaunching(state.updateWatch),
      };
    case "update_hide":
      return {
        ...state,
        updateWatch: watchOnHide(state.updateWatch, action.screen),
      };
    case "ui_build":
      return { ...state, serverUiBuild: action.uiBuild };
    case "ui_build_dismiss":
      return { ...state, uiBuildDismissed: state.serverUiBuild };
    case "room_closed": {
      const result = applyRoomClose(
        state.rooms,
        action.roomId,
        state.currentRoomId,
      );
      if (!result) return state;
      return {
        ...dropRoomChat(state, action.roomId),
        rooms: result.rooms,
        currentRoomId: result.currentRoomId,
        lobbyOpen:
          ordinaryRooms(result.rooms).length === 0 ? true : state.lobbyOpen,
      };
    }
    case "room_renamed": {
      const newRooms = state.rooms.map((r) =>
        r.id === action.roomId ? { ...r, name: action.name } : r,
      );
      return { ...state, rooms: newRooms };
    }
    case "room_settings_updated": {
      const newRooms = state.rooms.map((r) =>
        r.id === action.roomId ? { ...r, prompt: action.prompt } : r,
      );
      return { ...state, rooms: newRooms };
    }
    case "room_pet_updated": {
      const newRooms = state.rooms.map((r) =>
        r.id === action.roomId ? { ...r, pet: action.pet } : r,
      );
      return { ...state, rooms: newRooms };
    }
    case "room_skin_updated": {
      const newRooms = state.rooms.map((r) =>
        r.id === action.roomId ? { ...r, skin: action.skin } : r,
      );
      return { ...state, rooms: newRooms };
    }
    case "room_decor_updated": {
      const newRooms = state.rooms.map((r) =>
        r.id === action.roomId ? { ...r, decor: action.decor } : r,
      );
      return { ...state, rooms: newRooms };
    }
    case "room_cwd_updated": {
      const newRooms = state.rooms.map((r) =>
        r.id === action.roomId ? { ...r, cwd: action.cwd } : r,
      );
      return { ...state, rooms: newRooms };
    }
    case "users_list":
      // Public roster (audience all). Authoritative membership: rebuild from it
      // (drops removed users) while preserving any sensitive fields already
      // held for survivors (self via user_self_updated, admin via users_admin_*).
      return {
        ...state,
        users: rebuildUserViews(state.users, action.users),
        usersLoaded: true,
      };
    case "users_admin_list":
      // Owners-audience FULL roster. Also authoritative membership; full records
      // win over any public-only entry held for the same user.
      return {
        ...state,
        users: rebuildUserViews(state.users, action.users),
        usersLoaded: true,
      };
    case "user_updated":
    case "user_admin_updated":
    case "user_self_updated":
      // One merge core for all three: a public wire refreshes public columns
      // only (sensitive fields preserved); a full (admin/self) record overwrites
      // every column. Rename carries sensitive fields across the key migration.
      return {
        ...state,
        users: upsertUserView(state.users, action.user, action.prevName),
      };
    case "provider_accounts_updated":
      return { ...state, providerAccounts: action.accounts };
    case "provider_login_started": {
      const { account } = action;
      const same = (entry: ProviderAccountWire) =>
        entry.provider === account.provider && entry.scope === account.scope;
      return {
        ...state,
        providerAccounts: state.providerAccounts.some(same)
          ? state.providerAccounts.map((entry) =>
              same(entry) ? account : entry,
            )
          : [...state.providerAccounts, account],
      };
    }
    case "whatsapp_status":
      return { ...state, whatsappStatus: action.status };
    case "discord_status":
      return { ...state, discordBots: action.bots };
    case "telegram_status":
      return { ...state, telegramBot: action.bot };
    case "gmail_status":
      return { ...state, gmailStatus: action.gmail };
    case "messages_changed":
      return { ...state, messagesChanged: state.messagesChanged + 1 };
    case "presence_list":
      return {
        ...state,
        presences: action.entries,
        totalOnlineUsers: action.totalOnlineUsers,
        onlineUserIds: action.onlineUserIds,
      };
    case "session_context":
      // session_context arrives as the first message on every WS open,
      // including reconnects. Reset the owner-only loaded flags so the
      // account panes re-request fresh lists; otherwise a mint/revoke on
      // another client wouldn't reach a client that disconnected and came
      // back. We keep the cached arrays in place so the UI doesn't flicker
      // to "Loading…" while the refresh is in flight.
      return {
        ...state,
        sessionContext: action.context,
        invitesLoaded: false,
        removedMembersLoaded: false,
        activeSessionsLoaded: false,
      };
    case "all_rooms_list":
      // Owner-only payload. Members never receive this; the case is
      // still reachable via the dispatcher type union so no special
      // guard is needed.
      return { ...state, allRooms: action.rooms };
    case "invites_list":
      return { ...state, invitesList: action.invites, invitesLoaded: true };
    case "removed_members":
      return {
        ...state,
        removedMembers: action.members,
        removedMembersLoaded: true,
      };
    case "sessions_active_list":
      return {
        ...state,
        activeSessions: action.sessions,
        activeSessionsLoaded: true,
      };
    case "invite_revoked":
      return {
        ...state,
        invitesList: state.invitesList.filter(
          (i) => i.tokenPrefix !== action.tokenPrefix,
        ),
      };
    case "session_revoked":
      return {
        ...state,
        activeSessions: state.activeSessions.filter(
          (s) => s.sessionPrefix !== action.sessionPrefix,
        ),
      };
    case "session_expired":
      return { ...state, sessionExpired: true };
    // A whole re-projection: on connect, and after a change in what this
    // viewer may see (room close, access or role change). Cached runs and
    // their transcripts survive only for jobs this viewer still sees; the
    // rest (including runs of deleted jobs, which only office owners read)
    // drop, and the Automations page refetches what the server still gives.
    // The seq bump also voids run-list fetches already in flight.
    case "cronjobs_state": {
      const visibleIds = new Set(action.cronjobs.map((c) => c.id));
      return {
        ...state,
        ...dropCronjobRuns(state, (jobId) => !visibleIds.has(jobId)),
        cronjobs: action.cronjobs,
        cronjobsPrompt: action.cronjobsPrompt,
        cronjobsLoaded: true,
        cronjobsStateSeq: state.cronjobsStateSeq + 1,
      };
    }
    // Added and updated are one idempotent upsert by id: a job moved into a
    // room this viewer can see arrives as an update for a row they never had,
    // and a repeated event must not duplicate a row.
    case "cronjob_added":
    case "cronjob_updated": {
      const exists = state.cronjobs.some((c) => c.id === action.cronjob.id);
      return {
        ...state,
        cronjobs: exists
          ? state.cronjobs.map((c) =>
              c.id === action.cronjob.id ? action.cronjob : c,
            )
          : [...state.cronjobs, action.cronjob],
      };
    }
    // A deleted job's runs are office owners' only, and the client does not
    // decide who that is: drop them with their transcripts and let the
    // Automations page refetch (seq bump), which returns them to owners alone.
    case "cronjob_deleted":
      return {
        ...state,
        ...dropCronjobRuns(state, (jobId) => jobId === action.id),
        cronjobs: state.cronjobs.filter((c) => c.id !== action.id),
        cronjobsStateSeq: state.cronjobsStateSeq + 1,
      };
    case "cronjobs_prompt_updated":
      return { ...state, cronjobsPrompt: action.value };
    // Client-local seed for a single job (cron.listRuns REST fetch).
    case "cronjob_runs": {
      if (action.seq !== state.cronjobsStateSeq) return state;
      const cronjobRunsByJob = new Map(state.cronjobRunsByJob);
      cronjobRunsByJob.set(
        action.cronjobId,
        mergeRuns(cronjobRunsByJob.get(action.cronjobId), action.runs),
      );
      return { ...state, cronjobRunsByJob };
    }
    // Client-local seed for the all-runs fetch (cron.listAllRuns REST). Merged
    // run by run (mergeRuns), so neither a job absent from the answer nor a run
    // that arrived live while the fetch was out is lost. That keeps nothing
    // private: every loss of access to a job arrives as cronjobs_state or
    // cronjob_deleted, which drop the job's runs and bump the seq that voids
    // fetches already in flight.
    case "cronjob_runs_loaded": {
      if (action.seq !== state.cronjobsStateSeq) return state;
      const cronjobRunsByJob = new Map(state.cronjobRunsByJob);
      for (const { cronjobId, runs } of action.jobs) {
        cronjobRunsByJob.set(
          cronjobId,
          mergeRuns(cronjobRunsByJob.get(cronjobId), runs),
        );
      }
      return { ...state, cronjobRunsByJob, cronjobRunsLoaded: true };
    }
    case "cronjob_run_updated": {
      const cronjobRunsByJob = new Map(state.cronjobRunsByJob);
      const existing = cronjobRunsByJob.get(action.run.cronjobId) ?? [];
      const idx = existing.findIndex((r) => r.id === action.run.id);
      const next =
        idx >= 0
          ? existing.map((r) => (r.id === action.run.id ? action.run : r))
          : [...existing, action.run];
      cronjobRunsByJob.set(action.run.cronjobId, next);
      return { ...state, cronjobRunsByJob };
    }
    default:
      return state;
  }
}
