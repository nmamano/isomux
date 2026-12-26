// The folder rules of the folder and web stops (task e77304b1). An agent at
// those stops keeps its files in its own folder, and its file tools reach
// nothing outside it. The folder must therefore be no home, hold no office
// state, no provider home of the office or of any member
// (folder-rule-homes.ts) and no other agent's, schedule's or app's folder,
// and no other agent, schedule or app may work inside it. The one exception: agents
// below Standard of one room share that room's folder (task 329974fe). Under
// a member's permission pack, a folder agent's folder is its room's folder.
// No agent, schedule or app at any stop works inside the office state.

import { belowStandard, type AgentAccess } from "../shared/agent-access.ts";
import { liveFolderGeometry } from "./folder-geometry.ts";
import {
  keepAnswer,
  overlapAnswer,
  stateAnswer,
  type FolderAnswer,
} from "./policy/folders.ts";

export {
  FOLDER_RULES_UNCHECKED,
  folderText,
  isFolderFailure,
  type FolderAnswer,
  type FolderFailure,
} from "./policy/folders.ts";

export interface FolderRuleAgent {
  id: string;
  name: string;
  cwd: string;
  roomId: string;
  access?: AgentAccess;
}

// A schedule or an app: it runs in its folder with a shell.
export interface FolderRuleWorkload {
  name: string;
  cwd: string;
}

export interface FolderRuleMemberPaths {
  // The homes and engine folders of the members on that OS user. Only a path
  // that overlaps one of them, and the folder under check, is asked.
  own: string[];
  // The real path of each, or null when the runner gave no answer.
  real: (paths: readonly string[]) => ReadonlyMap<string, string> | null;
}

export interface FolderRuleOpts {
  // The agent's manager is a member with a permission pack.
  roomFolderOnly: boolean;
  managerId: string | null | undefined;
}

export interface FolderRuleState {
  stateRoot: string;
  // The homes of the server user and of every member with their own OS user.
  homes: string[];
  // The folders that hold an engine's settings, of the office and of every
  // member (folder-rule-homes.ts).
  providerHomes: string[];
  // False: `homes` or `providerHomes` may lack a path, so no folder passes.
  homesComplete: boolean;
  // How a folder of an agent that `managerId` manages is resolved where the
  // office cannot read: null when the manager has no OS user of their own.
  memberPathsOf: (
    managerId: string | null | undefined,
  ) => FolderRuleMemberPaths | null;
  agents: FolderRuleAgent[];
  // The resolved folder of room `roomId`, or null when it has none.
  roomCwd: (roomId: string) => string | null;
  schedules: FolderRuleWorkload[];
  apps: FolderRuleWorkload[];
}

const { real } = liveFolderGeometry;

// The agents below Standard of room `roomId` that work at its folder: the
// ones that share it.
export function roomFolderSharers<A extends FolderRuleAgent>(
  roomId: string,
  state: { agents: A[]; roomCwd: FolderRuleState["roomCwd"] },
): A[] {
  const room = state.roomCwd(roomId);
  if (room === null) return [];
  const dir = real(room);
  return state.agents.filter(
    (a) =>
      a.roomId === roomId &&
      belowStandard(a.access ?? "standard") &&
      real(a.cwd) === dir,
  );
}

// The answer of each helper: null when allowed, the refusal text, or a
// policy core failure (FolderFailure), which no caller may read as allowed.
// Cedar decides (rules/folder.cedar, server/policy/folders.ts); the TS rules
// it replaced are frozen in server/test-support/folders-frozen.ts.

// The refusal for agent `agent` to keep `folder` at the folder or web stop,
// else null. With `roomFolderOnly` (its manager is a member with a
// permission pack), the folder is its room's folder itself, by the path as
// written and by where it points. Agents below Standard of one room share
// its folder (task 329974fe).
export function confinedFolderRefusal(
  agent: Pick<FolderRuleAgent, "id" | "name" | "roomId">,
  folder: string,
  state: FolderRuleState,
  opts: FolderRuleOpts,
): FolderAnswer {
  return keepAnswer(agent, folder, state, opts);
}

// The refusal for an agent (`self`, at its stop), a schedule or an app (null)
// to work in `cwd` when it overlaps the folder of an agent at the folder or
// web stop, else null. An agent below Standard may share its room's folder
// with such an agent of its room.
export function folderOverlapRefusal(
  cwd: string,
  self:
    (Pick<FolderRuleAgent, "id" | "roomId"> & { access: AgentAccess }) | null,
  state: Pick<FolderRuleState, "agents" | "roomCwd">,
): FolderAnswer {
  return overlapAnswer(cwd, self, state);
}

// The refusal for an agent, a schedule or an app to work in `cwd` when it
// sits inside the office state, else null. Holding the state (home) is
// allowed.
export function stateFolderRefusal(
  cwd: string,
  stateRoot: string,
): FolderAnswer {
  return stateAnswer(cwd, stateRoot);
}
