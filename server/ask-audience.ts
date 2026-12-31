// Who an ask is for, and who may see it or answer it.

import {
  tokenRooms,
  withinTokenRooms,
  type Identity,
} from "./identity/index.ts";
import {
  askOwnerView,
  askSee,
  askView,
  askValueKind,
  type AskSeeLookups,
} from "./policy/asks.ts";
import type { PolicyFailure } from "./policy/core.ts";
import {
  automateOffered,
  type AppOsUserReach,
  type AskEntry,
  type AskRuleSave,
  type InstructionsScope,
  type McpSignInWire,
} from "../shared/types.ts";
import type { CompanyListCard } from "./company-sign-in/card-keys.ts";
import { isRunnableCommand } from "../shared/runnable-command.ts";
import { ASK_RULE_LINE_MAX, askAgentId } from "./asks.ts";

export interface AskAudienceDeps {
  isOfficeOwner: (userId: string) => boolean;
  // The agent's room, or null when the agent is gone.
  agentRoomId: (agentId: string) => string | null;
  canSeeRoom: (userId: string, roomId: string) => boolean;
  // Whether the member hides the room from their view (room view level
  // "hidden"). Only a room ask reads it.
  roomHidden: (userId: string, roomId: string) => boolean;
  // Every member who reaches the room, hidden or not.
  roomMemberIds: (roomId: string) => string[];
  // The agent's manager: a user id, null for an unowned agent, undefined
  // when there is no such agent (task 8956535e). Absent: no member other
  // than the owner answers a personal secret request (fail-closed).
  agentManagerId?: (agentId: string) => string | null | undefined;
  // Whether the member may change these instructions (task 4898c572): the
  // PUT route's own authorization, as the instructions-line step's Apply
  // checks it. Absent: nobody may save an ask's suggested rule.
  canWriteInstructions?: (
    userId: string,
    scope: InstructionsScope,
    targetId: string,
  ) => boolean;
  // What a break-out from the sandbox of the app with this name and
  // registration reaches (osUserReach in app-public.ts). askMemberWire gives it
  // to office owners only.
  appOsUser?: (name: string, createdAt: number) => AppOsUserReach | undefined;
  // The servers that the member's card for lost MCP sign-ins lists
  // (mcp-sign-in-lost.ts).
  mcpSignInsOf?: (userId: string) => McpSignInWire[];
  // AskMemberWire.companyLines of this card (company-sign-in/card-lines.ts).
  // askMemberWire gives it to office owners only.
  companyLines?: (card: CompanyListCard) => boolean[] | undefined;
}

// The agent's suggested rule an answer may save (task 4898c572), or null:
// the line (automateText, one instructions line), its scope and its target
// resolved now. The wire and the answer routes both read it here.
export function askAutomateRule(
  entry: AskEntry,
  audience: AskAudienceDeps,
): AskRuleSave | null {
  const line = entry.automateText;
  // An ask from before the line was checked can hold free text for the box.
  if (line === undefined || instructionsLineFault(line) !== null) return null;
  if (!automateOffered(entry) || entry.automateRequest !== undefined)
    return null;
  const scope = entry.automateScope ?? "agent";
  const targetId =
    scope === "agent"
      ? entry.agentId
      : scope === "room"
        ? audience.agentRoomId(entry.agentId)
        : scope === "member"
          ? audience.agentManagerId?.(entry.agentId)
          : null;
  return targetId ? { scope, targetId, line } : null;
}

// Why a text cannot be one instructions line (task 33891b5b), or null: it
// goes verbatim into a system prompt, so one line that shows all it holds.
// The instructions-line step and automateText (task 4898c572) share it.
export function instructionsLineFault(
  line: unknown,
): "blank" | "lines" | "long" | "hidden" | null {
  if (typeof line !== "string" || line.trim() === "") return "blank";
  if (line.includes("\n")) return "lines";
  if (line.length > ASK_RULE_LINE_MAX) return "long";
  if (!isRunnableCommand(line)) return "hidden";
  return null;
}

// The audience as one caller reaches it: a room-limited API token sees only
// its rooms and has no office-owner reach. Every other caller gets `base`.
export function askAudienceFor(
  base: AskAudienceDeps,
  identity: Identity,
): AskAudienceDeps {
  if (tokenRooms(identity) === null) return base;
  return {
    isOfficeOwner: () => false,
    agentRoomId: base.agentRoomId,
    canSeeRoom: (userId, roomId) =>
      withinTokenRooms(identity, roomId) && base.canSeeRoom(userId, roomId),
    roomHidden: base.roomHidden,
    roomMemberIds: (roomId) =>
      withinTokenRooms(identity, roomId) ? base.roomMemberIds(roomId) : [],
    ...(base.agentManagerId ? { agentManagerId: base.agentManagerId } : {}),
  };
}

