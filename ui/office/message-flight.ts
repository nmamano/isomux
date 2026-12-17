// The path of a message between two desks, as the pitch video draws it: an
// envelope rises from the sender, flies an eased arc to the receiver and
// fades in and out at the ends. Coordinates are scene units.

import { DESK_SLOTS } from "../../shared/desks.ts";
import { deskPixelPos } from "./grid.ts";
import { CHARACTER_AT } from "./skins/home/HomeSpot.tsx";
import type { HomeLook } from "./skins/home/look.ts";

export const FLIGHT_MS = 800;
// The arc's highest lift above the straight line, in scene units: the film's
// cap at the scene's width, about half the step between two desks.
export const LIFT_CAP = 70;

export interface ScenePoint {
  x: number;
  y: number;
}

const easeInOut = (k: number) =>
  k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;

// Where the envelope is at progress k (0..1) of a flight from `from` to `to`.
export function flightPoint(
  from: ScenePoint,
  to: ScenePoint,
  k: number,
): { x: number; y: number; opacity: number } {
  const t = Math.min(1, Math.max(0, k));
  const e = easeInOut(t);
  const lift = Math.min(
    LIFT_CAP,
    Math.hypot(to.x - from.x, to.y - from.y) * 0.35,
  );
  return {
    x: from.x + (to.x - from.x) * e,
    y: from.y + (to.y - from.y) * e - Math.sin(Math.PI * e) * lift,
    opacity: Math.min(1, t * 6, (1 - t) * 6),
  };
}

// The front room's anchors: each desk agent's upper body, where DeskUnit
// draws the figure behind the desk, or on its seat under a home look.
export function frontAnchors(
  agents: readonly { id: string; desk: number }[],
  look: HomeLook | null = null,
): Map<string, ScenePoint> {
  // The figure's upper body, from its top-left corner in the desk frame.
  const at = look
    ? { x: CHARACTER_AT[look].left + 28, y: CHARACTER_AT[look].top + 26 }
    : { x: 106, y: 6 };
  const out = new Map<string, ScenePoint>();
  for (const a of agents) {
    const slot = DESK_SLOTS[a.desk];
    if (!slot) continue;
    const { left, top } = deskPixelPos(slot.row, slot.col);
    out.set(a.id, { x: left + at.x, y: top + at.y });
  }
  return out;
}
