// The server renders this file (server/agent-avatar.ts), so it imports react,
// shared/ and the ui files the server also renders only, and touches no
// browser global at module scope.
import { useId } from "react";
import { SceneBackgroundMark } from "../components/BackgroundMark.tsx";
import type { AgentState, AgentOutfit } from "../../shared/types.ts";

import { animalOf, costumeOf } from "../../shared/outfit-options.ts";
import {
  COSTUME_COLORS,
  COSTUME_GLOVES,
  COSTUME_LEGS,
  CostumeBody,
  CostumeHead,
  TORSO_SEATED,
  TORSO_STANDING,
} from "./Costume.tsx";
import {
  AnimalHead,
  ANIMAL_PAW,
  DARK_EYE_FUR,
  animalFace,
} from "./AnimalHead.tsx";

export const CHARACTER_GEOMETRY = { width: 52, height: 68, feetY: 62 } as const;

// How much LIGHT a face gains from its monitor where that light is strongest,
// per channel. Cool rather than white, because that is what a screen throws.
//
// It is an ADDITION to the skin, not a colour the skin is mixed towards, and
// that distinction is the whole of this constant. Mixing pulls every face
// towards one pale blue, so how much a face moves depends on how far it
// already was: measured at 1x on 2026-09-16, the palest skin the picker
// offers moved 22/255 and the darkest 89/255 - the same cue invisible on one
// agent and washing the face flat on another. Adding gives every face the
// same gain whatever it started at, which is what "the same light falls on
// everyone" means.
const FACE_LIGHT = [16, 25, 38] as const;

function channels(hex: string): [number, number, number] | null {
  const short = hex.trim().replace(/^#/, "");
  const full = short.length === 3 ? short.replace(/./g, (c) => c + c) : short;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) return null;
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16)) as [
    number,
    number,
    number,
  ];
}

/** The colour a face takes where the screen light is strongest: its own skin
 *  plus FACE_LIGHT, clamped at white. A channel already at white cannot gain
 *  any more, which is why a very pale face lights mostly in green and blue and
 *  so reads as cooling rather than as brightening.
 *
 *  A colour this cannot read is returned untouched, so a hand-edited outfit
 *  loses the cue rather than getting a wrong colour painted over its face. */
