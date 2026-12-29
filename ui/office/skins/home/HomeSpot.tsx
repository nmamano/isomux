import type { AgentBackendType } from "../../../../shared/types.ts";
import { Box, Cyl, iso, poly, shades, type Pt } from "./iso.tsx";
import type { HomeLook } from "./look.ts";
import { DESK_SLOTS } from "../../../../shared/desks.ts";
import { isoXY } from "../../grid.ts";

// The home furniture that takes a desk's place.
//
// Each spot draws in the desk sprite's own frame (180 x 140) around F, the
// place's floor point, so the furniture stands where the desk stood and
// inside the place's click area. It draws in two layers around the
// character: BACK behind it (the chair back, the far arm, the seat), FRONT in
// front of it (the near arm, the table). CHARACTER_AT puts the character on
// its seat.
//
// A home place has no screen: mid-turn the agent is on the phone
// (Character's phone pose). The vessel on the table says the backend (mug,
// cup, duck), as on a desk.

const F: Pt = [90, 116];

/** Where the Character's top-left corner goes in the sprite frame, so its
 *  body rests on the seat. The figure's body is centred at (26, 50) of its
 *  own 52 x 68 box. */
export const CHARACTER_AT: Record<HomeLook, { left: number; top: number }> = {
  den: { left: 79, top: 50 },
  kitchen: { left: 30, top: 25 },
  living: { left: 37, top: 39 },
};

/** An idle agent sits back: toward the chair's back, which is up-right in
 *  the den and up-left at the table and on the sofa. */
export function characterAt(look: HomeLook, idle: boolean) {
  const at = CHARACTER_AT[look];
  if (!idle) return at;
  return { left: at.left + (look === "den" ? 4 : -4), top: at.top - 2 };
}

const VESSEL: Record<AgentBackendType, "mug" | "cup" | "duck"> = {
  claude: "mug",
  codex: "cup",
  opencode: "duck",
};

const FABRICS = [
  "#c8873a",
  "#3f7f7a",
  "#b4553f",
  "#6f8a4e",
  "#7a5c8a",
  "#4f6d8a",
  "#a4566e",
  "#8a7a3a",
];

interface SpotProps {
  look: HomeLook;
  deskIndex: number;
  agentType?: AgentBackendType;
  /** The filled neighbours in the column; none when omitted. */
  joins?: HomeJoins;
  /** The agent sleeps on the table: its plate and its drink are pushed away. */
  clear?: boolean;
  /** The agent lies on the sofa, with the cushion under its head. */
  lying?: boolean;
}

/** The seat an idle agent sleeps on in each look. */
export const SLEEP_SEAT = {
  den: "armchair",
  kitchen: "chair",
  living: "sofa",
} as const;

// The office desks' mug colours (DeskSprite MUG_VARIANTS), by place.
const MUGS: Array<[string, string]> = [
  ["#E8E8E0", "#F0F0E8"],
  ["#2E5E8A", "#3A6E9A"],
  ["#C44040", "#D45050"],
  ["#3A3A3A", "#4A4A4A"],
  ["#D4A04A", "#E0B05A"],
];

function Vessel({
  p,
  z,
  kind,
  deskIndex,
}: {
  p: Pt;
  z: number;
  kind: "mug" | "cup" | "duck";
  deskIndex: number;
}) {
  if (kind === "duck") {
    const [x, y] = [p[0], p[1] - z];
    return (
      <g>
        <ellipse cx={x} cy={y - 3} rx={5} ry={3.5} fill="#f2c230" />
        <circle cx={x + 3} cy={y - 8} r={2.8} fill="#f2c230" />
        <path d={`M${x + 5.5} ${y - 8.3} l3 0.8 l-3 0.8 Z`} fill="#e07a20" />
        <circle cx={x + 3.6} cy={y - 8.8} r={0.6} fill="#222" />
      </g>
    );
  }
  if (kind === "cup") {
    return (
      <g>
        <ellipse cx={p[0]} cy={p[1] - z} rx={5.5} ry={2.6} fill="#e8e4da" />
        <Cyl c={p} r={3} h={4} z={z + 0.5} side="#f4f1ea" top="#b5701f" />
      </g>
    );
  }
  const [body, rim] = MUGS[deskIndex % MUGS.length];
  return (
    <g>
      <Cyl c={p} r={3.2} h={6} z={z} side={body} top={rim} />
      <ellipse cx={p[0]} cy={p[1] - z - 6} rx={2.3} ry={1.1} fill="#3a2010" />
      <path
        d={`M${p[0] + 3} ${p[1] - z - 4.8} q3 1.4 0 3`}
        fill="none"
        stroke={body}
        strokeWidth={1.2}
      />
    </g>
  );
}

