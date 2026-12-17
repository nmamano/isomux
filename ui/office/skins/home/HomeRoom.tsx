import { useId } from "react";
import { useTheme } from "../../../store.tsx";
import { FLOOR_CLIP } from "../../grid.ts";
import { Box, Cyl, Flat, iso, poly, shades, type Pt } from "./iso.tsx";
import type { HomeLook } from "./look.ts";

// The room around the home spots, at three depths:
// HomeFloor lies on the floor tiles (Floor.tsx), HomeWalls hangs on the walls
// (Walls in Floor.tsx), and HomeProps stands on the floor (RoomProps.tsx),
// drawn before the spots so a spot in front of a piece covers it.
//
// A piece against the left wall starts `s` x units from the back corner along
// the wall and reaches into the room along R; one against the right wall
// reaches into the room along L.

const BACK: Pt = [120, 40];
const leftWall = (s: number): Pt => iso(BACK, 0, s);
const rightWall = (s: number): Pt => iso(BACK, s, 0);

// --- Floor ------------------------------------------------------------------

/** Oak planks: boards along R, with staggered butt joints. */
const PLANK_W = 11.875; // four boards per floor tile
/** Where a board row's first butt joint falls, so the rows stagger. */
const plankShift = (row: number) => ((row * 37) % 5) * 19;

function Planks({ line }: { line: string }) {
  const rows = [];
  const W = PLANK_W;
  // Row 40 is the last board: its far line is the floor's edge, so only its
  // joints are drawn.
  for (let i = 1; i <= 40; i++) {
    const v = i * W;
    if (i < 40)
      rows.push(
        <path
          key={`b${i}`}
          d={`M${iso(BACK, 0, v).join(" ")} L${iso(BACK, 475, v).join(" ")}`}
        />,
      );
    for (let u = plankShift(i) + 40; u < 475; u += 95) {
      rows.push(
        <path
          key={`j${i}-${u}`}
          d={`M${iso(BACK, u, v).join(" ")} L${iso(BACK, u, v - W).join(" ")}`}
        />,
      );
    }
  }
  return (
    <g
      clipPath="url(#home-floor-clip)"
      stroke={line}
      strokeWidth="0.6"
      fill="none"
    >
      {rows}
    </g>
  );
}

/** Small square tiles, four to a floor tile. */
function TileGrid({ line }: { line: string }) {
  const out = [];
  for (let i = 1; i < 20; i++) {
    const t = i * 23.75;
    out.push(
      <path
        key={`r${i}`}
        d={`M${iso(BACK, 0, t).join(" ")} L${iso(BACK, 475, t).join(" ")}`}
      />,
    );
    out.push(
      <path
        key={`c${i}`}
        d={`M${iso(BACK, t, 0).join(" ")} L${iso(BACK, t, 475).join(" ")}`}
      />,
    );
  }
  return (
    <g
      clipPath="url(#home-floor-clip)"
      stroke={line}
      strokeWidth="0.7"
      fill="none"
    >
      {out}
    </g>
  );
}

/** The floor's lines carried down its two front sides, so the boards and
 *  the tiles go on over the edge: each line that meets a front edge goes on
 *  down the slab under it. */
const SLAB_H = 14; // Floor.tsx's slab thickness
function SideSeams({ look, line }: { look: HomeLook; line: string }) {
  const down = (p: Pt) => `M${p.join(" ")} l0 ${SLAB_H}`;
  const right: number[] = []; // v along the right front edge (u = 475)
  const left: number[] = []; // u along the left front edge (v = 475)
  if (look === "kitchen") {
    for (let i = 1; i < 20; i++) {
      right.push(i * 23.75);
      left.push(i * 23.75);
    }
  } else {
    // Planks run along R, so every board meets the right edge; the left
    // edge runs along the last board and shows only its butt joints.
    for (let i = 1; i < 40; i++) right.push(i * PLANK_W);
    for (let u = plankShift(40) + 40; u < 475; u += 95) left.push(u);
  }
  return (
    <g stroke={line} strokeWidth="0.6" fill="none">
      {right.map((v) => (
        <path key={`r${v}`} d={down(iso(BACK, 475, v))} />
      ))}
      {left.map((u) => (
        <path key={`l${u}`} d={down(iso(BACK, u, 475))} />
      ))}
    </g>
  );
}

