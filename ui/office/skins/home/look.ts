import type { RoomSkin } from "../../../../shared/room-skins.ts";

// The home looks: three room skins that turn the room into a home. Each place
// is home furniture instead of a desk (HomeSpot.tsx) and the room around it is
// furnished to match (HomeRoom.tsx).

export const HOME_LOOKS = [
  "den",
  "kitchen",
  "living",
] as const satisfies readonly RoomSkin[];
export type HomeLook = (typeof HOME_LOOKS)[number];

/** The home look a skin draws, or null for a skin with desks. */
export function homeLookOf(skin: RoomSkin): HomeLook | null {
  return (HOME_LOOKS as readonly string[]).includes(skin)
    ? (skin as HomeLook)
    : null;
}

/** The scene palette's overrides for a look: walls and floor. */
export function homeSceneVars(
  look: HomeLook,
  mode: "dark" | "light",
): Record<string, string> {
  const p = PALETTES[look][mode];
  return {
    "--wall-left": p.wallLeft,
    "--wall-right": p.wallRight,
    "--floor-light": p.floorLight,
    "--floor-dark": p.floorDark,
    "--floor-stroke": p.floorStroke,
    "--wall-decor": p.decor,
    "--wall-decor-inner": p.decorInner,
  };
}

// A plank floor has one floor colour: boards do not change shade in a
// checkerboard. Only the tiled kitchen keeps two.
interface Palette {
  wallLeft: string;
  wallRight: string;
  floorLight: string;
  floorDark: string;
  floorStroke: string;
  decor: string;
  decorInner: string;
}

const PALETTES: Record<HomeLook, Record<"dark" | "light", Palette>> = {
  // Warm cream walls over a honey oak floor.
  living: {
    light: {
      wallLeft: "#efe3cf",
      wallRight: "#e6d6bd",
      floorLight: "#c6975f",
      floorDark: "#c6975f",
      floorStroke: "rgba(80,45,10,0.10)",
      decor: "#e9dcc6",
      decorInner: "#f3e9d8",
    },
    dark: {
      wallLeft: "#3a3128",
      wallRight: "#342c24",
      floorLight: "#58412e",
      floorDark: "#58412e",
      floorStroke: "rgba(0,0,0,0.10)",
      decor: "#443a30",
      decorInner: "#3d342b",
    },
  },
  // Sage walls over a cream and terracotta tiled floor.
  kitchen: {
    light: {
      wallLeft: "#d9e3d2",
      wallRight: "#cfdac7",
      floorLight: "#efe6d6",
      floorDark: "#c98b6b",
      floorStroke: "rgba(80,40,20,0.12)",
      decor: "#d2dccb",
      decorInner: "#e3ebdd",
    },
    dark: {
      wallLeft: "#2e3a31",
      wallRight: "#29342c",
      floorLight: "#4a443c",
      floorDark: "#5a3b2e",
      floorStroke: "rgba(0,0,0,0.15)",
      decor: "#38453b",
      decorInner: "#323e35",
    },
  },
  // Deep green-blue walls over a dark walnut floor.
  den: {
    light: {
      wallLeft: "#c9d6d4",
      wallRight: "#bccbc9",
      floorLight: "#876045",
      floorDark: "#876045",
      floorStroke: "rgba(40,20,5,0.12)",
      decor: "#c2d0ce",
      decorInner: "#d3dfdd",
    },
    dark: {
      wallLeft: "#233236",
      wallRight: "#1f2d31",
      floorLight: "#3c2b21",
      floorDark: "#3c2b21",
      floorStroke: "rgba(0,0,0,0.12)",
      decor: "#2c3c40",
      decorInner: "#273639",
    },
  },
};