/** What a spot's back layer reads. */
interface BackProps {
  deskIndex: number;
  joins?: HomeJoins;
  lying?: boolean;
}

const vesselOf = (t?: AgentBackendType) => (t ? VESSEL[t] : "mug");
const rowOf = (deskIndex: number) => Math.floor(deskIndex / 2);

// --- Den: one armchair per place, facing down-left, a round table in front ---

const DEN_S: Pt = iso(F, 8, -3); // the seat's centre on the floor
const DEN_T: Pt = iso(DEN_S, 40, 40); // the low table in front of the chair

function DenBack({ deskIndex }: { deskIndex: number }) {
  const base = FABRICS[deskIndex % FABRICS.length];
  const fabric = shades(base);
  const seat = shades(`color-mix(in srgb, ${base} 85%, white)`);
  return (
    <g>
      <ellipse
        cx={iso(DEN_S, 0, 6)[0]}
        cy={iso(DEN_S, 0, 6)[1]}
        rx="38"
        ry="19"
        fill="rgba(0,0,0,0.14)"
      />
      <Box o={iso(DEN_S, -26, -27)} a={52} b={10} h={38} c={fabric} />
      <Box o={iso(DEN_S, -26, -17)} a={8} b={34} h={24} c={fabric} />
      <Box o={iso(DEN_S, -18, -17)} a={36} b={34} h={14} c={seat} />
    </g>
  );
}

function DenFront({ deskIndex, agentType }: SpotProps) {
  const base = FABRICS[deskIndex % FABRICS.length];
  return (
    <g>
      <Box o={iso(DEN_S, 18, -17)} a={8} b={34} h={24} c={shades(base)} />
      <ellipse
        cx={DEN_T[0]}
        cy={DEN_T[1]}
        rx="14"
        ry="7"
        fill="rgba(0,0,0,0.14)"
      />
      <Cyl c={DEN_T} r={3} h={8} side="#4a3524" top="#4a3524" />
      <Cyl c={DEN_T} r={16} h={3} z={8} side="#5e432c" top="#7a5838" />
      <Vessel
        p={iso(DEN_T, 2, 0)}
        z={11}
        kind={vesselOf(agentType)}
        deskIndex={deskIndex}
      />
    </g>
  );
}