export function HomeFloor({ look }: { look: HomeLook | null }) {
  const { mode } = useTheme();
  if (!look) return null;
  const dark = mode === "dark";
  return (
    <g aria-hidden="true" data-home-layer="floor">
      <defs>
        <clipPath id="home-floor-clip">
          <path d={FLOOR_CLIP} />
        </clipPath>
      </defs>
      {look === "kitchen" ? (
        <TileGrid line={dark ? "rgba(0,0,0,0.25)" : "rgba(255,255,255,0.55)"} />
      ) : (
        <Planks line={dark ? "rgba(0,0,0,0.28)" : "rgba(90,50,20,0.22)"} />
      )}
      <SideSeams
        look={look}
        line={
          look === "kitchen"
            ? dark
              ? "rgba(0,0,0,0.25)"
              : "rgba(255,255,255,0.55)"
            : dark
              ? "rgba(0,0,0,0.28)"
              : "rgba(90,50,20,0.22)"
        }
      />
    </g>
  );
}

// --- Walls ------------------------------------------------------------------

/** Wallpaper stripes on both walls. A stripe stays upright in the scene. */
function Stripes({ color }: { color: string }) {
  const out = [];
  for (let s = 12; s < 475; s += 24) {
    const l = leftWall(s);
    const r = rightWall(s);
    out.push(<path key={`l${s}`} d={`M${l[0]} ${l[1]} V${l[1] - 240}`} />);
    out.push(<path key={`r${s}`} d={`M${r[0]} ${r[1]} V${r[1] - 240}`} />);
  }
  return (
    <g stroke={color} strokeWidth="5" opacity="0.5">
      {out}
    </g>
  );
}

/** The kitchen's upper shelf on the right wall, with plates and jars. */
const JARS = ["#d9a441", "#b5553c", "#6f8a4e"];

function KitchenShelf() {
  const o = rightWall(186);
  return (
    <g>
      <Box
        o={iso(o, 0, 0, 0)}
        a={130}
        b={14}
        h={3}
        z={88}
        c={shades("#8a5a3a")}
      />
      {/* Two small stacks of plates */}
      {[16, 38].map((u) =>
        [0, 1.5, 3].map((dz) => (
          <Cyl
            key={`${u}-${dz}`}
            c={iso(o, u, 7)}
            r={6}
            h={1.2}
            z={91 + dz}
            side="#d9d3c6"
            top="#f2efe6"
          />
        )),
      )}
      {[70, 88, 106].map((u, i) => (
        <Cyl
          key={u}
          c={iso(o, u, 7)}
          r={5}
          h={12 - i * 2}
          z={91}
          side={JARS[i]}
          top="#f2efe6"
        />
      ))}
    </g>
  );
}

export function HomeWalls({ look }: { look: HomeLook | null }) {
  const { mode } = useTheme();
  if (!look) return null;
  const dark = mode === "dark";
  return (
    <g aria-hidden="true" data-home-layer="walls">
      {look === "living" && (
        <Stripes
          color={dark ? "rgba(255,230,190,0.05)" : "rgba(180,140,90,0.18)"}
        />
      )}
      {look === "kitchen" && <KitchenShelf />}
    </g>
  );
}

// --- Floor props ------------------------------------------------------------

function Rug({
  o,
  a,
  b,
  base,
  border,
}: {
  o: Pt;
  a: number;
  b: number;
  base: string;
  border: string;
}) {
  return (
    <g>
      <Flat o={o} a={a} b={b} fill={border} />
      <Flat o={iso(o, 8, 8)} a={a - 16} b={b - 16} fill={base} />
      <Flat
        o={iso(o, 16, 16)}
        a={a - 32}
        b={b - 32}
        fill="none"
        stroke={border}
        strokeWidth={1.5}
      />
    </g>
  );
}

