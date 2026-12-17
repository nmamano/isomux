import {
  DEFAULT_ROOM_SKIN,
  effectiveRoomSkin,
  type RoomSkin,
} from "../../../shared/room-skins.ts";
import {
  storedRoomDecor,
  type ResolvedRoomDecor,
} from "../../../shared/room-decor.ts";
import { ordinaryRooms, type RoomWire } from "../../../shared/types.ts";
import { useAppState, useTheme } from "../../store.tsx";
import { roomPaletteIndex } from "../grid.ts";
import { getThemeById } from "../../themes.ts";
import { hospitalColors } from "./hospital/palette.ts";
import { isRoomTint, tintSceneVars } from "./tint.ts";
import { homeLookOf, homeSceneVars, type HomeLook } from "./home/look.ts";
import { FirstAidCabinet, HospitalProps, Wainscot } from "./hospital/props.tsx";
import {
  FramedLandscape,
  MedicalChart,
  WindowCurtains,
} from "./hospital/decorations.tsx";

// A room skin is a PRESET: a value for every decor slot in
// shared/room-decor.ts. A room draws its preset's value for each slot, replaced
// by whatever its members picked (room.decor). The scene draws itself the same
// way under every preset - eight desks in the same eight places, with the same
// characters and status lights - and only the decorations change.
//
// Adding a preset is: one entry in ROOM_PRESETS, one id in
// shared/room-skins.ts, its name in the four languages, and its tile drawing in
// ui/components/RoomDecorPicker.tsx. The home looks (home/) also replace the
// desks with furniture, which the scene draws from the skin itself.

/** The two room-dependent defaults: the sill alternates between the trailing
 *  plant and the blossom jar from room to room, and hospital rooms alternate
 *  their picture. Both keep the alternation every room had before the menu. */
interface PresetContext {
  blossom: boolean;
  hospitalIndex: number;
}

const HOME_PRESET = (ctx: PresetContext): ResolvedRoomDecor => ({
  walls: "office",
  curtains: "none",
  sill: ctx.blossom ? "blossom" : "trailing",
  wallArt: "neon",
  trim: "none",
  cabinet: "none",
  floorPlant: "plant",
  ward: "none",
  pet: "shown",
});

export const ROOM_PRESETS: Record<
  RoomSkin,
  (ctx: PresetContext) => ResolvedRoomDecor
> = {
  // The room every office has drawn since before skins existed.
  office: (ctx) => ({
    walls: "office",
    curtains: "none",
    sill: ctx.blossom ? "blossom" : "trailing",
    wallArt: "neon",
    trim: "none",
    cabinet: "none",
    floorPlant: "plant",
    ward: "none",
    pet: "shown",
  }),
  hospital: (ctx) => ({
    walls: "clinic",
    curtains: "tied",
    sill: ctx.blossom ? "blossom" : "trailing",
    wallArt: ctx.hospitalIndex % 2 === 1 ? "chart" : "landscape",
    trim: "rail",
    cabinet: "first-aid",
    floorPlant: "plant",
    ward: "beds",
    pet: "none",
  }),
  // The home looks draw their furniture from the skin itself (home/), so
  // their decor is the office's: the room's own palette, the neon, the plant.
  // The kitchen counter reaches the plant's corner, so the kitchen has none.
  den: HOME_PRESET,
  kitchen: (ctx) => ({ ...HOME_PRESET(ctx), floorPlant: "none" }),
  living: HOME_PRESET,
};

function presetContext(roomId: string, rooms: RoomWire[]): PresetContext {
  return {
    blossom:
      roomPaletteIndex(
        ordinaryRooms(rooms).findIndex((r) => r.id === roomId),
        2,
      ) === 0,
    hospitalIndex: rooms
      .filter((r) => r.type !== "lobby" && r.skin === "hospital")
      .findIndex((r) => r.id === roomId),
  };
}

/** What the preset alone draws in this room, before any choice. The room is
 *  counted with `skin`, not with whatever it stores: the settings pane asks
 *  for a preset the room does not have yet, and the hospital picture rotates
 *  by the room's place among hospital rooms - which picking Hospital changes. */
export function presetDecor(
  skin: RoomSkin,
  roomId: string,
  rooms: RoomWire[],
): ResolvedRoomDecor {
  const withSkin = rooms.map((r) => (r.id === roomId ? { ...r, skin } : r));
  return ROOM_PRESETS[skin](presetContext(roomId, withSkin));
}

