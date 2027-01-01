// The life of an agent, out of server/agent-manager.ts, server/isomux-office.ts, server/office-access-policy.ts, server/agent-restore.ts and
// server/agent-folder-change.ts: revive, the access and manager changes, the killed agents of a removed member, the limits of a spawn, the
// ceiling check that createSession starts with, and the last-room check of a revive. What they read of the office around them is `outside`.
import { between, constant, functionText, read } from "../text.ts";

const OUTSIDE =
  "agents loadAgentHistory saveAgentHistory officeState deps emit getUserById memberCeilingClamp memberCeiling agentCwdProblem memberFolderHost agentHome validateCwd resolveAgentCwd listAgentSessions getSessionCwd restoreOrReviveAgent placementFolderRefusal persistAll logCache mintAgentToken revokeAgentToken restartWithNotice newConversation engineRunsAccessHere accessChanges sameAgentHost agentManager agentHostMoving moveAgentHost madeRecordsMove canAccess preconditions"
    .split(" ")
    .join(", ");

export default () => {
  const manager = read("server/agent-manager.ts");
  const office = read("server/isomux-office.ts");
  const texts = [
    ...[
      "setPrivileged",
      "applyPrivileged",
      "setAccess",
      "moveAccessDown",
      "changeAccess",
      "oneAccessChangeAtATime",
      "applyAccess",
      "setManager",
      "reassignKilledAgents",
      "reviveTarget",
      "revive",
    ].map((name) => functionText(manager, name)),
    functionText(read("server/agent-folder-change.ts"), "reviveFolder"),
    functionText(office, "transferAgentManager"),
    functionText(office, "transferOnOneHost"),
    // Not an import: agent-host-move.ts brings the whole move between hosts into the state.
    `const managerChanges = ${constant(read("server/agent-host-move.ts"), "managerChanges")};`,
    ...["goingOn", "busyOsUsers", "officeAgentMoves", "claimedOsUserOf"].map(
      (name) =>
        `const ${name} = ${constant(read("server/member-user-admin.ts"), name)};`,
    ),
    ...[
      "memberUserCallRunning",
      "claimMemberMoves",
      "releaseMemberMoves",
      "withNoMemberSwitch",
    ].map((name) => functionText(read("server/member-user-admin.ts"), name)),
    functionText(read("server/agent-host-move.ts"), "managerChangeRunning"),
    functionText(read("server/agent-host-move.ts"), "withManagerChange"),
    functionText(read("server/office-access-policy.ts"), "spawnRefusal"),
    functionText(read("server/agent-restore.ts"), "clampedToCeiling"),
    between(
      office,
      '  preconditions.set("reviveLastRoomAccess", (ctx) => {',
      "\n  });\n",
    ),
  ];
  return `import { isDeepStrictEqual } from "node:util";
import { agentAccessOf, belowStandard, grantAt, stopIncludes } from "../../../shared/agent-access.ts";
import { firstFreeBackSeat, hasBackRoom, isValidDesk, roomSlotCount } from "../../../shared/desks.ts";
import { fail } from "../../../server/routes/executor.ts";
import { isFolderFailure } from "../../../server/policy/folders.ts";
import { agentStopRefusal, stopName } from "../../../server/identity/agent-fit.ts";
import { spawnLimitRefusal } from "../../../server/policy/spawns.ts";
import { SPAWN_EXCEEDS_AGENT, spawnTreeFields } from "../../../server/spawn-agent-limits.ts";
import { resolveAgentEngineSettings } from "../../../server/agent-validators.ts";
import { landingStop } from "../../../server/member-ceiling.ts";
import { memberClosed, memberRemovalRunning } from "../../../server/member-removal.ts";
import { memberSwitchRunning } from "../../../server/agent-host-work.ts";
import { createEndingKills } from "../../../server/ending-kills.ts";
const homedir = () => "/home";
const errMessage = (error: unknown) => String(error);
const randomOutfit = () => ({});
const storedTopic = (topic: unknown) => topic ?? null;
const persistedAgentSettings = () => ({});
const resolveAgentUserId = (record: any) => record.userId ?? null;
const accessFields = (record: any) => (record.access ? { access: record.access } : {});
const accessGrantOf = (info: any) => ({ access: agentAccessOf(info) });
const tokenUserIdFor = (info: any) => info.userId;
const resumeIdOrDrop = () => "s";
const restartCut = () => null;
const forgetMemberProjectSkills = () => {};
const dropSettledChoiceInteractions = () => {};
const stampAgentSessions = () => {};
const resetSubscriptionUsage = () => {};
const refreshLimitedClaudeFamilies = () => {};
const hostChangeNotes = () => [];
const assertSameAgentHost = () => {};
const limitedClaudeFamiliesForUserId = () => undefined;
const msg = (key: string) => key;
const FOLDER_RULES_UNCHECKED = "folder rules";
const BACK_ROOM_FULL_MESSAGE = "full";
const withinTokenRooms = () => true;
// No agent stands in a folder that it has to leave, and no member's OS user is switched on or off.
const officeFolderTaken = () => null;
const leavesOfficeFolder = () => false;
const recordedOsUserName = (_id: string): string | null => null;
class LocalizedError extends Error {}
export const createLifecycle = (outside: any): any => {
  const { ${OUTSIDE} } = outside;
  const endingKills = createEndingKills();
  let hostChangeAllowed: unknown = null;
${texts.map((text) => text.replace(/^export /, "")).join("\n")}
  // Throws when no session may start.
  function sessionGate(managed: any) {
    ${between(manager, "// No session runs above the agent ceiling of its manager's permission", "      );\n")}
  }
  return { memberUserCallRunning, setPrivileged, setAccess, moveAccessDown, setManager, reassignKilledAgents, revive, transferAgentManager, spawnRefusal, sessionGate, clampedToCeiling };
};
`;
};