function FloorLamp({ at, dark }: { at: Pt; dark: boolean }) {
  const glowId = `home-lamp-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  return (
    <g>
      <ellipse cx={at[0]} cy={at[1]} rx="9" ry="4.5" fill="#3a3330" />
      <path
        d={`M${at[0]} ${at[1]} V${at[1] - 88}`}
        stroke={dark ? "#9a8a72" : "#4a4038"}
        strokeWidth="3"
        strokeLinecap="round"
      />
      <path
        d={`M${at[0] - 0.6} ${at[1] - 2} V${at[1] - 86}`}
        stroke={dark ? "#c9b999" : "#7a6a5a"}
        strokeWidth="0.8"
      />
      <path
        d={`M${at[0] - 13} ${at[1] - 86} L${at[0] - 8} ${at[1] - 106} L${at[0] + 8} ${at[1] - 106} L${at[0] + 13} ${at[1] - 86} Z`}
        fill="#f1e2bf"
      />
      {dark && (
        <>
          <defs>
            <radialGradient id={glowId}>
              <stop offset="0" stopColor="#ffd98a" stopOpacity="0.32" />
              <stop offset="1" stopColor="#ffd98a" stopOpacity="0" />
            </radialGradient>
          </defs>
          {/* Light falls from under the shade onto the floor around the foot. */}
          <path
            d={`M${at[0] - 12} ${at[1] - 86} L${at[0] + 12} ${at[1] - 86} L${at[0] + 30} ${at[1]} L${at[0] - 30} ${at[1]} Z`}
            fill="#ffd98a"
            opacity="0.06"
          />
          <ellipse
            cx={at[0]}
            cy={at[1]}
            rx="34"
            ry="14"
            fill={`url(#${glowId})`}
          />
          <ellipse
            cx={at[0]}
            cy={at[1] - 96}
            rx="30"
            ry="24"
            fill={`url(#${glowId})`}
          />
        </>
      )}
    </g>
  );
}

/** A bookshelf against a wall, `w` wide from `s`, books facing the room. */
function Bookshelf({
  wall,
  s,
  w,
  h,
}: {
  wall: "left" | "right";
  s: number;
  w: number;
  h: number;
}) {
  const D = 22;
  // (along the wall, into the room, up) in the wall's own frame.
  const at = (x: number, d: number, z: number): Pt =>
    wall === "left" ? iso(BACK, d, s + x, z) : iso(BACK, s + x, d, z);
  const box = (x: number, bw: number, z: number, bh: number) =>
    wall === "left" ? (
      <Box o={at(x, 0, 0)} a={D} b={bw} h={bh} z={z} c={wood} />
    ) : (
      <Box o={at(x, 0, 0)} a={bw} b={D} h={bh} z={z} c={wood} />
    );
  const wood = shades("#6b4a30");
  const BOOKS = [
    "#a03a3a",
    "#3a6ea5",
    "#c47a2a",
    "#30995a",
    "#7a5aa0",
    "#d9c6a0",
  ];
  const parts = [<g key="start">{box(0, 4, 0, h)}</g>];
  // Each book is a box standing on the shelf: its spine faces the room,
  // and its side and top give it depth.
  const BOOK_D = 14;
  for (let z = 4, k = 0; z + 20 < h; z += 24, k++) {
    parts.push(<g key={`s${z}`}>{box(0, w, z, 2)}</g>);
    for (let x = 4, i = 0; x < w - 8; x += 6.5, i++) {
      const bh = 15 + ((i * 7 + k * 3) % 6);
      const c = shades(BOOKS[(i + k * 2) % BOOKS.length]);
      const o = at(x, D - 1 - BOOK_D, z + 2);
      parts.push(
        wall === "left" ? (
          <Box
            key={`b${z}-${x}`}
            o={o}
            a={BOOK_D}
            b={5.5}
            h={bh}
            c={c}
            stroke="rgba(0,0,0,0.25)"
          />
        ) : (
          <Box
            key={`b${z}-${x}`}
            o={o}
            a={5.5}
            b={BOOK_D}
            h={bh}
            c={c}
            stroke="rgba(0,0,0,0.25)"
          />
        ),
      );
    }
  }
  parts.push(<g key="end">{box(w - 4, 4, 0, h)}</g>);
  parts.push(<g key="top">{box(0, w, h, 3)}</g>);
  return <g>{parts}</g>;
}