/** A slice of avocado toast on a plate centred at p. */
function AvocadoToast({ p: [x, y] }: { p: Pt }) {
  const slice = (dy: number) =>
    poly([
      [x - 6.5, y + dy],
      [x - 0.5, y - 3.4 + dy],
      [x + 6, y - 0.2 + dy],
      [x, y + 3.2 + dy],
    ]);
  return (
    <g>
      <path d={slice(0)} fill="#a8692a" strokeLinejoin="round" />
      <path
        d={slice(-1.2)}
        fill="#e7b96a"
        stroke="#b97a33"
        strokeWidth={0.9}
        strokeLinejoin="round"
      />
      <path
        d={`M${x - 4} ${y - 1.3} C${x - 3.5} ${y - 3.2} ${x - 0.5} ${y - 4} ${x + 1.5} ${y - 3} C${x + 4} ${y - 2.6} ${x + 4.2} ${y - 0.6} ${x + 2} ${y + 0.4} C${x} ${y + 1.4} ${x - 3.5} ${y + 0.6} ${x - 4} ${y - 1.3} Z`}
        fill="#8fb23a"
      />
      <path
        d={`M${x - 2.6} ${y - 1.8} C${x - 2} ${y - 3} ${x} ${y - 3.2} ${x + 1.4} ${y - 2.4}`}
        fill="none"
        stroke="#bcd66a"
        strokeWidth={0.9}
        strokeLinecap="round"
      />
      {(
        [
          [-1.8, -0.4],
          [0.8, -1.4],
          [2.2, -0.4],
          [-0.4, 0.1],
        ] as const
      ).map(([dx, dy]) => (
        <circle
          key={`${dx},${dy}`}
          cx={x + dx}
          cy={y + dy}
          r={0.32}
          fill="#b8402a"
        />
      ))}
    </g>
  );
}

/** A green salad with tomatoes and cucumber, on a plate centred at p. */
function Salad({ p: [x, y] }: { p: Pt }) {
  const leaves = [
    [-4, -0.6, 3.2, 1.8, -20, "#5f9a3a"],
    [3.6, -1, 3.2, 1.7, 25, "#4f8a30"],
    [-0.4, -2.2, 3.4, 1.9, 5, "#7cb342"],
    [0.6, 1, 3.4, 1.7, -10, "#6aa53a"],
    [-2.6, 1.2, 2.4, 1.4, 30, "#8bc34a"],
  ] as const;
  return (
    <g>
      {leaves.map(([dx, dy, rx, ry, a, fill]) => (
        <ellipse
          key={`${dx},${dy}`}
          cx={x + dx}
          cy={y + dy - 1}
          rx={rx}
          ry={ry}
          fill={fill}
          stroke="#3f6f26"
          strokeWidth={0.3}
          transform={`rotate(${a} ${x + dx} ${y + dy - 1})`}
        />
      ))}
      {(
        [
          [-1.6, -0.8],
          [3, 0.2],
        ] as const
      ).map(([dx, dy]) => (
        <ellipse
          key={`c${dx}`}
          cx={x + dx}
          cy={y + dy - 1.4}
          rx={1.5}
          ry={0.9}
          fill="#e6f2c4"
          stroke="#3f7a2a"
          strokeWidth={0.5}
        />
      ))}
      {(
        [
          [1.2, -1.6],
          [-3.6, 0.6],
          [2, 1.6],
        ] as const
      ).map(([dx, dy]) => (
        <g key={`t${dx}`}>
          <circle cx={x + dx} cy={y + dy - 2} r={1.4} fill="#d8342c" />
          <circle cx={x + dx - 0.5} cy={y + dy - 2.5} r={0.45} fill="#f6a39a" />
        </g>
      ))}
    </g>
  );
}

