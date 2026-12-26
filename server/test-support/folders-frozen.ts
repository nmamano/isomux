// The TS folder rules as they decided before the switch (task 00d83732,
// slice 14), copied verbatim from main c5f68fee (server/agent-folder-rules.ts)
// apart from names: real, inside, overlaps, sharesRoomFolder and the three
// helpers, with belowStandard and stopHasFolder of shared/agent-access.ts
// inlined. TEST ONLY: no production file imports it, and it imports types
// only (and node's fs and path), so the oracle and its geometry do not move
// with the live code. It is the oracle of the folder grid
// (server/policy/folders.test.ts). A later change to a folder rule edits
// rules/folder.cedar and this copy in the same commit. The copy judges what
// the office can read and lists that are complete: a member's runner
// (memberPathsOf) and homesComplete are not in it.

import { realpathSync } from "fs";
import { basename, dirname, join, resolve, sep } from "path";
import type { AgentAccess } from "../../shared/agent-access.ts";
import type {
  FolderRuleAgent,
  FolderRuleOpts,
  FolderRuleState,
} from "../agent-folder-rules.ts";

// shared/agent-access.ts AGENT_ACCESS_STOPS, belowStandard and
// stopHasFolder, copied.
const AGENT_ACCESS_STOPS = [
  "chat",
  "office",
  "folder",
  "web",
  "standard",
  "privileged",
] as const;

function belowStandard(access: AgentAccess): boolean {
  return (
    AGENT_ACCESS_STOPS.indexOf(access) < AGENT_ACCESS_STOPS.indexOf("standard")
  );
}

function stopHasFolder(access: AgentAccess): boolean {
  return access === "folder" || access === "web";
}

// The real path, so a symlink is judged by where it points. The part of a
// path that does not exist yet is added to the real path of its nearest
// parent that does.
function real(path: string): string {
  const at = resolve(path);
  try {
    return realpathSync(at);
  } catch {
    const up = dirname(at);
    return up === at ? at : join(real(up), basename(at));
  }
}

function inside(child: string, parent: string): boolean {
  return (
    child === parent ||
    child.startsWith(parent.endsWith(sep) ? parent : parent + sep)
  );
}

function overlaps(a: string, b: string): boolean {
  return inside(a, b) || inside(b, a);
}

// Whether two agents below Standard of room `roomId` may share `dir`: it is
// that room's folder, and `other` works there in the same room. A session
// below Standard loads nothing from its folder (no settings, instructions,
// skills or MCP servers on any engine), so what one plants there does not
// reach the other.
function sharesRoomFolder(
  dir: string,
  roomId: string,
  other: FolderRuleAgent,
  state: Pick<FolderRuleState, "roomCwd">,
): boolean {
  if (other.roomId !== roomId || !belowStandard(other.access ?? "standard"))
    return false;
  const room = state.roomCwd(roomId);
  return room !== null && dir === real(room) && real(other.cwd) === dir;
}

// The refusal for agent `agent` to keep `folder` at the folder or web stop,
// else null. With `roomFolderOnly` (its manager is a member with a
// permission pack), the folder is its room's folder itself, by the path as
// written and by where it points.
export function frozenConfinedFolderRefusal(
  agent: Pick<FolderRuleAgent, "id" | "name" | "roomId">,
  folder: string,
  state: FolderRuleState,
  opts: FolderRuleOpts,
): string | null {
  const dir = real(folder);
  // The home folder first: it usually holds the office state too, and the
  // home folder is what the member picked.
  if (state.homes.some((home) => dir === real(home)))
    return `The folder of ${agent.name} may not be a home folder. Choose a project folder in it.`;
  if (overlaps(dir, real(state.stateRoot)))
    return `The folder of ${agent.name} may not hold the office state or sit inside it.`;
  if (state.providerHomes.some((home) => overlaps(dir, real(home))))
    return `The folder of ${agent.name} may not hold a Claude, Codex or OpenCode home or sit inside one. Choose another folder.`;
  if (opts.roomFolderOnly) {
    const room = state.roomCwd(agent.roomId);
    if (room === null)
      return `The room of ${agent.name} has no folder, so it cannot work at Folder or Web.`;
    if (resolve(folder) !== resolve(room) || dir !== real(room))
      return `The folder of ${agent.name} must be the folder of its room.`;
  }
  const other = state.agents.find(
    (a) =>
      a.id !== agent.id &&
      overlaps(dir, real(a.cwd)) &&
      !sharesRoomFolder(dir, agent.roomId, a, state),
  );
  if (other)
    return `The folder of ${agent.name} may not overlap the folder of ${other.name}.`;
  const schedule = state.schedules.find((s) => overlaps(dir, real(s.cwd)));
  if (schedule)
    return `The folder of ${agent.name} may not overlap the folder of the schedule ${schedule.name}.`;
  const app = state.apps.find((a) => overlaps(dir, real(a.cwd)));
  if (app)
    return `The folder of ${agent.name} may not overlap the folder of the app ${app.name}.`;
  return null;
}

