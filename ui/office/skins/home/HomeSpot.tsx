import type { AgentBackendType, AgentState } from "../../../../shared/types.ts";
import { Box, Cyl, Flat, iso, poly, shades, type Pt } from "./iso.tsx";
import type { HomeLook } from "./look.ts";
import { DESK_SLOTS } from "../../../../shared/desks.ts";
import { isoXY } from "../../grid.ts";

// The home furniture that takes a desk's place.
//
// Each spot draws in the desk sprite's own frame (180 x 140) around F, the
// place's floor point, so the furniture stands where the desk stood and
// inside the place's click area. It draws in two layers around the
// character: BACK behind it (a chair back, an arm), FRONT in front of it (the
// seat, the table, the laptop). CHARACTER_AT puts the character on its seat.
//
// The laptop faces the agent, as a real one would. Its lid carries the
// agent's state colour (a lit logo and the screen's glow over the lid), and
// the vessel beside it says the backend (mug, cup, duck), as on a desk.

const F: Pt = [90, 116];

/** Where the Character's top-left corner goes in the sprite frame, so its
 *  body rests on the seat. The figure's body is centred at (26, 50) of its
 *  own 52 x 68 box. */
export const CHARACTER_AT: Record<HomeLook, { left: number; top: number }> = {
  den: { left: 88, top: 40 },
  kitchen: { left: 30, top: 25 },
  living: { left: 34, top: 31 },
};

/** An idle agent sits back: toward the chair's back, which is up-right in
 *  the den and up-left at the table and on the sofa. */
export function characterAt(look: HomeLook, idle: boolean) {
  const at = CHARACTER_AT[look];
  if (!idle) return at;
  return { left: at.left + (look === "den" ? 4 : -4), top: at.top - 2 };
}

function glowOf(state: AgentState): string | null {
  switch (state) {
    case "thinking":
    case "tool_executing":
      return "#50B86C";
    case "waiting_for_response":
      return "#9B59B6";
    case "error":
      return "#E85D75";
    default:
      return null;
  }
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
  state: AgentState;
  agentType?: AgentBackendType;
}

/** A laptop open toward the agent. `p` is the surface point under the
 *  hinge's middle and `z` the surface height. `toward` is the floor axis the
 *  agent sits back along: "R" for an agent up-left of the laptop, "L" for
 *  one up-right of it. The viewer sees the lid's back. */
function Laptop({
  p,
  z,
  state,
  toward,
}: {
  p: Pt;
  z: number;
  state: AgentState;
  toward: "R" | "L";
}) {
  const glow = glowOf(state);
  // (u, v) in the laptop's own frame: d runs from the hinge toward the
  // agent, w along the hinge.
  const at = (d: number, w: number, h: number): Pt =>
    toward === "R" ? iso(p, -d, w, h) : iso(p, w, -d, h);
  const base = [
    at(0, -11, z + 1.5),
    at(0, 11, z + 1.5),
    at(14, 11, z + 1.5),
    at(14, -11, z + 1.5),
  ];
  const baseSide =
    toward === "R"
      ? [at(0, 11, z), at(14, 11, z), at(14, 11, z + 1.5), at(0, 11, z + 1.5)]
      : [at(0, 11, z), at(0, -11, z), at(0, -11, z + 1.5), at(0, 11, z + 1.5)];
  const lid = [
    at(0, -11, z + 1.5),
    at(0, 11, z + 1.5),
    at(-3, 11, z + 16),
    at(-3, -11, z + 16),
  ];
  const logo = at(-1.5, 0, z + 9);
  const top = at(-2, 0, z + 18);
  return (
    <g>
      <path
        d={poly(base)}
        fill="#b9bec6"
        stroke="rgba(0,0,0,0.25)"
        strokeWidth="0.5"
      />
      <path d={poly(baseSide)} fill="#80858e" />
      {glow && (
        <ellipse
          cx={top[0]}
          cy={top[1] - 2}
          rx="13"
          ry="6"
          fill={glow}
          opacity="0.28"
        >
          <animate
            attributeName="opacity"
            values="0.18;0.36;0.18"
            dur="3s"
            repeatCount="indefinite"
          />
        </ellipse>
      )}
      <path
        d={poly(lid)}
        fill="#8d939c"
        stroke="rgba(0,0,0,0.3)"
        strokeWidth="0.5"
      />
      <ellipse
        cx={logo[0]}
        cy={logo[1]}
        rx="2.6"
        ry="2.6"
        fill={glow ?? "#6c717a"}
        opacity={glow ? 1 : 0.8}
      />
    </g>
  );
}

