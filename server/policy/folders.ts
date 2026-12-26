// The folder rules of the folder and web stops (row 14 of
// internal-docs/policy-core-design.md, task 00d83732 slice 14). One loader
// and one answer per decision point of server/agent-folder-rules.ts:
//
// - folder.keep: may an agent at the folder or web stop keep a folder
//   (confinedFolderRefusal).
// - folder.overlap: may an agent at another stop, a schedule or an app work
//   in a folder that overlaps the folder of an agent at the folder or web
//   stop (folderOverlapRefusal).
// - folder.state: nothing works inside the office state
//   (stateFolderRefusal).
//
// The loader does the path geometry with server/folder-geometry.ts, called
// as it is, and gives Cedar only its answers: booleans, and one class string
// per overlapping agent. Cedar never reads a path. Cedar decides
// (rules/folder.cedar); the TS rules it replaced are frozen in
// server/test-support/folders-frozen.ts. The refusal text stays in TS: a map
// on the facts, in the old order, that only picks the text.

import {
  belowStandard,
  stopHasFolder,
  type AgentAccess,
} from "../../shared/agent-access.ts";
import type {
  FolderRuleAgent,
  FolderRuleOpts,
  FolderRuleState,
} from "../agent-folder-rules.ts";
import {
  liveFolderGeometry,
  officeCannotResolve,
  type FolderGeometry,
} from "../folder-geometry.ts";
import {
  decide,
  POLICY_ENGINE_ERROR,
  POLICY_FACTS_INVALID,
  type DecisionAnswer,
  type FolderAction,
  type FolderActorFacts,
  type FolderPlaceFacts,
  type PolicyFailure,
  type PolicyRequest,
} from "./core.ts";

export type FolderRequest = Extract<PolicyRequest, { action: FolderAction }>;

// A policy core failure: the folder rules made no choice. No caller reads it
// as allowed; a route answers it with a 500, any other caller refuses what
// it would start and skips any write that comes from the folder answer.
export type FolderFailure = PolicyFailure;

// null: allowed. A string: the refusal text. A FolderFailure: no choice.
export type FolderAnswer = string | null | FolderFailure;

// The text of a FolderFailure where a caller shows one. No folder name and
// no path: the failure is the server's, not the folder's.
export const FOLDER_RULES_UNCHECKED =
  "Isomux could not check this folder. Tell the office owner.";

export function isFolderFailure(
  answer: FolderAnswer | undefined,
): answer is FolderFailure {
  return typeof answer === "object" && answer !== null && "failure" in answer;
}

// A failure code of a FolderFailure, where a caller carries it as a reason.
export function isFolderFailureCode(
  code: string,
): code is FolderFailure["failure"] {
  return code === POLICY_FACTS_INVALID || code === POLICY_ENGINE_ERROR;
}

// A spawn, access or folder refusal for a FolderAnswer that is not null: the
// text with FOLDER_NOT_ALLOWED, or the failure code with
// FOLDER_RULES_UNCHECKED.
export function folderRefusalOf(
  answer: string | FolderFailure,
  notAllowed: string,
): { refused: string; message: string } {
  return isFolderFailure(answer)
    ? { refused: answer.failure, message: FOLDER_RULES_UNCHECKED }
    : { refused: notAllowed, message: answer };
}

// Thrown where a caller answers through an exception (an app start): the
// route answers a 500 with the failure code.
export class FolderRulesFailedError extends Error {
  constructor(readonly failure: FolderFailure["failure"]) {
    super(FOLDER_RULES_UNCHECKED);
    this.name = "FolderRulesFailedError";
  }
}

// The refusal text of an answer, a FolderFailure as FOLDER_RULES_UNCHECKED:
// for a caller that refuses either way.
export function folderText(answer: FolderAnswer): string | null {
  return isFolderFailure(answer) ? FOLDER_RULES_UNCHECKED : answer;
}

// The class of an overlapping agent whose folder the actor may share: below
// Standard, of the actor's room, and at the actor's room folder.
export const SHARER_CLASS = "below+room+same";