/** A flame standing on f, as an animate's `values`: four shapes that lean
 *  and stretch in turn, so the fire flickers. */
function flame(f: Pt, tall: number, wide: number, lean: number): string {
  const [x, y] = [f[0], f[1] + 6];
  const shape = (h: number, l: number) =>
    `M${x - wide / 2} ${y} Q${x - wide / 2} ${y - h * 0.6} ${x + l} ${y - h} Q${x + wide / 4} ${y - h * 0.45} ${x + wide / 2} ${y} Z`;
  return [
    shape(tall, lean),
    shape(tall * 0.8, lean + 3),
    shape(tall * 1.1, lean - 2),
    shape(tall * 0.9, lean + 1),
    shape(tall, lean),
  ].join(";");
}

function Fireplace({ s, dark }: { s: number; dark: boolean }) {
  const o = leftWall(s);
  const W = 86;
  const D = 16;
  // The firebox: a hole in the front face, INSET deep. The viewer sees its
  // back wall, its floor and the inner side at the low end of the wall run.
  const INSET = 10;
  const clipId = `home-fire-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const [v0, v1, top] = [22, W - 22, 30];
  const opening = [
    iso(o, D, v0, 0),
    iso(o, D, v1, 0),
    iso(o, D, v1, top),
    iso(o, D, v0, top),
  ];
  const innerSide = [
    iso(o, D, v0, 0),
    iso(o, D - INSET, v0, 0),
    iso(o, D - INSET, v0, top),
    iso(o, D, v0, top),
  ];
  const innerFloor = [
    iso(o, D, v0, 0),
    iso(o, D, v1, 0),
    iso(o, D - INSET, v1, 0),
    iso(o, D - INSET, v0, 0),
  ];
  const f = iso(o, D - INSET / 2, W / 2, 0);
  return (
    <g>
      <Box o={o} a={D} b={W} h={52} c={shades("#a0513a")} />
      <defs>
        <clipPath id={clipId}>
          <path d={poly(opening)} />
        </clipPath>
      </defs>
      <path d={poly(opening)} fill="#140d0b" />
      {/* Inside the opening: the faces behind the front face and the fire
          show only through it. */}
      <g clipPath={`url(#${clipId})`}>
        <path d={poly(innerSide)} fill="#3a221a" />
        <path d={poly(innerFloor)} fill="#2a1913" />
        {/* Flames, standing on the firebox floor */}
        <path fill="#f08a24">
          <animate
            attributeName="d"
            values={flame(f, 22, 16, -2)}
            dur="1.1s"
            repeatCount="indefinite"
          />
        </path>
        <path fill="#ffd25a">
          <animate
            attributeName="d"
            values={flame(f, 12, 8, 1)}
            dur="0.8s"
            repeatCount="indefinite"
          />
        </path>
      </g>
      {dark && (
        <ellipse
          cx={f[0] + 24}
          cy={f[1] + 14}
          rx="70"
          ry="30"
          fill="#ff9a40"
          opacity="0.1"
        />
      )}
      {/* The hearth: a stone slab on the floor in front of the opening */}
      <Box
        o={iso(o, D, 10)}
        a={14}
        b={W - 20}
        h={3}
        c={shades(dark ? "#6f6a64" : "#a9a39a")}
      />
      {/* Mantel, with a clock and two candles */}
      <Box
        o={iso(o, 0, -3)}
        a={D + 4}
        b={W + 6}
        h={4}
        z={52}
        c={shades("#e8e0d0")}
      />
      <Cyl
        c={iso(o, 10, 20)}
        r={2}
        h={10}
        z={56}
        side="#f5efe0"
        top="#ffd25a"
      />
      <Cyl c={iso(o, 10, 28)} r={2} h={7} z={56} side="#f5efe0" top="#ffd25a" />
      <Box o={iso(o, 4, 56)} a={8} b={14} h={12} z={56} c={shades("#7a5232")} />
    </g>
  );
}