/** What a room draws: its preset, with its members' choices on top. */
export function resolveRoomDecor(
  room: RoomWire,
  rooms: RoomWire[],
): ResolvedRoomDecor {
  return {
    ...presetDecor(effectiveRoomSkin(room), room.id, rooms),
    ...storedRoomDecor(room.decor),
  };
}

/** The decor the scene is being drawn in right now. The lobby has its own
 *  scene and takes no decor, so it answers with the office preset. */
export function useCurrentRoomDecor(): ResolvedRoomDecor {
  const { currentRoomId, rooms, lobbyOpen } = useAppState();
  const room = rooms.find((r) => r.id === currentRoomId);
  if (lobbyOpen || !room || room.type === "lobby") {
    return ROOM_PRESETS[DEFAULT_ROOM_SKIN]({
      blossom: false,
      hospitalIndex: -1,
    });
  }
  return resolveRoomDecor(room, rooms);
}

/** The skin the scene is being drawn in right now; the lobby draws the
 *  office. */
export function useCurrentRoomSkin(): RoomSkin {
  const { currentRoomId, rooms, lobbyOpen } = useAppState();
  const room = rooms.find((r) => r.id === currentRoomId);
  if (lobbyOpen || !room || room.type === "lobby") return DEFAULT_ROOM_SKIN;
  return effectiveRoomSkin(room);
}

/** The home look the scene is drawn in right now, or null for desks. */
export function useCurrentHomeLook(): HomeLook | null {
  return homeLookOf(useCurrentRoomSkin());
}

/** The scene palette's variable overrides for a `walls` choice. The office
 *  palette is the theme's own, so it overrides nothing; under a home look the
 *  theme choice is the look's own walls and floor. A tint wins over both. */
export function sceneVarsFor(
  walls: ResolvedRoomDecor["walls"],
  themeId: string,
  look: HomeLook | null = null,
  mode: "dark" | "light" = "dark",
): Record<string, string> {
  if (isRoomTint(walls)) return tintSceneVars(walls, themeId);
  if (!look) return {};
  const bases = homeSceneVars(look, mode);
  // A var() inside a custom property resolves where it is declared, so the
  // faces the theme builds from these bases (slab sides, wall caps and ends)
  // are declared again here, to mix against the look's colours.
  const out = { ...bases };
  for (const [name, value] of Object.entries(getThemeById(themeId).vars)) {
    if (
      !(name in bases) &&
      Object.keys(bases).some((base) => value.includes(`var(${base})`))
    )
      out[name] = value;
  }
  return out;
}

/** The scene container's variable overrides for the current room. Spread into
 *  its style: everything drawn inside inherits them, and nothing outside the
 *  scene - the tab bar, the HUD, the panels - is touched. */
export function useRoomSkinVars(): Record<string, string> {
  const { walls } = useCurrentRoomDecor();
  const { theme, mode } = useTheme();
  const look = useCurrentHomeLook();
  return sceneVarsFor(walls, theme, look, mode);
}

/** The wall pieces a room's decor hangs, in scene coordinates. Mounted last
 *  inside the Walls svg; the settings tiles draw them small. */
export function DecorWallPieces({
  decor,
}: {
  decor: Pick<ResolvedRoomDecor, "trim" | "cabinet" | "curtains" | "wallArt">;
}) {
  const { mode } = useTheme();
  const c = hospitalColors(mode);
  return (
    <>
      {decor.trim === "rail" && (
        <>
          <Wainscot side="left" c={c} />
          <Wainscot side="right" c={c} />
        </>
      )}
      {decor.cabinet === "first-aid" && <FirstAidCabinet c={c} />}
      {decor.curtains === "tied" && <WindowCurtains />}
      {decor.wallArt === "landscape" && <FramedLandscape />}
      {decor.wallArt === "chart" && <MedicalChart />}
    </>
  );
}

export function DecorWalls() {
  const decor = useCurrentRoomDecor();
  const empty =
    decor.trim === "none" &&
    decor.cabinet === "none" &&
    decor.curtains === "none" &&
    decor.wallArt !== "landscape" &&
    decor.wallArt !== "chart";
  if (empty) return null;
  return (
    <g aria-hidden="true" data-skin-layer="decor-walls">
      <DecorWallPieces decor={decor} />
    </g>
  );
}

/** Takes the choice as a prop rather than reading it: this one is mounted
 *  inside the memoized props scene, whose whole point is not to re-reconcile
 *  the prop svg on every action, and a whole-state subscription in here would
 *  undo that. */
export function DecorProps({ ward }: { ward: ResolvedRoomDecor["ward"] }) {
  return ward === "beds" ? <HospitalProps /> : null;
}