// The class string of the atoms that hold, sorted, joined with "+".
export function overlapperClass(atoms: {
  below: boolean;
  room: boolean;
  same: boolean;
}): string {
  return [
    atoms.below ? "below" : "",
    atoms.room ? "room" : "",
    atoms.same ? "same" : "",
  ]
    .filter((atom) => atom !== "")
    .join("+");
}

const NO_ACTOR: FolderActorFacts = {
  isAgent: false,
  belowStandard: false,
  roomFolderOnly: false,
  roomHasFolder: false,
};

const NO_PLACE: FolderPlaceFacts = {
  isHome: false,
  insideState: false,
  overlapsState: false,
  overlapsProviderHome: false,
  isRoomFolder: false,
  overlappers: [],
  overlapsSchedule: false,
  overlapsApp: false,
};

// The class of `other`, which overlaps `dir`, seen from an actor of room
// `roomId` whose room folder is `roomReal` (real path, null for none).
// "same" is sharesRoomFolder's place test: the actor's room has a folder,
// `dir` is it, and `other` works right there.
function classOf(
  other: FolderRuleAgent,
  roomId: string | null,
  roomReal: string | null,
  dir: string,
  geo: FolderGeometry,
): string {
  return overlapperClass({
    below: belowStandard(other.access ?? "standard"),
    room: roomId !== null && other.roomId === roomId,
    same: roomReal !== null && dir === roomReal && geo.real(other.cwd) === dir,
  });
}

// The facts of folder.keep, with the names its refusal text needs: the
// first overlapping agent that is not a sharer, schedule and app, in the
// old `find` order. The overlappers are every agent but `agent`.
export function loadKeepFacts(
  agent: Pick<FolderRuleAgent, "id" | "name" | "roomId">,
  folder: string,
  state: FolderRuleState,
  opts: { roomFolderOnly: boolean },
  geometry: FolderGeometry = liveFolderGeometry,
): {
  request: FolderRequest;
  firstAgent: string | null;
  firstSchedule: string | null;
  firstApp: string | null;
} {
  const seen = new Map<string, string>();
  const geo: FolderGeometry = {
    ...geometry,
    real: (path) => geometry.real(path, seen),
  };
  const dir = geo.real(folder);
  const room = state.roomCwd(agent.roomId);
  const roomReal = room === null ? null : geo.real(room);
  const overlapping = state.agents
    .filter((a) => a.id !== agent.id && geo.overlaps(dir, geo.real(a.cwd)))
    .map((a) => ({
      name: a.name,
      class: classOf(a, agent.roomId, roomReal, dir, geo),
    }));
  const schedule = state.schedules.find((s) =>
    geo.overlaps(dir, geo.real(s.cwd)),
  );
  const app = state.apps.find((a) => geo.overlaps(dir, geo.real(a.cwd)));
  return {
    request: {
      action: "folder.keep",
      principal: {
        ...NO_ACTOR,
        roomFolderOnly: opts.roomFolderOnly,
        roomHasFolder: room !== null,
      },
      resource: {
        ...NO_PLACE,
        isHome: state.homes.some((home) => dir === geo.real(home)),
        overlapsState: geo.overlaps(dir, geo.real(state.stateRoot)),
        overlapsProviderHome: state.providerHomes.some((home) =>
          geo.overlaps(dir, geo.real(home)),
        ),
        isRoomFolder:
          room !== null &&
          geo.resolve(folder) === geo.resolve(room) &&
          dir === roomReal,
        overlappers: [...new Set(overlapping.map((o) => o.class))].sort(),
        overlapsSchedule: schedule !== undefined,
        overlapsApp: app !== undefined,
      },
      context: {},
    },
    firstAgent: overlapping.find((o) => o.class !== SHARER_CLASS)?.name ?? null,
    firstSchedule: schedule?.name ?? null,
    firstApp: app?.name ?? null,
  };
}