function KitchenCounter({ dark }: { dark: boolean }) {
  const s0 = 44;
  const s1 = 336;
  const o = leftWall(s0);
  const w = s1 - s0;
  const cab = shades(dark ? "#5d6f63" : "#8fa89a");
  const doors = [];
  for (let v = 8; v < w - 20; v += 26) {
    const q = [
      iso(o, 26, v, 4),
      iso(o, 26, v + 22, 4),
      iso(o, 26, v + 22, 30),
      iso(o, 26, v, 30),
    ];
    doors.push(
      <path
        key={v}
        d={poly(q)}
        fill="none"
        stroke="rgba(0,0,0,0.25)"
        strokeWidth="0.8"
      />,
    );
    const k = iso(o, 26, v + 19, 24);
    doors.push(
      <circle key={`k${v}`} cx={k[0]} cy={k[1]} r="1" fill="#d8c9a0" />,
    );
  }
  const sink = iso(o, 6, 250);
  const stove = iso(o, 4, 86);
  return (
    <g>
      {/* The fridge, at the back corner, on a dark plinth with its shadow */}
      <Flat o={iso(leftWall(2), 0, 0)} a={36} b={42} fill="rgba(0,0,0,0.18)" />
      <Box o={leftWall(4)} a={30} b={36} h={5} c={shades("#5c6166")} />
      <Box o={leftWall(4)} a={30} b={36} h={91} z={5} c={shades("#e4e6e8")} />
      <path
        d={`M${iso(leftWall(4), 30, 30, 70).join(" ")} L${iso(leftWall(4), 30, 30, 40).join(" ")}`}
        stroke="#9aa0a6"
        strokeWidth="1.6"
      />
      <path
        d={poly([
          iso(leftWall(4), 30, 0, 62),
          iso(leftWall(4), 30, 36, 62),
          iso(leftWall(4), 30, 36, 63),
          iso(leftWall(4), 30, 0, 63),
        ])}
        fill="#b8bcc0"
      />
      {/* Base cabinets and the worktop */}
      <Box o={o} a={26} b={w} h={32} c={cab} />
      {doors}
      <Box
        o={iso(o, 0, -2)}
        a={29}
        b={w + 2}
        h={3}
        z={32}
        c={shades(dark ? "#8a8070" : "#e9e2d2")}
      />
      {/* Sink under the window */}
      <Flat o={sink} a={16} b={30} z={35} fill="#9aa3ab" stroke="#7a838b" />
      <path
        d={`M${iso(sink, 2, 15, 35).join(" ")} V${iso(sink, 2, 15, 47)[1]} l5 2.5`}
        stroke="#b8bec4"
        strokeWidth="1.6"
        fill="none"
      />
      {/* Hob with four rings, and a pot on one */}
      <Flat o={stove} a={20} b={34} z={35} fill="#2a2a2e" />
      {[
        [6, 9],
        [6, 25],
        [14, 9],
        [14, 25],
      ].map(([u, v]) => {
        const p = iso(stove, u, v, 35);
        return (
          <ellipse
            key={`${u}-${v}`}
            cx={p[0]}
            cy={p[1]}
            rx="5"
            ry="2.5"
            fill="none"
            stroke="#c0503a"
            strokeWidth="0.9"
          />
        );
      })}
      <Cyl
        c={iso(stove, 6, 25)}
        r={6}
        h={9}
        z={35}
        side="#b0b6bc"
        top="#8a9096"
      />
      {/* A cutting board with bread, and a plant on the worktop */}
      <Flat o={iso(o, 6, 160)} a={14} b={24} z={35} fill="#c49a64" />
      <Loaf p={iso(o, 13, 172, 38)} />
      <Cyl
        c={iso(o, 12, 205)}
        r={4}
        h={7}
        z={35}
        side="#c06a4a"
        top="#3a2a20"
      />
      <circle
        cx={iso(o, 12, 205, 48)[0]}
        cy={iso(o, 12, 205, 48)[1]}
        r="6"
        fill="#4f9a4f"
      />
    </g>
  );
}