/** An orange, an apple and a banana in a fruit bowl whose rim is at p. */
function Fruit({ p: [x, y] }: { p: Pt }) {
  return (
    <g>
      <circle cx={x - 3} cy={y - 2.5} r={3.3} fill="#ef8a22" />
      <circle cx={x - 4} cy={y - 3.6} r={0.9} fill="#ffc27a" />
      <circle cx={x - 2.6} cy={y - 5.5} r={0.5} fill="#5a7a2a" />
      <circle cx={x + 3} cy={y - 3} r={3.1} fill="#c8302c" />
      <circle cx={x + 2} cy={y - 4} r={0.8} fill="#f08a80" />
      <path
        d={`M${x + 3} ${y - 5.6} l0.4 -1.8`}
        stroke="#5a3a1e"
        strokeWidth={0.6}
        strokeLinecap="round"
      />
      <ellipse
        cx={x + 4.6}
        cy={y - 6.8}
        rx={1.5}
        ry={0.7}
        fill="#5f9a3a"
        transform={`rotate(-25 ${x + 4.6} ${y - 6.8})`}
      />
      {/* The banana curves across the front, its stem up at the right */}
      <path
        d={`M${x - 6.8} ${y - 1.6} C${x - 4} ${y + 3.4} ${x + 3} ${y + 3.2} ${x + 6.4} ${y - 2.6} C${x + 3} ${y + 0.8} ${x - 3.4} ${y + 1} ${x - 6.8} ${y - 1.6} Z`}
        fill="#f7d443"
        stroke="#c49a1c"
        strokeWidth={0.5}
        strokeLinejoin="round"
      />
      <path
        d={`M${x - 4.6} ${y + 0.2} C${x - 2} ${y + 1.8} ${x + 2} ${y + 1.6} ${x + 4.6} ${y - 1}`}
        fill="none"
        stroke="#fff2a0"
        strokeWidth={0.5}
        opacity={0.7}
        strokeLinecap="round"
      />
      <path
        d={`M${x + 6.2} ${y - 2.4} l1.2 -1.4`}
        stroke="#7a5a1e"
        strokeWidth={1.1}
        strokeLinecap="round"
      />
      <circle cx={x - 6.8} cy={y - 1.6} r={0.55} fill="#4a3418" />
    </g>
  );
}

// --- Kitchen and dining: each column is one long table ---------------------

const KITCHEN_H = 32;
const KITCHEN_S: Pt = iso(F, -34, 0); // the chair seat's centre

/** Which neighbours in the same column are filled: `before` the place one
 *  row back, `after` the one row forward. */
export interface HomeJoins {
  before: boolean;
  after: boolean;
}

export const NO_JOINS: HomeJoins = { before: false, after: false };

/** The filled neighbours of a place, among the room's occupied places. */
export function homeJoins(
  deskIndex: number,
  occupied: ReadonlySet<number>,
): HomeJoins {
  const slot = DESK_SLOTS[deskIndex];
  if (!slot) return NO_JOINS;
  const filled = (row: number) =>
    DESK_SLOTS.some(
      (s, i) => s.col === slot.col && s.row === row && occupied.has(i),
    );
  return { before: filled(slot.row - 1), after: filled(slot.row + 1) };
}

/** A kitchen place's section of its column's table: its run along the
 *  column, and the v offsets (from the run's start) of its leg pairs. A
 *  section meets a filled neighbour's; at an empty neighbour it stops short
 *  and stands on a pair of legs, so the filled places of a column always
 *  make whole tables. */
export function kitchenTable(
  row: number,
  joins: HomeJoins,
): { run: [number, number]; legsAt: number[] } {
  const run: [number, number] = [
    joins.before ? -60 : -24,
    // 42 by the front wall; 50 keeps the fruit bowl (v 31..49) on the table.
    joins.after ? 60 : row === 3 ? 42 : 50,
  ];
  const legsAt: number[] = [];
  if (!joins.before) legsAt.push(3);
  if (!joins.after) legsAt.push(run[1] - run[0] - 7);
  return { run, legsAt };
}

function KitchenBack({ deskIndex }: { deskIndex: number }) {
  const chair = shades(deskIndex % 4 < 2 ? "#8a5a3a" : "#7d4f33");
  const o = iso(KITCHEN_S, -12, -12);
  return (
    <g>
      <Box o={iso(KITCHEN_S, -10, -12)} a={20} b={24} h={3} z={16} c={chair} />
      <Box o={o} a={3} b={3} h={46} c={chair} />
      <Box o={iso(o, 0, 21)} a={3} b={3} h={46} c={chair} />
      <Box o={o} a={3} b={24} h={6} z={40} c={chair} />
      <Box o={o} a={3} b={24} h={4} z={30} c={chair} />
    </g>
  );
}

