// The messaging rule of permission packs (task 134b8f77): a sender with a
// pack writes only to agents whose access fits inside that pack. An agent
// below Standard may also write first in its manager's rooms (message-first in
// server/policy/rules/fit.cedar).

import { grantAt, stopIncludes, type AgentAccess } from "./agent-access.ts";
import {
  API_TOKEN_PRESETS,
  intersectAreas,
  parseApiTokenLimits,
  writesEqualFullAccess,
  type ApiTokenAccess,
  type ApiTokenArea,
  type ApiTokenAreaLevels,
  type ApiTokenLimits,
} from "./api-token-limits.ts";

// A member's permission pack (UserRecord.pack): the areas their identities
// reach and the highest stop their agents may sit at.
export interface MemberPack {
  areas: ApiTokenAreaLevels;
  agentCeiling: AgentAccess;
}

// The stops a member's agents may be capped at: those with a pack, and chat.
export const MEMBER_CEILING_STOPS = [
  "chat",
  "office",
  "folder",
  "web",
] as const satisfies readonly AgentAccess[];
const MEMBER_CEILINGS: ReadonlySet<string> = new Set(MEMBER_CEILING_STOPS);

// A member pack from a request or users.json, or null when it does not parse.
export function parseMemberPack(value: unknown): MemberPack | null {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return null;
  const { areas, agentCeiling, ...rest } = value as Record<string, unknown>;
  if (Object.keys(rest).length > 0) return null;
  if (typeof agentCeiling !== "string" || !MEMBER_CEILINGS.has(agentCeiling))
    return null;
  const limits = parseApiTokenLimits({ areas });
  if (!limits?.areas) return null;
  return { areas: limits.areas, agentCeiling: agentCeiling as AgentAccess };
}

// Whether two packs give the same areas and ceiling, whatever the key order.
export function samePack(
  a: MemberPack | null | undefined,
  b: MemberPack | null | undefined,
): boolean {
  if (!a || !b) return !a && !b;
  const keys = new Set([...Object.keys(a.areas), ...Object.keys(b.areas)]);
  return (
    a.agentCeiling === b.agentCeiling &&
    [...keys].every(
      (k) =>
        a.areas[k as keyof MemberPack["areas"]] ===
        b.areas[k as keyof MemberPack["areas"]],
    )
  );
}

// The sender side: its areas, its rooms (absent = every room it can access)
// and the highest stop it may reach (an agent's own stop, a token's office).
export interface PackSender {
  // An agent at folder or web has a folder of its own, and the folder rules
  // let no other agent's folder overlap it: every other agent at folder or
  // web reads files it cannot.
  agent: boolean;
  // An app of an agent: it writes as that agent, but has no right to write
  // first that the pack does not give.
  app: boolean;
  // The member behind the sender has a permission pack that counts
  // (packCountsForRule).
  memberPack: boolean;
  areas: ApiTokenAreaLevels;
  rooms?: readonly string[];
  ceiling: AgentAccess;
}

// The agent written to: its stop, its token limits (the fixed office grant at
// office, folder and web, shared/agent-access.ts grantAt) and its room, and
// the rooms its manager reaches (an agent acts only in rooms its manager can
// access).
export interface FitTarget {
  access: AgentAccess;
  pack?: ApiTokenLimits;
  roomId: string;
  // Absent: every room (an owner, or no manager).
  managerRooms?: readonly string[];
}

// The rooms a manager's agents reach: a member's room grants; undefined
// (every room) for an owner or no manager.
export function managerRoomsOf(
  user: { role: string; allowedRooms: readonly string[] } | null | undefined,
): readonly string[] | undefined {
  return user?.role === "member" ? user.allowedRooms : undefined;
}

// Whether the rule applies to a sender with these areas. A pack with write in
// a full-access area reaches everything already, so it counts as no pack.
export function packCountsForRule(areas: ApiTokenAreaLevels): boolean {
  return !Object.entries(areas).some(
    ([area, level]) =>
      level === "write" && writesEqualFullAccess(area as ApiTokenArea),
  );
}

