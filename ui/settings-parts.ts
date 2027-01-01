// The parts of each thing that has settings (task 1f79f2e3): the office, you,
// a member, a room and an agent list their parts in the Settings list column,
// and the pane shows one part. Pure and DOM-free, so the part lists and the
// field-to-part tables are unit-tested here.
//
// One rule for all of them (Nil, 2026-12-22, task 4cbcebd8): the parts that
// more than one thing has carry the same name and come first, in one order:
// General, Instructions and memory, Looks (anything visual), Access, Sign-in.
// Then the parts only that thing has. A part with nothing in it is not
// listed.
//
// One table per editor maps each form field to the part that shows it. The
// part's unsaved-edits dot and the part a refused save opens both read that
// table, so the two cannot drift.
//
// What acts on its own: the member's OS user part (the OS user link) and,
// in the Sign-in part, the pending sign-in link, the API tokens and the
// email's "Send confirmation again" write at once through their own
// requests, not through the item's Save. No form field maps to the OS user
// part, so it never shows the dot; the footer stays under it and saves the
// other parts. The Notifications part saves at once too, and the footer leaves
// it while no other part has an edit. The Sign-in part's email is a form field (task 2f39f146).
// Your own Looks holds the theme, which saves at once too.
// Every other part, the room's Your view included, goes through the item's
// one Save.

import type { AgentSettingsSection } from "./components/EditAgentDialog.tsx";
import type { AgentFormSnapshot } from "./agent-form.ts";
import type { Selection } from "./components/UserSettingsView.tsx";
import type { LinkedSettingsSection } from "../shared/office-links.ts";

export type MemberPart =
  | "general"
  | "instructions"
  | "looks"
  | "access"
  | "signIn"
  | "rooms"
  | "notifications"
  | "osUser";

// The member form's fields, as the save writes them.
export type MemberField =
  | "name"
  // New member form only: the sign-in email, saved after the create.
  | "newEmail"
  | "avatar"
  | "role"
  | "pack"
  | "allowedRooms"
  | "roomView"
  | "pins"
  | "prompt"
  | "memory"
  | "email"
  // Your own only.
  | "language";

export const MEMBER_FIELD_PART: Record<MemberField, MemberPart> = {
  name: "general",
  newEmail: "general",
  language: "general",
  avatar: "looks",
  role: "access",
  pack: "access",
  allowedRooms: "rooms",
  roomView: "rooms",
  pins: "rooms",
  prompt: "instructions",
  memory: "instructions",
  email: "signIn",
};

// The parts a viewer gets for a member, in order. A part with nothing for
// the viewer is not listed. `targetIsOwner` is the drafted role: an owner who
// drafts the member as an owner loses the OS user part until the draft goes.
export function memberParts(v: {
  viewerIsOwner: boolean;
  isMe: boolean;
  creating: boolean;
  targetIsOwner: boolean;
  // The viewer may read the notification settings (the area "pager").
  readsPager: boolean;
}): MemberPart[] {
  const { viewerIsOwner, isMe, creating, targetIsOwner, readsPager } = v;
  const parts: MemberPart[] = ["general", "instructions", "looks"];
  if (viewerIsOwner) parts.push("access");
  if ((viewerIsOwner || isMe) && !creating) parts.push("signIn");
  // The rooms table (a member's access, or your own view) or another
  // member's Pinned list.
  const rooms = viewerIsOwner ? !targetIsOwner || isMe || !creating : isMe;
  if (rooms) parts.push("rooms");
  if ((viewerIsOwner || isMe) && !creating && readsPager)
    parts.push("notifications");
  // Task 12c796b2: an owner may have their own OS user too.
  if (viewerIsOwner && !creating) parts.push("osUser");
  return parts;
}

export type RoomPart = "general" | "instructions" | "looks" | "view";

export type RoomField = "name" | "cwd" | "look" | "view" | "prompt" | "memory";

export const ROOM_FIELD_PART: Record<RoomField, RoomPart> = {
  name: "general",
  cwd: "general",
  look: "looks",
  prompt: "instructions",
  memory: "instructions",
  view: "view",
};

// The parts of a room: a viewer without a view row (no full record yet) has
// no Your view. The lobby has no look, and its General no name.
export function roomParts(v: {
  hasView: boolean;
  hasLook: boolean;
}): RoomPart[] {
  const parts: RoomPart[] = ["general", "instructions"];
  if (v.hasLook) parts.push("looks");
  if (v.hasView) parts.push("view");
  return parts;
}

// The office's parts that one form holds (OfficePane). Its other rows (Sign-in,
// Address, Mail, ...) are sections of their own.
export type OfficePart = "general" | "instructions" | "agents";

// The switches of the Agents part save at once, so no field maps to it.
export type OfficeField = "name" | "prompt" | "memory";

export const OFFICE_FIELD_PART: Record<OfficeField, OfficePart> = {
  name: "general",
  prompt: "instructions",
  memory: "instructions",
};

export function officeParts(v: { viewerIsOwner: boolean }): OfficePart[] {
  const parts: OfficePart[] = ["general", "instructions"];
  if (v.viewerIsOwner) parts.push("agents");
  return parts;
}

// The agent form's fields: the snapshot's keys and the agent's memory.
export type AgentField = keyof AgentFormSnapshot | "memory";

export const AGENT_FIELD_PART: Record<AgentField, AgentSettingsSection> = {
  name: "general",
  outfit: "looks",
  voiceNames: "looks",
  cwd: "general",
  targetEngine: "engine",
  modelFamily: "engine",
  effort: "engine",
  permissionMode: "engine",
  codexSandbox: "engine",
  autoHandoff: "engine",
  autoHandoffTokens: "engine",
  customInstructions: "instructions",
  memory: "instructions",
  manager: "access",
  access: "access",
  privileged: "access",
};

// The parts that hold at least one of `fields`.
export function dirtyParts<F extends string, P extends string>(
  table: Record<F, P>,
  fields: Iterable<F>,
): Set<P> {
  const parts = new Set<P>();
  for (const field of fields) parts.add(table[field]);
  return parts;
}

// The part that shows: `part` when the viewer has it, else the default (the
// first part, or `fallback`) on a desktop. Absent on a phone, and null
// anywhere, is the part list.
export function resolvePart<P extends string>(
  part: P | null | undefined,
  ids: readonly P[],
  isMobile: boolean,
  fallback?: P,
): P | null {
  if (part === null) return null;
  if (part === undefined && isMobile) return null;
  if (part !== undefined && ids.includes(part)) return part;
  return fallback !== undefined && ids.includes(fallback)
    ? fallback
    : (ids[0] ?? null);
}

// The selection that a link to Settings opens: your own part or a section.
export function settingsTargetOf(section: LinkedSettingsSection): Selection {
  return section === "notifications"
    ? { kind: "self", part: "notifications" }
    : { kind: "section", section };
}