function KitchenFront({ deskIndex, agentType, joins, clear }: SpotProps) {
  const row = rowOf(deskIndex);
  const {
    run: [v0, v1],
    legsAt,
  } = kitchenTable(row, joins ?? NO_JOINS);
  const top = shades("#a87a4f");
  const leg = shades("#6e4b2e");
  const o = iso(F, -14, v0);
  const H = KITCHEN_H;
  const plate = iso(F, clear ? 20 : 2, 0, H);
  return (
    <g>
      {legsAt.flatMap((v) =>
        [3, 41].map((u) => (
          <g key={`${u},${v}`} data-home-leg="">
            <Box o={iso(o, u, v)} a={4} b={4} h={H - 4} c={leg} />
          </g>
        )),
      )}
      <Box o={o} a={48} b={v1 - v0} h={4} z={H - 4} c={top} stroke="none" />
      {/* A plate at each place */}
      <ellipse
        cx={plate[0]}
        cy={plate[1]}
        rx={11}
        ry={5.5}
        fill="#f4f1ea"
        stroke="rgba(0,0,0,0.18)"
        strokeWidth={0.6}
      />
      <ellipse
        cx={plate[0]}
        cy={plate[1]}
        rx={6.5}
        ry={3.2}
        fill="none"
        stroke="rgba(0,0,0,0.12)"
        strokeWidth={0.6}
      />
      {/* Something on most plates: avocado toast, or a salad */}
      {deskIndex % 3 === 0 && <AvocadoToast p={plate} />}
      {deskIndex % 3 === 1 && <Salad p={plate} />}
      <Vessel
        p={iso(F, -6, clear ? 29 : 15)}
        z={H}
        kind={vesselOf(agentType)}
        deskIndex={deskIndex}
      />
      {deskIndex % 4 === 0 && (
        <g>
          <Cyl
            c={iso(F, 22, 40)}
            r={9}
            h={4}
            z={H}
            side="#d9d2c4"
            top="#efe8da"
          />
          <Fruit p={iso(F, 22, 40, H + 5)} />
        </g>
      )}
    </g>
  );
}

// --- Living room: a two-seat sofa per two places, a low table in front -----

const SOFA = "#4f6d8a";
const LIVING_S: Pt = iso(F, -30, 0); // the seat's centre

/** Rows 0-1 share one sofa and rows 2-3 another: the seat's run along the
 *  column. */
function sofaRun(row: number): [number, number] {
  return row % 2 === 0 ? [-22, 60] : [-60, 46];
}
/** The arms a place's sofa half draws at the back end and the front end. */
export function sofaArms(
  row: number,
  joins: HomeJoins,
): { back: boolean; front: boolean } {
  // Each half draws its outer arm; the arm between the halves is there only
  // when the partner place is empty.
  const first = row % 2 === 0;
  return { back: first || !joins.before, front: !first || !joins.after };
}
/** Each place has its own low table, so an empty neighbour leaves no
 *  table without legs. */
function tableRunLiving(row: number): [number, number] {
  return row % 2 === 0 ? [-20, 48] : [-48, 30];
}

/** Steps of the cushion's sweep, fine enough that its rim stays smooth. */
const SWEEP = Array.from({ length: 12 }, (_, i) => 1 - i / 12);

/** A throw cushion. While the agent sits it is at the sofa's arm end (`v`),
 *  clear of the agent: behind it on the back seat, in front of it on the front
 *  seat. Without `v` it is under the head of the agent that lies there
 *  (`sleeping` in Character.tsx). */