function Vessel({
  p,
  z,
  kind,
}: {
  p: Pt;
  z: number;
  kind: "mug" | "cup" | "duck";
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
  return <Cyl c={p} r={3.2} h={6} z={z} side="#e8e8e0" top="#3a2010" />;
}

const vesselOf = (t?: AgentBackendType) => (t ? VESSEL[t] : "mug");
const rowOf = (deskIndex: number) => Math.floor(deskIndex / 2);

// --- Den: one armchair per place, facing down-left, a round table in front ---

const DEN_S: Pt = iso(F, 8, -16); // the seat's centre on the floor
const DEN_T: Pt = iso(DEN_S, 0, 46); // the side table's centre

function DenBack({ deskIndex }: { deskIndex: number }) {
  const fabric = shades(FABRICS[deskIndex % FABRICS.length]);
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
    </g>
  );
}

function DenFront({ deskIndex, state, agentType }: SpotProps) {
  const base = FABRICS[deskIndex % FABRICS.length];
  const seat = shades(`color-mix(in srgb, ${base} 85%, white)`);
  return (
    <g>
      <Box o={iso(DEN_S, -18, -17)} a={36} b={34} h={14} c={seat} />
      <Box o={iso(DEN_S, 18, -17)} a={8} b={34} h={24} c={shades(base)} />
      <ellipse
        cx={DEN_T[0]}
        cy={DEN_T[1]}
        rx="14"
        ry="7"
        fill="rgba(0,0,0,0.14)"
      />
      <Cyl c={DEN_T} r={3} h={16} side="#4a3524" top="#4a3524" />
      <Cyl c={DEN_T} r={16} h={3} z={16} side="#5e432c" top="#7a5838" />
      <Vessel p={iso(DEN_T, 9, -2)} z={19} kind={vesselOf(agentType)} />
      <Laptop p={iso(DEN_T, -2, 5)} z={19} state={state} toward="L" />
    </g>
  );
}

// --- Kitchen and dining: each column is one long table ---------------------

const KITCHEN_H = 32;
const KITCHEN_S: Pt = iso(F, -34, 0); // the chair seat's centre

/** The table's run along the column in this place: the middle places meet
 *  their neighbours, and the two ends stop short of the walls. */
function tableRun(row: number): [number, number] {
  return [row === 0 ? -42 : -60, row === 3 ? 42 : 60];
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

function KitchenFront({ deskIndex, state, agentType }: SpotProps) {
  const row = rowOf(deskIndex);
  const [v0, v1] = tableRun(row);
  const top = shades("#a87a4f");
  const leg = shades("#6e4b2e");
  const o = iso(F, -14, v0);
  const H = KITCHEN_H;
  return (
    <g>
      {row === 0 && <Box o={iso(o, 3, 3)} a={4} b={4} h={H - 4} c={leg} />}
      {row === 0 && <Box o={iso(o, 41, 3)} a={4} b={4} h={H - 4} c={leg} />}
      {row === 3 && (
        <Box o={iso(o, 3, v1 - v0 - 7)} a={4} b={4} h={H - 4} c={leg} />
      )}
      {row === 3 && (
        <Box o={iso(o, 41, v1 - v0 - 7)} a={4} b={4} h={H - 4} c={leg} />
      )}
      <Box o={o} a={48} b={v1 - v0} h={4} z={H - 4} c={top} stroke="none" />
      <Flat
        o={iso(F, -12, -17)}
        a={26}
        b={34}
        z={H}
        fill="rgba(240,230,210,0.55)"
      />
      <Vessel p={iso(F, -6, 15)} z={H} kind={vesselOf(agentType)} />
      <Laptop p={iso(F, 6, -2)} z={H} state={state} toward="R" />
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
          {(
            [
              [20, 38, "#e0702a"],
              [25, 42, "#d63a3a"],
              [21, 44, "#9cc03a"],
            ] as const
          ).map(([u, v, fill]) => {
            const q = iso(F, u, v, H + 6);
            return <circle key={fill} cx={q[0]} cy={q[1]} r={3} fill={fill} />;
          })}
        </g>
      )}
    </g>
  );
}