// The facts of folder.overlap, with the name its refusal text needs: the
// first overlapping agent that `self` may not share with, in the old `find`
// order. The overlappers are the agents at the folder or web stop but self.
export function loadOverlapFacts(
  cwd: string,
  self:
    (Pick<FolderRuleAgent, "id" | "roomId"> & { access: AgentAccess }) | null,
  state: Pick<FolderRuleState, "agents" | "roomCwd">,
  geo: FolderGeometry = liveFolderGeometry,
): { request: FolderRequest; firstAgent: string | null } {
  const dir = geo.real(cwd);
  const room = self ? state.roomCwd(self.roomId) : null;
  const roomReal = room === null ? null : geo.real(room);
  const selfBelow = self !== null && belowStandard(self.access);
  const overlapping = state.agents
    .filter(
      (a) =>
        a.id !== self?.id &&
        a.access !== undefined &&
        stopHasFolder(a.access) &&
        geo.overlaps(dir, geo.real(a.cwd)),
    )
    .map((a) => ({
      name: a.name,
      class: classOf(a, self?.roomId ?? null, roomReal, dir, geo),
    }));
  return {
    request: {
      action: "folder.overlap",
      principal: {
        ...NO_ACTOR,
        isAgent: self !== null,
        belowStandard: selfBelow,
      },
      resource: {
        ...NO_PLACE,
        overlappers: [...new Set(overlapping.map((o) => o.class))].sort(),
      },
      context: {},
    },
    firstAgent:
      overlapping.find((o) => !(selfBelow && o.class === SHARER_CLASS))?.name ??
      null,
  };
}

// The facts of folder.state.
export function loadStateFacts(
  cwd: string,
  stateRoot: string,
  geo: FolderGeometry = liveFolderGeometry,
): FolderRequest {
  return {
    action: "folder.state",
    principal: NO_ACTOR,
    resource: {
      ...NO_PLACE,
      insideState: geo.inside(geo.real(cwd), geo.real(stateRoot)),
    },
    context: {},
  };
}

// The answer of rules/folder.cedar.
function allowed(
  req: FolderRequest | ShareRequest | PackRequest,
): DecisionAnswer {
  const decision = decide(req);
  if (decision.allow) return true;
  if (
    decision.code === POLICY_FACTS_INVALID ||
    decision.code === POLICY_ENGINE_ERROR
  )
    return decision.code;
  return false;
}

function failureOf(answer: DecisionAnswer): FolderFailure | null {
  return answer === POLICY_FACTS_INVALID || answer === POLICY_ENGINE_ERROR
    ? { failure: answer }
    : null;
}

// confinedFolderRefusal's answer. The paths as the office sees them decide
// first: a refusal there is certain. Where they pass, a list that may lack a
// path gives no choice, and a path in the manager's private home is judged
// again by where the manager's runner says it leads. So the runner, which the
// member controls, can only add a refusal.
export function keepAnswer(
  agent: Pick<FolderRuleAgent, "id" | "name" | "roomId">,
  folder: string,
  state: FolderRuleState,
  opts: FolderRuleOpts,
  geo: FolderGeometry = liveFolderGeometry,
): FolderAnswer {
  const answer = judgeKeep(agent, folder, state, opts, geo);
  if (answer !== null) return answer;
  if (!state.homesComplete) return { failure: POLICY_FACTS_INVALID };
  const member = state.memberPathsOf(opts.managerId);
  if (!member) return null;
  const room = state.roomCwd(agent.roomId);
  const asked = [
    ...new Set(
      [
        folder,
        ...member.own,
        ...(room === null ? [] : [room]),
        ...[...state.agents, ...state.schedules, ...state.apps].map(
          (work) => work.cwd,
        ),
      ].map((path) => geo.resolve(path)),
    ),
  ].filter(
    (path) =>
      (path === geo.resolve(folder) ||
        member.own.some((own) => geo.overlaps(path, own))) &&
      officeCannotResolve(path),
  );
  if (asked.length === 0) return null;
  const said = member.real(asked);
  if (!said) return { failure: POLICY_FACTS_INVALID };
  const known = new Set(asked);
  return judgeKeep(agent, folder, state, opts, {
    ...geo,
    real: (path, seen) => {
      const at = geo.resolve(path);
      return (known.has(at) ? said.get(at) : undefined) ?? geo.real(path, seen);
    },
  });
}