function Cushion({ deskIndex, v }: { deskIndex: number; v?: number }) {
  // A soft pillow: a square with its edges puffed out and its corners
  // pinched. It leans on the backrest, in the face that looks toward the
  // room, or it lies flat on the seat.
  const flat = v === undefined;
  const c = flat
    ? iso(LIVING_S, 0.5, -13.5, 21)
    : iso(LIVING_S, -14, v + 8, 22);
  const p = (w: number, h: number): Pt =>
    flat ? iso(c, -h * 1.45, w) : iso(c, 0, w, h);
  const [a, b, d, e] = [p(-9, 9), p(9, 9), p(9, -9), p(-9, -9)];
  // From the front face to the back one.
  const deep: Pt = flat ? [0, 6] : [-4, -2];
  const mid = (q: Pt, r: Pt, out: Pt): Pt => [
    (q[0] + r[0]) / 2 + out[0],
    (q[1] + r[1]) / 2 + out[1],
  ];
  const up: Pt = flat ? [-1, -0.5] : [0, -3];
  const down: Pt = flat ? [1, 0.5] : [0, 3];
  const left: Pt = flat ? [1, -0.5] : [3, -1.5];
  const right: Pt = flat ? [-1, 0.5] : [-3, 1.5];
  const m1 = mid(a, b, up);
  const m2 = mid(b, d, right);
  const m3 = mid(d, e, down);
  const m4 = mid(e, a, left);
  const fabric = FABRICS[deskIndex % FABRICS.length];
  const outline = (dx: number, dy: number) =>
    `M${a[0] + dx} ${a[1] + dy} Q${m1[0] + dx} ${m1[1] + dy} ${b[0] + dx} ${b[1] + dy} Q${m2[0] + dx} ${m2[1] + dy} ${d[0] + dx} ${d[1] + dy} Q${m3[0] + dx} ${m3[1] + dy} ${e[0] + dx} ${e[1] + dy} Q${m4[0] + dx} ${m4[1] + dy} ${a[0] + dx} ${a[1] + dy} Z`;
  return (
    <g strokeLinejoin="round">
      {/* The pillow's thickness: the same shape, shaded, swept from the
          back face to the front one, so the two faces join as one solid. */}
      {SWEEP.map((t) => (
        <path
          key={t}
          d={outline(deep[0] * t, deep[1] * t)}
          fill={`color-mix(in srgb, ${fabric} 72%, black)`}
          // Round corners, where they stand out from under a head.
          stroke={flat ? `color-mix(in srgb, ${fabric} 72%, black)` : undefined}
          strokeWidth={3}
        />
      ))}
      {flat && (
        <path d={outline(0, 0)} fill="none" stroke={fabric} strokeWidth={2.2} />
      )}
      <path
        d={outline(0, 0)}
        fill={fabric}
        stroke={flat ? undefined : `color-mix(in srgb, ${fabric} 70%, black)`}
        strokeWidth={0.8}
      />
      {/* A soft highlight where the pillow bulges */}
      <ellipse
        cx={c[0] + 1}
        cy={c[1] - 1}
        rx={5}
        ry={4}
        fill="white"
        opacity={0.12}
      />
    </g>
  );
}

function LivingBack({ deskIndex, joins, lying }: BackProps) {
  const row = rowOf(deskIndex);
  const [v0, v1] = sofaRun(row);
  const arms = sofaArms(row, joins ?? NO_JOINS);
  const back = shades(SOFA);
  const seat = shades(`color-mix(in srgb, ${SOFA} 88%, white)`);
  return (
    <g>
      <Box o={iso(LIVING_S, -28, v0)} a={11} b={v1 - v0} h={34} c={back} />
      {arms.back && (
        <Box o={iso(LIVING_S, -28, v0 - 8)} a={45} b={8} h={22} c={back} />
      )}
      <Box o={iso(LIVING_S, -17, v0)} a={34} b={v1 - v0} h={14} c={seat} />
      {lying ? (
        <Cushion deskIndex={deskIndex} />
      ) : (
        row % 2 === 0 && <Cushion deskIndex={deskIndex} v={34} />
      )}
    </g>
  );
}