// --- Living room: a two-seat sofa per two places, a low table in front -----

const SOFA = "#4f6d8a";
const LIVING_S: Pt = iso(F, -30, 0); // the seat's centre

/** Rows 0-1 share one sofa and rows 2-3 another: the seat's run along the
 *  column, and the low table's. */
function sofaRun(row: number): [number, number] {
  return row % 2 === 0 ? [-46, 60] : [-60, 46];
}
function tableRunLiving(row: number): [number, number] {
  return row % 2 === 0 ? [-30, 60] : [-60, 30];
}

/** A throw cushion at the sofa's arm end, clear of the agent: behind it
 *  on the back seat, in front of it on the front seat. */
function Cushion({ deskIndex, v }: { deskIndex: number; v: number }) {
  return (
    <Box
      o={iso(LIVING_S, -16, v)}
      a={8}
      b={16}
      h={14}
      z={14}
      c={shades(FABRICS[deskIndex % FABRICS.length])}
    />
  );
}

function LivingBack({ deskIndex }: { deskIndex: number }) {
  const row = rowOf(deskIndex);
  const [v0, v1] = sofaRun(row);
  const back = shades(SOFA);
  return (
    <g>
      <Box o={iso(LIVING_S, -28, v0)} a={11} b={v1 - v0} h={34} c={back} />
      {row % 2 === 0 && (
        <Box o={iso(LIVING_S, -28, v0 - 8)} a={45} b={8} h={22} c={back} />
      )}
      {row % 2 === 0 && <Cushion deskIndex={deskIndex} v={-44} />}
    </g>
  );
}

function LivingFront({ deskIndex, state, agentType }: SpotProps) {
  const row = rowOf(deskIndex);
  const [v0, v1] = sofaRun(row);
  const [t0, t1] = tableRunLiving(row);
  const seat = shades(`color-mix(in srgb, ${SOFA} 88%, white)`);
  const wood = shades("#7a5232");
  const T = 16;
  return (
    <g>
      <Box o={iso(LIVING_S, -17, v0)} a={34} b={v1 - v0} h={14} c={seat} />
      {row % 2 === 1 && <Cushion deskIndex={deskIndex} v={28} />}
      {row % 2 === 1 && (
        <Box o={iso(LIVING_S, -28, v1)} a={45} b={8} h={22} c={shades(SOFA)} />
      )}
      <Box o={iso(F, 4, t0)} a={32} b={t1 - t0} h={2.5} z={T} c={wood} />
      {(row % 2 === 0 ? [t0 + 3] : [t1 - 6]).flatMap((v) => [
        <Box key={`a${v}`} o={iso(F, 6, v)} a={3} b={3} h={T} c={wood} />,
        <Box key={`b${v}`} o={iso(F, 31, v)} a={3} b={3} h={T} c={wood} />,
      ])}
      <Vessel
        p={iso(F, 14, row % 2 === 0 ? 18 : -18)}
        z={T + 2.5}
        kind={vesselOf(agentType)}
      />
      <Laptop p={iso(F, 22, 0)} z={T + 2.5} state={state} toward="R" />
    </g>
  );
}

const BACK = { living: LivingBack, kitchen: KitchenBack, den: DenBack };
const FRONT = { living: LivingFront, kitchen: KitchenFront, den: DenFront };

export function HomeSpotBack({
  look,
  deskIndex,
}: {
  look: HomeLook;
  deskIndex: number;
}) {
  const Back = BACK[look];
  return (
    <svg width="180" height="140" viewBox="0 0 180 140" overflow="visible">
      <Back deskIndex={deskIndex} />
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
            o={iso(at(col), -14, -42)}
            a={48}
            b={444}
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
            o={iso(at(first), -58, -54)}
            a={45}
            b={228}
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
          o={iso(at(i), -18, -43)}
          a={52}
          b={44}
          h={30}
          color={FABRICS[i % FABRICS.length]}
        />
      ))}
    </>
  );
}