// The refusal for an agent (`self`, at its stop), a schedule or an app (null)
// to work in `cwd` when it overlaps the folder of an agent at the folder or
// web stop, else null. An agent below Standard may share its room's folder
// with such an agent of its room.
export function frozenFolderOverlapRefusal(
  cwd: string,
  self:
    (Pick<FolderRuleAgent, "id" | "roomId"> & { access: AgentAccess }) | null,
  state: Pick<FolderRuleState, "agents" | "roomCwd">,
): string | null {
  const dir = real(cwd);
  const owner = state.agents.find(
    (a) =>
      a.id !== self?.id &&
      a.access !== undefined &&
      stopHasFolder(a.access) &&
      overlaps(dir, real(a.cwd)) &&
      !(
        self &&
        belowStandard(self.access) &&
        sharesRoomFolder(dir, self.roomId, a, state)
      ),
  );
  return owner
    ? `This folder overlaps the folder of ${owner.name}, an agent below Standard that keeps its files there.`
    : null;
}

// The refusal for an agent, a schedule or an app to work in `cwd` when it
// sits inside the office state, else null. Holding the state (home) is
// allowed.
export function frozenStateFolderRefusal(
  cwd: string,
  stateRoot: string,
): string | null {
  return inside(real(cwd), real(stateRoot))
    ? "This folder is inside the office state, where no agent, schedule or app may work."
    : null;
}

// ---- Slice 14b: the room-folder sharers and the pack folder, copied from
// main 900be11c (server/office-access-policy.ts moveShareRefusal and
// roomCwdChangeRefusal past its state arm, and the two pack checks of
// server/routes/handlers/agents.ts). The office's lookups come in as
// arguments: the room's sharers (roomFolderSharers, at their rule stops),
// the room's old folder and resolveCwd's answer for the new one, and the
// pack answer (roomFolderOnlyFor). ----

export interface FrozenSharer {
  id: string;
  name: string;
  access: AgentAccess;
  userId?: string | null;
}

export function frozenMoveShareRefusal(
  agent: { id: string; name: string },
  sharers: readonly FrozenSharer[],
): string | null {
  if (!sharers.some((a) => a.id === agent.id) || sharers.length < 2)
    return null;
  if (!sharers.some((a) => stopHasFolder(a.access))) return null;
  const other = sharers.find((a) => a.id !== agent.id)!;
  return `${agent.name} shares its room's folder with ${other.name}, so it cannot move to another room.`;
}

// `old`: state.roomCwd(roomId); `next`: cwd === null ? null : resolveCwd(cwd).
export function frozenRoomCwdChangeRefusal(
  old: string | null,
  next: string | null,
  sharers: readonly FrozenSharer[],
  roomFolderOnlyFor: (userId: string | null | undefined) => boolean,
): string | null {
  if (old === next) return null;
  if (sharers.length < 2) return null;
  const kept = sharers.find(
    (a) => stopHasFolder(a.access) && !roomFolderOnlyFor(a.userId),
  );
  return kept
    ? `${kept.name} shares this room's folder with other agents. Give it another folder first.`
    : null;
}

// agents.spawn: true when refused (403 pack_sets_no_folder).
export function frozenSpawnPackFolderRefused(
  memberPack: boolean,
  cwd: unknown,
  sameAgentFolder: (cwd: string) => boolean,
): boolean {
  return memberPack && cwd !== undefined && !sameAgentFolder(cwd as string);
}

// agents.update: true when refused (403 pack_sets_no_folder). `current`:
// the agent, or undefined when it is gone.
export function frozenUpdatePackFolderRefused(
  memberPack: boolean,
  cwd: unknown,
  current: object | undefined,
  sameAgentFolder: (cwd: string) => boolean,
): boolean {
  if (memberPack && typeof cwd === "string") {
    if (current && !sameAgentFolder(cwd)) return true;
  }
  return false;
}