function LivingFront({ deskIndex, agentType, joins, lying }: SpotProps) {
  const row = rowOf(deskIndex);
  const [, v1] = sofaRun(row);
  const arms = sofaArms(row, joins ?? NO_JOINS);
  const [t0, t1] = tableRunLiving(row);
  const wood = shades("#7a5232");
  const T = 16;
  return (
    <g>
      {row % 2 === 1 && !lying && <Cushion deskIndex={deskIndex} v={28} />}
      {arms.front && (
        <Box o={iso(LIVING_S, -28, v1)} a={45} b={8} h={22} c={shades(SOFA)} />
      )}
      {/* The legs first: the top covers their upper ends. */}
      {[t0 + 3, t1 - 6].flatMap((v) => [
        <Box key={`a${v}`} o={iso(F, 6, v)} a={3} b={3} h={T} c={wood} />,
        <Box key={`b${v}`} o={iso(F, 31, v)} a={3} b={3} h={T} c={wood} />,
      ])}
      <Box o={iso(F, 4, t0)} a={32} b={t1 - t0} h={2.5} z={T} c={wood} />
      <Vessel
        p={iso(F, 14, row % 2 === 0 ? 18 : -18)}
        z={T + 2.5}
        kind={vesselOf(agentType)}
        deskIndex={deskIndex}
      />
    </g>
  );
}

const BACK = { living: LivingBack, kitchen: KitchenBack, den: DenBack };
const FRONT = { living: LivingFront, kitchen: KitchenFront, den: DenFront };

export function HomeSpotBack({
  look,
  ...props
}: {
  look: HomeLook;
} & BackProps) {
  const Back = BACK[look];
  return (
    <svg width="180" height="140" viewBox="0 0 180 140" overflow="visible">
      <Back {...props} />
    </svg>
  );
}

export function HomeSpotFront(props: SpotProps) {
  const Front = FRONT[props.look];
  return (
    <svg width="180" height="140" viewBox="0 0 180 140" overflow="visible">
      <Front {...props} />
    </svg>
  );
}

/** A box as two paths, its top and its two sides in one colour: enough at
 *  the size of a settings tile, where the full furniture costs too much. */
function TileBox({
  o,
  a,
  b,
  h,
  color,
}: {
  o: Pt;
  a: number;
  b: number;
  h: number;
  color: string;
}) {
  const sides = [
    iso(o, 0, b, 0),
    iso(o, a, b, 0),
    iso(o, a, 0, 0),
    iso(o, a, 0, h),
    iso(o, a, b, h),
    iso(o, 0, b, h),
  ];
  const top = [
    iso(o, 0, 0, h),
    iso(o, a, 0, h),
    iso(o, a, b, h),
    iso(o, 0, b, h),
  ];
  return (
    <>
      <path d={poly(sides)} fill={color} />
      <path d={poly(top)} fill={`color-mix(in srgb, ${color} 80%, white)`} />
    </>
  );
}

/** A look's places as a settings tile shows them, in scene coordinates:
 *  one simple block per armchair, table or sofa. */
export function HomeTileDrawing({ look }: { look: HomeLook }) {
  const at = (deskIndex: number): Pt => {
    const { row, col } = DESK_SLOTS[deskIndex];
    const { x, y } = isoXY(row, col);
    return [x, y];
  };
  const order = DESK_SLOTS.map((_, i) => i).sort((p, q) => at(p)[1] - at(q)[1]);
  if (look === "kitchen") {
    // One table per column, from the back place to the front one.
    return (
      <>
        {[0, 1].map((col) => (
          <TileBox
            key={col}
            o={iso(at(col), -14, -24)}
            a={48}
            b={426}
            h={32}
            color="#a87a4f"
          />
        ))}
      </>
    );
  }
  if (look === "living") {
    // A sofa per two places.
    return (
      <>
        {[0, 1, 4, 5].map((first) => (
          <TileBox
            key={first}
            o={iso(at(first), -58, -30)}
            a={45}
            b={204}
            h={30}
            color={SOFA}
          />
        ))}
      </>
    );
  }
  return (
    <>
      {order.map((i) => (
        <TileBox
          key={i}
          o={iso(at(i), -18, -30)}
          a={52}
          b={44}
          h={30}
          color={FABRICS[i % FABRICS.length]}
        />
      ))}
    </>
  );
}