// The members a plain ask is for now (task 9461c464): for a room ask,
// every member who reaches the agent's room and does not hide it; else the
// named members, memberUserId first. Every read of a plain ask's audience
// goes through here.
export function askMemberIds(entry: AskEntry, deps: AskAudienceDeps): string[] {
  if (entry.room) {
    const roomId = deps.agentRoomId(entry.agentId);
    return roomId === null ? [] : askRoomAudience(roomId, deps);
  }
  if (entry.memberUserId === undefined) return [];
  return [entry.memberUserId, ...(entry.otherMemberUserIds ?? [])];
}

// Everyone a room ask in this room is for now: who reaches the room and does
// not hide it.
export function askRoomAudience(
  roomId: string,
  deps: AskAudienceDeps,
): string[] {
  return deps
    .roomMemberIds(roomId)
    .filter(
      (userId) =>
        deps.canSeeRoom(userId, roomId) && !deps.roomHidden(userId, roomId),
    );
}

// Most members one ask names (task 9461c464). A sanity bound.
export const ASK_MEMBERS_MAX = 20;

// Whether a member sees an ask and may answer it, decided live: the member
// it names, or for an office secret request any office owner (or the one
// owner the request names), and in both
// cases only while the member can reach the agent's room. Every list and push
// of the member's own asks goes through here; an office owner's view of
// other members' asks is askShownToOwnerAsOther. ask.see in the policy core
// decides (server/policy/asks.ts, task 00d83732 slice 18). This is the
// filter form: a failure of the policy core reads as "not visible". An
// answer site uses askVisibleToChecked and answers the failure.
export function askVisibleTo(
  entry: AskEntry,
  userId: string | null,
  deps: AskAudienceDeps,
): boolean {
  return askVisibleToChecked(entry, userId, deps) === true;
}

// askVisibleTo with the failure of the policy core as its own answer. use
// "sudo" adds the owner role (sudo-requests.ts): roleOwner is the member's
// role, not the audience's.
export function askVisibleToChecked(
  entry: AskEntry,
  userId: string | null,
  deps: AskAudienceDeps,
  sudo?: { roleOwner(userId: string): boolean },
): boolean | PolicyFailure {
  const lookups = askSeeLookups(entry, userId, deps);
  if (!sudo) return askSee(lookups);
  return askSee({
    ...lookups,
    use: "sudo",
    roleOwner: (id) => sudo.roleOwner(id),
  });
}

// The lookups of ask.see for one entry and viewer.
function askSeeLookups(
  entry: AskEntry,
  userId: string | null,
  deps: AskAudienceDeps,
): AskSeeLookups {
  const agentId = askAgentId(entry);
  const secret = entry.secret;
  return {
    use: "see",
    userId,
    // A computer prompt card is about the member's own computer: like an
    // ask with no agent, only its member sees it, room or not, and no
    // office owner as another member's.
    hasAgent: agentId !== null && entry.computer === undefined,
    roomAsk: entry.room === true,
    scope: secret === undefined ? "none" : secret.scope,
    kind: askValueKind(secret),
    answerUserId: secret?.scope === "office" ? secret.answerUserId : undefined,
    ownerUserId: secret?.ownerUserId,
    memberUserId: entry.memberUserId,
    sudoAsk: entry.sudo !== undefined,
    app: entry.app !== undefined,
    isOfficeOwner: (id) => deps.isOfficeOwner(id),
    roleOwner: () => false,
    roomId: () => (agentId === null ? null : deps.agentRoomId(agentId)),
    canSeeRoom: (id, roomId) => deps.canSeeRoom(id, roomId),
    roomHidden: (id, roomId) => deps.roomHidden(id, roomId),
    isAskMember: (id) => askMemberIds(entry, deps).includes(id),
    ownerManagesAgent: () =>
      agentId !== null &&
      deps.agentManagerId !== undefined &&
      deps.agentManagerId(agentId) === secret?.ownerUserId,
  };
}

// Whether an office owner sees and may answer an ask as another member's: an
// ask askVisibleTo does not admit for them, not a secret or sudo request, whose agent is
// in a room they can reach. ask.see first, then ask.ownerView; a failure of
// either reads as "not shown" here.
export function askShownToOwnerAsOther(
  entry: AskEntry,
  userId: string | null,
  deps: AskAudienceDeps,
): boolean {
  return askShownToOwnerAsOtherChecked(entry, userId, deps) === true;
}

export function askShownToOwnerAsOtherChecked(
  entry: AskEntry,
  userId: string | null,
  deps: AskAudienceDeps,
): boolean | PolicyFailure {
  const { use: _use, ...lookups } = askSeeLookups(entry, userId, deps);
  return askOwnerView(lookups);
}

// askVisibleTo and askShownToOwnerAsOther in one, with one ask.see: "own",
// "other" or "none", or the failure. For a site that asks both (the push,
// readableBy, the pager), so the common "none" decides ask.see once.
export function askViewFor(
  entry: AskEntry,
  userId: string | null,
  deps: AskAudienceDeps,
): "own" | "other" | "none" | PolicyFailure {
  const { use: _use, ...lookups } = askSeeLookups(entry, userId, deps);
  return askView(lookups);
}