// Which agents a token with these limits can write to first, when the rule
// narrows it. "office": agents at Chat or Office. "officeInRooms": those at
// Office only when their manager can access no room outside the token's.
export type LimitedSendReach = "chat" | "office" | "officeInRooms";

// The reach of a token with `limits` of a member with `member`'s pack, or null
// when the rule does not narrow a send: no areas, a pack that does not count,
// no send at all, or a replies-only token. Says what the fit-pack rule
// (server/policy/rules/fit.cedar) decides, for the token form.
export function limitedSendReach(
  limits: ApiTokenLimits | undefined,
  member?: MemberPack,
): LimitedSendReach | null {
  const areas =
    limits?.areas && member
      ? intersectAreas(limits.areas, member.areas)
      : (limits?.areas ?? member?.areas);
  if (!areas || !packCountsForRule(areas)) return null;
  if (areas.agents !== "write" || limits?.repliesOnly) return null;
  if (member && !stopIncludes(member.agentCeiling, "office")) return "chat";
  const office = Object.entries(grantAt("office").pack!.areas!) as [
    ApiTokenArea,
    ApiTokenAccess,
  ][];
  // Read is enough in room chat.
  const covers = office.every(([area, level]) =>
    level === "write" && area !== "membersChat"
      ? areas[area] === "write"
      : areas[area] !== undefined,
  );
  if (!covers) return "chat";
  // A member with a pack bounds the token to their own rooms.
  return limits?.rooms || member ? "officeInRooms" : "office";
}

// The close code of an office socket whose member's permission pack changed:
// the page reloads, and the fresh connect gets the pack's snapshot.
export const ACCESS_CHANGED_CLOSE_CODE = 4003;

// The member pack presets of the member panel. Both give asks write, which a
// pack holder uses only to answer and dismiss their own asks, and logs read:
// the rooms of a member decide which chats they see, not the level.
export const MEMBER_PACK_PRESETS: {
  readOnly: MemberPack;
  workWithAgents: MemberPack;
} = {
  readOnly: {
    areas: { ...API_TOKEN_PRESETS.readOnly.areas, logs: "read", asks: "write" },
    agentCeiling: "chat",
  },
  workWithAgents: {
    areas: {
      ...API_TOKEN_PRESETS.readOnly.areas,
      logs: "read",
      asks: "write",
      agents: "write",
      agentManagement: "write",
      tasks: "write",
    },
    agentCeiling: "office",
  },
};

// The version of the stored level lists: 2 since Read only and Work with agents
// read the chats. Each file that stores a pack has it as `packVersion`, never
// inside the pack: an older server drops a pack with a key it does not know,
// and no pack is full access.
export const PACK_VERSION = 2;

// The two levels as the files from before version 2 have them, written out:
// they do not follow the presets.
const OLD_READ_ONLY: MemberPack = {
  areas: {
    office: "read",
    rooms: "read",
    agents: "read",
    agentManagement: "read",
    tasks: "read",
    asks: "write",
    membersChat: "read",
    directMessages: "read",
    memory: "read",
    skills: "read",
    schedules: "read",
    apps: "read",
    webhooks: "read",
    pager: "read",
    voice: "read",
  },
  agentCeiling: "chat",
};
const OLD_WORK_WITH_AGENTS: MemberPack = {
  areas: {
    ...OLD_READ_ONLY.areas,
    agents: "write",
    agentManagement: "write",
    tasks: "write",
  },
  agentCeiling: "office",
};

// A stored pack as it counts now. An old level from before version 2 becomes
// that level with the chats; any other pack stays, and so does a marked one: an
// owner who takes the chats out again made that list on purpose.
export function storedPackNow(pack: MemberPack, version: unknown): MemberPack {
  if (typeof version === "number" && version >= 2) return pack;
  const old = [OLD_READ_ONLY, OLD_WORK_WITH_AGENTS].some((level) =>
    samePack(pack, level),
  );
  return old ? { ...pack, areas: { ...pack.areas, logs: "read" } } : pack;
}