export function faceLitColor(skin: string): string {
  const base = channels(skin);
  if (!base) return skin;
  return `#${base
    .map((v, i) =>
      Math.min(255, v + FACE_LIGHT[i])
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

/** Where an agent sleeps when no desk stands in front of it: a home seat, or
 *  the bare floor of a picture with no room around it. */
export type SleepSeat = "sofa" | "armchair" | "chair" | "floor";

export function visualState(
  state: AgentState,
): "working" | "waiting_for_response" | "error" | "idle" {
  switch (state) {
    case "thinking":
    case "tool_executing":
      return "working";
    case "waiting_for_response":
      return "waiting_for_response";
    case "error":
      return "error";
    default:
      return "idle";
  }
}

/** Hair paths use the head center so both poses share the same silhouette. */
function Hair({
  style,
  color,
  headCx,
  headCy,
}: {
  style: AgentOutfit["hairStyle"];
  color: string;
  headCx: number;
  headCy: number;
}) {
  if (style === "bald") return null;
  const cap =
    "M-10 0 Q-12 -10 -3 -11 Q7 -14 10 -5 L10 0 L8 -3 Q4 -3 2 -7 Q-2 -2 -8 -3 Z";
  let shape: React.ReactNode;
  switch (style) {
    case "long":
      shape = (
        <>
          <path d="M-11 7 L-11 -4 Q-11 -12 0 -12 Q11 -12 11 -4 L12 10 Q9 12 7 9 L7 -4 Q1 -3 -2 -8 Q-4 -4 -8 -3 L-7 9 Q-10 12 -12 9 Z" />
          <path
            d="M-9 -1 L-9 8 M9 -1 L10 8"
            fill="none"
            stroke="white"
            strokeOpacity=".12"
          />
        </>
      );
      break;
    case "ponytail":
      shape = (
        <>
          <path d="M8 -6 Q16 -10 16 -1 Q16 7 11 10 Q13 4 10 1 L8 -3 Z" />
          <path
            d="M13 -4 Q15 1 12 6"
            fill="none"
            stroke="white"
            strokeOpacity=".12"
          />
          <path d={cap} />
          <path d="M10 -5 L11 -2" stroke="#da7796" strokeWidth="2" />
        </>
      );
      break;
    case "bun":
      shape = (
        <>
          <ellipse cy="-12" rx="5" ry="4.5" />
          <path
            d="M-3 -14 Q1 -17 3 -12"
            fill="none"
            stroke="white"
            strokeOpacity=".16"
          />
          <path d={cap} />
        </>
      );
      break;
    case "pigtails":
      shape = (
        <>
          <path d="M-8 -5 Q-16 -7 -15 1 Q-15 6 -11 8 L-10 1 Z M8 -5 Q16 -7 15 1 Q15 6 11 8 L10 1 Z" />
          <path d={cap} />
          <path
            d="M-12 -3 L-10 -2 M10 -2 L12 -3"
            stroke="#da7796"
            strokeWidth="2"
          />
        </>
      );
      break;
    case "curly":
      shape = (
        <>
          <path d="M-10 1 Q-15 0 -12 -5 Q-14 -10 -8 -11 Q-7 -15 -2 -12 Q2 -16 6 -12 Q12 -13 12 -7 Q16 -3 11 1 Q8 3 7 -2 Q4 1 1 -3 Q-3 0 -5 -3 Q-8 3 -10 1 Z" />
          <path
            d="M-9 -8 Q-6 -11 -4 -8 M0 -9 Q3 -12 5 -8 M8 -6 Q11 -6 10 -3"
            fill="none"
            stroke="white"
            strokeOpacity=".15"
          />
        </>
      );
      break;
    default:
      shape = <path d={cap} />;
  }
  return (
    <g
      transform={`translate(${headCx} ${headCy})`}
      fill={color}
      strokeLinecap="round"
      strokeWidth=".8"
    >
      {shape}
      {style !== "curly" && (
        <path
          d="M-7 -7 Q-3 -11 2 -9"
          fill="none"
          stroke="white"
          strokeOpacity=".13"
        />
      )}
    </g>
  );
}

function Hat({
  type,
  color,
  headCx,
  headCy,
}: {
  type: AgentOutfit["hat"];
  color: string;
  headCx: number;
  headCy: number;
}) {
  let shape: React.ReactNode;
  switch (type) {
    case "cap":
      shape = (
        <>
          <path d="M-11 -5 Q-12 -15 0 -15 Q11 -15 11 -5 Z" fill={color} />
          <path
            d="M0 -14 Q4 -11 3 -6"
            fill="none"
            stroke="white"
            strokeOpacity=".22"
          />
          <path
            d="M-11 -6 Q0 -7 11 -6 L13 -4 Q4 -1 -14 -3 Q-17 -4 -14 -5 Z"
            fill={color}
          />
          <path
            d="M-14 -4 Q0 -2 12 -4"
            fill="none"
            stroke="black"
            strokeOpacity=".22"
            strokeWidth="1.5"
          />
        </>
      );
      break;
    case "beanie":
      shape = (
        <>
          <path d="M-11 -6 Q-12 -17 0 -17 Q12 -17 11 -6 Z" fill={color} />
          <path
            d="M-5 -14 L-6 -8 M0 -15 V-8 M5 -14 L6 -8"
            stroke="white"
            strokeOpacity=".16"
          />
          <path d="M-11 -8 Q0 -6 11 -8 V-3 Q0 -1 -11 -3 Z" fill={color} />
          <path
            d="M-11 -8 Q0 -6 11 -8 M-10 -3 Q0 -1 10 -3"
            fill="none"
            stroke="black"
            strokeOpacity=".18"
          />
        </>
      );
      break;
    case "bow":
      shape = (
        <g transform="translate(3 -11) rotate(12)">
          <path
            d="M0 0 Q-7 -6 -7 -3 L-7 3 Q-6 5 0 1 Q7 5 7 3 V-3 Q6 -5 0 0 Z"
            fill="#df7596"
          />
          <path d="M-5 -1 L0 1 L5 -1" fill="none" stroke="#a8466e" />
          <rect x="-1.5" y="-1.5" width="3" height="4" rx="1" fill="#b94f79" />
        </g>
      );
      break;
    case "headband":
      shape = (
        <>
          <path
            d="M-10 -1 Q-11 -11 0 -11 Q11 -11 10 -1"
            stroke="#cf743e"
            strokeWidth="2.5"
            fill="none"
          />
          <path
            d="M-8 -6 Q-6 -10 0 -10 Q5 -10 8 -6"
            stroke="#ffc68b"
            strokeWidth=".8"
            fill="none"
          />
        </>
      );
      break;
    default:
      return null;
  }
  return (
    <g
      transform={`translate(${headCx} ${headCy})`}
      strokeWidth=".8"
      strokeLinejoin="round"
      strokeLinecap="round"
    >
      {shape}
    </g>
  );
}

function Beard({
  type,
  color,
  headCx,
  headCy,
}: {
  type: AgentOutfit["beard"];
  color: string;
  headCx: number;
  headCy: number;
}) {
  let shape: React.ReactNode;
  switch (type) {
    case "stubble":
      shape = (
        <>
          <path
            d="M-8 4 Q-6 10 0 10 Q6 10 8 4 L5 5 Q0 9 -5 5 Z"
            opacity=".22"
          />
          <g opacity=".65">
            {[
              [-6, 5],
              [-4, 7],
              [-2, 8],
              [0, 8.5],
              [2, 8],
              [4, 7],
              [6, 5],
            ].map(([x, y]) => (
              <path
                key={x}
                d={`M${x} ${y} v.6`}
                stroke={color}
                strokeWidth=".7"
              />
            ))}
          </g>
        </>
      );
      break;
    case "full":
      shape = (
        <>
          <path d="M-9 2 L-7 4 Q-4 4 -3 6 Q0 8 3 6 Q4 4 7 4 L9 2 Q9 10 4 12 Q0 15 -4 12 Q-9 10 -9 2 Z" />
          <path
            d="M-5 8 Q0 13 5 8"
            fill="none"
            stroke="white"
            strokeOpacity=".13"
            strokeWidth=".8"
          />
        </>
      );
      break;
    case "goatee":
      shape = (
        <>
          <path d="M-3.5 6 Q0 8 3.5 6 L3 11 Q0 14 -3 11 Z" />
          <path
            d="M-1.5 10 Q0 12 1.5 10"
            fill="none"
            stroke="white"
            strokeOpacity=".15"
            strokeWidth=".7"
          />
        </>
      );
      break;
    case "mustache":
      shape = (
        <path d="M0 5 Q-2 3 -4 5 Q-5 6 -7 6 Q-6 9 -2 7 L0 6 L2 7 Q6 9 7 6 Q5 6 4 5 Q2 3 0 5 Z" />
      );
      break;
    default:
      return null;
  }
  return (
    <g
      transform={`translate(${headCx} ${headCy})`}
      fill={color}
      strokeLinecap="round"
    >
      {shape}
    </g>
  );
}

function Accessory({
  type,
  headCx,
  headCy,
}: {
  type: AgentOutfit["accessory"];
  headCx: number;
  headCy: number;
}) {
  let shape: React.ReactNode;
  switch (type) {
    case "glasses":
      shape = (
        <g fill="none" stroke="#40505d" strokeWidth="1">
          <rect x="-8.5" y="-2" width="7" height="6" rx="2.3" />
          <rect x="1.5" y="-2" width="7" height="6" rx="2.3" />
          <path d="M-1.5 0 Q0 -1 1.5 0 M-10 -1 L-8.5 0 M8.5 0 L10 -1" />
          <path
            d="M-7 -1 H-5 M3 -1 H5"
            stroke="white"
            strokeOpacity=".5"
            strokeWidth=".7"
          />
        </g>
      );
      break;
    case "headphones":
      shape = (
        <>
          <path
            d="M-12 0 V-4 Q-12 -14 0 -14 Q12 -14 12 -4 V0"
            fill="none"
            stroke="#35404d"
            strokeWidth="3"
          />
          <path
            d="M-10 -8 Q0 -17 10 -8"
            fill="none"
            stroke="#84909c"
            strokeWidth=".8"
          />
          <rect x="-14" y="-4" width="5" height="9" rx="2" fill="#35404d" />
          <rect x="9" y="-4" width="5" height="9" rx="2" fill="#35404d" />
          <path d="M-12 -2 V2 M12 -2 V2" stroke="#778390" strokeWidth="1.5" />
        </>
      );
      break;
    case "bow_tie":
      shape = (
        <g transform="translate(0 13)">
          <path
            d="M-1 0 L-5 -2.5 Q-6 -2 -5 3 L-1 1 M1 0 L5 -2.5 Q6 -2 5 3 L1 1"
            fill="#ce637c"
          />
          <path
            d="M-4 0 L0 1 L4 0"
            fill="none"
            stroke="#9c3f5e"
            strokeWidth=".7"
          />
          <rect x="-1.2" y="-1" width="2.4" height="3" rx=".8" fill="#9c3f5e" />
        </g>
      );
      break;
    case "tie":
      shape = (
        <>
          <path d="M-1.2 14 L-2.5 22 L0 24 L2.5 22 L1.2 14 Z" fill="#33465c" />
          <path d="M0 15 L1 22" stroke="#73879c" strokeWidth=".7" />
          <path d="M-2 11 H2 L1.2 14 H-1.2 Z" fill="#26384b" />
        </>
      );
      break;
    case "earrings":
      shape = (
        <g stroke="#be9036" fill="none" strokeWidth="1.2">
          <ellipse cx="-10" cy="6" rx="1.6" ry="2.1" />
          <ellipse cx="10" cy="6" rx="1.6" ry="2.1" />
          <path d="M-11 5 V6 M9 5 V6" stroke="#ffe3a0" strokeWidth=".8" />
        </g>
      );
      break;
    default:
      return null;
  }
  return (
    <g
      transform={`translate(${headCx} ${headCy})`}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {shape}
    </g>
  );
}

// The motion of the figure, as one stylesheet (ui/styles.ts holds it). The
// drawing holds no motion of its own: without these rules, and with reduced
// motion, every pose is a still picture that says its state.
//
// Only transform and opacity move. Each figure sets --fig-d (its own start)
// and --fig-k (its own pace) on its svg, so no two figures move in step.
//
// The budget: a browser spends time in every frame on each moving part inside
// an svg, also while that part rests between two moves, so a pose has at most
// two of them (three for a waiting agent at a desk, whose chair must stay
// still). What moves the whole figure (the breath, the rise of a wave, the
// shudder of an error) is on the svg element, which the browser can move
// without a repaint.
//
// The lengths are in the figure's own units (its view box), which is what px
// means inside an svg.
export const FIGURE_CSS = `
  .fig { transform-box: fill-box; transform-origin: 50% 100%; }
  /* The whole figure, by state. The last animation is a short settle into the
     new pose; its keyframes have one name per state, so a change of state
     starts it again. The breath is under 2% of the height, so a few steps look
     the same as a smooth move. */
  .fig-in-idle { animation: fig-breathe calc(4.8s * var(--fig-k, 1)) steps(5, end) var(--fig-d, 0s) infinite, fig-in-idle 0.32s ease-out; }
  .fig-in-working { animation: fig-in-working 0.32s ease-out; }
  .fig-in-waiting { animation: fig-perk calc(4.4s * var(--fig-k, 1)) ease-in-out var(--fig-d, 0s) infinite, fig-in-waiting 0.32s ease-out; }
  .fig-in-waiting.fig-at-desk { animation: fig-in-waiting 0.32s ease-out; }
  .fig-in-error { animation: fig-shudder calc(3.6s * var(--fig-k, 1)) linear var(--fig-d, 0s) infinite, fig-in-error 0.32s ease-out; }
  @keyframes fig-in-idle { from { transform: translateY(1.5px) scale(0.95); } }
  @keyframes fig-in-working { from { transform: translateY(1.5px) scale(0.95); } }
  @keyframes fig-in-waiting { from { transform: translateY(1.5px) scale(0.95); } }
  @keyframes fig-in-error { from { transform: translateY(1.5px) scale(0.95); } }
  @keyframes fig-breathe { 0%,100% { transform: scaleY(1); } 50% { transform: scaleY(1.018); } }
  @keyframes fig-perk { 0%,40%,100% { transform: translateY(0); } 12% { transform: translateY(-4%); } 26% { transform: translateY(-1%); } }
  @keyframes fig-shudder { 0%,17%,100% { transform: translateX(0); } 2%,8% { transform: translateX(-3%); } 5%,11% { transform: translateX(3%); } 14% { transform: translateX(-1.4%); } }

  /* The parts. */
  .fig .fig-z { opacity: 0.9; animation: fig-z calc(4.8s * var(--fig-k, 1)) ease-in-out var(--fig-d, 0s) infinite; }
  .fig .fig-blink { animation: fig-blink calc(5.6s * var(--fig-k, 1)) linear var(--fig-d, 0s) infinite; }
  .fig .fig-tap { animation: fig-tap calc(0.5s * var(--fig-k, 1)) steps(1, end) var(--fig-d, 0s) infinite; }
  .fig .fig-rise { animation: fig-rise calc(4.4s * var(--fig-k, 1)) ease-in-out var(--fig-d, 0s) infinite; }
  .fig .fig-wave { animation: fig-wave calc(4.4s * var(--fig-k, 1)) ease-in-out var(--fig-d, 0s) infinite; }
  .fig .fig-alert { animation: fig-alert calc(3.6s * var(--fig-k, 1)) ease-in-out var(--fig-d, 0s) infinite; }
  .fig-steam { animation: fig-steam calc(3.4s * var(--fig-k, 1)) linear var(--fig-d, 0s) infinite; }
  .fig .fig-sweat { animation: fig-sweat 2.2s linear var(--fig-d, 0s) infinite; }
  @keyframes fig-z { 0%,100% { opacity: 0.45; transform: translate(-0.6px, 1.2px); } 50% { opacity: 1; transform: translate(0.8px, -1.6px); } }
  @keyframes fig-blink { 0%,94%,100% { transform: scaleY(1); } 97% { transform: scaleY(0.1); } }
  @keyframes fig-tap { 0% { transform: rotate(-9deg); } 50% { transform: rotate(9deg); } }
  @keyframes fig-rise { 0%,40%,100% { transform: translateY(0); } 12% { transform: translateY(-2.6px); } 26% { transform: translateY(-0.7px); } }
  @keyframes fig-wave { 0%,40%,100% { transform: rotate(0deg); } 7%,23% { transform: rotate(-15deg); } 15%,31% { transform: rotate(13deg); } }
  @keyframes fig-alert { 0%,22%,100% { transform: scale(1); } 9% { transform: scale(1.16); } }
  @keyframes fig-steam { 0% { transform: translateY(2px); opacity: 0; } 30% { transform: translate(0.7px, -0.4px); opacity: 1; } 60% { transform: translate(-0.7px, -2.4px); opacity: 0.7; } 100% { transform: translate(0.4px, -5px); opacity: 0; } }
  @keyframes fig-sweat { 0% { opacity: 0; transform: translateY(-1px); } 14%,62% { opacity: 1; } 86%,100% { opacity: 0; transform: translateY(7px); } }

  /* The zZ is pale for a dark wall; on a light one it is dark. */
  [data-theme-mode="light"] .fig .fig-z-ink { stroke: #5a6fa6; }
  [data-theme-mode="light"] .fig .fig-z-edge { stroke: #fff; stroke-opacity: 0.85; }
  @media (prefers-reduced-motion: reduce) {
    .fig, .fig *, .fig-steam { animation: none !important; }
  }
`;

const INK = "#2e2a33";
const BLUSH = "#ff5f73";

type Pt = readonly [number, number];

/** A group that the stylesheet turns or scales about (x, y). The motion class
 *  sits on a group whose own origin is that point, so it needs no
 *  transform-origin, and with no stylesheet the drawing stands as drawn. */
function Pivot({
  x,
  y,
  className,
  children,
}: {
  x: number;
  y: number;
  className?: string;
  children: React.ReactNode;
}) {
  if (!className) return <>{children}</>;
  return (
    <g transform={`translate(${x} ${y})`}>
      <g className={className}>
        <g transform={`translate(${-x} ${-y})`}>{children}</g>
      </g>
    </g>
  );
}

/** One arm, joined at the shoulder: the upper arm in the sleeve's colour, the
 *  forearm bare (or sleeved, for a uniform), and the hand. The forearm and the
 *  hand turn together about the elbow. A soft dark edge under each part keeps
 *  an arm readable over a torso of the same colour. */
function Arm({
  s,
  e,
  h,
  sleeve,
  skin,
  hand,
  long,
  motion,
  open = false,
  attrs,
}: {
  s: Pt;
  e: Pt;
  h: Pt;
  sleeve: string;
  skin: string;
  /** The hand's colour: the skin, a paw or a glove. Null: no hand, for a
   *  hand that moves on its own. */
  hand: string | null;
  long: boolean;
  motion?: string;
  /** An open hand, a little larger, for a wave. */
  open?: boolean;
  attrs?: Record<string, string>;
}) {
  const upper = `M${s[0]} ${s[1]} L${e[0]} ${e[1]}`;
  const lower = `M${e[0]} ${e[1]} L${h[0]} ${h[1]}`;
  const r = 2.4;
  // An open hand is a mitten along the forearm, its thumb on the side of the
  // body.
  const len = Math.hypot(h[0] - e[0], h[1] - e[1]) || 1;
  const ux = (h[0] - e[0]) / len;
  const uy = (h[1] - e[1]) / len;
  const turn = (Math.atan2(uy, ux) * 180) / Math.PI;
  const side = h[0] > 26 ? 1 : -1;
  return (
    <g strokeLinecap="round" fill="none" {...attrs}>
      <path d={upper} stroke="#000" strokeOpacity=".16" strokeWidth="5.8" />
      <path d={upper} stroke={sleeve} strokeWidth="4.8" />
      <Pivot x={e[0]} y={e[1]} className={motion}>
        <path d={lower} stroke="#000" strokeOpacity=".16" strokeWidth="4.8" />
        <path
          d={lower}
          stroke={long ? sleeve : skin}
          strokeWidth={long ? 4.4 : 3.8}
        />
        {hand === null ? null : open ? (
          <>
            <circle
              cx={h[0] - ux * 0.9 + uy * side * 2.9}
              cy={h[1] - uy * 0.9 - ux * side * 2.9}
              r={1.35}
              fill={hand}
              stroke="#000"
              strokeOpacity=".12"
              strokeWidth=".5"
            />
            <rect
              x={h[0] - 2.9}
              y={h[1] - 3}
              width={7.2}
              height={6}
              rx={3}
              transform={`rotate(${turn.toFixed(1)} ${h[0]} ${h[1]})`}
              fill={hand}
              stroke="#000"
              strokeOpacity=".12"
              strokeWidth=".5"
            />
          </>
        ) : (
          <rect
            x={h[0] - r}
            y={h[1] - r}
            width={r * 2}
            height={r * 2}
            rx={r}
            fill={hand}
            stroke="#000"
            strokeOpacity=".12"
            strokeWidth=".5"
          />
        )}
      </Pivot>
    </g>
  );
}

/** Standing legs with shoes; the soles stand on CHARACTER_GEOMETRY.feetY. */
function Legs({ legs, shoes }: { legs: string; shoes: string }) {
  const y = CHARACTER_GEOMETRY.feetY;
  return (
    <g>
      {/* Where the shoes touch the ground. */}
      <ellipse
        cx={26}
        cy={y + 0.6}
        rx={11.5}
        ry={2.6}
        fill="#000"
        opacity=".1"
      />
      <ellipse
        cx={26}
        cy={y + 0.6}
        rx={8.6}
        ry={1.8}
        fill="#000"
        opacity=".14"
      />
      <rect x={18.4} y={50} width={15.2} height={5} rx={1.6} fill={legs} />
      <rect
        x={18.4}
        y={51}
        width={6.3}
        height={y - 52.4}
        rx={1.4}
        fill={legs}
      />
      <rect
        x={27.3}
        y={51}
        width={6.3}
        height={y - 52.4}
        rx={1.4}
        fill={legs}
      />
      <path d="M26 53.4 V60" stroke="#000" strokeOpacity=".22" />
      <path
        d={`M17.2 ${y + 0.4} Q16.8 ${y - 3.4} 21.4 ${y - 3.4} Q25.3 ${y - 3.4} 25.1 ${y + 0.4} Z M26.9 ${y + 0.4} Q26.7 ${y - 3.4} 30.6 ${y - 3.4} Q35.2 ${y - 3.4} 34.8 ${y + 0.4} Z`}
        fill={shoes}
      />
      <path
        d={`M18.6 ${y - 2.2} Q20 ${y - 2.9} 21.6 ${y - 2.7} M28.4 ${y - 2.7} Q30 ${y - 2.9} 31.4 ${y - 2.2}`}
        fill="none"
        stroke="white"
        strokeOpacity=".2"
        strokeWidth=".7"
        strokeLinecap="round"
      />
    </g>
  );
}

/** The lower legs of a sitting figure: the feet come out from under the
 *  body. A desk hides them; a home seat and the back room do not. */
function SeatedLegs({ legs, shoes }: { legs: string; shoes: string }) {
  return (
    <g>
      <ellipse cx={26} cy={64.6} rx={11} ry={2.3} fill="#000" opacity=".12" />
      <rect x={18.2} y={54} width={6.4} height={8.4} rx={1.4} fill={legs} />
      <rect x={27.4} y={54} width={6.4} height={8.4} rx={1.4} fill={legs} />
      <path
        d="M17 64.6 Q16.6 60.8 21.2 60.8 Q25.2 60.8 25 64.6 Z M27 64.6 Q26.8 60.8 30.8 60.8 Q35.4 60.8 35 64.6 Z"
        fill={shoes}
      />
    </g>
  );
}

/** The soft shade and the lit shoulder every torso has, uniform or not. */
function TorsoShading({ seated }: { seated: boolean }) {
  return seated ? (
    <>
      <path
        d="M32.6 44.6 Q37.8 47.4 37 58.6 Q33.6 59.6 30.4 60 Q33.4 52 31.4 44.2 Z"
        fill="#000"
        opacity=".12"
      />
      <path
        d="M17.6 48.6 Q18.6 46.2 20.8 45.4"
        fill="none"
        stroke="white"
        strokeOpacity=".3"
        strokeLinecap="round"
      />
    </>
  ) : (
    <>
      <path
        d="M30.4 36.4 Q35.6 36.4 35.6 42 L34.9 51.6 Q34.8 53 33.4 53 H29.4 Q32.2 45 30.4 36.4 Z"
        fill="#000"
        opacity=".12"
      />
      <path
        d="M18.2 40.4 Q18.8 38.2 21 37.8"
        fill="none"
        stroke="white"
        strokeOpacity=".3"
        strokeLinecap="round"
      />
    </>
  );
}

/** The office chair of an agent at a desk, behind the figure. */
function Chair({ top }: { top: number }) {
  return (
    <g data-chair="">
      <rect
        x={11.6}
        y={top}
        width={28.8}
        height={64 - top}
        rx={6}
        fill="#262c3f"
      />
      <rect
        x={13.2}
        y={top + 1.4}
        width={25.6}
        height={61 - top}
        rx={4.8}
        fill="#394160"
      />
      <path
        d={`M16 ${top + 3.6} Q26 ${top + 1.6} 36 ${top + 3.6}`}
        fill="none"
        stroke="white"
        strokeOpacity=".14"
        strokeLinecap="round"
      />
    </g>
  );
}

type Mood =
  /** Eyes open, a small smile: the portrait and a chat between turns. */
  | "awake"
  /** Wide eyes and an open smile: waiting for the member. */
  | "happy"
  /** Eyes on the screen, mouth set: mid-turn. */
  | "focus"
  /** The same under a long stretch of work: worried brows, a tight mouth. */
  | "strain"
  /** Eyes down at a phone or a laptop. */
  | "down"
  | "asleep"
  /** The same with the head back and the mouth open. */
  | "snore"
  | "error";

/** The brows, drawn under the hair and the hat, which may cover them. */
function Brows({ mood }: { mood: Mood }) {
  let d: string;
  switch (mood) {
    case "happy":
      d = "M-5.7 -2.9 Q-4 -4 -2.4 -3.1 M2.4 -3.1 Q4 -4 5.7 -2.9";
      break;
    case "focus":
    case "down":
      d = "M-5.8 -2.7 L-2.5 -2.2 M2.5 -2.2 L5.8 -2.7";
      break;
    case "strain":
    case "error":
      d = "M-5.8 -1.9 L-2.5 -3.1 M2.5 -3.1 L5.8 -1.9";
      break;
    case "awake":
      d = "M-5.6 -2.6 Q-4 -3.4 -2.5 -2.7 M2.5 -2.7 Q4 -3.4 5.6 -2.6";
      break;
    default:
      return null;
  }
  return (
    <path
      d={d}
      fill="none"
      stroke={INK}
      strokeOpacity=".6"
      strokeWidth=".8"
      strokeLinecap="round"
    />
  );
}

/** The eyes and the mouth of a pose, around the head centre. They sit at
 *  (+-4, +1), where every animal head keeps its fur light. */
function Face({
  mood,
  eyesAttr,
  motion,
  muzzle,
  lids,
  phone,
}: {
  mood: Mood;
  /** The eyes look down at the phone, whatever the mood. */
  phone?: boolean;
  /** An animal head: the mouth sits lower and smaller, under the nose. */
  muzzle: boolean;
  /** The colour of the closed eyes. */
  lids: string;
  /** Mark the eyes for a chat's stylesheet, which blinks them. */
  eyesAttr?: boolean;
  motion: boolean;
}) {
  const eyeX = [-4, 4];
  let eyes: React.ReactNode;
  if (mood === "asleep" || mood === "snore") {
    eyes = (
      <path
        d="M-5.7 .8 Q-4 2.5 -2.3 .8 M2.3 .8 Q4 2.5 5.7 .8"
        fill="none"
        stroke={lids}
        strokeWidth="1"
        strokeLinecap="round"
      />
    );
  } else if (mood === "error") {
    eyes = (
      <path
        d="M-5.6 -.8 L-2.4 2.6 M-2.4 -.8 L-5.6 2.6 M2.4 -.8 L5.6 2.6 M5.6 -.8 L2.4 2.6"
        fill="none"
        stroke="#d1344a"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    );
  } else {
    const [dx, dy, rx, ry] =
      mood === "happy"
        ? [0, 0, 1.65, 2.05]
        : mood === "down" || phone
          ? [0, 1.6, 1.5, 1.65]
          : mood === "focus" || mood === "strain"
            ? [-0.6, 0.5, 1.5, 1.8]
            : [0, 0, 1.55, 1.95];
    const open = (
      <>
        {eyeX.map((x) => (
          <ellipse key={x} cx={x + dx} cy={1 + dy} rx={rx} ry={ry} fill={INK} />
        ))}
        {eyeX.map((x) => (
          <circle
            key={x}
            cx={x + dx + 0.55}
            cy={1 + dy - 0.7}
            r={mood === "happy" ? 0.7 : 0.6}
            fill="white"
          />
        ))}
      </>
    );
    // The lids close about the eye line.
    const blinking = (
      <Pivot x={dx} y={1 + dy} className="fig-blink">
        {open}
      </Pivot>
    );
    eyes = motion ? blinking : open;
  }
  let mouth: React.ReactNode;
  switch (mood) {
    case "happy":
      mouth = (
        <>
          <path
            d="M-3.1 4.5 Q0 9 3.1 4.5 Z"
            fill="#6b2a36"
            stroke={INK}
            strokeWidth=".6"
            strokeLinejoin="round"
          />
          <path d="M-1.5 6.5 Q0 7.6 1.5 6.5 Q0 5.9 -1.5 6.5 Z" fill="#f08a96" />
        </>
      );
      break;
    case "asleep":
      mouth = <ellipse cy="6" rx=".95" ry="1.15" fill={INK} opacity=".85" />;
      break;
    case "snore":
      mouth = <ellipse cy="6.2" rx="1.7" ry="2" fill="#6b2a36" />;
      break;
    case "error":
      mouth = (
        <path
          d="M-3.6 6.4 Q-1.8 4.4 0 6.2 Q1.8 8 3.6 6"
          fill="none"
          stroke="#d1344a"
          strokeWidth="1"
          strokeLinecap="round"
        />
      );
      break;
    case "strain":
      mouth = (
        <path
          d="M-2.2 6.2 Q-1.1 5.2 0 6.2 Q1.1 7.2 2.2 6.2"
          fill="none"
          stroke={INK}
          strokeWidth=".9"
          strokeLinecap="round"
        />
      );
      break;
    case "focus":
    case "down":
      mouth = (
        <path
          d="M-1.7 6 Q0 6.7 1.7 6"
          fill="none"
          stroke={INK}
          strokeWidth=".9"
          strokeLinecap="round"
        />
      );
      break;
    default:
      mouth = (
        <path
          d="M-2.8 5 Q0 7.6 2.8 5"
          fill="none"
          stroke={INK}
          strokeWidth=".95"
          strokeLinecap="round"
        />
      );
  }
  return (
    <>
      {eyesAttr ? <g data-eyes="">{eyes}</g> : eyes}
      {muzzle ? <g transform="translate(0 2.1) scale(.8)">{mouth}</g> : mouth}
    </>
  );
}

/** Sweat at the temples of an agent that has worked for a long stretch. Two
 *  drops that slide down and fade; the stylesheet moves them as one group, and
 *  without it they rest at the temples. Drawn as paths, not a glyph: iOS Safari draws a sweat emoji in its
 *  own colours. */
function SweatDrops({ headCx, headCy }: { headCx: number; headCy: number }) {
  const drops = [
    { x: headCx + 12, y: headCy - 4 },
    { x: headCx - 12, y: headCy - 1 },
  ];
  return (
    <g data-sweat className="fig-sweat">
      {drops.map((d) => (
        <g key={d.x} transform={`translate(${d.x} ${d.y}) scale(1.25)`}>
          <path
            d="M0 -3.2 Q2.4 0.4 0 2 Q-2.4 0.4 0 -3.2 Z"
            fill="#9fd8ff"
            stroke="#5aa9dc"
            strokeWidth=".5"
          />
          <path
            d="M-.6 -.6 Q-.9 .5 -.2 1"
            fill="none"
            stroke="white"
            strokeOpacity=".8"
            strokeWidth=".5"
            strokeLinecap="round"
          />
        </g>
      ))}
    </g>
  );
}

/** The zZ of a sleeping agent. Paths, so every platform draws the same
 *  letter. The three letters move as one group: each moving part of a figure
 *  costs the browser time in every frame, also while it rests. */
function Zzz({ dx = 0, dy = 0 }: { dx?: number; dy?: number }) {
  const zs = [
    { x: 37, y: 24.6, s: 6, n: 1 },
    { x: 44.4, y: 15.4, s: 4.8, n: 2 },
    { x: 50.2, y: 8, s: 3.8, n: 3 },
  ];
  return (
    <g
      data-zzz=""
      className="fig-z"
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {zs.map(({ x, y, s, n }) => {
        const path = `M${x + dx} ${y + dy} h${s} l${-s} ${s} h${s}`;
        return (
          <g key={n}>
            <path
              className="fig-z-edge"
              d={path}
              stroke="#18203a"
              strokeOpacity=".45"
              strokeWidth={s * 0.3 + 1.1}
            />
            <path
              className="fig-z-ink"
              d={path}
              stroke="#cfe0ff"
              strokeWidth={s * 0.3}
            />
          </g>
        );
      })}
    </g>
  );
}

/** The arms of an agent that types, for the desk or the table it types at to
 *  draw over itself. The hands tap in turn: the pair rocks about its middle.
 *  Each arm is its shoulder, elbow and hand. */
function TypingArms({
  outfit,
  left,
  right,
  attrs,
}: {
  outfit: AgentOutfit;
  left: [Pt, Pt, Pt];
  right: [Pt, Pt, Pt];
  attrs: Record<string, string>;
}) {
  const animal = animalOf(outfit.animal);
  const skin = animal ? ANIMAL_PAW[animal] : (outfit.skin ?? "#FFD5B8");
  const costume = costumeOf(outfit.costume);
  const hand = COSTUME_GLOVES[costume] ?? skin;
  const arm = ([s, e, h]: [Pt, Pt, Pt]) => (
    <Arm
      s={s}
      e={e}
      h={h}
      sleeve={COSTUME_COLORS[costume] ?? outfit.color}
      skin={skin}
      hand={null}
      long={costume !== "none"}
    />
  );
  const L = left[2];
  const R = right[2];
  return (
    <g className="fig" {...attrs}>
      {arm(left)}
      {arm(right)}
      <Pivot x={(L[0] + R[0]) / 2} y={(L[1] + R[1]) / 2} className="fig-tap">
        {[L, R].map(([x, y]) => (
          <ellipse
            key={x}
            cx={x}
            cy={y}
            rx={2.7}
            ry={2.3}
            fill={hand}
            stroke="#000"
            strokeOpacity=".16"
            strokeWidth=".5"
          />
        ))}
      </Pivot>
    </g>
  );
}

/** The typing arms at a desk, in the desk's own units: DeskSprite draws them
 *  on its keyboard, under the monitor. */
export function DeskArms({ outfit }: { outfit: AgentOutfit }) {
  return (
    <TypingArms
      outfit={outfit}
      left={[
        [96.3, 21.6],
        [93.6, 31],
        [103.6, 38.4],
      ]}
      right={[
        [111.7, 21.6],
        [119.4, 31.6],
        [115.4, 43.6],
      ]}
      attrs={{ "data-desk-arms": "" }}
    />
  );
}

/** The typing arms at a back room table, in the figure's own units: the table
 *  (BackRoomScreen) draws them over itself, behind the laptop's lid. The
 *  back room switches the tap off (back-room-still). */
export function TableArms({ outfit }: { outfit: AgentOutfit }) {
  return (
    <TypingArms
      outfit={outfit}
      left={[
        [18.3, 39.6],
        [14, 46.6],
        [21, 52],
      ]}
      right={[
        [33.7, 39.6],
        [38.4, 48.6],
        [31.4, 56.8],
      ]}
      attrs={{ "data-table-arms": "" }}
    />
  );
}

/** A figure's own start and its own pace, out of step with every other. */
export function figureMotion(seed: string): React.CSSProperties {
  return {
    "--fig-d": `${(-spread(seed, 7) * 9).toFixed(2)}s`,
    "--fig-k": (0.88 + spread(seed, 13) * 0.24).toFixed(3),
  } as React.CSSProperties;
}

/** A number in [0, 1) from a string, spread so that neighbours in a count
 *  (React's ids) land far apart. */
function spread(text: string, salt: number): number {
  let h = salt;
  for (let i = 0; i < text.length; i++)
    h = (h * 31 + text.charCodeAt(i)) % 104729;
  return (h * 0.6180339887) % 1;
}

export function Character({
  state,
  outfit,
  portrait = false,
  height = CHARACTER_GEOMETRY.height,
  sweating = false,
  headCrop,
  backgroundCount = 0,
  chat = false,
  atDesk = false,
  atTable = false,
  seat,
}: {
  state: AgentState;
  outfit: AgentOutfit;
  portrait?: boolean;
  height?: number;
  /** A square crop around the head, this many pixels wide, for a chat
   *  avatar. */
  headCrop?: number;
  /** Only read while the agent is mid-turn: the caller decides when a
   *  working stretch has run long enough. */
  sweating?: boolean;
  /** Background work the session runs: in the idle pose a ring replaces the
   *  zZ, in the waiting pose it sits beside the raised hand. */
  backgroundCount?: number;
  /** Where an idle agent sleeps, when no desk stands in front of it. */
  seat?: SleepSeat;
  /** In a chat's button and header: awake between turns, and mid-turn typing
   *  on a laptop. The chat's stylesheet (CHAT_PANEL_CSS) moves the parts and
   *  shows one of the two right arms. */
  chat?: boolean;
  /** A desk with a monitor and a keyboard stands in front of it (DeskUnit):
   *  the office chair is behind the figure, and mid-turn the desk draws the
   *  arms on its keyboard (DeskArms). Without a desk or a table in front, the
   *  figure works on a phone: it never types in the air. */
  atDesk?: boolean;
  /** A back room table with the agent's laptop stands in front of it:
   *  mid-turn the table draws the arms on that laptop (TableArms). */
  atTable?: boolean;
}) {
  // An animal head replaces the skin, the hair and the beard, and its paw
  // colour paints the arms and hands. A hat would cover its ears, so only a
  // costume head still draws on it.
  const animal = animalOf(outfit.animal);
  const skin = animal ? ANIMAL_PAW[animal] : (outfit.skin ?? "#FFD5B8");
  const costume = costumeOf(outfit.costume);
  const bc = COSTUME_COLORS[costume] ?? outfit.color;
  const [legColor, shoeColor] = COSTUME_LEGS[costume];
  const long = costume !== "none";
  const hand = COSTUME_GLOVES[costume] ?? skin;
  const hair = outfit.hair;
  const hairStyle = outfit.hairStyle ?? "short";
  const beard = outfit.beard ?? "none";
  const vs = visualState(state);
  // One pair of ids per mounted character. Every copy of the face light is
  // painted from the same two definitions, so a single shared id would draw
  // the same picture - until the character that happens to own it leaves the
  // room and takes the definitions with it.
  const uid = useId();
  const faceLightId = `face-light-${uid}`;
  const faceClipId = `face-clip-${uid}`;
  // The office stylesheet (FIGURE_CSS) moves the parts. A portrait stands
  // still, and a chat has its own stylesheet for its two poses.
  const motion = !portrait && !headCrop && !(chat && vs !== "error");
  const m = (className: string) => (motion ? className : undefined);
  const onNeck = outfit.accessory === "tie" || outfit.accessory === "bow_tie";

  /** The head of a pose: every part of it in one group around its centre, so
   *  it tilts and moves as one. `lit` adds the screen light of the working
   *  pose. */
  const head = (
    hCx: number,
    hCy: number,
    mood: Mood,
    {
      tilt = 0,
      lit = false,
      eyesAttr = false,
      phone = false,
    }: {
      tilt?: number;
      lit?: boolean;
      eyesAttr?: boolean;
      phone?: boolean;
    } = {},
  ) => (
    <g
      transform={
        tilt
          ? `translate(${hCx} ${hCy}) rotate(${tilt})`
          : `translate(${hCx} ${hCy})`
      }
    >
      {animal ? (
        <AnimalHead
          animal={animal}
          headCx={0}
          headCy={0}
          asleep={mood === "asleep" || mood === "snore"}
        />
      ) : (
        <>
          <circle cx={-9.7} cy={1.4} r={2.1} fill={skin} />
          <circle cx={9.7} cy={1.4} r={2.1} fill={skin} />
          <path
            d="M-10.3 .6 Q-9 1.4 -10 2.6 M10.3 .6 Q9 1.4 10 2.6"
            fill="none"
            stroke="#000"
            strokeOpacity=".2"
            strokeWidth=".7"
            strokeLinecap="round"
          />
          <ellipse rx={10} ry={10} fill={skin} />
          <path
            d="M9.4 3.4 Q8 9.4 0 10 Q6 8.6 9.4 3.4 Z M-9.4 3.4 Q-8 9.4 0 10 Q-6 8.6 -9.4 3.4 Z"
            fill="#000"
            opacity=".1"
          />
        </>
      )}
      {lit && (
        <ellipse
          data-face-light
          rx={10}
          ry={10}
          fill={`url(#${faceLightId})`}
          clipPath={`url(#${faceClipId})`}
          style={animal ? { mixBlendMode: "plus-lighter" } : undefined}
        />
      )}
      {!animal && (
        <>
          <Brows mood={mood} />
          <ellipse
            cx={-6.4}
            cy={4.5}
            rx={2}
            ry={1.25}
            fill={BLUSH}
            opacity={mood === "strain" ? 0.42 : 0.24}
          />
          <ellipse
            cx={6.4}
            cy={4.5}
            rx={2}
            ry={1.25}
            fill={BLUSH}
            opacity={mood === "strain" ? 0.42 : 0.24}
          />
          <Hair style={hairStyle} color={hair} headCx={0} headCy={0} />
        </>
      )}
      {costume === "none" || costume === "doctor" ? (
        animal ? null : (
          <Hat type={outfit.hat} color={outfit.color} headCx={0} headCy={0} />
        )
      ) : (
        <CostumeHead costume={costume} headCx={0} headCy={0} />
      )}
      {!onNeck && <Accessory type={outfit.accessory} headCx={0} headCy={0} />}
      <Face
        mood={mood}
        eyesAttr={eyesAttr}
        phone={phone}
        motion={motion}
        muzzle={animal !== null}
        lids={animal && DARK_EYE_FUR.has(animal) ? "#cdcac4" : INK}
      />
      {!animal && <Beard type={beard} color={hair} headCx={0} headCy={0} />}
    </g>
  );
  /** A tie or a bow tie hangs from the neck: it stays with the body when the
   *  head moves. Placed from the head centre of the pose, as the picker's
   *  other accessories are. */
  const neckwear = (hCx: number, hCy: number) =>
    onNeck ? (
      <Accessory type={outfit.accessory} headCx={hCx} headCy={hCy} />
    ) : null;
  /** The standing torso with its neck: shirt, shade, and the uniform. */
  const torso = (
    <>
      <rect x={23.4} y={32} width={5.2} height={6.4} rx={2} fill={skin} />
      <path d={TORSO_STANDING} fill={bc} />
      {costume === "none" && (
        <path
          d="M22.2 36.4 Q26 40.2 29.8 36.4 Z"
          fill={skin}
          stroke="#000"
          strokeOpacity=".2"
          strokeWidth=".9"
          strokeLinejoin="round"
        />
      )}
      <rect
        x={23.4}
        y={34.4}
        width={5.2}
        height={2.4}
        fill="#000"
        opacity=".14"
      />
      <TorsoShading seated={false} />
      <CostumeBody costume={costume} seated={false} />
    </>
  );
  /** The same from behind and above, bent over a table: no neck. */
  const shirt = (
    <>
      <path d={TORSO_STANDING} fill={bc} />
      <TorsoShading seated={false} />
      <CostumeBody costume={costume} seated={false} />
    </>
  );
  const arm = (
    s: Pt,
    e: Pt,
    h: Pt,
    more: {
      motion?: string;
      open?: boolean;
      attrs?: Record<string, string>;
    } = {},
  ) => (
    <Arm
      s={s}
      e={e}
      h={h}
      sleeve={bc}
      skin={skin}
      hand={hand}
      long={long}
      motion={more.motion && m(more.motion)}
      open={more.open}
      attrs={more.attrs}
    />
  );
  const L: Pt = [18.3, 39.6];
  const R: Pt = [33.7, 39.6];

  /** A folded leg: thigh, shin and shoe. */
  const leg = (hip: Pt, knee: Pt, foot: Pt, toe: number) => {
    const d = `M${hip[0]} ${hip[1]} L${knee[0]} ${knee[1]} L${foot[0]} ${foot[1]}`;
    return (
      <g fill="none" strokeLinecap="round" strokeLinejoin="round">
        <path d={d} stroke="#000" strokeOpacity=".18" strokeWidth={7.6} />
        <path d={d} stroke={legColor} strokeWidth={6.4} />
        <g transform={`translate(${foot[0]} ${foot[1]}) rotate(${toe})`}>
          <path
            d="M-3.4 2.6 V-1 Q-3.4 -3.6 -.4 -3.6 Q5.6 -3.4 5.6 .4 V2.6 Z"
            fill={shoeColor}
          />
        </g>
      </g>
    );
  };

  /** An agent asleep with no desk in front of it, and where its head is. The
   *  numbers stand on the seats that ui/office/skins/home/HomeSpot.tsx draws
   *  and on the place it gives an idle agent there (characterAt). */
  const sleeping = (on: SleepSeat): { body: React.ReactNode; at: Pt } => {
    if (on === "armchair") {
      // Sunk into the seat: the head over the backrest's top, which is up and
      // to the right, the legs out over the front edge.
      return {
        at: [35.7, 26.2],
        body: (
          <>
            {leg([26, 50], [9, 59], [5, 74], 160)}
            {leg([20, 50], [2, 55], [-3, 70], 160)}
            <g transform="translate(23 50) rotate(28) translate(-26 -52)">
              {torso}
              {neckwear(26, 25)}
              {arm(L, [14.6, 46.4], [22.8, 48.6])}
              {arm(R, [37.4, 46.4], [29.4, 49.4])}
              {head(26, 25, "snore", { tilt: 14 })}
            </g>
          </>
        ),
      };
    }
    if (on === "chair") {
      // On the chair at the table, the head on the folded arms. The figure is
      // over the table here, so what the table hides is cut at its edge.
      const at: Pt = [59, 47];
      return {
        at,
        body: (
          <>
            <defs>
              <clipPath id={`table-${uid}`}>
                <path d="M-30 -30 H110 V24 L-30 94 Z" />
              </clipPath>
            </defs>
            <g clipPath={`url(#table-${uid})`}>
              {leg([29, 56], [48, 65], [48, 84], 20)}
              <g transform="translate(33 57) rotate(48) translate(-26 -52)">
                {shirt}
              </g>
            </g>
            {arm([43, 45], [57, 54], [72, 50])}
            {head(at[0], at[1], "asleep", { tilt: 62 })}
            {arm([39, 51], [50, 61], [64, 58])}
          </>
        ),
      };
    }
    // On its side: the standing figure laid down; its right side, x over 26, is
    // then the side it lies on. The picture is narrow, so on the floor it lies
    // smaller and with its knees bent.
    const floor = on === "floor";
    const at: Pt = floor ? [37, 51] : [40, 37];
    return {
      at,
      body: (
        <>
          {floor && (
            <ellipse cx={24} cy={62} rx={21} ry={3} fill="#000" opacity=".16" />
          )}
          <g
            transform={
              floor
                ? "translate(37 51) rotate(84) scale(.82) translate(-26 -25)"
                : "translate(40 37) rotate(63) translate(-26 -25)"
            }
          >
            {floor
              ? leg([30, 51], [38, 58], [32, 68], 90)
              : leg([30, 51], [37, 62], [32, 76], 90)}
            {torso}
            {floor
              ? leg([22.6, 51], [31, 60], [22, 68], 90)
              : leg([22.6, 51], [29, 64], [22, 78], 90)}
            {neckwear(26, 25)}
            {arm(R, [41, 35], [37.4, 28.6])}
            {head(26, 25, "asleep", { tilt: -10 })}
            {arm(L, [19.6, 48], [29.4, 50.6])}
          </g>
        </>
      ),
    };
  };

  const wrap = (children: React.ReactNode) =>
    headCrop ? (
      <svg
        xmlns="http://www.w3.org/2000/svg"
        width={headCrop}
        height={headCrop}
        viewBox="10 21 32 32"
        style={{ display: "block" }}
      >
        {children}
      </svg>
    ) : (
      <svg
        width={Math.round(
          (CHARACTER_GEOMETRY.width / CHARACTER_GEOMETRY.height) * height,
        )}
        height={height}
        viewBox={`0 0 ${CHARACTER_GEOMETRY.width} ${CHARACTER_GEOMETRY.height}`}
        overflow="visible"
        // The state in the class: the stylesheet moves the whole figure by
        // it (the breath, the hop of a wave, the shudder of an error) and
        // starts a short settle each time the pose changes.
        className={m(
          `fig fig-in-${vs === "waiting_for_response" ? "waiting" : vs}${atDesk ? " fig-at-desk" : ""}`,
        )}
        style={motion ? figureMotion(uid) : undefined}
      >
        {children}
      </svg>
    );

  // The error pose is the office's, in a chat too. The site chat
  // (site/chatbot.js) holds a hand-drawn copy of these poses.
  if (chat && vs !== "error" && !portrait) {
    const hCx = 26,
      hCy = 25;
    const working = vs === "working";
    return wrap(
      <>
        <Legs legs={legColor} shoes={shoeColor} />
        {torso}
        {neckwear(hCx, hCy)}
        {head(hCx, hCy, working ? "down" : "awake", { eyesAttr: true })}
        {working ? (
          <g data-laptop="">
            {arm(L, [15.6, 45], [19.4, 47.6], { attrs: { "data-hand": "" } })}
            {arm(R, [36.4, 45], [32.6, 47.6], { attrs: { "data-hand": "" } })}
            <rect
              x={17}
              y={41}
              width={18}
              height={11.4}
              rx={1.6}
              fill="#35404d"
              stroke="#84909c"
              strokeWidth={0.6}
            />
            <circle cx={26} cy={46.6} r={1.5} fill="#9fd8ff" />
          </g>
        ) : (
          <>
            {arm(L, [15.5, 44.6], [15.2, 50])}
            {arm(R, [36.5, 44.6], [36.8, 50], {
              attrs: { "data-rest-arm": "" },
            })}
            {/* Raised straight up from the shoulder: the chat's stylesheet
                turns it outward about (36, 39) and waves it. */}
            {arm([34.6, 39.6], [36, 31.5], [36, 22.4], {
              open: true,
              attrs: { "data-wave-arm": "" },
            })}
          </>
        )}
        {working && sweating && <SweatDrops headCx={hCx} headCy={hCy} />}
        {/* On the left: the raised hand is on the right. */}
        {backgroundCount > 0 && (
          <SceneBackgroundMark count={backgroundCount} cx={3} cy={10} />
        )}
      </>,
    );
  }

  if (vs === "idle" || portrait) {
    const hCx = 26,
      hCy = 37;
    const asleep = !portrait;
    if (asleep && seat) {
      const { body, at } = sleeping(seat);
      // The zZ, or the ring of the background work, over the head.
      return wrap(
        <>
          {body}
          {backgroundCount > 0 ? (
            <SceneBackgroundMark
              count={backgroundCount}
              cx={at[0] + (seat === "floor" ? 4 : 12)}
              cy={at[1] - 17}
            />
          ) : (
            <Zzz dx={at[0] - (seat === "floor" ? 38 : 28)} dy={at[1] - 37} />
          )}
        </>,
      );
    }
    const figure = (
      <>
        {atDesk && !portrait && <Chair top={25} />}
        {!portrait && <SeatedLegs legs={legColor} shoes={shoeColor} />}
        <path d={TORSO_SEATED} fill={bc} />
        <TorsoShading seated />
        <CostumeBody costume={costume} seated />
        {neckwear(hCx, hCy)}
        {/* Hands folded in the lap. */}
        {arm([17.4, 48.4], [16.6, 54.4], [23.4, 56.4])}
        {arm([34.6, 48.4], [35.4, 54.4], [28.6, 56.4])}
        {head(hCx, hCy, asleep ? "asleep" : "awake", {
          tilt: asleep ? 7 : 0,
        })}
      </>
    );
    if (portrait) return wrap(figure);
    // Background work still runs: the ring with its count takes the zZ's
    // place, so the desk does not say that nothing runs.
    if (backgroundCount > 0)
      return wrap(
        <>
          {figure}
          <SceneBackgroundMark count={backgroundCount} />
        </>,
      );
    return wrap(
      <>
        {figure}
        <Zzz />
      </>,
    );
  }

  if (vs === "error") {
    const hCx = 26,
      hCy = 25;
    return wrap(
      <>
        {atDesk && <Chair top={30} />}
        <Legs legs={legColor} shoes={shoeColor} />
        {torso}
        {neckwear(hCx, hCy)}
        {head(hCx, hCy, "error", { tilt: -4 })}
        {/* Both hands on the head. */}
        {arm(L, [12, 35.6], [15.4, 27.4], { open: true })}
        {arm(R, [40, 35.6], [36.6, 27.4], { open: true })}
        <Pivot x={42} y={10} className={m("fig-alert")}>
          <circle cx={42} cy={10} r={8} fill="#E85D75" />
          <circle
            cx={42}
            cy={10}
            r={7.2}
            fill="none"
            stroke="white"
            strokeOpacity=".28"
            strokeWidth=".9"
          />
          <path
            d="M42 5.4 V11"
            stroke="white"
            strokeWidth="2.3"
            strokeLinecap="round"
          />
          <circle cx={42} cy={14.4} r={1.3} fill="white" />
        </Pivot>
      </>,
    );
  }

  if (vs === "waiting_for_response") {
    const hCx = 26,
      hCy = 25;
    const body = (
      <>
        <Legs legs={legColor} shoes={shoeColor} />
        {torso}
        {neckwear(hCx, hCy)}
        {head(hCx, hCy, "happy", { tilt: 3 })}
        {arm(L, [15.4, 44.6], [15.6, 50])}
        {/* The raised right arm: the forearm waves about the elbow. */}
        {arm([34.2, 38.8], [39.8, 33.6], [42.6, 23], {
          open: true,
          motion: "fig-wave",
        })}
      </>
    );
    return wrap(
      <>
        {/* With each wave the figure rises a little. At a desk the chair
            stays where it is, so the rise is on the body; elsewhere it is on
            the whole svg. */}
        {atDesk ? (
          <>
            <Chair top={30} />
            <g className={m("fig-rise")}>{body}</g>
          </>
        ) : (
          body
        )}
        {/* Background work still runs: the ring, above and to the right of
            the raised hand, clear of the arm through the whole wave. */}
        {backgroundCount > 0 && (
          <SceneBackgroundMark count={backgroundCount} cx={52} cy={10} />
        )}
      </>,
    );
  }

  // Mid-turn with no desk or table in front: head down over a phone held in both hands
  // in front of the chest, thumbs tapping. No arm goes up, so it does not read
  // as the waiting pose's raised hand.
  if (!atDesk && !atTable) {
    const hCx = 26,
      hCy = 26;
    return wrap(
      <>
        <Legs legs={legColor} shoes={shoeColor} />
        {torso}
        {neckwear(hCx, hCy - 1)}
        {head(hCx, hCy, sweating ? "strain" : "down", { phone: true })}
        {/* Forearms in to the middle, and the phone between the hands */}
        {arm(L, [15.4, 45.4], [21.4, 46.2])}
        {arm(R, [36.6, 45.4], [30.6, 46.2])}
        <rect
          data-phone=""
          x={21.5}
          y={38.6}
          width={9}
          height={11}
          rx={1.5}
          fill="#2b2f36"
          stroke="#111"
          strokeWidth={0.5}
        />
        <rect
          x={22.7}
          y={39.9}
          width={6.6}
          height={8}
          rx={0.8}
          fill="#9fd3ff"
        />
        {/* Thumbs tapping in turn: the pair rocks about its middle. */}
        <Pivot x={26} y={45.6} className={m("fig-tap")}>
          <circle cx={22.6} cy={45.6} r={1.9} fill={hand} />
          <circle cx={29.4} cy={45.6} r={1.9} fill={hand} />
        </Pivot>
        {sweating && <SweatDrops headCx={hCx} headCy={hCy} />}
      </>,
    );
  }

  // Mid-turn at a table: head down over the laptop. The table draws the arms:
  // TableArms.
  if (atTable) {
    const hCx = 26,
      hCy = 26;
    return wrap(
      <>
        <Legs legs={legColor} shoes={shoeColor} />
        {torso}
        {neckwear(hCx, hCy - 1)}
        {head(hCx, hCy, "down")}
      </>,
    );
  }

  // Mid-turn at a desk: leaning in, lit by the monitor. The desk draws the
  // arms, on its keyboard: DeskArms.
  const hCx = 26,
    hCy = 25;
  const lightColor = animal ? faceLitColor("#000000") : faceLitColor(skin);
  return wrap(
    <>
      {/* The light the screen throws on the face while the agent works. The
          monitor stands BELOW the head and to its left in the desk sprite, so
          the light climbs the face from that corner and dies out before the
          brow - which is what a gradient running that way says, and what a
          flat wash over the whole face does not. Clipped to the head, or it
          spills onto the hair and the shoulders and stops reading as light.

          Both ends of the gradient are the SAME colour and differ only in
          opacity: the lit end is this face's own skin plus FACE_LIGHT, so
          every point across the fall-off is the skin lifted by some fraction
          of one fixed gain, and no face is pulled towards a colour that is
          not its own.

          An animal head has more than one colour (a panda's eye patches, a
          penguin's cap), so one lit colour would paint over its markings.
          There the light is the gain itself, added with plus-lighter: every
          pixel of the face gains FACE_LIGHT times the opacity, the same as a
          human face, and it is clipped to the face the head draws. A browser
          without plus-lighter (Chrome < 100, Firefox < 99) paints the light
          as a dark wash instead.

          The clip and the light are in the head's own group, so both follow
          the head when it moves. */}
      <defs>
        <linearGradient
          id={faceLightId}
          x1="0.18"
          y1="1"
          x2="0.6"
          y2="0.1"
          gradientUnits="objectBoundingBox"
        >
          <stop offset="0%" stopColor={lightColor} stopOpacity="1" />
          <stop offset="45%" stopColor={lightColor} stopOpacity="0.5" />
          <stop offset="100%" stopColor={lightColor} stopOpacity="0" />
        </linearGradient>
        <clipPath id={faceClipId}>
          {animal ? (
            animalFace(animal, { transform: "translate(0 0)" })
          ) : (
            <ellipse rx={10} ry={10} />
          )}
        </clipPath>
      </defs>
      {atDesk && <Chair top={30} />}
      <Legs legs={legColor} shoes={shoeColor} />
      {torso}
      {neckwear(hCx, hCy)}
      {head(hCx, hCy, sweating ? "strain" : "focus", { tilt: -3, lit: true })}
      {sweating && <SweatDrops headCx={hCx} headCy={hCy} />}
    </>,
  );
}
