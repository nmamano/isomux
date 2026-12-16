// Isometric boxes for the home furniture.
//
// The floor axes are the scene's: R = (1, 0.5) toward the lower right and
// L = (-1, 0.5) toward the lower left, in x units. A box is given by its BACK
// corner on the floor (the corner farthest from the viewer), its extent `a`
// along R, `b` along L and its height `h`, all in x units. Only the three
// faces a viewer sees are drawn: the top, the face toward the lower left and
// the face toward the lower right.

export type Pt = [number, number];

/** The point u along R, v along L and z up from the floor point o. */
export function iso(o: Pt, u: number, v: number, z = 0): Pt {
  return [o[0] + u - v, o[1] + u / 2 + v / 2 - z];
}

export function poly(pts: Pt[]): string {
  return `M${pts.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join(" L")} Z`;
}

export interface BoxColors {
  top: string;
  left: string;
  right: string;
}

/** A shade set from one base colour: the top lit, the sides darker. */
export function shades(base: string): BoxColors {
  return {
    top: `color-mix(in srgb, ${base} 82%, white)`,
    left: base,
    right: `color-mix(in srgb, ${base} 78%, black)`,
  };
}

export function Box({
  o,
  a,
  b,
  h,
  z = 0,
  c,
  stroke = "rgba(0,0,0,0.18)",
}: {
  o: Pt;
  a: number;
  b: number;
  h: number;
  z?: number;
  c: BoxColors;
  stroke?: string;
}) {
  const t = z + h;
  return (
    <g stroke={stroke} strokeWidth="0.5" strokeLinejoin="round">
      <path
        d={poly([
          iso(o, 0, b, z),
          iso(o, a, b, z),
          iso(o, a, b, t),
          iso(o, 0, b, t),
        ])}
        fill={c.left}
      />
      <path
        d={poly([
          iso(o, a, 0, z),
          iso(o, a, b, z),
          iso(o, a, b, t),
          iso(o, a, 0, t),
        ])}
        fill={c.right}
      />
      <path
        d={poly([
          iso(o, 0, 0, t),
          iso(o, a, 0, t),
          iso(o, a, b, t),
          iso(o, 0, b, t),
        ])}
        fill={c.top}
      />
    </g>
  );
}

/** A flat rectangle lying at height z: a rug, a tabletop pattern. */
export function Flat({
  o,
  a,
  b,
  z = 0,
  fill,
  stroke,
  strokeWidth = 0.5,
}: {
  o: Pt;
  a: number;
  b: number;
  z?: number;
  fill: string;
  stroke?: string;
  strokeWidth?: number;
}) {
  return (
    <path
      d={poly([
        iso(o, 0, 0, z),
        iso(o, a, 0, z),
        iso(o, a, b, z),
        iso(o, 0, b, z),
      ])}
      fill={fill}
      stroke={stroke}
      strokeWidth={strokeWidth}
    />
  );
}

/** An upright cylinder standing on the floor point c (its centre). */
export function Cyl({
  c,
  r,
  h,
  z = 0,
  side,
  top,
}: {
  c: Pt;
  r: number;
  h: number;
  z?: number;
  side: string;
  top: string;
}) {
  const [x, y] = c;
  const yb = y - z;
  const yt = y - z - h;
  return (
    <g>
      <path
        d={`M${x - r} ${yt} L${x - r} ${yb} A${r} ${r / 2} 0 0 0 ${x + r} ${yb} L${x + r} ${yt} Z`}
        fill={side}
      />
      <ellipse cx={x} cy={yt} rx={r} ry={r / 2} fill={top} />
    </g>
  );
}