function judgeKeep(
  agent: Pick<FolderRuleAgent, "id" | "name" | "roomId">,
  folder: string,
  state: FolderRuleState,
  opts: FolderRuleOpts,
  geo: FolderGeometry,
): FolderAnswer {
  const facts = loadKeepFacts(agent, folder, state, opts, geo);
  const answer = allowed(facts.request);
  if (answer === true) return null;
  const failure = failureOf(answer);
  if (failure) return failure;
  const { principal: p, resource: r } = facts.request;
  const name = agent.name;
  // The home folder first: it usually holds the office state too, and the
  // home folder is what the member picked.
  if (r.isHome)
    return `The folder of ${name} may not be a home folder. Choose a project folder in it.`;
  if (r.overlapsState)
    return `The folder of ${name} may not hold the office state or sit inside it.`;
  if (r.overlapsProviderHome)
    return `The folder of ${name} may not hold a Claude, Codex or OpenCode home or sit inside one. Choose another folder.`;
  if (p.roomFolderOnly && !p.roomHasFolder)
    return `The room of ${name} has no folder, so it cannot work at Folder or Web.`;
  if (p.roomFolderOnly && !r.isRoomFolder)
    return `The folder of ${name} must be the folder of its room.`;
  if (facts.firstAgent !== null)
    return `The folder of ${name} may not overlap the folder of ${facts.firstAgent}.`;
  if (facts.firstSchedule !== null)
    return `The folder of ${name} may not overlap the folder of the schedule ${facts.firstSchedule}.`;
  if (facts.firstApp !== null)
    return `The folder of ${name} may not overlap the folder of the app ${facts.firstApp}.`;
  return `The folder of ${name} may not be used at Folder or Web.`;
}

// folderOverlapRefusal's answer.
export function overlapAnswer(
  cwd: string,
  self:
    (Pick<FolderRuleAgent, "id" | "roomId"> & { access: AgentAccess }) | null,
  state: Pick<FolderRuleState, "agents" | "roomCwd">,
  geo: FolderGeometry = liveFolderGeometry,
): FolderAnswer {
  const facts = loadOverlapFacts(cwd, self, state, geo);
  const answer = allowed(facts.request);
  if (answer === true) return null;
  const failure = failureOf(answer);
  if (failure) return failure;
  return facts.firstAgent !== null
    ? `This folder overlaps the folder of ${facts.firstAgent}, an agent below Standard that keeps its files there.`
    : "This folder overlaps the folder of an agent below Standard that keeps its files there.";
}

// stateFolderRefusal's answer.
export function stateAnswer(
  cwd: string,
  stateRoot: string,
  geo: FolderGeometry = liveFolderGeometry,
): FolderAnswer {
  const answer = allowed(loadStateFacts(cwd, stateRoot, geo));
  if (answer === true) return null;
  return (
    failureOf(answer) ??
    "This folder is inside the office state, where no agent, schedule or app may work."
  );
}

// ---- Room-folder sharers and the pack folder (slice 14b) ----

export type ShareRequest = Extract<
  PolicyRequest,
  { action: "folder.moveShare" | "folder.roomChange" }
>;
export type PackRequest = Extract<PolicyRequest, { action: "folder.packSet" }>;

const NO_SHARE = {
  selfSharer: false,
  selfFolderStop: false,
  otherSharers: [] as string[],
  changes: false,
  shared: false,
  sharers: [] as string[],
};

// A sharer: an agent of roomFolderSharers, at the stop the folder rules
// count it at.
export interface ShareAgent {
  id: string;
  name: string;
  access: AgentAccess;
}