/** A loaf of bread lying along the counter, centred at p. */
function Loaf({ p: [x, y] }: { p: Pt }) {
  return (
    <g>
      <ellipse cx={x} cy={y + 0.8} rx={8} ry={3.8} fill="#9a5f22" />
      <ellipse cx={x} cy={y - 0.6} rx={7.4} ry={3.3} fill="#cf8f3f" />
      {[-3.5, 0, 3.5].map((d) => (
        <path
          key={d}
          d={`M${x + d - 1.6} ${y - 1.8} q1.6 0.6 2.6 2`}
          fill="none"
          stroke="#f0c27a"
          strokeWidth={0.8}
          strokeLinecap="round"
        />
      ))}
    </g>
  );
}

function Sideboard({ s, dark }: { s: number; dark: boolean }) {
  const o = leftWall(s);
  return (
    <g>
      <Box o={o} a={20} b={80} h={30} c={shades("#7a5232")} />
      <Cyl
        c={iso(o, 10, 20)}
        r={5}
        h={14}
        z={30}
        side={dark ? "#3f7f7a" : "#5fa39d"}
        top="#2a3a38"
      />
      <circle
        cx={iso(o, 10, 20, 50)[0]}
        cy={iso(o, 10, 20, 50)[1]}
        r="7"
        fill="#e7a3b4"
      />
      <Cyl
        c={iso(o, 10, 60)}
        r={3}
        h={16}
        z={30}
        side="#d9c6a0"
        top="#d9c6a0"
      />
      <path
        d={`M${iso(o, 10, 60, 46)[0] - 9} ${iso(o, 10, 60, 46)[1]} l4 -12 h10 l4 12 Z`}
        fill="#f1e2bf"
      />
    </g>
  );
}

function Props({ look, dark }: { look: HomeLook; dark: boolean }) {
  if (look === "kitchen") {
    return (
      <g>
        <KitchenCounter dark={dark} />
      </g>
    );
  }
  if (look === "den") {
    return (
      <g>
        <Rug
          o={iso(BACK, 60, 30)}
          a={360}
          b={420}
          base={dark ? "#5a2e2e" : "#b5553f"}
          border={dark ? "#3a2020" : "#7d3426"}
        />
        <Fireplace s={48} dark={dark} />
        <Bookshelf wall="right" s={194} w={92} h={104} />
        <FloorLamp at={iso(BACK, 24, 322)} dark={dark} />
      </g>
    );
  }
  const rug = {
    base: dark ? "#4a5a6a" : "#c9d3c0",
    border: dark ? "#33404c" : "#8a9a80",
  };
  return (
    <g>
      <Rug o={iso(BACK, 62, 0)} a={128} b={440} {...rug} />
      <Rug o={iso(BACK, 272, 28)} a={128} b={440} {...rug} />
      <Sideboard s={48} dark={dark} />
      <Bookshelf wall="right" s={186} w={52} h={50} />
      <FloorLamp at={iso(BACK, 24, 322)} dark={dark} />
    </g>
  );
}

/** The room's floor and its main wall piece as a settings tile shows them:
 *  a few flat shapes, where the full furniture costs too much. */
export function HomeTileRoom({
  look,
  dark,
}: {
  look: HomeLook;
  dark: boolean;
}) {
  if (look === "kitchen") {
    return (
      <Box
        o={leftWall(44)}
        a={28}
        b={312}
        h={34}
        c={shades(dark ? "#5d6f63" : "#8fa89a")}
        stroke="none"
      />
    );
  }
  if (look === "den") {
    return (
      <>
        <Flat
          o={iso(BACK, 60, 30)}
          a={360}
          b={420}
          fill={dark ? "#5a2e2e" : "#b5553f"}
        />
        <Box
          o={leftWall(48)}
          a={16}
          b={86}
          h={52}
          c={shades("#a0513a")}
          stroke="none"
        />
      </>
    );
  }
  const rug = dark ? "#4a5a6a" : "#c9d3c0";
  return (
    <>
      <Flat o={iso(BACK, 62, 0)} a={128} b={440} fill={rug} />
      <Flat o={iso(BACK, 272, 28)} a={128} b={440} fill={rug} />
    </>
  );
}

export function HomeProps({ look }: { look: HomeLook | null }) {
  const { mode } = useTheme();
  if (!look) return null;
  return (
    <g aria-hidden="true" data-home-layer="props">
      <Props look={look} dark={mode === "dark"} />
    </g>
  );
}
