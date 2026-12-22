// Office: rooms, the lobby, office settings, shared memory and what this box lacks.
// Imported through shared/types.ts.

import { en } from "../i18n/en.ts";
import type { RoomPet } from "../pets.ts";
import type { RoomDecor } from "../room-decor.ts";
import type { RoomSkin } from "../room-skins.ts";
import type { AgentBackendType } from "./agents.ts";

// The fixed lobby room has one agent slot and is visible to every member.
export const LOBBY_ROOM_ID = "lobby";
// Stable lobby seat identities; geometry stays in the scene layout.
export const LOBBY_SPOT_IDS = [
  "blue-sofa-left",
  "blue-sofa-right",
  "tripod-armchair",
  "sw-armchair",
  "nw-armchair",
  "chesterfield-left",
  "chesterfield-right",
  "fish-tank",
  "bookshelf",
  "record-player",
] as const;
export const LOBBY_ROOM: RoomWire = {
  id: LOBBY_ROOM_ID,
  type: "lobby",
  name: en["common.lobby"],
  prompt: null,
  canCloseWhenEmpty: false,
};

// isomux-memory - one durable fact line. Persisted as a single raw markdown
// line ("- {text}") under STATE_ROOT/memory/; who wrote it and when is in the
// audit log. See internal-docs/isomux-memory-design.md.
export type MemoryScope = "office" | "room" | "agent" | "member";

export interface MemoryItem {
  scope: MemoryScope;
  scopeId: string | null; // office has none
  text: string; // the self-contained fact
  raw: string; // the exact persisted markdown line
}

// Office-level settings. envFile is a boot-migration marker for old installs;
// new writes use the managed office environment.
export interface OfficeSettings {
  prompt: string | null;
  envFile: string | null;
  name: string | null;
}

// Office settings as PROJECTED to the wire (full_state.office / the all-audience
// office_settings_updated): envFile is owner-only, so it is OMITTED for member
// recipients and never rides the all-audience
// office_settings_updated. Owner full_state carries it; members never see it.
export interface OfficeWire {
  prompt: string | null;
  name: string | null;
  envFile?: string | null;
}

// A room with stable ID, display name, and per-room config.
// Access control lives entirely in `UserRecord.allowedRooms` - the
// create-room handler adds the new roomId to the creator's list and
// to every current owner's list, regardless of the creator's role.
// There is no per-room "private" flag; "private to creator + owners"
// is an emergent behavior of who's been added to which user's
// allowedRooms at creation time. Members other than the creator are
// not auto-added; an owner has to grant them through the Allowed
// Rooms editor.
export type RoomType = "office" | "lobby";

export function ordinaryRooms<T extends { type?: RoomType }>(
  rooms: readonly T[],
): T[] {
  return rooms.filter((room) => room.type !== "lobby");
}

export interface RoomWire {
  type?: RoomType; // absent on older records means office
  id: string; // 8-char hex, stable
  name: string; // display name
  prompt: string | null;
  // Derived from the room type: false only for the lobby. Any other room can
  // close when empty. Never persisted.
  canCloseWhenEmpty: boolean;
  // The pet this room keeps. Optional, and absent means exactly what null
  // means: nobody has chosen, so the room draws DEFAULT_ROOM_PET. Optional
  // rather than required because a room record written before the picker
  // existed has no such key, and because every RoomWire built anywhere would
  // otherwise have to name a field that carries no information when unset.
  // Persisted with the room like `name` and `prompt`, and carried here so every
  // client draws the same animal.
  pet?: RoomPet | null;
  // The look this room is drawn in. Absent means exactly what null means: the
  // office, which is what every room drew before skins existed, so no record
  // written before them has to be rewritten. Only office-type rooms take one -
  // the lobby has its own scene. Persisted with the room like `pet`.
  skin?: RoomSkin | null;
  // The decorations members picked on top of the skin, which is the preset:
  // only the slots somebody picked, so absent (or null) draws the preset
  // exactly as before this field existed. Persisted with the room like `skin`.
  decor?: RoomDecor | null;
  // The folder new agents in this room start in: an absolute or "~"-rooted
  // path, stored as typed. Absent means exactly what null means: no folder, so
  // a new agent starts in "~" as before the setting existed. Persisted with the
  // room like `decor`.
  cwd?: string | null;
}

// Server → Browser messages
// OpenCode's supervisor and office proxy run only on Linux and macOS (see
// server/backends/opencode/runtime.ts).
export type UnavailableEngines = Partial<
  Record<AgentBackendType, "needs_linux">
>;

// Office features this host cannot run. Apps need systemd (server/app-hosting.ts).
// Why agents do not run in their own PID namespace (server/process-isolation.ts).
export type ProcessIsolationReason =
  "needs_linux" | "no_bwrap" | "denied" | "apparmor" | "turned_off";

export type UnavailableFeatures = Partial<Record<"apps", "needs_linux">>;