// The facts of folder.moveShare for `agentId` among its room's `sharers`,
// with the name its refusal text needs: the first other sharer. A
// non-sharer reads nothing more.
export function loadMoveShareFacts(
  agentId: string,
  sharers: readonly ShareAgent[],
): { request: ShareRequest; firstOther: string | null } {
  const self = sharers.find((a) => a.id === agentId);
  const others = self ? sharers.filter((a) => a.id !== agentId) : [];
  return {
    request: {
      action: "folder.moveShare",
      principal: {},
      resource: {
        ...NO_SHARE,
        selfSharer: self !== undefined,
        selfFolderStop: self !== undefined && stopHasFolder(self.access),
        otherSharers: [
          ...new Set(
            others.map((a) => (stopHasFolder(a.access) ? "folder" : "")),
          ),
        ].sort(),
      },
      context: {},
    },
    firstOther: others[0]?.name ?? null,
  };
}

// The class of a sharer of a room whose folder changes: "folder" (at the
// folder or web stop) and "pack" (its manager is a member with a pack).
export function sharerClass(atoms: { folder: boolean; pack: boolean }): string {
  return [atoms.folder ? "folder" : "", atoms.pack ? "pack" : ""]
    .filter((atom) => atom !== "")
    .join("+");
}

// The facts of folder.roomChange: `changes` (the old folder is not the new
// one, as written), and the room's sharers with their pack answer, with the
// name its refusal text needs: the first sharer at a folder stop whose
// manager has no pack. An unchanged folder reads no sharers.
export function loadRoomChangeFacts(
  changes: boolean,
  sharers: readonly (ShareAgent & { pack: boolean })[],
): { request: ShareRequest; firstKept: string | null } {
  const read = changes ? sharers : [];
  const kept = read.find((a) => stopHasFolder(a.access) && !a.pack);
  return {
    request: {
      action: "folder.roomChange",
      principal: {},
      resource: {
        ...NO_SHARE,
        changes,
        shared: read.length >= 2,
        sharers: [
          ...new Set(
            read.map((a) =>
              sharerClass({ folder: stopHasFolder(a.access), pack: a.pack }),
            ),
          ),
        ].sort(),
      },
      context: {},
    },
    firstKept: kept?.name ?? null,
  };
}

// The facts of folder.packSet. `sameFolder` is asked only for a member
// with a pack whose request sets a folder, as before.
export function loadPackSetFacts(
  memberPack: boolean,
  setsFolder: boolean,
  sameFolder: () => boolean,
): PackRequest {
  return {
    action: "folder.packSet",
    principal: { memberPack },
    resource: {
      setsFolder,
      sameFolder: memberPack && setsFolder && sameFolder(),
    },
    context: {},
  };
}

// moveShareRefusal's answer.
export function moveShareAnswer(
  agent: { id: string; name: string },
  sharers: readonly ShareAgent[],
): FolderAnswer {
  const facts = loadMoveShareFacts(agent.id, sharers);
  const answer = allowed(facts.request);
  if (answer === true) return null;
  const failure = failureOf(answer);
  if (failure) return failure;
  return facts.firstOther !== null
    ? `${agent.name} shares its room's folder with ${facts.firstOther}, so it cannot move to another room.`
    : `${agent.name} shares its room's folder, so it cannot move to another room.`;
}

// roomCwdChangeRefusal's answer past its state check.
export function roomChangeAnswer(
  changes: boolean,
  sharers: readonly (ShareAgent & { pack: boolean })[],
): FolderAnswer {
  const facts = loadRoomChangeFacts(changes, sharers);
  const answer = allowed(facts.request);
  if (answer === true) return null;
  const failure = failureOf(answer);
  if (failure) return failure;
  return facts.firstKept !== null
    ? `${facts.firstKept} shares this room's folder with other agents. Give it another folder first.`
    : "An agent shares this room's folder with other agents. Give it another folder first.";
}

// The pack folder check of agents.spawn and agents.update.
export function packSetAllowed(
  memberPack: boolean,
  setsFolder: boolean,
  sameFolder: () => boolean,
): DecisionAnswer {
  return allowed(loadPackSetFacts(memberPack, setsFolder, sameFolder));
}
